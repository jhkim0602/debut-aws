# Business Rules -- crawler-task

## Upstream Coverage

| Artifact | Path | Relevant Sections |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` | UoW-15 |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-CRW-001 through FR-CRW-006 |
| Components | `inception/application-design/components.md` | D5, U6, Section 5 |
| Component Methods | `inception/application-design/component-methods.md` | N/A (library-level) |
| Services | `inception/application-design/services.md` | S5 Section 8, Communication Contract Section 9, Flow 10.8 |

---

## Overview

These rules govern the crawler-task (D5/S5) execution boundary: run lease acquisition, source selection and ordering, SSRF protection, fetch behavior, deduplication, partial failure handling, circuit breakers, content validation, enrichment, and integration boundaries. Each rule is enforced within the one-shot Fargate task process; none are delegated to downstream consumers or external services.

---

## Run Lease and Concurrency

### BR-CT-01 -- Single Concurrent Run Guard

| Aspect | Detail |
|---|---|
| **Statement** | At most one crawl run may be active (status = 'running') at any given time. The task acquires exclusive access via a DynamoDB conditional PutItem on the lease record before any source processing begins. |
| **Rationale** | Prevents duplicate item discovery, duplicate SQS messages, and source cursor corruption from overlapping executions. EventBridge Scheduler may retry or fire overlapping invocations. |
| **Scope** | Enforced at task startup in the LeaseManager service (DynamoDB CAS + PostgreSQL partial unique index as backup). |
| **Pass criterion** | Given a running task A, when task B starts and attempts lease acquisition, then task B receives ConditionalCheckFailedException, logs `LEASE_CONFLICT`, and exits with code 0 within 5 seconds of startup. |
| **Fail criterion** | Two tasks simultaneously hold `status = 'running'` in crawl_run, or two tasks process sources concurrently within the same schedule window. |

### BR-CT-02 -- Lease Duration Bound

| Aspect | Detail |
|---|---|
| **Statement** | The lease `expires_at` is set to `acquired_at + max_run_duration_seconds` (configurable, default 900s). The task must self-terminate processing when `now() >= lease_expires_at - warning_buffer_seconds` (default 60s). |
| **Rationale** | Ensures the next scheduled invocation can reclaim a stale lease without manual intervention. Prevents zombie tasks from blocking the schedule indefinitely. |
| **Scope** | LeaseManager sets expiry at acquisition; the main processing loop checks the deadline before each source. |
| **Pass criterion** | Given max_run_duration=900s and warning_buffer=60s, when 840s have elapsed since lease acquisition, the task stops processing new sources, finalizes partial results, and exits. |
| **Fail criterion** | A task processes sources beyond its lease_expires_at, or the lease_expires_at exceeds the polling_interval_minutes of the triggering schedule. |

### BR-CT-03 -- Lease Release on Normal Completion

| Aspect | Detail |
|---|---|
| **Statement** | On normal task completion (COMPLETED or PARTIAL), the lease record is deleted via conditional DeleteItem (condition: `lease_token = :expected_token`). On abnormal termination (OOM, SIGKILL), the lease auto-expires via DynamoDB TTL. |
| **Rationale** | Releases the lock immediately for the next schedule window when the task completes normally. TTL handles crash recovery without operator intervention. |
| **Scope** | Finalization step in the main task orchestrator. |
| **Pass criterion** | After task exit, the DynamoDB lease record is absent (normal) or auto-removed within TTL (crash). The next scheduled run acquires the lease without conflict. |
| **Fail criterion** | A completed task leaves a lease record that blocks the next invocation until TTL expiry. |

---

## Source Selection and Ordering

### BR-CT-04 -- Enabled Sources Only

| Aspect | Detail |
|---|---|
| **Statement** | Only sources with `enabled = true` are fetched in a crawl run. Disabled sources are recorded in source_run_result with `status = 'skipped'` and their cursors are not modified. |
| **Rationale** | Respects operator decisions to disable sources (circuit breaker, terms violation, structural change). Provides audit trail of skipped sources per run. |
| **Scope** | Source loader query filter in the SourceRegistry service. |
| **Pass criterion** | Given sources A (enabled=true) and B (enabled=false), a run produces source_run_result for both, with B.status='skipped' and B.cursor_advanced=false. |
| **Fail criterion** | A disabled source is fetched, or a disabled source has no source_run_result record for the run. |

### BR-CT-05 -- Processing Order by Health

| Aspect | Detail |
|---|---|
| **Statement** | Enabled sources are processed in ascending `consecutive_failures` order, with ties broken by `last_run_at ASC` (least recently processed first). |
| **Rationale** | Prioritizes healthy sources when the run may hit the time limit. Ensures maximum throughput of successful items before potentially slow/failing sources consume the lease window. |
| **Scope** | ORDER BY clause in the source loader query. |
| **Pass criterion** | Given sources with consecutive_failures [0, 2, 4], they are processed in that order regardless of source_id or name. |
| **Fail criterion** | A source with consecutive_failures=4 is processed before a source with consecutive_failures=0. |

### BR-CT-06 -- Runtime SSRF Validation

| Aspect | Detail |
|---|---|
| **Statement** | Before each HTTP request (including redirect hops), the resolved IP address(es) are validated against a blocklist: RFC 1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16), link-local (169.254.0.0/16), loopback (127.0.0.0/8), and IPv6 equivalents (::1, fc00::/7, fe80::/10). DNS rebinding is mitigated by resolving DNS once and pinning the IP for the request. |
| **Rationale** | Prevents SSRF attacks where a source endpoint or redirect chain targets internal infrastructure (VPC metadata endpoint, internal services, database). |
| **Scope** | FetchEngine SSRF guard, invoked pre-request and on each redirect. |
| **Pass criterion** | A source with endpoint resolving to 169.254.169.254 is blocked with error_code='SSRF_BLOCKED' and no HTTP request is sent. A redirect from a public IP to 10.0.0.1 is also blocked mid-chain. |
| **Fail criterion** | Any HTTP request reaches a private/link-local/loopback IP address. |

---

## Deduplication

### BR-CT-07 -- Primary Deduplication by Source+ExternalId

| Aspect | Detail |
|---|---|
| **Statement** | Before enqueuing a content item, the task queries DynamoDB for key `pk=SRC#{source_id}, sk=EXT#{external_id}`. If found, the item is marked `deduplication_method = 'duplicate_id'` and not enqueued. |
| **Rationale** | RSS/Atom feeds include items from previous fetches. The source-scoped external ID (GUID, entry ID) is the most reliable dedup signal for the same source. |
| **Scope** | DeduplicationService, primary check before secondary. |
| **Pass criterion** | An item with the same source_id+external_id as a previously seen item within the TTL window is skipped with `duplicate_id` and not sent to SQS. |
| **Fail criterion** | A duplicate item (same source+externalId, within TTL) is enqueued to SQS. |

### BR-CT-08 -- Secondary Deduplication by ContentHash

| Aspect | Detail |
|---|---|
| **Statement** | If primary dedup passes, the task queries DynamoDB for key `pk=HASH#{content_hash}, sk=META`. If found, the item is marked `deduplication_method = 'duplicate_hash'` and not enqueued. |
| **Rationale** | Catches cross-source duplicates: the same article syndicated across multiple RSS feeds with different external IDs. Content hash is computed from canonicalized text, not raw HTTP response. |
| **Scope** | DeduplicationService, secondary check after primary passes. |
| **Pass criterion** | Article X from source A (externalId=guid-1) and the same article from source B (externalId=guid-2) produce the same content_hash. The second discovery is skipped. |
| **Fail criterion** | The same content is enqueued twice from different sources. |

### BR-CT-09 -- Deduplication Window TTL

| Aspect | Detail |
|---|---|
| **Statement** | Deduplication records expire after a configurable TTL (default 30 days, minimum 1 day, maximum 365 days). Items beyond the TTL window are eligible for re-discovery and re-ingestion. |
| **Rationale** | Bounds storage cost. Content that has been significantly updated after the TTL window may legitimately need re-processing. Prevents unbounded DynamoDB growth. |
| **Scope** | DynamoDB TTL attribute `expires_at`; configurable per source via `crawl_source.fetch_config` or global default. |
| **Pass criterion** | An item first seen 31 days ago (with default 30-day TTL) is not found in the dedup store and is treated as new. |
| **Fail criterion** | An expired dedup record blocks re-discovery, or dedup records accumulate without expiration. |

### BR-CT-10 -- Dedup Record Written After SQS ACK

| Aspect | Detail |
|---|---|
| **Statement** | The deduplication record (both primary and secondary keys) is written to DynamoDB only after receiving a successful SendMessage response from SQS. If SQS send fails, no dedup record is created. |
| **Rationale** | Ensures at-least-once delivery. If enqueue fails and no dedup record exists, the item will be retried on the next run. Writing dedup before enqueue would cause data loss on SQS failure. |
| **Scope** | EnqueueService, post-SQS-ACK step. |
| **Pass criterion** | Given an SQS SendMessage failure for item X, the next run re-discovers item X and attempts enqueue again. |
| **Fail criterion** | A dedup record exists for an item that was never successfully enqueued to SQS. |

---

## Partial Failure Isolation

### BR-CT-11 -- Per-Source Fault Isolation

| Aspect | Detail |
|---|---|
| **Statement** | A failure (fetch error, parse error, timeout) for source A must not abort, delay, or affect the processing of source B. Each source is processed in an isolated error boundary. Unhandled exceptions within a source are caught, logged, and result in `status = 'failed'` for that source only. |
| **Rationale** | Maximizes crawl yield. A single unreliable source must not prevent healthy sources from being processed. FR-CRW-003 mandates isolation. |
| **Scope** | Per-source try/catch boundary in the main processing loop. |
| **Pass criterion** | Given source A throwing an unhandled exception during parse, sources B and C (processed after A) complete successfully with their items enqueued. |
| **Fail criterion** | Source A's exception propagates to abort the entire run or skip subsequent sources. |

### BR-CT-12 -- Transient Error Retry with Backoff

| Aspect | Detail |
|---|---|
| **Statement** | On transient HTTP errors (5xx, 429, connection timeout, connection reset, DNS timeout), the task retries up to `fetch_config.max_retries` (0-3) with exponential backoff: delay = `backoff_base_ms * 2^attempt` with 20% jitter. Non-retriable errors (4xx except 429, TLS handshake failure, permanent DNS failure) are recorded immediately without retry. |
| **Rationale** | Transient network issues and rate limiting are common for public sources. Bounded retry with backoff respects source servers while improving resilience. Permanent failures should fail fast. |
| **Scope** | FetchEngine retry loop. |
| **Pass criterion** | A 503 response triggers up to max_retries attempts with increasing delays; after exhaustion, the source is marked FAILED with `error_code = 'MAX_RETRIES_EXCEEDED'`. A 404 fails immediately with `error_code = 'HTTP_404'`. |
| **Fail criterion** | A 404 triggers retry, or a 503 fails without attempting retry, or retry delays do not increase exponentially. |

### BR-CT-13 -- Cursor Advancement Requires Enqueue Success

| Aspect | Detail |
|---|---|
| **Statement** | The source cursor is advanced only when: (a) at least one item from the current page/batch was successfully enqueued to SQS, OR (b) all items from the page are confirmed duplicates (zero new items but all recognized). If zero items were enqueued AND the page contained non-duplicate items that failed validation/enqueue, the cursor MUST NOT advance. |
| **Rationale** | At-least-once delivery guarantee. Advancing the cursor past items that failed enqueue would permanently lose those items. Re-processing already-seen items is bounded by the dedup store. |
| **Scope** | CursorManager, post-enqueue decision. |
| **Pass criterion** | Given 10 items on a page where 3 enqueue successfully and 7 fail SQS send, the cursor advances past the 3 successful items (if ordered) or does not advance at all (if unordered page). |
| **Fail criterion** | Cursor advances past items that were never successfully enqueued or confirmed as duplicates. |

### BR-CT-14 -- Dirty Cursor Recovery

| Aspect | Detail |
|---|---|
| **Statement** | If a task terminates abnormally (OOM, SIGKILL, deadline exceeded) while processing a source, the cursor's `is_clean` flag remains `false` (it is set to `true` only on successful cursor write). The next run detects `is_clean = false` and re-fetches from the last clean cursor position, accepting potential re-processing of already-enqueued items (handled by dedup). |
| **Rationale** | Crash recovery without data loss. The dedup store prevents actual duplicates from reaching downstream. The cost is bounded re-processing of at most one page/batch per source. |
| **Scope** | CursorManager on startup (dirty check) and on successful cursor flush (clean write). |
| **Pass criterion** | After an OOM kill during source C processing, the next run re-fetches source C from its last clean cursor and dedup-filters already-seen items. |
| **Fail criterion** | After a crash, the next run skips items that were never enqueued because the cursor was advanced by the crashed process. |

---

## Circuit Breaker

### BR-CT-15 -- Consecutive Failure Counting

| Aspect | Detail |
|---|---|
| **Statement** | `consecutive_failures` increments by 1 for each run where a source's result is `status = 'failed'`. It resets to 0 when a source achieves `status = 'success'`. `status = 'partial'` does NOT increment the counter (some items succeeded). `status = 'skipped'` does not modify the counter. |
| **Rationale** | Distinguishes between consistently broken sources (endpoint removed, terms changed) and transiently degraded sources. Partial success indicates the source is at least partially functional. |
| **Scope** | Source status update logic in the main processing loop. |
| **Pass criterion** | Source with consecutive_failures=3 fails again: counter becomes 4. Same source succeeds on next run: counter becomes 0. Source is skipped: counter remains unchanged. |
| **Fail criterion** | Counter increments on partial success, or does not increment on full failure, or does not reset on success. |

### BR-CT-16 -- Auto-Disable at Threshold

| Aspect | Detail |
|---|---|
| **Statement** | When `consecutive_failures` reaches 5, the source is automatically set to `enabled = false` with `disabled_reason = 'auto_disabled: 5 consecutive failures'`. An observability alert event (`source.auto_disabled`) is emitted. Re-enabling requires explicit operator action (API call or direct DB update); there is no automatic re-enable. |
| **Rationale** | Prevents the crawler from wasting time and network resources on persistently broken sources. Explicit re-enable ensures an operator has investigated the root cause. FR-CRW-006 mandates this. |
| **Scope** | Failure counter update logic; alert emission to structured log. |
| **Pass criterion** | Source with consecutive_failures=4 fails: counter=5, enabled=false, disabled_reason set, `source.auto_disabled` event emitted. |
| **Fail criterion** | Source reaches consecutive_failures=5 but remains enabled, or auto-re-enables without operator action. |

### BR-CT-17 -- Partial Success Does Not Trigger Circuit Breaker

| Aspect | Detail |
|---|---|
| **Statement** | A source with `status = 'partial'` (some items succeeded, some failed) does not increment `consecutive_failures`. Only complete failure increments. |
| **Rationale** | A feed with 9/10 items successfully enqueued and 1 malformed item should not count as a failure. The source is fundamentally functional. Individual item failures are tracked separately in content_item records. |
| **Scope** | Conditional logic in failure counter update. |
| **Pass criterion** | Source processes 10 items, enqueues 7, fails 3 validation: status='partial', consecutive_failures unchanged, source remains enabled. |
| **Fail criterion** | Partial success increments consecutive_failures or triggers auto-disable. |

---

## Content Validation

### BR-CT-18 -- URL Scheme Restriction

| Aspect | Detail |
|---|---|
| **Statement** | Content item URLs must have scheme `http` or `https`. Items with any other scheme (`javascript:`, `data:`, `ftp:`, `file:`, `mailto:`, `tel:`, empty, or malformed) are rejected before enqueue. Rejected items are counted in `items_failed` with `error_code = 'INVALID_URL_SCHEME'`. |
| **Rationale** | Prevents injection of XSS payloads, data-URI exploits, and protocol-confusion attacks into downstream consumers. Only web-accessible URLs have meaning in a content catalog. |
| **Scope** | ContentValidator, pre-enqueue validation step. |
| **Pass criterion** | An item with url='javascript:alert(1)' is rejected, not enqueued, counted in items_failed. An item with url='https://example.com/post' passes. |
| **Fail criterion** | A non-http(s) URL item reaches the SQS ingestion queue. |

### BR-CT-19 -- Payload Size Enforcement

| Aspect | Detail |
|---|---|
| **Statement** | `raw_payload` JSON-serialized must not exceed 65,536 bytes. Payloads exceeding this limit are truncated by removing the `content` field first (largest typical field), then `metadata`, preserving structural keys. A `_truncated: true` and `_original_bytes: N` are appended. Truncated items ARE enqueued; they are not dropped. |
| **Rationale** | SQS message size limit is 256KB but bounded payloads prevent downstream memory pressure and ensure predictable processing time. Truncation preserves the item's identity and routing metadata. |
| **Scope** | PayloadSanitizer, post-parse pre-enqueue. |
| **Pass criterion** | A 120KB raw item is truncated to under 64KB with `_truncated: true`, enqueued successfully. A 30KB item passes unchanged without the marker. |
| **Fail criterion** | A payload exceeding 64KB is enqueued without truncation, or a truncated item is dropped instead of enqueued. |

### BR-CT-20 -- No Secrets in Stored Configuration

| Aspect | Detail |
|---|---|
| **Statement** | `fetch_config.headers` must not contain keys matching (case-insensitive): `authorization`, `x-api-key`, `cookie`, `x-auth-token`, `proxy-authorization`. Values must not match patterns: `/^Bearer /`, `/^Basic /`, `/^AWS4-HMAC/`, `/^AKIA/`. Secrets are injected at runtime from AWS Secrets Manager via the task execution role, keyed by source_id. |
| **Rationale** | Credentials stored in application tables are exfiltration targets. Runtime injection from Secrets Manager with IAM-scoped access ensures secret rotation without application redeployment and limits blast radius. |
| **Scope** | Source creation/update validation in SourceRegistry; runtime secret injection in FetchEngine. |
| **Pass criterion** | An attempt to create a source with header `Authorization: Bearer xyz` is rejected with HTTP 422. A source that requires auth has its token injected from Secrets Manager at fetch time. |
| **Fail criterion** | A secret header value is persisted in `crawl_source.fetch_config`. |

---

## Enrichment

### BR-CT-21 -- Enrichment Is Optional and Non-Blocking

| Aspect | Detail |
|---|---|
| **Statement** | Bedrock enrichment (classification, summary, tagging) is invoked only when the global feature flag `ENRICHMENT_ENABLED=true` is set. Enrichment failure does not fail the content item or the source. The canonical content record and SQS message are complete and valid regardless of enrichment outcome. FR-CRW-004 mandates this. |
| **Rationale** | Enrichment is a value-add enhancement. Its failure must never cause data loss or mask the successful extraction of raw content. The enrichment pipeline can be independently retried or backfilled. |
| **Scope** | EnrichmentService, invoked post-enqueue; result written to content_item.enrichment_result. |
| **Pass criterion** | With enrichment enabled but Bedrock throttled, items are enqueued with `enrichment_status='failed'`, source status remains 'success', and the item is fully discoverable in the content catalog. |
| **Fail criterion** | Enrichment failure changes source_run_result.status to 'failed' or prevents item enqueue. |

### BR-CT-22 -- Enrichment Budget and Rate Limiting

| Aspect | Detail |
|---|---|
| **Statement** | Enrichment calls are rate-limited to `ENRICHMENT_MAX_CALLS_PER_RUN` (default 100) and `ENRICHMENT_MAX_TOKENS_PER_RUN` (default 500,000). When either limit is reached, remaining items are marked `enrichment_status = 'skipped'` for that run. A backfill mechanism can process skipped items in subsequent runs. |
| **Rationale** | Controls Bedrock cost per run. Prevents a run with many new items from exhausting the Bedrock token budget or hitting account-level throttles. |
| **Scope** | EnrichmentService budget tracker. |
| **Pass criterion** | A run discovers 200 new items with enrichment enabled (max_calls=100). First 100 items are enriched; remaining 100 are enqueued with `enrichment_status='skipped'`. |
| **Fail criterion** | All 200 items attempt enrichment, exceeding the budget. |

---

## Integration Boundaries

### BR-CT-23 -- No HTTP Server

| Aspect | Detail |
|---|---|
| **Statement** | The crawler-task MUST NOT expose any HTTP endpoint, health check listener, or long-running socket. It is strictly a run-to-completion batch process triggered by ECS RunTask from EventBridge Scheduler. |
| **Rationale** | Separation of concerns. User-facing API requests are served by platform-api (S2). The crawler has no user-facing interface and exits after processing. This isolation prevents crawler failures from impacting user request handling. |
| **Scope** | Architectural constraint; no HTTP framework dependency in task code. |
| **Pass criterion** | The container image has no EXPOSE directive; the task definition has no port mappings; no HTTP library is imported for serving (client-only HTTP is permitted). |
| **Fail criterion** | Any network listener is started during task execution. |

### BR-CT-24 -- Shared Library, Isolated Execution

| Aspect | Detail |
|---|---|
| **Statement** | The crawler-task reuses the content-ingestion library (U6) for safe fetch, parsing, canonicalization, and dedup logic. However, it maintains its own: IAM role, ECS task definition, schedule configuration, DynamoDB access, SQS queue permissions, and CloudWatch log group. Failures in D5 must not affect D4 (ai-job-worker) resources or quotas. |
| **Rationale** | Library reuse avoids code duplication. Execution isolation ensures crawler failures (e.g., runaway fetch, DynamoDB throttle) do not degrade the user-facing job processing pipeline. |
| **Scope** | Infrastructure boundary enforced by separate IAM roles, resource tags, and CloudWatch alarms. |
| **Pass criterion** | D5 IAM role cannot write to D4's SQS queue or DynamoDB table. D5 CloudWatch metric alarms are distinct from D4's. |
| **Fail criterion** | D5 shares an IAM role with D4, or D5 throttling causes D4 job processing delays. |

### BR-CT-25 -- Downstream Contract: SQS Message Schema

| Aspect | Detail |
|---|---|
| **Statement** | Items enqueued to the ingestion queue MUST conform to the versioned message schema owned by data-contracts (U7). The message body is a JSON object containing: `schema_version`, `item_id`, `source_id`, `run_id`, `external_id`, `content_hash`, `url`, `title`, `published_at`, `raw_payload`, `enrichment` (nullable), and `metadata`. The `MessageGroupId` is `source_id` (FIFO queue ordering per source). The `MessageDeduplicationId` is `item_id`. |
| **Rationale** | Decouples crawler evolution from downstream consumer assumptions. Schema versioning allows backward-compatible changes without coordinated deployments. |
| **Scope** | EnqueueService message serializer; schema validated by U7 JSON Schema. |
| **Pass criterion** | Every SQS message validates against the U7 content-item-message JSON Schema v1. Consumers can deserialize without version negotiation. |
| **Fail criterion** | A message is sent that does not conform to the declared schema version, or fields are missing/null when the schema requires them. |

---

## Review

Twenty-five business rules spanning run lease and concurrency (BR-CT-01 through BR-CT-03), source selection (BR-CT-04 through BR-CT-06), deduplication (BR-CT-07 through BR-CT-10), partial failure isolation (BR-CT-11 through BR-CT-14), circuit breaker (BR-CT-15 through BR-CT-17), content validation (BR-CT-18 through BR-CT-20), enrichment (BR-CT-21 through BR-CT-22), and integration boundaries (BR-CT-23 through BR-CT-25). Each rule includes a testable pass and fail criterion suitable for direct translation into unit/integration test assertions. Rules trace to FR-CRW-001 through FR-CRW-006 and the S5/D5/U6 architectural constraints from Application Design.

**Verdict**: READY -- Opus 4.6 max quality pass
