# Reliability Requirements -- job-control

## Upstream Coverage

Consumes: requirements.md §NFR-REL, §NFR-MNT, §NFR-PERF; functional-design artifacts for job-control

| Artifact | Section | Reference |
|---|---|---|
| Requirements | NFR-REL-001~005, NFR-MNT-003~005, NFR-PERF-005 | `inception/requirements-analysis/requirements.md` |
| Domain Entities | §3 State Machine, INV-01~15, §7 Partition/Retention | `construction/job-control/functional-design/domain-entities.md` |
| Business Rules | BR-JC-04~06 (transitions/CAS), BR-JC-10 (lease reclamation), BR-JC-19 (relay escalation), BR-JC-20~22 (DLQ) | `construction/job-control/functional-design/business-rules.md` |
| Tech Stack | §3.1 RDS gp3 encrypted, §3.2 SQS FIFO, §4.1 Fargate | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Security | SEC-JC-DATA-01~03 (encryption at rest) | `construction/job-control/nfr-requirements/security-requirements.md` |

---

## 1. Availability Target

### 1.1 Service-Level Objective

| Metric | Target | Measurement | Pass/Fail |
|---|---|---|---|
| Monthly availability (30-day rolling) | ≥ 99.5% | SLI = successful synthetic health probes / total probes (5-min intervals, 8640 probes/month). Successful = HTTP 200 from /health within 5 seconds AND job submission + status poll round-trip within latency budget. | **Pass**: ≤ 43.2 minutes total downtime per 30-day window (0.5% of 8640 probes = max 43 failed probes). **Fail**: > 43 failed probes in any rolling 30-day window. |
| Planned maintenance window | 0 minutes (zero-downtime deployment via rolling update) | ECS rolling deployment with min healthy 50%, max 200% | **Pass**: Zero failed health probes during deployment. **Fail**: Any probe failure during normal deployment. |
| Exclusion policy | Only pre-approved chaos engineering windows (labeled, time-bounded) | Calendar entry + audit record before exclusion | **Pass**: All exclusions documented with start/end/reason. **Fail**: Unexplained probe failures excluded post-hoc. |

### 1.2 Availability by Component

| Component | Dependency | Impact if Unavailable | Mitigation | Pass/Fail |
|---|---|---|---|---|
| PostgreSQL (RDS) | Primary data store | All operations fail | Multi-AZ deployment; automatic failover < 60s; application retry on connection reset | **Pass**: Failover completes within 60s; application reconnects automatically. **Fail**: Manual intervention required or downtime > 5 min. |
| SQS FIFO queues | Job dispatch | New job submissions succeed (outbox pattern) but jobs do not reach workers | Outbox pattern decouples submission from SQS; entries accumulate until SQS recovers | **Pass**: Job submission succeeds during SQS outage; jobs dispatched within 5 min of SQS recovery. **Fail**: Submission fails due to SQS unavailability. |
| ECS Fargate task | Compute | Service unavailable | Min 2 tasks; ECS replaces failed tasks within 60s; ALB routes to healthy only | **Pass**: Single task failure causes zero client errors. **Fail**: Client errors observed during single-task failure. |
| Secrets Manager | DB credentials at startup | New task cannot start | Credential cached in running task; only impacts cold starts during SM outage | **Pass**: Running tasks unaffected; new tasks retry startup 3 times with backoff. **Fail**: Running task loses DB connection due to SM outage. |

---

## 2. Circuit Breaker Settings

### 2.1 SQS Send Circuit Breaker (Outbox Relay)

| Parameter | Value | Rationale | Pass/Fail |
|---|---|---|---|
| Failure threshold | 5 consecutive SQS send failures | Matches BR-JC-19 max_relay_attempts; after 5 failures, relay stops attempting for this entry | **Pass**: After 5 failures, entry escalated to QUEUE_FAILED; no further send attempts. **Fail**: Relay retries indefinitely or stops after < 5. |
| Half-open window | 30 seconds after last failure | Allows relay to test SQS recovery without flooding | **Pass**: After 30s silence, relay attempts next pending entry. If succeeds, circuit closes. **Fail**: Circuit never re-closes after SQS recovery. |
| Recovery condition | 1 successful SQS send | Single success proves SQS operational | **Pass**: First successful send resumes normal relay. **Fail**: Multiple successes required causing unnecessary delay. |
| Scope | Per-queue (url-import, resume-normalize, ai-generation independently) | Failure on one queue does not block others | **Pass**: AI-generation queue failure does not prevent url-import relay. **Fail**: Cross-queue failure propagation. |

### 2.2 Database Connection Circuit Breaker

| Parameter | Value | Rationale | Pass/Fail |
|---|---|---|---|
| Failure threshold | 3 consecutive connection timeouts (> 5s) within 30s window | Indicates RDS failover in progress or network partition | **Pass**: Circuit opens; requests receive 503 with `DB_UNAVAILABLE` within 100ms (fail-fast). **Fail**: Requests hang for 30s waiting for dead connections. |
| Open state behavior | Return 503 immediately; do not attempt DB connection | Prevents connection pool exhaustion during outage | **Pass**: p99 response time < 200ms while circuit open. **Fail**: Requests queue waiting for DB. |
| Half-open window | 10 seconds | RDS Multi-AZ failover typically completes in 30-60s; 10s poll interval detects recovery quickly | **Pass**: After RDS failover completes, service resumes within 20s. **Fail**: Service remains unavailable > 2 min after DB recovery. |
| Recovery condition | 1 successful health query (`SELECT 1`) | Confirms connectivity and query execution | **Pass**: Health query success closes circuit; next request served from DB. **Fail**: Circuit remains open after successful health query. |
| Health query timeout | 2 seconds | Quick determination of connectivity | **Pass**: Timeout fires reliably at 2s. **Fail**: Health query hangs > 5s. |

### 2.3 Circuit Breaker Observability

| Requirement | Pass/Fail |
|---|---|
| Circuit state transitions (CLOSED -> OPEN -> HALF_OPEN -> CLOSED) emitted as structured log events with correlation_id | **Pass**: State transition visible in CloudWatch Logs within 5s. **Fail**: Circuit transitions unobservable. |
| CloudWatch metric: `circuit_breaker_state` per component (SQS per-queue, DB) | **Pass**: Dashboard shows circuit state history. **Fail**: No metric emitted. |
| Alert on OPEN state persisting > 5 minutes | **Pass**: Alert fires; on-call notified. **Fail**: Prolonged outage without notification. |

---

## 3. Retry Policy

### 3.1 HTTP Client Retries (JobApplication surface -- downstream calls)

Job-control itself does not make HTTP calls to external services (it dispatches to SQS). This section covers retry behavior for the NestJS health check and internal SDK calls.

| Operation | Max Retries | Backoff | Jitter | Pass/Fail |
|---|---|---|---|---|
| SQS SendMessage (relay) | 3 (SDK built-in) + 5 (application-level via BR-JC-19) | SDK: exponential base 100ms, max 20s. App: per BR-JC-23 | SDK: full jitter. App: ±20% | **Pass**: Transient SQS error retried up to 3 times by SDK; if all fail, app-level counts relay_attempt. **Fail**: Retry storms or immediate give-up on transient error. |
| SQS ReceiveMessage (DLQ) | 3 (SDK built-in) | Exponential base 100ms | Full jitter | **Pass**: Transient receive error retried; DLQ poll cycle continues. **Fail**: Single error stops DLQ reconciler permanently. |
| Secrets Manager GetSecretValue (startup) | 3 | Exponential base 1s, max 10s | Full jitter | **Pass**: Startup retries 3 times before failing. **Fail**: Single SM timeout prevents task startup. |
| SSM GetParameter (startup) | 3 | Exponential base 1s, max 10s | Full jitter | **Pass**: Configuration loaded after transient SSM error. **Fail**: Task fails to start on transient SSM issue. |

### 3.2 Database Operation Retries

| Operation | Max Retries | Backoff | Condition | Pass/Fail |
|---|---|---|---|---|
| CAS update (version conflict) | 1 reload + re-evaluate | 0ms (immediate) | Only on VERSION_MISMATCH (409); re-read current state, re-evaluate business rules, retry if still valid | **Pass**: Concurrent updates resolve via single retry; second conflict returns 409 to caller. **Fail**: Infinite retry loop or silent data loss. |
| Connection reset (RDS failover) | 3 | Exponential base 500ms, max 5s | Connection error or timeout; pool automatically reconnects | **Pass**: Request retried transparently; client unaware of failover. **Fail**: Client receives 500 during retryable connection error. |
| Serialization failure (deadlock) | 2 | Immediate (0ms then 100ms) | PostgreSQL serialization_failure error code 40001 | **Pass**: Retried query succeeds on clean snapshot. **Fail**: Deadlock propagated to client without retry. |

### 3.3 Job-Level Retry (Worker execution -- consumed by job-control state machine)

| Parameter | Configuration | Source | Pass/Fail |
|---|---|---|---|
| max_attempts per job type | 3 (all types) | domain-entities.md §6 | **Pass**: Job retried up to 3 times before terminal FAILED. **Fail**: Job fails after 1 attempt or retries > 3. |
| Retry delay formula | `min(base * 2^attempt, max) * (1 ± 0.2)` per BR-JC-23 | business-rules.md | **Pass**: Attempt 0: 30-36s (base=30); Attempt 1: 60-72s; Attempt 2: 96-144s (capped by max). **Fail**: Zero delay between retries or delay exceeds max_retry_delay_s. |
| Retry eligibility | Transient failures only; PERMANENT/POISON not retried | BR-JC-22 failure categories | **Pass**: PERMANENT error transitions directly to FAILED (no retry). **Fail**: Poison payload retried indefinitely. |
| Deadline enforcement | No retry scheduled past deadline_at | BR-JC-24 | **Pass**: Job past deadline transitions to FAILED without retry. **Fail**: Expired-deadline job re-queued. |

---

## 4. Health Check Endpoints

### 4.1 Liveness Probe

| Attribute | Value | Pass/Fail |
|---|---|---|
| Endpoint | `GET /health/liveness` | **Pass**: Returns 200 `{"status":"ok"}` when process is running. **Fail**: Any non-200 response while process is healthy. |
| Checks | Process is alive; event loop responsive (no > 5s block) | **Pass**: Response within 100ms. **Fail**: Response > 5s (indicates event loop stuck). |
| Failure action | ECS task restart | **Pass**: Unresponsive task restarted within 30s. **Fail**: Stuck task remains in service. |
| Interval | 10 seconds | |
| Timeout | 5 seconds | |
| Unhealthy threshold | 3 consecutive failures | |

### 4.2 Readiness Probe

| Attribute | Value | Pass/Fail |
|---|---|---|
| Endpoint | `GET /health/readiness` | **Pass**: Returns 200 with dependency status when ready to accept traffic. **Fail**: Returns 200 when dependencies are down. |
| Checks | PostgreSQL connectivity (SELECT 1 < 2s) + SQS reachability (GetQueueAttributes < 2s) | **Pass**: Both pass → 200; either fails → 503 with failing component identified. **Fail**: Returns 200 with dead DB connection. |
| Response format | `{"status":"ok","dependencies":{"database":"up","sqs":"up"}}` or `{"status":"degraded","dependencies":{"database":"up","sqs":"down"}}` | **Pass**: Response accurately reflects dependency state. **Fail**: Cached stale health status served. |
| Failure action | ALB deregisters target; no traffic routed | **Pass**: Zero requests sent to unready task. **Fail**: 5xx errors from requests to unready task. |
| Interval | 15 seconds | |
| Timeout | 5 seconds | |
| Unhealthy threshold | 2 consecutive failures | |

### 4.3 Detailed Health (Internal/Operator)

| Attribute | Value | Pass/Fail |
|---|---|---|
| Endpoint | `GET /health/detailed` (internal network only; not exposed via ALB) | **Pass**: Returns comprehensive status. **Fail**: Exposed to public internet. |
| Response includes | DB pool stats (total/idle/waiting), outbox queue depth, last reconciler run timestamps, circuit breaker states, uptime, version | **Pass**: All fields populated with current values. **Fail**: Any field missing or stale (> 60s old). |
| Authentication | Internal ALB or security group restriction (no public access) | **Pass**: Request from internet returns 404/timeout. **Fail**: Detailed health accessible publicly. |

---

## 5. Graceful Degradation Behaviors

### 5.1 SQS Unavailability

| Condition | Behavior | User Impact | Pass/Fail |
|---|---|---|---|
| SQS SendMessage fails (relay) | Outbox entries accumulate; relay retries per BR-JC-19; circuit breaker opens after 5 failures per queue | Job submission succeeds (202); status shows QUEUE_PENDING; user informed job is "queued, processing delayed" | **Pass**: Submissions continue; jobs dispatch within 5 min of SQS recovery. **Fail**: Submission fails or user sees success when job is stuck. |
| SQS ReceiveMessage fails (DLQ reconciler) | DLQ messages accumulate on SQS; reconciler retries next cycle (60s) | No user impact (DLQ resolution is operator workflow); alert fires | **Pass**: DLQ reconciler recovers automatically; no data loss. **Fail**: DLQ messages lost or reconciler stops permanently. |
| SQS outage > 30 minutes | QUEUE_PENDING jobs approach deadline_at; jobs past deadline transition to FAILED by lease expiry reconciler | User sees FAILED status with clear error code `QUEUE_DELIVERY_DELAYED` | **Pass**: Deadline enforcement provides deterministic failure rather than infinite waiting. **Fail**: Jobs stuck in QUEUE_PENDING indefinitely without user notification. |

### 5.2 Database Degradation

| Condition | Behavior | User Impact | Pass/Fail |
|---|---|---|---|
| RDS failover (30-60s) | Circuit breaker opens; requests fail-fast with 503; circuit half-opens after 10s; full recovery within 90s | Brief 503 responses (< 90s total); no data loss; CAS guarantees consistency after recovery | **Pass**: All requests succeed within 90s of failover start; zero data corruption. **Fail**: Extended outage > 5 min or orphaned state. |
| Slow queries (p99 > 500ms) | Connection pool pressure increases; scale-out triggered; alert fires | Latency increase for affected operations; submissions may timeout at 5s | **Pass**: Auto-scale adds capacity; slow query identified via pg_stat_statements. **Fail**: Cascading failure from pool exhaustion. |
| Connection pool exhaustion | Requests queued for up to 5s (pool acquire timeout); then 503 returned | Users see delayed responses or 503; retry succeeds on next available connection | **Pass**: 503 returned within 5s (not 30s hang); retry success rate > 90%. **Fail**: Requests hang indefinitely or data corruption. |

### 5.3 Partial System Failure

| Condition | Behavior | User Impact | Pass/Fail |
|---|---|---|---|
| Single ECS task crash | ALB health check detects within 20s; deregisters target; ECS launches replacement within 60s; remaining task(s) handle load | Zero failed requests (ALB drains connections from failing task) | **Pass**: No 5xx observed by clients during single-task failure. **Fail**: Client-visible errors during failover. |
| Outbox relay failure (logic error) | Only relay affected; HTTP endpoints continue serving; submissions succeed; jobs pile up in outbox; alert fires on depth > 200 | Job processing delayed but not lost; user sees QUEUE_PENDING status | **Pass**: Submissions continue; alert fires; manual relay restart restores flow. **Fail**: Submission fails due to unrelated relay error. |
| Lease expiry reconciler failure | Expired leases not reclaimed; workers holding expired leases may complete (result accepted) or timeout (client sees stale RUNNING) | Jobs in RUNNING past lease may appear stuck; next reconciler execution (30s) retries | **Pass**: Reconciler self-recovers; stuck jobs resolved within 2 cycles (60s). **Fail**: Jobs stuck in RUNNING permanently. |

---

## 6. Backup and Restore Requirements

### 6.1 Database Backup

| Requirement | Configuration | Pass/Fail |
|---|---|---|
| Automated daily snapshots | RDS automated backups enabled; retention period: 7 days | **Pass**: Daily snapshot exists for each of last 7 days. **Fail**: Gap in backup history. |
| Point-in-time recovery (PITR) | Enabled; granularity: 5 minutes (RDS default) | **Pass**: Restore to any point within last 7 days with ≤ 5 min data loss. **Fail**: PITR restore fails or data loss > 5 min. |
| RPO compliance | ≤ 24 hours (NFR-REL-003); actual capability: 5 minutes via PITR | **Pass**: RPO 5 min demonstrated in restore drill. **Fail**: Restore reveals > 24 hour data gap. |
| RTO compliance | ≤ 4 hours (NFR-REL-002); actual target: < 30 minutes for DB restore | **Pass**: DB restore + application reconnect + health check pass within 30 min. **Fail**: Restore takes > 4 hours. |
| Cross-AZ durability | Multi-AZ deployment with synchronous replication | **Pass**: Primary AZ failure; standby promotes; zero committed data loss. **Fail**: Data loss during AZ failover. |

### 6.2 Restore Procedures

| Scenario | Procedure | Validation | Pass/Fail |
|---|---|---|---|
| Accidental data deletion (operator error) | PITR to point before deletion; restore to new instance; compare and merge | Restored data matches expected state; no integrity constraint violations | **Pass**: Restore completes within 30 min; data integrity verified. **Fail**: Restore fails or data inconsistent. |
| Corrupted migration (bad schema change) | Rollback migration (reverse migration script); if impossible, PITR to pre-migration | All application queries succeed post-rollback; event log shows expected transition history | **Pass**: Rollback restores previous schema; application healthy. **Fail**: Rollback leaves orphan objects or constraint violations. |
| Full disaster recovery | Restore latest snapshot to new RDS instance in same region; update ECS task to point to new endpoint via Secrets Manager | Full service operational within 4 hours; all non-terminal jobs resumable | **Pass**: Service restored with zero committed-data loss within 4 hours. **Fail**: Data loss or service unavailable > 4 hours. |

### 6.3 Restore Validation (NFR-REL-004)

| Requirement | Pass/Fail |
|---|---|
| Quarterly restore drill executed in isolated environment (not shared production) | **Pass**: Drill completed with documented timeline, steps, and outcome. **Fail**: No drill within 90 days. |
| Restore drill verifies: data integrity, application connectivity, state machine consistency, event log completeness | **Pass**: All four checks pass post-restore. **Fail**: Any check fails without documented exception. |
| Migration rollback tested before every production deployment | **Pass**: Rollback script executed in isolated environment; success recorded as deployment prerequisite. **Fail**: Deployment proceeds without rollback verification. |
| Restore documentation updated after each drill | **Pass**: Runbook reflects actual execution steps. **Fail**: Runbook diverges from actual procedure. |

### 6.4 SQS Message Recovery

| Scenario | Recovery Path | Pass/Fail |
|---|---|---|
| Messages stuck in main queue (workers down) | Messages become visible after visibility timeout; new workers (after scale-out or fix) claim them | **Pass**: Messages reprocessed within visibility timeout + processing time. **Fail**: Messages permanently invisible. |
| Messages in DLQ | DLQ reconciler ingests to job_dlq_record; operator resolves (REQUEUE/ABANDON/MANUAL_FIX) | **Pass**: Every DLQ message tracked in DB with resolution audit trail. **Fail**: DLQ messages lost or untracked. |
| SQS queue deleted accidentally | Recreate queue via IaC (CDK); replay from outbox (QUEUE_PENDING/QUEUE_RETRYING entries still in DB) | **Pass**: Queue recreated; outbox relay resumes; no job data lost. **Fail**: Jobs in QUEUE_PENDING have no recovery path. |

---

## 7. Data Durability

### 7.1 Transaction Guarantees

| Requirement | Pass/Fail |
|---|---|
| Job submission (async_job + job_outbox) is atomic -- both commit or neither | **Pass**: DB crash between two INSERTs leaves zero rows. **Fail**: async_job without outbox or vice versa. |
| State transitions are atomic with event log append (single transaction) | **Pass**: State change and event_log INSERT in same TX; TX rollback leaves both unchanged. **Fail**: State changed without corresponding event. |
| CAS updates leave zero partial state on conflict | **Pass**: VERSION_MISMATCH returns 409; no columns modified. **Fail**: Partial column update on conflict. |

### 7.2 Event Log Durability

| Requirement | Pass/Fail |
|---|---|
| job_event_log is append-only; no DELETE or UPDATE permitted by application role | **Pass**: SQL DELETE/UPDATE on job_event_log from app role returns permission denied. **Fail**: Any mutation succeeds. |
| Event log persists through task restart, deployment, and DB failover | **Pass**: Events written before task crash are present after recovery. **Fail**: Events lost during failover. |
| 90-day hot retention; 365-day archive | **Pass**: Records older than 90 days archived; records older than 365 days purged with audit record. **Fail**: Unbounded growth or premature deletion. |

---

## 8. Failure Detection and Recovery Timing

| Failure Type | Detection Time | Recovery Time | Total Impact Duration | Pass/Fail |
|---|---|---|---|---|
| ECS task crash | 20s (ALB health check interval + unhealthy threshold) | 60s (new task launch + readiness) | ≤ 80s | **Pass**: ≤ 80s; zero client errors if min 2 tasks. **Fail**: > 2 min or client errors during recovery. |
| RDS failover | Immediate (connection error) | 30-60s (Multi-AZ promotion) + 10s (circuit breaker half-open) | ≤ 90s | **Pass**: ≤ 90s total; transparent to ongoing requests after recovery. **Fail**: > 5 min. |
| SQS regional outage | 5s (relay failure threshold) | Depends on AWS; outbox buffers indefinitely | Job dispatch delayed; submissions continue | **Pass**: No data loss; dispatch resumes automatically. **Fail**: Jobs lost. |
| Expired lease (worker crash) | 30s (reconciler interval) + lease_expires_at | Immediate state transition + retry delay | Variable: 30s + remaining lease + retry_delay | **Pass**: Job recovered within expected time budget. **Fail**: Job stuck beyond 2x lease duration. |
| Outbox relay stuck | 120s (outbox depth alarm threshold) | Manual investigation or task restart | ≤ 5 min with alarm + auto-restart | **Pass**: Alert fires within 2 min; auto-recovery or operator fix within 5 min. **Fail**: Silent failure > 10 min. |

---

## 9. Chaos Engineering Requirements

### 9.1 Failure Injection Scenarios (to be validated in isolated environment per NFR-REL-004)

| Scenario | Injection Method | Expected Behavior | Pass/Fail |
|---|---|---|---|
| Kill single ECS task | `aws ecs stop-task` | Zero client-visible errors; replacement within 60s | **Pass**: No 5xx in client metrics. **Fail**: Any client error. |
| Network partition between ECS and RDS (60s) | Security group rule modification | Circuit breaker opens; 503 responses; recovery within 10s of network restore | **Pass**: Service resumes within 10s of connectivity restoration. **Fail**: Service stuck after connectivity restored. |
| SQS throttling (inject delay) | Response delay injection via proxy | Outbox entries accumulate; relay circuit opens; alert fires | **Pass**: Jobs not lost; relay resumes after throttling ends. **Fail**: Jobs stuck in QUEUE_PENDING permanently. |
| Clock skew on one task (+5 minutes) | Container time manipulation | Lease calculations use server time; skewed task may grant shorter/longer leases; other tasks' reconciler corrects | **Pass**: No data corruption; reconciler detects and reclaims mis-timed leases. **Fail**: Permanent lease stuck or double-grant. |
| DB connection pool saturation (reduce max to 2) | Runtime config override | Requests queue; some timeout with 503; recovery when pool increased | **Pass**: No data corruption; requests either succeed or get clean 503. **Fail**: Hung connections or partial writes. |

---

## Review

Reliability requirements address the 99.5% availability target with SLI definition and measurement methodology, circuit breakers for both SQS (per-queue) and PostgreSQL with specified thresholds and recovery conditions, retry policies for every integration point with backoff and jitter specifications, health check endpoints (liveness, readiness, detailed) with response formats and failure actions, graceful degradation for each dependency failure mode, and backup/restore with RTO/RPO validation drills. Chaos engineering scenarios provide a testable validation plan. All requirements have symmetric pass/fail acceptance criteria traceable to upstream NFR-REL-001~005 and NFR-MNT-003~005.

**Verdict**: READY
