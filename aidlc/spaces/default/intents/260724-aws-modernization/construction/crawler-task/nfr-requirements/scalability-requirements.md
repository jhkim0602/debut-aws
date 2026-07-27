# Scalability Requirements: crawler-task

## Upstream Coverage

| Artifact | Path | Relevant Sections |
|---|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` | NFR-PERF-001, NFR-PERF-004, NFR-REL-001, NFR-MNT-004 |
| Functional Design | `construction/crawler-task/functional-design/domain-entities.md` | §7 Partition and Storage Strategy, §2 DynamoDB Table, Invariants INV-01 to INV-12 |
| Business Rules | `construction/crawler-task/functional-design/business-rules.md` | BR-CT-01 to BR-CT-03 (lease), BR-CT-04 to BR-CT-05 (source selection), BR-CT-23 to BR-CT-25 (integration boundaries) |
| Tech Stack | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | ECS Fargate scaling (max 5 concurrent), DynamoDB on-demand, SQS Standard, EventBridge Scheduler |

---

## 1. Horizontal Scaling Requirements and Triggers

### 1.1 Task-Level Horizontal Scaling

| ID | Requirement | Trigger | Acceptance Criteria |
|---|---|---|---|
| SCAL-CT-001 | crawler-task supports multiple concurrent task instances triggered by SQS queue depth. Default operational mode is 1 task per scheduled invocation. Burst mode allows up to 5 concurrent tasks. | CloudWatch Alarm: `ApproximateNumberOfMessagesVisible > 100` on the crawl task distribution queue for 2 consecutive 1-min periods. | When SQS depth exceeds 100 messages for 2 minutes, EventBridge rule triggers additional RunTask invocations (up to 5 total). Each task acquires work from SQS independently. Failure: queue depth stays above threshold for >10 min without additional tasks launching. |
| SCAL-CT-002 | Scale-in is automatic: tasks are one-shot and terminate after processing their batch. No explicit scale-in trigger is needed. | Task completion (exit code 0 or controlled exit). | After processing, tasks exit without waiting for new work. No idle Fargate tasks running between scheduled invocations. Failure: a task polls for work indefinitely instead of exiting. |
| SCAL-CT-003 | The daily scheduled run (single task) handles up to 50 sources and 500 items within the 900s lease. Beyond this volume, backfill runs use the SQS-triggered burst pattern. | Operator decision or automated detection: if daily run consistently reaches >80% of lease duration (>720s) for 3 consecutive days, alert recommends increasing parallelism or splitting into multiple scheduled windows. | Alert fires when 3-day P50 run duration exceeds 720s. Operator can increase MAX_CONCURRENT_SOURCES or enable burst mode. Failure: silent degradation where runs consistently approach lease timeout without alerting. |

### 1.2 Scaling Limits

| ID | Requirement | Limit | Rationale | Acceptance Criteria |
|---|---|---|---|---|
| SCAL-CT-004 | Maximum concurrent Fargate tasks for crawler workload. | 5 tasks | Prevents overwhelming crawl sources with parallel requests from same IP; bounds DynamoDB/SQS burst cost; sufficient for 250 sources (5 tasks x 50 sources each). | ECS service/task count never exceeds 5 simultaneously for the crawler task family. Failure: 6th task launches and causes source rate-limiting or DynamoDB throttling. |
| SCAL-CT-005 | Maximum sources per single task instance. | 50 sources | Fits within 900s lease with sequential processing (5 sources/min x 15 min = 75 max; 50 is conservative). | Task processes at most 50 sources per invocation. If more sources exist, remaining are picked up by next scheduled run or burst tasks. Failure: task attempts >50 sources and exceeds lease. |
| SCAL-CT-006 | DynamoDB on-demand capacity automatically scales to traffic patterns. No provisioned capacity planning needed. | On-demand: 40,000 RCU / 40,000 WCU burst (AWS default account limits). | One-shot workload pattern: zero traffic between runs, bursty during runs. On-demand eliminates capacity planning for periodic batch jobs. | Zero DynamoDB ProvisionedThroughputExceededException events. Failure: throttling due to exceeding on-demand burst capacity. |

---

## 2. Stateless Design Requirements

| ID | Requirement | Implementation | Acceptance Criteria |
|---|---|---|---|
| SCAL-CT-007 | Each task instance is fully stateless between invocations. All persistent state resides in external stores (DynamoDB for lease/dedup, PostgreSQL for content, SQS for work distribution). | No local filesystem state carried between runs; no EBS/EFS mounts; container image is immutable. | A task can be terminated at any point and replaced by a fresh instance that resumes from the last checkpointed state (cursor, lease). Failure: a second task instance cannot continue work started by a terminated first instance. |
| SCAL-CT-008 | In-process state during a run is bounded and reconstructible from external stores. | Source list loaded from PostgreSQL at startup; cursor positions loaded from crawl_source; lease held in DynamoDB; items tracked in content_item table. | After OOM kill, the replacement task loads all needed state from stores and re-processes only uncommitted work (dirty cursors per BR-CT-14). Failure: data loss or duplicate processing beyond the dedup window after task replacement. |
| SCAL-CT-009 | Task identity is established via the ECS-assigned run_id and lease_token, not via hostname, IP, or persistent identifier. | run_id passed as environment variable (ECS_RUN_ID); lease_token generated at acquisition time (random UUID). | Two tasks never share an identity. Task replacement generates a new run_id and lease_token. Failure: task reuses a previous run_id or lease_token. |
| SCAL-CT-010 | No shared filesystem, in-memory cache, or IPC mechanism between concurrent task instances. | Each Fargate task has isolated compute, memory, and ephemeral storage. Communication is exclusively via shared data stores (DynamoDB, PostgreSQL, SQS). | Two concurrent tasks (burst mode) process disjoint work without coordination beyond SQS message visibility and DynamoDB lease. Failure: task A reads state written by task B within the same run that hasn't been committed to a shared store. |
| SCAL-CT-011 | Container image contains no environment-specific configuration. All configuration is injected via environment variables or Secrets Manager at runtime. | Twelve-factor app: config in env; secrets in Secrets Manager; source registry in PostgreSQL. | The same container image runs in any environment (test, shared) without rebuilding. Failure: image contains hardcoded endpoints, credentials, or environment identifiers. |

---

## 3. Data Partitioning Approach

### 3.1 DynamoDB Partition Strategy

| ID | Requirement | Design | Acceptance Criteria |
|---|---|---|---|
| SCAL-CT-012 | DynamoDB CrawlerDeduplication table uses source_id as partition key prefix (Pattern A: `SRC#{source_id}`) ensuring even distribution across partitions. | With 10-100 sources, each source's dedup records land on a distinct partition. No hot partition from a single source dominating. | DynamoDB CloudWatch per-partition metrics show no single partition consuming >50% of total RCU/WCU. Failure: one partition exceeds 3,000 RCU/1,000 WCU sustained (DynamoDB partition throughput limit). |
| SCAL-CT-013 | Content hash dedup (Pattern B: `HASH#{content_hash}`) distributes uniformly by nature of SHA-256 hash output. | Hash-based keys provide natural uniform distribution across DynamoDB partitions. | No hot key in hash-based lookups. Failure: collision rate exceeds 0.01% (would indicate hash weakness, not a realistic scenario with SHA-256). |
| SCAL-CT-014 | Lease record (Pattern C: `LEASE#active`) is a single hot key by design but accessed at most once per task startup (acquisition) and once at shutdown (release). | Acceptable hot key pattern: 2 operations per run (every 24h by default). | Lease operations never throttle. Failure: lease operations contribute to DynamoDB throttling (impossible under normal operation pattern). |

### 3.2 PostgreSQL Partition Strategy

| ID | Requirement | Design | Acceptance Criteria |
|---|---|---|---|
| SCAL-CT-015 | `crawler.content_item` table is partitioned by `created_at` (quarterly ranges) when row count exceeds 1 million. Initial deployment uses a single unpartitioned table. | Declarative partitioning (`PARTITION BY RANGE (created_at)`) added via migration when monitoring shows >1M rows. | Partition migration is non-blocking (pg_partman or manual CREATE TABLE ... PARTITION OF). Query performance for recent items (last 90 days) remains <10ms at P95 regardless of total row count. Failure: full table scan on content_item for recent-item queries. |
| SCAL-CT-016 | `crawler.content_item_archive` holds items older than 90 days. Archive migration runs as a scheduled pg_cron job (daily at 04:00 UTC, after crawl completes). | INSERT INTO archive SELECT ... WHERE created_at < now() - interval '90 days'; DELETE from content_item matching rows. Batch of 1,000 rows per iteration. | Archive job completes within 60s for typical daily volume (≤500 rows to archive). Active content_item table stays under 90-day hot window. Failure: archive job takes >300s or locks content_item table for writes. |
| SCAL-CT-017 | `crawler.crawl_run` and `crawler.source_run_result` grow linearly (~18K rows/year for source_run_result). No partitioning needed within the 500-source/5-year planning horizon. | Index-only scans on `ix_crawl_run_scheduled_at` for dashboard queries; FK index on `source_run_result.run_id`. | Dashboard query for last 30 days of runs returns in <50ms at P95 after 5 years of data (~90K source_run_result rows). Failure: dashboard query exceeds 200ms. |

---

## 4. Queue-Based Decoupling

| ID | Requirement | Queue Design | Acceptance Criteria |
|---|---|---|---|
| SCAL-CT-018 | Crawler-task output is decoupled from downstream consumers via SQS FIFO queue (content-ingestion queue). Crawler can produce items at its own rate regardless of consumer processing speed. | SQS FIFO queue with MessageGroupId = source_id for per-source ordering. 14-day message retention. Visibility timeout = 300s for consumers. | Crawler enqueues 500 items in a single run; downstream consumer processes at 50 items/min. No backpressure on crawler. Failure: crawler blocks or slows due to consumer lag. |
| SCAL-CT-019 | Failed items (consumer processing failure after maxReceiveCount=3) are moved to a Dead Letter Queue (DLQ). DLQ depth triggers operator alert but does not block the crawler. | Separate SQS Standard DLQ. CloudWatch alarm on ApproximateNumberOfMessagesVisible > 0. | Items that fail consumer processing 3 times land in DLQ with full context (source_id, item_id, error). Crawler continues operating regardless of DLQ depth. Failure: DLQ items are lost or crawler pauses due to DLQ state. |
| SCAL-CT-020 | EventBridge Scheduler decouples crawl triggering from task execution. Schedule changes do not require task redeployment. | IaC parameter for cron expression; EventBridge evaluates schedule independently of task state. | Changing schedule from daily to every-6-hours requires only IaC parameter update and EventBridge re-deploy (no container image change). Failure: schedule change requires task definition update or code change. |
| SCAL-CT-021 | Enrichment backfill is decoupled from the main crawl pipeline. Skipped items (PERF-CT-028 budget exceeded) can be processed by a separate enrichment-backfill task triggered independently. | content_item.enrichment_status = 'skipped' or 'failed' serves as the backfill work queue (query index ix_content_item_enrichment). | Backfill task queries pending/failed items and enriches without re-crawling. Crawler run and enrichment backfill operate on independent schedules. Failure: enrichment backfill requires re-crawling the original source. |

---

## 5. Auto-Scaling Policies

| ID | Requirement | Policy | Acceptance Criteria |
|---|---|---|---|
| SCAL-CT-022 | Primary scaling mode: time-based (EventBridge Scheduler). One task per scheduled invocation is the default and sufficient for ≤ 50 sources with ≤ 500 items daily. | EventBridge Scheduler triggers ECS RunTask on cron schedule. No ECS Service auto-scaling (tasks are one-shot). | Daily schedule reliably triggers exactly one task. No missed invocations over a 30-day period. Failure: missed scheduled invocation without retry/alert. |
| SCAL-CT-023 | Secondary scaling mode: queue-depth-based (burst). When operator-initiated backfill or source additions push volume beyond single-task capacity, additional tasks are triggered by SQS queue depth. | CloudWatch Alarm (ApproximateNumberOfMessagesVisible > 100 for 2 min) -> EventBridge Rule -> ECS RunTask (up to max_tasks - running_tasks). | Backfill of 1,000 items: initial task enqueues work; queue depth alarm triggers up to 4 additional tasks; all 5 tasks process concurrently; queue drains within 30 min. Failure: queue depth alarm fires but no additional tasks launch. |
| SCAL-CT-024 | Scale-up response time: additional tasks launch within 3 minutes of alarm threshold breach. | CloudWatch evaluation period (1 min) + alarm state change + EventBridge propagation + ECS task provisioning (Fargate cold start ~30-60s). | From alarm breach to first additional task processing messages: ≤ 3 minutes. Failure: >5 minutes from alarm to task processing. |
| SCAL-CT-025 | Source count growth accommodation: system scales linearly from 10 to 500 sources without architectural changes. | 10-50 sources: single daily task. 50-250 sources: multiple daily tasks (parallel by SQS work distribution). 250-500 sources: multiple scheduled windows + burst mode. | At 100 sources, system processes all sources within 2 scheduled windows (morning + evening) without lease timeout. At 500 sources, 5 concurrent tasks each handle 100 sources. Failure: new architecture or code changes required to support 500 sources. |
| SCAL-CT-026 | DynamoDB auto-scales transparently via on-demand billing. No capacity adjustment needed as source/item volume grows. | On-demand mode: AWS automatically allocates capacity as traffic increases. | System handles 10x traffic spike (5,000 items in one run instead of 500) without DynamoDB throttling. Failure: ProvisionedThroughputExceededException during burst runs (should be impossible with on-demand). |
| SCAL-CT-027 | PostgreSQL connection scaling: connection pool max is configurable per-task without code change. Multiple concurrent tasks each maintain independent pools. | Environment variable `DB_POOL_MAX=10` (default). 5 concurrent tasks = 50 total connections max. RDS instance must support this (verify max_connections setting). | 5 concurrent tasks with DB_POOL_MAX=10 each do not exceed RDS max_connections (typically 100+ for db.t3.medium). Failure: connection refused errors due to RDS connection limit. |
| SCAL-CT-028 | Cost scaling is linear and predictable: cost per run is proportional to items processed (DynamoDB on-demand + SQS per-message + Fargate per-second + optional Bedrock per-token). | No always-on resources (zero cost between runs). Per-run cost = Fargate(duration) + DynamoDB(item_count * 2 reads + 2 writes) + SQS(item_count messages) + Bedrock(if enabled, tokens). | Monthly cost at 500 items/day ≈ $5-10 (excluding Bedrock). Monthly cost at 5,000 items/day ≈ $15-30 (excluding Bedrock). Failure: fixed costs dominate regardless of processing volume. |

---

## Review

28 scalability requirements spanning horizontal scaling triggers (SCAL-CT-001 to SCAL-CT-006), stateless design (SCAL-CT-007 to SCAL-CT-011), data partitioning (SCAL-CT-012 to SCAL-CT-017), queue-based decoupling (SCAL-CT-018 to SCAL-CT-021), and auto-scaling policies (SCAL-CT-022 to SCAL-CT-028). The design reflects the one-shot batch nature of crawler-task: scaling is event-driven (time + queue-depth) rather than request-rate-driven, and the stateless Fargate task model ensures linear horizontal scaling without coordination complexity. The 500-source growth target (NFR-PERF-004 scaling assessment) is accommodated without architectural changes. Cost scales linearly with zero baseline cost between runs, appropriate for a 2-person team managing a single shared environment.
