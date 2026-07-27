# Reliability Requirements — job-application-tracking

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT, §NFR-SEC; functional-design artifacts for job-application-tracking

| Upstream Artifact | Sections Referenced |
|---|---|
| `inception/requirements-analysis/requirements.md` | NFR-REL-001 (99.5% availability, 30-day), NFR-REL-002 (RTO 4h), NFR-REL-003 (RPO 24h), NFR-REL-004 (rollback verification), NFR-REL-005 (recovery semantics), NFR-MNT-005 (explicit failure) |
| `construction/job-application-tracking/functional-design/domain-entities.md` | Optimistic locking, status_history append-only, JSONB immutability |
| `construction/job-application-tracking/functional-design/business-rules.md` | BR-JAT-19 (CAS), BR-JAT-20 (eventual count consistency), BR-JAT-06/07 (draft cleanup) |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | RDS Multi-AZ, 7-day automated backup, ECS Fargate min 2 tasks |

---

## 1. Availability Target

### 1.1 Service Level Objective

| Parameter | Value | Upstream Reference |
|---|---|---|
| Target availability | 99.5% per 30-day rolling window | NFR-REL-001 |
| Allowed downtime | 3 hours 39 minutes per 30-day period | Derived from 99.5% |
| SLI definition | Synthetic health checks every 5 minutes that complete the `/health` endpoint within 5 seconds with HTTP 200 | NFR-REL-001 SLI formula |
| Success formula | (successful_checks / total_scheduled_checks) x 100 >= 99.5% | NFR-REL-001 |
| Excluded windows | Pre-approved chaos engineering / failure drill windows only (labeled in advance) | NFR-REL-001 |

### 1.2 Availability Decomposition

| Component | Individual Target | Basis |
|---|---|---|
| ECS Fargate (2+ tasks) | 99.99% | AWS SLA; multi-AZ placement |
| Application Load Balancer | 99.99% | AWS SLA |
| RDS PostgreSQL Multi-AZ | 99.95% | AWS SLA for Multi-AZ |
| S3 | 99.99% | AWS SLA |
| Combined (serial dependency) | ~99.93% (theoretical worst case) | Product of individual SLAs |
| Budget for application-level failures | 0.43% (99.5% - 99.07% infrastructure floor) | Covers deployments, bugs, config errors |

### 1.3 Maintenance Windows

| Activity | Expected Downtime | Mitigation |
|---|---|---|
| RDS minor version upgrade | < 60 seconds (Multi-AZ failover) | Automatic failover; application reconnects |
| ECS rolling deployment | Zero downtime | Min healthy percent 100%, new task healthy before old drains |
| RDS storage scaling | Zero downtime | Online operation for gp3 |
| Certificate rotation | Zero downtime | ALB handles cert swap atomically |

**Pass/Fail**: Monthly availability report MUST show >= 99.5%. If breached, a post-incident review with root cause and prevention measures is REQUIRED within 48 hours.

---

## 2. Circuit Breaker Configuration

### 2.1 Database Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 5 consecutive failures or > 50% failure rate in 60-second window | Prevents cascade during DB failover |
| Open state duration | 30 seconds | RDS Multi-AZ failover completes in < 30s; gives time for DNS propagation |
| Half-open probe interval | 10 seconds | Send 1 probe request to check recovery |
| Half-open success threshold | 3 consecutive successes | Confirms stable recovery before full traffic |
| Recovery action | Close circuit; resume normal operations | Automatic; no manual intervention |
| Monitored operations | All SQL queries via pg.Pool | Connection acquire timeout and query execution |

### 2.2 S3 Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 3 consecutive failures in 30-second window | S3 rarely fails; rapid circuit open indicates network/config issue |
| Open state duration | 15 seconds | S3 outages are typically brief or indicate VPC endpoint issue |
| Half-open success threshold | 2 consecutive successes | Lower bar than DB because S3 failures are rarer |
| Degraded behavior when open | Attachment operations return 503 with `Retry-After: 30`; all other operations continue normally | Attachments are non-critical path |

### 2.3 Cross-Module Call Circuit Breaker (e.g., resume-document verification)

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 5 failures in 60-second window | Cross-module calls are in-process (modular monolith); failures indicate module-level issue |
| Open state duration | 20 seconds | In-process recovery is fast |
| Half-open success threshold | 2 consecutive successes | Quick recovery expected |
| Degraded behavior when open | Attachment snapshot creation returns 503; other operations unaffected | Only attachment creation depends on cross-module verification |

**Pass/Fail**: When the database becomes unreachable for 30 seconds, the circuit breaker MUST open within 5 failures, the API MUST return 503 (not hang), and the circuit MUST close within 10 seconds of database recovery. Verified via chaos engineering (disconnect DB security group inbound rule).

---

## 3. Retry Policy

### 3.1 Database Operations

| Parameter | Value | Rationale |
|---|---|---|
| Retryable errors | Connection timeout, connection reset, `SERIALIZATION_FAILURE` (40001) | Transient connection issues and serialization conflicts |
| Non-retryable errors | Constraint violations, syntax errors, authentication failures | Permanent errors; retry would produce same result |
| Max retries | 2 (total 3 attempts) | Balances recovery vs. latency; 3 attempts x 5s timeout = 15s worst case |
| Backoff strategy | Exponential: 100ms, 300ms | Short initial delay for transient connection drops |
| Jitter | +/- 50ms random | Prevents thundering herd after DB failover |
| CAS conflict (version mismatch) | No retry; return 409 to client | BR-JAT-19: client must re-read and re-submit |

### 3.2 S3 Operations

| Parameter | Value | Rationale |
|---|---|---|
| Retryable errors | 5xx responses, `SlowDown`, `RequestTimeout`, network errors | Standard S3 transient errors |
| Max retries | 3 (AWS SDK default) | S3 has built-in retry in SDK |
| Backoff strategy | Exponential with full jitter (SDK default) | AWS recommended practice |
| Non-retryable | 403 (permission), 404 (not found), 400 (bad request) | Permanent errors |

### 3.3 Cross-Module Calls

| Parameter | Value | Rationale |
|---|---|---|
| Retryable errors | Internal timeout (module did not respond in 3s) | Transient load on sibling module |
| Max retries | 1 (total 2 attempts) | In-process calls; if module is down, retry won't help |
| Backoff | 50ms fixed | Short delay; same process |
| Non-retryable | Validation errors, 403, 404 | Permanent business logic rejections |

### 3.4 URL Import Job Submission (SQS)

| Parameter | Value | Rationale |
|---|---|---|
| Retryable | SQS SendMessage failures (network, throttle) | Transient SQS issues |
| Max retries | 3 | SQS is highly available; 3 retries covers brief blips |
| Backoff | Exponential: 200ms, 600ms, 1800ms | Increasing delay for sustained issues |
| Non-retryable | Invalid message body, queue not found | Configuration errors |

**Pass/Fail**: Under a 5-second database connectivity blip (simulated by dropping/restoring security group), no more than 5 requests FAIL (circuit opens); all subsequent requests during the open window receive 503 immediately (no hang); after recovery, normal operation resumes within 15 seconds.

---

## 4. Health Check Endpoints

### 4.1 Liveness Check

| Aspect | Configuration |
|---|---|
| Path | `GET /health/live` |
| Response (healthy) | `200 OK` with `{"status": "alive", "timestamp": "<ISO-8601>"}` |
| Response (unhealthy) | `503 Service Unavailable` with `{"status": "dead", "reason": "<description>"}` |
| Check criteria | Node.js event loop responsive (not blocked > 5s) |
| Timeout | 5 seconds |
| Used by | ECS task health check (determines task replacement) |
| Interval | 30 seconds |
| Unhealthy threshold | 3 consecutive failures |
| Healthy threshold | 2 consecutive successes |

### 4.2 Readiness Check

| Aspect | Configuration |
|---|---|
| Path | `GET /health/ready` |
| Response (ready) | `200 OK` with `{"status": "ready", "checks": {"database": "up", "pool": "available"}}` |
| Response (not ready) | `503 Service Unavailable` with `{"status": "not_ready", "checks": {"database": "down", "pool": "exhausted"}}` |
| Check criteria | (1) DB connection acquirable within 3s, (2) Pool has >= 1 idle connection or can create one, (3) Circuit breaker is not open |
| Timeout | 5 seconds |
| Used by | ALB target group health check (determines request routing) |
| Interval | 15 seconds |
| Unhealthy threshold | 2 consecutive failures |
| Healthy threshold | 2 consecutive successes |

### 4.3 Deep Health Check (Administrative)

| Aspect | Configuration |
|---|---|
| Path | `GET /health/deep` |
| Response | `200 OK` with full diagnostics or `503` with failing checks |
| Check criteria | (1) Simple SELECT 1 against DB, (2) S3 HeadBucket call, (3) JWKS endpoint reachable, (4) Pool stats, (5) Memory usage, (6) Circuit breaker states |
| Timeout | 10 seconds |
| Rate limit | 1 request/minute (expensive; not for ALB) |
| Used by | Synthetic monitoring / operational dashboards |
| Authentication | Requires valid JWT (no unauthenticated deep probing) |

**Pass/Fail**: When a task's database connection is severed, the readiness check MUST return 503 within 5 seconds. The ALB MUST stop routing traffic to that task within 30 seconds (2 failures x 15s interval). The liveness check MUST remain 200 (task is alive but not ready).

---

## 5. Graceful Degradation Behaviors

### 5.1 Degradation Matrix

| Failure Scenario | Affected Operations | Degraded Behavior | User-Visible Impact |
|---|---|---|---|
| Database unreachable | All operations | Circuit open; all endpoints return 503 with `Retry-After: 30` | "Service temporarily unavailable. Please try again shortly." |
| S3 unreachable | Attachment download/upload only | Attachment endpoints return 503; all other CRUD operations continue normally | Attachment operations fail; posting CRUD unaffected |
| JWKS endpoint unreachable | Authentication (after cache expires) | Use cached keys until TTL; after 5min, return 401 on new key IDs | Users with existing tokens continue; new logins may fail at identity provider level |
| job-control (SQS) unreachable | URL import submission only | Import endpoint returns 503; manual posting creation unaffected | "Import unavailable. Create posting manually." |
| Cross-module (resume verification) | Attachment snapshot creation only | Return 503 for attachment creation; all other operations continue | Cannot attach resume; can still create/edit postings |
| Single ECS task failure | Requests routed to that task | ALB drains and re-routes; in-flight requests fail with 5xx; subsequent requests succeed on healthy tasks | Brief error for ~30s during drain; no data loss |
| RDS Multi-AZ failover | All DB operations for ~30s | Circuit opens during failover; requests get 503; auto-recovers when DNS propagates | 30-60 second outage; self-healing |

### 5.2 Error Response Contract

All 5xx degradation responses MUST follow this format:

```json
{
  "statusCode": 503,
  "error": "SERVICE_UNAVAILABLE",
  "message": "The requested operation is temporarily unavailable.",
  "retryAfter": 30,
  "correlationId": "uuid-v4",
  "degradedComponent": "database|storage|import|attachment",
  "timestamp": "ISO-8601"
}
```

**Requirements**:
- NFR-MNT-005: No silent failures. Every degradation produces an observable error with correlation ID.
- No raw exception messages exposed to clients.
- No valid-looking empty results (e.g., empty list when DB is down).
- Correlation ID links client response to server-side logs and traces.

### 5.3 Partial Operation Support

| Scenario | Behavior | Rationale |
|---|---|---|
| Folder count update fails after posting creation | Posting creation succeeds; count is inconsistent until reconciliation | BR-JAT-20: count is advisory; eventual consistency acceptable |
| Status history append fails during status change | Entire operation rolls back (same transaction) | Audit trail integrity is non-negotiable per BR-JAT-18 |
| S3 upload succeeds but DB INSERT fails | Orphan S3 object; cleaned by weekly reconciliation job | Prefer no phantom DB records pointing to missing S3 objects |
| DB INSERT succeeds but S3 pre-signed URL generation fails | DB record exists; user can retry download via separate endpoint | Record is the primary artifact; URL is on-demand |

**Pass/Fail**: During an S3 outage simulation, posting CRUD operations (list, create, update, delete, search) MUST continue with zero errors. Only attachment-specific endpoints may return 503.

---

## 6. Backup and Restore Requirements

### 6.1 Database Backup

| Parameter | Value | Upstream Reference |
|---|---|---|
| Automated backup retention | 7 days | NFR-REL-003 (RPO 24h), tech-stack-decisions (7-day retention) |
| Backup window | 03:00-04:00 UTC daily | Low-traffic period |
| Backup type | RDS automated snapshots (consistent, encrypted) | Full snapshot, not WAL-only |
| Point-in-time recovery | Enabled; 5-minute granularity | RPO can be as low as 5 minutes in practice |
| Cross-region backup | Not required (single region) | Project constraint: single AWS account, primary region |
| Manual snapshot before migration | REQUIRED before any schema migration to shared environment | NFR-REL-004: rollback verification |

### 6.2 S3 Backup

| Parameter | Value | Rationale |
|---|---|---|
| S3 durability | 99.999999999% (11 nines, built-in) | S3 standard storage class; no additional backup needed |
| Versioning | Disabled | Attachment snapshots are immutable (BR-JAT-15); no overwrite scenario |
| Cross-region replication | Not required | Single region constraint |
| Deletion protection | MFA Delete disabled; no lifecycle expiration rule | Orphan cleanup is explicit via reconciliation job; no accidental mass deletion path |

### 6.3 Restore Procedures

| Scenario | Procedure | RTO | RPO | Verification |
|---|---|---|---|---|
| Table corruption / accidental mass DELETE | Point-in-time recovery to new RDS instance; swap DNS endpoint | < 2 hours | 5 minutes (PITR granularity) | Restore drill: create PITR instance, verify row counts match pre-corruption snapshot |
| Complete RDS failure (both AZs) | Restore from latest automated snapshot to new instance | < 4 hours | <= 24 hours (snapshot interval) | Restore drill: snapshot restore, application connectivity test, data integrity check |
| S3 object deletion | Re-create from source document (attachment is a snapshot of resume/cover letter) | N/A (rebuild from source) | N/A (source of truth is in sibling module) | Verify source_document_id still exists; regenerate PDF snapshot |
| Application rollback (bad deployment) | ECS service rollback to previous task definition revision | < 15 minutes | 0 (data unaffected by app rollback) | ECS rollback drill: revert task definition, health check pass |
| Schema migration rollback | Execute down migration; verify schema matches previous state | < 30 minutes | 0 (data preserved by reversible migration) | Migration drill: apply up, verify, apply down, verify original schema restored |

### 6.4 Restore Verification Requirements (NFR-REL-004)

| Verification | Frequency | Pass Criteria |
|---|---|---|
| PITR restore drill | Before each shared-environment schema migration | Restored instance passes all integration tests; row counts match within RPO window |
| Snapshot restore drill | Quarterly (or before major infrastructure change) | Full restore completes within 4 hours; application connects and passes health checks |
| Application rollback drill | Before each shared-environment deployment | Previous task definition passes health checks and serves traffic within 15 minutes |
| Migration down drill | Before each shared-environment schema migration | Down migration executes without error; schema diff shows no residual changes |

**Pass/Fail**: 
- RPO: A simulated data corruption at T must be recoverable to state at T - 24h or better. Verified by comparing restored row counts and checksums against a pre-corruption reference.
- RTO: Full service restoration from backup MUST complete within 4 hours. Measured from incident declaration to first successful synthetic health check.
- Rollback: Application rollback MUST restore service within 15 minutes. Schema rollback MUST restore previous schema within 30 minutes.

---

## 7. Data Integrity and Consistency

### 7.1 Transaction Guarantees

| Operation | Isolation Level | Consistency Requirement |
|---|---|---|
| Single-row read | Read Committed (PostgreSQL default) | Sees latest committed state |
| List/search | Read Committed | May not include in-flight writes (acceptable) |
| Create posting | Read Committed + application CAS | Atomic insert; version = 1 |
| Update posting | Read Committed + CAS (WHERE version = N) | Atomic update; version incremented exactly once |
| Status change + history append | Single transaction | Both succeed or both fail; no partial state |
| Draft confirmation + field merge | Single transaction | Atomic transition from DRAFT to CONFIRMED |
| Folder delete + posting nullification | Cascading (ON DELETE SET NULL) | Database-enforced; no application coordination needed |

### 7.2 Consistency Verification

| Check | Method | Frequency |
|---|---|---|
| Folder posting_count accuracy | SELECT count(*) vs stored count | Every 6 hours (reconciliation job) |
| Orphan S3 objects | S3 inventory vs DB posting_ids | Weekly |
| Orphan attachment records (posting deleted) | Should not exist (CASCADE) | Integration test: verify CASCADE behavior |
| status_history entry count vs actual transitions | Audit log correlation | Integration test |

**Pass/Fail**: After any failure scenario (task crash, DB failover, deployment rollback), a data integrity check MUST confirm: (1) no posting has version < 1, (2) no DRAFT posting has null import_draft_data, (3) no non-URL_IMPORT posting has import_status != CONFIRMED, (4) all folder counts reconcile within 1 cleanup cycle.

---

## Review

Reliability requirements cover: availability (99.5% SLO with SLI formula and decomposition), circuit breakers (DB, S3, cross-module with specific thresholds and recovery), retry policies (per-dependency with backoff and jitter), health checks (liveness, readiness, deep — each with interval, threshold, and ALB behavior), graceful degradation (per-component failure matrix with error contracts), and backup/restore (7-day retention, PITR, restore drills, RTO 4h, RPO 24h). All trace to NFR-REL-001 through NFR-REL-005 and NFR-MNT-005. Each requirement has explicit pass/fail criteria suitable for automated verification or drill execution.

**Verdict**: READY
