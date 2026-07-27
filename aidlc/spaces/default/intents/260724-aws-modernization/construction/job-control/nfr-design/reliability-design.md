# Reliability Design -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Reliability Requirements | `construction/job-control/nfr-requirements/reliability-requirements.md` |
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Business Logic Model | `construction/job-control/functional-design/business-logic-model.md` |
| Domain Entities | `construction/job-control/functional-design/domain-entities.md` |
| Security Requirements | `construction/job-control/nfr-requirements/security-requirements.md` |

---

## 1. Circuit Breaker Configuration

### 1.1 SQS Send Circuit Breaker (Outbox Relay)

```typescript
// src/infrastructure/circuit-breaker/sqs-circuit-breaker.ts
interface SqsCircuitBreakerConfig {
  failureThreshold: 5;         // Consecutive failures to trip
  halfOpenWindow: 30_000;      // 30s before probing
  recoveryThreshold: 1;        // 1 success to close
  scope: 'per-queue';          // Independent breaker per queue
}

// State machine:
// CLOSED -> (5 consecutive SendMessage failures) -> OPEN
// OPEN -> (30s elapsed) -> HALF_OPEN
// HALF_OPEN -> (1 success) -> CLOSED
// HALF_OPEN -> (1 failure) -> OPEN (reset timer)
```

**Implementation:**

```typescript
@Injectable()
export class SqsCircuitBreaker {
  private states = new Map<string, CircuitState>(); // per queue URL

  constructor(private readonly metrics: MetricsService) {}

  async execute(queueUrl: string, fn: () => Promise<void>): Promise<void> {
    const state = this.getState(queueUrl);

    if (state.status === 'OPEN') {
      if (Date.now() - state.lastFailureAt < state.halfOpenWindow) {
        throw new CircuitOpenError(queueUrl);
      }
      // Transition to HALF_OPEN
      state.status = 'HALF_OPEN';
      this.emitTransition(queueUrl, 'OPEN', 'HALF_OPEN');
    }

    try {
      await fn();
      // Success: close circuit
      if (state.status !== 'CLOSED') {
        this.emitTransition(queueUrl, state.status, 'CLOSED');
      }
      state.status = 'CLOSED';
      state.consecutiveFailures = 0;
    } catch (error) {
      state.consecutiveFailures++;
      state.lastFailureAt = Date.now();

      if (state.consecutiveFailures >= 5 || state.status === 'HALF_OPEN') {
        this.emitTransition(queueUrl, state.status, 'OPEN');
        state.status = 'OPEN';
      }
      throw error;
    }
  }

  private emitTransition(queue: string, from: string, to: string) {
    this.metrics.emitCircuitBreakerTransition(queue, from, to);
    this.logger.warn(`Circuit breaker [${queue}]: ${from} -> ${to}`);
  }
}
```

**Per-Queue Independence:**
- url-import queue failure does NOT trip resume-normalize or ai-generation breakers
- Each queue has its own failure counter and timer
- Outbox relay skips entries destined for a queue with OPEN breaker; processes entries for healthy queues

### 1.2 Database Connection Circuit Breaker

```typescript
// src/infrastructure/circuit-breaker/db-circuit-breaker.ts
interface DbCircuitBreakerConfig {
  failureThreshold: 3;         // 3 consecutive connection timeouts
  failureWindow: 30_000;       // Within 30s window
  openBehavior: 'fail-fast';   // Return 503 immediately
  halfOpenWindow: 10_000;      // 10s before health probe
  recoveryCondition: 'SELECT 1 succeeds within 2s';
  healthQueryTimeout: 2_000;   // 2s timeout for health check query
}
```

**Behavior During DB Outage:**

```
Normal Operation (CLOSED)
  |
  | 3 connection timeouts within 30s
  v
Circuit OPEN
  |
  | All requests receive 503 { code: 'DB_UNAVAILABLE' } within 100ms
  | No pool acquisition attempts (prevents pool exhaustion)
  |
  | 10s elapsed
  v
Circuit HALF_OPEN
  |
  | Health probe: SELECT 1 (timeout 2s)
  |
  +-- Success -> CLOSED (resume normal operations)
  +-- Failure -> OPEN (reset 10s timer)
```

**Integration with RDS Multi-AZ Failover:**
- RDS failover takes 30-60s
- Circuit opens after 3 failures (~5-10s into failover)
- Half-open probes every 10s (3-6 probes during typical failover)
- Service resumes within 10s of failover completion
- Total unavailability: ~40-90s (within 99.5% budget)

### 1.3 Circuit Breaker Observability

```typescript
// CloudWatch metrics emitted on every state transition
const circuitMetrics = [
  {
    MetricName: 'CircuitBreakerState',
    Dimensions: [
      { Name: 'Component', Value: 'sqs-url-import' },
    ],
    Value: stateToNumber(state), // 0=CLOSED, 1=HALF_OPEN, 2=OPEN
  },
];

// CloudWatch Alarm: any circuit OPEN > 5 minutes
new cloudwatch.Alarm(this, 'CircuitBreakerAlert', {
  metric: circuitBreakerMetric.with({ statistic: 'Maximum' }),
  threshold: 2, // OPEN state
  evaluationPeriods: 5,
  datapointsToAlarm: 5, // 5 consecutive minutes
  alarmDescription: 'Circuit breaker OPEN > 5 minutes',
  actionsEnabled: true,
  alarmActions: [onCallTopic],
});
```

---

## 2. Retry Policy

### 2.1 SQS Operations (Outbox Relay)

| Layer | Max Retries | Backoff | Jitter | Non-Retryable |
|---|---|---|---|---|
| AWS SDK (built-in) | 3 | Exponential: 100ms base, 20s max | Full jitter | InvalidParameterValue, QueueDoesNotExist |
| Application (relay attempts) | 5 per entry | Per BR-JC-23: min(30s * 2^attempt, 900s) | +/- 20% | N/A (circuit breaker handles persistent failures) |

```typescript
// Application-level retry tracking per outbox entry
async relayEntry(entry: JobOutboxEntry): Promise<void> {
  try {
    await this.sqsCircuitBreaker.execute(entry.queueUrl, async () => {
      await this.sqsClient.send(new SendMessageCommand({
        QueueUrl: entry.queueUrl,
        MessageBody: JSON.stringify(entry.messageBody),
        MessageGroupId: entry.messageGroupId,
        MessageDeduplicationId: entry.deduplicationId,
      }));
    });
    // Success: mark processed, update async_job to QUEUED
    await this.markRelayed(entry);
  } catch (error) {
    if (error instanceof CircuitOpenError) {
      // Skip this entry; circuit is open for this queue
      return;
    }
    entry.relayAttempts++;
    entry.lastRelayError = error.message;
    entry.lastRelayAt = new Date();

    if (entry.relayAttempts >= 5) {
      // Escalate: mark job as QUEUE_FAILED (terminal)
      await this.escalateToQueueFailed(entry);
    } else {
      // Save attempt count; retry on next poll cycle
      await this.updateRelayAttempt(entry);
    }
  }
}
```

### 2.2 Database Operations

| Scenario | Max Retries | Backoff | Trigger Condition |
|---|---|---|---|
| CAS version conflict | 1 re-read + re-evaluate | 0ms (immediate) | PostgreSQL error: rows affected = 0 with expected version |
| Connection reset (failover) | 3 | Exponential: 500ms, 1s, 2s | Connection terminated unexpectedly (ECONNRESET) |
| Serialization failure (40001) | 2 | 0ms then 100ms | PostgreSQL serialization_failure error code |
| Statement timeout | 0 (no retry) | N/A | Query cancelled after 10s -- investigate, do not retry |

```typescript
// src/infrastructure/db/retry-strategy.ts
async withRetry<T>(fn: () => Promise<T>, options: RetryOptions): Promise<T> {
  let lastError: Error;
  for (let attempt = 0; attempt <= options.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!this.isRetryable(error)) throw error;
      if (attempt < options.maxRetries) {
        const delay = options.backoff(attempt);
        if (delay > 0) await sleep(delay);
      }
    }
  }
  throw lastError!;
}

private isRetryable(error: any): boolean {
  // Connection errors (retryable)
  if (error.code === 'ECONNRESET' || error.code === 'ECONNREFUSED') return true;
  // Serialization failure (retryable)
  if (error.code === '40001') return true;
  // Statement timeout (NOT retryable -- investigate)
  if (error.code === '57014') return false;
  // Unique constraint violation (NOT retryable)
  if (error.code === '23505') return false;
  return false;
}
```

### 2.3 Startup Retries

| Operation | Max Retries | Backoff | On Exhaustion |
|---|---|---|---|
| Secrets Manager GetSecretValue | 3 | Exponential: 1s, 2s, 4s + full jitter | Task fails to start; ECS re-creates task |
| SSM GetParameter | 3 | Exponential: 1s, 2s, 4s + full jitter | Task fails to start |
| Initial DB connection | 5 | Exponential: 1s, 2s, 4s, 8s, 16s | Task fails to start |

---

## 3. Health Check Endpoint Design

### 3.1 Liveness Probe

```typescript
// src/health/health.controller.ts
@Controller('health')
export class HealthController {
  @Get('liveness')
  @HealthCheck()
  liveness() {
    // Only checks: is the process alive and event loop responsive?
    return { status: 'ok', uptime: process.uptime() };
  }
}
```

| Attribute | Value |
|---|---|
| Path | GET /health/liveness |
| Response (healthy) | `{"status":"ok","uptime":12345}` |
| Timeout | 5s (if no response, event loop is stuck) |
| ECS health check interval | 10s |
| Unhealthy threshold | 3 consecutive failures |
| Failure action | ECS stops and replaces task |

### 3.2 Readiness Probe

```typescript
@Get('readiness')
@HealthCheck()
async readiness() {
  const dbHealth = await this.checkDatabase();
  const sqsHealth = await this.checkSqs();

  const status = (dbHealth.up && sqsHealth.up) ? 'ok' : 'degraded';
  const httpStatus = status === 'ok' ? 200 : 503;

  return {
    status,
    dependencies: {
      database: dbHealth.up ? 'up' : 'down',
      sqs: sqsHealth.up ? 'up' : 'down',
    },
    checks: {
      database: { latencyMs: dbHealth.latencyMs, error: dbHealth.error },
      sqs: { latencyMs: sqsHealth.latencyMs, error: sqsHealth.error },
    },
  };
}

private async checkDatabase(): Promise<HealthCheckResult> {
  const start = Date.now();
  try {
    await this.pool.query('SELECT 1', [], { timeout: 2000 });
    return { up: true, latencyMs: Date.now() - start };
  } catch (error) {
    return { up: false, latencyMs: Date.now() - start, error: error.message };
  }
}

private async checkSqs(): Promise<HealthCheckResult> {
  const start = Date.now();
  try {
    await this.sqsClient.send(new GetQueueAttributesCommand({
      QueueUrl: this.primaryQueueUrl,
      AttributeNames: ['QueueArn'],
    }));
    return { up: true, latencyMs: Date.now() - start };
  } catch (error) {
    return { up: false, latencyMs: Date.now() - start, error: error.message };
  }
}
```

| Attribute | Value |
|---|---|
| Path | GET /health/readiness |
| Response (ready) | `{"status":"ok","dependencies":{"database":"up","sqs":"up"}}` |
| Response (not ready) | `{"status":"degraded","dependencies":{"database":"up","sqs":"down"}}` (HTTP 503) |
| ALB health check interval | 15s |
| Unhealthy threshold | 2 consecutive failures |
| Failure action | ALB deregisters target; no traffic routed |

### 3.3 Detailed Health (Internal/Operator Only)

```typescript
@Get('detailed')
@UseGuards(InternalNetworkGuard) // Only accessible from internal ALB/VPC
async detailed() {
  return {
    status: 'ok',
    version: process.env.APP_VERSION,
    uptime: process.uptime(),
    pool: {
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
    },
    outbox: {
      pendingCount: await this.outboxRepo.getPendingCount(),
      oldestEntryAge: await this.outboxRepo.getOldestEntryAgeMs(),
    },
    reconcilers: {
      outboxRelay: { lastRunAt: this.outboxRelay.lastRunAt, lastDurationMs: this.outboxRelay.lastDurationMs },
      leaseExpiry: { lastRunAt: this.leaseReconciler.lastRunAt, lastDurationMs: this.leaseReconciler.lastDurationMs },
      dlqReconciler: { lastRunAt: this.dlqReconciler.lastRunAt, lastDurationMs: this.dlqReconciler.lastDurationMs },
    },
    circuitBreakers: {
      database: this.dbCircuitBreaker.getState(),
      sqsUrlImport: this.sqsCircuitBreaker.getState('url-import'),
      sqsResumeNormalize: this.sqsCircuitBreaker.getState('resume-normalize'),
      sqsAiGeneration: this.sqsCircuitBreaker.getState('ai-generation'),
    },
    memory: process.memoryUsage(),
    eventLoopLag: await this.getEventLoopLag(),
  };
}
```

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Matrix

| Dependency Failure | What Degrades | What Fails Fast | User-Visible Impact |
|---|---|---|---|
| SQS unavailable (all queues) | Job dispatch (stays in QUEUE_PENDING) | Nothing -- submissions succeed via outbox | Status shows "queued, processing delayed"; no data loss |
| SQS unavailable (single queue) | Dispatch for that job type only | Nothing | Only affected job type delayed; others proceed normally |
| RDS failover (30-60s) | All operations (circuit breaker OPEN) | All API requests (503 DB_UNAVAILABLE) | Brief 503 responses; auto-recovery within 90s |
| RDS slow queries | Latency increase; pool pressure | Requests exceeding 10s statement_timeout | Some requests timeout; auto-scale adds capacity |
| Single ECS task crash | Capacity reduced 50% (if 2 tasks) | Nothing (ALB routes to healthy task) | Zero client-visible errors |
| Outbox relay logic error | Job dispatch (outbox grows) | Nothing -- HTTP API unaffected | Jobs stuck in QUEUE_PENDING; alert fires |
| Lease reconciler failure | Expired leases not reclaimed (temp) | Nothing | Jobs may appear stuck in RUNNING; self-heals next cycle |
| Secrets Manager outage | New task starts (cannot get credentials) | New task startup only | Running tasks unaffected; new tasks retry 3 times |

### 4.2 SQS Degradation Flow

```
SQS Unavailable
  |
  t=0s: First relay failure
  t=2s: Second relay attempt (poll cycle)
  t=4s: Third relay attempt
  t=6s: Fourth relay attempt
  t=8s: Fifth relay attempt -> Circuit OPEN for affected queue
  |
  Outbox entries accumulate (one per job submission)
  Outbox depth alarm at > 200 entries (~60s at 50 RPS)
  |
  t=30s+: Circuit HALF_OPEN -> probe attempt
  |
  SQS recovers:
    Circuit CLOSED -> relay processes backlog
    50 entries/batch, 25 batches/s capacity -> drains 1250/s
    200 entry backlog cleared in < 1 second
  |
  SQS stays down > 30 minutes:
    Jobs approaching deadline_at transition to FAILED by lease expiry reconciler
    User sees FAILED with error code: QUEUE_DELIVERY_DELAYED
    No infinite waiting -- deterministic timeout
```

### 4.3 Database Degradation Flow

```
RDS Failover Initiated
  |
  t=0s: Primary instance marked unhealthy
  t=0-5s: First connection errors observed
  t=5-10s: 3 consecutive timeouts -> DB circuit breaker OPEN
  |
  t=10-60s: All requests fail-fast with 503 (< 100ms response time)
  |           No pool exhaustion (circuit prevents acquisition)
  |           ALB health check: /health/readiness returns 503
  |           ALB deregisters task from target group after 2 failures (30s)
  |
  t=30-60s: RDS standby promoted to primary
  t=60-70s: Circuit HALF_OPEN -> health probe (SELECT 1)
  t=70s: SUCCESS -> Circuit CLOSED
  |
  t=70-85s: ALB re-registers task (next health check passes)
  |
  Total impact: 70-85s of 503 responses (if 2+ tasks, only affected task)
  Data loss: ZERO (RDS synchronous replication to standby)
```

---

## 5. Failover Strategy

### 5.1 RDS Multi-AZ Configuration

```typescript
// CDK: RDS Multi-AZ
const dbInstance = new rds.DatabaseInstance(this, 'JobControlDb', {
  engine: rds.DatabaseInstanceEngine.postgres({
    version: rds.PostgresEngineVersion.VER_16,
  }),
  instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MEDIUM),
  multiAz: true,              // Synchronous replication to standby
  storageEncrypted: true,
  storageType: rds.StorageType.GP3,
  allocatedStorage: 20,
  maxAllocatedStorage: 100,   // Auto-scaling storage
  backupRetention: Duration.days(7),
  deletionProtection: true,
  vpc,
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
  securityGroups: [dbSecurityGroup],
  parameterGroup: new rds.ParameterGroup(this, 'PgParams', {
    engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
    parameters: {
      'shared_preload_libraries': 'pg_stat_statements',
      'log_min_duration_statement': '1000', // Log queries > 1s
    },
  }),
});
```

**Failover Sequence:**
1. Primary AZ failure detected
2. RDS promotes standby (30-60s)
3. DNS endpoint resolves to new primary (same endpoint, no config change)
4. Application pool detects connection errors
5. DB circuit breaker opens (fail-fast)
6. Pool automatically reconnects to new primary
7. Circuit breaker closes after successful health probe
8. Traffic resumes

### 5.2 ECS Task Failover

| Event | Detection | Recovery | Impact |
|---|---|---|---|
| Task crash (OOM, unhandled exception) | ECS health check (10s interval, 3 failures = 30s) | ECS launches replacement (30-60s) | With 2 tasks: zero impact (ALB routes to healthy task) |
| Task stuck (event loop blocked) | Liveness probe timeout (5s, 3 failures) | ECS kills and replaces | Liveness detects within 35s; replacement within 60s |
| AZ failure | ECS detects task unhealthy | Launches tasks in remaining AZ | Tasks spread across AZs via placement strategy |

```typescript
// ECS placement strategy: spread across AZs
service.addPlacementStrategies(
  ecs.PlacementStrategy.spreadAcross(ecs.BuiltInAttributes.AVAILABILITY_ZONE),
);
```

### 5.3 SQS Durability (No Failover Needed)

SQS FIFO queues are regionally redundant (cross-AZ by design). No application-level failover required.
- Messages durably stored across multiple AZs
- No single-AZ failure causes message loss
- Outbox pattern ensures no message is lost even during SQS regional outage (entries remain in PostgreSQL)

---

## 6. Backup and Restore Strategy

### 6.1 RDS Automated Backups

| Parameter | Value |
|---|---|
| Automated backup | Enabled |
| Backup window | 03:00-04:00 UTC (low traffic) |
| Retention period | 7 days |
| Point-in-time recovery (PITR) | Enabled; 5-minute granularity |
| Cross-AZ backup | Multi-AZ synchronous replication |
| RPO | 5 minutes (via PITR); well within NFR-REL-003 (24 hours) |
| RTO | < 30 minutes (target); well within NFR-REL-002 (4 hours) |

### 6.2 Restore Procedures

**Scenario A: Accidental Data Deletion**

```
1. Identify time of deletion from job_event_log or CloudWatch Logs
2. Create PITR restore to new instance (time = deletion - 1 min)
3. Compare affected records between production and restored instance
4. INSERT missing records into production from restored instance
5. Validate state machine consistency (no orphaned states)
6. Destroy temporary restored instance
7. Document in incident report

Timeline: ~30 minutes
Data loss: 0-5 minutes (PITR granularity)
```

**Scenario B: Bad Migration**

```
1. Detect migration failure (application errors, constraint violations)
2. Execute reverse migration script (tested pre-deployment)
3. If reverse migration fails: PITR to pre-migration timestamp
4. Verify application health post-rollback
5. Fix migration script
6. Re-attempt in isolated environment first

Timeline: ~15 minutes (reverse migration) or ~30 minutes (PITR)
Data loss: Zero if reverse migration succeeds; 0-5 min if PITR needed
```

**Scenario C: Full Disaster Recovery**

```
1. Restore latest automated snapshot to new RDS instance
2. Update Secrets Manager with new endpoint
3. Redeploy ECS tasks (pick up new secret)
4. Verify health checks pass
5. Resume traffic via ALB target group

Timeline: < 30 minutes (within 4-hour RTO)
Data loss: Up to 24 hours (snapshot age) -- mitigated by PITR if available
```

### 6.3 SQS Message Recovery

| Scenario | Recovery Path |
|---|---|
| Messages stuck (workers down) | Visibility timeout expires; messages become visible; new/fixed workers claim them |
| Messages in DLQ | DLQ reconciler ingests to job_dlq_record; operator resolves |
| Queue accidentally deleted | Recreate via CDK deploy; outbox relay resumes from QUEUE_PENDING entries in DB |
| Regional SQS outage | Outbox entries accumulate; relay auto-resumes when SQS recovers |

### 6.4 Validation Requirements

| Validation | Frequency | Method |
|---|---|---|
| Restore drill | Quarterly | Restore snapshot to isolated instance; verify data integrity, connectivity, state machine consistency |
| Migration rollback test | Every deployment | Execute reverse migration in isolated environment before production deployment |
| PITR test | Quarterly (combined with restore drill) | Restore to specific timestamp; verify expected data present |
| Runbook update | After each drill | Document actual steps, timing, and deviations |

---

## 7. Failure Detection and Recovery Timing

| Failure | Detection Time | Recovery Time | Total Impact | Client Impact |
|---|---|---|---|---|
| Single ECS task crash | 20s (ALB health check) | 60s (new task launch + readiness) | 80s | Zero (with min 2 tasks) |
| RDS Multi-AZ failover | 5-10s (connection errors) | 30-60s (promotion) + 10s (circuit re-close) | 45-80s | 503 responses during failover |
| SQS single-queue outage | 5s (relay failure) | Depends on AWS | Jobs delayed, not lost | Status shows QUEUE_PENDING |
| Expired worker lease | 30s (reconciler interval) | Immediate CAS transition | Variable (lease duration + 30s) | Job retried or failed |
| Outbox relay stuck | 120s (depth alarm) | Manual investigation or task restart | 2-5 min | Jobs delayed |
| Pool exhaustion | Immediate (5s acquire timeout) | Scale-out (120s) or fix cause | 2-3 min | Some requests timeout |

---

## 8. Deployment Safety

### 8.1 Rolling Deployment Configuration

```typescript
// ECS rolling update
{
  minHealthyPercent: 50,   // At least 1 of 2 tasks healthy during deploy
  maxHealthyPercent: 200,  // Allow 4 tasks during deployment (old + new)
  circuitBreaker: {
    enable: true,
    rollback: true,        // Auto-rollback if new tasks fail health checks
  },
  healthCheckGracePeriod: 60, // 60s before health checks count against new task
}
```

### 8.2 Zero-Downtime Deployment Sequence

```
1. ECS launches new task(s) with updated image
2. New tasks pass liveness (10s) then readiness (15s) health checks
3. ALB registers new targets (after grace period)
4. ALB deregisters old targets (30s drain)
5. Old tasks receive SIGTERM
6. Old tasks drain in-flight requests (30s)
7. Old tasks shut down (reconcilers stopped, pool closed)
8. Deployment complete

Total: ~2-3 minutes | Client impact: Zero
```

### 8.3 Deployment Rollback Trigger

| Condition | Action |
|---|---|
| New task fails readiness 3 times | ECS circuit breaker triggers automatic rollback |
| Error rate > 5% within 5 minutes of deployment | CloudWatch alarm; manual rollback decision |
| Latency P95 > 2x baseline | CloudWatch alarm; manual investigation |
