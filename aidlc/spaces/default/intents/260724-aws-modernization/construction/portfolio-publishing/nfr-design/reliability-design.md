# Reliability Design -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Reliability Requirements | `construction/portfolio-publishing/nfr-requirements/reliability-requirements.md` |
| Performance Requirements | `construction/portfolio-publishing/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Logic Model | `construction/portfolio-publishing/functional-design/business-logic-model.md` |

---

## 1. Circuit Breaker Configuration

### 1.1 Implementation Library

Use a lightweight in-process circuit breaker (e.g., `opossum` npm package or custom implementation):

```typescript
import CircuitBreaker from 'opossum';

// Factory for creating configured circuit breakers
function createBreaker<T>(fn: (...args: any[]) => Promise<T>, options: BreakerOptions): CircuitBreaker<T> {
  const breaker = new CircuitBreaker(fn, options);
  breaker.on('open', () => metrics.increment(`circuit.${options.name}.open`));
  breaker.on('halfOpen', () => metrics.increment(`circuit.${options.name}.halfOpen`));
  breaker.on('close', () => metrics.increment(`circuit.${options.name}.close`));
  breaker.on('fallback', () => metrics.increment(`circuit.${options.name}.fallback`));
  return breaker;
}
```

### 1.2 CloudFront Invalidation Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Name | `cloudfront-invalidation` | |
| Failure threshold | 5 consecutive failures OR 50% failure rate in 60s rolling window | CF API transient errors should not cascade to publish operations |
| Timeout per call | 10s | CF API should respond quickly; timeout counts as failure |
| Reset timeout (OPEN -> HALF-OPEN) | 30s | Short probe interval; CF recovery is typically fast |
| Half-open success threshold | 2 consecutive successes | Confirm stable recovery before full traffic |
| Volume threshold | 3 requests in window | Avoid opening on low-traffic periods with single failure |
| Fallback behavior | Log warning + emit metric + return success (publish is not blocked) | Content freshness degrades to TTL expiry (24h max) |

```typescript
const cfInvalidationBreaker = createBreaker(
  (paths: string[]) => this.cloudFrontClient.send(new CreateInvalidationCommand({ ... })),
  {
    name: 'cloudfront-invalidation',
    timeout: 10_000,
    errorThresholdPercentage: 50,
    resetTimeout: 30_000,
    rollingCountTimeout: 60_000,
    volumeThreshold: 3,
    fallback: (paths) => {
      logger.warn('CloudFront invalidation circuit OPEN; relying on TTL expiry', { paths });
      metrics.increment('cdn.invalidation.fallback');
      return { status: 'degraded', message: 'invalidation deferred to TTL' };
    },
  }
);
```

### 1.3 Bedrock API Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Name | `bedrock-generation` | |
| Failure threshold | 3 consecutive failures OR 60% failure rate in 120s window | Bedrock throttling or outage wastes SQS messages |
| Timeout per call | 120s | Generation can take 60-120s legitimately |
| Reset timeout (OPEN -> HALF-OPEN) | 60s | Bedrock recovery may take longer; avoid premature probes |
| Half-open success threshold | 1 successful generation | Single success confirms recovery |
| Volume threshold | 2 requests in window | |
| Fallback behavior | Return FAILED status; mark generation as FAILED; emit alert | User sees "generation temporarily unavailable" |

```typescript
const bedrockBreaker = createBreaker(
  (payload) => this.bedrockClient.send(new InvokeModelCommand({ ... })),
  {
    name: 'bedrock-generation',
    timeout: 120_000,
    errorThresholdPercentage: 60,
    resetTimeout: 60_000,
    rollingCountTimeout: 120_000,
    volumeThreshold: 2,
    fallback: () => {
      logger.error('Bedrock circuit OPEN; generation unavailable');
      throw new ServiceUnavailableException({
        code: 'GENERATION_UNAVAILABLE',
        retryAfter: 120,
        message: 'AI generation is temporarily unavailable. You can continue editing manually.',
      });
    },
  }
);
```

### 1.4 Identity Service Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Name | `identity-handle-lookup` | |
| Failure threshold | 5 failures in 30s window | Identity service is same VPC; failures are unusual |
| Timeout per call | 3s | Internal service call should be fast |
| Reset timeout (OPEN -> HALF-OPEN) | 15s | Same VPC; expect fast recovery |
| Half-open success threshold | 1 success | |
| Fallback behavior | Return cached handle (LRU cache); if no cached value, reject operation with 503 | Existing operations degrade gracefully; new creates fail safe |

---

## 2. Retry Policy

### 2.1 Database Operations

```typescript
// Database retry configuration
const dbRetryPolicy = {
  maxRetries: 2,              // total 3 attempts
  backoff: [100, 500],        // fixed delays: 100ms, 500ms
  jitter: 50,                 // +/- 50ms uniform random
  retryableErrors: new Set([
    '08006',  // connection_failure
    '08001',  // sqlclient_unable_to_establish_sqlconnection
    '57P01',  // admin_shutdown
    '40001',  // serialization_failure
    '40P01',  // deadlock_detected
    '57014',  // query_cancelled (statement_timeout)
  ]),
  nonRetryableErrors: new Set([
    '23505',  // unique_violation (constraint)
    '23503',  // foreign_key_violation
    '23514',  // check_violation
    '42501',  // insufficient_privilege
    '28P01',  // invalid_password
  ]),
};

async function withDbRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt <= dbRetryPolicy.maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const pgCode = error.code;
      if (dbRetryPolicy.nonRetryableErrors.has(pgCode)) throw error;
      if (!dbRetryPolicy.retryableErrors.has(pgCode)) throw error;
      if (attempt === dbRetryPolicy.maxRetries) throw error;

      const delay = dbRetryPolicy.backoff[attempt]
        + Math.random() * dbRetryPolicy.jitter * 2 - dbRetryPolicy.jitter;
      await sleep(delay);
      metrics.increment('db.retry', { attempt: attempt + 1, code: pgCode });
    }
  }
}
```

### 2.2 SQS Send (Generation Dispatch)

```typescript
const sqsSendRetryPolicy = {
  maxRetries: 3,                          // total 4 attempts
  backoff: (attempt: number) => {         // exponential: 200ms, 800ms, 3200ms
    const base = 200 * Math.pow(4, attempt);
    return Math.random() * base;          // full jitter (0 to base)
  },
  retryableStatusCodes: [429, 500, 503],
  nonRetryableStatusCodes: [400, 403],    // invalid param, access denied
};
```

### 2.3 SQS Consumer (Generation Processing)

| Level | Mechanism | Behavior |
|---|---|---|
| Within-message retry | Application-level (Bedrock call) | 2 retries with exponential backoff: 5s, 20s (full jitter) |
| Message redelivery | SQS visibility timeout expiry | Message becomes visible after 300s; re-consumed |
| Dead letter queue | After 3 total receives (`maxReceiveCount: 3`) | Message moved to DLQ; alarm triggered |

### 2.4 CloudFront Invalidation

```typescript
const cfRetryPolicy = {
  maxRetries: 3,              // total 4 attempts
  backoff: [1000, 4000, 16000], // exponential with jitter: 1s, 4s, 16s
  jitterPercent: 25,          // +/- 25%
  retryableErrors: ['ThrottlingException', 'InternalFailure', 'ServiceUnavailable'],
  onExhausted: 'log_and_continue', // non-blocking; CDN staleness bounded at 24h
};
```

### 2.5 S3 Operations

Delegated to AWS SDK v3 built-in retry strategy:

```typescript
const s3Client = new S3Client({
  maxAttempts: 3,                   // AWS SDK default
  retryStrategy: new StandardRetryStrategy(3), // exponential backoff with jitter
});
```

---

## 3. Health Check Endpoint Design

### 3.1 Liveness Probe

```typescript
@Controller('health')
export class HealthController {
  @Get('live')
  @Public() // no auth required
  live(): { status: string; timestamp: string } {
    return {
      status: 'alive',
      timestamp: new Date().toISOString(),
    };
  }
}
```

| Parameter | Value |
|---|---|
| Path | `GET /health/live` |
| Response | `200 OK` `{"status":"alive","timestamp":"..."}` |
| Timeout | 3s |
| Interval | 10s |
| Failure threshold | 3 consecutive failures -> ECS task restart |
| Checks | Process running + event loop responsive (implicit: responds to HTTP) |
| Does NOT check | Database, SQS, S3, external services |

### 3.2 Readiness Probe

```typescript
@Get('ready')
@Public()
async ready(): Promise<HealthResponse> {
  const checks = await Promise.allSettled([
    this.checkDatabase(),
    this.checkSqs(),
    this.checkS3(),
  ]);

  const results = {
    database: this.toCheckResult(checks[0]),
    sqs: this.toCheckResult(checks[1]),
    s3: this.toCheckResult(checks[2]),
  };

  // Database is critical -- if down, task is not ready
  const isCriticalDown = results.database.status === 'down';
  const status = isCriticalDown ? 'not_ready' : 
    Object.values(results).some(r => r.status === 'down') ? 'degraded' : 'ready';

  const response: HealthResponse = {
    status,
    timestamp: new Date().toISOString(),
    checks: results,
  };

  if (isCriticalDown) {
    throw new ServiceUnavailableException(response); // 503
  }
  return response; // 200 (ready or degraded)
}

private async checkDatabase(): Promise<void> {
  const start = performance.now();
  await this.db.execute(sql`SELECT 1`); // simple connectivity check
  const latencyMs = performance.now() - start;
  if (latencyMs > 1000) throw new Error(`DB slow: ${latencyMs}ms`);
}

private async checkSqs(): Promise<void> {
  await this.sqsClient.send(new GetQueueAttributesCommand({
    QueueUrl: this.queueUrl,
    AttributeNames: ['ApproximateNumberOfMessages'],
  }));
}

private async checkS3(): Promise<void> {
  await this.s3Client.send(new HeadBucketCommand({ Bucket: this.bucketName }));
}
```

| Parameter | Value |
|---|---|
| Path | `GET /health/ready` |
| Response (ready) | `200 OK` with checks detail |
| Response (degraded) | `200 OK` with degraded status (task still serves traffic) |
| Response (not ready) | `503 Service Unavailable` |
| Timeout | 5s |
| Interval | 15s |
| Failure threshold | 2 consecutive failures -> deregister from ALB |
| Critical dependency | Database (503 if DB unreachable) |
| Non-critical | SQS, S3 (degraded but still serves reads/writes) |

### 3.3 Deep Health Check

```typescript
@Get('deep')
@Public() // internal network only (not exposed to ALB; called by synthetic monitor)
async deep(): Promise<DeepHealthResponse> {
  const testPortfolioId = crypto.randomUUID();
  const testUserId = 'synthetic-monitor-user-id'; // dedicated test user

  // Full request path validation
  const steps = [];
  try {
    // 1. Create test portfolio
    await this.portfolioService.create(testUserId, { slug: `health-${testPortfolioId.slice(0, 8)}`, title: 'Health Check' });
    steps.push({ step: 'create', status: 'pass' });

    // 2. Read back
    const portfolio = await this.portfolioService.findBySlug(testUserId, `health-${testPortfolioId.slice(0, 8)}`);
    steps.push({ step: 'read', status: portfolio ? 'pass' : 'fail' });

    // 3. Delete
    await this.portfolioService.delete(testUserId, portfolio.portfolioId);
    steps.push({ step: 'delete', status: 'pass' });

    return { status: 'healthy', timestamp: new Date().toISOString(), steps };
  } catch (error) {
    steps.push({ step: 'error', status: 'fail', message: error.message });
    throw new ServiceUnavailableException({ status: 'unhealthy', steps });
  }
}
```

| Parameter | Value |
|---|---|
| Schedule | Every 5 minutes (CloudWatch Synthetics canary) |
| Timeout | 30s |
| Alert | 2 consecutive failures -> SNS alert |

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Matrix

| Dependency Failed | Affected Operations | Unaffected Operations | User Experience |
|---|---|---|---|
| CloudFront invalidation API | Content freshness (max 24h stale) | All CRUD, publish, read, generation | Transparent; eventual consistency |
| Bedrock (AI service) | AI generation dispatch + processing | All CRUD, publish, read, assets | "AI generation temporarily unavailable" |
| SQS (generation queue) | New AI generation dispatch | All CRUD, publish, read, assets | "AI generation temporarily unavailable" |
| S3 (asset storage) | New uploads, asset confirmation | All CRUD, publish, read (CDN cached), generation | "File upload temporarily unavailable" |
| RDS (database) | All write operations | Public reads (CDN cached only) | "Service temporarily unavailable" (503); published portfolios accessible |
| Identity service | Handle lookup for new portfolios | All operations using cached handles | New portfolio create fails; existing operations use cache |

### 4.2 Degradation Implementation

```typescript
@Injectable()
export class DegradationAwareService {
  // Publish succeeds even when CF invalidation fails
  async publishPortfolio(userId: string, portfolioId: string, dto: PublishDto): Promise<PublishResult> {
    // Critical path: DB transaction (must succeed)
    const result = await this.db.transaction(async (tx) => {
      // ... publish logic, CAS update, upsert view
      return { publicUrl, publicationRevision };
    });

    // Non-critical: CDN invalidation (fire-and-forget with circuit breaker)
    this.cdnInvalidation.invalidate([`/p/${result.handle}/${result.slug}*`])
      .catch(err => logger.warn('CDN invalidation failed; degraded freshness', { err }));

    return result; // Return success regardless of CF invalidation outcome
  }

  // Generation dispatch with circuit breaker protection
  async dispatchGeneration(userId: string, portfolioId: string): Promise<DispatchResult> {
    // Check Bedrock circuit breaker BEFORE sending to SQS
    if (this.bedrockBreaker.opened) {
      throw new ServiceUnavailableException({
        code: 'GENERATION_UNAVAILABLE',
        retryAfter: 120,
        message: 'AI generation is temporarily unavailable. You can continue editing manually.',
      });
    }

    // SQS send with retry
    try {
      await this.sqsClient.send(new SendMessageCommand({ ... }));
    } catch (error) {
      throw new ServiceUnavailableException({
        code: 'GENERATION_UNAVAILABLE',
        message: 'AI generation is temporarily unavailable. Please try again in a few minutes.',
      });
    }

    return { jobId, status: 'GENERATING' };
  }
}
```

### 4.3 Partial Failure Contracts

| Scenario | Contract | User Impact |
|---|---|---|
| Publish: DB commits, CF invalidation fails | Publish is successful; stale CDN bounded by 24h TTL | None visible; eventual CDN update |
| Delete: DB cascade succeeds, S3 cleanup fails | Delete successful; S3 cleanup retried via async queue | None; orphaned objects cleaned within 24h |
| Generation: SQS sent, consumer crashes | Message redelivers after visibility timeout (300s) | Generation takes longer; eventually succeeds or DLQs |
| Upload: pre-signed URL issued, client fails to upload | PENDING asset remains; cleanup reaper removes after 1h | No impact; abandoned upload cleaned automatically |
| Handle change: some portfolios updated, task dies mid-batch | Remaining portfolios updated on event retry or next sync | Temporary handle inconsistency for affected portfolios |

---

## 5. Failover Strategy

### 5.1 ECS Task Failover

| Scenario | Detection | Recovery | RTO |
|---|---|---|---|
| Single task crash | ALB health check (15s interval, 2 failures) | ALB routes to surviving task; ECS launches replacement | < 60s (detection) + 30s (new task boot) |
| Both tasks crash | ALB returns 503; ECS min capacity triggers both replacements | ECS launches 2 new tasks | < 90s |
| Deployment failure | ECS circuit breaker detects unhealthy new tasks | Automatic rollback to previous task definition | < 120s |

### 5.2 RDS Failover (Multi-AZ)

| Scenario | Detection | Recovery | RTO |
|---|---|---|---|
| Primary instance failure | RDS automatic failover to standby | DNS endpoint updates; application reconnects | < 120s (RDS failover time) |
| Connection pool reconnection | Pool detects broken connections (`maxLifetimeMillis: 1800s`) | Pool creates new connections to new primary | < 5s after DNS propagation |
| Application behavior during failover | Readiness probe returns 503; task deregistered from ALB | Task re-registered after DB connectivity restores | Requests fail for ~120s; CDN serves cached reads |

```typescript
// Connection pool handles RDS failover via maxLifetimeMillis
// Additionally, on connection error:
pool.on('error', (err) => {
  logger.error('Pool connection error; may indicate failover', { error: err.message });
  // Pool automatically replaces dead connections on next acquire
});
```

### 5.3 SQS Failover

SQS is a managed service with built-in redundancy. No application-level failover needed.

| Scenario | Behavior |
|---|---|
| SQS temporary unavailability | SDK retries (3 attempts); if exhausted, dispatch returns 503 |
| Message processing failure | Message becomes visible after visibility timeout; re-consumed |
| Consumer crash | Same as above; message redelivers to any available consumer |

---

## 6. Backup and Restore Strategy

### 6.1 Database Backup (RDS)

| Parameter | Value | Mechanism |
|---|---|---|
| Automated snapshots | Daily at low-traffic window | RDS automated backup |
| Point-in-time recovery (PITR) | Continuous (5-min granularity) | RDS transaction log archiving |
| Retention | 7 days | RDS backup retention setting |
| Cross-region copy | Not required (single region per project constraints) | N/A |
| Restore target | New RDS instance in same VPC | CDK stack for restore; or manual via console |

### 6.2 S3 Asset Backup

| Parameter | Value | Mechanism |
|---|---|---|
| Versioning | Enabled | S3 bucket versioning |
| Non-current version retention | 30 days | S3 lifecycle rule |
| Delete protection | 7-day delete marker retention | Lifecycle rule delays permanent deletion |
| Cross-region replication | Not required | N/A |

### 6.3 Restore Procedures

**Scenario A: Single Portfolio Data Corruption**

```
1. Identify corruption timestamp from audit logs
2. Create RDS PITR restore to new instance (5 min before corruption)
3. Connect to restored instance (read-only)
4. Extract affected portfolio rows:
   SELECT * FROM portfolio.portfolios WHERE portfolio_id = '<id>';
   SELECT * FROM portfolio.portfolio_assets WHERE portfolio_id = '<id>';
   SELECT * FROM portfolio.published_portfolio_views WHERE portfolio_id = '<id>';
5. Apply extracted data to production (INSERT ... ON CONFLICT UPDATE)
6. Verify portfolio integrity (version, status, assets)
7. Terminate restore instance
RTO: < 2 hours | RPO: 5 minutes (PITR granularity)
```

**Scenario B: Bulk Data Corruption**

```
1. Identify last-known-good timestamp
2. Create RDS PITR restore to new instance
3. Validate data integrity on restored instance
4. Update application connection string to restored instance (CDK deploy or config change)
5. Verify application health
6. Decommission corrupted instance
RTO: < 4 hours | RPO: 5 minutes
```

**Scenario C: S3 Asset Loss**

```
1. Identify affected assets from audit/deletion logs
2. List object versions: aws s3api list-object-versions --bucket <bucket> --prefix <prefix>
3. Restore specific versions: aws s3api get-object --version-id <id> --bucket <bucket> --key <key> <output>
4. Re-upload restored objects (same key; CDN URL unchanged)
RTO: < 1 hour | RPO: Immediate (versioning provides full history for 30 days)
```

**Scenario D: Complete Service Failure**

```
1. RDS automatic Multi-AZ failover (< 120s)
2. ECS tasks restart (health check grace period: 30s; new tasks launch within 60s)
3. Readiness probe validates DB connectivity
4. ALB re-registers healthy tasks
5. Service resumes accepting traffic
RTO: < 5 minutes (automated) | RPO: 0 (continuous replication within AZ)
```

### 6.4 Restore Verification Schedule

| Test | Frequency | Evidence Required |
|---|---|---|
| RDS PITR restore drill | Before each shared-environment deployment | Restore report: timestamps, duration, data integrity SELECT count |
| S3 version restore | Monthly | Verify specific asset version retrievable and usable |
| Full service recovery (chaos) | Quarterly | Kill all tasks + simulate DB failover; measure actual RTO |
| Backup alert verification | Monthly | Verify CloudWatch alarm fires on backup failure |

---

## 7. Data Integrity Protection During Failures

### 7.1 Transaction Boundaries

| Operation | Transaction Scope | Failure Behavior |
|---|---|---|
| Publish | Single DB transaction (CAS update + upsert view) | Atomic: both succeed or both roll back |
| Delete with cascade | Single DB transaction (FK cascades) | All related rows deleted atomically |
| Generation result application | Single DB transaction (CAS check + content update) | Atomic: revision mismatch = no partial update |
| Handle sync per portfolio | One transaction per portfolio | Partial success acceptable; remaining portfolios retried |

### 7.2 Idempotency Guarantees

| Operation | Idempotency Key | Repeat Behavior |
|---|---|---|
| Portfolio create | `(userId, slug)` UNIQUE constraint | 409 SLUG_CONFLICT on retry |
| Section update | `version` CAS field | 409 VERSION_CONFLICT if already applied |
| Publish | `publicationRevision` monotonic | Safe to retry; re-publish increments revision |
| AI draft apply | `draftId` single-use (deleted on apply) | 404 DRAFT_NOT_FOUND on retry |
| SQS message processing | `jobId` checked against `generationJobId` | Orphaned job detection; no-op if mismatch |

### 7.3 Eventual Consistency Windows

| State | Max Staleness | Resolution |
|---|---|---|
| CDN published content | 24h (TTL) after publish without invalidation | Invalidation retry + TTL expiry guarantee |
| In-process handle cache | 5s after event delivery + 300s TTL | Event-driven invalidation + TTL fallback |
| Rate limit counters | Per-task only; not globally consistent | Effective limit = configured_limit * task_count (acceptable) |
| SQS message visibility | 300s (visibility timeout) | Message redelivers if not acknowledged |
