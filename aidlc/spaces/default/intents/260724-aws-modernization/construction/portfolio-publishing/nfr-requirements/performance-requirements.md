# Performance Requirements -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` (NFR-PERF-001 through NFR-PERF-005) |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Rules | `construction/portfolio-publishing/functional-design/business-rules.md` |
| Security Requirements | `construction/portfolio-publishing/nfr-requirements/security-requirements.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Unit of Work | `inception/units-generation/units/UoW-06-portfolio-publishing.md` |

---

## 1. Latency Budgets

All latency targets apply under the NFR-PERF-001 steady-state load profile (100 concurrent web sessions). External provider latency (Bedrock for AI generation) is excluded from internal processing budgets per NFR-PERF-005.

### 1.1 Public Read Path

| Operation | P50 | P95 | P99 | Budget Breakdown |
|---|---|---|---|---|
| `GET /p/{handle}/{slug}` (CDN HIT) | 15ms | 40ms | 80ms | CloudFront edge cache lookup only |
| `GET /p/{handle}/{slug}` (CDN MISS / origin) | 30ms | 120ms | 250ms | ALB (5ms) + Auth bypass (0ms) + DB single-row read on `pk_published_views` (15ms) + serialization (5ms) + network (5ms) |

**Pass criterion**: Under NFR-PERF-001 load, CDN hit ratio >= 85% for published portfolio reads; origin p95 <= 120ms measured at ALB access logs.

**Fail criterion**: Origin p95 exceeds 250ms or CDN hit ratio drops below 70% during steady-state.

### 1.2 Authenticated CRUD Operations

| Operation | P50 | P95 | P99 | Budget Breakdown |
|---|---|---|---|---|
| List user portfolios | 25ms | 80ms | 150ms | Auth (10ms) + DB indexed query `idx_portfolios_user_updated` (10ms) + serialization (5ms) |
| Get portfolio detail (owner) | 20ms | 60ms | 120ms | Auth (10ms) + DB PK lookup (8ms) + JSONB parsing (2ms) |
| Create portfolio | 30ms | 100ms | 200ms | Auth (10ms) + validation (5ms) + DB insert (10ms) + slug uniqueness check (5ms) |
| Update portfolio section | 30ms | 100ms | 200ms | Auth (10ms) + validation (5ms) + CAS update (10ms) + asset ownership check (5ms) |
| Delete portfolio | 40ms | 120ms | 250ms | Auth (10ms) + DB cascade delete (20ms) + CloudFront invalidation dispatch (async, not in path) |

**Pass criterion**: All authenticated CRUD operations achieve p95 <= 100ms under NFR-PERF-001 load, satisfying the system-wide p95 < 500ms budget with margin for BFF/network overhead.

**Fail criterion**: Any CRUD operation p95 exceeds 200ms, or any operation p99 exceeds 500ms (the system-wide NFR-PERF-002 budget consumed entirely by this service).

### 1.3 Publish/Unpublish Workflow

| Operation | P50 | P95 | P99 | Budget Breakdown |
|---|---|---|---|---|
| Publish portfolio | 50ms | 150ms | 300ms | Auth (10ms) + publish validation (15ms, asset alt-text + allowlist) + snapshot build (10ms) + DB transaction (upsert published_view + update status, 15ms) + CF invalidation dispatch (async, excluded) |
| Unpublish portfolio | 35ms | 100ms | 200ms | Auth (10ms) + DB transaction (delete published_view + update status, 15ms) + CF invalidation dispatch (async, excluded) |

**Pass criterion**: Publish p95 <= 150ms (excluding CloudFront invalidation propagation). Invalidation completes within 60s (BR-PP-08).

**Fail criterion**: Publish p95 exceeds 300ms, or CDN content remains stale after 120s post-invalidation.

### 1.4 Asset Upload Flow

| Operation | P50 | P95 | P99 | Budget Breakdown |
|---|---|---|---|---|
| Initiate upload (pre-signed URL generation) | 40ms | 100ms | 200ms | Auth (10ms) + validation (5ms) + S3 pre-sign generation (20ms) + DB insert PENDING asset (5ms) |
| Confirm upload | 30ms | 80ms | 150ms | Auth (10ms) + S3 HEAD object verification (15ms) + DB update CONFIRMED (5ms) |

**Pass criterion**: Pre-signed URL returned within p95 <= 100ms. Actual upload latency is client-to-S3 (excluded from service budget).

**Fail criterion**: Pre-signed URL generation p95 exceeds 200ms.

### 1.5 AI Generation Operations

| Operation | P50 | P95 | P99 | Notes |
|---|---|---|---|---|
| Dispatch generation (synchronous part) | 40ms | 120ms | 250ms | Auth + validation + SQS message send + DB status update. Bedrock processing is async. |
| Cancel generation | 30ms | 80ms | 150ms | DB status reset; SQS message dedup prevents processing. |
| Apply generated draft | 35ms | 100ms | 200ms | Auth + revision CAS check + content merge + DB update. |

**Pass criterion**: Dispatch returns 202 Accepted within p95 <= 120ms. AI processing time (Bedrock) is tracked separately per NFR-PERF-005 and reported to the user via generation_status polling.

**Fail criterion**: Dispatch p95 exceeds 250ms (system budget consumption).

---

## 2. Throughput Targets

All targets derived from NFR-PERF-001 steady-state: 100 concurrent web sessions with read/write mix per approved journey catalog.

### 2.1 Read Operations

| Endpoint | Target RPS (steady) | Burst RPS (5s window) | Rationale |
|---|---|---|---|
| Public portfolio read (at origin, post-CDN) | 50 RPS | 200 RPS | CDN absorbs 85%+ of reads; origin handles misses and ISR revalidation |
| List user portfolios | 20 RPS | 50 RPS | Dashboard access pattern; 100 sessions with periodic refresh |
| Get portfolio detail | 30 RPS | 80 RPS | Editor access, polling during generation |

### 2.2 Write Operations

| Endpoint | Target RPS (steady) | Burst RPS (5s window) | Rationale |
|---|---|---|---|
| Portfolio mutations (create/update/delete) | 10 RPS | 30 RPS | Active editing from 100 sessions; most are read-heavy |
| Publish/Unpublish | 2 RPS | 10 RPS | Infrequent high-value operation |
| Asset upload initiate | 5 RPS | 15 RPS | Rate-limited to 10/min/user (SEC-PP-NET-09) |
| AI generation dispatch | 1 RPS | 5 RPS | Rate-limited to 5/hour/user (SEC-PP-NET-10) |

### 2.3 Concurrent Connections

| Resource | Target | Max |
|---|---|---|
| Active HTTP connections to portfolio service | 100 | 200 |
| Active database connections (from portfolio module) | 10 | 20 (pool size) |
| Pending SQS messages (generation jobs) | 10 | 50 (before backpressure alarm) |

**Pass criterion**: Service sustains steady-state RPS for all endpoints simultaneously during NFR-PERF-001 30-minute plateau with zero connection pool exhaustion and < 1% HTTP 5xx.

**Fail criterion**: Connection pool saturation (queue wait > 5s), or throughput degrades by > 20% during steady-state.

---

## 3. Caching Requirements

### 3.1 CDN Layer (CloudFront)

| Cache Target | TTL | Invalidation Strategy | Key |
|---|---|---|---|
| Published portfolio page (`/p/{handle}/{slug}`) | 86400s (24h) | Explicit invalidation on publish/unpublish/re-publish (BR-PP-07, BR-PP-08) | Path-based: `/p/{handle}/{slug}*` |
| Static portfolio assets (images, PDFs via CDN URL) | 31536000s (1 year) | Immutable content-addressed keys; new upload = new key (no invalidation needed) | S3 key with asset UUID |
| Tech logo SVGs and static assets | 604800s (7 days) | Deploy-time invalidation only | Path prefix `/static/` |

**Pass criterion**: CDN hit ratio >= 85% for published portfolio reads under steady-state. Invalidation propagation completes within 60s for 95% of invalidation requests.

**Fail criterion**: CDN hit ratio drops below 70%, or stale content served after 120s post-invalidation.

### 3.2 Application Layer

| Cache Target | Location | TTL | Invalidation | Rationale |
|---|---|---|---|---|
| User handle lookup (identity service call) | In-process LRU (100 entries) | 300s | On `UserHandleChanged` event | Avoid identity service round-trip on every portfolio operation; handle changes are rare |
| Portfolio count per user (INV-19 check) | In-process | 60s | On portfolio create/delete | Soft limit check does not require real-time accuracy |
| JWKS public keys | In-process | 3600s | On 401 from identity (cache-aside refresh) | JWT verification keys rotate infrequently |

**Pass criterion**: Identity service call volume reduced by >= 80% due to handle cache. JWKS cache prevents per-request JWKS fetch.

**Fail criterion**: Cache miss rate > 50% for handle lookup under steady-state, or stale handle served after identity event delivery (max propagation: 5s).

### 3.3 Database Query Layer

| Cache Target | Strategy | Rationale |
|---|---|---|
| Published portfolio view (public read) | NOT cached at application layer; CDN provides caching | Single-row PK lookup is fast enough (< 15ms); application cache would add invalidation complexity |
| Portfolio listing (owner dashboard) | NOT cached; always fresh from DB | Optimistic concurrency means any mutation changes the list; caching would show stale data |

**Pass criterion**: No application-layer database query cache is needed; CDN and in-process caches achieve target latencies without DB result caching.

---

## 4. Resource Bounds

### 4.1 Compute

| Resource | Allocation | Alarm Threshold | Rationale |
|---|---|---|---|
| CPU per task (ECS Fargate) | 0.5 vCPU | 70% sustained 5min | NestJS event loop; Zod validation is CPU-bound but brief |
| Memory per task | 1024 MB | 80% (820 MB) | Node.js heap for JSONB serialization, Zod schema compilation, connection pool buffers |
| Task count (horizontal) | Min 2, Max 6 | Scale at 60% CPU avg | HA minimum 2; max 6 handles 3x burst |

### 4.2 Database Connection Pool

| Parameter | Value | Rationale |
|---|---|---|
| Pool size per task | 10 | 2 tasks x 10 = 20 connections; RDS max_connections budget for portfolio module |
| Connection idle timeout | 30s | Release unused connections promptly |
| Connection max lifetime | 1800s (30min) | Prevent stale connections after RDS failover |
| Statement timeout | 5000ms | Prevent runaway queries from blocking pool |
| Queue max wait | 5000ms | Fail fast rather than queue indefinitely |

**Pass criterion**: Under NFR-PERF-001 load, pool utilization stays below 80% (8/10 connections active per task). Zero `pool exhausted` errors.

**Fail criterion**: Pool utilization exceeds 90% sustained, or any request times out waiting for a connection (> 5s queue wait).

### 4.3 SQS Queue

| Parameter | Value | Rationale |
|---|---|---|
| Visibility timeout | 300s (5min) | AI generation via Bedrock may take up to 60s; 5x safety margin |
| Message retention | 4 days | Allow recovery from extended consumer outage |
| Max receive count (DLQ threshold) | 3 | Failed messages move to DLQ after 3 attempts |
| Batch size (consumer) | 1 | Generation jobs are heavyweight; process sequentially |

### 4.4 S3 Performance

| Parameter | Value | Rationale |
|---|---|---|
| Pre-signed URL TTL | 300s | Short-lived to limit exposure window (SEC-PP-SEC-04) |
| Max concurrent uploads per user | 3 (application-enforced) | Prevent connection flooding |
| Upload multipart threshold | 100 MB (not applicable; max file is 20 MB) | Single PUT for all portfolio assets |

---

## 5. Async Processing Requirements

### 5.1 AI Generation Pipeline

| Stage | Processing Model | Timeout | Retry | Monitoring |
|---|---|---|---|---|
| Dispatch (user request to SQS) | Synchronous (return 202) | 5s (SQS send) | 2 retries with 1s backoff | Metric: `generation.dispatch.latency`, `generation.dispatch.errors` |
| Processing (SQS consumer to Bedrock) | Async worker | 120s (Bedrock call) | 2 retries with exponential backoff (2s, 8s) | Metric: `generation.processing.duration`, `generation.processing.errors` |
| Completion (result application) | Async callback | 10s (DB write) | 1 retry | Metric: `generation.completion.latency` |
| Timeout recovery | Scheduled (5min check) | N/A | Reset GENERATING to IDLE if job_age > 10min | Alarm: `generation.stuck.count > 0` for 15min |

**Pass criterion**: 95% of AI generation jobs complete (GENERATED or COMPLETED_WITH_CONFLICT) within 90s of dispatch. Stuck GENERATING states recovered within 15 minutes.

**Fail criterion**: > 5% of generation jobs remain in GENERATING state for > 10 minutes, or DLQ depth exceeds 5 messages.

### 5.2 CloudFront Invalidation

| Aspect | Requirement | Rationale |
|---|---|---|
| Trigger | Fire-and-forget after successful publish/unpublish/delete DB commit | BR-PP-07: publish returns without waiting for propagation |
| Retry | 3 attempts with exponential backoff (1s, 4s, 16s) | CloudFront API transient failures should not lose invalidation |
| Fallback | Log failure + emit alert; content will naturally expire at TTL | CDN staleness is bounded by TTL (24h worst case) |
| Monitoring | Metric: `cdn.invalidation.latency`, `cdn.invalidation.failures` | Operational visibility |

**Pass criterion**: 99% of invalidation requests succeed on first or second attempt. Content freshness observed within 60s for successful invalidations.

**Fail criterion**: Invalidation failure rate > 5% over a 1-hour window, or CDN serves stale content for > 120s after successful invalidation API call.

### 5.3 Cleanup Jobs (Scheduled)

| Job | Schedule | Timeout | Scope |
|---|---|---|---|
| Expired draft reaper | Every 15 minutes | 30s | `DELETE FROM portfolio.generated_drafts WHERE expires_at < now()` |
| Orphaned asset cleanup | Every 1 hour | 60s | Mark PENDING assets older than 1h as ORPHANED; delete ORPHANED older than 24h |
| S3 object cleanup (post-delete) | Event-driven (on portfolio delete) | 120s | List and delete all objects under portfolio S3 prefix |
| Stuck generation recovery | Every 5 minutes | 10s | Reset portfolios with `generation_status = 'GENERATING'` and `updated_at < now() - 10min` to IDLE |

**Pass criterion**: Each cleanup job completes within its timeout. Zero expired drafts older than 2 hours exist. Zero PENDING assets older than 2 hours exist.

**Fail criterion**: Cleanup job consistently exceeds timeout, or orphaned resources accumulate beyond double the expected cleanup window.

---

## 6. Performance Test Acceptance Matrix

| ID | Scenario | Target | Fail Threshold | Traces to |
|---|---|---|---|---|
| PERF-PP-01 | Public read (CDN miss) under 50 RPS | p95 <= 120ms | p95 > 250ms | NFR-PERF-002 |
| PERF-PP-02 | Portfolio CRUD mix under 100 sessions | p95 <= 100ms per op | Any op p95 > 200ms | NFR-PERF-002 |
| PERF-PP-03 | Publish with 12 projects + 5 assets validation | p95 <= 150ms | p95 > 300ms | NFR-PERF-002 |
| PERF-PP-04 | AI generation dispatch-to-complete | p95 <= 90s | > 5% stuck > 10min | NFR-PERF-005 |
| PERF-PP-05 | Connection pool utilization at steady state | < 80% | > 90% sustained 5min | NFR-PERF-001 |
| PERF-PP-06 | CDN hit ratio for published reads | >= 85% | < 70% | NFR-PERF-003 |
| PERF-PP-07 | Zero HTTP 5xx under steady load | < 1% error rate | >= 1% | NFR-PERF-002 |
| PERF-PP-08 | No data loss or corruption under load | 0 integrity errors | > 0 | NFR-PERF-002 |

---

## Review

**Verdict**: READY
