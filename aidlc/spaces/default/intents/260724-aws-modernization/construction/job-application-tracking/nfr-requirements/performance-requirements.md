# Performance Requirements — job-application-tracking

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT, §NFR-SEC; functional-design artifacts for job-application-tracking

| Upstream Artifact | Sections Referenced |
|---|---|
| `inception/requirements-analysis/requirements.md` | NFR-PERF-001 (100 concurrent sessions), NFR-PERF-002 (p95 < 500ms, 5xx < 1%), NFR-PERF-005 (external latency isolation), NFR-MNT-005 (explicit failure) |
| `construction/job-application-tracking/functional-design/domain-entities.md` | 4 tables, < 100K rows, GIN full-text index, JSONB with TOAST |
| `construction/job-application-tracking/functional-design/business-rules.md` | BR-JAT-19 (CAS optimistic locking), BR-JAT-20 (denormalized counts), BR-JAT-21/22 (search scoping) |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | ECS Fargate 0.5 vCPU/1GB, pool size 20, statement timeout 5s, target 100 RPS |

---

## 1. Latency Budgets

### 1.1 API Response Time Targets

| Operation Category | P50 Target | P95 Target | P99 Target | Notes |
|---|---|---|---|---|
| Single-record read (`GET /postings/:id`) | 15ms | 50ms | 100ms | Single-row lookup by PK + user_id index |
| List/paginated read (`GET /postings`) | 30ms | 100ms | 200ms | B-tree index scan, max 100 items per page |
| Full-text search (`GET /postings?search=...`) | 50ms | 150ms | 300ms | GIN index tsvector query, user-scoped |
| Single-record write (create/update) | 25ms | 80ms | 150ms | Single INSERT/UPDATE with CAS + status_history append |
| Batch status change | 40ms | 120ms | 250ms | Single-record atomic (no bulk endpoint) |
| Folder CRUD | 15ms | 50ms | 100ms | Lightweight; max 50 folders per user |
| Calendar event CRUD | 15ms | 50ms | 100ms | Simple CRUD on indexed table |
| Attachment snapshot create | 50ms | 150ms | 300ms | Includes cross-module verification call + S3 pre-signed URL generation |
| Draft confirmation (`confirmImportedDraft`) | 30ms | 100ms | 200ms | Hash validation + atomic merge + version increment |
| Interview prefill read | 20ms | 60ms | 120ms | Read-only projection, no side effects |

**Acceptance Criteria**: NFR-PERF-002 mandates p95 < 500ms across all non-streaming endpoints. All per-operation targets above are stricter than the system-wide requirement. Measurement excludes network transit between client and ALB.

### 1.2 Latency Budget Breakdown (per request)

| Component | Budget Allocation | Notes |
|---|---|---|
| NestJS middleware + auth guard | 5ms | JWT validation with cached JWKS |
| Input validation (class-validator) | 2ms | DTO transformation + validation |
| Service logic | 3ms | Business rule checks, CAS logic |
| Database query execution | 10-80ms | Varies by operation; bounded by 5s statement timeout |
| S3 operations (when applicable) | 20-50ms | Pre-signed URL generation via SDK |
| Response serialization | 2ms | class-transformer serialization |
| OpenTelemetry instrumentation overhead | < 1ms | Context propagation + span creation |

**Pass/Fail**: Any endpoint exceeding its P99 target under NFR-PERF-001 load profile (100 concurrent sessions) for more than 5 consecutive minutes is a FAIL.

---

## 2. Throughput Targets

### 2.1 Request Rate

| Metric | Target | Basis |
|---|---|---|
| Sustained RPS (system-wide) | 100 RPS | NFR-PERF-001 steady-state with 100 concurrent web sessions |
| Per-user rate limit | 100 requests/minute | WAF rule + application-level throttle (SEC-JAT) |
| Peak burst capacity | 200 RPS for 30s | 2x sustained for login-storm or page-refresh scenarios |
| Concurrent database connections (total) | 160 max | 8 tasks x 20 pool per task; RDS db.t4g.medium supports 200 |

### 2.2 Concurrent User/Connection Model

| Metric | Target | Rationale |
|---|---|---|
| Concurrent authenticated sessions | 100 | NFR-PERF-001 mandated load profile |
| Active database transactions at any instant | <= 40 | 20 pool/task x 2 baseline tasks; grows with scaling |
| S3 concurrent operations | <= 20 | Pre-signed URL generation is CPU-bound, not connection-bound |

### 2.3 Operation Mix (derived from typical job-tracking usage)

| Operation Type | Expected % of Traffic | Implied RPS at 100 RPS |
|---|---|---|
| List/search reads | 55% | 55 |
| Single-record reads | 20% | 20 |
| Writes (create/update/delete) | 15% | 15 |
| Attachment/calendar operations | 7% | 7 |
| Import draft operations | 3% | 3 |

**Pass/Fail**: Under NFR-PERF-001 load profile at the above mix for 30 minutes steady-state, system-caused HTTP 5xx rate MUST remain below 1% and data loss/corruption MUST be 0.

---

## 3. Caching Requirements

### 3.1 Application-Level Caching

| Cache Target | Strategy | TTL | Invalidation | Max Size |
|---|---|---|---|---|
| JWKS public keys | In-memory LRU | 5 minutes | Key-not-found triggers immediate refresh | 10 keys |
| User folder list | No cache | N/A | N/A | Folders are low-volume (max 50) and queries are fast via index |
| Posting list results | No application cache | N/A | N/A | User-specific + filter-dependent; cache hit rate too low to justify |
| Full-text search results | No application cache | N/A | N/A | Highly personalized; real-time consistency required |
| S3 pre-signed URL generation | No cache | N/A | N/A | Each URL has 15-min expiry with ownership check; caching would bypass auth |

### 3.2 Database-Level Caching

| Layer | Configuration | Rationale |
|---|---|---|
| PostgreSQL shared_buffers | RDS default (25% of instance RAM = 256MB for db.t4g.medium) | Hot working set (< 100K rows, ~50MB data) fits entirely in buffer cache |
| PostgreSQL effective_cache_size | RDS default (75% of RAM = 768MB) | Planner uses this for query plan decisions |
| Connection-level prepared statements | Enabled via pg driver `prepareStatements: true` | Avoids re-parsing identical query shapes; ~10% latency reduction on repeated queries |

### 3.3 Infrastructure Caching

| Layer | Configuration | Rationale |
|---|---|---|
| ALB connection reuse | Keep-alive enabled (default) | Reduces TCP handshake overhead between ALB and ECS tasks |
| DNS caching | Node.js default (OS resolver cache) | RDS endpoint resolution; no custom TTL override needed |

**Design Decision**: No Redis/ElastiCache layer. At < 100K rows with proper indexes and < 100 RPS, PostgreSQL buffer cache handles the read load. Adding a cache layer increases operational complexity (invalidation, consistency) without measurable benefit at this scale.

**Pass/Fail**: Database cache hit ratio (pg_stat_user_tables heap_blks_hit / (heap_blks_hit + heap_blks_read)) MUST remain above 95% under sustained load.

---

## 4. Resource Bounds

### 4.1 Compute Resources (per ECS Task)

| Resource | Allocation | Hard Limit | Rationale |
|---|---|---|---|
| vCPU | 0.5 | 0.5 (Fargate hard cap) | Sufficient for async I/O workload at 12-25 RPS per task |
| Memory | 1024 MB | 1024 MB (Fargate hard cap) | Node.js heap + connection pool + OTel buffers |
| Node.js max heap (`--max-old-space-size`) | 768 MB | OOM-killed at 1024 MB | Leaves 256MB for V8 non-heap, buffers, native addons |
| Event loop lag alert threshold | 100ms | 500ms (circuit breaker) | > 100ms indicates saturation; > 500ms triggers scaling |

### 4.2 Connection Pool Bounds

| Pool | Size | Idle Timeout | Acquire Timeout | Rationale |
|---|---|---|---|---|
| PostgreSQL (`pg.Pool`) | 20 connections | 10,000ms | 3,000ms | 20 x 8 max tasks = 160 max connections; RDS supports 200 |
| HTTP keep-alive (outbound) | 10 sockets per host | 5,000ms | N/A | For JWKS, OTel collector, cross-module calls |

### 4.3 Query and Timeout Bounds

| Bound | Value | Enforcement | Consequence |
|---|---|---|---|
| Statement timeout | 5,000ms | `SET statement_timeout = '5000'` per session | Query cancelled; 503 returned to client |
| Transaction timeout | 10,000ms | Application-level deadline | Rollback + 503 |
| HTTP request timeout (client-facing) | 30,000ms | ALB idle timeout | Connection dropped by ALB |
| S3 SDK timeout | 10,000ms | AWS SDK `requestTimeout` | Retry once then fail with 502 |

### 4.4 Payload Limits

| Limit | Value | Enforcement | Upstream Reference |
|---|---|---|---|
| Request body max size | 256 KB | Express `body-parser` limit | Covers max job_description_text (20KB) + metadata |
| Attachment upload (S3 direct) | 20 MB | S3 pre-signed URL conditions | SEC-JAT, domain-entities file_size_bytes CHECK |
| Pagination max page size | 100 items | class-validator `@Max(100)` | Prevents unbounded result sets |
| Search query max length | 200 characters | class-validator `@MaxLength(200)` | Prevents expensive tsquery generation |
| Tags array max | 20 elements | class-validator `@ArrayMaxSize(20)` | BR-JAT-10 |

**Pass/Fail**: No single request may consume more than 768MB heap. Node.js process MUST NOT OOM-kill under NFR-PERF-001 load profile for the full 30-minute steady-state.

---

## 5. Async Processing Requirements

### 5.1 URL Import Processing

| Aspect | Requirement | Rationale |
|---|---|---|
| Processing model | Delegated to job-control (UoW-08) via SQS | BR-JAT-23: this unit does not write to jobs table directly |
| Expected completion time | < 30 seconds (p95) | URL fetch + HTML parse + extraction |
| Timeout | 60 seconds hard limit | After timeout, draft remains in DRAFT with extraction_status = 'TIMEOUT' |
| Result delivery | job-control writes result to `import_draft_data`; this unit polls or receives callback | Decoupled via SQS; no synchronous wait in API handler |
| API response to user | 202 Accepted with `posting_id` immediately | User polls draft status via `GET /postings/:id` |

### 5.2 Background Cleanup Jobs

| Job | Schedule | Processing Model | SLA |
|---|---|---|---|
| Draft expiration (BR-JAT-06) | Every hour | Batch UPDATE (DRAFT -> REJECTED) where `expiresAt < now()` | Complete within 60 seconds |
| Rejected draft hard-delete (BR-JAT-07) | Daily at 03:00 UTC | Batch DELETE + S3 object cleanup | Complete within 5 minutes |
| Folder count reconciliation (BR-JAT-20) | Every 6 hours | SELECT COUNT + UPDATE discrepancies | Complete within 30 seconds |
| S3 orphan reconciliation | Weekly | Compare S3 inventory vs DB posting_ids | Complete within 15 minutes |

### 5.3 Status History Rotation (edge case)

| Aspect | Requirement |
|---|---|
| Trigger | `status_history` array exceeds 500 entries |
| Action | Archive oldest entries (beyond most recent 200) to `status_history_archive` table |
| Frequency | On-write check (inline, not async) — extremely rare at < 500 status changes |
| Latency impact | Adds ~10ms to the rare write that triggers rotation |

**Pass/Fail**: URL import submission (`POST /postings/import`) MUST return 202 within 100ms (p95). The async result MUST be available for polling within 60 seconds (p99). Background jobs MUST NOT block or degrade user-facing API latency.

---

## 6. Performance Monitoring and Alerting

### 6.1 Key Performance Indicators

| Metric | Source | Alert Threshold | Action |
|---|---|---|---|
| API p95 latency | X-Ray / CloudWatch | > 400ms for 5 minutes | Scale out + investigate |
| API p99 latency | X-Ray / CloudWatch | > 800ms for 3 minutes | Page on-call |
| Error rate (5xx) | ALB metrics | > 0.5% for 5 minutes | Scale out + investigate |
| DB connection pool utilization | Custom metric | > 80% (16/20 active) for 5 minutes | Scale out |
| Event loop lag | Custom metric | > 100ms for 3 minutes | Scale out |
| Statement timeout count | pg logs / custom metric | > 5/minute | Investigate query performance |

### 6.2 Load Test Acceptance Gate

Per NFR-PERF-001, the performance test MUST execute:
- 5-minute linear ramp to 100 concurrent sessions
- 30-minute steady-state at operation mix (Section 2.3)
- All latency targets (Section 1.1) met throughout steady-state
- Error rate < 1%
- Data integrity: 0 lost or corrupted records
- Resource utilization: no OOM, no connection pool exhaustion

**Pass/Fail**: Load test failure at any criterion blocks deployment to the shared environment.

---

## Review

All performance requirements trace to upstream NFR-PERF-001/002/005 and are testable with explicit pass/fail thresholds. Resource bounds align with tech-stack-decisions.md (ECS Fargate 0.5vCPU/1GB, pool 20, statement timeout 5s). Async processing respects BR-JAT-23 delegation to job-control and background job schedules from BR-JAT-06/07/20. No Redis cache is introduced — PostgreSQL buffer cache is sufficient at target scale (< 100K rows, < 100 RPS).

**Verdict**: READY
