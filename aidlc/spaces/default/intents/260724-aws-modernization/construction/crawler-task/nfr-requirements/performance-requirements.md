# Performance Requirements: crawler-task

## Upstream Coverage

| Artifact | Path | Relevant Sections |
|---|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` | NFR-PERF-001, NFR-PERF-002, NFR-PERF-005, NFR-MNT-004, NFR-MNT-005 |
| Functional Design | `construction/crawler-task/functional-design/domain-entities.md` | All tables, DynamoDB patterns, invariants |
| Business Rules | `construction/crawler-task/functional-design/business-rules.md` | BR-CT-01 to BR-CT-25 |
| Tech Stack | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | ECS Fargate 1vCPU/2GB, DynamoDB on-demand, PostgreSQL 16, SQS Standard |
| Security | `construction/crawler-task/nfr-requirements/security-requirements.md` | SEC-AUTH-001, SEC-NET-001 to SEC-NET-004 |

---

## 1. Latency Budgets

### 1.1 Per-Source Processing Latency

| ID | Operation | P50 | P95 | P99 | Timeout | Acceptance Criteria |
|---|---|---|---|---|---|---|
| PERF-CT-001 | Single source fetch (HTTP round-trip including DNS, TLS, body read) | ≤ 2,000 ms | ≤ 5,000 ms | ≤ 10,000 ms | 30,000 ms | Under synthetic load (10 sources, standard feed sizes ≤ 500KB), 95% of source fetches complete within 5s. Measured via OpenTelemetry span `source.fetch`. |
| PERF-CT-002 | Feed parsing and canonicalization (per source, all items) | ≤ 50 ms | ≤ 200 ms | ≤ 500 ms | 2,000 ms | A 100-item RSS/Atom feed parses and canonicalizes within 200ms at P95. Measured via span `source.parse`. |
| PERF-CT-003 | Deduplication check per item (DynamoDB GetItem x2: primary + secondary) | ≤ 5 ms | ≤ 10 ms | ≤ 25 ms | 1,000 ms | Single-item dedup completes within 10ms at P95 via DynamoDB on-demand single-digit-ms reads. Measured via span `item.dedup`. |
| PERF-CT-004 | SQS SendMessage per item | ≤ 10 ms | ≤ 30 ms | ≤ 100 ms | 5,000 ms | Single enqueue completes within 30ms at P95. Measured via span `item.enqueue`. |
| PERF-CT-005 | DynamoDB dedup record write (PutItem x2 after SQS ACK) | ≤ 5 ms | ≤ 15 ms | ≤ 50 ms | 1,000 ms | Dedup record persistence within 15ms at P95. Measured via span `item.dedup_write`. |
| PERF-CT-006 | PostgreSQL content_item INSERT (single row) | ≤ 3 ms | ≤ 10 ms | ≤ 30 ms | 2,000 ms | Single row insert within 10ms at P95 via prepared statement on pooled connection. Measured via span `item.persist`. |
| PERF-CT-007 | Bedrock enrichment call (single item, when enabled) | ≤ 1,500 ms | ≤ 3,000 ms | ≤ 8,000 ms | 15,000 ms | Enrichment latency tracked separately from core processing per NFR-PERF-005. Does not block item enqueue. Measured via span `item.enrich`. |

### 1.2 End-to-End Run Latency

| ID | Metric | Target | Timeout | Acceptance Criteria |
|---|---|---|---|---|
| PERF-CT-008 | Total run duration (lease-to-finalization) for daily batch of ≤ 50 sources, ≤ 500 items total | ≤ 300s (P50), ≤ 600s (P95) | 900s (hard, per BR-CT-02) | 95% of daily runs complete within 600s under normal conditions (no enrichment). Failure: run exceeds lease_expires_at. |
| PERF-CT-009 | Task startup (container pull + secrets retrieval + lease acquisition + source load) | ≤ 15s (P50), ≤ 30s (P95) | 60s | Task begins source processing within 30s of ECS RunTask at P95. Failure: startup exceeds 60s and no sources are attempted. |

---

## 2. Throughput Targets

| ID | Metric | Target | Acceptance Criteria |
|---|---|---|---|
| PERF-CT-010 | Sources processed per minute (sequential processing with async I/O) | ≥ 5 sources/min (healthy sources, ≤ 20 items each) | A run of 50 healthy sources with 10 items each completes all sources within 600s. Failure: fewer than 5 sources/min sustained over a full run. |
| PERF-CT-011 | Items processed per source (dedup + validate + enqueue pipeline) | ≥ 100 items/min per source | A source with 100 items completes item pipeline within 60s. Failure: single source with 100 items takes >90s (excluding fetch). |
| PERF-CT-012 | SQS messages enqueued per run | ≥ 500 items/run capacity | The pipeline can enqueue 500 new items in a single run without exceeding the 900s lease. Failure: 500-item run exceeds lease duration under normal DynamoDB/SQS latency. |
| PERF-CT-013 | DynamoDB read capacity consumed per run | ≤ 2,000 RCU per run (on-demand burst) | A 500-item run with full dedup checks (1,000 GetItem calls) stays within 2,000 RCU. Failure: DynamoDB throttling events during a normal run. |
| PERF-CT-014 | DynamoDB write capacity consumed per run | ≤ 1,500 WCU per run (on-demand burst) | A 500-item run with dedup writes (1,000 PutItem) + lease operations stays within 1,500 WCU. Failure: DynamoDB throttling events during a normal run. |
| PERF-CT-015 | PostgreSQL connection utilization | ≤ 8 of 10 pool connections at peak | Connection pool (min=2, max=10) never exhausts under normal run. Failure: connection wait timeout events in logs. |

---

## 3. Caching Requirements

| ID | What to Cache | Location | TTL | Invalidation | Acceptance Criteria |
|---|---|---|---|---|---|
| PERF-CT-016 | DNS resolution results for crawl source endpoints | In-process (httpx transport layer) | Duration of current source processing (≤ 60s) | Per-source: fresh resolution each source; pinned within a source for SSRF safety (SEC-NET-008) | DNS cache hit ratio > 90% within a single source's fetch operations. Failure: re-resolving DNS mid-redirect chain (SSRF risk). |
| PERF-CT-017 | Secrets Manager credentials (DB password) | In-process memory | Task lifetime (≤ 900s) | On task restart (fresh retrieval each invocation) | Secrets Manager API called exactly once per task invocation. Failure: multiple GetSecretValue calls within one task run. |
| PERF-CT-018 | Source registry (crawl_source rows loaded at task start) | In-process memory | Task lifetime | None needed (one-shot task; sources are static for the run duration) | Source query executes once at startup. Failure: repeated source queries during processing loop. |
| PERF-CT-019 | DynamoDB dedup lookup results (negative cache for new items) | Not cached (intentional) | N/A | N/A | Each item performs a fresh dedup check. No caching to avoid at-most-once failure if another concurrent process writes between check and enqueue. Acceptance: zero false-negative dedup results from stale cache. |
| PERF-CT-020 | PostgreSQL prepared statements | Connection-level (psycopg3 automatic) | Connection lifetime | On connection recycle | Prepared statement reuse within a task run for INSERT/UPDATE patterns. Failure: repeated PREPARE calls for the same SQL template. |

---

## 4. Resource Bounds

| ID | Resource | Limit | Rationale | Acceptance Criteria |
|---|---|---|---|---|
| PERF-CT-021 | ECS Task CPU | 1 vCPU (1024 CPU units) | Sufficient for async I/O-bound workload with occasional Playwright rendering; cost-optimized for daily batch. | CPU utilization stays below 80% sustained during normal runs. Failure: task killed by ECS due to CPU starvation or run duration degradation from CPU throttling. |
| PERF-CT-022 | ECS Task Memory | 2 GB (2048 MiB) | Headroom for Playwright headless browser instances (≤ 1 concurrent page), parsed content buffers (64KB per item x 500 items = 32MB max), Python runtime overhead. | Memory utilization stays below 75% (≤ 1.5 GB) during normal runs. Failure: OOMKilled by ECS (exit code 137). |
| PERF-CT-023 | PostgreSQL connection pool | min=2, max=10 connections | Async pipeline needs 2-4 concurrent DB writers; max=10 provides headroom without exhausting RDS connection limits (shared with other services). | Pool size never exceeds 10; no connection timeout errors under normal load. Failure: ConnectionPoolTimeout exception in logs. |
| PERF-CT-024 | HTTP concurrent connections (outbound to crawl sources) | max=5 concurrent connections per task | Prevents overwhelming source servers; respects robots.txt crawl-delay; bounds NAT Gateway concurrent flows. | No more than 5 concurrent outbound HTTP connections at any point. Failure: source server rate-limit responses (429) due to concurrent connections from same IP. |
| PERF-CT-025 | SQS batch size | max=10 messages per SendMessageBatch | SQS API limit; batching improves throughput while staying within service bounds. | Batch sends used when ≥ 2 items ready; individual sends for single items. Failure: SQS BatchRequestTooLong errors. |
| PERF-CT-026 | Ephemeral storage | 20 GB (ECS Fargate default) | Sufficient for Playwright browser cache, temporary HTML storage during processing. No persistent volumes. | Disk usage stays below 50% (10 GB). Failure: disk full errors during Playwright operations. |
| PERF-CT-027 | Bedrock concurrent invocations | max=3 concurrent InvokeModel calls | Prevents Bedrock throttling; enrichment is non-critical and should not consume all available throughput. | Bedrock ThrottlingException rate < 5% of enrichment attempts. Failure: sustained throttling causing enrichment backlog exceeding budget (PERF-CT-028). |
| PERF-CT-028 | Bedrock token budget per run | max=500,000 total tokens (prompt + completion) | Cost control per BR-CT-22; prevents runaway enrichment cost on high-volume discovery runs. | Total tokens consumed per run tracked and capped. Failure: run exceeds 500K tokens. |

---

## 5. Async Processing Requirements

| ID | Requirement | Pattern | Acceptance Criteria |
|---|---|---|---|
| PERF-CT-029 | Source processing uses structured concurrency (asyncio TaskGroup) with configurable parallelism (default: 1 source at a time, max: 3 concurrent sources). | Sequential-by-default with opt-in parallelism via `MAX_CONCURRENT_SOURCES` env var. Each source is an isolated async task within the group. | With MAX_CONCURRENT_SOURCES=3, three healthy sources process concurrently. One source failure does not cancel sibling tasks (ExceptionGroup handling). Failure: exception in source A cancels source B processing. |
| PERF-CT-030 | Within a single source, item processing (dedup + validate + enqueue) runs as an async pipeline with bounded concurrency (max=10 concurrent items). | Producer-consumer: parser yields items into an asyncio.Queue(maxsize=20); consumer tasks (pool of 10) process items concurrently. | 100 items from a single source process with 10 concurrent item workers. Queue backpressure pauses the parser when queue is full. Failure: unbounded item concurrency causes DynamoDB/SQS throttling. |
| PERF-CT-031 | Enrichment is fire-and-forget within the run: enrichment calls execute after SQS enqueue confirmation and do not block the item pipeline. | Post-enqueue async task; enrichment result written to content_item independently. If enrichment is slow, item processing continues. | An item is counted as successfully processed (enqueued) before its enrichment call completes or fails. Failure: slow Bedrock response blocks next item's dedup/enqueue. |
| PERF-CT-032 | Lease deadline check occurs before each source starts (not between items within a source). If remaining time < warning_buffer (60s), no new source starts. | Pre-source guard in the main processing loop per BR-CT-02. | With 50s remaining, the task finalizes and exits without starting a new source. An in-progress source is allowed to complete (graceful). Failure: task starts a new source with <60s remaining and gets killed mid-processing. |
| PERF-CT-033 | PostgreSQL writes are batched where possible: content_item INSERTs use executemany (batch of up to 50 rows) rather than individual INSERT per item. | psycopg3 executemany with prepared statement and pipeline mode. | A source with 100 items results in 2 executemany calls (batches of 50) rather than 100 individual INSERTs. Failure: 100 individual round-trips to PostgreSQL for 100 items. |
| PERF-CT-034 | DynamoDB dedup checks for items within a source are issued concurrently (asyncio.gather with semaphore=10) rather than sequentially. | Parallel GetItem calls bounded by semaphore to prevent DynamoDB throttling. | 20 items from a source have their dedup checks issued in 2 batches of 10 concurrent calls rather than 20 sequential calls. Failure: sequential dedup checks causing unnecessary latency accumulation. |
| PERF-CT-035 | Task shutdown is graceful: on SIGTERM (ECS stop), the task has 120s (StopTimeout) to finalize in-progress source, write partial results, release lease, and exit. | Signal handler sets a cancellation flag; processing loop checks flag; finalization writes partial crawl_run record. | On SIGTERM during source processing, the task writes source_run_result for completed sources, marks crawl_run as PARTIAL, releases DynamoDB lease, and exits within 120s. Failure: SIGKILL after 120s due to incomplete shutdown. |

---

## Review

35 performance requirements spanning latency budgets (PERF-CT-001 to PERF-CT-009), throughput targets (PERF-CT-010 to PERF-CT-015), caching strategy (PERF-CT-016 to PERF-CT-020), resource bounds (PERF-CT-021 to PERF-CT-028), and async processing patterns (PERF-CT-029 to PERF-CT-035). Each requirement has explicit pass/fail acceptance criteria measurable via OpenTelemetry spans, CloudWatch metrics, or integration tests. Latency targets account for the one-shot batch nature of the crawler (not user-facing response time) while ensuring daily runs complete within the 900s lease per BR-CT-02. Resource bounds are derived from the tech-stack-decisions 1vCPU/2GB Fargate configuration. External dependency latency (Bedrock) is tracked separately per NFR-PERF-005.
