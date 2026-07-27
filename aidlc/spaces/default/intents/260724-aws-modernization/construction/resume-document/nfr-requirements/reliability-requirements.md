# Reliability Requirements — resume-document

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT, §NFR-SAF; functional-design artifacts for resume-document (domain-entities.md, business-rules.md); tech-stack-decisions.md §3, §4; security-requirements.md §1, §7

| Requirement ID | Applicable Section |
|---|---|
| NFR-REL-001 | §1 — 99.5% availability target |
| NFR-REL-002 | §6 — RTO 4 hours |
| NFR-REL-003 | §6 — RPO 24 hours |
| NFR-REL-004 | §6 — Rollback and recovery rehearsal |
| NFR-REL-005 | §3, §4 — Confirmed changes survive reconnection/restart |
| NFR-PERF-002 | §2, §3 — 5xx < 1%, data loss = 0 |
| NFR-PERF-005 | §3, §4 — External dependency failure isolation |
| NFR-MNT-005 | §3, §4 — Stable error codes, no silent failures |
| FR-CAR-002 | §4 — Resume data integrity across failures |
| FR-DAT-003 | §4, §6 — Data relationship/ownership/transaction preservation |

---

## 1. Availability Target

### 1.1 Service-Level Objective

| Metric | Target | Measurement |
|---|---|---|
| Monthly availability | 99.5% (30-day rolling window) | Per NFR-REL-001 SLI definition |
| Allowed downtime per month | 3.6 hours | Inclusive of deploys, failures, and recovery |
| Error budget | 0.5% of total requests may fail | System-caused 5xx only; user errors (4xx) excluded |

### 1.2 SLI Definition (resume-document contribution)

| SLI Component | Formula | Notes |
|---|---|---|
| Request success rate | (Total 2xx/3xx/4xx responses) / (Total requests) | 4xx counts as "available" (service responded correctly) |
| Latency SLI | (Requests completing within hard ceiling) / (Total requests) | Hard ceiling per operation from performance-requirements.md |
| Composite SLI | min(success_rate_SLI, latency_SLI) | Both must be >= 99.5% |

### 1.3 SLI Exclusions

| Exclusion | Condition |
|---|---|
| Planned maintenance window | Pre-approved, labeled, max 2 per month, max 30 min each |
| Chaos/failure training | Pre-approved label applied before window opens |
| Rate-limited responses (429) | Correctly functioning protection; not a failure |
| Client-caused errors (400, 401, 403, 404, 409, 422) | Service correctly rejecting invalid input |

### 1.4 Error Budget Policy

| Budget Remaining | Action |
|---|---|
| > 50% | Normal development velocity; optional reliability improvements |
| 25-50% | Prioritize reliability fixes; defer risky feature changes |
| < 25% | Freeze non-reliability changes; incident review required for any new deploy |
| Exhausted (0%) | Production freeze until next window resets; postmortem required |

### 1.5 Acceptance Criteria

- **PASS**: Over a 30-day simulated production window (with injected failures and deploys), composite SLI >= 99.5%. No single incident causes > 1 hour of unavailability without triggering alerts within 5 minutes.
- **FAIL**: Monthly SLI drops below 99.5%. OR a failure goes undetected for > 10 minutes. OR availability during zero-downtime deploy drops below 100% (rolling deploy must maintain full availability).

---

## 2. Circuit Breaker Settings

### 2.1 Cross-Module Call: resume-document -> job-control

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 5 failures in 30-second window | Detect sustained job-control unavailability |
| Success threshold for recovery | 3 consecutive successes | Confirm recovery before full traffic |
| Half-open window | 15 seconds | Time before attempting recovery probes |
| Half-open max probes | 2 concurrent | Limit blast radius during recovery |
| Timeout per call | 3000ms | Job dispatch should be fast; timeout indicates overload |
| Monitored failures | 5xx responses, timeouts, connection refused | Not 4xx (those are validation errors, not outage) |
| Fallback behavior | Return 503 Service Busy with `retryAfter: 30` to client | Client shows "export temporarily unavailable" |

### 2.2 Cross-Module Call: resume-document -> job-application-tracking (posting validation)

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 5 failures in 30-second window | Same-process call; failures indicate module crash |
| Success threshold | 3 consecutive successes | |
| Half-open window | 10 seconds | Same-process; recovery should be fast |
| Timeout per call | 2000ms | In-process call; should be < 50ms normally |
| Fallback behavior | Reject linkTarget with 503 (posting validation unavailable) | Conservative: refuse to link if cannot validate ownership |

### 2.3 External: JWKS Key Fetch (Cognito)

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 3 failures in 60-second window | JWKS is critical but has 10-min cache |
| Success threshold | 1 success | Any successful fetch restores |
| Half-open window | 30 seconds | Cognito outages are rare; give time |
| Timeout per call | 5000ms | Network call to Cognito endpoint |
| Fallback behavior | Use cached JWKS keys (up to 10-min stale) | Service continues with cache; alert fires |
| Alert | If circuit opens | P2 alert: auth validation degraded |

### 2.4 Circuit Breaker State Reporting

| Metric | Emission | Use |
|---|---|---|
| `circuit_breaker.state` | Per-dependency, every state change | Dashboard + alert trigger |
| `circuit_breaker.rejected` | Counter of requests rejected while open | Capacity impact measurement |
| `circuit_breaker.recovery_time` | Duration from open to closed | SLA impact tracking |

### 2.5 Acceptance Criteria

- **PASS**: When job-control is unavailable, circuit opens within 30 seconds. Clients receive 503 with retryAfter (not timeout/hang). After job-control recovers, circuit closes within 30 seconds. No cascading failure: resume read/write operations continue normally while only dispatch operations are degraded.
- **FAIL**: Circuit never opens (requests pile up on dead dependency). OR circuit stays open after dependency recovers (false permanent failure). OR circuit opening causes unrelated operations (reads, updates) to fail.

---

## 3. Retry Policy

### 3.1 Database Operations (PostgreSQL via Drizzle)

| Scenario | Max Retries | Backoff | Jitter | Notes |
|---|---|---|---|---|
| Serialization failure (40001) | 3 | 50ms, 100ms, 200ms | +/- 25% | setActive uses SERIALIZABLE; conflicts expected under load |
| Connection lost (57P01, 08006) | 2 | 100ms, 500ms | +/- 50% | RDS failover or transient network |
| Deadlock detected (40P01) | 2 | 100ms, 300ms | +/- 50% | Concurrent lock acquisition |
| Lock timeout (55P03) | 0 (no retry) | N/A | N/A | Return CONFLICT_RESUME_LOCKED immediately |
| Statement timeout | 0 (no retry) | N/A | N/A | Log error, return 500; indicates query issue |

### 3.2 Cross-Module Calls (In-Process)

| Target | Max Retries | Backoff | Condition |
|---|---|---|---|
| job-control.dispatch() | 1 | 200ms | Only on transient error (not validation failure) |
| job-application-tracking.validatePosting() | 1 | 100ms | Only on timeout (not 404/403) |
| career-ai.startCoachStream() | 0 | N/A | Stream setup is time-sensitive; fail immediately |

### 3.3 External Calls

| Target | Max Retries | Backoff | Jitter | Timeout |
|---|---|---|---|---|
| Cognito JWKS fetch | 3 | 1s, 2s, 4s | +/- 50% | 5s per attempt |
| S3 presigned URL generation | 2 | 200ms, 500ms | +/- 25% | 3s per attempt |
| S3 delete object (cleanup) | 3 | 1s, 2s, 4s | +/- 50% | 5s per attempt |

### 3.4 Retry Invariants

| Rule | Rationale |
|---|---|
| Never retry a CAS-failed operation automatically | User must reload and re-apply; auto-retry could overwrite concurrent changes |
| Never retry a rate-limited (429) request server-side | Client must back off; server retry would worsen overload |
| Never retry after circuit breaker rejects | Already in degraded mode; honor the circuit |
| Always carry the same correlation_id across retries | Distributed tracing must link retries to original request |
| All retries count toward the request's latency budget | If retries push past hard ceiling, fail the request |

### 3.5 Acceptance Criteria

- **PASS**: RDS failover (Multi-AZ) causes 0 failed requests to the client (retries absorb the 10-30s failover). Serialization conflicts under concurrent setActive resolve within 3 retries for 99% of cases. Total retry overhead keeps operations within their hard ceiling latency.
- **FAIL**: Retry storm amplifies load during partial failure. OR retries bypass CAS safety. OR retries cause duplicate data creation (violates idempotency). OR total request time exceeds hard ceiling due to retries.

---

## 4. Health Check Endpoints

### 4.1 Liveness Probe

| Aspect | Value |
|---|---|
| Path | `GET /health/live` |
| Response (healthy) | `200 OK` with `{ "status": "ok" }` |
| Response (unhealthy) | `503 Service Unavailable` with `{ "status": "error", "details": {} }` |
| Checks | Process alive, event loop not blocked (responds within 1s) |
| Interval | 10 seconds (ECS health check) |
| Timeout | 5 seconds |
| Unhealthy threshold | 3 consecutive failures -> task restart |
| Healthy threshold | 1 success -> healthy |
| Use | ECS task health; determines if task needs restart |

### 4.2 Readiness Probe

| Aspect | Value |
|---|---|
| Path | `GET /health/ready` |
| Response (ready) | `200 OK` with `{ "status": "ok", "checks": { "database": "up", "memory": "ok" } }` |
| Response (not ready) | `503 Service Unavailable` with `{ "status": "error", "checks": { "database": "down" } }` |
| Checks | Database connection pool has at least 1 idle connection; memory heap < 90% |
| Interval | 15 seconds (ALB target group) |
| Timeout | 5 seconds |
| Unhealthy threshold | 2 consecutive failures -> deregister from ALB |
| Healthy threshold | 3 consecutive successes -> register in ALB |
| Use | ALB target group; determines if task receives traffic |

### 4.3 Startup Probe

| Aspect | Value |
|---|---|
| Path | `GET /health/startup` |
| Response (started) | `200 OK` with `{ "status": "ok", "uptime": <seconds> }` |
| Response (starting) | `503 Service Unavailable` |
| Checks | NestJS application fully bootstrapped, DB pool initialized, JWKS cached |
| Failure period | 120 seconds (health check grace period) |
| Use | ECS; suppress liveness/readiness checks until startup complete |

### 4.4 Deep Health (Operational Diagnostics)

| Aspect | Value |
|---|---|
| Path | `GET /health/deep` |
| Authentication | Requires internal service token (not exposed to ALB) |
| Response | `200 OK` with detailed component status |
| Checks | DB query (`SELECT 1`), connection pool stats, memory breakdown, circuit breaker states, active locks count, cache hit rates |
| Use | Operational troubleshooting; not used for auto-scaling decisions |

### 4.5 Response Format

```json
{
  "status": "ok" | "error" | "degraded",
  "timestamp": "2026-07-27T12:00:00.000Z",
  "version": "1.2.3",
  "uptime": 3600,
  "checks": {
    "database": { "status": "up", "responseTime": 2 },
    "memory": { "status": "ok", "heapUsedMB": 450, "heapTotalMB": 800, "rss": 920 },
    "circuitBreakers": {
      "jobControl": "closed",
      "postingValidation": "closed",
      "jwks": "closed"
    }
  }
}
```

### 4.6 Acceptance Criteria

- **PASS**: Liveness probe responds within 1s even under 100% CPU load. Readiness probe correctly deregisters task when DB connection fails (within 30s). Startup probe passes within 60s of task launch. Deep health correctly reports all circuit breaker states and pool stats.
- **FAIL**: Health check timeout causes false task restart under normal load. OR readiness probe incorrectly reports healthy when DB is unreachable. OR startup probe passes before JWKS cache is primed (first real request would fail auth).

---

## 5. Graceful Degradation Behaviors

### 5.1 Degradation Matrix

| Dependency Failure | Affected Operations | Degraded Behavior | Unaffected Operations |
|---|---|---|---|
| job-control unavailable | Export dispatch, PDF import, target-generate | 503 with `retryAfter: 30`; circuit open | All CRUD, list, history, coach stream, link-target |
| job-application-tracking unavailable | linkTarget, target-generate (posting validation) | linkTarget: 503; target-generate: 503 | All CRUD, list, history, export, coach stream |
| career-ai adapter unavailable | Coach stream start | 503 for stream initiation; existing streams may error | All CRUD, list, export, import, target-generate |
| RDS read replica (if future) unavailable | List queries routed to replica | Failover to primary; slightly higher latency | All operations (served from primary) |
| S3 unavailable | Export result download, presigned URL generation | 503 for download/presign; dispatch still works (queued) | All CRUD, list, history, coach stream |
| JWKS endpoint unavailable | New token validations after cache expires | Use cached keys (degraded: up to 10-min stale); alert | All operations (while cache valid) |
| CloudWatch/X-Ray unavailable | Observability emission | Logs buffer locally; traces dropped silently | All operations (observability is non-blocking) |

### 5.2 Degraded Response Contract

| HTTP Status | Meaning | Response Body |
|---|---|---|
| 503 Service Unavailable | Dependency failure, circuit open | `{ "error": { "code": "SERVICE_TEMPORARILY_UNAVAILABLE", "message": "...", "retryAfter": 30, "correlationId": "..." } }` |
| 504 Gateway Timeout | Dependency timeout after retries | `{ "error": { "code": "UPSTREAM_TIMEOUT", "message": "...", "correlationId": "..." } }` |
| 507 Insufficient Storage | S3 quota or upload failure | `{ "error": { "code": "STORAGE_UNAVAILABLE", "correlationId": "..." } }` |

### 5.3 Partial Failure Handling

| Scenario | Behavior |
|---|---|
| Snapshot write fails after successful resume update | Transaction rolls back (atomic); resume unchanged; return 500 with correlation ID |
| Export record write fails after successful lock | Transaction rolls back (atomic); lock not acquired; return 500 |
| Event emission fails (observability) | Swallowed; operation succeeds; metric gap logged locally |
| Post-commit event fails (job_posting.deleted handler) | Logged as warning; retry on next event delivery; resume has stale link (acceptable: user can manually unlink) |

### 5.4 Client Communication During Degradation

| Signal | Client Behavior Expected |
|---|---|
| `retryAfter` header in 429/503 | Client displays "temporarily unavailable" with countdown; auto-retries after specified seconds |
| `X-Degraded-Service: job-control` header | Client may hide export/import buttons or show "maintenance" badge |
| WebSocket/SSE stream error frame | Client shows reconnection UI; attempts reconnect with exponential backoff |
| 409 CONFLICT_RESUME_LOCKED with `lockedByJobId` | Client shows "document is being processed" with job status link |

### 5.5 Acceptance Criteria

- **PASS**: When job-control is unavailable, all read and write operations continue at normal latency. Only dispatch operations return 503. Client receives retryAfter guidance. Alert fires within 2 minutes. Recovery is automatic when dependency returns (no manual intervention). No data corruption from partial failures (transaction atomicity holds).
- **FAIL**: A single dependency failure cascades to unrelated operations. OR partial failure leaves data in inconsistent state (e.g., lock acquired but no job dispatched). OR degraded state produces no alert. OR client receives no guidance on when to retry.

---

## 6. Backup and Restore Requirements

### 6.1 Database Backup (RDS PostgreSQL)

| Mechanism | Configuration | RPO Contribution |
|---|---|---|
| Automated daily snapshot | Preferred window: 03:00-04:00 UTC | RPO = max 24 hours (per NFR-REL-003) |
| Point-in-Time Recovery (PITR) | Enabled; WAL archival continuous | RPO = 5 minutes (best-effort) |
| Snapshot retention | 7 days (per NFR-OPS-005) | 7 points of recovery |
| Cross-AZ replication | Multi-AZ synchronous standby | Near-zero data loss on AZ failure |
| Manual pre-migration snapshot | Before every schema migration | Rollback point for failed migrations |

### 6.2 S3 Object Protection (PDF Exports)

| Mechanism | Configuration | Notes |
|---|---|---|
| Versioning | Disabled (objects are immutable; lifecycle deletes) | No accidental overwrite risk |
| Cross-region replication | Not required (single region per FR-OPS-001) | |
| Lifecycle deletion | 30-day expiration | Objects auto-expire; no indefinite accumulation |
| Access logging | S3 server access logging to separate bucket | Audit trail for presigned URL usage |

### 6.3 Restore Procedures

| Scenario | Procedure | RTO | Verification |
|---|---|---|---|
| RDS instance failure (Single-AZ) | Automatic Multi-AZ failover | < 2 minutes | Health check detects, ALB re-routes |
| RDS corruption (logical) | Restore from PITR to new instance; swap DNS | < 4 hours (NFR-REL-002) | Data integrity check: row counts, constraint validation |
| Accidental table drop | Restore from PITR to point before DROP | < 2 hours | Schema + data comparison with expected state |
| Full region failure | Restore from cross-AZ snapshot (same region) | < 4 hours | Full application smoke test |
| S3 bucket deletion (catastrophic) | Re-create bucket; re-export from resume data | < 8 hours | Functional but historical exports lost (acceptable: data is in DB) |
| Schema migration failure | Rollback migration (drizzle-kit) + restore pre-migration snapshot if needed | < 1 hour | All queries succeed; no constraint violations |

### 6.4 Restore Rehearsal Requirements

| Rehearsal Type | Frequency | Acceptance Criteria |
|---|---|---|
| PITR restore to isolated instance | Monthly | Data integrity verified; RTO < 2 hours actual; application connects and passes health check |
| Schema migration rollback | Every migration (in isolated validation) | Forward + rollback in < 10 minutes; zero data loss; all constraints valid |
| Full backup restore (daily snapshot) | Quarterly | Restore to separate environment; full E2E test suite passes |
| ECS task replacement (simulated failure) | Weekly (automated) | New task healthy within 120s; zero dropped requests (ALB drain) |
| RDS Multi-AZ failover test | Quarterly | Automatic failover < 2 min; application reconnects via retry policy; zero user-visible errors |

### 6.5 Data Integrity Verification Post-Restore

| Check | Query/Validation | Pass Criteria |
|---|---|---|
| Resume count per user | `SELECT user_id, count(*) FROM resume GROUP BY user_id HAVING count(*) > 50` | 0 rows (soft limit) |
| Active resume invariant | `SELECT user_id, count(*) FROM resume WHERE status = 'ACTIVE' GROUP BY user_id HAVING count(*) > 1` | 0 rows |
| Lock consistency | `SELECT * FROM resume WHERE (locked_at IS NULL) != (locked_by_job_id IS NULL)` | 0 rows |
| Orphan snapshots | `SELECT rs.id FROM resume_revision_snapshot rs LEFT JOIN resume r ON rs.resume_id = r.id WHERE r.id IS NULL` | 0 rows |
| Orphan export records | `SELECT er.id FROM resume_export_record er LEFT JOIN resume r ON er.resume_id = r.id WHERE r.id IS NULL` | 0 rows |
| Revision continuity | `SELECT resume_id FROM resume_revision_snapshot GROUP BY resume_id HAVING max(base_revision) != (SELECT base_revision FROM resume WHERE id = resume_revision_snapshot.resume_id)` | 0 rows |

### 6.6 Acceptance Criteria

- **PASS**: PITR restore completes within 2 hours. Restored database passes all integrity checks (§6.5). Application health checks pass within 5 minutes of restore completion. Migration rollback restores schema to pre-migration state with zero data loss on existing rows. Multi-AZ failover causes 0 user-visible errors (retry policy absorbs).
- **FAIL**: Restore takes > 4 hours (RTO breach). OR restored data fails integrity checks. OR application cannot connect after restore without manual intervention. OR failover causes permanent lock corruption (orphan locks without matching jobs).

---

## Review

Reliability requirements derive directly from upstream NFR-REL-001 through NFR-REL-005. The 99.5% availability target is decomposed into SLI formula, error budget policy, and exclusion rules. Circuit breakers protect against cascading failures from cross-module and external dependencies while preserving unrelated operations. Retry policies respect CAS invariants (BR-RD-04) and idempotency (BR-RD-26). Health checks provide three-tier probing (liveness, readiness, startup) aligned with ECS/ALB lifecycle. Graceful degradation explicitly maps each dependency failure to its blast radius and client communication. Backup/restore procedures satisfy RPO 24h and RTO 4h with rehearsal requirements per NFR-REL-004.

**Verdict**: READY
