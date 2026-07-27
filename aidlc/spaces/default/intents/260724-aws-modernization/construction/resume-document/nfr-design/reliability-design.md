# Reliability Design — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Reliability Requirements | `construction/resume-document/nfr-requirements/reliability-requirements.md` |
| Performance Requirements | `construction/resume-document/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |
| Business Logic Model | `construction/resume-document/functional-design/business-logic-model.md` |

---

## 1. Circuit Breaker Configuration

### 1.1 Implementation Library

| Aspect | Choice |
|---|---|
| Library | `opossum` 8.x (Node.js circuit breaker) |
| Integration | NestJS custom provider wrapping each cross-module client |
| State storage | In-memory per instance (no shared state needed) |
| Metrics emission | OTel counter/gauge per circuit state change |

### 1.2 Circuit: resume-document → job-control

| Parameter | Value | Rationale |
|---|---|---|
| `timeout` | 3000ms | Job dispatch should be fast; 3s indicates overload |
| `errorThresholdPercentage` | 50% | Trip when half of requests fail in window |
| `volumeThreshold` | 5 | Minimum requests before percentage applies |
| `rollingCountTimeout` | 30000ms (30s window) | Short window for fast detection |
| `resetTimeout` | 15000ms (15s half-open) | Time before probing recovery |
| `rollingCountBuckets` | 6 | 5-second buckets within 30s window |
| `halfOpenMaxConcurrent` | 2 | Limit blast radius during recovery probe |
| `fallback` | Return `{ code: 'SERVICE_TEMPORARILY_UNAVAILABLE', retryAfter: 30 }` | Client gets clear retry guidance |

**Monitored errors**: HTTP 5xx, timeout, connection refused.
**Excluded**: HTTP 4xx (validation errors are not outage signals).

### 1.3 Circuit: resume-document → job-application-tracking

| Parameter | Value | Rationale |
|---|---|---|
| `timeout` | 2000ms | In-process call; should be < 50ms normally |
| `errorThresholdPercentage` | 50% | Same-process failure indicates module crash |
| `volumeThreshold` | 5 | |
| `rollingCountTimeout` | 30000ms | |
| `resetTimeout` | 10000ms (10s) | Same-process recovery should be fast |
| `halfOpenMaxConcurrent` | 2 | |
| `fallback` | Reject linkTarget/target-generate with 503 | Conservative: refuse to link if cannot validate |

### 1.4 Circuit: JWKS Key Fetch (Cognito)

| Parameter | Value | Rationale |
|---|---|---|
| `timeout` | 5000ms | Network call to Cognito JWKS endpoint |
| `errorThresholdPercentage` | 50% | |
| `volumeThreshold` | 3 | Low-volume calls (only on cache miss) |
| `rollingCountTimeout` | 60000ms (60s) | Wider window due to low call volume |
| `resetTimeout` | 30000ms (30s) | Cognito outages are rare; give recovery time |
| `fallback` | Use cached JWKS keys (up to 10-min stale) | Service continues with cache; P2 alert fires |

### 1.5 Circuit Breaker State Transitions

```
CLOSED (normal operation)
    │
    ├─ Error rate exceeds threshold within window
    │
    v
OPEN (all requests rejected with fallback)
    │
    ├─ resetTimeout expires
    │
    v
HALF-OPEN (limited probes allowed)
    │
    ├─ Probe succeeds (success threshold met) → CLOSED
    └─ Probe fails → OPEN (reset timer restarts)
```

### 1.6 Observability

| Metric | Type | Alert |
|---|---|---|
| `circuit_breaker.state{dependency}` | Gauge (0=closed, 1=half-open, 2=open) | State changes to OPEN: P2 alert |
| `circuit_breaker.rejected_total{dependency}` | Counter | > 10/min while open: P1 escalation |
| `circuit_breaker.success_total{dependency}` | Counter | Dashboard tracking |
| `circuit_breaker.failure_total{dependency}` | Counter | Dashboard tracking |
| `circuit_breaker.recovery_duration_ms{dependency}` | Histogram | SLA impact tracking |

---

## 2. Retry Policy

### 2.1 Database Retry Configuration

| Error Code (PostgreSQL) | Description | Max Retries | Backoff Schedule | Jitter |
|---|---|---|---|---|
| 40001 | Serialization failure | 3 | 50ms → 100ms → 200ms | +/- 25% |
| 57P01, 08006 | Connection lost / terminated | 2 | 100ms → 500ms | +/- 50% |
| 40P01 | Deadlock detected | 2 | 100ms → 300ms | +/- 50% |
| 55P03 | Lock timeout | 0 (no retry) | — | — |
| 57014 | Statement timeout | 0 (no retry) | — | — |

**Backoff formula**: `baseDelay * (2 ^ attempt) * (1 + random(-jitter, +jitter))`

### 2.2 Cross-Module Retry Configuration

| Target | Max Retries | Backoff | Retry Condition | Non-Retryable |
|---|---|---|---|---|
| job-control.dispatch() | 1 | 200ms | Timeout, 5xx | 4xx (validation), circuit open |
| job-app-tracking.validatePosting() | 1 | 100ms | Timeout only | 404, 403, circuit open |
| career-ai.startCoachStream() | 0 | — | Never | All errors (time-sensitive) |

### 2.3 External Service Retry Configuration

| Target | Max Retries | Backoff Schedule | Timeout/Attempt | Non-Retryable |
|---|---|---|---|---|
| Cognito JWKS fetch | 3 | 1s → 2s → 4s (jitter +/-50%) | 5s | — (always retry) |
| S3 presigned URL generation | 2 | 200ms → 500ms (jitter +/-25%) | 3s | 403 (permissions) |
| S3 delete object | 3 | 1s → 2s → 4s (jitter +/-50%) | 5s | 404 (already deleted) |

### 2.4 Retry Invariants (Never Violated)

| Invariant | Rationale |
|---|---|
| Never retry CAS-failed operations | Auto-retry could overwrite concurrent user changes |
| Never retry rate-limited (429) server-side | Would worsen overload condition |
| Never retry after circuit breaker rejection | Honor the circuit's protection |
| Same correlation_id across all retries | Distributed tracing must link retries |
| Total retry time counts toward latency budget | If retries push past hard ceiling, fail the request |
| Retry counter in span attributes | Observability: know which requests needed retries |

### 2.5 Retry Implementation

```typescript
// NestJS interceptor-based retry for DB operations
@Injectable()
export class DatabaseRetryInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      retryWhen(errors => errors.pipe(
        scan((retryCount, error) => {
          if (!isRetryable(error) || retryCount >= maxRetries(error)) {
            throw error;
          }
          return retryCount + 1;
        }, 0),
        delayWhen((retryCount) => timer(backoffMs(retryCount, error))),
      )),
    );
  }
}
```

---

## 3. Health Check Endpoint Design

### 3.1 Endpoint: `/health/live` (Liveness Probe)

| Aspect | Specification |
|---|---|
| Purpose | Determine if process is alive and event loop responsive |
| Checks performed | Process responsive (responds within timeout) |
| Dependencies checked | None (must not depend on external services) |
| Expected response time | < 10ms |
| Response (healthy) | `200 OK` `{ "status": "ok" }` |
| Response (unhealthy) | `503` `{ "status": "error" }` |
| ECS health check interval | 10s |
| ECS timeout | 5s |
| ECS unhealthy threshold | 3 consecutive failures → task restart |
| ECS healthy threshold | 1 success |

### 3.2 Endpoint: `/health/ready` (Readiness Probe)

| Aspect | Specification |
|---|---|
| Purpose | Determine if task should receive traffic from ALB |
| Checks performed | (1) DB pool has >= 1 idle connection; (2) Memory heap < 90% of limit |
| Dependencies checked | PostgreSQL connection pool |
| Expected response time | < 50ms (includes pool stat query) |
| Response (ready) | `200 OK` `{ "status": "ok", "checks": { "database": "up", "memory": "ok" } }` |
| Response (not ready) | `503` `{ "status": "error", "checks": { "database": "down" } }` |
| ALB interval | 15s |
| ALB timeout | 5s |
| ALB unhealthy threshold | 2 consecutive → deregister |
| ALB healthy threshold | 3 consecutive → register |

### 3.3 Endpoint: `/health/startup` (Startup Probe)

| Aspect | Specification |
|---|---|
| Purpose | Suppress liveness/readiness until fully bootstrapped |
| Checks performed | (1) NestJS app bootstrapped; (2) DB pool initialized (min connections created); (3) JWKS cache primed (at least one successful fetch) |
| Response (started) | `200 OK` `{ "status": "ok", "uptime": <seconds> }` |
| Response (starting) | `503` `{ "status": "starting" }` |
| Grace period | 120s (ECS health check start period) |

### 3.4 Endpoint: `/health/deep` (Operational Diagnostics)

| Aspect | Specification |
|---|---|
| Purpose | Detailed component status for troubleshooting |
| Authentication | Requires internal service token (not exposed via ALB) |
| Checks performed | DB query (`SELECT 1`), pool stats, memory breakdown, circuit breaker states, active locks, cache hit rates |
| Response time | < 200ms |

**Response format**:
```json
{
  "status": "ok",
  "timestamp": "2026-07-27T12:00:00.000Z",
  "version": "1.2.3",
  "uptime": 3600,
  "checks": {
    "database": { "status": "up", "responseTimeMs": 2, "poolActive": 3, "poolIdle": 7, "poolWaiting": 0 },
    "memory": { "status": "ok", "heapUsedMB": 450, "heapTotalMB": 800, "rssMB": 920 },
    "circuitBreakers": {
      "jobControl": { "state": "closed", "failures": 0 },
      "postingValidation": { "state": "closed", "failures": 0 },
      "jwks": { "state": "closed", "failures": 0 }
    },
    "locks": { "activeCount": 2, "oldestLockAgeSeconds": 15 },
    "cache": { "jwksHitRate": 0.998, "resumeCountHitRate": 0.85 }
  }
}
```

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Matrix

| Failed Dependency | Operations Degraded | Degraded Behavior | Operations Unaffected |
|---|---|---|---|
| job-control | export, PDF import, target-generate | 503 + `retryAfter: 30`; circuit open | CRUD, list, history, coach stream, linkTarget |
| job-application-tracking | linkTarget, target-generate | 503 for link/generate; all other operations normal | CRUD, list, history, export, coach stream |
| career-ai adapter | Coach stream | 503 for stream initiation | CRUD, list, export, import, target-generate |
| S3 | Export download, presigned URL generation | 503 for download; dispatch still queues | CRUD, list, history, coach stream |
| JWKS endpoint | Token validation (after cache expires) | Use stale cached keys; P2 alert | All operations (while cache valid) |
| CloudWatch/X-Ray | Observability | Logs buffer locally; traces dropped | All operations (non-blocking) |
| RDS (complete failure) | ALL operations | 503 on all endpoints; readiness probe fails → deregister | Only /health/live remains 200 |

### 4.2 Degradation Response Contract

```typescript
// Unified error response during degradation
interface DegradedResponse {
  error: {
    code: 'SERVICE_TEMPORARILY_UNAVAILABLE' | 'UPSTREAM_TIMEOUT';
    message: string;           // Human-readable, no PII
    retryAfter: number;        // Seconds until client should retry
    correlationId: string;     // For support investigation
    degradedService?: string;  // e.g., 'job-control' (for client UI hints)
  };
}
```

### 4.3 Partial Failure Atomicity

| Scenario | Behavior | Data Safety |
|---|---|---|
| Snapshot write fails after resume update | Transaction rolls back; resume unchanged; 500 with correlationId | Atomic — no partial state |
| Export record write fails after lock | Transaction rolls back; no lock acquired; 500 | Atomic — no orphan lock |
| Event emission fails (observability) | Swallowed; primary operation succeeds; gap logged | Non-critical path |
| Post-commit domain event handler fails | Logged warning; retry on next event delivery | Stale target link (acceptable; user can unlink) |

### 4.4 Fail-Fast Decisions

| Condition | Behavior | Rationale |
|---|---|---|
| Circuit breaker OPEN | Immediate 503 (no wait) | Don't pile up on dead dependency |
| Connection pool exhausted (3s timeout) | Immediate 503 | Don't queue unboundedly |
| Dispatch semaphore full (20) | Immediate 503 | Protect DB from transaction pile-up |
| Statement timeout (5s) | Cancel query, return 500 | Prevent connection starvation |
| Memory > 90% | Readiness probe fails → deregister | Prevent OOM before it kills the process |

---

## 5. Failover Strategy

### 5.1 RDS Multi-AZ Failover

| Aspect | Configuration |
|---|---|
| Mode | Synchronous standby (Multi-AZ) |
| Automatic failover | Yes (AWS-managed) |
| Failover duration | Typically 30-60 seconds |
| Application handling | Connection lost (57P01) triggers retry policy: 2 retries at 100ms, 500ms |
| Connection pool behavior | Detects auth/connection failure → destroys all connections → recreates pool |
| DNS propagation | RDS endpoint DNS updates automatically; application reconnects via endpoint |
| Data loss | Near-zero (synchronous replication) |
| User impact | 0 failed requests (retry policy absorbs 30-60s failover) |

### 5.2 ECS Task Failover

| Aspect | Configuration |
|---|---|
| Task failure detection | Liveness probe fails 3x → task restart |
| Traffic drain | ALB deregisters unhealthy target; 30s drain for in-flight requests |
| Replacement | ECS scheduler launches replacement task in same or different AZ |
| Minimum healthy | 2 tasks minimum ensures one AZ can handle full load during failover |
| Coach stream impact | Active streams disconnect; client reconnects to any healthy task |

### 5.3 AZ Failure Scenario

| Step | Action | Impact |
|---|---|---|
| 1 | AZ becomes unavailable | Tasks in that AZ fail health checks |
| 2 | ALB stops routing to affected AZ | Traffic concentrated on remaining AZ |
| 3 | ECS scales to max in healthy AZ | Capacity restored within 2-3 minutes |
| 4 | RDS fails over if primary was in failed AZ | 30-60s connection interruption; retry absorbs |
| 5 | S3 unaffected (regional service) | Exports continue normally |

---

## 6. Backup and Restore Strategy

### 6.1 RDS Backup Configuration

| Mechanism | Configuration | RPO |
|---|---|---|
| Automated daily snapshot | Window: 03:00-04:00 UTC | 24 hours (NFR-REL-003) |
| Point-in-Time Recovery (PITR) | Enabled; continuous WAL archival | 5 minutes (best-effort) |
| Snapshot retention | 7 days | 7 recovery points |
| Multi-AZ replication | Synchronous | Near-zero for AZ failure |
| Pre-migration snapshot | Manual; before every schema migration | Instant rollback point |

### 6.2 RTO Targets and Procedures

| Scenario | RTO Target | Procedure | Verification |
|---|---|---|---|
| Single-AZ failure | < 2 minutes | Automatic Multi-AZ failover | Health check re-registration; retry absorbs |
| Logical corruption | < 4 hours | PITR to new instance; swap RDS endpoint | Integrity checks (§6.4); app health checks |
| Accidental table drop | < 2 hours | PITR to pre-DROP timestamp | Schema comparison; row count validation |
| Full region failure | < 4 hours | Cross-AZ snapshot restore (same region) | Full E2E smoke test |
| Schema migration failure | < 1 hour | drizzle-kit rollback + pre-migration snapshot if needed | All queries succeed; constraint validation |

### 6.3 S3 Protection

| Aspect | Configuration |
|---|---|
| Versioning | Disabled (objects immutable; lifecycle deletes) |
| Lifecycle rule | 30-day expiration on all objects |
| Access logging | Server access logs to separate audit bucket |
| Recovery from bucket loss | Re-export from resume data (source of truth is DB) |

### 6.4 Post-Restore Data Integrity Checks

```sql
-- Run after every restore; all queries must return 0 rows

-- 1. Resume count invariant (soft limit 50)
SELECT user_id, count(*) FROM resume GROUP BY user_id HAVING count(*) > 50;

-- 2. Active resume uniqueness (exactly 0 or 1 per user)
SELECT user_id, count(*) FROM resume WHERE status = 'ACTIVE' GROUP BY user_id HAVING count(*) > 1;

-- 3. Lock consistency (all-or-nothing)
SELECT * FROM resume WHERE (locked_at IS NULL) != (locked_by_job_id IS NULL);

-- 4. Orphan snapshots
SELECT rs.id FROM resume_revision_snapshot rs
LEFT JOIN resume r ON rs.resume_id = r.id WHERE r.id IS NULL;

-- 5. Orphan export records
SELECT er.id FROM resume_export_record er
LEFT JOIN resume r ON er.resume_id = r.id WHERE r.id IS NULL;

-- 6. Revision continuity
SELECT resume_id FROM resume_revision_snapshot
GROUP BY resume_id
HAVING max(base_revision) != (
  SELECT base_revision FROM resume WHERE id = resume_revision_snapshot.resume_id
);
```

### 6.5 Restore Rehearsal Schedule

| Rehearsal | Frequency | Acceptance |
|---|---|---|
| PITR restore to isolated instance | Monthly | RTO < 2 hours; integrity checks pass; app connects |
| Schema migration forward + rollback | Every migration (isolated env) | Complete in < 10 min; zero data loss |
| Full daily snapshot restore | Quarterly | E2E test suite passes against restored data |
| ECS task kill and recovery | Weekly (automated chaos) | New task healthy in 120s; zero dropped requests |
| RDS Multi-AZ failover test | Quarterly | Failover < 2 min; zero user-visible errors via retry |

---

## 7. Observability for Reliability

### 7.1 SLI Monitoring

| SLI | CloudWatch Metric | Alarm Threshold | Severity |
|---|---|---|---|
| Request success rate | `HTTPCode_Target_5XX_Count / RequestCount` | > 0.5% for 5 min | P1 |
| Latency SLI | `TargetResponseTime` P99 | > 500ms for 5 min | P2 |
| Error budget burn rate | Custom composite metric | > 10% budget consumed in 1 hour | P1 |

### 7.2 Reliability Alerts

| Alert | Condition | Severity | Response |
|---|---|---|---|
| High error rate | 5xx > 1% for 5 min | P1 | Page on-call; investigate root cause |
| Circuit breaker opened | Any circuit state = OPEN | P2 | Investigate dependency health |
| Connection pool exhausted | Pool waiting > 0 for 2 min | P2 | Scale out or investigate slow queries |
| Lock timeout reconciled | Any forced unlock | P3 | Investigate stuck job in job-control |
| Memory high | Heap > 80% for 5 min | P2 | Scale out or investigate leak |
| Failover detected | RDS event: failover started | P2 | Verify recovery; check for data loss |
