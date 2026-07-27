# Performance Requirements -- job-control

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT; functional-design artifacts for job-control

| Artifact | Section | Reference |
|---|---|---|
| Requirements | NFR-PERF-001~005, NFR-MNT-004~005 | `inception/requirements-analysis/requirements.md` |
| Domain Entities | §1.1 async_job, §1.2 job_outbox, §6 Job Type Configuration | `construction/job-control/functional-design/domain-entities.md` |
| Business Rules | BR-JC-06 (CAS), BR-JC-16~19 (Outbox), BR-JC-07~10 (Lease) | `construction/job-control/functional-design/business-rules.md` |
| Tech Stack | §3.1 PostgreSQL 16 (pool max 20), §3.2 SQS FIFO | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Services | D2 ECS Fargate (NestJS) | `inception/application-design/services.md` |

---

## 1. Latency Budgets

### 1.1 Job Submission (JobApplication.submit)

| Percentile | Target | Budget Breakdown | Pass/Fail |
|---|---|---|---|
| P50 | ≤ 25ms | Validation 3ms + DB transaction (INSERT async_job + INSERT job_outbox) 15ms + response serialization 2ms + overhead 5ms | **Pass**: p50 ≤ 25ms under NFR-PERF-001 load. **Fail**: p50 > 25ms or any submission causes data loss. |
| P95 | ≤ 50ms | Includes connection pool wait under contention | **Pass**: p95 ≤ 50ms sustained for 30 minutes at 100 concurrent sessions. **Fail**: p95 > 50ms. |
| P99 | ≤ 100ms | Includes GC pause, pool exhaustion retry (1x) | **Pass**: p99 ≤ 100ms. **Fail**: p99 > 100ms or HTTP timeout observed. |

**Upstream justification**: NFR-PERF-002 requires p95 < 500ms for non-streaming API; job submission is a critical synchronous path with a tighter internal budget to leave headroom for upstream gateway overhead.

### 1.2 Job Status Poll (JobApplication.getStatus)

| Percentile | Target | Budget Breakdown | Pass/Fail |
|---|---|---|---|
| P50 | ≤ 10ms | Index scan on (tenant_id, job_id) + serialization | **Pass**: p50 ≤ 10ms. **Fail**: p50 > 10ms. |
| P95 | ≤ 30ms | Includes pool wait and JSONB deserialization | **Pass**: p95 ≤ 30ms at 100 concurrent polling clients (worst case: all 100 polling every 2s). **Fail**: p95 > 30ms. |
| P99 | ≤ 60ms | Edge case with large result/error_info JSONB | **Pass**: p99 ≤ 60ms. **Fail**: p99 > 60ms. |

### 1.3 Job List (JobApplication.listJobs)

| Percentile | Target | Budget Breakdown | Pass/Fail |
|---|---|---|---|
| P50 | ≤ 30ms | Index scan on idx_async_job_tenant_status + page limit 20 rows | **Pass**: p50 ≤ 30ms with default page size. **Fail**: p50 > 30ms. |
| P95 | ≤ 80ms | Filter by status + sort + pagination | **Pass**: p95 ≤ 80ms. **Fail**: p95 > 80ms. |
| P99 | ≤ 150ms | Complex filter combination under load | **Pass**: p99 ≤ 150ms. **Fail**: p99 > 150ms. |

### 1.4 Job Cancellation (JobApplication.cancel)

| Percentile | Target | Budget Breakdown | Pass/Fail |
|---|---|---|---|
| P50 | ≤ 20ms | CAS UPDATE (single row) + event log INSERT | **Pass**: p50 ≤ 20ms. **Fail**: p50 > 20ms. |
| P95 | ≤ 50ms | Includes CAS retry on version conflict (1x) | **Pass**: p95 ≤ 50ms. **Fail**: p95 > 50ms. |
| P99 | ≤ 100ms | Edge: cancel during concurrent state transition | **Pass**: p99 ≤ 100ms. **Fail**: p99 > 100ms or cancel silently dropped. |

### 1.5 Execution Port Operations (claim/progress/complete/fail)

| Operation | P50 | P95 | P99 | Pass/Fail |
|---|---|---|---|---|
| claim | ≤ 15ms | ≤ 40ms | ≤ 80ms | **Pass**: within targets. **Fail**: exceeds or lease granted to multiple workers. |
| progress (heartbeat) | ≤ 10ms | ≤ 25ms | ≤ 50ms | **Pass**: within targets. **Fail**: exceeds or heartbeat fails to extend lease. |
| complete | ≤ 20ms | ≤ 50ms | ≤ 100ms | **Pass**: within targets and result persisted atomically. **Fail**: exceeds or partial commit. |
| fail | ≤ 15ms | ≤ 40ms | ≤ 80ms | **Pass**: within targets. **Fail**: exceeds or error_info not persisted. |

### 1.6 Outbox Relay Latency (internal)

| Metric | Target | Pass/Fail |
|---|---|---|
| Outbox-to-SQS delivery (QUEUE_PENDING to QUEUED) | ≤ 5 seconds P95 | **Pass**: 95% of jobs transition from QUEUE_PENDING to QUEUED within 5s. **Fail**: > 5s P95 or SQS send succeeds without status update. |
| Outbox poll cycle | ≤ 2 seconds interval | **Pass**: polling executes every 2s ± 200ms. **Fail**: polling interval drifts > 3s. |

---

## 2. Throughput Targets

### 2.1 Sustained Throughput (NFR-PERF-001 load profile)

| Metric | Target | Measurement | Pass/Fail |
|---|---|---|---|
| Job submissions | 50 RPS sustained | 30-min steady-state under 100 concurrent web sessions with 10 AI interview sessions generating report jobs | **Pass**: Zero failed submissions at 50 RPS for 30 min. **Fail**: Any 5xx or timeout during sustained load. |
| Status polls | 200 RPS sustained | Each active job polled every 2s by client (100 active jobs = 50 RPS polling, with 4x headroom) | **Pass**: Zero dropped polls, all within latency budget. **Fail**: p99 > 60ms or any 5xx. |
| Execution port (claim/complete) | 30 RPS sustained | Workers claiming and completing jobs concurrently | **Pass**: Zero lost transitions, all CAS operations serialize correctly. **Fail**: Duplicate leases or dropped completions. |
| Outbox relay throughput | 50 messages/batch, 25 batches/second peak | Relay processes up to 1250 pending outbox entries per second | **Pass**: Outbox queue depth returns to 0 within 60s after burst. **Fail**: Outbox queue grows unbounded. |

### 2.2 Burst Capacity

| Metric | Target | Pass/Fail |
|---|---|---|
| Peak submission burst | 200 RPS for 10 seconds (2000 jobs) | **Pass**: All 2000 jobs enqueued, outbox drained within 30s. **Fail**: Any rejection besides legitimate 409 (idempotency) or 413 (payload size). |
| Concurrent CAS contention | 10 workers claiming same batch of 10 QUEUED jobs | **Pass**: Exactly 10 leases granted (1 per job), 0 double-grants. **Fail**: Any double-grant or deadlock. |

### 2.3 Connection Budget

| Resource | Limit | Rationale | Pass/Fail |
|---|---|---|---|
| PostgreSQL pool max | 20 connections | db.t4g.medium supports ~90 connections; job-control claims 20, leaving capacity for other modules | **Pass**: Under 50 RPS sustained, pool utilization stays below 80% (16/20 active). **Fail**: Pool exhaustion (wait > 5s) at sustained load. |
| SQS batch size | 10 messages/SendMessageBatch | SQS FIFO limit per batch | **Pass**: Batch sends complete within 200ms. **Fail**: Batch timeout or partial failure without retry. |

---

## 3. Caching Requirements

### 3.1 Application-Level Caching

| Cache Target | Strategy | TTL | Invalidation | Pass/Fail |
|---|---|---|---|---|
| Job Type Configuration | In-memory immutable map (loaded at startup) | Application lifetime (until restart) | Redeployment | **Pass**: Config lookup costs 0ms (no DB hit). **Fail**: Config fetched from DB on every request. |
| JWKS Public Keys | jwks-rsa client cache | 10 minutes (default) | Automatic re-fetch on key miss | **Pass**: Key rotation detected within 10 minutes. **Fail**: Requests fail after key rotation until restart. |
| SQS Queue URL resolution | SSM parameter cached in-memory at startup | Application lifetime | Redeployment | **Pass**: Queue URL resolved without SSM call per message. **Fail**: SSM called on every outbox relay iteration. |

### 3.2 Explicitly NOT Cached

| Data | Reason | Pass/Fail |
|---|---|---|
| Job status (async_job) | CAS requires reading current version from DB; stale cache would cause incorrect conflict detection | **Pass**: Every getStatus reads from DB via index. **Fail**: Stale status served from cache. |
| Outbox entries | Short-lived rows (seconds); caching would risk duplicate SQS delivery | **Pass**: Outbox relay always queries DB. **Fail**: Cached outbox entry replayed after deletion. |
| Lease state | Real-time accuracy required for lease expiry reconciler | **Pass**: Reconciler reads current lease_expires_at from DB. **Fail**: Stale lease data causes premature or missed reclamation. |

---

## 4. Resource Bounds

### 4.1 Memory Allocation

| Component | Budget | Rationale | Pass/Fail |
|---|---|---|---|
| NestJS application heap | ≤ 512 MB (Fargate task: 1 GB total, 512 MB for app + 512 MB overhead/OS) | Job payloads capped at 256 KB; max 50 concurrent in-flight outbox messages = 12.8 MB peak payload memory | **Pass**: Heap usage stays below 512 MB under NFR-PERF-001 load for 30 min. **Fail**: OOM kill or heap exceeds 512 MB. |
| Per-request memory | ≤ 1 MB | Single job payload (256 KB max) + response serialization + overhead | **Pass**: No request allocates > 1 MB. **Fail**: Memory leak detected via heap profiling over 1 hour. |
| Event loop lag | ≤ 50ms P99 | All I/O is async; no synchronous computation in hot path | **Pass**: Event loop lag p99 ≤ 50ms measured via `perf_hooks`. **Fail**: Event loop blocked > 50ms. |

### 4.2 CPU Allocation

| Component | Budget | Pass/Fail |
|---|---|---|
| Fargate task vCPU | 0.5 vCPU (initial sizing for NFR-PERF-001 load) | **Pass**: CPU utilization stays below 70% average under sustained load. **Fail**: CPU > 80% average triggers throttling or latency degradation. |
| JSON serialization (payload validation) | ≤ 5ms per validation | **Pass**: class-validator + JSONB serialize ≤ 5ms for max-size payload. **Fail**: Validation CPU time exceeds 5ms. |

### 4.3 Connection Pool Sizing

| Pool | Min | Max | Idle Timeout | Rationale | Pass/Fail |
|---|---|---|---|---|---|
| PostgreSQL (pg.Pool) | 5 | 20 | 30 seconds | 5 min connections for reconcilers (outbox 1, lease 1, DLQ 1) + 2 warm; 20 max for burst handling | **Pass**: No connection timeout at 50 RPS sustained. **Fail**: Pool wait time > 5s at any point. |
| HTTP keep-alive (to SQS endpoint) | Agent default | maxSockets: 25 | 60 seconds | AWS SDK v3 uses Node HTTP agent; 25 sockets sufficient for outbox relay batch + DLQ reads | **Pass**: No socket exhaustion at peak relay throughput. **Fail**: ECONNREFUSED or socket timeout to SQS. |

---

## 5. Async Processing Requirements

### 5.1 Outbox Relay Processing

| Metric | Requirement | Pass/Fail |
|---|---|---|
| Polling interval | 2 seconds ± 200ms | **Pass**: Measured interval within [1.8s, 2.2s]. **Fail**: Drift > 500ms or missed cycle. |
| Batch size | Up to 50 entries per poll | **Pass**: Processes up to 50 entries per cycle without timeout. **Fail**: Batch exceeds 10s processing time. |
| Relay lock duration | 30 seconds per entry | **Pass**: Lock released after send (success or max attempts). **Fail**: Lock held beyond 30s causing re-processing by another instance. |
| End-to-end submission-to-SQS delivery | ≤ 5 seconds P95 | **Pass**: 95% of jobs reach QUEUED within 5s of INSERT. **Fail**: Persistent backlog > 100 entries. |

### 5.2 Lease Expiry Reconciler

| Metric | Requirement | Pass/Fail |
|---|---|---|
| Scan interval | 30 seconds | **Pass**: Reconciler fires every 30s ± 3s. **Fail**: Missed scan for > 60s. |
| Reclamation latency | Expired lease detected within 60s of expiry | **Pass**: Job with lease expired at T is reclaimed by T+60s. **Fail**: Expired job remains RUNNING > 90s past lease_expires_at. |
| Batch processing | Up to 100 expired leases per scan | **Pass**: 100 expirations processed in single scan cycle (< 5s total). **Fail**: Scan takes > 10s causing overlap with next cycle. |

### 5.3 DLQ Reconciler

| Metric | Requirement | Pass/Fail |
|---|---|---|
| Poll interval | 60 seconds | **Pass**: DLQ polled every 60s ± 5s. **Fail**: Poll gap > 120s. |
| Batch size | Up to 10 SQS messages per receive | **Pass**: All 10 messages processed and DB records created atomically. **Fail**: Partial processing without SQS message deletion. |
| Reconciliation latency | DLQ message to job_dlq_record creation ≤ 120s | **Pass**: Record created within 2 minutes of DLQ arrival. **Fail**: DLQ message sitting > 5 minutes without processing. |

### 5.4 Background Process Isolation

| Requirement | Pass/Fail |
|---|---|
| Reconciler failures do not crash the main HTTP request-handling process | **Pass**: Reconciler exception logged and next cycle executes normally; HTTP endpoints remain responsive. **Fail**: Unhandled reconciler error terminates NestJS process. |
| Reconciler DB queries use statement_timeout of 10 seconds | **Pass**: Long-running reconciler query cancelled after 10s; next cycle retries. **Fail**: Reconciler query holds connection indefinitely, starving request pool. |
| Outbox relay respects connection pool budget (max 3 connections for relay operations) | **Pass**: Relay uses ≤ 3 pool connections even at peak. **Fail**: Relay monopolizes pool, degrading request latency. |

---

## 6. Performance Monitoring and Alerting

### 6.1 Key Performance Indicators

| KPI | Alert Threshold | Escalation |
|---|---|---|
| Submission p95 latency | > 80ms for 5 consecutive minutes | Page on-call; check pool utilization and DB locks |
| Status poll p95 latency | > 50ms for 5 consecutive minutes | Warn; check index health and vacuum stats |
| Outbox queue depth | > 200 entries for > 60 seconds | Page on-call; indicates relay failure or SQS outage |
| Pool wait time | > 2s for any request | Critical; likely pool exhaustion |
| Event loop lag | > 100ms p99 | Warn; investigate synchronous blocking |
| Error rate (5xx) | > 1% over 5 minutes | Page on-call per NFR-PERF-002 |

### 6.2 Measurement Infrastructure

All latency metrics emitted via OpenTelemetry spans with attributes: `job.type`, `operation`, `tenant_id` (hashed), `status_code`. Exported to X-Ray/CloudWatch for dashboard and alarm configuration. Connection pool metrics exposed via `/health/detailed` (internal only) endpoint with current/idle/waiting counts.

---

## Review

Performance requirements specify explicit P50/P95/P99 latency targets for every synchronous operation, throughput floors at NFR-PERF-001 load, resource bounds for memory/CPU/connections, and processing guarantees for all three background reconcilers. Every metric has a symmetric pass/fail criterion. Targets derive from upstream NFR-PERF-002 (p95 < 500ms system-wide) allocated as internal budgets leaving headroom for gateway and network overhead.

**Verdict**: READY
