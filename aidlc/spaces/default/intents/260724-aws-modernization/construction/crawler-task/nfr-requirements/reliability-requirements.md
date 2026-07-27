# Reliability Requirements: crawler-task

## Upstream Coverage

| Artifact | Path | Relevant Sections |
|---|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` | NFR-REL-001 to NFR-REL-005, NFR-MNT-003, NFR-MNT-005, NFR-OPS-005 |
| Functional Design | `construction/crawler-task/functional-design/domain-entities.md` | §5 Lifecycle State Machines, Invariants INV-01 to INV-12 |
| Business Rules | `construction/crawler-task/functional-design/business-rules.md` | BR-CT-01 to BR-CT-03 (lease/recovery), BR-CT-11 to BR-CT-14 (fault isolation), BR-CT-15 to BR-CT-17 (circuit breaker) |
| Tech Stack | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | ECS Fargate, DynamoDB PITR, CloudWatch alarms |
| Security | `construction/crawler-task/nfr-requirements/security-requirements.md` | SEC-DAT-001 to SEC-DAT-005 (data protection at rest) |

---

## 1. Availability Target

| ID | Requirement | Target | Measurement | Acceptance Criteria |
|---|---|---|---|---|
| REL-CT-001 | Scheduled crawl runs complete successfully (status COMPLETED or PARTIAL with ≥ 80% sources succeeded) within a 30-day rolling window. | 99.0% success rate (≤ 3 failed runs per month out of ~30 daily runs) | `successful_runs / total_scheduled_runs` measured daily. A run is "successful" if it achieves COMPLETED or PARTIAL with ≥80% source success. | Over any 30-day window, at most 3 runs may have status=FAILED (total failure, zero sources processed). Failure: 4+ completely failed runs in a 30-day window. |
| REL-CT-002 | No single source outage causes total run failure. A run with 1 source failure and 49 source successes is PARTIAL (successful), not FAILED. | Per-source isolation (BR-CT-11) | `crawl_run.status` determination logic: COMPLETED if all sources succeed; PARTIAL if ≥1 source succeeds and ≥1 fails; FAILED only if zero sources succeed or infrastructure failure prevents any processing. | A run where 1 of 50 sources times out still processes remaining 49 sources and finishes as PARTIAL. Failure: single source failure aborts entire run. |
| REL-CT-003 | Content freshness SLA: approved sources are crawled at least once every 48 hours under normal operation. | `max(now() - last_run_at)` across enabled sources ≤ 48h | CloudWatch custom metric `source.staleness_hours` per source; alarm at >48h. | No enabled source goes >48h without a crawl attempt. Failure: enabled source with last_run_at > 48h ago without alert/response. |
| REL-CT-004 | The crawler does not contribute to user-facing service degradation. Crawler failures are invisible to end users; content catalog shows last-successful data. | Decoupled via SQS; no synchronous dependency from platform-api to crawler-task. | User-facing content API returns cached/last-known content regardless of crawler state. Failure: user sees error or empty content due to crawler being down. |

---

## 2. Circuit Breaker Settings

### 2.1 Per-Source Circuit Breaker

| ID | Requirement | Setting | Acceptance Criteria |
|---|---|---|---|
| REL-CT-005 | Consecutive failure threshold before auto-disable. | 5 consecutive failures (per BR-CT-16) | Source with consecutive_failures reaching 5 is set to enabled=false. Failure: source remains enabled after 5th consecutive failure. |
| REL-CT-006 | Failure counting: only status='failed' (complete failure) increments the counter. Partial success (some items succeeded) does not increment (per BR-CT-17). | Increment on FAILED only; reset to 0 on SUCCESS; unchanged on PARTIAL or SKIPPED. | Source that partially succeeds (7/10 items) does not increment consecutive_failures. Failure: partial success counted as failure. |
| REL-CT-007 | Recovery: auto-disabled sources require explicit operator re-enable. No automatic recovery/retry of disabled sources. | Manual re-enable via operator action (API or DB update). | Disabled source stays disabled indefinitely until operator acts. Upon re-enable, consecutive_failures counter is preserved (operator must investigate root cause). Failure: source auto-re-enables without investigation. |
| REL-CT-008 | Alert on auto-disable: structured log event `source.auto_disabled` emitted with source_id, name, consecutive_failures, last_error_code, and disabled_reason. CloudWatch alarm triggers notification. | CloudWatch Logs metric filter on `source.auto_disabled`; alarm with SNS notification. | Operator receives notification within 5 minutes of source auto-disable. Failure: source disabled without notification. |

### 2.2 External Dependency Circuit Breaker (Bedrock Enrichment)

| ID | Requirement | Setting | Acceptance Criteria |
|---|---|---|---|
| REL-CT-009 | Bedrock enrichment uses a run-level budget circuit breaker (BR-CT-22). When throttling rate exceeds 50% of calls in a sliding window of 10 calls, remaining enrichments for the run are skipped. | Sliding window: 10 calls. Threshold: 50% throttled/failed. Open state: skip remaining enrichments for this run (mark as 'skipped'). | After 5 of 10 enrichment calls return ThrottlingException, remaining items get enrichment_status='skipped'. Next run retries from fresh state. Failure: continued Bedrock calls despite sustained throttling, wasting time and risking run timeout. |
| REL-CT-010 | Bedrock timeout per call: 15 seconds. Calls exceeding timeout are cancelled and counted as failure. | Per-call timeout: 15,000 ms (asyncio.wait_for). | A Bedrock call that takes 20s is cancelled at 15s; enrichment_attempt recorded with status='timeout'; item remains valid with enrichment_status='failed'. Failure: enrichment call blocks indefinitely. |
| REL-CT-011 | Half-open recovery: at the start of each new run, the Bedrock circuit breaker resets to closed state. Each run starts with a fresh budget and fresh throttle window. | Reset on task start (new run_id). | A run that hit Bedrock budget limit yesterday does not carry that state to today's run. Failure: persistent circuit breaker state blocks enrichment across runs. |

---

## 3. Retry Policy

### 3.1 HTTP Fetch Retry (External Sources)

| ID | Requirement | Policy | Acceptance Criteria |
|---|---|---|---|
| REL-CT-012 | Transient HTTP errors (5xx, 429, connection reset, DNS timeout, TLS handshake timeout) are retried up to max_retries per source (configurable, default=3, per BR-CT-12). | Max retries: 3 (configurable per source via fetch_config.max_retries, range 0-3). | 503 response triggers 3 retry attempts before marking source as FAILED. Failure: immediate failure on first 503 without retry. |
| REL-CT-013 | Exponential backoff with jitter between retry attempts. | Base delay: configurable per source (fetch_config.backoff_base_ms, default=1000ms). Formula: `delay = backoff_base_ms * 2^attempt * (1 + random(0, 0.2))`. Delays: ~1s, ~2s, ~4s. | Retry delays increase exponentially. Third retry occurs ~7s after first failure. Jitter prevents thundering herd. Failure: fixed delays or no jitter. |
| REL-CT-014 | Non-retriable errors fail immediately without consuming retry budget. | Non-retriable: HTTP 400, 401, 403, 404, 405, 410, 451 (client errors except 429); permanent DNS failure (NXDOMAIN); TLS certificate validation failure. | A 404 response results in immediate source failure (error_code='HTTP_404') with zero retries. Failure: 404 triggers retry attempts. |
| REL-CT-015 | 429 (Too Many Requests) respects Retry-After header if present (up to 60s max). If Retry-After > 60s or absent, uses standard exponential backoff. | Retry-After parsing: integer seconds or HTTP-date. Capped at 60s to prevent single source consuming entire lease. | Source returns 429 with Retry-After: 30; task waits 30s then retries. Retry-After: 600 is capped to 60s. Failure: unbounded wait from large Retry-After value. |

### 3.2 AWS Service Retry (DynamoDB, SQS, Secrets Manager)

| ID | Requirement | Policy | Acceptance Criteria |
|---|---|---|---|
| REL-CT-016 | AWS SDK retry uses boto3/aiobotocore built-in retry with adaptive mode (responds to throttling signals). | Mode: `adaptive` (auto-adjusts retry rate based on throttle responses). Max attempts: 5. Base backoff: 100ms. | DynamoDB ProvisionedThroughputExceededException is retried up to 5 times with adaptive backoff. Failure: single throttle event causes item processing failure without retry. |
| REL-CT-017 | SQS SendMessage retry: on transient failure, retry up to 3 times before marking item as failed (not lost -- cursor not advanced per BR-CT-13). | Max attempts: 3. Backoff: 200ms, 400ms, 800ms. On exhaustion: item counted in items_failed, cursor not advanced. | SQS transient failure after 3 retries: item fails for this run but will be re-discovered on next run (cursor not advanced). Failure: item lost permanently after SQS send failure. |
| REL-CT-018 | Secrets Manager GetSecretValue retry: on failure at startup, retry 3 times then fail the task (cannot process without credentials). | Max attempts: 3. Backoff: 1s, 2s, 4s. On exhaustion: task exits with non-zero code and error event. | Secrets Manager temporary unavailability (3 failures): task exits cleanly with audit event. EventBridge retry policy triggers next attempt in 60s. Failure: task continues without credentials or hangs indefinitely. |

### 3.3 PostgreSQL Retry

| ID | Requirement | Policy | Acceptance Criteria |
|---|---|---|---|
| REL-CT-019 | PostgreSQL connection errors (connection reset, timeout, too many connections) are retried with connection pool retry logic. | Pool retry: 3 attempts with 500ms, 1000ms, 2000ms backoff. On exhaustion: source marked FAILED (DB unavailability is per-source isolation, not total task failure). | Temporary DB connection blip (reset) recovers on retry. Sustained DB unavailability fails the current source but does not crash the task. Failure: single connection reset crashes entire task. |
| REL-CT-020 | PostgreSQL serialization/deadlock errors (40001, 40P01) are retried transparently by the application with fresh transaction. | Max retries: 3. Immediate retry (no backoff needed for serialization failures). | Deadlock on content_item INSERT retries and succeeds on second attempt. Failure: serialization error propagates as unhandled exception. |

---

## 4. Health Check and Observability

### 4.1 Health Signals (No HTTP Health Endpoint per BR-CT-23)

| ID | Requirement | Signal | Acceptance Criteria |
|---|---|---|---|
| REL-CT-021 | Task liveness is indicated by CloudWatch log emission. A healthy task emits at least one structured log event every 60 seconds during processing. | CloudWatch Logs: metric filter on `heartbeat` event or any processing event. Alarm if no events for 120s during an active run. | During processing, logs flow continuously (at least 1 event/60s). Failure: task appears hung (no logs for 120s) without being terminated. |
| REL-CT-022 | Task completion is indicated by the `run.finalized` structured log event containing: run_id, status, duration_ms, source counts, item counts, and exit_reason. | CloudWatch Logs: metric filter on `run.finalized`. Alarm if scheduled run window passes without finalization event. | Every scheduled run produces exactly one `run.finalized` event. Failure: task exits without finalization event (indicates crash before finalization). |
| REL-CT-023 | ECS task status is monitored via CloudWatch Container Insights and ECS task state change events. | ECS Task State Change event (via EventBridge): captures RUNNING -> STOPPED transitions with stopCode and stoppedReason. | Unexpected task termination (OOM, infrastructure) generates an event with stopCode. CloudWatch alarm on stopCode != 'EssentialContainerExited' with exitCode 0. Failure: task killed without observable event. |
| REL-CT-024 | DynamoDB lease expiration serves as a dead-man switch. If a task crashes without releasing the lease, the next scheduled run reclaims it after TTL. | DynamoDB TTL on lease record (expires_at = acquired_at + max_run_duration). Next run's conditional PutItem succeeds after TTL. | After task crash, next scheduled run (24h later or retry in 60s) successfully acquires lease. Failure: stale lease permanently blocks future runs. |

### 4.2 Health Metrics (CloudWatch Custom Metrics)

| ID | Metric | Dimensions | Alarm Threshold | Acceptance Criteria |
|---|---|---|---|---|
| REL-CT-025 | `crawler.run.success_rate` | None (aggregate) | < 90% over 7-day window (< 6/7 runs successful) | Alarm fires when success rate drops below 90% over rolling 7 days. Failure: degraded success rate without alert. |
| REL-CT-026 | `crawler.run.duration_ms` | run_id | P95 > 720,000 ms (80% of 900s lease) over 3 consecutive runs | Alarm fires when 3 consecutive runs exceed 80% of lease. Indicates need for scaling or investigation. Failure: runs consistently near timeout without alert. |
| REL-CT-027 | `crawler.source.failure_rate` | source_id | Any source with 3 consecutive failures (pre-circuit-breaker alert) | Warning alarm at 3 failures (before auto-disable at 5). Allows proactive investigation. Failure: no early warning before auto-disable. |
| REL-CT-028 | `crawler.items.enqueue_failure_rate` | None (aggregate) | > 5% of items fail enqueue in a single run | Indicates SQS or validation issue requiring investigation. Failure: high enqueue failure rate without alert. |
| REL-CT-029 | `crawler.dlq.depth` | queue_name | > 0 messages | Any DLQ message triggers alert (indicates consumer processing failure, not crawler failure, but relevant for end-to-end reliability). Failure: DLQ messages accumulate without operator awareness. |

---

## 5. Graceful Degradation Behaviors

| ID | Scenario | Degraded Behavior | User Impact | Acceptance Criteria |
|---|---|---|---|---|
| REL-CT-030 | Bedrock enrichment unavailable (throttled, error, or budget exceeded). | Items are stored and enqueued without enrichment (enrichment_status='skipped' or 'failed'). Content is fully discoverable but lacks AI-generated tags/summary. Backfill processes skipped items later. | Content appears in catalog without AI tags/categories. Search by AI-generated attributes unavailable until backfill. | Content catalog shows items with null enrichment fields. No error to user. Failure: enrichment failure prevents item from appearing in catalog. |
| REL-CT-031 | Single source endpoint permanently unreachable (domain expired, terms violation). | Source fails with consecutive_failures incrementing. After 5 failures, auto-disabled. Other sources continue normally. Content from that source ages out of freshness. | Content from disabled source becomes stale (last successful crawl data remains). Other sources unaffected. | Auto-disable fires; staleness alert on that source triggers operator investigation. Failure: one broken source degrades all content freshness. |
| REL-CT-032 | DynamoDB temporarily throttled (burst exceeds on-demand scaling speed). | SDK adaptive retry handles brief throttling transparently. Sustained throttling causes some dedup checks to fail; affected items are conservatively treated as new (potential duplicate to downstream, handled by consumer idempotency). | No direct user impact. Potential brief duplicate in content catalog (resolved by consumer dedup). | Items still enqueue (fail-open for dedup on DynamoDB unavailability). Consumer handles potential duplicates via its own dedup. Failure: DynamoDB throttling causes item loss. |
| REL-CT-033 | PostgreSQL temporarily unavailable (failover, restart). | Current source fails (per REL-CT-019 retry exhaustion). Task continues to next sources (per BR-CT-11 isolation). Content items for failed sources are not lost (cursor not advanced per BR-CT-13); re-attempted next run. | No direct user impact (existing content remains served). New content from affected sources delayed by one crawl cycle. | Task finishes as PARTIAL with affected sources marked FAILED. Next run re-processes from last clean cursor. Failure: PostgreSQL blip crashes entire task or loses items. |
| REL-CT-034 | SQS temporarily unavailable. | Affected items fail enqueue (per REL-CT-017). Cursor not advanced. Items re-discovered next run. Dedup records not written (per BR-CT-10), ensuring retry. | Content delivery to downstream consumers delayed. No data loss. | Items appear in next successful run. Consumer eventually receives all content. Failure: SQS failure causes permanent item loss. |
| REL-CT-035 | Task approaches lease deadline during processing. | Task stops starting new sources when remaining time < warning_buffer (60s per BR-CT-02). Finalizes in-progress source (best effort), writes partial results, releases lease. | Some sources not processed this run; processed in next scheduled run. No data loss. | Run finishes as PARTIAL with sources_attempted < total_enabled_sources. Unprocessed sources have unchanged cursors for next run. Failure: task starts new source near deadline and gets killed mid-processing. |
| REL-CT-036 | Container OOM killed during processing. | Task terminates without graceful shutdown. DynamoDB lease expires via TTL. Dirty cursor (is_clean=false) triggers re-fetch on next run (per BR-CT-14). Dedup store prevents re-enqueuing already-processed items. | Same as lease deadline: some sources delayed one cycle. At-most one page of duplicate processing (handled by dedup). | Next run detects dirty cursor, re-fetches from last clean position, dedup filters already-seen items. Failure: OOM causes permanent data loss or duplicate items reaching end users. |

---

## 6. Backup and Restore Requirements

| ID | Requirement | Strategy | RPO | RTO | Acceptance Criteria |
|---|---|---|---|---|---|
| REL-CT-037 | DynamoDB CrawlerDeduplication table: point-in-time recovery (PITR) enabled with 35-day retention. | AWS-native PITR. Restore creates new table; application config updated to point to restored table. | 1 second (continuous backup) | < 4 hours (table restore + config update + validation) | PITR restore tested: restored table contains expected dedup records from a known point in time. Application resumes with restored table. Failure: PITR restore fails or produces inconsistent data. |
| REL-CT-038 | PostgreSQL crawler schema: covered by RDS automated backups (daily snapshot + transaction log archiving). | RDS automated backup with 7-day retention (per NFR-OPS-005). Point-in-time restore to any second within retention window. | 5 minutes (WAL archiving interval) | < 4 hours (RDS restore + connection update + validation per NFR-REL-002) | RDS point-in-time restore tested: content_item data consistent with expected state at restore point. Application reconnects after restore. Failure: data loss exceeds 5-minute RPO window. |
| REL-CT-039 | SQS messages in transit: no backup needed. At-least-once delivery with DLQ ensures no permanent message loss. Crawler cursor design ensures re-discovery of unacknowledged items. | Inherent reliability via SQS durability (messages replicated across AZs) + crawler retry design (cursor not advanced until SQS ACK). | 0 (messages are durable in SQS) | 0 (SQS is managed, auto-recovers) | SQS regional outage: crawler fails to enqueue (per REL-CT-034 degradation), retries next run. No backup/restore action needed. Failure: SQS loses acknowledged messages (AWS SLA violation, not application responsibility). |
| REL-CT-040 | Crawler source configuration (crawl_source table): backed up with PostgreSQL (REL-CT-038). Additionally, source definitions are version-controlled in IaC/seed scripts. | Dual: DB backup + IaC seed data. IaC is source of truth for source definitions; DB is runtime state (cursors, counters). | 0 for definitions (IaC), 5 minutes for runtime state (DB) | < 1 hour for source re-seed from IaC; < 4 hours for full DB restore | Source configuration can be re-seeded from IaC (losing only cursor state, which is recoverable via DynamoDB dedup -- items won't be re-enqueued as duplicates). Failure: source configuration unrecoverable after DB loss. |
| REL-CT-041 | Disaster recovery scenario: complete loss of all crawler state (DynamoDB + PostgreSQL crawler schema). | Re-seed sources from IaC. DynamoDB PITR or fresh table (dedup records rebuild organically; duplicates handled by downstream consumer idempotency for one cycle). PostgreSQL restore from backup. | 24 hours (per NFR-REL-003) | < 4 hours (per NFR-REL-002) | Full DR rehearsal: delete all crawler state, restore from backups, verify next crawl run succeeds with at most one cycle of duplicate content (handled by consumer). Failure: restoration takes >4 hours or produces unrecoverable data inconsistency. |
| REL-CT-042 | Backup validation: monthly automated restore test verifies DynamoDB PITR and PostgreSQL backup integrity. | Scheduled test: restore to ephemeral resources, run integrity checks (row counts, referential integrity, dedup consistency), tear down. | N/A (validation test) | N/A (validation test) | Monthly test produces pass/fail report. Any failure triggers alert and investigation. Failure: backup corruption discovered only during actual disaster recovery. |

---

## Review

42 reliability requirements spanning availability targets (REL-CT-001 to REL-CT-004), circuit breaker settings (REL-CT-005 to REL-CT-011), retry policies (REL-CT-012 to REL-CT-020), health check and observability (REL-CT-021 to REL-CT-029), graceful degradation (REL-CT-030 to REL-CT-036), and backup/restore (REL-CT-037 to REL-CT-042). Requirements are calibrated for a batch processing service: availability means "scheduled runs succeed" (99.0% target = ≤3 total failures/month) rather than uptime percentage. The circuit breaker design (5 consecutive failures to auto-disable) aligns with BR-CT-15 to BR-CT-17. Retry policies distinguish transient vs permanent failures across all integration points. Graceful degradation ensures partial-failure isolation (core design principle from BR-CT-11) with fail-open behavior for non-critical paths (enrichment) and fail-safe behavior for data integrity (cursor advancement). Backup/restore targets align with NFR-REL-002 (RTO 4h) and NFR-REL-003 (RPO 24h) while providing tighter guarantees where the technology supports them (DynamoDB PITR: 1s RPO; PostgreSQL WAL: 5min RPO).
