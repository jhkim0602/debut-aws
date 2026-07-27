# Reliability Requirements — interview-runtime

## Upstream Coverage

Consumes: requirements.md §NFR-REL, §NFR-PERF, §NFR-MNT, §NFR-OPS; functional-design artifacts for interview-runtime (domain-entities.md, business-rules.md)

| Artifact | Relevant Sections |
|---|---|
| requirements.md | NFR-REL-001 (99.5% availability), NFR-REL-002 (RTO 4h), NFR-REL-003 (RPO 24h), NFR-REL-004 (rollback verification), NFR-REL-005 (interview progress preserved on reconnect/restart) |
| requirements.md | NFR-PERF-002 (error rate < 1%), NFR-MNT-005 (error envelopes with correlation IDs) |
| requirements.md | NFR-OPS-003 (deployment rollback), NFR-OPS-005 (log retention 30 days, backup 7 days) |
| business-rules.md | BR-IR-04 (nonce replay), BR-IR-09 (heartbeat/lease), BR-IR-12 (OCC), BR-IR-21 (120s reconnect), BR-IR-22 (partial turn restart), BR-IR-24 (LangGraph checkpoint resume) |
| domain-entities.md | Session state machine, turn lifecycle, partitioned tables, data retention |
| tech-stack-decisions.md | ECS Fargate min=2, RDS db.t4g.medium, ALB with health checks |

---

## 1. Availability Target

### 1.1 Service Level Objective (upstream: NFR-REL-001)

| Parameter | Value |
|---|---|
| Target | 99.5% monthly availability (30-day rolling window) |
| SLI Definition | Percentage of synthetic interview-journey checkpoints that succeed functionally within the defined timeout, measured every 5 minutes |
| SLI Numerator | Count of checkpoint executions completing successfully within timeout |
| SLI Denominator | Total scheduled checkpoint execution attempts |
| Allowed Downtime | ~3.6 hours per 30-day period |
| Exclusions | Only pre-approved, labeled fault-injection training windows |
| Inclusions | Planned deployments, internal failures, deployment failures, external provider failures that breach degraded contract |

### 1.2 Synthetic Journey Checkpoints

| Checkpoint | Frequency | Timeout | Success Criteria |
|---|---|---|---|
| Health endpoint responsive | Every 1 minute | 5s | HTTP 200 with `{"status": "healthy"}` |
| Ticket issuance flow | Every 5 minutes | 10s | Valid ticket returned with correct signature |
| WebSocket upgrade + session.init | Every 5 minutes | 15s | 101 upgrade, session.init acknowledged |
| Full turn cycle (synthetic audio) | Every 15 minutes | 60s | Question delivered, synthetic audio accepted, transcript returned |

**Acceptance Criteria**:
- PASS: Synthetic monitors are deployed, emit results to CloudWatch, and the 30-day SLI calculation shows >= 99.5%.
- FAIL: SLI drops below 99.5% in any 30-day window (excluding approved fault-injection windows), OR synthetic monitors are not operational.

### 1.3 Component Availability Dependencies

| Component | Impact if Unavailable | Acceptable Downtime Contribution |
|---|---|---|
| ECS tasks (all instances) | Total service outage | 0 — minimum 2 tasks prevents single-task failure |
| RDS PostgreSQL | Total service outage (no state) | < 30 minutes (Multi-AZ failover) |
| ALB | Total service outage (no ingress) | AWS-managed; 99.99% SLA |
| S3 | Audio upload fails; turn pipeline stalls | Degraded mode: sessions continue but audio not stored |
| Bedrock | Plan generation and evaluation fail | Degraded mode: sessions pause with PROVIDER_UNAVAILABLE |
| Transcribe Streaming | STT fails; turns cannot be transcribed | Degraded mode: text fallback if available; otherwise turn fails |
| Polly | TTS fails; feedback not delivered as audio | Degraded mode: text feedback delivered instead |
| Secrets Manager | Cannot issue new tickets (signing key unavailable) | Cached key valid for full 90-day rotation period; impact only if cache cold |

**Acceptance Criteria**:
- PASS: Single-component failure does not cause total service outage (except RDS, mitigated by Multi-AZ). Degraded modes are tested and documented.
- FAIL: Single S3 or Bedrock failure causes total session failure with no graceful degradation.

---

## 2. Circuit Breaker Settings

### 2.1 Circuit Breakers per External Dependency

| Dependency | Failure Threshold | Half-Open Window | Recovery Probe | Success Threshold |
|---|---|---|---|---|
| Amazon Bedrock (plan generation) | 3 consecutive failures OR 50% failure rate in 60s window | 30 seconds | Single invocation with synthetic prompt | 2 consecutive successes |
| Amazon Bedrock (turn evaluation) | 3 consecutive failures OR 50% failure rate in 60s window | 30 seconds | Single invocation with synthetic prompt | 2 consecutive successes |
| Amazon Transcribe Streaming | 3 consecutive stream creation failures in 60s | 30 seconds | Single stream open with 5s audio silence | 2 consecutive successful stream opens |
| Amazon Polly | 3 consecutive failures OR 50% failure rate in 60s | 20 seconds | Single SynthesizeSpeech with short text | 2 consecutive successes |
| D2 platform-api (report submission) | 3 consecutive 5xx responses in 60s | 60 seconds | GET /health on D2 | 2 consecutive 2xx responses |
| RDS PostgreSQL | 5 consecutive connection failures | 10 seconds | Single `SELECT 1` query | 3 consecutive successes |

### 2.2 Circuit Breaker States

| State | Behavior |
|---|---|
| CLOSED (normal) | All requests pass through; failures counted |
| OPEN | Requests immediately fail with `PROVIDER_UNAVAILABLE`; no outbound calls |
| HALF-OPEN | Limited probes sent (1 per half-open window); success transitions to CLOSED, failure returns to OPEN |

### 2.3 Circuit Breaker Metrics

| Metric | Dimensions | Alarm |
|---|---|---|
| `interview_runtime.circuit_breaker.state` | dependency_name, state | OPEN state for > 5 minutes |
| `interview_runtime.circuit_breaker.failures` | dependency_name | > 10 failures in 5 minutes |
| `interview_runtime.circuit_breaker.recovery_time_ms` | dependency_name | p95 > 120 seconds (2 minutes) |

**Acceptance Criteria**:
- PASS: Circuit breaker opens within 3 failures and prevents cascade. Half-open probe succeeds and circuit closes within 60 seconds of dependency recovery. No thundering herd on recovery.
- FAIL: Circuit breaker does not open (allows unlimited failures to propagate), OR circuit does not close within 120 seconds of dependency recovery, OR all tasks probe simultaneously (thundering herd).

---

## 3. Retry Policy

### 3.1 Retry Configuration per Operation

| Operation | Max Retries | Backoff | Jitter | Timeout per Attempt | Idempotent |
|---|---|---|---|---|---|
| Bedrock InvokeModel (plan) | 1 | 2s fixed | +/- 500ms random | 30s | Yes (deterministic input) |
| Bedrock InvokeModel (eval) | 1 | 1s fixed | +/- 300ms random | 15s | Yes (inputHash-based) |
| Transcribe stream creation | 2 | 1s exponential (1s, 2s) | +/- 500ms | 10s | Yes (new stream) |
| Polly SynthesizeSpeech | 1 | 1s fixed | +/- 300ms | 5s | Yes (same text input) |
| S3 PutObject (audio chunk) | 2 | 500ms exponential (500ms, 1s) | +/- 200ms | 10s | Yes (same checksum) |
| D2 report submission | 1 | 2s fixed | +/- 500ms | 5s | Yes (report_job_id idempotency, BR-IR-27) |
| PostgreSQL query | 1 | 100ms fixed | None | 5s | Depends on query (CAS is safe to retry) |
| Secrets Manager GetSecretValue | 2 | 1s exponential | +/- 300ms | 5s | Yes (read-only) |

### 3.2 Retry Exclusions (Do NOT Retry)

| Condition | Action Instead |
|---|---|
| HTTP 400 Bad Request | Return error immediately (client error, not transient) |
| HTTP 403 Forbidden | Return error immediately (authorization failure) |
| HTTP 409 Conflict | Return conflict error (state machine violation) |
| Circuit breaker OPEN | Return PROVIDER_UNAVAILABLE immediately |
| Timeout on 2nd attempt | Mark operation FAILED; surface error to client |
| PostgreSQL constraint violation (unique, FK) | Return appropriate domain error |
| Audio chunk checksum mismatch | Reject immediately (client must retransmit) |

### 3.3 Retry Observability

| Metric | Dimensions | Alert |
|---|---|---|
| `interview_runtime.retry.count` | operation, attempt_number | > 20 retries/minute for any operation |
| `interview_runtime.retry.exhausted` | operation | > 5 exhausted retries/minute |
| `interview_runtime.retry.latency_overhead_ms` | operation | p95 retry overhead > 5s |

**Acceptance Criteria**:
- PASS: Retries are transparent to the user for transient failures; client receives final result (success or terminal failure) without knowing retries occurred. Total retry time does not exceed the operation timeout budget.
- FAIL: Retries cause duplicate side effects (e.g., duplicate S3 objects, duplicate report submissions), OR retries exceed the latency budget causing timeout cascades.

---

## 4. Health Check Endpoints

### 4.1 Endpoint Specifications

| Endpoint | Purpose | Auth | Method | Interval |
|---|---|---|---|---|
| `GET /health` | ALB target group health check (liveness) | None (rate-limited to 60 req/min per IP) | GET | Every 30s from ALB |
| `GET /ready` | Readiness probe (deep dependency check) | None (rate-limited) | GET | Every 60s from monitoring |
| `GET /metrics` | Prometheus-format metrics (internal only) | VPC-only (SEC-IR-AUTHZ-08) | GET | Every 15s from scraper |

### 4.2 Health Check Response Format

**`GET /health` (Liveness)**:
```json
{
  "status": "healthy",
  "timestamp": "2026-07-27T10:00:00Z",
  "version": "1.2.3",
  "uptime_seconds": 3600
}
```
- Response time target: < 5ms
- Returns HTTP 200 if the process is running and the event loop is responsive
- Returns HTTP 503 if the event loop is blocked (watchdog detects > 5s stall)

**`GET /ready` (Readiness)**:
```json
{
  "status": "ready",
  "timestamp": "2026-07-27T10:00:00Z",
  "checks": {
    "database": {"status": "up", "latency_ms": 3},
    "s3": {"status": "up", "latency_ms": 15},
    "secrets": {"status": "up", "cached": true}
  }
}
```
- Response time target: < 100ms
- Returns HTTP 200 if ALL dependency checks pass
- Returns HTTP 503 with failed check details if ANY critical dependency is unreachable
- Critical dependencies for readiness: database, secrets (cached)
- Non-critical for readiness (degraded OK): S3, Bedrock, Transcribe, Polly

### 4.3 ALB Health Check Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Path | `/health` | Lightweight liveness check |
| Interval | 30 seconds | Balance between detection speed and load |
| Timeout | 5 seconds | Unhealthy if event loop is stalled |
| Healthy threshold | 2 consecutive | Avoid flapping |
| Unhealthy threshold | 3 consecutive | 90 seconds to detect truly dead task |
| Success codes | 200 | Only healthy response accepted |

**Acceptance Criteria**:
- PASS: ALB removes an unhealthy task within 90 seconds of health check failure. Readiness endpoint correctly reports dependency status. Metrics endpoint is unreachable from outside VPC.
- FAIL: Unhealthy task continues receiving traffic > 120 seconds after failure, OR readiness returns 200 when database is unreachable, OR metrics endpoint is accessible from public internet.

---

## 5. Graceful Degradation Behaviors

### 5.1 Degradation Modes by Dependency Failure

| Dependency Failure | Degraded Behavior | Client Notification | Recovery |
|---|---|---|---|
| Bedrock (plan generation) unavailable | New session creation returns 503 with `PROVIDER_UNAVAILABLE`; existing sessions continue normally | Error response with retry-after header (30s) | Circuit breaker recovery; client retries |
| Bedrock (evaluation) unavailable | Turn marked FAILED with `EVALUATION_UNAVAILABLE`; session continues to next turn with text-only feedback | WebSocket message: `turn.evaluation_failed` with fallback text | Manual retry of failed turn evaluation when Bedrock recovers |
| Transcribe unavailable | Turn cannot progress past AWAITING_RESPONSE; client notified to retry or skip | WebSocket message: `turn.stt_unavailable` with option to skip or retry | Client retries; or skips turn (BR-IR rule) |
| Polly unavailable | Evaluation text delivered as WebSocket text message instead of TTS audio | WebSocket message: `turn.tts_unavailable` with text feedback payload | Graceful — user receives feedback in text form |
| S3 unavailable | Audio chunks buffered in-memory (up to 5 MiB per session); if buffer full, turn fails | WebSocket message: `storage.degraded`; audio may be lost for this turn | Buffer drains when S3 recovers; turn may need restart |
| RDS unavailable | All operations fail; existing WebSocket connections stay open but cannot progress | WebSocket message: `service.degraded`; HTTP returns 503 | Multi-AZ failover (~30s); sessions resume after |
| D2 API unavailable | Report submission deferred; session still completes; job_id remains null | No immediate client impact; report generated later | Retry submission on next ready check or manual trigger |

### 5.2 Degradation Priorities

| Priority | Behavior |
|---|---|
| 1 (Highest) | Preserve completed turn data (transcripts, evaluations) — never lose confirmed work |
| 2 | Keep active WebSocket connections alive during transient failures |
| 3 | Allow session progression (skip failed non-critical steps) |
| 4 (Lowest) | Maintain full audio recording (can be sacrificed if S3 is down) |

**Acceptance Criteria**:
- PASS: Polly failure results in text feedback delivery with zero user-visible error. Bedrock evaluation failure allows session to continue to next turn. S3 failure does not immediately terminate the WebSocket connection. All degradation modes are tested via fault injection.
- FAIL: Any single provider failure causes total session termination with data loss, OR degradation mode is untested.

---

## 6. Backup and Restore Requirements

### 6.1 RDS Backup Configuration (upstream: NFR-REL-003, NFR-OPS-005)

| Parameter | Value | Rationale |
|---|---|---|
| Automated backups | Enabled | AWS-managed daily snapshots |
| Backup retention | 7 days (NFR-OPS-005) | Provides 7 recovery points |
| Backup window | 03:00-04:00 UTC (low-traffic period) | Minimize performance impact |
| Multi-AZ | Enabled | Automatic failover for high availability (NFR-REL-001) |
| Point-in-time recovery (PITR) | Enabled; 5-minute granularity | RPO < 5 minutes (well within 24h target per NFR-REL-003) |
| Manual snapshots | Before each deployment; retained for 14 days | Deployment rollback evidence (NFR-REL-004) |

### 6.2 S3 Data Protection

| Mechanism | Configuration | Rationale |
|---|---|---|
| Versioning | Enabled on interview audio bucket | Protect against accidental deletion |
| Cross-region replication | NOT configured (single-region requirement) | Project constraint: single region |
| Lifecycle rules | 30-day transition; 90-day permanent delete for audio | FR-INT-008 (audio not stored long-term) |
| MFA Delete | NOT configured (operational overhead for 2-person team) | Acceptable risk given IAM policy enforcement |

### 6.3 Restore Procedures and Testing (upstream: NFR-REL-004)

| Scenario | Procedure | RTO Target | Verification |
|---|---|---|---|
| RDS point-in-time restore | Restore to new instance; validate data; swap endpoint | < 2 hours | Restore drill quarterly; verify row counts and data integrity |
| RDS snapshot restore | Restore full snapshot; apply WAL if needed | < 1 hour | Restore drill quarterly; run migration validation |
| Deployment rollback (application) | ECS rolling update to previous task definition revision | < 15 minutes | Blue-green or rolling deployment with health checks |
| Schema migration rollback | Execute reverse migration (Alembic downgrade) | < 30 minutes | Tested in isolated validation window before shared environment deployment |
| S3 object recovery | Restore from versioned object | Immediate | Verify object integrity via checksum |

### 6.4 Backup Verification Schedule

| Test | Frequency | Success Criteria | Evidence |
|---|---|---|---|
| RDS restore to ephemeral instance | Monthly | Restored DB passes schema validation + synthetic data integrity check + application health check | Restore report with timestamps, row counts, integrity checksums |
| Application rollback drill | Before each shared-environment deployment | Previous version serves traffic correctly within 15 minutes | Deployment log showing successful rollback |
| Migration rollback drill | Before each schema migration | Downgrade migration executes without error; application version N-1 works with schema N-1 | Migration log and application smoke test |

**Acceptance Criteria (upstream: NFR-REL-004)**:
- PASS: Deployment rollback, migration rollback, and backup restore are tested in isolation before shared-environment deployment. Evidence (timestamps, integrity checks, success/failure) is recorded for each drill.
- FAIL: Any rollback procedure is untested before shared-environment deployment, OR restore drill reveals data inconsistency, OR RTO exceeds 4 hours (NFR-REL-002).

---

## 7. Session Recovery and Data Preservation (upstream: NFR-REL-005)

### 7.1 Interview Progress Preservation

| Scenario | Preserved Data | Recovery Mechanism | Max Data Loss |
|---|---|---|---|
| Client network interruption | All completed turns, current session state, plan | 120s reconnect window (BR-IR-21) + LangGraph checkpoint resume (BR-IR-24) | Current turn's in-progress audio (restarted per BR-IR-22) |
| ECS task termination | All completed turns (in PostgreSQL), LangGraph checkpoint | Client reconnects to different task; resumes from checkpoint | Current turn's in-progress audio (restarted per BR-IR-22) |
| ECS rolling deployment | Active sessions PAUSE during draining | 120s deregistration delay; client reconnects to new task | Zero loss for sessions that reconnect within window |
| RDS failover | Committed data preserved | Multi-AZ automatic failover (~30s); application reconnects via asyncpg pool | In-flight uncommitted writes (max 1 turn state transition) |
| Application crash (unhandled exception) | All data committed before crash | ECS restarts task; client reconnects | Current turn state if not yet committed |

### 7.2 Checkpoint Guarantees

| Checkpoint Event | What is Persisted | Frequency |
|---|---|---|
| Session creation (INITIALIZING) | session row, langgraph_thread_id | Once per session |
| Plan generation complete (INITIALIZING -> ACTIVE) | plan JSONB, LangGraph checkpoint | Once per session |
| Turn completion (COMPLETE/SKIPPED) | turn row with transcript + evaluation + timestamps | Once per turn |
| Turn audio commit (AWAITING_RESPONSE -> TRANSCRIBING) | audio_chunk_count, total_audio_bytes | Once per turn |
| Session status transition | status, timestamps, version | On every transition |
| Heartbeat | lease_expires_at only (lightweight) | Every 15 seconds |

**Acceptance Criteria (upstream: NFR-REL-005)**:
- PASS: Completed turns are NEVER lost regardless of failure scenario. Session resumes from LangGraph checkpoint with correct plan and turn progress after any single-component failure. User does not need to repeat completed turns.
- FAIL: A completed turn (COMPLETE status in DB) is lost or corrupted after recovery, OR session resumes with wrong plan/progress, OR user is forced to repeat a confirmed answer.

---

## 8. Failure Detection and Recovery Timing

### 8.1 Detection Times

| Failure Type | Detection Mechanism | Detection Time |
|---|---|---|
| ECS task crash | ALB health check failure (3 x 30s) | 90 seconds |
| ECS task unresponsive (event loop stall) | Health check timeout (5s) x 3 | 90 seconds |
| RDS primary failure | Multi-AZ automatic detection | 15-30 seconds (AWS-managed) |
| S3 unavailable | Request failure + circuit breaker | 3 failures (~10 seconds) |
| Bedrock throttling/error | Request failure + circuit breaker | 3 failures (~5 seconds) |
| Client disconnect (graceful) | WebSocket close frame | Immediate |
| Client disconnect (abrupt) | Heartbeat timeout (45s, BR-IR-09) | 45 seconds |
| Lease expiry (dead connection) | lease_expires_at check | 30 seconds |

### 8.2 Recovery Times

| Failure | Recovery Action | Time to Recovery |
|---|---|---|
| Single ECS task failure | ALB routes to surviving task(s); auto-scaling launches replacement | < 3 minutes (ALB reroute immediate; new task ~2 min) |
| All ECS tasks fail | Auto-scaling launches min=2 tasks | < 5 minutes |
| RDS failover | Automatic Multi-AZ promotion | 30-60 seconds |
| Client reconnect after network blip | New ticket + new WS connection + lease acquisition | < 5 seconds (user action) |
| Client reconnect after task failure | New ticket + new WS to different task + checkpoint resume | < 10 seconds (user action + plan reload) |
| Bedrock recovery | Circuit breaker half-open probe succeeds | 30-60 seconds after provider recovery |

**Acceptance Criteria**:
- PASS: System recovers from single-task failure within 3 minutes with zero data loss for sessions in PAUSED state. RDS failover completes within 60 seconds. Client can resume session within 10 seconds of reconnecting.
- FAIL: Recovery from single-task failure takes > 5 minutes, OR RDS failover exceeds 120 seconds, OR session resume requires > 30 seconds after reconnection.

---

## 9. Error Handling Contract (upstream: NFR-MNT-005)

### 9.1 Error Response Format (HTTP)

```json
{
  "error": {
    "code": "AUTH_TICKET_EXPIRED",
    "message": "The connection ticket has expired. Please request a new ticket.",
    "correlation_id": "req-abc123-def456",
    "timestamp": "2026-07-27T10:00:00Z",
    "retry_after_seconds": null
  }
}
```

### 9.2 Error Response Format (WebSocket)

```json
{
  "type": "error",
  "payload": {
    "code": "PROVIDER_UNAVAILABLE",
    "message": "The evaluation service is temporarily unavailable.",
    "correlation_id": "ws-abc123-def456",
    "recoverable": true,
    "action": "RETRY_TURN"
  }
}
```

### 9.3 Error Code Catalog

| Code | HTTP Status / WS Close | Meaning | Recoverable |
|---|---|---|---|
| AUTH_TOKEN_INVALID | 401 | JWT verification failed | No (re-authenticate) |
| AUTH_TOKEN_EXPIRED | 401 | JWT expired | No (re-authenticate) |
| AUTH_TICKET_EXPIRED | 401 | Ticket past 120s | Yes (request new ticket) |
| AUTH_TICKET_REDEEMED | 401 | Ticket already used | Yes (request new ticket) |
| AUTH_NONCE_REPLAY | 401 | Nonce already consumed | Yes (request new ticket) |
| AUTH_AUDIENCE_MISMATCH | 403 | Ticket audience != Host | No |
| ACCESS_RESOURCE_FORBIDDEN | 403 | User does not own session | No |
| CONFLICT_INVALID_TRANSITION | 409 | Invalid state machine transition | No (inspect current state) |
| CONFLICT_SESSION_TERMINAL | 409 | Session is COMPLETED/ABANDONED | No |
| CONFLICT_VERSION_MISMATCH | 409 | OCC conflict after retry | Yes (re-read and retry) |
| SESSION_IN_USE | WS 4004 | Another connection holds lease | Yes (wait and reconnect) |
| PROTOCOL_INIT_TIMEOUT | WS 4003 | No session.init within 5s | Yes (reconnect faster) |
| HEARTBEAT_TIMEOUT | WS 4005 | 45s without heartbeat | Yes (reconnect) |
| PROVIDER_UNAVAILABLE | WS error / 503 | External provider circuit open | Yes (retry after delay) |
| REALTIME_CHUNK_TOO_LARGE | WS error | Audio chunk > 1 MiB | Yes (send smaller chunk) |
| REALTIME_BACKPRESSURE | WS error | Frame rate exceeded | Yes (slow down) |
| REALTIME_CHECKSUM_MISMATCH | WS error | SHA-256 mismatch | Yes (retransmit) |
| EVALUATION_UNAVAILABLE | WS error | LLM evaluation failed | Partial (skip to next turn) |
| STORAGE_DEGRADED | WS error | S3 temporarily unavailable | Yes (retry or continue without audio) |
| INTERNAL_ERROR | 500 / WS error | Unhandled exception | Yes (retry) |

**Acceptance Criteria (upstream: NFR-MNT-005)**:
- PASS: Every error response includes a stable code from the catalog, a human-readable message, and a correlation_id. No raw exceptions leak to clients. No silent failures (empty 200 responses when an error occurred).
- FAIL: Client receives a raw Python traceback, OR an error response without correlation_id, OR a 200 response body that masks a failure state.

---

## Review

Reliability requirements trace directly to NFR-REL-001 (99.5% SLO with synthetic monitors), NFR-REL-002 (4h RTO demonstrated via restore drills), NFR-REL-003 (24h RPO exceeded by PITR 5-min granularity), NFR-REL-004 (rollback verification in isolated environment), and NFR-REL-005 (interview progress preservation via LangGraph checkpoint + PostgreSQL durability + 120s reconnect window). Circuit breakers prevent cascade failures across 6 external dependencies. Retry policies include jitter to prevent thundering herd. Health checks support both ALB liveness and deep readiness probing. Graceful degradation ensures provider failures do not cause total session loss. Error handling contract satisfies NFR-MNT-005 with stable codes, correlation IDs, and explicit recoverability indicators.

**Verdict**: READY
