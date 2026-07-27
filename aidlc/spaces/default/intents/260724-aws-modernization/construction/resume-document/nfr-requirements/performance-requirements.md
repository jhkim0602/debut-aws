# Performance Requirements — resume-document

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT, §NFR-SAF; functional-design artifacts for resume-document (domain-entities.md, business-rules.md, business-logic-model.md); tech-stack-decisions.md §3 Connection Pooling, §4 Compute

| Requirement ID | Applicable Section |
|---|---|
| NFR-PERF-001 | §1, §2, §4 — Latency budgets under 100 concurrent sessions |
| NFR-PERF-002 | §1, §2, §3 — p95 < 500ms, 5xx < 1%, data loss = 0 |
| NFR-PERF-003 | §5 — Core Web Vitals (server-side contribution to LCP) |
| NFR-PERF-005 | §4 — External dependency latency isolation |
| NFR-MNT-005 | §1 — Error handling within latency budget |
| NFR-REL-001 | §2 — Throughput sustain within 99.5% availability window |

---

## 1. Latency Budgets

### 1.1 Synchronous API Operations

| Operation | P50 | P95 | P99 | Hard Ceiling | Notes |
|---|---|---|---|---|---|
| GET /resumes (list, paginated) | 30ms | 80ms | 150ms | 300ms | SQL index scan on user_id + status; max 20 items/page |
| GET /resumes/:id (single) | 15ms | 40ms | 100ms | 200ms | PK lookup + JSONB deserialize |
| POST /resumes (create) | 40ms | 100ms | 200ms | 400ms | Insert + initial snapshot + idempotency check |
| PUT /resumes/:id (full update) | 50ms | 120ms | 200ms | 400ms | CAS check + update + snapshot write in transaction |
| PATCH /resumes/:id/sections (partial) | 40ms | 100ms | 180ms | 350ms | Single-section update + CAS + snapshot |
| POST /resumes/:id/set-active | 60ms | 130ms | 220ms | 400ms | Serializable txn: swap previous ACTIVE to ARCHIVED |
| DELETE /resumes/:id | 30ms | 70ms | 130ms | 250ms | Status guard + cascade delete |
| POST /resumes/:id/link-target | 50ms | 120ms | 200ms | 400ms | Cross-module ownership validation + link update |
| POST /resumes/:id/apply-draft | 60ms | 140ms | 250ms | 450ms | Stale check + section merge + snapshot + revision bump |
| GET /resumes/:id/history | 40ms | 100ms | 180ms | 350ms | Index scan on resume_id, base_revision DESC; max 20 items |
| GET /resumes/:id/exports | 25ms | 60ms | 120ms | 250ms | Index scan on resume_id, created_at DESC |

### 1.2 Asynchronous Dispatch Operations (HTTP Return Only)

| Operation | P50 | P95 | P99 | Hard Ceiling | Notes |
|---|---|---|---|---|---|
| POST /resumes/:id/export (dispatch) | 80ms | 200ms | 350ms | 500ms | Lock acquire + job-control dispatch + 202 return |
| POST /resumes/import/pdf (dispatch) | 60ms | 150ms | 280ms | 450ms | Validation + lock + S3 presign + job dispatch + 202 return |
| POST /resumes/:id/target-generate (dispatch) | 70ms | 180ms | 320ms | 500ms | Posting validation + lock + job dispatch + 202 return |

### 1.3 Synchronous Import Operations

| Operation | P50 | P95 | P99 | Hard Ceiling | Notes |
|---|---|---|---|---|---|
| POST /resumes/import/linkedin-json | 80ms | 200ms | 350ms | 500ms | Parse + validate + normalize + create + snapshot |
| POST /resumes/import/template | 60ms | 150ms | 280ms | 450ms | Template resolve + hydrate + create + snapshot |

### 1.4 Coach Stream (SSE/NDJSON)

| Metric | Target | Notes |
|---|---|---|
| Time to first byte (TTFB) | < 200ms | SSE connection established, headers sent |
| Inter-chunk latency | < 2000ms | Depends on AI model; this is the internal overhead added by resume-document module forwarding from career-ai adapter |
| Stream setup overhead | < 100ms | Module-side validation (coach_operation_id check, ownership, lock check) before delegating to career-ai |

### 1.5 Acceptance Criteria

- **PASS**: Under NFR-PERF-001 load (100 concurrent web sessions, 30-min steady state), all operations meet their P95 targets and no operation exceeds its hard ceiling.
- **FAIL**: Any operation's P95 exceeds its budget OR any single request exceeds the hard ceiling under steady-state load (excludes cold-start first 30 seconds).

---

## 2. Throughput Targets

### 2.1 Sustained Throughput per Instance

| Metric | Target | Derivation |
|---|---|---|
| Total RPS per ECS task | 100 RPS sustained | Tech-stack-decisions §4: 100 req/target scaling trigger |
| Read operations | 70 RPS (70% of mix) | Resume reads dominate (list, detail, history, exports) |
| Write operations | 30 RPS (30% of mix) | Create, update, set-active, link, apply-draft, delete |
| Async dispatches | 5 RPS (subset of writes) | Export, import, target-generate — rate-limited per user |
| Coach stream connections | 10 concurrent per instance | One stream per resume, bounded by coach_operation_id invariant |

### 2.2 Cluster Throughput (Minimum 2 Tasks)

| Metric | Target | Notes |
|---|---|---|
| Cluster total RPS | 200 RPS sustained (2 tasks) | Scales to 800 RPS at 8 tasks |
| Concurrent authenticated users | 100 (NFR-PERF-001 target) | Not all users hit resume endpoints simultaneously; estimated 20-30% overlap |
| Concurrent DB connections (cluster) | 20 (2 tasks x 10 pool) | db.t4g.medium supports 87 max connections; cluster uses 23% |

### 2.3 Per-User Rate Limits (from security-requirements.md)

| Operation | Rate | Window |
|---|---|---|
| PDF export dispatch | 10 requests | 1 hour sliding |
| Resume create/import | 20 requests | 1 hour sliding |
| Write operations | 50 requests | 1 minute |
| Read operations | 200 requests | 1 minute |

### 2.4 Acceptance Criteria

- **PASS**: Cluster sustains 200 RPS (mix: 70R/30W) for 30 minutes with error rate < 1% and all P95 latencies within budget.
- **FAIL**: Error rate exceeds 1%, OR DB connection pool exhaustion causes request queuing > 2 seconds, OR rate limit responses exceed 5% of legitimate traffic.

---

## 3. Caching Requirements

### 3.1 Application-Level Cache (In-Memory, Per-Instance)

| Cache Target | TTL | Invalidation | Max Size | Rationale |
|---|---|---|---|---|
| JWKS signing keys | 10 minutes | Automatic refresh on validation failure | 10 keys | jwks-rsa library default; avoids per-request HTTP to Cognito |
| Resume count per user | 60 seconds | Invalidated on create/delete/import | 1000 entries | Hot path for count limit check on create; reduces DB round-trip |
| User's active resume ID | 30 seconds | Invalidated on setActive/archive | 1000 entries | Frequent lookup for "current resume" shortcut endpoint |

### 3.2 Query Result Cache (Not Implemented — Rationale)

| Decision | Rationale |
|---|---|
| No Redis/ElastiCache layer | At 100 concurrent users with 10-15ms DB query times, adding a cache layer adds operational complexity without measurable benefit. DB connection pool (10/task) handles the load. Revisit at 500+ concurrent users per NFR-PERF-004. |
| No HTTP response cache (Cache-Control) | Resume data is personal and mutable. `Cache-Control: private, no-store` on all resume endpoints. CDN caching not applicable for authenticated personalized data. |

### 3.3 Database-Level Caching

| Mechanism | Configuration | Notes |
|---|---|---|
| PostgreSQL shared_buffers | RDS default (25% of instance RAM = 1 GB) | Covers hot resume rows for active users |
| PostgreSQL effective_cache_size | RDS default (75% of instance RAM = 3 GB) | Query planner hint |
| Connection pooling keepalive | 30s idle timeout, 10 connections/task | Eliminates connection establishment overhead |

### 3.4 Acceptance Criteria

- **PASS**: JWKS cache hit rate > 99% under sustained load. Resume count cache reduces DB queries for limit-check by > 80% during burst creation scenarios. No stale cache causes incorrect authorization or stale-count bypass lasting > 60 seconds.
- **FAIL**: Cache miss storm causes > 10 JWKS requests/minute to Cognito (rate limit breach). OR stale count cache allows user to exceed 50-resume limit.

---

## 4. Resource Bounds

### 4.1 Compute Resources (Per ECS Task)

| Resource | Allocation | Hard Limit | Alert Threshold |
|---|---|---|---|
| CPU | 0.5 vCPU (512 CPU units) | Fargate enforced | Scale trigger: 70% sustained 3 min |
| Memory | 1 GB (1024 MiB) | Fargate OOM kill | Alert: 80% (819 MiB); OOM investigation at 90% |
| Ephemeral storage | 20 GB (Fargate default) | 200 GB max | Not expected to use > 1 GB (no local file processing) |

### 4.2 Database Connection Pool (Per ECS Task)

| Parameter | Value | Rationale |
|---|---|---|
| Pool size | 10 | 100 RPS / 10ms avg query = 10 connections fully utilized |
| Acquire timeout | 3000ms | Fail fast if pool exhausted; triggers 503 rather than unbounded wait |
| Idle timeout | 30000ms | Release idle connections; reduce RDS connection count during low traffic |
| Connection max lifetime | 1800000ms (30 min) | Prevent stale connections after RDS failover or secret rotation |
| Statement timeout | 5000ms | Kill runaway queries; prevents connection starvation |
| Max total cluster connections | 80 (8 tasks x 10) | Within RDS db.t4g.medium limit of 87 max_connections |

### 4.3 Request Size Limits

| Boundary | Limit | Enforcement |
|---|---|---|
| Request body (JSON) | 1 MB | NestJS body-parser limit; rejects 413 |
| Resume JSONB total size | 512 KB | Application validation before persistence |
| PDF upload for import | 10 MB | Multipart limit; rejects 413 |
| URL path/query string | 8 KB | ALB default |
| Response body (single resume) | 256 KB typical, 512 KB max | Bounded by JSONB contract array limits |

### 4.4 Concurrent Background Operations (Per Instance)

| Operation | Max Concurrent | Enforcement |
|---|---|---|
| Job dispatch (export/import/target-gen) | 20 outstanding per instance | Semaphore; excess returns 503 Service Busy |
| Coach stream forwarding | 10 active streams per instance | Connection counter; excess returns 429 |
| Snapshot writes (async flush) | Inline with transaction (no separate pool) | N/A — part of DB connection pool |

### 4.5 Acceptance Criteria

- **PASS**: Under sustained 100 RPS per task, memory stays < 80% (819 MiB), CPU < 70% average, connection pool utilization < 80% (8/10 active). No OOM kills in 24-hour soak test.
- **FAIL**: OOM kill under normal load, OR connection pool exhaustion (acquire timeout) under sustained load within scaling thresholds, OR statement timeout fires on routine operations.

---

## 5. Async Processing Requirements

### 5.1 Job Dispatch Latency (Resume-Document Module Boundary)

| Operation | Module-Side Budget | End-to-End Budget | Notes |
|---|---|---|---|
| PDF export dispatch | < 200ms (lock + dispatch to job-control) | < 30s for job pickup by ai-job-worker | Resume-document is done at 202; execution time is ai-job-worker's domain |
| PDF import (PDF_PARSE) dispatch | < 200ms (upload presign + lock + dispatch) | < 60s for parse completion | Large PDFs with complex layouts may take longer |
| Target-generation dispatch | < 200ms (posting validation + lock + dispatch) | < 45s for AI generation | AI model latency is career-ai/ai-job-worker domain |
| LinkedIn JSON import | Synchronous: < 500ms total | N/A | No async — small payload, deterministic parse |
| Template import | Synchronous: < 450ms total | N/A | No async — template hydration is fast |

### 5.2 Job Completion Callback Processing

| Metric | Target | Notes |
|---|---|---|
| Callback processing time (unlock + record update) | < 100ms | Simple: clear lock fields + update export_record status |
| Callback delivery (job-control to resume-document) | < 5s from job terminal state | Depends on job-control's callback delivery mechanism |
| Maximum acceptable callback delay | 30 minutes | After this, lock timeout safety net fires (BR-RD-10) |

### 5.3 Lock Duration Bounds

| Lock Kind | Expected Duration | Max Allowed | Safety Net Action |
|---|---|---|---|
| PDF_EXPORT | 10-30s typical | 30 minutes | Force-unlock + resume.lock_expired event |
| NORMALIZE (PDF parse) | 15-60s typical | 30 minutes | Force-unlock + job result treated as advisory |
| TARGET_GENERATE | 20-45s typical | 30 minutes | Force-unlock + job result treated as advisory |

### 5.4 Coach Stream Performance

| Metric | Target | Notes |
|---|---|---|
| Stream setup (module validation) | < 100ms | Check coach_operation_id, ownership, lock status |
| Chunk forwarding overhead | < 10ms per chunk | Module adds correlation_id and forwards from career-ai adapter |
| Stream cleanup on disconnect | < 50ms | Clear coach_operation_id, emit close event |
| Draft retention after stream end | 1 hour (BR-RD-13) | Expired drafts rejected on apply |

### 5.5 Event Handler Performance

| Event | Processing Budget | Notes |
|---|---|---|
| job_posting.deleted (link cleanup) | < 200ms per affected resume | Batch update: SET target_posting_id = NULL WHERE target_posting_id = :id |
| Job terminal callback (unlock) | < 100ms | Single row update: clear lock fields |

### 5.6 Reconciliation Processes

| Process | Schedule | Max Duration | Notes |
|---|---|---|---|
| Lock timeout reconciler | Every 5 minutes | < 10s | Query locked_at < now() - 30min; typically 0-2 rows |
| Snapshot retention cleanup | Daily at 03:00 UTC | < 60s | DELETE snapshots older than 90 days (excluding revision 1 and current) |
| Export S3 object lifecycle | S3-managed | N/A | 30-day lifecycle rule; no application involvement |

### 5.7 Acceptance Criteria

- **PASS**: 95% of job dispatches complete lock acquisition + job-control submission within 200ms. Callback processing completes within 100ms. No orphan locks persist beyond 35 minutes (30min timeout + 5min reconciler interval). Coach stream setup < 100ms for 99% of requests.
- **FAIL**: Job dispatch exceeds 500ms (hard ceiling) for any request under normal load. OR orphan lock persists > 35 minutes. OR callback processing causes lock to remain after job completes for > 5 seconds. OR coach stream setup exceeds 200ms at P95.

---

## Review

All latency budgets fit within the upstream NFR-PERF-002 envelope (p95 < 500ms for non-streaming APIs). Throughput targets derive from NFR-PERF-001 (100 concurrent sessions) and tech-stack-decisions (100 RPS/target). Resource bounds align with ECS Fargate task sizing and RDS connection limits. Async processing budgets respect the lock timeout safety net (BR-RD-10) and AI latency isolation (NFR-PERF-005). Each section has explicit pass/fail acceptance criteria suitable for k6 load test assertions.

**Verdict**: READY
