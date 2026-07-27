# Performance Design -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Performance Requirements | `construction/job-control/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Business Logic Model | `construction/job-control/functional-design/business-logic-model.md` |
| Domain Entities | `construction/job-control/functional-design/domain-entities.md` |

---

## 1. Caching Architecture

### 1.1 Cache Tiers

| Tier | Scope | Technology | Rationale |
|---|---|---|---|
| L1: Process-local immutable config | Per-task | In-memory Map (Node.js) | Job type configuration, queue URLs, JWKS keys -- read once, never stale within task lifetime |
| L2: None (no shared cache) | N/A | N/A | CAS pattern requires DB as single source of truth; any cache of job state would cause stale reads and incorrect version conflicts |

**Decision: No Redis/ElastiCache.** The job-control service deliberately avoids an external cache tier because:
1. Job state (async_job) requires real-time CAS accuracy -- stale cache breaks version checking
2. Outbox entries are ephemeral (seconds lifetime) -- caching adds complexity without benefit
3. Lease state must be current for reconciler correctness
4. The 2-person team operational budget cannot absorb ElastiCache management

### 1.2 L1 Cache Configuration

```typescript
// src/config/job-type-config.provider.ts
@Injectable()
export class JobTypeConfigProvider implements OnModuleInit {
  private configMap: ReadonlyMap<JobType, JobTypeConfig>;

  async onModuleInit() {
    // Load once at startup from hardcoded config (not DB)
    this.configMap = Object.freeze(new Map([
      ['IMPORT_JOB_POSTING_URL', { maxAttempts: 3, leaseDurationS: 120, heartbeatIntervalS: 40, maxRelayAttempts: 5, baseRetryDelayS: 30, maxRetryDelayS: 900, sqsQueueSuffix: '-url-import' }],
      ['NORMALIZE_RESUME', { maxAttempts: 3, leaseDurationS: 180, heartbeatIntervalS: 60, maxRelayAttempts: 5, baseRetryDelayS: 30, maxRetryDelayS: 1800, sqsQueueSuffix: '-resume-normalize' }],
      ['GENERATE_TARGET_RESUME', { maxAttempts: 3, leaseDurationS: 300, heartbeatIntervalS: 100, maxRelayAttempts: 5, baseRetryDelayS: 60, maxRetryDelayS: 3600, sqsQueueSuffix: '-ai-generation' }],
      // ... remaining types
    ]));
  }

  getConfig(jobType: JobType): JobTypeConfig {
    const config = this.configMap.get(jobType);
    if (!config) throw new Error(`Unknown job type: ${jobType}`);
    return config; // 0ms lookup, no DB hit
  }
}
```

### 1.3 JWKS Key Cache

| Parameter | Value |
|---|---|
| Library | jwks-rsa |
| Cache enabled | true |
| Cache TTL | 10 minutes |
| Rate limit | 5 JWKS requests per minute |
| Key miss behavior | Fetch from Cognito JWKS endpoint, cache result |

### 1.4 Invalidation Strategy

| Cached Data | Invalidation Trigger | Mechanism |
|---|---|---|
| Job type config | Code deployment | New task starts with updated config |
| JWKS keys | Cognito key rotation | jwks-rsa detects key miss, re-fetches |
| SSM queue URLs | Infrastructure change + deploy | New task reads updated SSM values |

---

## 2. Latency Budget Allocation

### 2.1 Job Submission (Target: P50 <= 25ms, P95 <= 50ms, P99 <= 100ms)

```
Total budget: 100ms (P99)
  |
  +-- Request parsing + validation: 3ms
  |     class-validator decorators, JSONB size check
  |
  +-- Auth guard (JWT verify): 2ms
  |     Signature check against cached JWKS key (L1)
  |
  +-- Pool acquisition: 0-15ms
  |     P50: 0ms (idle connection available)
  |     P99: 15ms (all connections busy, wait for release)
  |
  +-- DB transaction (BEGIN + 2 INSERTs + COMMIT): 15-40ms
  |     INSERT async_job: 5-10ms (single row with JSONB)
  |     INSERT job_outbox: 3-5ms (single row)
  |     COMMIT + WAL flush: 5-15ms
  |
  +-- Response serialization: 2ms
  |
  +-- Framework overhead (interceptors, pipes): 3ms
  |
  = Total P50: ~25ms | P95: ~50ms | P99: ~80ms (within budget)
```

### 2.2 Job Status Poll (Target: P50 <= 10ms, P95 <= 30ms, P99 <= 60ms)

```
Total budget: 60ms (P99)
  |
  +-- Auth guard: 2ms
  +-- Pool acquisition: 0-10ms
  +-- Index scan (idx_async_job_tenant_status): 3-8ms
  |     Single-row fetch by (tenant_id, job_id) with covering index
  +-- JSONB result deserialization: 1-5ms
  |     Conditional: only if status = COMPLETED and result present
  +-- Response serialization: 1ms
  +-- Framework overhead: 2ms
  |
  = Total P50: ~8ms | P95: ~22ms | P99: ~45ms (within budget)
```

### 2.3 Measurement Strategy

```typescript
// OpenTelemetry span instrumentation per operation
@UseInterceptors(TracingInterceptor)
export class JobApplicationController {
  @Post('jobs')
  @Span('job.submit')
  async submitJob(@Body() dto: SubmitJobDto, @User() user: AuthenticatedUser) {
    // Automatic span with attributes:
    // job.type, operation='submit', tenant_id (hashed), status_code
  }
}

// Custom metrics emitted via OpenTelemetry Metrics API
const submissionLatency = meter.createHistogram('job.submission.latency_ms', {
  description: 'Job submission end-to-end latency',
  unit: 'ms',
  boundaries: [5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200],
});
```

**CloudWatch Dashboard Queries:**

| Metric | Statistic | Alarm Threshold |
|---|---|---|
| job.submission.latency_ms | P95 | > 80ms for 5 consecutive minutes |
| job.status_poll.latency_ms | P95 | > 50ms for 5 consecutive minutes |
| job.cancel.latency_ms | P95 | > 80ms for 5 consecutive minutes |
| db.pool.wait_time_ms | P99 | > 2000ms (any single request) |
| node.event_loop.lag_ms | P99 | > 100ms |

---

## 3. Connection Pooling Configuration

### 3.1 PostgreSQL Pool (pg.Pool)

```typescript
const poolConfig: PoolConfig = {
  min: 5,              // Minimum idle connections (for reconcilers + warm capacity)
  max: 20,            // Maximum connections per task
  idleTimeoutMillis: 30000,     // Close idle connections after 30s
  connectionTimeoutMillis: 5000, // Fail acquisition after 5s (triggers 503)
  statement_timeout: '10000',    // Cancel queries running > 10s
  application_name: 'job-control',
};
```

**Connection Budget per Task:**

| Consumer | Reserved | Purpose |
|---|---|---|
| Outbox relay | 3 max | Relay polling + SQS send (batch of 50 entries) |
| Lease expiry reconciler | 1 | 30s scan cycle |
| DLQ reconciler | 1 | 60s poll cycle |
| HTTP request handlers | Remaining (up to 15) | User and service API requests |

**Pool Monitoring:**

```typescript
// Emitted every 15 seconds
const poolMetrics = {
  'db.pool.total': pool.totalCount,
  'db.pool.idle': pool.idleCount,
  'db.pool.waiting': pool.waitingCount,
};
// Alert: waiting > 5 for 1 minute -> scale-out trigger
```

### 3.2 HTTP Agent (AWS SDK SQS)

```typescript
const sqsClient = new SQSClient({
  requestHandler: new NodeHttpHandler({
    httpAgent: new Agent({
      maxSockets: 25,        // Sufficient for relay batch (10 per SendMessageBatch) + DLQ reads
      keepAlive: true,
      keepAliveMsecs: 60000,
    }),
  }),
});
```

### 3.3 RDS Proxy Trigger (Scaling Boundary)

| Condition | Action |
|---|---|
| Sustained task count > 3 for > 1 hour | Evaluate RDS Proxy introduction |
| Total connections approach RDS limit (90 for db.t4g.medium) | Deploy RDS Proxy; each task pool max remains 20; Proxy multiplexes to RDS |
| RDS Proxy latency overhead | Must be < 2ms additional per query (measured via pg_stat_statements) |

---

## 4. Async Processing Design

### 4.1 Outbox Relay

```
Polling Architecture:
  @Cron('*/2 * * * * *')  // Every 2 seconds
  |
  v
  Query: SELECT * FROM job_outbox
         WHERE (locked_until IS NULL OR locked_until < NOW())
         ORDER BY priority_weight DESC, created_at ASC
         LIMIT 50
         FOR UPDATE SKIP LOCKED  // No contention with other relay instances
  |
  v
  For each entry:
    1. Lock: UPDATE SET locked_until = NOW() + 30s, locked_by = taskId
    2. Check async_job status (skip if CANCELLED)
    3. SQS SendMessage (single) or SendMessageBatch (batch of 10)
    4. On success: UPDATE async_job SET status='QUEUED'; DELETE job_outbox entry
    5. On failure: INCREMENT relay_attempts; release lock
  |
  v
  Metrics emitted: relay_batch_size, relay_duration_ms, relay_failure_count
```

**Back-Pressure Mechanism:**

| Metric | Threshold | Action |
|---|---|---|
| Outbox queue depth (pending entries) | > 100 for 2 min | CloudWatch alarm; ECS scale-out (additional relay instance) |
| Outbox queue depth | > 200 for 1 min | Page on-call |
| Relay cycle duration | > 8s (approaching 10s statement_timeout) | Log warning; reduce batch size to 25 |
| SQS circuit breaker OPEN | Any queue | Stop relay attempts for that queue; continue others |

### 4.2 Lease Expiry Reconciler

```
@Cron('*/30 * * * * *')  // Every 30 seconds
  |
  v
  Query: SELECT * FROM async_job
         WHERE status IN ('RUNNING', 'CANCEL_REQUESTED')
         AND lease_expires_at < NOW()
         ORDER BY lease_expires_at ASC
         LIMIT 100
  |
  v
  For each expired job:
    CAS UPDATE with appropriate transition (QUEUED if retries remain, FAILED or CANCELLED otherwise)
  |
  v
  Metrics: expired_leases_reclaimed, reconciler_duration_ms
```

### 4.3 DLQ Reconciler

```
@Cron('0 * * * * *')  // Every 60 seconds
  |
  v
  SQS ReceiveMessage (max 10, WaitTimeSeconds=0)
  |
  v
  For each message:
    1. Parse jobId from body
    2. Check duplicate (job_dlq_record exists?)
    3. INSERT job_dlq_record
    4. UPDATE async_job SET status='FAILED'
    5. DELETE SQS message
  |
  v
  Metrics: dlq_messages_processed, dlq_reconciler_duration_ms
```

### 4.4 Process Isolation

| Process | statement_timeout | Max Pool Connections | Failure Impact |
|---|---|---|---|
| HTTP handlers | 10s | 15 (shared) | User request timeout |
| Outbox relay | 10s | 3 (reserved budget) | Job dispatch delay |
| Lease reconciler | 10s | 1 | Delayed lease reclamation |
| DLQ reconciler | 10s | 1 | Delayed DLQ processing |

All background processes wrap execution in try/catch; unhandled errors are logged and the next cycle proceeds normally. Process crash requires NestJS restart (handled by ECS).

---

## 5. Query Optimization Strategy

### 5.1 Index Utilization Map

| Operation | Query Pattern | Index Used | Expected Performance |
|---|---|---|---|
| Submit (idempotency check) | WHERE job_type=? AND tenant_id=? AND idempotency_key=? AND status NOT IN (...) | `uq_async_job_idempotency_live` | Single index lookup: < 1ms |
| Status poll | WHERE job_id=? AND tenant_id=? | `pk_async_job` + tenant filter | PK lookup: < 1ms |
| List jobs | WHERE tenant_id=? AND status=? ORDER BY created_at DESC LIMIT 20 | `idx_async_job_tenant_status` | Range scan (20 rows): 3-5ms |
| Outbox relay poll | WHERE (locked_until IS NULL OR locked_until < NOW()) ORDER BY priority_weight DESC, created_at ASC LIMIT 50 | `idx_job_outbox_pending` | Partial index scan: 2-5ms |
| Lease expiry scan | WHERE status IN ('RUNNING','CANCEL_REQUESTED') AND lease_expires_at < NOW() LIMIT 100 | `idx_async_job_lease_expiry` | Partial index scan: 2-8ms |
| Retry scheduler | WHERE status='QUEUED' AND next_retry_at IS NOT NULL AND next_retry_at <= NOW() | `idx_async_job_retry` | Partial index scan: 1-3ms |

### 5.2 Pagination Strategy

```typescript
// Cursor-based pagination for listJobs (avoids OFFSET performance degradation)
async listJobs(tenantId: string, cursor?: string, pageSize: number = 20) {
  const query = this.db
    .select()
    .from(asyncJob)
    .where(and(
      eq(asyncJob.tenantId, tenantId),
      cursor ? lt(asyncJob.createdAt, new Date(cursor)) : undefined,
    ))
    .orderBy(desc(asyncJob.createdAt))
    .limit(pageSize + 1); // Fetch one extra to determine hasNext

  const results = await query;
  const hasNext = results.length > pageSize;
  const items = results.slice(0, pageSize);
  const nextCursor = hasNext ? items[items.length - 1].createdAt.toISOString() : null;

  return { items, nextCursor, hasNext };
}
```

### 5.3 Batch Operations

| Operation | Batch Size | Rationale |
|---|---|---|
| Outbox relay DB query | 50 entries per poll | Balance between relay throughput (1250/s peak) and transaction duration |
| SQS SendMessageBatch | 10 messages per batch | SQS FIFO limit |
| Lease expiry scan | 100 entries per cycle | Handle burst of expired leases (e.g., after brief outage) |
| DLQ receive | 10 messages per ReceiveMessage | SQS API limit |

### 5.4 VACUUM and Maintenance

| Table | autovacuum_vacuum_scale_factor | Rationale |
|---|---|---|
| job_outbox | 0.01 (1% dead tuples triggers vacuum) | High churn table; rows created and deleted in seconds |
| async_job | 0.1 (default) | Normal update pattern; version increments create dead tuples |
| job_event_log | 0.2 (default) | Append-only; minimal dead tuples |
| job_dlq_record | 0.2 (default) | Low churn |

---

## 6. Performance Testing Plan

### 6.1 Load Test Scenarios (k6)

| Scenario | RPS | Duration | Success Criteria |
|---|---|---|---|
| Steady state (NFR-PERF-001) | 50 submissions + 200 polls | 30 min | All latency budgets met; 0 errors |
| Burst | 200 submissions for 10s | 10s | All 2000 accepted; outbox drained within 30s |
| Mixed workload | 50 submit + 200 poll + 30 execution | 30 min | No degradation across operation types |
| Soak test | 25 RPS (50% load) | 4 hours | No memory leak; latency stable; pool stable |

### 6.2 Monitoring during Load Test

| Metric | Tool | Alert If |
|---|---|---|
| P95/P99 latency per operation | OpenTelemetry + X-Ray | Exceeds budget |
| DB connection pool utilization | Custom metric | > 80% (16/20) sustained |
| Event loop lag | perf_hooks | > 50ms P99 |
| Heap memory | process.memoryUsage() | > 512 MB |
| CPU utilization | ECS CloudWatch | > 70% average |
| Outbox queue depth | Custom metric | > 100 entries |
