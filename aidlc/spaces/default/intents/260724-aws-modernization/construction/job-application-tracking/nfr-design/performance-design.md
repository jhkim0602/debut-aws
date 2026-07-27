# Performance Design — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-requirements/performance-requirements.md` | Latency budgets (Section 1), throughput targets (Section 2), caching requirements (Section 3), resource bounds (Section 4), async processing (Section 5) |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | pg.Pool size 20, statement timeout 5s, ECS 0.5 vCPU/1GB, Node.js 22 |
| `construction/job-application-tracking/functional-design/domain-entities.md` | Index strategy, GIN full-text, JSONB TOAST, table sizes |
| `construction/job-application-tracking/functional-design/business-logic-model.md` | Query patterns, CAS pattern, cursor pagination |

---

## 1. Caching Architecture

### 1.1 Caching Decision Summary

| Layer | Cache | Rationale |
|---|---|---|
| Application (Redis/ElastiCache) | NOT USED | At < 100K rows with proper indexes and < 100 RPS, PostgreSQL buffer cache is sufficient. Cache invalidation complexity (user-specific data with real-time updates) outweighs benefit. |
| JWKS keys (in-memory) | USED | 5-minute TTL LRU cache via jwks-rsa library. Read-only, small footprint (10 keys max). Avoids per-request HTTPS call to identity provider. |
| PostgreSQL shared_buffers | RELIED UPON | RDS default 256MB for db.t4g.medium. Hot working set (~50MB) fits entirely in buffer cache. Target: > 95% cache hit ratio. |
| Prepared statements | USED | pg driver `prepareStatements: true`. Avoids re-parsing identical query shapes. ~10% latency reduction on repeated patterns. |
| Connection keep-alive | USED | ALB and Node.js HTTP agent keep-alive enabled. Eliminates TCP/TLS handshake per request. |

### 1.2 JWKS Cache Configuration

```typescript
const jwksClient = jwksRsa({
  jwksUri: process.env.JWKS_URI,
  cache: true,
  cacheMaxEntries: 10,
  cacheMaxAge: 300_000,  // 5 minutes
  rateLimit: true,
  jwksRequestsPerMinute: 10,
});
```

**Invalidation**: Automatic on `kid` not found (key rotation). No manual purge needed. Cache miss triggers synchronous HTTPS fetch to JWKS endpoint (~50-100ms).

### 1.3 Database Buffer Cache Monitoring

| Metric | Target | Alert | Action |
|---|---|---|---|
| `heap_blks_hit / (heap_blks_hit + heap_blks_read)` | > 95% | < 90% for 10 min | Investigate query patterns or instance upgrade |
| `pg_stat_user_tables.seq_scan` | 0 for user-scoped queries | Any seq_scan on job_postings | Missing index or bad query plan |

### 1.4 Why No ElastiCache/Redis

1. Data is user-specific: cache key would be `user:{userId}:postings:{filters}` — combinatorial explosion of cache keys
2. Real-time consistency required: any write invalidates the user's list view; invalidation on every write defeats caching purpose
3. Cost vs benefit: ElastiCache adds ~$13/month (cache.t4g.micro) + operational complexity for negligible latency improvement when DB queries already hit buffer cache at < 15ms
4. PostgreSQL at this scale (< 100K rows, proper indexes) delivers P50 < 15ms for single-row lookups — no cache layer can meaningfully improve this

---

## 2. Latency Budgets and Measurement Strategy

### 2.1 Per-Operation Latency Budget Breakdown

| Operation | Auth (ms) | Validation (ms) | Service Logic (ms) | DB Query (ms) | S3 (ms) | Serialization (ms) | Total P50 Target |
|---|---|---|---|---|---|---|---|
| GET /postings/:id | 5 | 1 | 2 | 5 | 0 | 2 | 15ms |
| GET /postings (list) | 5 | 2 | 3 | 15 | 0 | 5 | 30ms |
| GET /postings?search=... | 5 | 2 | 3 | 35 | 0 | 5 | 50ms |
| POST /postings (create) | 5 | 3 | 5 | 10 | 0 | 2 | 25ms |
| PATCH /postings/:id | 5 | 3 | 5 | 10 | 0 | 2 | 25ms |
| POST /postings/:id/attachments | 5 | 2 | 10 | 10 | 20 | 3 | 50ms |
| POST /postings/import | 5 | 2 | 5 | 8 | 0 | 2 | 22ms (returns 202) |

### 2.2 Measurement Implementation

```typescript
// OpenTelemetry span instrumentation per operation
@UseInterceptors(LatencyTracingInterceptor)
@Controller('api/v1/postings')
export class JobPostingController {
  // Each endpoint is automatically traced with:
  // - span name: "HTTP {method} {route}"
  // - attributes: operation, userId (hashed), statusCode
  // - child spans: db.query, s3.operation, auth.validate
}
```

**Metrics emission to CloudWatch**:

| Metric | Namespace | Dimensions | Statistic |
|---|---|---|---|
| `api.latency` | `platform-api/job-tracking` | `operation`, `statusCode` | P50, P95, P99 |
| `db.query.duration` | `platform-api/job-tracking` | `queryType` (select/insert/update/delete) | P50, P95, P99 |
| `db.pool.active` | `platform-api/job-tracking` | None | Average, Max |
| `db.pool.waiting` | `platform-api/job-tracking` | None | Sum |

### 2.3 Latency Alerting Thresholds

| Alert | Condition | Severity | Action |
|---|---|---|---|
| P95 approaching SLO | API P95 > 400ms for 5 minutes | Warning | Scale out + investigate |
| P99 breach | API P99 > 800ms for 3 minutes | Critical | Page on-call |
| DB query slow | Single query > 3000ms | Warning | Log full query plan; check for missing index |
| Auth overhead spike | JWT validation > 100ms P95 | Warning | Check JWKS endpoint availability |

---

## 3. Connection Pooling Configuration

### 3.1 PostgreSQL Connection Pool (pg.Pool)

```typescript
const poolConfig: PoolConfig = {
  host: process.env.DB_HOST,
  port: 5432,
  database: process.env.DB_NAME,
  user: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  ssl: { rejectUnauthorized: true, ca: RDS_CA_BUNDLE },

  // Pool sizing
  max: 20,                    // 20 connections per ECS task
  min: 5,                     // Keep 5 idle connections warm
  idleTimeoutMillis: 10_000,  // Close idle connections after 10s
  connectionTimeoutMillis: 3_000,  // Fail fast if pool exhausted

  // Query safety
  statement_timeout: '5000',  // 5s per statement (SET on connect)
  idle_in_transaction_session_timeout: '10000',  // 10s max TX idle

  // Connection validation
  allowExitOnIdle: false,     // Keep pool alive for task lifetime
};
```

### 3.2 Pool Sizing Rationale

| Parameter | Value | Calculation |
|---|---|---|
| Max per task | 20 | At 12 RPS/task with avg 10ms query = 0.12 concurrent queries; 20 provides 166x headroom for burst and slow queries |
| Total max (8 tasks) | 160 | RDS db.t4g.medium supports 200 connections; leaves 40 for maintenance/monitoring |
| Acquire timeout | 3000ms | If all 20 connections busy for 3s, the request is likely already degraded; fail fast with 503 |

### 3.3 Pool Health Monitoring

```typescript
// Emitted every 15 seconds as CloudWatch custom metric
const poolStats = {
  totalCount: pool.totalCount,     // Total connections created
  idleCount: pool.idleCount,       // Available connections
  waitingCount: pool.waitingCount, // Requests waiting for connection
  activeCount: pool.totalCount - pool.idleCount,
};

// Alert: waitingCount > 0 for 60 seconds -> pool exhaustion imminent
// Alert: activeCount / max > 0.8 for 5 minutes -> scale out trigger
```

### 3.4 HTTP Keep-Alive (Outbound)

```typescript
import { Agent } from 'node:http';

const httpAgent = new Agent({
  keepAlive: true,
  maxSockets: 10,        // Per host (JWKS, OTel collector)
  maxFreeSockets: 5,
  timeout: 5_000,
  freeSocketTimeout: 5_000,
});
```

---

## 4. Async Processing Design

### 4.1 URL Import Flow (SQS-Based)

```
Client                platform-api              SQS                    job-control worker
  |                       |                      |                          |
  |-- POST /import ------>|                      |                          |
  |                       |-- validate URL       |                          |
  |                       |-- BEGIN TX           |                          |
  |                       |   INSERT job record  |                          |
  |                       |   INSERT outbox msg  |                          |
  |                       |-- COMMIT TX          |                          |
  |<-- 202 { jobId } ----|                      |                          |
  |                       |                      |                          |
  |                       |-- outbox relay ----->|                          |
  |                       |                      |-- deliver message ------>|
  |                       |                      |                          |-- fetch URL
  |                       |                      |                          |-- parse HTML
  |                       |                      |                          |-- extract fields
  |                       |<-- createDraftFromWorkerResult ----------------|
  |                       |                      |                          |
  |-- GET /import/:id/status -->|               |                          |
  |<-- 200 { COMPLETED, postingId } --|         |                          |
```

**Latency contracts**:
- `POST /import` response: < 100ms P95 (just validation + TX + queue submit)
- Async result availability: < 60s P99 (URL fetch + parse + callback)
- Client polling interval: 3 seconds recommended

### 4.2 Background Job Design

| Job | Implementation | Concurrency | Back-Pressure |
|---|---|---|---|
| Draft expiration (hourly) | EventBridge -> ECS RunTask (same task def, different command) | 1 concurrent | Single invocation; if previous still running, skip |
| Rejected draft cleanup (daily) | EventBridge -> ECS RunTask | 1 concurrent | Batch 100 at a time with 1s pause between batches |
| Folder count reconciliation (6h) | EventBridge -> ECS RunTask | 1 concurrent | Single pass; < 5000 folders max |
| S3 orphan cleanup (weekly) | EventBridge -> ECS RunTask | 1 concurrent | Paginated S3 listing (1000/page); async delete |

### 4.3 Back-Pressure Mechanisms

| Mechanism | Configuration | Effect |
|---|---|---|
| SQS visibility timeout | 120s for import messages | Dead consumer's message reappears for retry |
| Max receive count | 3 before DLQ | Prevents infinite retry on poison messages |
| API rate limit | 100 req/user/min (WAF + app) | Prevents queue flooding by single user |
| Connection pool acquire timeout | 3000ms | Fast-fails under sustained load instead of queuing |
| Express body-parser limit | 256 KB | Rejects oversized payloads before parsing |
| Pagination max | 100 items/page | Prevents unbounded result sets |

---

## 5. Query Optimization Strategy

### 5.1 Index Usage by Operation

| Operation | Primary Index Used | Expected Plan |
|---|---|---|
| GET /postings/:id | `idx_job_postings_user_id` (user_id) + PK | Index Scan on PK, Filter on user_id |
| GET /postings (by status) | `idx_job_postings_user_status` | Index Scan; no seq scan |
| GET /postings (by folder) | `idx_job_postings_user_folder` (partial) | Index Scan on partial index |
| GET /postings (bookmarked) | `idx_job_postings_user_bookmarked` (partial) | Index Only Scan |
| GET /postings?search=... | `idx_job_postings_fts` (GIN) | Bitmap Index Scan on GIN + user_id filter |
| GET /postings (by created_at) | `idx_job_postings_user_created` | Index Scan (descending) |
| Cursor pagination | Sort index + posting_id tie-breaker | Index Scan with row comparison |

### 5.2 Query Plan Verification

```typescript
// Integration test: verify all queries use index scans
describe('Query Plan Verification', () => {
  it('list postings never seq scans job_postings', async () => {
    const plan = await db.execute(sql`
      EXPLAIN (FORMAT JSON) SELECT ... FROM job_tracking.job_postings
      WHERE user_id = ${testUserId}
      ORDER BY created_at DESC LIMIT 20
    `);
    const planText = JSON.stringify(plan);
    expect(planText).not.toContain('Seq Scan');
    expect(planText).toContain('Index Scan');
  });
});
```

### 5.3 Batch Size and Pagination Configuration

| Parameter | Value | Enforcement |
|---|---|---|
| Default page size | 20 items | Application default |
| Maximum page size | 100 items | class-validator `@Max(100)` on `limit` param |
| Cursor encoding | Base64 of `{sortValue}:{postingId}` | Opaque to client; includes tie-breaker |
| Count query caching | Per-user total count, refreshed every 5s | Avoids COUNT(*) on every list request |
| Batch cleanup size | 100 records per iteration | Background jobs process in batches to limit TX size |

### 5.4 Full-Text Search Optimization

```sql
-- GIN index definition (generated tsvector)
CREATE INDEX idx_job_postings_fts ON job_tracking.job_postings
USING GIN (
  (to_tsvector('simple',
    coalesce(company_name, '') || ' ' ||
    coalesce(job_title, '') || ' ' ||
    coalesce(notes, '')
  ))
) WHERE user_id IS NOT NULL;
```

- Uses `simple` configuration (no stemming) for predictable exact-prefix matching
- Scoped to user_id first (B-tree), then GIN for text match
- Search query max 200 chars to prevent expensive tsquery generation
- Statement timeout (5s) kills runaway searches

### 5.5 JSONB Access Optimization

| Column | Access Pattern | Optimization |
|---|---|---|
| `status_history` | Append on write; full read for history view | JSONB append operator `||`; no partial read needed |
| `import_draft_data` | Full read on confirm; null after confirm | TOAST compression handles the ~20KB payload; no index needed on JSONB content |
| `tags` | Array overlap (`&&`) for filtering | GIN index on tags array (future, if tag filtering becomes hot path) |

---

## 6. Performance Testing Gate

### 6.1 Load Test Profile

```yaml
# k6 or Artillery test configuration
scenarios:
  ramp_up:
    executor: ramping-vus
    startVUs: 0
    stages:
      - duration: 5m
        target: 100  # 100 concurrent users
    gracefulRampDown: 30s

  steady_state:
    executor: constant-vus
    vus: 100
    duration: 30m

  operation_mix:
    list_search: 55%
    single_read: 20%
    writes: 15%
    attachment_calendar: 7%
    import_draft: 3%
```

### 6.2 Pass/Fail Criteria

| Criterion | Threshold | Measurement |
|---|---|---|
| P50 latency (all endpoints) | Per-operation target (Section 2.1) | X-Ray percentile |
| P95 latency (all endpoints) | < 500ms (NFR-PERF-002) | X-Ray percentile |
| P99 latency (all endpoints) | Per-operation target (Section 2.1) | X-Ray percentile |
| Error rate (5xx) | < 1% | ALB target group metrics |
| Data loss/corruption | 0 | Post-test data integrity check |
| OOM events | 0 | CloudWatch container insights |
| Connection pool exhaustion | 0 waiting requests > 3s | Custom metric |
| Event loop lag | < 100ms P95 | Custom metric |
