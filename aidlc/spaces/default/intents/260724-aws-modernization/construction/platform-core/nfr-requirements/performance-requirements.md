# Performance Requirements — platform-core

## Upstream Coverage

- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-001 (100 concurrent sessions, 30min steady state)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-002 (p95 <500ms non-streaming; 5xx <1%; zero data loss/auth errors)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-004 (500 session capacity model; not a pass target)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-005 (external dependency latency separated)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-MNT-005 (stable error codes with correlation IDs)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §4.1 (ECS Fargate 0.5 vCPU/1GB; min 2/max 8 tasks)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §3.1 (pg pool max 20; statement timeout 5000ms)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §3.3 (Redis ElastiCache Serverless; sub-ms latency)
- Consumes: `construction/platform-core/functional-design/domain-entities.md` §2.1 (JWKS cache: 3600s TTL, 600s grace, single-flight)
- Consumes: `construction/platform-core/nfr-requirements/security-requirements.md` §1.4 (Redis session cache: 300s TTL)

---

## 1. Latency Budgets

### 1.1 Per-Operation Targets

All targets exclude external provider processing time (AI, voice, crawl) per NFR-PERF-005. Measured at ALB exit (response first byte to client).

| Operation Category | P50 | P95 | P99 | Budget Breakdown |
|---|---|---|---|---|
| JWT verification (cached JWKS key) | 2ms | 5ms | 15ms | JWKS cache lookup + RS256 verify |
| JWT verification (JWKS cache miss — single-flight fetch) | 50ms | 150ms | 300ms | Network fetch + key parse + verify |
| Identity mapping (Redis cache hit) | 3ms | 8ms | 20ms | Redis GET + deserialize |
| Identity mapping (Redis miss, PostgreSQL lookup + upsert) | 15ms | 40ms | 80ms | pg query + Redis SET + response |
| Profile CRUD (single record) | 20ms | 60ms | 120ms | Auth + identity map + pg query + serialization |
| Community feed list (paginated, max 50) | 30ms | 100ms | 200ms | Auth + pg paginated query with partial index + serialization |
| Community post create/update | 25ms | 80ms | 150ms | Auth + validation + pg write + counter update + SQS publish |
| Community like toggle (idempotent) | 15ms | 50ms | 100ms | Auth + pg ON CONFLICT + counter atomic update |
| Squad membership operations | 20ms | 70ms | 140ms | Auth + ownership check + pg transaction |
| Notification list (unread, paginated) | 15ms | 50ms | 100ms | Auth + pg partial index scan (recipient_id, is_read=false) |
| Notification mark-read (batch) | 10ms | 30ms | 60ms | Auth + pg batch UPDATE |
| Content catalog query (paginated, max 50) | 25ms | 80ms | 160ms | Auth + pg GIN/B-tree index query + serialization |
| Health check (/health) | 5ms | 15ms | 30ms | pg ping + Redis ping + JWKS freshness check |

### 1.2 Aggregate API Latency

| Metric | Target | Measurement Point | Pass/Fail |
|---|---|---|---|
| All non-streaming API p95 | <=300ms | ALB access logs (target_processing_time) | >=99% of 1-minute windows under target during NFR-PERF-001 load test |
| All non-streaming API p99 | <=500ms | ALB access logs | p99 must not breach 500ms per NFR-PERF-002 |
| Authentication pipeline overhead (JWT + identity map) | <=50ms p95 (cache hit path) | Application-level OpenTelemetry span `auth.pipeline` | Measured separately to ensure auth does not dominate budget |

### 1.3 Cold Start Budget

| Scenario | Target | Pass/Fail |
|---|---|---|
| ECS task startup to first healthy response | <=15s | ALB health check passes within 15s of task RUNNING state |
| NestJS application bootstrap (DI container + module init) | <=5s | Application log `NestApplication started` timestamp delta |
| First request after bootstrap (JWKS cold fetch + pg pool init) | <=500ms | First ALB request completes within 500ms |

---

## 2. Throughput Targets

### 2.1 Sustained Load (NFR-PERF-001 Baseline)

| Metric | Target | Derivation |
|---|---|---|
| Concurrent web sessions served by platform-core | 100 | Direct from NFR-PERF-001; each session generates ~1 RPS avg |
| Sustained request rate | 100 RPS aggregate | 100 sessions x 1 RPS average (read-heavy: 70% read, 20% write, 10% auth) |
| Peak burst (5-second window) | 200 RPS | 2x sustained for natural traffic spikes |
| Concurrent PostgreSQL connections (all tasks combined) | <=80 | Max 20 per task x min 2 tasks = 40 baseline; 80 at 4 tasks |
| Concurrent Redis connections | <=40 | Max 10 per task x min 2 tasks = 20 baseline |

### 2.2 Request Mix Profile

| Request Type | Percentage | Example Operations |
|---|---|---|
| Read (GET) | 70% | Feed list, profile view, notification list, content catalog |
| Write (POST/PUT/PATCH/DELETE) | 20% | Post create, like toggle, comment, profile update |
| Auth-heavy (token refresh, first-login) | 10% | Identity mapping upsert, JWKS cache miss |

### 2.3 Capacity Model (500 Sessions — NFR-PERF-004 Planning)

| Metric | Projected Value | Scaling Implication |
|---|---|---|
| Sustained RPS at 500 sessions | ~500 RPS | Requires 5-6 ECS tasks (100 RPS per task target) |
| PostgreSQL connections | ~120 | Exceeds 20/task x 6 = 120; may require PgBouncer or connection limit review |
| Redis throughput | ~2000 ops/sec | Well within ElastiCache Serverless capacity |
| SQS message rate | ~100 msg/min | Well within SQS standard queue limits |
| Bottleneck | PostgreSQL connection pool | Add PgBouncer or increase max_connections before 500 session target |
| Trigger for re-test | Sustained CPU >70% on 6+ tasks OR p95 >400ms for 5 consecutive minutes | Indicates approaching capacity ceiling |

---

## 3. Caching Requirements

### 3.1 JWKS Public Key Cache (In-Memory)

| Parameter | Value | Rationale |
|---|---|---|
| Storage | In-process Map<kid, JsonWebKey> per ECS task | No network hop; sub-microsecond lookup |
| TTL | 3600 seconds (1 hour) | Cognito rotates keys infrequently; 1h balances freshness vs. fetch frequency |
| Grace period | 600 seconds (10 minutes) | Serve stale keys if JWKS endpoint unreachable; prevents auth outage during Cognito blip |
| Refresh strategy | Single-flight (deduplicated concurrent fetches) | Prevents thundering herd on cache expiry |
| Max entries | 10 keys | Cognito has at most 2 active keys; 10 is generous safety margin |
| Invalidation | Time-based only (no external signal) | Cognito does not push key rotation events |
| Cold miss penalty | ~100-300ms (network fetch from Cognito) | Acceptable for first request only; subsequent requests use cache |

**Acceptance Criteria**: After warm-up, JWT verification must complete within 15ms p99 with cached keys.

### 3.2 Identity Mapping Cache (Redis)

| Parameter | Value | Rationale |
|---|---|---|
| Key format | `identity:{cognito_sub}` | Unique per external identity |
| Value | `{ userId: uuid, status: string, roles: string[] }` | Minimal data needed for request pipeline |
| TTL | 300 seconds (5 minutes) | Balance between cache freshness and DB load reduction |
| Write-through | On successful PostgreSQL upsert, SET with TTL | Ensures cache is populated on every identity mapping |
| Invalidation (eager) | On user status change (SUSPEND, DELETE), DEL key immediately | Critical: suspended/deleted users must not retain cached ACTIVE status |
| Failure mode | Redis unavailable: fall through to PostgreSQL | Degraded latency (~40ms vs ~8ms), not broken |
| Hit rate target | >=90% during steady state | Most requests from the same 100 users; 5min TTL sufficient |

**Acceptance Criteria**: Redis cache hit reduces identity mapping latency from 40ms (p95 DB path) to 8ms (p95 cache path). Cache invalidation on status change takes effect within 1 second.

### 3.3 Feed/Content Query Result Caching (NOT Cached)

| Decision | Rationale |
|---|---|
| Community feed: NO application-level cache | Feed is personalized (author, like state), frequently mutated (new posts, likes), and paginated with cursor — cache invalidation complexity exceeds benefit at 100 concurrent users |
| Content catalog: NO application-level cache | Read-only but refreshed daily by crawler; catalog queries use efficient B-tree/GIN indexes; caching adds complexity without meaningful latency improvement at current scale |
| Notification list: NO cache | Per-user, frequently mutated (new notifications, mark-read); index-backed queries are fast enough |

### 3.4 Response-Level Caching (HTTP)

| Endpoint | Cache-Control | Rationale |
|---|---|---|
| `GET /health` | `no-cache` | Always fresh for ALB health checks |
| `GET /api/v1/content-items` | `public, max-age=300, s-maxage=600` | Content catalog is read-only; CloudFront can cache for 10min |
| `GET /api/v1/profiles/:id` (public visibility) | `public, max-age=60, s-maxage=300` | Public profiles change infrequently |
| All authenticated endpoints (user-specific data) | `private, no-store` | Per-user data must not be cached by intermediaries |

---

## 4. Resource Bounds

### 4.1 ECS Task Resource Allocation

| Resource | Allocation | Hard Limit | Rationale |
|---|---|---|---|
| CPU | 0.5 vCPU (512 CPU units) | Fargate enforced | Sufficient for 100 RPS per task; Node.js single-threaded event loop |
| Memory | 1 GB (1024 MB) | Fargate enforced (OOM kill) | Node.js heap ~512MB default; JWKS cache ~1KB; connection pools ~50MB; overhead ~200MB |
| Node.js heap limit | 768 MB (`--max-old-space-size=768`) | Process crash and ECS restart | 75% of task memory; leaves room for OS, buffers, native addons |
| Ephemeral storage | 20 GB (Fargate default) | Fargate enforced | Only for container image layers and tmp; no persistent state |

### 4.2 Connection Pool Bounds

| Pool | Min | Max | Idle Timeout | Acquire Timeout | Statement/Command Timeout |
|---|---|---|---|---|---|
| PostgreSQL (`pg` pool) | 5 | 20 | 30s | 3000ms | 5000ms |
| Redis (`ioredis`) | 1 (keepalive) | 10 | 60s | 2000ms | 1000ms |
| HTTP (outbound — JWKS only) | N/A | 5 concurrent | 30s keepalive | 3000ms connect | 5000ms total |

### 4.3 Request Processing Bounds

| Limit | Value | Enforcement | Error Response |
|---|---|---|---|
| Request body size | 1 MB | Express `express.json({ limit: '1mb' })` | HTTP 413 |
| URL length | 2048 chars | Express/NestJS default | HTTP 414 |
| Request timeout (total) | 30s | ALB idle timeout | HTTP 504 (ALB) |
| In-flight requests per task | 200 | Node.js event loop; beyond this, event loop lag > 100ms | Handled by auto-scaling (CPU target 60%) |
| Event loop lag threshold (alarm) | 100ms | Custom metric via `perf_hooks.monitorEventLoopDelay` | Trigger scale-out; log warning |

### 4.4 Queue Bounds (SQS Outbox)

| Parameter | Value | Rationale |
|---|---|---|
| Max in-flight messages per task | 50 | Limit memory pressure from buffered outbox messages |
| Batch size (send) | 10 messages | SQS `SendMessageBatch` maximum |
| Flush interval | 1000ms | Balance between latency (notification delivery) and batching efficiency |
| Max message size | 256 KB | SQS limit; domain events well under this |
| DLQ max receive count | 3 | After 3 processing failures, message moves to DLQ for manual review |

---

## 5. Async Processing Requirements

### 5.1 Transactional Outbox Pattern

| Aspect | Specification |
|---|---|
| Pattern | Write domain event to PostgreSQL `outbox` table in same transaction as business write; background relay publishes to SQS |
| Relay interval | Poll every 1000ms for unpublished events (batch of 50) |
| Ordering guarantee | Per-aggregate ordering (same `aggregate_id` processed sequentially) |
| Delivery semantics | At-least-once to SQS; consumers must be idempotent |
| Failure handling | Failed SQS publish retried 3 times with 100ms backoff; event marked `FAILED` after exhaustion; operator alert |

### 5.2 Background Tasks (In-Process)

| Task | Interval | Max Duration | Failure Mode |
|---|---|---|---|
| Like/comment counter reconciliation | 3600s (hourly) | 60s | Log warning; counters corrected on next run; no user impact |
| Expired notification cleanup | 86400s (daily) | 120s | Log warning; expired notifications remain but excluded from counts by index filter |
| JWKS cache refresh (proactive) | 3000s (50min, before 3600s TTL) | 5s | If fails, TTL refresh still works as fallback |
| Health dependency check (pre-warm) | 30s | 2s | Handled by /health endpoint; no separate concern |

### 5.3 Domain Events Emitted (to SQS)

| Event | Trigger | Consumer | Latency Expectation |
|---|---|---|---|
| `UserCreated` | First identity mapping creates user row | Analytics (future) | Best effort; <5s typical |
| `UserStatusChanged` | Admin suspends/deletes user | Cache invalidation worker; audit | <2s (critical for security) |
| `PostPublished` | DRAFT to PUBLISHED transition | Notification generator | <5s |
| `PostLiked` | Like created | Notification generator | <10s |
| `CommentCreated` | Comment saved | Notification generator | <5s |
| `SquadInviteSent` | Membership INVITED row created | Notification generator | <5s |
| `SquadMemberJoined` | Membership ACTIVE transition | Notification generator | <10s |

### 5.4 Acceptance Criteria Summary

| Criterion | Pass | Fail |
|---|---|---|
| NFR-PERF-001 load test: all API p95 <=500ms during 30min steady state at 100 concurrent sessions | Measured and documented | Any 1-minute window p95 exceeds 500ms |
| NFR-PERF-002: System-caused HTTP 5xx rate <1% during load test | Error rate below threshold | 5xx rate >=1% in any 5-minute window |
| NFR-PERF-002: Zero data loss or authorization errors during load test | No integrity violations | Any lost write or unauthorized access |
| Cold start: first healthy ALB response within 15s of task start | Health check passes in time | Task remains unhealthy beyond 15s |
| Identity mapping cache hit rate >=90% during steady state | Measured via Redis stats | Hit rate below 90% |
| Event loop lag alarm threshold (100ms) not sustained for >30s during load test | No sustained lag | Lag >100ms for >30s indicates under-provisioned |
| Outbox relay: domain events reach SQS within 5s of business write (p95) | Measured via trace span | Relay latency >5s p95 |
| PostgreSQL connection pool utilization <=80% during load test | Connections available | Pool exhaustion (acquire timeout errors) |

---

## Review

**Reviewer**: aidlc-architect-agent (Opus 4.6)
**Verdict**: READY — Performance requirements are testable (explicit pass/fail for each metric), traceable to upstream NFR-PERF-001 through NFR-PERF-005 and NFR-MNT-005, specific to platform-core's domain (NestJS, ECS Fargate, PostgreSQL, Redis, SQS), and aligned with tech-stack-decisions resource allocations. The 500-session capacity model is documented as planning (not pass target) per NFR-PERF-004. External provider latency is explicitly excluded per NFR-PERF-005.
