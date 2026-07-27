# Reliability Requirements -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` (NFR-REL-001 through NFR-REL-005, NFR-MNT-004, NFR-MNT-005) |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Rules | `construction/portfolio-publishing/functional-design/business-rules.md` |
| Security Requirements | `construction/portfolio-publishing/nfr-requirements/security-requirements.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Unit of Work | `inception/units-generation/units/UoW-06-portfolio-publishing.md` |

---

## 1. Availability Target

### 1.1 Service-Level Objective

| Parameter | Value | Source |
|---|---|---|
| Availability target | 99.5% over 30-day rolling window | NFR-REL-001 |
| Allowed downtime per month | ~3.65 hours | Derived from 99.5% |
| SLI definition | Ratio of successful synthetic health checks (every 5 min) that complete within timeout to total scheduled checks | NFR-REL-001 |
| Measurement scope | Portfolio-publishing endpoints (public read + authenticated CRUD + publish/unpublish) | This unit |

### 1.2 Availability Breakdown by Endpoint Type

| Endpoint Category | Target | Rationale |
|---|---|---|
| Public portfolio read | 99.9% (CDN serves cached on origin failure) | CloudFront serves stale content on origin failure; most reads hit cache |
| Authenticated CRUD | 99.5% | Depends on RDS and application health |
| Publish/Unpublish | 99.5% | Depends on RDS; CF invalidation failure does not block publish |
| AI generation dispatch | 99.0% | Depends on SQS; generation processing may fail independently |
| AI generation completion | 95.0% | Depends on Bedrock availability; failures are retried and user-visible |

### 1.3 Exclusions from SLI

| Exclusion | Condition | Approval |
|---|---|---|
| Planned chaos/failure drill | Pre-approved time window, labeled in monitoring | Project owner pre-approves window |
| Bedrock service outage (AI generation only) | AWS Health event confirmed | Generation returns FAILED; core CRUD unaffected |

**Pass criterion**: 30-day rolling SLI >= 99.5% for core operations (CRUD + publish). Synthetic checks pass >= 99.5% of scheduled attempts.

**Fail criterion**: SLI drops below 99.5% in any 30-day window without an approved exclusion. Sustained degradation > 1 hour without alert.

---

## 2. Circuit Breaker Settings

### 2.1 CloudFront Invalidation Circuit Breaker

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 5 consecutive failures OR 50% failure rate in 1-minute window | CF API transient errors should not propagate to publish operations |
| State transition: CLOSED to OPEN | Threshold breached | Stop attempting invalidations; log and alert |
| Half-open window | 30 seconds after OPEN | Allow a single probe request |
| Recovery: HALF-OPEN to CLOSED | 2 consecutive successes in half-open | Resume normal invalidation flow |
| Fallback (OPEN state) | Log failure, emit metric, rely on CDN TTL expiry (24h) | Publish still succeeds; content freshness degrades gracefully |

**Pass criterion**: Circuit opens within 5 failures. Recovery probes succeed and circuit closes within 60s of CF API recovery. Zero publish failures caused by CF API outage.

**Fail criterion**: Circuit does not open (unbounded retries block publish) or does not close (invalidations permanently stopped after transient failure).

### 2.2 Bedrock API Circuit Breaker (AI Generation)

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 3 consecutive failures OR 60% failure rate in 2-minute window | Bedrock throttling or outage should not waste retry budget |
| State transition: CLOSED to OPEN | Threshold breached | Reject new generation dispatches with 503 (temporarily unavailable) |
| Half-open window | 60 seconds after OPEN | Bedrock recovery may take longer than CF |
| Recovery: HALF-OPEN to CLOSED | 1 successful generation completion | Resume accepting dispatches |
| Fallback (OPEN state) | Return 503 with `Retry-After: 120` header; generation_status stays IDLE | User sees "generation temporarily unavailable" |

**Pass criterion**: Circuit opens after 3 Bedrock failures. New dispatch requests receive clear 503 with retry guidance. Circuit closes within 2 minutes of Bedrock recovery.

**Fail criterion**: Circuit stays closed during sustained Bedrock outage (wasting SQS messages). Or circuit stays open permanently after recovery (generation permanently disabled).

### 2.3 Identity Service Circuit Breaker (Handle Lookup)

| Parameter | Value | Rationale |
|---|---|---|
| Failure threshold | 5 failures in 30s window | Identity service used for handle lookup on portfolio create |
| Fallback (OPEN state) | Use cached handle (in-process LRU) if available; reject portfolio create if no cached value | Graceful degradation for existing portfolios; fail-safe for new creates |
| Half-open window | 15 seconds | Identity service should recover quickly (same VPC) |
| Recovery | 1 successful response | Resume live lookups |

---

## 3. Retry Policy

### 3.1 Database Operations

| Parameter | Value | Rationale |
|---|---|---|
| Max retries | 2 (total 3 attempts) | Transient connection reset or lock timeout |
| Backoff | Fixed 100ms, 500ms | DB recovery is typically fast |
| Jitter | +/- 50ms (uniform random) | Prevent thundering herd on connection restore |
| Retryable errors | Connection reset, statement timeout, serialization failure (40001) | Not retryable: constraint violation, auth failure |
| Non-retryable | Unique constraint (23505), FK violation (23503), check constraint (23514) | These are application logic errors, not transient |

### 3.2 SQS Send (Generation Dispatch)

| Parameter | Value | Rationale |
|---|---|---|
| Max retries | 3 (total 4 attempts) | SQS transient failures are rare but possible |
| Backoff | Exponential: 200ms, 800ms, 3200ms | Progressive backoff for network issues |
| Jitter | Full jitter (0 to backoff value) | AWS SDK best practice |
| Retryable errors | Throttling (429), internal error (500), service unavailable (503) | Not retryable: invalid parameter, access denied |

### 3.3 SQS Consumer (Generation Processing)

| Parameter | Value | Rationale |
|---|---|---|
| Max retries | 2 (visibility timeout redelivery) + DLQ after 3 total receives | Bedrock failures may be persistent; don't retry indefinitely |
| Backoff | Exponential: 5s, 20s (between processing attempts within single receive) | Give Bedrock time to recover from throttle |
| Jitter | Full jitter | Prevent synchronized retries across consumers |
| DLQ threshold | 3 receives | Isolate poison messages; alert ops team |

### 3.4 CloudFront Invalidation

| Parameter | Value | Rationale |
|---|---|---|
| Max retries | 3 (total 4 attempts) | CF invalidation is fire-and-forget with retry |
| Backoff | Exponential: 1s, 4s, 16s | CF API rate limits are generous; progressive wait |
| Jitter | +/- 25% | Spread retries |
| After max retries | Log error, emit metric, move on (content expires at TTL) | Non-blocking; CDN staleness bounded at 24h |

### 3.5 S3 Operations (Upload Initiation, HEAD Check, Cleanup)

| Parameter | Value | Rationale |
|---|---|---|
| Max retries | 3 (AWS SDK default) | S3 is highly available; retries handle rare transient errors |
| Backoff | AWS SDK default (exponential with jitter) | Battle-tested retry strategy |
| Retryable | 500, 503, SlowDown, RequestTimeout | Standard S3 retry set |

**Pass criterion**: Transient failures are invisible to users for operations with retry budget. Non-transient failures surface immediately with stable error codes.

**Fail criterion**: User sees transient errors that should have been retried. Or retry storms cause cascading load (missing jitter/backoff).

---

## 4. Health Check Endpoints

### 4.1 Liveness Probe

| Parameter | Value |
|---|---|
| Path | `GET /health/live` |
| Expected response | `200 OK` with body `{"status":"alive","timestamp":"<ISO8601>"}` |
| Timeout | 3s |
| Interval | 10s |
| Failure threshold | 3 consecutive failures |
| Action on failure | ECS task restart |
| What it checks | Process is running and can respond to HTTP (event loop not blocked) |
| What it does NOT check | Database, SQS, external services (those are readiness concerns) |

### 4.2 Readiness Probe

| Parameter | Value |
|---|---|
| Path | `GET /health/ready` |
| Expected response | `200 OK` with body (see below) |
| Timeout | 5s |
| Interval | 15s |
| Failure threshold | 2 consecutive failures |
| Action on failure | Remove from ALB target group (stop receiving traffic) |

**Response format**:
```json
{
  "status": "ready",
  "timestamp": "2026-07-27T10:00:00Z",
  "checks": {
    "database": { "status": "up", "latencyMs": 5 },
    "sqs": { "status": "up" },
    "s3": { "status": "up" }
  }
}
```

**Degraded response** (still 200 but with warnings):
```json
{
  "status": "degraded",
  "timestamp": "2026-07-27T10:00:00Z",
  "checks": {
    "database": { "status": "up", "latencyMs": 5 },
    "sqs": { "status": "up" },
    "s3": { "status": "down", "error": "timeout" }
  }
}
```

**Not ready response** (503):
```json
{
  "status": "not_ready",
  "timestamp": "2026-07-27T10:00:00Z",
  "checks": {
    "database": { "status": "down", "error": "connection refused" },
    "sqs": { "status": "up" },
    "s3": { "status": "up" }
  }
}
```

### 4.3 Deep Health Check (Synthetic Monitor)

| Parameter | Value |
|---|---|
| Path | `GET /health/deep` (internal only; not exposed to ALB) |
| Schedule | Every 5 minutes (external synthetic monitor per NFR-REL-001) |
| What it checks | Full request path: create test portfolio, verify read, delete |
| Timeout | 30s |
| Alert on failure | 2 consecutive failures trigger PagerDuty/SNS alert |

**Pass criterion**: Liveness probe responds within 3s. Readiness probe correctly reflects database connectivity (returns 503 when DB is unreachable, 200 when connected). Deep check passes 99.5% of scheduled runs.

**Fail criterion**: Liveness responds but readiness incorrectly reports "ready" when DB is down (would route traffic to broken task). Or deep check fails without triggering alert.

---

## 5. Graceful Degradation Behaviors

### 5.1 Degradation Hierarchy

| Failure Scenario | Service Impact | User Experience | Recovery |
|---|---|---|---|
| CloudFront invalidation fails | Published content stale up to 24h | User may see old content briefly after publish | Retry + circuit breaker; manual invalidation as last resort |
| Bedrock unavailable | AI generation not available | User sees "generation temporarily unavailable"; manual editing works | Circuit breaker with 60s probe; generation dispatch returns 503 |
| SQS unavailable | Cannot dispatch new AI generation | User sees "generation temporarily unavailable"; all other operations work | Generation dispatch returns 503; existing GENERATING state times out and resets |
| S3 unavailable | Cannot initiate new uploads; existing CDN URLs still work | Upload button shows error; published portfolios still render (CDN cached) | Retry; upload returns 503; confirmed assets still serve from CDN cache |
| RDS read replica failure (future) | Public reads fall back to primary | No user impact if primary is healthy | Automatic failover; health check detects and reroutes |
| RDS primary failure | All writes fail; reads from cache/CDN still work | Write operations return 503; published portfolios still accessible via CDN | RDS automatic failover (< 2 min); task readiness probes deregister from ALB |
| Identity service unavailable | Cannot verify handles for new portfolios | Create portfolio fails; existing portfolio operations use cached handle | Circuit breaker; cached handles serve existing operations |

### 5.2 Degradation Contracts

| Contract ID | When | Behavior | User Signal |
|---|---|---|---|
| DEG-PP-01 | CF invalidation fails | Publish succeeds; CDN serves stale until TTL | None (transparent; eventual consistency within 24h) |
| DEG-PP-02 | Bedrock unavailable | Generation dispatch returns 503 | "AI generation is temporarily unavailable. You can continue editing manually." |
| DEG-PP-03 | S3 upload fails | Upload initiation returns 503 | "File upload is temporarily unavailable. Please try again in a few minutes." |
| DEG-PP-04 | DB connection lost | All mutations return 503; public CDN reads work | "Service is temporarily unavailable. Your published portfolios remain accessible." |
| DEG-PP-05 | SQS send fails | Generation dispatch returns 503; existing generation continues | Same as DEG-PP-02 |

### 5.3 Partial Failure Handling

| Scenario | Partial Failure Behavior |
|---|---|
| Publish: DB commits but CF invalidation fails | Publish is successful (data correct); stale CDN content bounded by TTL. Invalidation retried in background. |
| Delete: DB cascade succeeds but S3 cleanup fails | Delete is successful from user perspective. S3 cleanup retried via async queue (idempotent). |
| Generation: SQS message sent but consumer crashes | Message becomes visible again after visibility timeout. Reprocessed by another consumer (or same after restart). |
| Upload: Pre-signed URL generated but client fails to upload | PENDING asset remains; cleanup job removes after 1 hour. No user data corruption. |

**Pass criterion**: Each degradation contract returns a stable, documented error code with user-actionable message. Core operations (CRUD, publish, public read) remain available when non-critical dependencies (CF invalidation, Bedrock, S3 uploads) fail.

**Fail criterion**: Any non-critical dependency failure cascades to core operation failure. Or degradation returns generic 500 without actionable user guidance.

---

## 6. Backup and Restore Requirements

### 6.1 Database Backup

| Parameter | Value | Source |
|---|---|---|
| Backup method | RDS automated snapshots | Shared infrastructure (UoW-01 data-contracts manages) |
| Backup frequency | Daily automated + continuous (point-in-time recovery) | NFR-REL-003 (RPO 24h) |
| Retention period | 7 days | NFR-OPS-005 |
| Point-in-time recovery granularity | 5-minute intervals | RDS default for transaction log archiving |
| Restore target | Same instance or new instance in same VPC | NFR-REL-004 verification |

### 6.2 S3 Asset Backup

| Parameter | Value | Rationale |
|---|---|---|
| Backup method | S3 versioning enabled | Protects against accidental deletion |
| Lifecycle rule | Non-current versions expire after 30 days | Cost control; 30-day window for recovery |
| Cross-region replication | Not required for current intent | Single-region per project constraints |
| Deletion protection | Bucket lifecycle prevents permanent delete for 7 days (delete marker) | Reversible deletes |

### 6.3 Restore Procedures

| Scenario | Procedure | RTO | RPO |
|---|---|---|---|
| Single portfolio corruption | Restore from RDS point-in-time to 5 min before corruption; extract portfolio rows; replay into production | < 2 hours | 5 minutes |
| Bulk data corruption | RDS point-in-time restore to new instance; validate data; swap application connection | < 4 hours | 5 minutes (per PITR granularity) |
| S3 asset loss | Restore from S3 version history | < 1 hour | Immediate (versioning) |
| Complete service failure | RDS failover (automatic) + ECS task restart + verify health | < 30 minutes | 0 (continuous replication) |

### 6.4 Restore Verification

| Test | Frequency | Evidence |
|---|---|---|
| RDS point-in-time restore drill | Before each shared-environment deployment (NFR-REL-004) | Restore report: start time, end time, data integrity check result |
| S3 version restore test | Monthly | Verify specific asset version can be recovered |
| Full service recovery drill | Quarterly (minimum) | End-to-end: kill all tasks + simulate RDS failover; measure RTO |

**Pass criterion**: RTO verified < 4 hours (NFR-REL-002). RPO verified < 24 hours (NFR-REL-003). Restore drills produce documented evidence before shared-environment deployment.

**Fail criterion**: Restore drill exceeds RTO/RPO targets. Or restore drill not completed before deployment (blocking per NFR-REL-004).

---

## 7. Data Integrity Protection

### 7.1 Write-Path Integrity

| Mechanism | Purpose | Verification |
|---|---|---|
| CAS versioning (BR-PP-23) | Prevents lost updates from concurrent writes | `version` monotonically increases; 409 on mismatch |
| Foreign key constraints | Referential integrity between portfolios, assets, views, drafts | Cascade deletes ensure no orphan rows |
| CHECK constraints | Domain invariants (status, theme, sizes, formats) enforced at DB level | Invalid data rejected before commit |
| Transaction isolation (READ COMMITTED) | Standard PostgreSQL default; sufficient for CAS pattern | Serialization failures retried per retry policy |

### 7.2 Publication Integrity

| Mechanism | Purpose | Verification |
|---|---|---|
| Allowlist snapshot projection (BR-PP-06) | Only approved fields reach public view | Published snapshot schema validation test |
| `publication_revision` monotonic counter | Clients detect stale CDN content | Counter never decreases or skips |
| Atomic publish transaction | published_portfolio_views row created in same TX as status update | Either both succeed or neither |

### 7.3 Generation Integrity

| Mechanism | Purpose | Verification |
|---|---|---|
| Source-revision CAS (BR-PP-19) | Prevents overwriting user edits with stale generation results | COMPLETED_WITH_CONFLICT when version mismatch |
| Single active job (BR-PP-18) | Prevents conflicting concurrent generation results | 409 on second dispatch while GENERATING |
| Draft TTL (BR-PP-20) | Prevents applying obsolete AI output | 404 on expired draft; 1-hour hard limit |
| Draft revision check (BR-PP-21) | Prevents overwriting recent edits via stale draft | 409 when base_revision != current version |

---

## 8. Reliability Test Acceptance Matrix

| ID | Scenario | Expected Outcome | Fail Threshold | Traces to |
|---|---|---|---|---|
| REL-PP-01 | Kill 1 of 2 ECS tasks under steady load | Zero errors after 30s drain; ALB routes to surviving task | Any error after drain period | NFR-REL-001 |
| REL-PP-02 | RDS connection drop (simulate network partition for 60s) | Readiness probe returns 503; task deregistered; recovers on reconnect | Task continues serving with DB errors | NFR-REL-001 |
| REL-PP-03 | Bedrock 100% failure for 5 min | Circuit opens; dispatch returns 503; CRUD/publish unaffected | CRUD operations fail | NFR-REL-005 |
| REL-PP-04 | CF invalidation 100% failure for 10 min | Circuit opens; publish succeeds; content stale <= 24h | Publish fails or blocks | NFR-REL-001 |
| REL-PP-05 | SQS unavailable for 5 min | Dispatch returns 503; CRUD/publish unaffected; stuck generations reset after timeout | CRUD operations fail | NFR-REL-005 |
| REL-PP-06 | Concurrent writes to same portfolio (3 tabs) | Exactly 1 succeeds; others get 409 with current version | Data corruption or lost update | NFR-REL-005 |
| REL-PP-07 | Task restart during AI generation processing | Message becomes visible after visibility timeout; reprocessed successfully | Generation permanently stuck | NFR-REL-005 |
| REL-PP-08 | RDS point-in-time restore drill | Data restored within 4h; integrity verified | RTO > 4h or data loss | NFR-REL-002 |
| REL-PP-09 | 30-day synthetic monitor SLI calculation | >= 99.5% | < 99.5% | NFR-REL-001 |
| REL-PP-10 | Portfolio delete cascade with S3 cleanup failure | Delete succeeds; S3 cleanup retried and completed within 24h | Delete fails or S3 orphans persist > 48h | NFR-REL-004 |

---

## Review

**Verdict**: READY
