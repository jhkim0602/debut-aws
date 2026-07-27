# Reliability Design — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-requirements/reliability-requirements.md` | Availability SLO (Section 1), circuit breakers (Section 2), retry policy (Section 3), health checks (Section 4), graceful degradation (Section 5), backup/restore (Section 6), data integrity (Section 7) |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | RDS Multi-AZ, 7-day backup, ECS min 2 tasks, pg.Pool config |
| `construction/job-application-tracking/functional-design/business-logic-model.md` | CAS pattern, compensation for S3, transaction boundaries |

---

## 1. Circuit Breaker Configuration

### 1.1 Circuit Breaker Implementation

Library: Custom lightweight implementation (no external dependency needed for 3 circuit breakers).

```typescript
interface CircuitBreakerConfig {
  name: string;
  failureThreshold: number;        // Failures to trip
  failureWindowMs: number;         // Sliding window duration
  openDurationMs: number;          // How long to stay open
  halfOpenProbeIntervalMs: number; // Probe interval in half-open
  halfOpenSuccessThreshold: number; // Successes to close
}
```

### 1.2 Database Circuit Breaker

```typescript
const dbCircuitBreaker: CircuitBreakerConfig = {
  name: 'database',
  failureThreshold: 5,               // 5 consecutive failures OR
  failureWindowMs: 60_000,           // > 50% failure rate in 60s window
  openDurationMs: 30_000,            // 30s open (RDS failover completes in < 30s)
  halfOpenProbeIntervalMs: 10_000,   // Probe every 10s
  halfOpenSuccessThreshold: 3,       // 3 successes to close
};
```

**State transitions**:
```
CLOSED ──(5 failures in 60s)──> OPEN ──(30s elapsed)──> HALF_OPEN
   ^                                                        |
   |                                                        |
   +──────────(3 consecutive successes)─────────────────────+
   
HALF_OPEN ──(1 failure)──> OPEN (reset timer)
```

**Monitored operations**: All `pg.Pool.query()` and `pg.Pool.connect()` calls. Connection timeout (3s) and query timeout (5s) count as failures.

**Behavior when OPEN**:
- All database operations immediately return `503 SERVICE_UNAVAILABLE`
- No connection attempts made (preserves pool resources)
- Response includes `Retry-After: 30` header
- Health check `/health/ready` returns 503 (ALB stops routing)

### 1.3 S3 Circuit Breaker

```typescript
const s3CircuitBreaker: CircuitBreakerConfig = {
  name: 's3',
  failureThreshold: 3,
  failureWindowMs: 30_000,
  openDurationMs: 15_000,
  halfOpenProbeIntervalMs: 5_000,
  halfOpenSuccessThreshold: 2,
};
```

**Behavior when OPEN**:
- Attachment upload/download endpoints return `503` with `degradedComponent: "storage"`
- All other endpoints (posting CRUD, folder, calendar, search) operate normally
- S3 is NOT in the critical path for non-attachment operations

### 1.4 Cross-Module Circuit Breaker

```typescript
const crossModuleCircuitBreaker: CircuitBreakerConfig = {
  name: 'cross-module',
  failureThreshold: 5,
  failureWindowMs: 60_000,
  openDurationMs: 20_000,
  halfOpenProbeIntervalMs: 5_000,
  halfOpenSuccessThreshold: 2,
};
```

**Behavior when OPEN**:
- Attachment snapshot creation returns `503` (requires cross-module verification)
- All other operations (including attachment deletion and download) continue
- Only the `documentVerifier.verify()` call is guarded by this breaker

### 1.5 Circuit Breaker Observability

| Event | Metric | Log Level |
|---|---|---|
| Circuit opened | `circuit_breaker.state_change{name, from=closed, to=open}` | ERROR |
| Circuit half-open | `circuit_breaker.state_change{name, from=open, to=half_open}` | WARN |
| Circuit closed (recovered) | `circuit_breaker.state_change{name, from=half_open, to=closed}` | INFO |
| Probe success | `circuit_breaker.probe{name, result=success}` | DEBUG |
| Probe failure | `circuit_breaker.probe{name, result=failure}` | WARN |
| Request rejected (circuit open) | `circuit_breaker.rejected{name}` | WARN (sampled) |

---

## 2. Retry Policy

### 2.1 Database Retry

```typescript
class DatabaseRetryPolicy {
  readonly maxRetries = 2;           // Total 3 attempts
  readonly baseDelayMs = 100;
  readonly maxDelayMs = 300;
  readonly jitterMs = 50;

  readonly retryableErrors = new Set([
    'ECONNRESET',                    // Connection dropped
    'ETIMEDOUT',                     // Connection timeout
    'ECONNREFUSED',                  // Connection refused (during failover)
    '40001',                         // SERIALIZATION_FAILURE
    '57P01',                         // admin_shutdown (during failover)
    '08006',                         // connection_failure
  ]);

  readonly nonRetryableErrors = new Set([
    '23505',  // unique_violation
    '23503',  // foreign_key_violation
    '23514',  // check_violation
    '42601',  // syntax_error
    '28P01',  // invalid_password
  ]);

  getDelay(attempt: number): number {
    const exponential = this.baseDelayMs * Math.pow(2, attempt); // 100ms, 200ms
    const capped = Math.min(exponential, this.maxDelayMs);
    const jitter = (Math.random() - 0.5) * 2 * this.jitterMs;  // +/- 50ms
    return capped + jitter;
  }
}
```

**CAS conflict (version mismatch)**: NOT retried. Returns 409 to client. Client must refetch and re-submit.

### 2.2 S3 Retry

Delegated to AWS SDK v3 built-in retry:

```typescript
const s3Client = new S3Client({
  maxAttempts: 3,                    // SDK default
  retryMode: 'adaptive',            // Exponential backoff with rate limiting
  requestHandler: new NodeHttpHandler({
    requestTimeout: 10_000,          // 10s per attempt
  }),
});
```

**Non-retryable S3 errors**: 403 (permission denied), 404 (not found), 400 (bad request). These are surfaced immediately to the caller.

### 2.3 Cross-Module Call Retry

```typescript
class CrossModuleRetryPolicy {
  readonly maxRetries = 1;           // Total 2 attempts
  readonly fixedDelayMs = 50;

  readonly retryableErrors = ['TIMEOUT', 'INTERNAL_ERROR'];
  readonly nonRetryableErrors = ['NOT_FOUND', 'FORBIDDEN', 'VALIDATION_ERROR'];
}
```

Cross-module calls are in-process (modular monolith); failures are either transient (overloaded sibling module) or permanent (logic error). One retry covers transient; more retries waste time on permanent failures.

### 2.4 SQS Send Retry

```typescript
class SqsRetryPolicy {
  readonly maxRetries = 3;
  readonly delays = [200, 600, 1800]; // ms

  readonly retryableErrors = ['ThrottlingException', 'ServiceUnavailable', 'InternalError'];
  readonly nonRetryableErrors = ['InvalidMessageContents', 'QueueDoesNotExist'];
}
```

### 2.5 Retry Budget

| Dependency | Max Attempts | Max Total Wait | Impact on Request Latency |
|---|---|---|---|
| Database | 3 | 100ms + 300ms = 400ms added | P99 could be ~500ms if both retries used |
| S3 | 3 (SDK) | ~3-5s (SDK exponential) | Only affects attachment endpoints |
| Cross-module | 2 | 50ms added | Only affects attachment creation |
| SQS | 3 | 200 + 600 + 1800 = 2600ms | Only affects import submission; 202 already sent if job record created |

---

## 3. Health Check Endpoint Design

### 3.1 Liveness: `/health/live`

```typescript
@Controller('health')
export class HealthController {
  @Get('live')
  @Public()  // Excluded from JWT auth guard
  async liveness(): Promise<LivenessResponse> {
    // Check: is the event loop responsive?
    // If this handler runs at all, the process is alive.
    return {
      status: 'alive',
      timestamp: new Date().toISOString(),
    };
  }
}
```

| Property | Configuration |
|---|---|
| Used by | ECS container health check |
| Interval | 30 seconds |
| Timeout | 5 seconds |
| Unhealthy threshold | 3 consecutive failures -> task replaced |
| Healthy threshold | 2 consecutive successes |
| Auth | None (public endpoint) |

**Failure means**: Node.js process is unresponsive (event loop blocked, OOM, crash). Task should be replaced.

### 3.2 Readiness: `/health/ready`

```typescript
@Get('ready')
@Public()
async readiness(): Promise<ReadinessResponse> {
  const checks = {
    database: await this.checkDatabase(),
    pool: this.checkPoolAvailability(),
    circuitBreaker: this.checkCircuitBreakers(),
  };

  const isReady = Object.values(checks).every(c => c === 'up');
  
  if (!isReady) {
    throw new ServiceUnavailableException({
      status: 'not_ready',
      checks,
    });
  }

  return { status: 'ready', checks };
}

private async checkDatabase(): Promise<'up' | 'down'> {
  try {
    await this.pool.query('SELECT 1', { timeout: 3000 });
    return 'up';
  } catch {
    return 'down';
  }
}

private checkPoolAvailability(): 'available' | 'exhausted' {
  return this.pool.idleCount > 0 || this.pool.totalCount < this.pool.options.max
    ? 'available'
    : 'exhausted';
}

private checkCircuitBreakers(): 'up' | 'degraded' {
  return this.dbCircuitBreaker.state === 'open' ? 'degraded' : 'up';
  // Note: S3 and cross-module breakers being open does not make task not-ready
  // (non-critical path degradation is acceptable)
}
```

| Property | Configuration |
|---|---|
| Used by | ALB target group health check |
| Interval | 15 seconds |
| Timeout | 5 seconds |
| Unhealthy threshold | 2 consecutive failures -> stop routing |
| Healthy threshold | 2 consecutive successes -> resume routing |
| Auth | None (public endpoint; no sensitive data exposed) |

**Failure means**: Task cannot serve requests successfully (DB unreachable, pool exhausted, circuit open). ALB should stop routing traffic to this task.

### 3.3 Deep Health: `/health/deep`

```typescript
@Get('deep')
@UseGuards(JwtAuthGuard)  // Requires authentication
@Throttle(1, 60)          // Max 1 request/minute
async deepHealth(): Promise<DeepHealthResponse> {
  const [dbCheck, s3Check, jwksCheck] = await Promise.allSettled([
    this.deepCheckDatabase(),
    this.deepCheckS3(),
    this.deepCheckJwks(),
  ]);

  return {
    status: allPassed ? 'healthy' : 'degraded',
    checks: {
      database: { status: dbCheck, latencyMs: ... },
      s3: { status: s3Check, latencyMs: ... },
      jwks: { status: jwksCheck, lastFetchAge: ... },
    },
    pool: {
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
    },
    memory: {
      heapUsedMB: process.memoryUsage().heapUsed / 1024 / 1024,
      heapTotalMB: process.memoryUsage().heapTotal / 1024 / 1024,
      rssMB: process.memoryUsage().rss / 1024 / 1024,
    },
    circuitBreakers: {
      database: this.dbCircuitBreaker.state,
      s3: this.s3CircuitBreaker.state,
      crossModule: this.crossModuleCircuitBreaker.state,
    },
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  };
}
```

| Property | Configuration |
|---|---|
| Used by | Synthetic monitoring / operational dashboards |
| Auth | JWT required (prevents unauthenticated probing) |
| Rate limit | 1 request/minute (expensive checks) |
| Not used for | ALB routing or ECS task replacement |

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Matrix

| Dependency Failed | Operations Affected | Behavior | Operations Unaffected |
|---|---|---|---|
| PostgreSQL (circuit open) | ALL | 503 on all endpoints; /health/ready returns 503; ALB drains task | /health/live remains 200 |
| S3 (circuit open) | Attachment upload, download | 503 with `degradedComponent: storage` | Posting CRUD, folders, calendar, search, import |
| JWKS endpoint (unreachable) | Auth (after 5min cache expiry) | Cached keys still validate known tokens; new key IDs get 401 | All operations using cached keys |
| SQS (unreachable) | URL import submission | 503 on POST /import; retryable | Manual posting CRUD, all other operations |
| Cross-module (circuit open) | Attachment snapshot creation | 503 on attachment create | Attachment delete/download, all other operations |
| Single ECS task failure | Requests routed to failed task | ALB detects in ~30s; drains; routes to healthy task(s) | Requests to healthy tasks unaffected |
| RDS Multi-AZ failover | All DB operations (~30s) | DB circuit opens; 503 for ~30s; auto-recovers | N/A (all operations affected briefly) |

### 4.2 Error Response Contract

```typescript
interface DegradationErrorResponse {
  statusCode: 503;
  error: 'SERVICE_UNAVAILABLE';
  message: string;                    // Human-readable, no implementation details
  retryAfter: number;                 // Seconds until retry is likely to succeed
  correlationId: string;              // UUID for log correlation
  degradedComponent: 'database' | 'storage' | 'import' | 'attachment' | 'auth';
  timestamp: string;                  // ISO-8601
}
```

**Rules** (per NFR-MNT-005):
1. Never return empty array/object when the real answer is "I don't know" (DB down)
2. Never expose raw exception messages (stack traces, pg error details)
3. Always include correlationId for support debugging
4. Always include retryAfter hint for client exponential backoff
5. Always emit structured log with same correlationId at ERROR level

### 4.3 Partial Operation Handling

| Scenario | Database | S3 | Outcome | Reconciliation |
|---|---|---|---|---|
| Create attachment: S3 copy OK, DB insert fails | Rolled back | Orphan PDF | Compensating S3 delete immediately after TX failure | Weekly orphan reconciliation as safety net |
| Create attachment: DB insert OK, S3 copy failed | Not attempted | N/A | 502 STORAGE_COPY_FAILED returned; no DB record created | None needed (operation never started TX) |
| Delete posting: DB delete OK, S3 cleanup fails | Committed (CASCADE) | Orphan PDFs | Best-effort async S3 delete; weekly reconciliation catches misses | S3 orphan reconciliation job |
| Status change: status updated, folder count fails | Same TX -> both rolled back | N/A | 503 returned; client retries | None (atomic TX) |

---

## 5. Failover Strategy

### 5.1 RDS Multi-AZ Failover

```
Normal:    Primary (AZ-a) <--- app queries
           Standby (AZ-b) <--- synchronous replication

Failover:  Primary (AZ-a) [FAILED]
           Standby (AZ-b) promoted to Primary <--- app queries (after DNS propagation)
```

| Aspect | Configuration |
|---|---|
| Failover trigger | Primary host failure, AZ failure, manual trigger |
| Failover duration | < 30 seconds (typical: 15-25s) |
| DNS propagation | Automatic; RDS endpoint DNS updated |
| Application behavior | DB circuit breaker opens (5 failures); connections fail with ECONNRESET; after 30s, half-open probes succeed against new primary; circuit closes |
| Data consistency | Zero data loss (synchronous replication) |

### 5.2 ECS Task Failover

| Aspect | Configuration |
|---|---|
| Detection | ALB health check fails (2 consecutive at 15s interval = 30s) |
| Routing action | ALB stops sending traffic to failed task |
| Replacement | ECS service desired count maintains; new task launched (cold start ~22s) |
| In-flight requests | May fail with 5xx; ALB client-side retry (if configured) or client retry |
| Data safety | No data loss; in-flight writes either committed or cleanly failed (409/503) |

### 5.3 S3 Durability (No Failover Needed)

S3 provides 99.999999999% durability and 99.99% availability natively across multiple AZs. No application-level failover for S3 is needed. The circuit breaker protects against transient S3 API issues.

---

## 6. Backup and Restore Strategy

### 6.1 Automated Backup Schedule

| Component | Method | Frequency | Retention | RPO |
|---|---|---|---|---|
| RDS PostgreSQL | Automated snapshots | Daily (03:00-04:00 UTC) | 7 days | <= 24 hours (snapshot) |
| RDS PostgreSQL | Point-in-time recovery | Continuous (WAL streaming) | 7 days | 5 minutes |
| S3 Attachments | S3 native durability (11 nines) | Continuous (built-in) | Indefinite | 0 (no backup needed) |
| Application code | Git + ECR image tags | Every deployment | Indefinite | 0 (immutable artifacts) |

### 6.2 RTO Targets

| Scenario | Target RTO | Procedure |
|---|---|---|
| Single task failure | < 1 minute | ALB routes around; ECS replaces automatically |
| Multi-AZ failover (RDS) | < 1 minute | Automatic; circuit breaker handles transition |
| Bad deployment rollback | < 15 minutes | ECS: update service to previous task definition revision |
| Schema migration rollback | < 30 minutes | Execute down migration SQL against RDS |
| Full RDS restore (disaster) | < 4 hours (NFR-REL-002) | PITR to new instance; update app config; verify health |
| Complete service rebuild | < 4 hours | IaC (CDK/Terraform) redeploy + RDS restore from snapshot |

### 6.3 Restore Procedures

#### 6.3.1 Application Rollback

```bash
# Rollback to previous task definition
aws ecs update-service \
  --cluster platform-cluster \
  --service platform-api \
  --task-definition platform-api:$PREVIOUS_REVISION \
  --force-new-deployment

# Verify: wait for healthy tasks
aws ecs wait services-stable --cluster platform-cluster --services platform-api
```

#### 6.3.2 Point-in-Time Recovery

```bash
# Restore to specific point before corruption
aws rds restore-db-instance-to-point-in-time \
  --source-db-instance-identifier platform-db \
  --target-db-instance-identifier platform-db-restored \
  --restore-time "2026-07-27T10:25:00Z" \
  --db-subnet-group-name platform-db-subnet \
  --vpc-security-group-ids sg-platform-db

# After verification: update application DB_HOST to new endpoint
# Then decommission old instance
```

#### 6.3.3 Schema Migration Rollback

```bash
# Execute down migration
npx drizzle-kit down --config drizzle.config.ts

# Verify schema matches expected state
npx drizzle-kit check --config drizzle.config.ts
```

### 6.4 Restore Verification (Drills)

| Drill | Frequency | Pass Criteria | Owner |
|---|---|---|---|
| PITR restore | Before each schema migration to shared env | Restored instance passes all integration tests; row counts match within RPO window | DevOps lead |
| Application rollback | Before each shared env deployment | Previous task def healthy within 15 min; synthetic health check passes | Deployment engineer |
| Schema down migration | Before each shared env migration | Down migration executes without error; `drizzle-kit check` shows no residual diff | Developer |
| Task kill resilience | Monthly | Kill 1/2 tasks during load test; zero data loss; requests recover within 60s | SRE |

### 6.5 Pre-Migration Backup Protocol

Before any schema migration to the shared environment:

1. Create manual RDS snapshot with tag `pre-migration-{date}-{migration-name}`
2. Verify snapshot is `available` status
3. Run integration tests against a PITR-restored instance (verify current state)
4. Execute up migration
5. Run integration tests against migrated schema
6. If tests fail: execute down migration + verify schema restoration
7. If down migration fails: restore from manual snapshot (RTO < 2h)

---

## 7. Graceful Shutdown

### 7.1 SIGTERM Handling

```typescript
// NestJS shutdown hooks
app.enableShutdownHooks();

@Injectable()
export class GracefulShutdownService implements OnApplicationShutdown {
  async onApplicationShutdown(signal: string): Promise<void> {
    this.logger.log(`Shutdown signal received: ${signal}`);

    // 1. Stop accepting new connections (health check fails -> ALB drains)
    this.healthService.setNotReady();

    // 2. Wait for ALB drain period (in-flight requests complete)
    await this.delay(5_000);  // 5s grace for in-flight

    // 3. Close database pool (wait for active queries)
    await this.pool.end();

    // 4. Flush OpenTelemetry spans
    await this.otelSdk.shutdown();

    this.logger.log('Graceful shutdown complete');
  }
}
```

### 7.2 ECS Task Stop Sequence

```
Time 0s:  ECS sends SIGTERM to container
Time 0s:  App sets health to not_ready
Time 5s:  App begins draining connections
Time 30s: ECS stop timeout (if still running, SIGKILL)
```

The 30-second ECS stop timeout provides sufficient time for the 5-second grace period + connection close. No request should be in-flight for more than 5 seconds (statement timeout is 5s).
