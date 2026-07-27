# Performance Design — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/nfr-requirements/performance-requirements.md` (latency budgets per operation, 50 RPS target, no-cache policy, resource bounds, async processing, monitoring)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` (pg pool 5-20, NestJS @nestjs/schedule, Drizzle ORM, Bedrock ConverseStream)
- Consumes: `construction/cover-letter-authoring/functional-design/business-logic-model.md` (query patterns, transaction boundaries, list pagination, background jobs)
- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` (indexes, table structure, JSONB contracts)

---

## 1. Caching Architecture

### 1.1 No External Cache (Design Decision)

Per BR-CL-20 and performance-requirements.md Section 3.1, this module does NOT use Redis, ElastiCache, or any external caching layer. All mutable data reads go directly to PostgreSQL.

**Rationale**: At 50 RPS with indexed queries returning in <10ms average, the DB-direct path meets all latency budgets without caching complexity. Adding a cache would introduce invalidation bugs, stale reads incompatible with revision CAS, and operational burden for a 2-person team.

### 1.2 In-Memory Caches (Process-Local)

| Cached Item | Storage | TTL | Size Bound | Invalidation |
|-------------|---------|-----|-----------|-------------|
| JWKS public keys | `Map<string, CryptoKey>` | 5 minutes | ~10 keys (bounded by auth service key count) | TTL expiry OR verification failure with unknown `kid` |
| Rate limiter sliding windows | `Map<string, WindowEntry>` | 60 seconds (window duration) | 1 entry per active user per minute (~100 entries) | Automatic expiry; full reset on process restart |
| Drizzle prepared statement handles | pg driver internal | Connection lifetime (30 min max) | Per-connection; bounded by pool size (20) | Connection recycling |

### 1.3 Cache Warming and Cold Start

On process startup:
1. Fetch JWKS keys immediately (blocks readiness check until complete or 10s timeout)
2. Initialize connection pool (min 5 connections established during startup)
3. First request to each query path compiles the prepared statement (adds ~5ms first-time penalty)

Total cold start budget: < 5 seconds from process start to ready (health check passes).

---

## 2. Latency Budget Implementation

### 2.1 Request Processing Pipeline with Budget Allocation

```
┌──────────────────────────────────────────────────────────────┐
│              Request Lifecycle (Example: get)                  │
├──────────────────────────────────────────────────────────────┤
│                                                              │
│  ┌─────────┐  ┌──────────┐  ┌─────────┐  ┌──────────┐      │
│  │  Auth   │  │  Validate│  │  DB     │  │ Serialize│      │
│  │  Guard  │  │  + Parse │  │  Query  │  │ Response │      │
│  │  5ms    │  │  5ms     │  │  30ms   │  │  10ms    │      │
│  └────┬────┘  └────┬─────┘  └────┬────┘  └────┬─────┘      │
│       │            │             │            │              │
│       └────────────┴─────────────┴────────────┘              │
│                Total Budget: 50ms (P50)                       │
│                              120ms (P95)                      │
│                              250ms (P99)                      │
└──────────────────────────────────────────────────────────────┘
```

### 2.2 Per-Operation Latency Tracking

Each operation is instrumented with OpenTelemetry spans:

```typescript
// Interceptor creates operation-level span
@Injectable()
class PerformanceInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const span = tracer.startSpan(`cover_letter.${operationName}`);
    const startTime = performance.now();
    
    return next.handle().pipe(
      tap(() => {
        const duration = performance.now() - startTime;
        histogram.record(duration, { operation: operationName });
        span.end();
      }),
    );
  }
}
```

**Metric names and dimensions**:

| Metric | Type | Labels | Alert Threshold |
|--------|------|--------|----------------|
| `cover_letter.crud.latency_ms` | Histogram (P50/P95/P99) | `operation` (list, get, create, update, ...) | P95 > 400ms for 5 min |
| `cover_letter.crud.error_rate` | Counter ratio | `operation`, `status_code` | >1% 5xx over 5 min |
| `cover_letter.stream.ttft_ms` | Histogram | `coaching_mode`, `model` | P95 > 5000ms for 5 min |
| `cover_letter.stream.total_duration_ms` | Histogram | `coaching_mode`, `model` | P95 > 45s for 5 min |

### 2.3 Latency Budget Decomposition Strategy

For each operation, the budget is tracked via child spans:

```
cover_letter.create (total: 80ms P50)
  ├── auth.verify_token (5ms)
  ├── validation.dto_transform (5ms)
  ├── validation.input_rules (5ms)
  ├── auth.ownership_check (10ms) ← cross-resource resume/posting
  ├── db.transaction (50ms)
  │     ├── db.insert_cover_letter (15ms)
  │     └── db.insert_questions (35ms) ← batch
  └── serialization.build_document (5ms)
```

Budget violation detection: if any child span exceeds 2x its allocated budget, emit a `cover_letter.latency.budget_violation` warning metric with the span name.

---

## 3. Connection Pooling Configuration

### 3.1 Pool Parameters

```typescript
// pg Pool configuration for Drizzle
const pool = new Pool({
  // Connection limits
  min: 5,                    // Keep 5 warm connections always
  max: 20,                   // Hard ceiling per process instance
  
  // Timeouts
  idleTimeoutMillis: 30_000,      // Release idle connections after 30s
  connectionTimeoutMillis: 5_000,  // Fail fast if pool exhausted (5s acquire timeout)
  maxLifetimeMillis: 1_800_000,    // Force reconnect every 30 min (credential rotation, failover)
  
  // Statement timeout (prevents runaway queries)
  statement_timeout: 10_000,       // 10s for normal queries
  
  // TLS
  ssl: { rejectUnauthorized: true, ca: RDS_CA_CERT },
});
```

### 3.2 Pool Sizing Rationale

```
Steady state: 50 RPS × 10ms avg query = 0.5 concurrent connections needed
Burst (100 RPS, 200ms slow queries): 100 × 0.2 = 20 concurrent connections
                                                    ↑ matches pool max
```

At 2 instances: total max connections = 40. RDS `db.t4g.medium` supports 83 connections, leaving headroom for monitoring connections and failover scenarios.

### 3.3 Pool Monitoring

| Metric | Measurement | Alert |
|--------|------------|-------|
| `cover_letter.db.pool_active` | Active connections in use | >16 (80%) for 5 min |
| `cover_letter.db.pool_idle` | Idle connections in pool | <2 for 5 min (pool exhaustion risk) |
| `cover_letter.db.pool_waiting` | Requests waiting for connection | >0 for 30s |
| `cover_letter.db.pool_acquire_ms` | Time to acquire connection from pool | P95 >100ms |

### 3.4 Connection Overflow Strategy

When pool is exhausted (all 20 connections in use):
1. New requests queue for up to 5 seconds (acquire timeout)
2. If timeout expires: reject request with 503 `SERVICE_TEMPORARILY_UNAVAILABLE`, `Retry-After: 5`
3. Emit `cover_letter.db.pool_exhausted` counter metric
4. No overflow connections (hard ceiling at max=20 prevents DB overload)

---

## 4. Async Processing Design

### 4.1 SSE Stream Backpressure

```
Bedrock ConverseStream → CareerAiAdapter → CoverLetterService → Observable → NestJS SSE → Client
         (push)              (buffer)          (async gen)        (RxJS)      (HTTP/SSE)    (pull)
```

**Backpressure mechanisms**:

| Point | Mechanism | Configuration |
|-------|-----------|--------------|
| Bedrock → Adapter | AWS SDK stream has built-in TCP backpressure | Default SDK behavior |
| Adapter → Service | Async iterator; pulls one chunk at a time | No buffering beyond current chunk |
| Service → Observable | `from(asyncGenerator)` with natural pull semantics | RxJS subscription-based pull |
| NestJS → Client | Node.js response `write()` with drain event handling | 64 KB buffer per connection (SEC-CLA-NET-05 derivative) |
| Slow client detection | If buffer full, wait for drain event up to 5s | After 5s without drain: close connection, abort upstream |

### 4.2 Stream Resource Limits

| Resource | Limit | Enforcement |
|----------|-------|-------------|
| Max concurrent SSE connections per process | 50 | StreamRegistry count check |
| Max accumulated draft content per stream | 200 KB | Byte counter in accumulator; abort if exceeded |
| Stream idle timeout (no Bedrock activity) | 30s | Timer reset on each chunk; fires abort |
| Total stream duration cap | 60s | Hard timer; emits error event and closes |
| Memory per stream | ~128 KB (64 KB buffer + 64 KB accumulated text) | Bounded by content limits |

### 4.3 Background Job Scheduling

```typescript
@Injectable()
class CoverLetterPurgeScheduler {
  @Cron('0 */6 * * *') // Every 6 hours
  async purgeDrafts(): Promise<void> {
    const startTime = Date.now();
    let totalDeleted = 0;
    
    while (true) {
      // Use dedicated connection (not blocking request pool)
      const deleted = await this.draftRepo.purgeExpiredBatch(1000);
      totalDeleted += deleted;
      
      if (deleted < 1000) break;           // No more rows
      if (Date.now() - startTime > 300_000) { // 5 min safety limit
        logger.warn('Purge job time limit reached', { totalDeleted });
        break;
      }
      
      await sleep(100); // Brief pause between batches
    }
    
    metrics.recordHistogram('cover_letter.purge.duration_ms', Date.now() - startTime);
    metrics.recordCounter('cover_letter.purge.rows_deleted', totalDeleted);
  }
}
```

**Job isolation**: Background jobs use a separate statement timeout (60s vs 10s for request queries). Jobs that exceed 5 minutes emit a warning and abort gracefully (resume on next scheduled run).

### 4.4 Draft Persistence (Post-Stream)

After the AI stream completes successfully, draft persistence is a synchronous INSERT within the stream lifecycle:

```
Stream final chunk received
  → Compute input_hash (SHA-256, <1ms)
  → Compute word_count (<2ms)
  → INSERT INTO cover_letter_ai_drafts (single row, no transaction needed)
  → On INSERT success: yield 'final' SSE event with draft reference
  → On INSERT failure: yield 'error' SSE event (draft lost, user can retry)
```

The INSERT must complete within 500ms of the final Bedrock chunk. If it fails, the stream still reported all deltas to the client — only the persistable draft reference is lost.

---

## 5. Query Optimization Strategy

### 5.1 Index Usage by Operation

| Operation | Query Pattern | Index Used | Expected Cost |
|-----------|--------------|-----------|---------------|
| `list` (default) | `WHERE owner_id = $1 AND status != 'ARCHIVED' ORDER BY updated_at DESC LIMIT 20` | `idx_ucl_owner_status` (filter) + `idx_ucl_owner_updated` (sort) | Index scan, <20ms |
| `get` (document) | `WHERE id = $1 AND owner_id = $2` + `WHERE cover_letter_id = $1 ORDER BY sort_order` | PK lookup + `idx_clq_cover_letter_order` | 2 index scans, <30ms |
| `create` | INSERT with `gen_random_uuid()` | N/A (writes) | Single insert + batch question inserts, <50ms |
| `saveQuestionProgress` | `WHERE id = $1 AND owner_id = $2` (question) + UPDATE | PK lookup + PK update | 2 operations, <30ms |
| `applyGeneratedDraft` | `WHERE draft_id = $1` + `WHERE id = $1 AND revision = $2` | PK lookups | 3 PK lookups + 2 updates, <40ms |
| `purgeDrafts` | `WHERE expires_at < $1 LIMIT 1000` | `idx_clad_expires` (partial) | Index scan, <30ms per batch |

### 5.2 Batch Operations

| Operation | Batch Pattern | Batch Size | Rationale |
|-----------|--------------|-----------|-----------|
| `create` with questions | Multi-row INSERT (single statement) | Up to 50 questions | Drizzle `db.insert().values([...])` — single round-trip |
| `reorderQuestions` | Multi-row UPDATE via CASE expression | Up to 50 questions | Single UPDATE with CASE for sort_order — one round-trip |
| `buildDocument` (questions) | Single SELECT with ORDER BY | Unbounded (max 50 by invariant) | Always fetches all questions for a cover letter |
| Draft purge | DELETE ... LIMIT 1000 | 1000 rows | Prevents long-held row locks |

### 5.3 Pagination Strategy

```sql
-- Offset-based pagination for list endpoint
-- Acceptable at current scale (<10K rows per user)
SELECT cl.*, 
  COUNT(q.id) as question_count,
  COUNT(q.id) FILTER (WHERE q.stage = 'CONFIRMED') as confirmed_count,
  COALESCE(SUM(q.word_count), 0) as total_word_count
FROM user_cover_letters cl
LEFT JOIN cover_letter_questions q ON q.cover_letter_id = cl.id
WHERE cl.owner_id = $1 AND cl.status != 'ARCHIVED'
GROUP BY cl.id
ORDER BY COALESCE(cl.updated_at, cl.created_at) DESC
LIMIT $2 OFFSET $3;
```

**Pagination design decisions**:
- Offset-based (not cursor-based): simpler for the UI; acceptable at <10K rows per user
- Max page size: 50 items (server-enforced ceiling)
- Default page size: 20 items
- Future upgrade trigger: if offset > 1000 causes performance degradation, migrate to keyset pagination

### 5.4 Query Plan Stability

Drizzle generates parameterized queries that PostgreSQL can cache plan for:
- `PREPARE` is used implicitly by the pg driver for repeated queries
- Plan cache persists for connection lifetime (30 min max)
- No dynamic SQL concatenation — all queries use parameter binding
- Statement timeout (10s) prevents any single query from degrading the pool

### 5.5 N+1 Query Prevention

The `buildDocument` function uses exactly 2 queries (not N+1):
1. `SELECT * FROM user_cover_letters WHERE id = $1 AND owner_id = $2` — one cover letter
2. `SELECT * FROM cover_letter_questions WHERE cover_letter_id = $1 ORDER BY sort_order` — all questions

The `list` operation uses 2 queries:
1. Aggregate query with LEFT JOIN (count, sum) + pagination
2. `SELECT COUNT(*) ...` for total count

No lazy loading patterns. No ORM-generated N+1 queries. Drizzle's explicit query builder ensures predictable query count.

---

## 6. Event Loop Protection

### 6.1 CPU-Intensive Operation Bounds

| Operation | Max CPU Time | Enforcement |
|-----------|-------------|-------------|
| Input validation (class-validator) | <5ms | Profiled; no custom validators with O(n^2) patterns |
| SHA-256 hashing (idempotency/input hash) | <1ms for <100KB input | Node.js native `crypto` (C++ binding) |
| Word count (Unicode split) | <2ms for 50KB content | Simple `/\s+/u` regex; no backtracking risk |
| JSON serialization (response) | <5ms | Flat structures; no circular references; no custom toJSON with expensive logic |

### 6.2 Event Loop Lag Monitoring

```typescript
// Monitor event loop delay using perf_hooks
import { monitorEventLoopDelay } from 'perf_hooks';

const h = monitorEventLoopDelay({ resolution: 10 });
h.enable();

// Emit every 10 seconds
setInterval(() => {
  metrics.recordHistogram('cover_letter.event_loop_lag_ms', h.percentile(99) / 1e6);
  h.reset();
}, 10_000);
```

**Alert**: P99 event loop lag > 50ms for 5 minutes triggers investigation (potential CPU starvation from unbound computation or synchronous I/O).

---

## 7. Performance Testing Acceptance Matrix

| Test Scenario | Load Profile | Pass Criteria | Measurement |
|---------------|-------------|---------------|-------------|
| Steady-state CRUD | 50 RPS, 30 min | All P95 < budgets in Section 2; pool < 80%; <1% 5xx | k6/Artillery against staging |
| Burst CRUD | 100 RPS, 10s burst every 2 min | No request > 1s; recovery to P95 < budget within 30s | k6 with burst pattern |
| Concurrent AI streams | 20 streams, 10 min | TTFT P95 < 3s; no hangs; all terminate cleanly | Custom stream load generator |
| Mixed workload (NFR-PERF-001) | 100 sessions, 30 min | P95 < 500ms non-streaming; <1% 5xx | Full load profile with AI + CRUD |
| Background purge under load | 50 RPS + purge triggered | CRUD P95 degradation < 10% during purge | Concurrent load + purge |
| Cold start | 0 → 50 RPS step | First request < 2s (includes pool warm-up); stable within 5s | Timing from process start |
