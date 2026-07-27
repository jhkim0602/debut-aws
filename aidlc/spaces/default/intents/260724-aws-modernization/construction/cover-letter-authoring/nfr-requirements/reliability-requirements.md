# Reliability Requirements — cover-letter-authoring

## Upstream Coverage

- Consumes: `inception/requirements-analysis/requirements.md` §NFR-REL-001 (99.5% availability, 30-day rolling, synthetic journey SLI), §NFR-REL-002 (RTO 4h), §NFR-REL-003 (RPO 24h), §NFR-REL-004 (rollback/restore rehearsed), §NFR-REL-005 (collaboration/AI state recovery after reconnect)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-MNT-005 (stable error codes, envelopes, correlation IDs; no silent catch)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` §4.1 (Bedrock fallback: 3x exponential backoff, max 30s), §4.2 (RDS Multi-AZ, 7-day backup retention), §4.3 (Secrets Manager 30-day rotation)
- Consumes: `construction/cover-letter-authoring/functional-design/business-rules.md` BR-CL-10 (no retry after first token; one transparent retry before first token), BR-CL-12 (draft expiry 24h, purge 48h), BR-CL-17 (idempotency 24h TTL)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/security-requirements.md` §1.2 (SSE heartbeat 30s; revoked session closes on next heartbeat)

---

## 1. Availability Target

### 1.1 Service Level Objective (SLO)

| Attribute | Value | Source |
|-----------|-------|--------|
| Target | 99.5% monthly availability | NFR-REL-001 |
| Measurement window | 30-day rolling | NFR-REL-001 |
| Error budget | 3h 39min downtime per 30-day window | 0.5% of 43,200 min |
| Scope | Cover-letter CRUD endpoints + AI coaching stream initiation | Module-specific contribution to system SLO |

### 1.2 Service Level Indicators (SLI)

| SLI | Definition | Good Event | Total Events |
|-----|-----------|------------|--------------|
| CRUD availability | Successful responses (2xx, 4xx client errors) / total requests | HTTP status 2xx or 4xx (client fault) within 5s | All requests to `/api/v1/cover-letters/**` |
| Stream availability | Streams that emit at least one `delta` or `error` event / total stream initiations | First SSE event within 10s of connection | All SSE connection attempts |
| Synthetic journey pass rate | Synthetic cover-letter CRUD journey passes / total attempts | Full journey (create + add question + save progress + complete) succeeds within 15s | Synthetic checks every 5 min (per NFR-REL-001) |

### 1.3 SLO Burn Rate Alerts

| Alert | Condition | Severity |
|-------|-----------|----------|
| Fast burn (2% budget consumed in 1h) | Error rate >14.4% for 5 min AND >7.2% for 15 min | P1 — page on-call |
| Slow burn (10% budget consumed in 6h) | Error rate >2.4% for 30 min | P2 — notify team channel |
| Budget approaching (50% consumed with >15 days remaining) | Cumulative error budget at 50% | P3 — review in standup |

**Acceptance Criterion**: SLI dashboards report real-time availability. SLO burn-rate alerts fire within 5 minutes of threshold breach. Synthetic journey runs every 5 minutes and reports pass/fail with correlation ID for failed runs.

---

## 2. Circuit Breaker Settings

### 2.1 Bedrock (AI Provider) Circuit Breaker

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Failure threshold | 5 consecutive failures OR >50% failure rate in 60s window (min 10 calls) | Prevents continued calls to a degraded Bedrock endpoint |
| Open state duration | 30s | Brief open window; Bedrock issues often resolve quickly (throttling) |
| Half-open state | Allow 1 probe request per 10s | Verify recovery before closing circuit |
| Close condition | 3 consecutive successes in half-open state | Sufficient confidence that Bedrock is healthy |
| Failure classification | HTTP 5xx from Bedrock, timeout (30s), connection refused, TLS error | 4xx (validation) errors do NOT trip the circuit |
| Scope | Per-model (Haiku circuit separate from Sonnet circuit) | Model-specific issues should not affect the other model |

### 2.2 Database Circuit Breaker

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Failure threshold | 3 consecutive connection failures OR pool acquire timeout (5s) 3x in 30s | DB is critical; trip fast to surface problem |
| Open state duration | 10s | Short; most DB issues are transient (connection flap) |
| Half-open state | Allow 1 health-check query per 5s (`SELECT 1`) | Lightweight probe |
| Close condition | 2 consecutive successful health checks | DB connection restored |
| Failure classification | Connection refused, connection reset, acquire timeout, authentication failure | Query timeout on specific statements does NOT trip circuit (handled by statement timeout) |
| Impact when open | All CRUD endpoints return 503 `SERVICE_UNAVAILABLE` with `Retry-After: 10` header | Clear signal to clients |

### 2.3 Circuit Breaker Observability

| Metric | Description |
|--------|-------------|
| `cover_letter.circuit.bedrock_{model}.state` | Gauge: 0=closed, 1=half-open, 2=open |
| `cover_letter.circuit.bedrock_{model}.trip_count` | Counter: total times circuit opened |
| `cover_letter.circuit.db.state` | Gauge: 0=closed, 1=half-open, 2=open |
| `cover_letter.circuit.db.trip_count` | Counter: total times circuit opened |

**Acceptance Criterion**: Circuit breaker state changes are logged with correlation ID and timestamp. When Bedrock circuit is open, AI coaching requests receive immediate `error` SSE event with code `AI_PROVIDER_UNAVAILABLE` (no timeout wait). When DB circuit is open, all endpoints return 503 within 100ms.

---

## 3. Retry Policy

### 3.1 Bedrock ConverseStream Retry (per BR-CL-10)

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Max retries (before first token) | 1 | BR-CL-10: one transparent retry before first token only |
| Retry condition | Bedrock 5xx, timeout (30s), throttling (429) | Only transient errors |
| Backoff | Exponential: base 1s, max 3s, jitter ±500ms | Avoid thundering herd after Bedrock recovers |
| After first token | NO RETRY | BR-CL-10: emitting `error` event and terminating stream |
| Total timeout for initial attempt + retry | 66s max (30s attempt + 3s backoff + 30s retry + 3s overhead) | Client-visible TTFT budget |

### 3.2 Database Retry

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Max retries | 2 | Transient connection issues (pool cycling, brief network blip) |
| Retry condition | Connection refused, connection reset, deadlock detected (40P01) | NOT: constraint violation, statement timeout, auth failure |
| Backoff | Fixed 100ms, then 500ms | DB reconnection is fast; long backoff wastes latency budget |
| Jitter | ±50ms | Prevent synchronized retries across requests |
| Idempotency safety | Read queries are always safe to retry. Write queries use idempotency keys (BR-CL-17) or transaction isolation (writes are atomic) | Retried writes do not produce duplicates |

### 3.3 Secrets Manager Retry

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Max retries | 3 | Credential fetch is startup-critical; retry aggressively |
| Backoff | Exponential: base 500ms, max 5s | Secrets Manager throttling (rare) |
| Failure mode | If all retries fail at startup: application fails to start (crash, ECS replaces task) | No running without DB credentials |
| Runtime rotation | Cache credentials for 25 min (within 30-day rotation); on auth failure, force re-fetch once | Handles rotation mid-process |

### 3.4 Client-Facing Retry Guidance

| Scenario | Response | Client Action |
|----------|----------|---------------|
| 503 with `Retry-After` header | Server is temporarily unavailable | Client waits specified seconds and retries |
| 429 (rate limited) | Rate limit exceeded | Client waits `Retry-After` seconds (60s window reset) |
| SSE `error` event with retriable code | Stream failed (provider issue) | Client may re-initiate stream (new `operation_id`) |
| 409 `CONFLICT_VERSION_MISMATCH` | Stale revision | Client refreshes document, re-generates draft if needed |

**Acceptance Criterion**: Retry logic is unit-tested with simulated failures at each retry count. After max retries exhausted, error is surfaced to client within the total timeout budget (never hangs). Retry metrics (`cover_letter.retry.{target}.count`, `cover_letter.retry.{target}.exhausted`) are emitted.

---

## 4. Health Check Endpoints

### 4.1 Endpoint Specification

| Endpoint | Path | Method | Auth Required | Purpose |
|----------|------|--------|---------------|---------|
| Liveness | `/health/live` | GET | No | Process is running and accepting connections |
| Readiness | `/health/ready` | GET | No | Process can serve traffic (DB connected, dependencies available) |
| Module health | `/health/modules/cover-letter-authoring` | GET | No (internal only, not exposed via ALB) | Module-specific dependency check |

### 4.2 Response Format

```json
{
  "status": "UP" | "DOWN" | "DEGRADED",
  "timestamp": "2026-07-27T12:00:00Z",
  "version": "1.2.3",
  "checks": {
    "database": { "status": "UP", "latency_ms": 5 },
    "bedrock_haiku": { "status": "UP" | "DEGRADED" | "DOWN" },
    "bedrock_sonnet": { "status": "UP" | "DEGRADED" | "DOWN" }
  }
}
```

### 4.3 Health Check Logic

| Check | UP | DEGRADED | DOWN |
|-------|-----|----------|------|
| Database | `SELECT 1` responds in <1s | Response in 1-5s | No response in 5s or connection error |
| Bedrock (per model) | Circuit breaker CLOSED | Circuit breaker HALF-OPEN | Circuit breaker OPEN |
| Overall | All checks UP | Any check DEGRADED but DB is UP | DB is DOWN |

### 4.4 ALB Health Check Configuration

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Path | `/health/ready` | Ensures instance can serve traffic |
| Interval | 15s | Balance between detection speed and load |
| Timeout | 5s | Readiness check includes DB probe |
| Healthy threshold | 2 consecutive passes | Avoid flapping |
| Unhealthy threshold | 3 consecutive failures | Tolerate brief blips; deregister persistent failures |
| Success codes | 200 | Only fully ready instances serve traffic |

### 4.5 Degraded Mode Behavior

| Component Down | Service Behavior | HTTP Response |
|----------------|-----------------|---------------|
| Bedrock Haiku (circuit open) | CRUD fully operational; AI coaching (DIRECTION/DRAFT mode) returns immediate error | CRUD: 200; Stream: SSE `error` event with `AI_PROVIDER_UNAVAILABLE` |
| Bedrock Sonnet (circuit open) | CRUD fully operational; AI coaching (REFINE mode) falls back to Haiku if available | CRUD: 200; Stream: attempt Haiku fallback for REFINE |
| Bedrock both models (circuit open) | CRUD fully operational; all AI coaching unavailable | CRUD: 200; Stream: immediate SSE `error` event |
| Database (circuit open) | All endpoints return 503 | 503 `SERVICE_UNAVAILABLE` with `Retry-After: 10` |

**Acceptance Criterion**: Health endpoint responds within 2s under all conditions. ALB deregisters unhealthy instance within 60s (interval x unhealthy threshold + timeout). Degraded state allows CRUD to continue when only AI provider is down.

---

## 5. Graceful Degradation Behaviors

### 5.1 AI Provider Degradation

| Failure | User Impact | Degraded Behavior | Recovery |
|---------|-------------|-------------------|----------|
| Bedrock timeout (>30s) | Coaching stream fails | `error` SSE event with code `AI_PROVIDER_TIMEOUT`; user can retry manually | Automatic: circuit breaker half-open after 30s |
| Bedrock throttling (429) | Coaching temporarily unavailable | `error` SSE event with code `AI_PROVIDER_RATE_LIMITED`; suggest retry after 60s | Automatic: backoff and retry in next attempt |
| Bedrock model unavailable | Specific coaching mode fails | Fall back to alternate model if available (Sonnet -> Haiku for REFINE); else error event | Automatic: circuit breaker probes |
| Bedrock returns empty/malformed response | Draft generation fails | `error` SSE event with code `AI_PROVIDER_INVALID_RESPONSE`; stream terminates | Automatic: retry logic handles on next user request |

### 5.2 Database Degradation

| Failure | User Impact | Degraded Behavior | Recovery |
|---------|-------------|-------------------|----------|
| Connection pool exhausted | Requests timeout | 503 within 5s (acquire timeout); `Retry-After: 10` | Automatic: pool recycling frees connections |
| RDS Multi-AZ failover | Brief outage (30-120s) | 503 during failover; circuit breaker opens then probes | Automatic: DNS updates, new connections to standby |
| Query timeout (statement_timeout = 10s) | Single request fails | 500 with correlation ID; specific operation retried by client | Immediate: next request succeeds if not systemic |
| Credential rotation failure | New connections fail auth | Force re-fetch from Secrets Manager; retry with new credentials | Automatic: Secrets Manager re-fetch |

### 5.3 Network Degradation

| Failure | User Impact | Degraded Behavior | Recovery |
|---------|-------------|-------------------|----------|
| Client disconnects during SSE stream | No user impact (they disconnected) | Server aborts Bedrock call within 5s; releases resources | Immediate: client reconnects, starts new stream |
| ALB -> instance connection failure | Request routed to other instance | Failed instance deregistered after 3 health check failures | Automatic: ALB routing + ECS replacement |
| Instance -> RDS network partition | Requests fail with connection errors | DB circuit breaker opens; 503 returned | Automatic: network recovery + circuit close |

### 5.4 Degradation Visibility

| Signal | Mechanism |
|--------|-----------|
| User notification | Error responses include human-readable message and suggested action (retry, wait, use non-AI features) |
| Operator notification | Degraded health check triggers P2 alert; circuit breaker open triggers P1 alert |
| Dashboard | Real-time circuit breaker state, error rates by category, degraded mode duration |
| Correlation | Every error response includes `X-Correlation-Id` header linking to distributed trace |

**Acceptance Criterion**: When Bedrock is down, all CRUD operations continue at normal latency (no degradation propagation). Users see clear error messages with actionable guidance. Degraded mode is automatically entered and exited without operator intervention.

---

## 6. Backup and Restore Requirements

### 6.1 Database Backup

| Parameter | Value | Source |
|-----------|-------|--------|
| Backup type | Automated daily snapshots (RDS) | Tech-stack-decisions §4.2 |
| Retention | 7 days | NFR-REL-003 (RPO 24h; 7-day retention provides multiple restore points) |
| Point-in-Time Recovery (PITR) | Enabled; 5-minute granularity | Supports RPO <24h for fine-grained recovery |
| RPO guarantee | ≤24h (worst case: restore from previous day's snapshot) | NFR-REL-003 |
| Cross-AZ replication | Multi-AZ synchronous standby | RDS Multi-AZ for automatic failover |
| Snapshot encryption | AES-256 via AWS KMS (same key as RDS encryption at rest) | Encrypted snapshots for data protection |

### 6.2 Recovery Procedures

| Scenario | RTO Target | Procedure |
|----------|-----------|-----------|
| Instance failure (single) | <5 min | ECS auto-replaces failed task; ALB routes to healthy instances |
| AZ failure | <5 min | Multi-AZ RDS failover (automatic); ECS tasks in surviving AZ serve traffic |
| Database corruption (logical) | <4h (NFR-REL-002) | PITR to last known good state; replay application logs if needed |
| Accidental data deletion (user) | <1h | PITR to pre-deletion timestamp; selective data restore via SQL |
| Full region failure | <4h (NFR-REL-002) | Restore from cross-region snapshot copy (if configured); redeploy via IaC |
| Credential compromise | <30 min | Rotate secrets in Secrets Manager; force application restart; revoke compromised credentials |

### 6.3 Restore Validation

| Validation | Method | Frequency |
|-----------|--------|-----------|
| Backup integrity | Restore snapshot to isolated instance; run data integrity checks | Monthly |
| PITR accuracy | Restore to specific timestamp; verify row counts and checksums match expectations | Monthly |
| Full recovery rehearsal | Simulate DB failure; execute recovery procedure; measure RTO | Quarterly |
| Application recovery | After DB restore, verify application reconnects and serves correct data | Part of every rehearsal |
| Data consistency | After restore, verify FK integrity, CHECK constraints, partial unique indexes | Part of every rehearsal |

### 6.4 Cover-Letter-Specific Recovery Considerations

| Data Type | Recovery Priority | Recovery Notes |
|-----------|-------------------|---------------|
| `user_cover_letters` (aggregate root) | High | Must restore with correct `revision` to maintain CAS integrity |
| `cover_letter_questions` | High | Must restore in consistent state with parent (same txn boundary) |
| `cover_letter_ai_drafts` | Low | Ephemeral data; acceptable to lose (24h TTL means user can re-generate) |
| `idempotency_keys` | Low | Loss means brief window of non-idempotent retries (24h TTL; acceptable) |
| SSE stream state (process memory) | N/A | Not persisted; clients reconnect after recovery |

### 6.5 Rollback Requirements

| Scenario | Rollback Strategy | Validation |
|----------|-------------------|------------|
| Bad deployment (code regression) | ECS task definition rollback to previous revision | Health checks pass; synthetic journey succeeds |
| Bad migration (schema change) | Execute reverse migration script; verify schema matches previous state | `drizzle-kit check` passes; application starts and serves traffic |
| Bad data change (background job bug) | PITR restore to pre-job timestamp | Row counts and checksums match pre-job state |
| Feature flag rollback | Disable feature flag (if applicable); revert to previous behavior | Affected endpoints return expected responses |

**Acceptance Criterion**: Recovery procedures are documented as runbooks. Monthly backup restore rehearsal completes within 4h (NFR-REL-002 RTO). PITR restore to any point in the last 7 days succeeds with data consistency validation passing. Rollback from bad deployment completes in <15 min with zero data loss.

---

## 7. Failure Mode Analysis

### 7.1 Failure Modes and Impact

| Failure Mode | Probability | Impact | Detection Time | Recovery Time |
|-------------|-------------|--------|----------------|---------------|
| Single instance crash | Medium | Low (ALB routes to other instances) | <15s (health check) | <60s (ECS task restart) |
| RDS Multi-AZ failover | Low | Medium (30-120s outage) | <30s (connection error) | <120s (automatic DNS failover) |
| Bedrock service degradation | Medium | Low (CRUD unaffected; AI coaching unavailable) | <5s (circuit breaker) | Variable (depends on AWS) |
| Connection pool exhaustion | Low | High (all requests fail) | <5s (acquire timeout) | <30s (connections recycle) |
| Secrets rotation failure | Very Low | High (new connections fail auth) | <60s (auth errors spike) | <5 min (force re-fetch + restart) |
| Memory leak (OOM) | Low | Medium (instance crashes) | <60s (health check) | <90s (ECS replacement) |
| Network partition (app -> DB) | Very Low | High (all CRUD fails) | <10s (circuit breaker) | Variable (network recovery) |

### 7.2 Chaos Engineering Tests

| Test | Injection | Expected Behavior | Pass Criteria |
|------|-----------|-------------------|---------------|
| Instance kill | Terminate 1 of 2 ECS tasks | ALB deregisters; traffic shifts; no errors after deregistration | Zero 5xx after 30s deregistration period |
| DB connection drop | Kill all pg connections via `pg_terminate_backend` | Pool reconnects; brief 503 burst (<5s) then recovery | Error rate returns to 0% within 30s |
| Bedrock latency injection | Add 25s delay to Bedrock calls | Streams timeout; circuit opens; CRUD unaffected | CRUD p95 unchanged; streams emit `error` event |
| Memory pressure | Allocate memory until 90% heap used | GC pressure increases latency; no crash below 1024 MB limit | Latency increases but no OOM; recovers when pressure removed |
| Clock skew (±5 min) | Adjust system clock | JWT validation with skew tolerance handles it; draft expiry uses DB `now()` | No auth failures; expiry still works correctly |

**Acceptance Criterion**: Chaos tests are executed quarterly in an isolated environment. All tests pass with the expected behaviors documented above. Failure modes that do not self-recover within 5 minutes trigger automatic escalation.

---

## 8. Data Durability and Consistency

### 8.1 Write Durability

| Requirement | Implementation | Test |
|-------------|----------------|------|
| Committed CRUD writes survive instance restart | PostgreSQL WAL + fsync; RDS Multi-AZ synchronous replication | Kill instance after successful 200 response; verify data persists on restart |
| AI draft persistence on stream `final` | INSERT within transaction; 200-level confirmation only after commit | Kill instance 1s after `final` event; verify draft row exists in DB |
| Idempotency key survives restart | Stored in PostgreSQL within command transaction | Replay request after restart; verify idempotent response returned |
| Revision monotonicity | Transaction isolation ensures no gaps | Concurrent writes from multiple instances; verify revision sequence has no gaps |

### 8.2 Consistency Guarantees

| Guarantee | Scope | Mechanism |
|-----------|-------|-----------|
| Strong consistency for writes | Single cover letter aggregate | PostgreSQL serializable transactions for CAS; read-your-writes within same connection |
| Eventual consistency across instances | List queries after write on different instance | Acceptable: RDS read-after-write consistency (single-writer, no read replicas currently) |
| No lost updates | Concurrent `applyGeneratedDraft` | Revision CAS: exactly one writer succeeds per revision |
| No phantom reads for completion check | `complete` command verifies all questions CONFIRMED | `SELECT FOR UPDATE` on cover letter row during `complete` transaction |

**Acceptance Criterion**: Write durability is tested by killing instances after confirmed writes and verifying data persistence. Consistency is tested by concurrent write scenarios (2 clients, same cover letter) and verifying exactly one succeeds for CAS operations.

---

## Review

This specification defines: 99.5% availability SLO with SLI formulas and burn-rate alerts (§1), circuit breaker settings for Bedrock (per-model) and database with specific thresholds and recovery windows (§2), retry policies for all external dependencies with idempotency safety (§3), health check endpoints with ALB configuration and degraded-mode behavior matrix (§4), graceful degradation ensuring CRUD continuity when AI provider fails (§5), backup/restore meeting RPO 24h and RTO 4h with monthly rehearsal (§6), failure mode analysis with chaos engineering tests (§7), and data durability/consistency guarantees (§8). All requirements trace to NFR-REL-001 through NFR-REL-005 and are testable via specified acceptance criteria.

**Verdict**: READY
