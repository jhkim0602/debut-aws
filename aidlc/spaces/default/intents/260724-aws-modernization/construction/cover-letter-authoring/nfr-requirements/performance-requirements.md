# Performance Requirements — cover-letter-authoring

## Upstream Coverage

- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-001 (100 concurrent web sessions, load profile), §NFR-PERF-002 (p95 500ms non-streaming API, <1% 5xx), §NFR-PERF-005 (AI latency measured separately)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-MNT-005 (stable error envelopes, correlation IDs)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` §3.3 (pg pool min 5, max 20; 50 RPS target), §4.1 (Bedrock ConverseStream), §4.2 (RDS db.t4g.medium)
- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` (3 tables, indexes, CASCADE)
- Consumes: `construction/cover-letter-authoring/functional-design/business-rules.md` BR-CL-18 (rate limiting: 100 req/min CRUD, 10 streams/min AI)

---

## 1. Latency Budgets

### 1.1 CRUD Operations (Non-Streaming)

| Operation | P50 Target | P95 Target | P99 Target | Budget Breakdown |
|-----------|-----------|-----------|-----------|------------------|
| `list` (paginated) | ≤40ms | ≤100ms | ≤200ms | Auth 5ms + DB query 20ms + serialization 10ms + overhead 5ms |
| `get` (single document with questions) | ≤50ms | ≤120ms | ≤250ms | Auth 5ms + DB join query 30ms + serialization 15ms |
| `create` (cover letter + questions) | ≤80ms | ≤200ms | ≤400ms | Auth 5ms + validation 10ms + DB insert txn 50ms + serialization 15ms |
| `update` / `linkTarget` / `setActive` | ≤60ms | ≤150ms | ≤300ms | Auth 5ms + validation 10ms + ownership check 15ms + DB update txn 25ms + serialization 5ms |
| `saveQuestionProgress` | ≤70ms | ≤180ms | ≤350ms | Auth 5ms + validation 10ms + ownership 15ms + state transition check 5ms + DB txn (question + parent revision) 30ms + serialization 5ms |
| `applyGeneratedDraft` | ≤90ms | ≤220ms | ≤450ms | Auth 5ms + validation 10ms + ownership 15ms + draft expiry check 5ms + CAS update txn 40ms + serialization 15ms |
| `complete` / `archive` / `restore` / `reopen` | ≤60ms | ≤150ms | ≤300ms | Auth 5ms + ownership 15ms + guard check 10ms + DB update 20ms + serialization 10ms |
| `remove` (hard delete) | ≤70ms | ≤180ms | ≤350ms | Auth 5ms + ownership 15ms + DB CASCADE delete txn 40ms + response 10ms |

**Acceptance Criterion**: Under the NFR-PERF-001 load profile (100 concurrent web sessions, 30 min steady state), no CRUD operation exceeds 500ms at p95. Measured by application-level instrumentation (OpenTelemetry span duration) excluding network transit between client and ALB.

### 1.2 AI Coaching Stream (SSE)

| Metric | Target | Measurement |
|--------|--------|-------------|
| Time-to-first-token (TTFT) | ≤3000ms p95 | From SSE connection established to first `delta` event received by client |
| Inter-token latency | ≤200ms p95 | Between consecutive `delta` events (Bedrock streaming cadence) |
| Stream total duration (DIRECTION/DRAFT mode — Haiku) | ≤15s p95 | From connection to `final` event |
| Stream total duration (REFINE mode — Sonnet) | ≤30s p95 | From connection to `final` event |
| Pre-first-token retry latency (transparent retry) | ≤6000ms | One retry adds up to 3s Bedrock timeout + backoff |

**Acceptance Criterion**: AI coaching latency is measured and reported separately from CRUD latency per NFR-PERF-005. TTFT and stream duration are tracked as distinct metrics. Bedrock provider latency is decomposed from application processing latency via distributed tracing spans.

### 1.3 Background Jobs

| Job | Max Duration | Frequency |
|-----|-------------|-----------|
| Draft purge (`purgeDraftJob`) | ≤30s per batch (1000 rows) | Every 6 hours |
| Idempotency key cleanup | ≤30s per batch (1000 rows) | Daily at 03:00 UTC |

**Acceptance Criterion**: Background jobs complete within their budget and do not block CRUD operations. DB query priority is managed via statement timeout (60s max).

---

## 2. Throughput Targets

### 2.1 Request Rate

| Endpoint Category | Target RPS (sustained) | Burst Capacity | Basis |
|-------------------|----------------------|----------------|-------|
| CRUD endpoints (combined) | 50 RPS sustained | 100 RPS burst (10s window) | Tech-stack-decisions §3.3: 50 RPS at 20 pool connections with <10ms avg query |
| AI coaching streams (concurrent) | 10 new streams/min per user (BR-CL-18) | Peak system-wide: 20 concurrent streams | 100 concurrent sessions x 10% AI usage rate |
| SSE heartbeats | N/A (30s interval per connection) | Max 50 concurrent SSE connections | 50 streams x 1 heartbeat/30s |

### 2.2 Concurrent User/Connection Targets

| Resource | Target | Source |
|----------|--------|--------|
| Concurrent authenticated web sessions using cover-letter features | 100 | NFR-PERF-001 |
| Concurrent active coaching streams (system-wide) | 20 | 100 sessions x 20% peak AI engagement |
| Concurrent DB connections from this module | ≤20 (pool max) | Tech-stack-decisions §3.3 |
| Peak queries per second against `user_cover_letters` | 150 (reads: 100, writes: 50) | 50 RPS x 3 avg queries per request |

**Acceptance Criterion**: Under NFR-PERF-001 load profile, throughput sustains 50 RPS for CRUD with <1% HTTP 5xx (NFR-PERF-002) and zero data loss. Connection pool utilization stays below 80% (16/20 connections) at steady state.

---

## 3. Caching Requirements

### 3.1 Caching Policy

| Data | Cache Strategy | Rationale |
|------|---------------|-----------|
| Cover letter content (user_content, draft_content) | **NO CACHE** | BR-CL-20 explicitly forbids caching cover letter content outside PostgreSQL. Single DB source of truth. |
| Cover letter list (summary view) | **NO CACHE** | Mutable data with revision semantics; stale cache would break CAS. Acceptable at 50 RPS with indexed queries. |
| AI drafts | **NO CACHE** | Ephemeral (24h TTL), low read frequency (read only at apply time). |
| JWT verification keys (JWKS) | **In-memory, 5 min TTL** | Public keys change infrequently; eliminates per-request JWKS fetch. |
| Rate limiter counters | **In-memory (process-local)** | Sliding window counters per user. Acceptable at single-process scale; slightly permissive across multiple instances. |
| Idempotency results | **PostgreSQL (24h TTL)** | Must be durable and consistent across restarts; DB is the store. |

### 3.2 Cache Invalidation

| Cached Item | Invalidation Trigger | Strategy |
|-------------|---------------------|----------|
| JWKS keys | TTL expiry (5 min) or verification failure | Re-fetch from AUTH_JWKS_URI; exponential backoff on failure |
| Rate limiter counters | Process restart | Counters reset (acceptable: brief window of permissiveness after restart) |
| DB query plan cache (pg driver) | Connection pool cycling | Prepared statements re-created on new connections |

**Acceptance Criterion**: No external cache (Redis/ElastiCache) is introduced. All mutable data reads go directly to PostgreSQL. JWKS cache TTL is configurable via environment variable. Rate limiter permits brief over-limit after restart (max 1 window duration = 60s).

---

## 4. Resource Bounds

### 4.1 Connection Pool

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Pool min connections | 5 | Avoids connection creation latency for baseline traffic |
| Pool max connections | 20 | 50 RPS x avg 10ms query = ~0.5 concurrent queries; 20 provides 40x headroom for burst and long transactions |
| Connection idle timeout | 30s | Release idle connections to stay within RDS connection limits |
| Connection max lifetime | 1800s (30 min) | Force reconnection to handle credential rotation and RDS failover |
| Statement timeout | 10s (queries), 60s (background jobs) | Prevent runaway queries from holding connections |
| Connection acquire timeout | 5s | Fail fast if pool exhausted rather than queue indefinitely |

### 4.2 Memory Bounds

| Component | Max Memory | Rationale |
|-----------|-----------|-----------|
| NestJS process (total, shared with other modules) | 1024 MB heap limit | Node.js `--max-old-space-size=1024`; cover-letter module expected to use 50-100 MB |
| SSE stream buffer per connection | 64 KB | Max token batch before flush; prevents memory growth on slow clients |
| Request body parsing | 1 MB | SEC-CLA-NET-05; protects against oversized payloads |
| AI response accumulation (per stream) | 200 KB | Max draft content (100KB) + overhead; abort stream if exceeded |
| Background job batch size | 1000 rows | Limits memory for purge operations |

### 4.3 CPU Bounds

| Operation | CPU Budget | Enforcement |
|-----------|-----------|-------------|
| Request validation + serialization | <5ms | class-validator + class-transformer; profiled in test |
| SHA-256 hash (idempotency/input hash) | <1ms | Node.js native crypto; sub-millisecond for <100KB input |
| Word count computation (Unicode split) | <2ms per question | `user_content` max 50KB; `/\s+/u` split is O(n) |
| JSON serialization of response | <5ms | Flat structures; no deep nesting |

**Acceptance Criterion**: No single request consumes >50ms of CPU time (excluding I/O wait). Event loop lag (measured via `perf_hooks.monitorEventLoopDelay`) stays below 50ms at p99 under steady-state load.

---

## 5. Async Processing Requirements

### 5.1 SSE Stream Lifecycle

| Requirement | Specification |
|-------------|--------------|
| Stream establishment | Synchronous: validate auth + ownership + rate limit before upgrading to SSE. Max 100ms before first SSE comment line. |
| Token streaming | Async: Bedrock ConverseStream tokens arrive asynchronously; each token is flushed to client within 10ms of receipt from SDK. |
| Draft persistence (on stream `final`) | Async within stream: INSERT to `cover_letter_ai_drafts` after final token. Must complete within 500ms or stream reports storage error. |
| Client disconnect detection | Async: response `close` event triggers abort of Bedrock call within 5s (BR-CL-18). |
| Stream supersede | Async: new stream for same cover letter aborts previous within 1s (abort signal propagated to Bedrock SDK). |

### 5.2 Background Purge Jobs

| Job | Processing Model | Batch Size | Interval |
|-----|-----------------|-----------|----------|
| `purgeDraftJob` | In-process cron (`@nestjs/schedule`) | DELETE 1000 rows per batch, loop until <1000 returned | Every 6 hours |
| `purgeIdempotencyKeysJob` | In-process cron | DELETE 1000 rows per batch, loop until <1000 returned | Daily 03:00 UTC |

**Acceptance Criterion**: Background jobs use a dedicated connection from the pool (not blocking request-serving connections). Job execution emits start/end/count metrics. Jobs that exceed 5 minutes emit a warning metric and abort gracefully (resume on next interval).

### 5.3 Idempotency Processing

| Requirement | Specification |
|-------------|--------------|
| Key lookup | Synchronous within request: check `idempotency_keys` table before executing command. |
| Result storage | Synchronous within command transaction: store result atomically with command side-effects. |
| Stale key handling | Background purge (see 5.2); keys >24h old are deleted and subsequent requests re-execute. |

---

## 6. Performance Monitoring and Alerting

### 6.1 Key Metrics

| Metric | Type | Alert Threshold |
|--------|------|----------------|
| `cover_letter.crud.latency_ms` | Histogram (p50, p95, p99) | p95 > 400ms for 5 min |
| `cover_letter.crud.error_rate` | Counter (5xx / total) | >1% over 5 min window |
| `cover_letter.stream.ttft_ms` | Histogram | p95 > 5000ms for 5 min |
| `cover_letter.stream.total_duration_ms` | Histogram | p95 > 45s for 5 min |
| `cover_letter.stream.active_count` | Gauge | >30 concurrent |
| `cover_letter.db.pool_utilization` | Gauge (active/max) | >80% for 5 min |
| `cover_letter.db.query_duration_ms` | Histogram | p95 > 50ms for 5 min |
| `cover_letter.purge.duration_ms` | Histogram | >300s per run |
| `cover_letter.event_loop_lag_ms` | Histogram | p99 > 50ms for 5 min |

### 6.2 Performance Test Acceptance

| Test | Pass Criteria |
|------|--------------|
| 50 RPS sustained CRUD for 30 min | All latency targets met; pool utilization <80%; error rate <1%; zero data loss |
| 20 concurrent AI streams for 10 min | TTFT p95 <3s; no stream hangs; all streams terminate with `final` or `error` |
| 100 concurrent sessions mixed workload (NFR-PERF-001 profile) | p95 <500ms for non-streaming; <1% 5xx; zero permission errors; zero data loss |
| Background purge under load | Purge completes in <30s per batch; CRUD latency not degraded >10% during purge |

---

## Review

This specification defines latency budgets per operation (P50/P95/P99), throughput targets (50 RPS CRUD, 20 concurrent streams), a no-external-cache policy respecting BR-CL-20, resource bounds (connection pool, memory, CPU), async processing for SSE streams and background jobs, and monitoring metrics with alert thresholds. All targets trace to NFR-PERF-001/002/005 and are testable under the defined load profiles.

**Verdict**: READY
