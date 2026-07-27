# Reliability Requirements — platform-core

## Upstream Coverage

- Consumes: `inception/requirements-analysis/requirements.md` §NFR-REL-001 (99.5% availability, 30-day rolling, SLI definition)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-REL-002 (RTO 4 hours)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-REL-003 (RPO 24 hours)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-REL-004 (rollback/restore rehearsal in isolated environment)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-REL-005 (collaboration/AI progress preserved after reconnect — not platform-core scope but informs degradation contract)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-MNT-005 (stable error codes, envelopes, correlation IDs)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-002 (5xx <1%; zero data loss)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §3.4 (connection resilience: pg retry, Redis auto-reconnect, JWKS circuit breaker)
- Consumes: `construction/platform-core/nfr-requirements/security-requirements.md` §1.2 (JWKS circuit breaker: 3 failures/30s, half-open 60s)
- Consumes: `construction/platform-core/functional-design/business-rules.md` §BR-PC-13 (health check: /health and /health/ready with dependency checks)

---

## 1. Availability Target

### 1.1 Service Level Objective (SLO)

| Parameter | Value | Definition |
|---|---|---|
| Target availability | 99.5% per 30-day rolling window | Direct from NFR-REL-001 |
| Allowed downtime budget | ~3.6 hours per 30-day window | 0.5% of 720 hours |
| SLI numerator | Synthetic journey checkpoints that succeed functionally within timeout | Checkpoints defined per approved critical journeys |
| SLI denominator | Total scheduled synthetic check attempts in the window | Every 5 minutes = 8,640 attempts per 30 days |
| Success threshold | Response within 10 seconds AND functional assertion passes (correct HTTP status + expected response shape) | Both latency and correctness required |
| Measurement | AWS Synthetics canary OR custom CloudWatch Synthetics running from the same region | Same-region to avoid cross-region latency skewing results |

### 1.2 SLI Checkpoint Definition for platform-core

| Checkpoint | Endpoint | Assertion | Frequency |
|---|---|---|---|
| Health liveness | `GET /health/live` | HTTP 200 within 5s | Every 1 minute |
| Health readiness | `GET /health` | HTTP 200 + all checks pass | Every 5 minutes |
| Auth + profile read (synthetic user) | `POST /api/v1/auth/token-info` then `GET /api/v1/profiles/me` | Valid profile response within 10s total | Every 5 minutes |
| Community feed read | `GET /api/v1/posts?limit=10` (authenticated) | HTTP 200 + array response within 5s | Every 5 minutes |
| Content catalog read | `GET /api/v1/content-items?limit=10` (authenticated) | HTTP 200 + array response within 5s | Every 5 minutes |

### 1.3 Exclusion Rules

| Exclusion | Condition | Documentation |
|---|---|---|
| Planned fault injection drill | Pre-approved, labeled window in CloudWatch | Approval record with start/end time and operator |
| NOT excluded | Planned deployments | Deployment must maintain availability |
| NOT excluded | Internal infrastructure failures | These count as downtime |
| NOT excluded | External provider failures where platform-core has no degraded contract | Full failure counts |
| Excluded only if documented | External Cognito outage where JWKS grace period is active | Partial degradation (existing sessions work; new logins may fail) |

### 1.4 Availability Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| 30-day rolling SLI >= 99.5% | Calculated from synthetic canary results | SLI < 99.5% triggers incident review |
| No single outage exceeds 30 minutes without alerting | PagerDuty/CloudWatch alarm fires within 5 minutes of failure | Outage detected only by user complaint |
| Deployment causes zero unplanned downtime | Rolling update maintains at least 1 healthy task serving traffic at all times | Any period during deployment where zero tasks are healthy |
| Recovery from single-task failure within 60 seconds | ECS launches replacement; ALB routes to surviving tasks within 60s | Service unavailable for >60s after single task loss |

---

## 2. Circuit Breaker Settings

### 2.1 JWKS Endpoint Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| State: CLOSED | Normal operation; all JWKS fetch requests proceed | Default state |
| Failure threshold (to OPEN) | 3 consecutive failures within 30 seconds | Prevents repeated timeouts to unresponsive Cognito JWKS |
| State: OPEN | No JWKS fetch attempts; serve cached keys (grace period: 600s) | Protects against cascading failure; existing cached keys still verify JWTs |
| Open duration (to HALF-OPEN) | 60 seconds | After 60s, attempt one probe request |
| State: HALF-OPEN | Single probe request; success -> CLOSED; failure -> OPEN (reset timer) | Gradual recovery without thundering herd |
| Grace period exhausted | If OPEN >600s AND no cached keys available for a given `kid` | Return `AUTH_TOKEN_INVALID` (new logins fail; this is an outage) |
| Metrics emitted | `jwks.circuit_breaker.state_change`, `jwks.fetch.success`, `jwks.fetch.failure` | CloudWatch custom metrics for alerting |

### 2.2 PostgreSQL Connection Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 5 consecutive connection acquire timeouts within 60 seconds | pg pool exhaustion indicates database issue |
| State: OPEN behavior | Reject new requests with HTTP 503 `SERVICE_TEMPORARILY_UNAVAILABLE` + retry-after 5s | Fast-fail prevents request queuing and memory pressure |
| Half-open | After 10 seconds, allow 1 request through to test database connectivity | Quick recovery check |
| Recovery | Single successful query -> CLOSED | Resume normal operation |
| Metrics | `pg.circuit_breaker.state_change`, `pg.pool.acquire_timeout_count` | Alarm at threshold |

### 2.3 Redis Connection Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 3 consecutive command timeouts within 15 seconds | Redis issues should not cascade to request failures |
| State: OPEN behavior | All cache operations return cache-miss; fall through to PostgreSQL | Degraded (slower) but functional; no user-visible error |
| Half-open | After 5 seconds, attempt one GET probe | Redis recovers quickly; probe early |
| Recovery | Single successful command -> CLOSED | Resume caching |
| Important | Redis circuit breaker NEVER causes HTTP errors to clients | Degradation only; not failure |

### 2.4 SQS Outbox Relay Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 3 consecutive batch send failures within 60 seconds | SQS issue should not affect request processing |
| State: OPEN behavior | Outbox relay paused; events accumulate in PostgreSQL outbox table | No data loss; events are durable in PostgreSQL |
| Half-open | After 30 seconds, attempt one single-message send | SQS issues often transient |
| Recovery | Successful send -> CLOSED; relay resumes batch processing | Backlog drained on recovery |
| Backlog alarm | If outbox table accumulates >1000 unpublished rows | Operator alert; manual investigation |

### 2.5 Circuit Breaker Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| JWKS circuit breaker opens after 3 failures: cached keys continue to verify tokens | Existing sessions work during open state | Auth failures for valid cached-key tokens |
| PostgreSQL circuit breaker open: requests fast-fail with 503 within 100ms | No hanging requests; clear retry-after header | Requests hang until ALB timeout (30s) |
| Redis circuit breaker open: requests complete successfully via PostgreSQL fallback | Latency increases but no errors | HTTP errors caused by Redis unavailability |
| All circuit breakers emit state-change metrics visible in CloudWatch | Metrics present and alarmable | No observability of circuit breaker state |
| Circuit breaker recovers to CLOSED within 120s of dependency recovery | Normal operation resumes | Stuck in OPEN after dependency recovers |

---

## 3. Retry Policy

### 3.1 PostgreSQL Operations

| Parameter | Value | Context |
|---|---|---|
| Max retries | 3 | Transient connection failures (reset, timeout) |
| Backoff | Exponential: 100ms, 200ms, 400ms | Increasing delay reduces thundering herd on recovery |
| Jitter | +/- 25% of calculated delay | Prevents synchronized retry storms across tasks |
| Retryable errors | Connection refused, connection reset, statement timeout (certain categories) | Only transient errors |
| Non-retryable errors | Unique constraint violation, check constraint violation, serialization failure | Business logic errors; immediate fail |
| Idempotency requirement | All retried operations must be idempotent (INSERT ON CONFLICT, CAS WHERE version=) | Prevents duplicate data on retry |

### 3.2 Redis Operations

| Parameter | Value | Context |
|---|---|---|
| Max retries | 2 | Redis should be fast; extended retry is wasteful |
| Backoff | Fixed 50ms | Redis recovers quickly or doesn't |
| Jitter | +/- 10ms | Minimal jitter sufficient |
| Retryable errors | ECONNRESET, ETIMEDOUT, ECONNREFUSED | Network-level transient errors |
| Non-retryable errors | WRONGTYPE, OOM | Logic errors or capacity issues |
| On exhaustion | Return cache-miss; fall through to PostgreSQL | Never error to client |

### 3.3 SQS Publish (Outbox Relay)

| Parameter | Value | Context |
|---|---|---|
| Max retries | 3 | Per-message publish attempt |
| Backoff | Exponential: 200ms, 400ms, 800ms | Allow SQS transient issues to resolve |
| Jitter | +/- 50ms | Standard jitter |
| Retryable errors | ServiceUnavailable, ThrottlingException, InternalError | AWS transient errors |
| Non-retryable errors | InvalidMessageContents, QueueDoesNotExist | Configuration errors; immediate alert |
| On exhaustion | Mark outbox event as FAILED; emit alarm metric; skip to next event | Isolate poison messages; do not block relay |

### 3.4 JWKS Fetch

| Parameter | Value | Context |
|---|---|---|
| Max retries | 2 (before circuit breaker evaluation) | Part of the 3-failure threshold for circuit breaker |
| Backoff | Fixed 500ms | JWKS endpoint is either up or not |
| Timeout per attempt | 3 seconds | Prevent long hangs on DNS or TLS issues |
| On exhaustion | Increment circuit breaker failure counter; serve cached key if available | Grace period provides resilience |

### 3.5 Retry Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| Transient PostgreSQL connection reset: request succeeds on retry transparently | Client receives successful response; retry invisible | Client receives 5xx on first transient failure |
| Non-retryable error (unique violation): no retry, immediate business error response | `CONFLICT_*` returned immediately without delay | Retry attempted on constraint violation (wastes time + potential side effects) |
| Redis timeout with 2 retries exhausted: request still succeeds via PostgreSQL | Slightly slower response but no error | Error returned to client |
| Concurrent retry storms: jitter prevents synchronized retries | Retry timestamps distributed (measured in test) | All retries fire at exact same millisecond |
| SQS publish failure: outbox event marked FAILED, not lost | Event row in outbox with status=FAILED and error reason | Event lost (deleted from outbox without SQS delivery) |

---

## 4. Health Check Endpoints

### 4.1 Endpoint Definitions

| Endpoint | Purpose | Consumers | Response Time Requirement |
|---|---|---|---|
| `GET /health/live` | Liveness probe — is the process running and accepting connections | ECS agent (container health check) | <1 second |
| `GET /health` | Readiness probe — are all dependencies available for request processing | ALB target group health check | <5 seconds |

### 4.2 Liveness Probe (`/health/live`)

| Check | Implementation | Pass | Fail |
|---|---|---|---|
| Process alive | NestJS HTTP server responds | HTTP 200 | No response (ECS restarts container) |
| Event loop not frozen | Response within 1000ms | HTTP 200 | Timeout (indicates infinite loop or deadlock) |

**Response Format (Success)**:
```json
{
  "status": "ok",
  "timestamp": "2026-07-27T12:00:00.000Z"
}
```

### 4.3 Readiness Probe (`/health`)

| Check | Timeout | Pass | Degraded | Fail |
|---|---|---|---|---|
| PostgreSQL connectivity | 500ms | Connection acquired AND `SELECT 1` returns | N/A | Connection timeout or query failure |
| Redis connectivity | 200ms | `PING` returns `PONG` | N/A | Connection timeout (non-critical; degraded only) |
| JWKS cache freshness | 0ms (cache check) | Last refresh < TTL + grace (4200s ago) | Last refresh > TTL (3600s) but < grace (4200s) | No cached keys available (critical) |
| SQS reachability | 500ms | `GetQueueUrl` succeeds | N/A | Queue unreachable (non-critical; outbox accumulates) |

**Response Format (Healthy)**:
```json
{
  "status": "ok",
  "timestamp": "2026-07-27T12:00:00.000Z",
  "checks": {
    "postgresql": { "status": "up", "responseTime": 12 },
    "redis": { "status": "up", "responseTime": 2 },
    "jwks": { "status": "up", "lastRefresh": "2026-07-27T11:30:00.000Z" },
    "sqs": { "status": "up", "responseTime": 45 }
  }
}
```

**Response Format (Unhealthy — HTTP 503)**:
```json
{
  "status": "error",
  "timestamp": "2026-07-27T12:00:00.000Z",
  "checks": {
    "postgresql": { "status": "down", "error": "Connection timeout", "responseTime": 500 },
    "redis": { "status": "up", "responseTime": 2 },
    "jwks": { "status": "up", "lastRefresh": "2026-07-27T11:30:00.000Z" },
    "sqs": { "status": "up", "responseTime": 45 }
  }
}
```

### 4.4 Health Check Decision Matrix

| PostgreSQL | Redis | JWKS | SQS | Overall Status | HTTP Code |
|---|---|---|---|---|---|
| UP | UP | UP | UP | ok | 200 |
| UP | DOWN | UP | UP | ok (degraded) | 200 |
| UP | UP | UP | DOWN | ok (degraded) | 200 |
| UP | DOWN | UP | DOWN | ok (degraded) | 200 |
| UP | UP | DEGRADED | UP | ok (degraded) | 200 |
| DOWN | * | * | * | error | 503 |
| * | * | DOWN (no cached keys) | * | error | 503 |

**Critical dependencies** (failure = 503): PostgreSQL, JWKS (when no cached keys remain).
**Non-critical dependencies** (failure = degraded, still 200): Redis, SQS.

### 4.5 ALB Health Check Configuration

| Parameter | Value |
|---|---|
| Path | `/health` |
| Protocol | HTTP |
| Port | 3001 |
| Interval | 30 seconds |
| Timeout | 5 seconds |
| Healthy threshold | 2 consecutive successes |
| Unhealthy threshold | 3 consecutive failures |
| Success codes | 200 |

### 4.6 Health Check Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| PostgreSQL down: `/health` returns 503 within 500ms | Fast-fail with clear error | Hangs or returns 200 |
| Redis down: `/health` returns 200 with degraded status | Service continues accepting traffic | Returns 503 (over-aggressive failure) |
| JWKS endpoint down but cached keys exist: `/health` returns 200 | Degraded but functional | Returns 503 |
| JWKS endpoint down AND cache expired AND no keys: `/health` returns 503 | Correctly signals critical failure | Returns 200 (misleading) |
| Health check response never exposes internal hostnames, credentials, or stack traces | Clean JSON only | Infrastructure details leaked |

---

## 5. Graceful Degradation Behaviors

### 5.1 Degradation Modes

| Dependency Failure | Degradation Behavior | User Impact | Duration Limit |
|---|---|---|---|
| Redis unavailable | Auth pipeline falls through to PostgreSQL direct lookup; rate limiting disabled (permissive) | ~40ms added latency on auth; rate limiting less strict | Unlimited (Redis is non-critical) |
| SQS unavailable | Outbox events accumulate in PostgreSQL; notifications delayed | Notifications arrive late (not lost) | Unlimited for producer; consumer processes backlog on recovery |
| JWKS endpoint unreachable (grace active) | Existing cached keys verify tokens; new key IDs may fail | Users with tokens signed by cached keys: no impact; new key rotation: auth fails for affected tokens | 600 seconds grace |
| JWKS endpoint unreachable (grace expired) | Unknown key IDs rejected; known key IDs still work | Users whose tokens were signed by expired-but-cached keys: still work; users with brand-new tokens from rotated key: auth fails | Outage — counted in SLI |
| Cognito user pool completely down | Cannot verify NEW tokens (no JWKS); existing cached keys handle current tokens; no new logins possible | Existing sessions continue; new logins fail | Critical outage; SLI failure |
| CloudWatch/X-Ray unavailable | Telemetry silently dropped; request processing unaffected | Zero user impact; operator loses visibility | Unlimited (fire-and-forget telemetry) |

### 5.2 Degraded Response Headers

When operating in degraded mode, platform-core adds informational headers (not exposed to external clients, only visible to internal monitoring):

| Header | Value | Purpose |
|---|---|---|
| `X-Degradation-Mode` | Comma-separated list: `redis-fallback`, `sqs-buffering`, `jwks-grace` | Internal monitoring and alerting |
| `X-Service-Version` | Deployment version tag | Correlate degradation with deployments |

These headers are stripped by the ALB/CloudFront before reaching the client.

### 5.3 Degradation Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| Redis failure: all API endpoints continue working (degraded latency) | Zero 5xx caused by Redis outage | Any HTTP error attributable to Redis unavailability |
| SQS failure: all API endpoints continue working; notifications delayed | Business writes succeed; notifications arrive after SQS recovery | Business writes blocked by SQS failure |
| JWKS grace period: existing authenticated users continue working | Requests with cached-key tokens succeed | Requests fail during grace period for known keys |
| Telemetry failure: zero user impact | Request latency and correctness unaffected | Telemetry timeout delays request processing |
| Degradation mode visible in CloudWatch metrics | Custom metric `degradation.mode` emitted | No observability of degradation state |

---

## 6. Backup and Restore Requirements

### 6.1 PostgreSQL Backup Strategy

| Parameter | Value | Rationale |
|---|---|---|
| Backup method | RDS automated snapshots + continuous backup (point-in-time recovery) | Managed by AWS; no operational burden |
| Automated snapshot frequency | Daily | Aligned with RPO 24h (NFR-REL-003) |
| Point-in-time recovery window | 7 days | Sufficient for investigation and recovery decision |
| Snapshot retention | 7 days | Per NFR-OPS-005 (backup 7-day retention) |
| Cross-region backup | NOT required (single-region constraint) | Project constraint: one account, one region |
| Encryption | Same KMS key as RDS instance | Encrypted snapshots by default when RDS encryption enabled |

### 6.2 Redis Backup Strategy

| Parameter | Value | Rationale |
|---|---|---|
| Backup | NOT required | Redis is a cache only; all authoritative data in PostgreSQL; cache-aside pattern means Redis loss causes no data loss |
| Recovery from failure | Cold restart; cache rebuilds organically from requests | No backup needed; performance degrades temporarily |

### 6.3 Recovery Procedures

| Scenario | RTO Target | Procedure | Acceptance Test |
|---|---|---|---|
| Single ECS task crash | <60s | ECS auto-replaces task; ALB routes to surviving tasks | Automated: kill task, measure time to replacement serving traffic |
| All ECS tasks down (deployment failure) | <5 min | ECS deployment circuit breaker triggers automatic rollback to previous task definition | Automated: deploy broken image, verify rollback |
| PostgreSQL RDS failure (single-AZ) | <15 min | Multi-AZ failover (automatic); application reconnects via DNS | Test: reboot primary; measure failover time |
| PostgreSQL data corruption (RPO-bounded) | <4 hours (RTO) | Point-in-time restore to new RDS instance; update connection config; verify data integrity | Rehearsed quarterly: restore to test instance, run integrity checks |
| Redis ElastiCache failure | <2 min | ElastiCache Serverless auto-recovers; application cache-miss path handles interim | Automated: Redis failover event, measure cache rebuild time |
| Full region outage | NOT in scope | Single-region constraint; counted as downtime in SLI | Acknowledged limitation; incident post-mortem required |
| Secret rotation failure (credentials invalid) | <30 min | Rotate to new credentials in Secrets Manager; ECS tasks refresh on next connection failure | Test: invalidate secret, verify graceful credential refresh |

### 6.4 Rollback Requirements

| Deployment Type | Rollback Mechanism | Trigger | Max Rollback Time |
|---|---|---|---|
| ECS task definition (code deploy) | ECS deployment circuit breaker -> automatic rollback to previous task-def revision | Health check failures exceed unhealthy threshold during deployment | <5 minutes |
| Database migration (schema change) | Reverse migration script (mandatory for every forward migration) | Post-deploy smoke test failure | <15 minutes (including migration execution) |
| Infrastructure (IaC) | Terraform/CDK rollback to previous state file | Smoke test failure after infra change | <30 minutes |
| Configuration (SSM/Secrets) | Revert parameter/secret to previous version | Application error attributable to config change | <5 minutes |

### 6.5 Restore Rehearsal Requirements

| Rehearsal | Frequency | Environment | Evidence Required |
|---|---|---|---|
| Point-in-time restore from RDS snapshot | Quarterly (minimum) | Isolated test environment or ephemeral RDS instance | Restore log, data integrity query results, time-to-restore measurement |
| ECS deployment rollback | Every deployment (automatic) | Shared environment (circuit breaker is always active) | Deployment event log showing rollback capability |
| Database migration rollback | Per-migration (tested before apply) | CI pipeline with ephemeral PostgreSQL | Forward + reverse migration passes in CI |
| Full disaster recovery (RTO <4h) | Semi-annually | Isolated test environment | End-to-end timeline, data integrity verification, service health confirmation |

### 6.6 Backup and Restore Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| RDS point-in-time restore recovers data to within RPO (24h) | Restored data matches expected state at target timestamp | Data loss exceeds 24 hours |
| RDS restore completes within RTO (4h) | Full restore + service validation within 4 hours | Restore process exceeds 4 hours |
| Reverse migration restores schema to previous state | `pg_dump --schema-only` matches pre-migration schema | Schema drift after reverse migration |
| ECS rollback on deployment failure: zero user-visible errors | Circuit breaker triggers before errors reach clients | 5xx errors served to users before rollback completes |
| Backup retention: snapshots exist for 7 days | Oldest available snapshot is <=7 days old | Snapshots expire before 7-day window |
| Quarterly restore drill produces evidence document | Timestamped report with restore time, data integrity results, pass/fail | No evidence produced; drill skipped |

---

## 7. Data Integrity and Consistency

### 7.1 Transaction Guarantees

| Operation | Isolation Level | Consistency Guarantee |
|---|---|---|
| Identity mapping upsert | READ COMMITTED (PostgreSQL default) | Atomic: user row always consistent after upsert |
| Like + counter update | Single transaction (SERIALIZABLE not needed; atomic CAS) | `INSERT ON CONFLICT DO NOTHING` + `UPDATE ... SET like_count = like_count + 1` in same TX |
| Squad ownership transfer | Single transaction | Old owner demote + new owner promote atomic; never zero or two owners |
| Outbox event write | Same transaction as business write | Event is guaranteed to exist if and only if business write committed |
| Optimistic lock (version CAS) | READ COMMITTED + `WHERE version = $expected` | Concurrent modification detected; one wins, other gets CONFLICT_VERSION_MISMATCH |

### 7.2 Eventual Consistency Boundaries

| Data | Staleness Window | Reconciliation |
|---|---|---|
| Like/comment counters | <=1 second (normal); <=1 hour (drift) | Hourly reconciliation job corrects drift |
| Redis identity cache | <=300s (TTL); <=1s (on invalidation) | Eager invalidation on status change; TTL as safety net |
| Notification delivery | <=5s (outbox relay) | At-least-once via SQS; no loss |
| Rate limiting counters | <=1 TTL window (60-300s depending on scope) | Acceptable: off-by-one is safe for rate limiting |

### 7.3 Data Integrity Acceptance Criteria

| Criterion | Pass | Fail |
|---|---|---|
| Like count matches actual like rows after reconciliation | `SELECT COUNT(*) FROM likes WHERE post_id = ?` equals `posts.like_count` | Counter drift exceeds 0 after reconciliation run |
| Optimistic lock prevents lost updates on concurrent profile edit | Second concurrent edit gets CONFLICT_VERSION_MISMATCH | Both edits succeed (last-write-wins without detection) |
| Outbox event written in same TX as business write: all-or-nothing | If business write rolls back, no orphan outbox event | Orphan event in outbox without corresponding business data |
| Squad always has exactly one OWNER | COUNT(OWNER) = 1 for every active squad at all times | Zero or multiple owners (invariant violated) |

---

## Review

**Reviewer**: aidlc-architect-agent (Opus 4.6)
**Verdict**: READY — Reliability requirements are testable (explicit pass/fail criteria in all sections), traceable to upstream NFR-REL-001 through NFR-REL-005 and NFR-MNT-005, specific to platform-core's dependency topology (PostgreSQL, Redis, JWKS, SQS), and consistent with tech-stack-decisions resilience patterns. SLI definition matches NFR-REL-001 exactly. RTO/RPO targets are achievable with the described mechanisms. Circuit breakers cover all external dependencies with appropriate thresholds. Graceful degradation ensures Redis and SQS failures never cause user-facing errors.
