# Reliability Design — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/nfr-requirements/reliability-requirements.md` (availability SLO, circuit breakers, retry policy, health checks, graceful degradation, backup/restore)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (ECS Fargate HA, SQS retry mechanics, Bedrock retry)
- Consumes: `construction/ai-jobs/functional-design/business-logic-model.md` (error classification, consumer loop, heartbeat)
- Consumes: `construction/ai-jobs/functional-design/domain-entities.md` (AppError codes, retry semantics)

---

## 1. Circuit Breaker Configuration

### 1.1 Circuit Breaker: U2 JobExecutionPort

```typescript
// resilience/circuit-breaker-u2.ts
import { CircuitBreaker, CircuitBreakerState } from './circuit-breaker';

const u2CircuitBreaker = new CircuitBreaker({
  name: 'u2-job-execution-port',
  
  // Failure detection
  failureThreshold: 5,              // 5 consecutive failures → OPEN
  failureRateThreshold: 0.5,        // OR > 50% failure in window
  failureRateWindow: 10,            // 10-request sliding window
  isFailure: (error: Error) => {
    // Only 5xx, connection errors, and timeouts are circuit-relevant
    if (error instanceof HttpError) return error.status >= 500;
    if (error.code === 'ECONNREFUSED') return true;
    if (error.code === 'ECONNRESET') return true;
    if (error.code === 'ETIMEDOUT') return true;
    return false;
    // 4xx (400, 401, 403, 404, 409, 422) are NOT failures (logic errors)
  },

  // Recovery
  halfOpenAfterMs: 30_000,          // 30s before probing
  halfOpenProbeCount: 2,            // 2 successful probes → CLOSED
  recoveryThreshold: 2,             // 2 consecutive successes

  // OPEN state behavior
  onOpen: () => {
    logger.error('Circuit OPEN: U2 JobExecutionPort unreachable');
    // Messages will be nacked (visibility timeout expires → SQS redelivers)
  },
  onHalfOpen: () => {
    logger.info('Circuit HALF_OPEN: probing U2 recovery');
  },
  onClose: () => {
    logger.info('Circuit CLOSED: U2 recovered');
  },
});
```

**OPEN State Behavior**: When U2 circuit is OPEN, the consumer loop continues running but:
1. Messages are received from SQS (to prevent them from aging beyond deadline)
2. Deadline check still executes (fail expired messages immediately)
3. claim() is NOT called (circuit rejects)
4. Message visibility is NOT extended (expires naturally → SQS redelivers)
5. Net effect: messages accumulate in queue until U2 recovers

### 1.2 Circuit Breaker: Bedrock Runtime

```typescript
// resilience/circuit-breaker-bedrock.ts
// Separate instances per model (Haiku and Sonnet may have independent health)
const bedrockHaikuCircuit = new CircuitBreaker({
  name: 'bedrock-haiku',
  
  failureThreshold: 10,             // Higher threshold (Bedrock more reliable)
  failureRateThreshold: 0.3,        // 30% failure in window
  failureRateWindow: 30,            // 30-request window (higher volume)
  isFailure: (error: Error) => {
    // 5xx errors and ServiceUnavailable are circuit failures
    // ThrottlingException (429) is NOT a circuit failure (handled by SDK retry)
    if (error.name === 'ServiceUnavailableException') return true;
    if (error.name === 'InternalServerError') return true;
    if (error instanceof HttpError && error.status >= 500) return true;
    return false;
  },

  halfOpenAfterMs: 60_000,          // 60s (Bedrock recovery may be slower)
  halfOpenProbeCount: 1,            // Single probe sufficient (stateless)
  recoveryThreshold: 3,             // 3 successes confirm recovery
  
  onOpen: () => {
    logger.error('Circuit OPEN: Bedrock Haiku unavailable');
    // Jobs requiring Haiku will fail with DEPENDENCY_BEDROCK_ERROR
    // They will nack → SQS retry when circuit recovers
  },
});

const bedrockSonnetCircuit = new CircuitBreaker({
  name: 'bedrock-sonnet',
  // Same config as Haiku (Sonnet jobs are heavier but same reliability profile)
  failureThreshold: 10,
  failureRateThreshold: 0.3,
  failureRateWindow: 30,
  isFailure: bedrockHaikuCircuit.isFailure,
  halfOpenAfterMs: 60_000,
  halfOpenProbeCount: 1,
  recoveryThreshold: 3,
});
```

### 1.3 Circuit Breaker: DynamoDB (LangGraph Checkpoints)

```typescript
// resilience/circuit-breaker-dynamodb.ts
const dynamoCircuitBreaker = new CircuitBreaker({
  name: 'dynamodb-checkpoints',
  
  failureThreshold: 5,              // DynamoDB is 99.99% available; 5 failures is abnormal
  failureRateThreshold: 0.5,
  failureRateWindow: 10,
  isFailure: (error: Error) => {
    // ProvisionedThroughputExceededException handled by SDK retry, not circuit
    if (error.name === 'InternalServerError') return true;
    if (error.name === 'ServiceUnavailable') return true;
    return false;
  },

  halfOpenAfterMs: 15_000,          // 15s (DynamoDB recovers fast)
  halfOpenProbeCount: 1,
  recoveryThreshold: 2,

  // DEGRADED MODE: disable checkpointing, don't fail jobs
  onOpen: () => {
    logger.warn('Circuit OPEN: DynamoDB checkpoints disabled; LangGraph running without persistence');
    // LangGraph jobs continue fire-and-forget mode
    // If they fail, they restart from scratch on retry (acceptable trade-off)
  },
});
```

### 1.4 Circuit State Metric Emission

```typescript
// Every 10 seconds, emit circuit breaker states as CloudWatch metrics
setInterval(() => {
  const circuits = [u2CircuitBreaker, bedrockHaikuCircuit, bedrockSonnetCircuit, dynamoCircuitBreaker];
  for (const cb of circuits) {
    circuitStateGauge.record(
      cb.state === 'CLOSED' ? 0 : cb.state === 'HALF_OPEN' ? 1 : 2,
      { circuit: cb.name }
    );
  }
}, 10_000);
```

---

## 2. Retry Policy Implementation

### 2.1 Retry Strategy Factory

```typescript
// resilience/retry-strategy.ts
interface RetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter: 'full' | 'decorrelated';
  isRetryable: (error: Error) => boolean;
}

const RETRY_CONFIGS: Record<string, RetryConfig> = {
  'bedrock-api': {
    maxAttempts: 3,
    baseDelayMs: 500,
    maxDelayMs: 20_000,
    jitter: 'full',
    isRetryable: (e) => 
      e.name === 'ThrottlingException' ||
      e.name === 'ServiceUnavailableException' ||
      e.name === 'InternalServerError',
  },
  'job-execution-port': {
    maxAttempts: 2,
    baseDelayMs: 200,
    maxDelayMs: 2_000,
    jitter: 'full',
    isRetryable: (e) => {
      if (e instanceof HttpError) {
        return [502, 503, 504].includes(e.status);
      }
      return ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT'].includes(e.code);
    },
  },
  'bedrock-repair': {
    maxAttempts: 2,           // BR-AJ-12: max 2 repair attempts
    baseDelayMs: 0,           // No delay (immediate re-invoke with repair context)
    maxDelayMs: 0,
    jitter: 'full',
    isRetryable: (e) => e instanceof SchemaValidationError,
  },
};
```

### 2.2 Backoff Formula

```typescript
// resilience/backoff.ts
function computeBackoff(attempt: number, config: RetryConfig): number {
  // Exponential backoff with full jitter
  // delay = random(0, min(maxDelay, baseDelay * 2^attempt))
  const exponential = config.baseDelayMs * Math.pow(2, attempt);
  const capped = Math.min(exponential, config.maxDelayMs);
  
  if (config.jitter === 'full') {
    return Math.random() * capped;
  }
  // Decorrelated jitter (AWS recommended for high-contention scenarios)
  return Math.min(config.maxDelayMs, config.baseDelayMs + Math.random() * (capped - config.baseDelayMs));
}
```

### 2.3 Non-Retryable Error Codes (Immediate Failure)

These errors are NEVER retried at any layer:

| Error Code | Reason |
|---|---|
| `JOB_DEADLINE_EXCEEDED` | Time cannot be recovered; fail fast |
| `JOB_SCHEMA_VERSION_MISMATCH` | Message format unknown; cannot parse |
| `JOB_ALREADY_TERMINAL` | Job already completed elsewhere |
| `JOB_ALREADY_CLAIMED` | Another worker holds lease |
| `JOB_CANCEL_REQUESTED` | User cancelled; no further work |
| `DEPENDENCY_BEDROCK_ACCESS_DENIED` | IAM configuration error; retry will not help |
| `DEPENDENCY_AI_OUTPUT_INVALID` | After repair budget exhausted |
| `DEPENDENCY_AI_EMPTY_RESULT` | Model produced no useful output |
| `INGESTION_DOMAIN_NOT_ALLOWED` | Policy violation; will never succeed |
| `INGESTION_PRIVATE_IP_BLOCKED` | SSRF attempt; will never succeed |
| `INGESTION_CONTENT_TOO_LARGE` | Exceeds hard limit; will never succeed |
| `INTERNAL_UNEXPECTED` | Unknown error; DLQ for investigation |

---

## 3. Health Check Endpoint Design

### 3.1 Health Check Script (`healthcheck.mjs`)

```javascript
// healthcheck.mjs — executed by ECS container health check
// CMD ["node", "healthcheck.mjs"]
// Exit 0 = healthy; Exit 1 = unhealthy

import { readFileSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';

const HEALTH_SOCKET = '/tmp/ai-jobs-health.sock';
const POLL_TIMESTAMP_FILE = '/tmp/ai-jobs-last-poll';
const MAX_POLL_STALENESS_MS = 60_000;  // 60s without SQS poll = dead consumer
const MEMORY_LIMIT_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB task memory
const MEMORY_THRESHOLD = 0.9; // 90% = unhealthy

async function check() {
  // Check 1: Process responsive (IPC)
  const ipcResult = await checkIpc();
  if (!ipcResult.ok) {
    console.error(`UNHEALTHY: IPC check failed - ${ipcResult.reason}`);
    process.exit(1);
  }

  // Check 2: SQS poll recency
  const pollResult = checkPollRecency();
  if (!pollResult.ok) {
    console.error(`UNHEALTHY: Poll check failed - ${pollResult.reason}`);
    process.exit(1);
  }

  // Check 3: Memory usage
  const memResult = checkMemory();
  if (!memResult.ok) {
    console.error(`UNHEALTHY: Memory check failed - ${memResult.reason}`);
    process.exit(1);
  }

  console.log('HEALTHY');
  process.exit(0);
}

function checkIpc() {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve({ ok: false, reason: 'IPC timeout (2s)' }), 2000);
    const socket = createConnection(HEALTH_SOCKET, () => {
      socket.write('ping');
      socket.on('data', (data) => {
        clearTimeout(timeout);
        socket.destroy();
        resolve({ ok: data.toString() === 'pong', reason: 'unexpected response' });
      });
    });
    socket.on('error', (err) => {
      clearTimeout(timeout);
      resolve({ ok: false, reason: `socket error: ${err.message}` });
    });
  });
}

function checkPollRecency() {
  try {
    const stat = statSync(POLL_TIMESTAMP_FILE);
    const ageMs = Date.now() - stat.mtimeMs;
    if (ageMs > MAX_POLL_STALENESS_MS) {
      return { ok: false, reason: `Last poll ${ageMs}ms ago (limit: ${MAX_POLL_STALENESS_MS}ms)` };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Poll timestamp file not found' };
  }
}

function checkMemory() {
  try {
    const usage = readFileSync('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf8');
    const bytes = parseInt(usage.trim(), 10);
    const ratio = bytes / MEMORY_LIMIT_BYTES;
    if (ratio > MEMORY_THRESHOLD) {
      return { ok: false, reason: `Memory at ${(ratio * 100).toFixed(1)}% (limit: ${MEMORY_THRESHOLD * 100}%)` };
    }
    return { ok: true };
  } catch {
    // Fallback: use process.memoryUsage if cgroup file unavailable
    return { ok: true }; // Cannot determine; assume healthy
  }
}

check().catch((err) => {
  console.error(`UNHEALTHY: ${err.message}`);
  process.exit(1);
});
```

### 3.2 Main Process Health Server (IPC)

```typescript
// lifecycle/health-server.ts
import { createServer } from 'node:net';
import { writeFileSync } from 'node:fs';

const HEALTH_SOCKET = '/tmp/ai-jobs-health.sock';
const POLL_TIMESTAMP_FILE = '/tmp/ai-jobs-last-poll';

export function startHealthServer(): void {
  // Unix domain socket (no TCP listener; BR-AJ-01 compliant)
  const server = createServer((socket) => {
    socket.on('data', (data) => {
      if (data.toString() === 'ping') {
        socket.write('pong');
      }
    });
  });
  
  server.listen(HEALTH_SOCKET);
  logger.info('Health IPC server started', { socket: HEALTH_SOCKET });
}

export function touchPollTimestamp(): void {
  // Called after every successful SQS ReceiveMessage
  writeFileSync(POLL_TIMESTAMP_FILE, '');
}
```

### 3.3 Health State Transitions

| State | Entry Condition | Health Check Result | ECS Action |
|---|---|---|---|
| STARTING | Task launched; container initializing | Ignored (start_period: 60s) | Wait |
| HEALTHY | Health check passes | Exit 0 | None |
| UNHEALTHY | 3 consecutive health check failures | Exit 1 | Stop task; launch replacement |
| DRAINING | SIGTERM received | N/A (task stopping) | Wait for graceful shutdown |
| STOPPED | Process exits | N/A | Task terminated |

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Priority Hierarchy

```typescript
// resilience/degradation-manager.ts
enum DegradationLevel {
  FULL_SERVICE = 0,       // Everything working
  OBSERVABILITY_LOSS = 1, // Logs/traces failing; core processing OK
  CHECKPOINT_LOSS = 2,    // DynamoDB down; jobs lose resumability
  BEDROCK_PARTIAL = 3,    // One model down; some job types fail
  BEDROCK_FULL = 4,       // All models down; all AI jobs fail
  U2_DOWN = 5,            // Cannot deliver results; all jobs queue
}

const degradationBehaviors: Record<DegradationLevel, DegradationBehavior> = {
  [DegradationLevel.OBSERVABILITY_LOSS]: {
    description: 'CloudWatch/X-Ray unavailable',
    behavior: 'Buffer events locally (ring buffer, 1000 entries); continue processing normally',
    userImpact: 'None (invisible to users)',
    recovery: 'Flush buffer when connection restored',
  },
  [DegradationLevel.CHECKPOINT_LOSS]: {
    description: 'DynamoDB circuit OPEN',
    behavior: 'LangGraph runs fire-and-forget; multi-step jobs cannot resume if interrupted',
    userImpact: 'If job fails mid-execution, it restarts from scratch on retry (slower)',
    recovery: 'Automatic when DynamoDB recovers; new checkpoints written normally',
  },
  [DegradationLevel.BEDROCK_PARTIAL]: {
    description: 'One Bedrock model circuit OPEN',
    behavior: 'Jobs requiring that model fail immediately; other model jobs continue',
    userImpact: 'Specific job types delayed (SQS retry when model recovers)',
    recovery: 'Automatic via circuit breaker half-open probe',
  },
  [DegradationLevel.BEDROCK_FULL]: {
    description: 'All Bedrock model circuits OPEN',
    behavior: 'All AI jobs fail with DEPENDENCY_BEDROCK_ERROR; messages nacked for SQS retry',
    userImpact: 'All AI jobs delayed until Bedrock recovers; DLQ after max retries',
    recovery: 'Automatic; DLQ messages require operator replay after outage',
  },
  [DegradationLevel.U2_DOWN]: {
    description: 'U2 JobExecutionPort circuit OPEN',
    behavior: 'Cannot claim or deliver results; messages nacked; queue accumulates',
    userImpact: 'All jobs delayed; queue ages; auto-scaling adds capacity for when U2 returns',
    recovery: 'Automatic; backlog drains when U2 recovers',
  },
};
```

### 4.2 Message Correctness Invariant

The highest-priority invariant is: **Never acknowledge a message whose outcome is uncertain.**

```typescript
// consumer/message-handler.ts
async function processAndAck(message: SQSMessage): Promise<void> {
  let terminalOutcomeConfirmed = false;
  
  try {
    const result = await processMessage(message);
    terminalOutcomeConfirmed = true;  // complete() or fail() returned 2xx
    await deleteMessage(message.ReceiptHandle);
  } catch (error) {
    if (isNonRetryable(error)) {
      // Non-retryable: fail() called successfully
      terminalOutcomeConfirmed = true;
      await deleteMessage(message.ReceiptHandle);
    } else {
      // Retryable OR uncertain: DO NOT ACK
      // Let visibility timeout expire → SQS redelivers
      logger.warn('Message not acked; will be redelivered', {
        job_id: message.jobId,
        error_code: error.code,
        terminal_confirmed: terminalOutcomeConfirmed,
      });
    }
  }
  
  // INVARIANT: deleteMessage ONLY called when terminalOutcomeConfirmed === true
}
```

---

## 5. Failover Strategy

### 5.1 Multi-AZ Task Placement

```typescript
// infra/constructs/ai-job-worker-service.ts
const service = new ecs.FargateService(this, 'AiJobWorkerService', {
  // ...
  // ECS Fargate automatically spreads tasks across AZs in the VPC subnets
  vpcSubnets: {
    subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
    // Uses all AZs in the VPC (typically 2-3)
  },
});

// At minimum scale (2 tasks): 1 task per AZ
// At max scale (10 tasks): distributed across all available AZs
```

**AZ Failure Scenario**:
1. AZ-a goes down; task in AZ-a terminates
2. ECS detects failed task within health check interval (30s)
3. ECS launches replacement in AZ-b (healthy AZ)
4. During gap: remaining task(s) in AZ-b continue processing
5. Messages on failed task: visibility expires → SQS redelivers to healthy tasks
6. Net RTO: < 2 minutes (health check + launch + boot)

### 5.2 Dependency Failover

| Dependency | Failover Mechanism | RTO |
|---|---|---|
| DynamoDB | Multi-AZ replication (automatic) | Transparent (< 1s) |
| SQS | Regional service (multi-AZ native) | Transparent |
| S3 | Regional service (11 9s durability) | Transparent |
| Bedrock | Single-region (no cross-region failover configured) | Wait for recovery; circuit breaker |
| U2 (ALB) | Multi-AZ ALB + U2 multi-AZ tasks | Transparent if U2 has healthy targets |
| VPC Endpoints | Redundant ENIs per AZ (auto-managed) | Transparent |
| NAT Gateway | Per-AZ NAT (if configured) or single NAT | Single NAT = AZ-dependent |

### 5.3 Application Rollback

```typescript
// ECS deployment configuration
const service = new ecs.FargateService(this, 'Service', {
  deploymentController: { type: ecs.DeploymentControllerType.ECS },
  circuitBreaker: {
    rollback: true,  // Auto-rollback if new tasks fail health checks
  },
  // Rolling update: new tasks must pass health check before old tasks drain
  minHealthyPercent: 100,
  maxHealthyPercent: 200,
});
```

**Manual rollback procedure**: Update ECS service to previous task definition revision (< 5 min RTO).

---

## 6. Backup and Restore Strategy

### 6.1 DynamoDB — Point-in-Time Recovery

```typescript
// infra/constructs/dynamodb-tables.ts
const checkpointTable = new dynamodb.Table(this, 'LangGraphCheckpoints', {
  tableName: 'ai_jobs_langgraph_checkpoints',
  partitionKey: { name: 'thread_id', type: dynamodb.AttributeType.STRING },
  sortKey: { name: 'checkpoint_ns', type: dynamodb.AttributeType.STRING },
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  pointInTimeRecovery: true,    // PITR enabled
  timeToLiveAttribute: 'ttl',   // 7-day auto-cleanup
  encryption: dynamodb.TableEncryption.DEFAULT,
  removalPolicy: RemovalPolicy.RETAIN,
});
```

| Aspect | Value |
|---|---|
| RPO | < 1 second (continuous PITR stream) |
| RTO | < 4 hours (table restore + traffic redirect) |
| Recovery window | 35 days |
| Data loss tolerance | HIGH — checkpoints are ephemeral; loss means jobs restart, not data corruption |

### 6.2 S3 — Versioning and Lifecycle

```typescript
// infra/constructs/s3-buckets.ts
const snapshotBucket = new s3.Bucket(this, 'SnapshotBucket', {
  versioned: true,
  encryption: s3.BucketEncryption.S3_MANAGED,
  lifecycleRules: [{
    id: 'expire-snapshots',
    expiration: Duration.days(30),
    noncurrentVersionExpiration: Duration.days(7),
  }],
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
});

const reportBucket = new s3.Bucket(this, 'ReportBucket', {
  versioned: true,
  encryption: s3.BucketEncryption.KMS,
  encryptionKey: reportKmsKey,
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  // No lifecycle rule — managed by U2 policy
});
```

### 6.3 Container Image — ECR Immutability

```typescript
// infra/constructs/ecr-repository.ts
const repository = new ecr.Repository(this, 'AiJobWorkerRepo', {
  repositoryName: 'ai-job-worker',
  imageTagMutability: ecr.TagMutability.IMMUTABLE,
  imageScanOnPush: true,
  lifecycleRules: [
    { maxImageCount: 10, tagStatus: ecr.TagStatus.TAGGED },
    { maxImageAge: Duration.days(14), tagStatus: ecr.TagStatus.UNTAGGED },
  ],
});
```

### 6.4 Recovery Time Objectives Summary

| Scenario | RPO | RTO | Mechanism |
|---|---|---|---|
| Single task crash | 0 (messages redeliver) | < 2 min | ECS auto-replacement |
| AZ failure | 0 (messages redeliver) | < 5 min | Cross-AZ task placement |
| Full service crash | 0 (messages in SQS) | < 15 min | ECS re-creates tasks; queue drains |
| DynamoDB corruption | < 1 second | < 4 hours | PITR restore to new table |
| Bad deployment | 0 (rollback) | < 5 min | ECS circuit breaker auto-rollback |
| S3 object deletion | 0 (versioned) | < 5 min | Restore previous version |
| Complete disaster | Messages survive in SQS (14d) | < 4 hours | Redeploy from IaC + restore DynamoDB |
