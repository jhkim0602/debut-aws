# Performance Design — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-requirements/performance-requirements.md` §1 (latency budgets), §2 (throughput), §3 (caching), §4 (resource bounds), §5 (async processing)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §3.1 (pg pool), §3.3 (Redis), §4.1 (ECS Fargate 0.5vCPU/1GB)
- Consumes: `construction/platform-core/functional-design/business-logic-model.md` §2 (request pipeline), §3.1 (JWKS cache)
- Consumes: `construction/platform-core/functional-design/domain-entities.md` §2-6 (all table indexes)

---

## 1. Caching Architecture

### 1.1 Cache Tier Summary

| Tier | Technology | Scope | TTL | Invalidation |
|---|---|---|---|---|
| L1: In-process | `Map<kid, RsaPublicKey>` | JWKS keys per ECS task | 3600s | Time-based only; single-flight refresh |
| L2: Shared | Redis (ElastiCache Serverless) | Identity mapping (cross-task) | 300s | Eager eviction on status change + TTL fallback |
| L3: Edge | CloudFront | Content catalog, public profiles | 60-600s | `s-maxage` header; manual invalidation on rare content update |
| None | — | Community feed, notifications, squad data | — | Real-time mutation frequency makes caching counterproductive |

### 1.2 L1 — JWKS Key Cache (In-Process)

**Why in-process**: Sub-microsecond lookup; keys are immutable after fetch; identical across all tasks (deterministic); no cross-task coordination needed.

```
Request with JWT (kid: "abc123")
  │
  ├─ Cache HIT (kid in Map AND not expired)
  │    └─ Return cached RsaPublicKey → 0.001ms
  │
  └─ Cache MISS (kid unknown OR TTL expired)
       └─ Single-flight fetch from Cognito JWKS endpoint
            ├─ Success: update Map, set lastRefresh = now()
            │    └─ Return key → ~100-300ms (network)
            └─ Failure: serve stale if grace period active
                 └─ Return stale key → 0.001ms
```

**Memory footprint**: ~500 bytes per key x max 10 keys = ~5KB total. Negligible.

**Proactive refresh**: Background interval at 50 minutes (before 60-minute TTL) triggers a non-blocking refresh to avoid cold-miss latency on the first request after TTL expiry.

### 1.3 L2 — Identity Mapping Cache (Redis)

**Why Redis**: Cross-task shared state (rate limiting + identity mapping); sub-millisecond network latency within VPC; TTL-based automatic expiry; atomic operations for counters.

**Cache-aside pattern**:

```
Auth pipeline resolves cognito_sub
  │
  ├─ Redis GET identity:{cognito_sub}
  │    ├─ HIT: deserialize JSON → {userId, status, roles} → 3ms p50
  │    └─ MISS: PostgreSQL SELECT + INSERT ON CONFLICT
  │              │
  │              ├─ Redis SET identity:{cognito_sub} EX 300
  │              └─ Return UserIdentity → 15ms p50
  │
  └─ Redis UNAVAILABLE (circuit breaker OPEN)
       └─ PostgreSQL direct lookup every time → 40ms p50 (degraded)
```

**Eager invalidation**:
- Admin suspends/deletes user → `IdentityModule.changeStatus()` calls `redis.del(identity:{cognito_sub})`
- Next request for that user hits PostgreSQL, gets updated status, fails at status gate
- Worst case staleness: 1 second (Redis DEL propagation within cluster)

**Cache serialization**:
```typescript
// Stored as JSON string; ~150 bytes per entry
interface IdentityCacheEntry {
  userId: string;    // Internal UUID
  status: 'ACTIVE' | 'SUSPENDED' | 'DELETED';
  roles: string[];   // ['USER'] or ['USER', 'ADMIN']
  cachedAt: number;  // Unix ms for debugging stale entries
}
```

### 1.4 L3 — HTTP Response Caching (CloudFront/ALB)

| Endpoint Pattern | Cache-Control Header | Rationale |
|---|---|---|
| `GET /api/v1/content-items*` | `public, max-age=300, s-maxage=600` | Read-only catalog; refreshed daily by crawler; CloudFront caches 10min |
| `GET /api/v1/profiles/:id` (public visibility) | `public, max-age=60, s-maxage=300` | Public profiles change infrequently; 1min client, 5min CDN |
| `GET /health*` | `no-cache, no-store` | Always fresh for health checks |
| All authenticated user-specific endpoints | `private, no-store` | Per-user data; intermediary caching forbidden |

### 1.5 Decisions NOT to Cache

| Data | Reason | Alternative |
|---|---|---|
| Community feed | Personalized (like state per user), frequently mutated, cursor-paginated | Efficient partial indexes (`WHERE status = 'PUBLISHED'`) |
| Notifications | Per-user, high mutation rate (mark-read), cursor-paginated | Partial index `notifications_recipient_unread_idx` |
| Squad data | Low volume (< 5000 rows), simple B-tree index lookups | Direct PostgreSQL query (< 20ms) |

---

## 2. Latency Budget Enforcement

### 2.1 Per-Operation Measurement Strategy

Each operation budget is measured via OpenTelemetry custom spans:

```typescript
// Example: profile CRUD operation span
const span = tracer.startSpan('profile.getCurrent', {
  attributes: { 'operation.budget_ms': 120 },  // p99 target
});
// ... operation ...
span.setAttribute('operation.actual_ms', elapsed);
span.end();
```

CloudWatch Metrics derived from OTLP export:

| Metric Name | Dimensions | Alarm Threshold |
|---|---|---|
| `api.latency.p50` | operation, method | Informational |
| `api.latency.p95` | operation, method | > budget x 1.5 for 5 consecutive minutes |
| `api.latency.p99` | operation, method | > budget x 2.0 for 3 consecutive minutes |
| `auth.pipeline.duration` | cache_hit (bool) | p95 > 50ms (cache hit path) |

### 2.2 Budget Breakdown per Critical Path

**Auth + Profile Read (target: p99 <= 120ms)**:

| Step | Budget | Measurement |
|---|---|---|
| Token extraction | 0.1ms | Negligible; string operation |
| JWKS cache lookup + RS256 verify | 5ms (cached) | `auth.jwt_verify` span |
| Redis identity cache GET | 3ms | `auth.identity_cache` span |
| Status check | 0.1ms | In-memory comparison |
| PostgreSQL profile SELECT | 15ms | `db.query` span |
| Serialization + response | 2ms | `response.serialize` span |
| **Total (cache-hit path)** | **~25ms** | Well within 120ms p99 |

**Community Feed List (target: p99 <= 200ms)**:

| Step | Budget | Measurement |
|---|---|---|
| Auth pipeline (cache hit) | 10ms | `auth.pipeline` span |
| PostgreSQL paginated query (partial index) | 60ms | `db.query` span |
| Result serialization (max 50 items) | 10ms | `response.serialize` span |
| **Total** | **~80ms** | Well within 200ms p99 |

### 2.3 Event Loop Monitoring

```typescript
// perf_hooks event loop delay monitoring
import { monitorEventLoopDelay } from 'node:perf_hooks';

const histogram = monitorEventLoopDelay({ resolution: 20 });
histogram.enable();

// Every 5 seconds, emit to CloudWatch
setInterval(() => {
  const p99 = histogram.percentile(99) / 1e6; // ns → ms
  if (p99 > 100) {
    logger.warn('Event loop lag exceeds threshold', { lagMs: p99 });
    metrics.emit('eventloop.lag.p99', p99);
  }
  histogram.reset();
}, 5000);
```

Alarm: `eventloop.lag.p99 > 100ms sustained 30s` → triggers scale-out signal.

---

## 3. Connection Pooling Configuration

### 3.1 PostgreSQL Connection Pool (`pg`)

```typescript
const poolConfig: PoolConfig = {
  min: 5,                    // Keep 5 warm connections
  max: 20,                   // Hard ceiling per task (80 total at 4 tasks)
  idleTimeoutMillis: 30_000, // Close idle connections after 30s
  connectionTimeoutMillis: 3_000, // Fail-fast if pool exhausted
  statement_timeout: '5000', // Kill queries running > 5s
  query_timeout: 5_000,      // Client-side query timeout
  ssl: {
    rejectUnauthorized: true,
    ca: rdsCACertificate,
  },
};
```

**Pool monitoring**:
- Custom metric: `pg.pool.total` (total connections), `pg.pool.idle` (idle), `pg.pool.waiting` (queued acquires)
- Alarm: `pg.pool.waiting > 5 for 60s` → possible pool exhaustion; scale-out or investigate slow queries

**Overflow strategy**:
1. When `max` reached, new requests queue for up to `connectionTimeoutMillis` (3s)
2. After 3s, throw `PoolAcquireTimeoutError` → caught by circuit breaker counter
3. 5 timeouts in 60s → circuit breaker OPEN → 503 fast-fail

### 3.2 Redis Connection Pool (`ioredis`)

```typescript
const redisConfig: RedisOptions = {
  host: elasticacheEndpoint,
  port: 6379,
  password: redisAuthToken,
  tls: { rejectUnauthorized: true },
  maxRetriesPerRequest: 2,
  connectTimeout: 2_000,
  commandTimeout: 1_000,
  enableReadyCheck: true,
  lazyConnect: false,        // Connect eagerly for health check
  retryStrategy: (times) => Math.min(times * 100, 30_000), // Exponential up to 30s
  reconnectOnError: (err) => err.message.includes('READONLY'), // Handle failover
};
```

**Connection count**: Single connection per ioredis instance; multiplexed via Redis protocol pipelining. One instance per ECS task (not pooled in the traditional sense).

### 3.3 HTTP Connection Pool (JWKS Fetch)

```typescript
// Node.js native fetch with keep-alive agent
const jwksAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 5,        // Max 5 concurrent JWKS fetches (single-flight means typically 1)
  keepAliveMsecs: 30_000,
  timeout: 3_000,       // 3s connect timeout
});
```

---

## 4. Async Processing Design

### 4.1 Transactional Outbox Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                      ECS Task (platform-core)                       │
│                                                                     │
│  ┌──────────────────┐    ┌─────────────────────────────────────┐   │
│  │  Business Write   │    │      OutboxRelayService              │   │
│  │  (same TX as      │    │  (NestJS @Cron or setInterval)       │   │
│  │   outbox insert)  │    │                                      │   │
│  │                   │    │  poll(): every 1000ms                 │   │
│  │  INSERT post +    │    │    SELECT * FROM outbox               │   │
│  │  INSERT outbox    │    │    WHERE status = 'PENDING'           │   │
│  │  → COMMIT         │    │    ORDER BY created_at ASC            │   │
│  │                   │    │    LIMIT 50                           │   │
│  └──────────────────┘    │                                      │   │
│                           │  For each batch:                      │   │
│                           │    SQS.SendMessageBatch(10)           │   │
│                           │    UPDATE outbox SET status='SENT'    │   │
│                           │                                      │   │
│                           │  On failure:                          │   │
│                           │    Retry 3x (200/400/800ms backoff)   │   │
│                           │    Mark status='FAILED' after exhaust │   │
│                           └─────────────────────────────────────┘   │
│                                                                     │
└────────────────────────────────────────────────────────────────────┘
         │
         │ SQS SendMessageBatch
         v
┌────────────────────────────────────────┐
│  SQS: platform-core-events             │
│  (Standard Queue, 14-day retention)    │
│                                        │
│  → DLQ after 3 receive failures        │
└────────────────────────────────────────┘
```

### 4.2 Backpressure Mechanisms

| Signal | Threshold | Response |
|---|---|---|
| Outbox table unpublished rows | > 1000 | CloudWatch alarm; relay may be stuck or SQS down |
| In-memory message buffer | > 50 per task | Pause accepting new outbox entries until flush |
| SQS circuit breaker OPEN | 3 batch failures / 60s | Relay paused; outbox accumulates in PostgreSQL (durable) |
| Event loop lag > 100ms | Measured via perf_hooks | Skip outbox poll this cycle; prioritize request serving |

### 4.3 Background Tasks (In-Process)

| Task | Interval | Implementation | Non-Blocking Guarantee |
|---|---|---|---|
| Counter reconciliation | 3600s (hourly) | NestJS `@Cron('0 * * * *')` → batch UPDATE | Statement timeout 60s; runs in separate connection |
| Notification expiry cleanup | 86400s (daily) | NestJS `@Cron('0 3 * * *')` → DELETE WHERE expires_at < now() - 7d | Batch of 1000; loop until done |
| JWKS proactive refresh | 3000s (50min) | `setInterval` → non-blocking fetch | Single-flight; no request blocked |
| Outbox relay | 1000ms | `setInterval` → poll + batch send | Async; does not block event loop |

---

## 5. Query Optimization Strategy

### 5.1 Index Usage by Critical Query

| Query | Index Used | Scan Type | Expected Rows |
|---|---|---|---|
| Feed: published posts by date | `community_posts_feed_idx` | Index Scan (Backward) | <= 50 (LIMIT) |
| Profile by user_id | `user_profiles_user_id_key` | Index Scan (UNIQUE) | 0 or 1 |
| Identity by cognito_sub | `users_cognito_sub_key` | Index Scan (UNIQUE) | 0 or 1 |
| Unread notifications | `notifications_recipient_unread_idx` | Index Scan (partial) | <= 50 |
| Like existence check | `community_post_likes_pkey` | Index Scan (PK) | 0 or 1 |
| Skills search (@> containment) | `user_profiles_skills_gin` | Bitmap Index Scan | Variable |
| Content by type + date | `content_items_type_published_idx` | Index Scan | <= 50 |

### 5.2 Pagination Strategy

All list endpoints use cursor-based pagination (no OFFSET):

```sql
-- Feed query with cursor
SELECT id, author_id, content, created_at, ...
FROM community_posts
WHERE status = 'PUBLISHED'
  AND created_at < $cursor     -- cursor = last item's created_at
ORDER BY created_at DESC
LIMIT 50;
```

**Benefits**: O(log n) regardless of page depth; no skipped/duplicated rows on concurrent inserts.

### 5.3 Batch Operations

| Operation | Batch Size | SQL Pattern |
|---|---|---|
| Notification mark-read | Up to 50 IDs | `UPDATE notifications SET is_read = true, read_at = now() WHERE id = ANY($1) AND recipient_id = $2` |
| Outbox relay fetch | 50 rows | `SELECT ... LIMIT 50 FOR UPDATE SKIP LOCKED` |
| Counter reconciliation | 100 posts per batch | `UPDATE community_posts SET like_count = (SELECT COUNT(*) FROM community_post_likes WHERE post_id = posts.id)` |
| Expired notification cleanup | 1000 rows per DELETE | `DELETE FROM notifications WHERE expires_at < now() - interval '7 days' AND id IN (SELECT id ... LIMIT 1000)` |

### 5.4 Prepared Statements

Drizzle ORM generates parameterized queries that PostgreSQL automatically prepares after repeated execution (via the `pg` driver's extended query protocol). No explicit `PREPARE` needed — the driver handles this transparently.

**Statement timeout**: All queries have a 5-second hard timeout via pool configuration. Queries exceeding this are killed server-side, preventing connection starvation from runaway queries.
