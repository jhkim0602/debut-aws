# Performance Design — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Performance Requirements | `construction/resume-document/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |
| Business Logic Model | `construction/resume-document/functional-design/business-logic-model.md` |
| Domain Entities | `construction/resume-document/functional-design/domain-entities.md` |

---

## 1. Caching Architecture

### 1.1 Cache Tier Design

| Cache | Type | Technology | Scope | Eviction |
|---|---|---|---|---|
| JWKS Signing Keys | Remote key cache | `jwks-rsa` in-memory (per-instance) | All instances independently | TTL 10 min; refresh-on-failure for key rotation |
| Resume Count (per user) | Application cache | `Map<string, {count, expiresAt}>` (per-instance) | Per-instance, per-user | TTL 60s; invalidate on create/delete/import within same instance |
| Active Resume ID (per user) | Application cache | `Map<string, {resumeId, expiresAt}>` (per-instance) | Per-instance, per-user | TTL 30s; invalidate on setActive/archive within same instance |
| PostgreSQL shared_buffers | Database page cache | RDS-managed (25% RAM = 1 GB) | Shared across all connections | LRU managed by PostgreSQL |

### 1.2 Cache Implementation Details

**JWKS Cache (Critical Path)**:
```typescript
// jwks-rsa configuration in JwtStrategy
const jwksClient = jwksRsa({
  jwksUri: `https://cognito-idp.${region}.amazonaws.com/${poolId}/.well-known/jwks.json`,
  cache: true,
  cacheMaxAge: 600_000, // 10 minutes
  rateLimit: true,
  jwksRequestsPerMinute: 10,
});
```

**Resume Count Cache**:
```typescript
// In-memory LRU with TTL; max 1000 entries (bounded memory)
// Key: userId → Value: { count: number, expiresAt: number }
// Invalidation: on this instance's create/delete/import, set entry.count += 1 or -= 1
// Stale tolerance: up to 60s stale; worst case allows 51st resume (caught by DB unique constraint or app re-check)
```

**Active Resume ID Cache**:
```typescript
// Key: userId → Value: { resumeId: string | null, expiresAt: number }
// Used by: "get my active resume" shortcut endpoint
// Stale tolerance: 30s; eventual consistency acceptable for UI display
```

### 1.3 No External Cache Layer (Rationale)

| Factor | Assessment |
|---|---|
| Current load | 100 concurrent users, 70 RPS reads, 10-15ms DB queries |
| DB capacity | 10 connections/task x 100 RPS = fully within pool capacity |
| Operational complexity | ElastiCache adds: VPC endpoint, failover, cost, invalidation logic |
| Decision | NOT adding Redis/ElastiCache. DB performance is sufficient. Revisit at 500+ concurrent users (NFR-PERF-004). |

### 1.4 HTTP Cache Headers

| Endpoint Pattern | Cache-Control | Rationale |
|---|---|---|
| All `/api/resumes/*` | `private, no-store` | Personal data; must not be cached by intermediaries |
| `/health/*` | `no-cache` | Always fresh for monitoring |
| Static assets (N/A for API) | N/A | resume-document is API-only |

### 1.5 Cache Invalidation Triggers

| Event | Caches Invalidated | Method |
|---|---|---|
| `resume.created` | Resume count (local) | Increment cached count or evict |
| `resume.deleted` | Resume count (local) | Decrement cached count or evict |
| `resume.activated` | Active resume ID (local) | Update cached value |
| `resume.archived` (swap) | Active resume ID (local) | Update cached value |
| JWKS key rotation | JWKS cache | Auto-refresh on validation failure |

---

## 2. Latency Budget Allocation

### 2.1 Request Lifecycle Breakdown (Target: P95 within budget)

```
Client Request → ALB (1-3ms) → NestJS Pipeline → Response
                                     │
                                     ├─ Guard chain (JWT validation): 1-3ms (cache hit)
                                     ├─ ValidationPipe (DTO): 1-2ms
                                     ├─ Service logic: 1-5ms
                                     ├─ DB query(s): 5-30ms (depending on operation)
                                     ├─ Snapshot write (if mutation): 5-15ms
                                     └─ Response serialization: 1-2ms
```

### 2.2 Per-Operation Latency Budget Decomposition

| Operation | Guard | Validation | Service | DB Read | DB Write | Snapshot | Total P95 Budget |
|---|---|---|---|---|---|---|---|
| GET list | 2ms | 1ms | 2ms | 25ms (index scan) | — | — | 80ms |
| GET single | 2ms | 1ms | 2ms | 10ms (PK lookup) | — | — | 40ms |
| POST create | 2ms | 3ms | 5ms | 5ms (count check) | 15ms (insert) | 15ms | 100ms |
| PATCH update | 2ms | 3ms | 5ms | 10ms (load+CAS) | 15ms (conditional) | 15ms | 120ms |
| POST setActive | 2ms | 1ms | 5ms | 10ms (load) | 40ms (serializable txn) | 20ms | 130ms |
| DELETE remove | 2ms | 1ms | 2ms | 10ms (load) | 15ms (cascade) | — | 70ms |
| POST export dispatch | 2ms | 2ms | 10ms | 10ms (load) | 30ms (lock+job+record) | — | 200ms |
| POST linkTarget | 2ms | 2ms | 5ms | 10ms (load) | 15ms (update) | — | 120ms |

### 2.3 Measurement Strategy

| Metric | Collection Point | Tool | Alert Threshold |
|---|---|---|---|
| P50/P95/P99 per endpoint | ALB access logs + OTel histogram | CloudWatch Metrics Insights | P99 > hard ceiling for 5 min |
| DB query duration | OTel span on Drizzle queries | X-Ray subsegment | Single query > 100ms |
| Guard chain duration | OTel span on auth pipeline | X-Ray subsegment | > 50ms (JWKS cache miss) |
| End-to-end latency | ALB TargetResponseTime | CloudWatch alarm | P99 > 500ms for 5 min |

---

## 3. Connection Pooling Configuration

### 3.1 Pool Parameters (per ECS Task)

| Parameter | Value | Rationale |
|---|---|---|
| `max` (pool size) | 10 | 100 RPS / 10ms avg query = 10 connections at full utilization |
| `min` | 2 | Keep warm connections for burst response |
| `idleTimeoutMillis` | 30000 (30s) | Release idle connections during low traffic |
| `connectionTimeoutMillis` | 3000 (3s) | Fail fast if pool exhausted; triggers 503 |
| `maxLifetimeMillis` | 1800000 (30 min) | Rotate connections for secret rotation and failover |
| `statementTimeout` | 5000 (5s) | Kill runaway queries; prevent connection starvation |
| `ssl` | `{ rejectUnauthorized: true, ca: RDS_CA_BUNDLE }` | Enforce TLS verify-full |

### 3.2 Pool Overflow Strategy

```
Request arrives → Attempt pool.acquire()
                       │
                       ├─ Connection available: proceed (< 1ms)
                       ├─ Pool at max, wait in queue:
                       │     ├─ Queue depth > 20: reject immediately (503 Service Busy)
                       │     └─ Wait up to 3000ms for connection release
                       └─ Timeout after 3000ms: reject (503 Service Busy)
```

### 3.3 Connection Pool Monitoring

| Metric | Namespace | Emission Rate | Alert |
|---|---|---|---|
| `db.pool.active` | AWSDebut/ResumeDocument | Every 10s | > 8 (80%) for 2 min → scale trigger |
| `db.pool.idle` | AWSDebut/ResumeDocument | Every 10s | 0 idle for 1 min → capacity warning |
| `db.pool.waiting` | AWSDebut/ResumeDocument | Every 10s | > 5 waiting → immediate scale |
| `db.pool.acquire_time_ms` | AWSDebut/ResumeDocument | Per request | P99 > 500ms → alert |

### 3.4 Cluster Connection Budget

| Scenario | Tasks | Connections/Task | Total | RDS Limit (87) | Headroom |
|---|---|---|---|---|---|
| Baseline | 2 | 10 | 20 | 87 | 67 (admin/monitoring) |
| Normal load | 4 | 10 | 40 | 87 | 47 |
| Peak load | 8 | 10 | 80 | 87 | 7 (admin only) |

---

## 4. Async Processing Design

### 4.1 Job Dispatch Performance Contract

| Operation | Module Budget (lock + dispatch) | Implementation |
|---|---|---|
| PDF export | < 200ms | Single DB transaction: conditional lock update + job-control.submit() |
| PDF import | < 200ms | Presigned URL generation (S3, ~50ms) + lock + dispatch |
| Target generation | < 200ms | Posting validation (in-process, ~20ms) + lock + dispatch |

### 4.2 Dispatch Concurrency Control

```typescript
// Per-instance semaphore limiting outstanding job dispatches
const DISPATCH_SEMAPHORE_LIMIT = 20;
// Prevents thundering herd of DB transactions during burst

// If semaphore full: return 503 { code: 'SERVICE_BUSY', retryAfter: 5 }
```

### 4.3 Back-Pressure Signals

| Signal | Threshold | Action |
|---|---|---|
| Dispatch semaphore full | 20 outstanding per instance | 503 to client; no queuing |
| job-control rejects (queue full) | HTTP 503 from job-control | Pass 503 to client with `retryAfter: 30` |
| DB pool exhausted | connectionTimeout fires | 503 to client; scale-out trigger |
| Coach stream limit | 10 active per instance | 429 to new stream requests |

### 4.4 Lock Timeout Safety Net

```
Reconciler (every 5 minutes):
  SELECT id, locked_by_job_id FROM resume
  WHERE locked_at < now() - INTERVAL '30 minutes'
  
  FOR EACH stale lock:
    UPDATE resume SET locked_at = NULL, locked_by_job_id = NULL, lock_kind = NULL
    EMIT resume.lock_expired { resumeId, jobId, lockedDurationSec }
    LOG warn('lock_timeout_reconciled', { resumeId, jobId })
```

### 4.5 Event Handler Performance Budget

| Event | Source | Processing Budget | Implementation |
|---|---|---|---|
| `job_posting.deleted` | job-application-tracking | < 200ms/affected resume | Batch UPDATE: `SET target_posting_id = NULL WHERE target_posting_id = :id AND user_id = :ownerUserId` |
| Job terminal callback | job-control | < 100ms | Single row: clear lock fields + update export record |

---

## 5. Query Optimization Strategy

### 5.1 Index Coverage

| Query Pattern | Index Used | Expected Performance |
|---|---|---|
| List by user | `idx_resume_user_id` | B-tree scan; < 1ms for 50 rows |
| List by user + status | `idx_resume_user_status` | Composite; single pass for filtered list |
| Get single by PK | Primary key | Direct lookup; < 1ms |
| Find active by user | `uq_resume_user_active` (partial) | Single row; < 1ms |
| Unlock by job_id | `idx_resume_locked_by` (partial) | Partial index on non-null; < 1ms |
| Posting reverse lookup | `idx_resume_target_posting` (partial) | For cascade cleanup; < 5ms |
| Snapshot history | `idx_snapshot_resume_rev` | Ordered by revision DESC; top-20 < 5ms |
| Export history | `idx_export_resume_created` | Ordered by created_at DESC; top-20 < 3ms |
| Retention cleanup | `idx_snapshot_created` | Range scan on date; batch delete |

### 5.2 Pagination Strategy

| Endpoint | Method | Cursor | Page Size | Notes |
|---|---|---|---|---|
| GET /resumes | Keyset (cursor) | `(created_at, id)` | Default 20, max 50 | Consistent across concurrent inserts |
| GET /resumes/:id/revisions | Keyset (cursor) | `(base_revision DESC)` | Default 20, max 50 | Natural ordering |
| GET /resumes/:id/exports | Keyset (cursor) | `(created_at DESC, id)` | Default 10, max 20 | Low volume |

### 5.3 Query Optimization Rules

| Rule | Implementation |
|---|---|
| No N+1 queries | All list endpoints return denormalized data (no join needed; JSONB is inline) |
| No full table scans | Every query path has a covering or partial index |
| Batch operations | Posting deletion cleanup uses single UPDATE (not row-by-row) |
| JSONB access | No JSONB path queries in WHERE clauses (avoids GIN index need) |
| Statement timeout | 5s hard limit; kills runaway queries before pool starvation |
| Explain analyze | CI integration test validates query plans for regression |

### 5.4 JSONB Performance Considerations

| Concern | Mitigation |
|---|---|
| Large JSONB serialization | 512 KB max per resume; PostgreSQL TOAST auto-compresses > 2KB |
| JSONB write amplification | Full-column update (not JSONB path update) for simplicity; acceptable at current scale |
| Deserialization cost | Single PK lookup returns full row; 15-40ms includes JSONB decompress |
| Snapshot write cost | Full snapshot_data (up to 512 KB); inline with transaction; covered by write budget |

---

## 6. Performance Testing Strategy

### 6.1 k6 Load Test Profile

```javascript
// Steady-state: 100 concurrent VUs, 30-minute duration
export const options = {
  scenarios: {
    steady_state: {
      executor: 'constant-vus',
      vus: 100,
      duration: '30m',
    },
  },
  thresholds: {
    'http_req_duration{endpoint:list}': ['p95<80', 'p99<150'],
    'http_req_duration{endpoint:get}': ['p95<40', 'p99<100'],
    'http_req_duration{endpoint:create}': ['p95<100', 'p99<200'],
    'http_req_duration{endpoint:update}': ['p95<120', 'p99<200'],
    'http_req_duration{endpoint:export}': ['p95<200', 'p99<350'],
    'http_req_failed': ['rate<0.01'], // < 1% error rate
  },
};
```

### 6.2 Performance Regression Detection

| Mechanism | Trigger | Action |
|---|---|---|
| CI performance test (lightweight) | Every PR touching resume-document | 10 VU, 2 min; fail if P95 regresses > 20% from baseline |
| Nightly soak test | Scheduled | 50 VU, 4 hours; detect memory leaks, connection pool drift |
| Pre-deployment validation | Before shared-environment deploy | Full 100 VU, 30 min profile; must pass all thresholds |
