# Domain Entities -- crawler-task

## Upstream Coverage

| Artifact | Path | Relevant Sections |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` | UoW-15 |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-CRW-001 through FR-CRW-006 |
| Components | `inception/application-design/components.md` | D5, U6, Section 5 |
| Component Methods | `inception/application-design/component-methods.md` | N/A (library-level; no HTTP methods) |
| Services | `inception/application-design/services.md` | S5 Section 8, Communication Contract Section 9, Flow 10.8 |

---

## Overview

The crawler-task is a one-shot ECS Fargate Task (D5) with no persistent HTTP server. It reuses the content-ingestion library (U6) for safe fetch, parsing, deduplication, and enrichment adapters. State persists in PostgreSQL (owned tables below) and DynamoDB (deduplication store). The domain model covers: crawl sources, execution runs with leases, discovered content items, deduplication records, enrichment state, and schedule metadata.

All tables reside in the `crawler` schema within the shared PostgreSQL instance. The DynamoDB table is a single-table design for deduplication lookups.

---

## 1. PostgreSQL Tables

### 1.1 `crawler.crawl_source`

The aggregate root for an approved content source. Owns cursor state, fetch configuration, and circuit-breaker counters.

| Column | Type | Constraints | Default | Notes |
|---|---|---|---|---|
| `source_id` | `uuid` | `PRIMARY KEY` | `gen_random_uuid()` | Immutable after creation |
| `name` | `varchar(128)` | `NOT NULL`, `UNIQUE` | -- | Human-readable label; unique across all sources |
| `kind` | `varchar(16)` | `NOT NULL`, `CHECK (kind IN ('rss','atom','json_feed','html_scrape'))` | -- | Determines parser strategy |
| `endpoint` | `text` | `NOT NULL`, `CHECK (endpoint ~ '^https://')` | -- | Must be HTTPS; no private CIDR |
| `polling_interval_minutes` | `smallint` | `NOT NULL`, `CHECK (polling_interval_minutes BETWEEN 15 AND 10080)` | `1440` | 15 min to 7 days |
| `enabled` | `boolean` | `NOT NULL` | `true` | `false` skips source; does not delete cursor |
| `fetch_config` | `jsonb` | `NOT NULL` | `'{}'::jsonb` | See FetchConfig contract below |
| `cursor_state` | `jsonb` | `NOT NULL` | `'{"kind":"none","value":null,"captured_at":null,"is_clean":true}'::jsonb` | See SourceCursor contract |
| `last_run_at` | `timestamptz` | -- | `NULL` | Updated on each run attempt |
| `last_run_status` | `varchar(16)` | `CHECK (last_run_status IN ('never_run','success','partial','failed'))` | `'never_run'` | |
| `consecutive_failures` | `smallint` | `NOT NULL`, `CHECK (consecutive_failures >= 0)` | `0` | Reset to 0 on success |
| `disabled_reason` | `text` | -- | `NULL` | Set when auto-disabled or operator-disabled |
| `created_at` | `timestamptz` | `NOT NULL` | `now()` | Immutable |
| `updated_at` | `timestamptz` | `NOT NULL` | `now()` | Trigger-managed |

**Indexes:**

| Name | Columns | Type | Purpose |
|---|---|---|---|
| `pk_crawl_source` | `source_id` | B-tree (PK) | Primary lookup |
| `ix_crawl_source_enabled_failures` | `enabled, consecutive_failures` | B-tree | Source selection ordering |
| `uq_crawl_source_name` | `name` | Unique | Human name uniqueness |
| `ix_crawl_source_kind` | `kind` | B-tree | Filter by source type |

**Trigger:** `trg_crawl_source_updated_at` -- sets `updated_at = now()` on UPDATE.

---

### 1.2 `crawler.crawl_run`

Represents a single Fargate task execution. Exactly one row with `status = 'running'` may exist at any time (enforced by partial unique index). Owns the run lease.

| Column | Type | Constraints | Default | Notes |
|---|---|---|---|---|
| `run_id` | `uuid` | `PRIMARY KEY` | -- | Passed as `ECS_RUN_ID` env var |
| `scheduled_at` | `timestamptz` | `NOT NULL` | -- | EventBridge trigger timestamp |
| `started_at` | `timestamptz` | `NOT NULL` | `now()` | Process start |
| `finished_at` | `timestamptz` | -- | `NULL` | Set atomically with final status |
| `status` | `varchar(16)` | `NOT NULL`, `CHECK (status IN ('running','completed','partial','failed'))` | `'running'` | |
| `lease_token` | `uuid` | `NOT NULL`, `UNIQUE` | `gen_random_uuid()` | CAS token for concurrency guard |
| `lease_expires_at` | `timestamptz` | `NOT NULL` | -- | `started_at + max_run_duration` |
| `total_sources_attempted` | `smallint` | `NOT NULL` | `0` | |
| `total_sources_succeeded` | `smallint` | `NOT NULL` | `0` | |
| `total_sources_failed` | `smallint` | `NOT NULL` | `0` | |
| `total_discovered` | `integer` | `NOT NULL` | `0` | Sum of items across all sources |
| `total_enqueued` | `integer` | `NOT NULL` | `0` | New items sent to ingestion queue |
| `total_duplicate` | `integer` | `NOT NULL` | `0` | Items skipped by dedup |
| `total_failed_items` | `integer` | `NOT NULL` | `0` | Items that failed validation/enqueue |
| `total_enriched` | `integer` | `NOT NULL` | `0` | Items with successful Bedrock enrichment |
| `exit_reason` | `varchar(64)` | -- | `NULL` | Set on abnormal exit |
| `task_arn` | `text` | -- | `NULL` | ECS task ARN for traceability |
| `duration_ms` | `integer` | -- | `NULL` | Computed at finalization |

**Indexes:**

| Name | Columns | Type | Purpose |
|---|---|---|---|
| `pk_crawl_run` | `run_id` | B-tree (PK) | Primary lookup |
| `ix_crawl_run_status_partial` | `status` | B-tree, partial: `WHERE status = 'running'` | Lease uniqueness enforcement |
| `uq_crawl_run_running` | `lease_token` | Unique, partial: `WHERE status = 'running'` | At most one running lease |
| `ix_crawl_run_scheduled_at` | `scheduled_at DESC` | B-tree | Recent runs dashboard query |

**Partial unique constraint note:** The constraint `CREATE UNIQUE INDEX uq_crawl_run_single_running ON crawler.crawl_run (status) WHERE status = 'running'` prevents multiple concurrent running rows at the database level.

---

### 1.3 `crawler.source_run_result`

Per-source outcome within a crawl run. Many-to-one with `crawl_run`.

| Column | Type | Constraints | Default | Notes |
|---|---|---|---|---|
| `result_id` | `uuid` | `PRIMARY KEY` | `gen_random_uuid()` | |
| `run_id` | `uuid` | `NOT NULL`, `REFERENCES crawler.crawl_run(run_id) ON DELETE CASCADE` | -- | Parent run |
| `source_id` | `uuid` | `NOT NULL`, `REFERENCES crawler.crawl_source(source_id)` | -- | Which source |
| `status` | `varchar(16)` | `NOT NULL`, `CHECK (status IN ('success','partial','skipped','failed'))` | -- | |
| `fetch_duration_ms` | `integer` | `CHECK (fetch_duration_ms >= 0)` | `NULL` | Total HTTP time |
| `parse_duration_ms` | `integer` | `CHECK (parse_duration_ms >= 0)` | `NULL` | Parser execution time |
| `items_discovered` | `smallint` | `NOT NULL` | `0` | |
| `items_enqueued` | `smallint` | `NOT NULL` | `0` | |
| `items_duplicate` | `smallint` | `NOT NULL` | `0` | |
| `items_failed` | `smallint` | `NOT NULL` | `0` | |
| `items_enriched` | `smallint` | `NOT NULL` | `0` | Bedrock enrichment successes |
| `error_code` | `varchar(48)` | -- | `NULL` | Structured error code (see Error Taxonomy) |
| `error_message` | `text` | -- | `NULL` | First error message; truncated at 1024 chars |
| `cursor_advanced` | `boolean` | `NOT NULL` | `false` | Whether cursor moved forward |
| `cursor_snapshot` | `jsonb` | -- | `NULL` | Cursor value after this run (for audit) |
| `created_at` | `timestamptz` | `NOT NULL` | `now()` | |

**Indexes:**

| Name | Columns | Type | Purpose |
|---|---|---|---|
| `pk_source_run_result` | `result_id` | B-tree (PK) | |
| `ix_source_run_result_run_id` | `run_id` | B-tree | Join to parent run |
| `ix_source_run_result_source_id` | `source_id, created_at DESC` | B-tree | Per-source history |
| `ix_source_run_result_status` | `status` | B-tree, partial: `WHERE status IN ('failed','partial')` | Failure dashboards |

---

### 1.4 `crawler.content_item`

Raw discovered content before downstream ingestion processing. Written after deduplication passes but before SQS enqueue confirmation. Items older than 90 days are archived.

| Column | Type | Constraints | Default | Notes |
|---|---|---|---|---|
| `item_id` | `uuid` | `PRIMARY KEY` | `gen_random_uuid()` | |
| `source_id` | `uuid` | `NOT NULL`, `REFERENCES crawler.crawl_source(source_id)` | -- | Origin source |
| `run_id` | `uuid` | `NOT NULL`, `REFERENCES crawler.crawl_run(run_id)` | -- | Discovery run |
| `external_id` | `varchar(2048)` | `NOT NULL` | -- | Source-native ID (GUID, URL path, hash) |
| `content_hash` | `char(64)` | `NOT NULL` | -- | SHA-256 hex of canonical content bytes |
| `title` | `text` | -- | `NULL` | Raw title; not sanitized (max 1024 chars enforced at app layer) |
| `url` | `text` | `NOT NULL`, `CHECK (url ~ '^https?://')` | -- | Item canonical URL |
| `published_at` | `timestamptz` | -- | `NULL` | From feed; may be future or absent |
| `raw_payload` | `jsonb` | `NOT NULL` | -- | Full parsed entry; app-enforced 64KB limit |
| `payload_truncated` | `boolean` | `NOT NULL` | `false` | True if raw_payload was truncated |
| `enrichment_status` | `varchar(16)` | `NOT NULL`, `CHECK (enrichment_status IN ('pending','enriched','skipped','failed'))` | `'pending'` | Bedrock enrichment state |
| `enrichment_result` | `jsonb` | -- | `NULL` | Bedrock classification/summary output |
| `deduplication_method` | `varchar(16)` | `NOT NULL`, `CHECK (deduplication_method IN ('new','duplicate_id','duplicate_hash'))` | `'new'` | How dedup resolved |
| `enqueued_at` | `timestamptz` | -- | `NULL` | When sent to SQS; NULL if not yet enqueued |
| `sqs_message_id` | `varchar(128)` | -- | `NULL` | SQS SendMessage response ID |
| `created_at` | `timestamptz` | `NOT NULL` | `now()` | |

**Indexes:**

| Name | Columns | Type | Purpose |
|---|---|---|---|
| `pk_content_item` | `item_id` | B-tree (PK) | |
| `ix_content_item_source_external` | `source_id, external_id` | B-tree | Dedup lookup (app-layer; primary dedup is DynamoDB) |
| `ix_content_item_content_hash` | `content_hash` | B-tree | Cross-source dedup fallback query |
| `ix_content_item_run_id` | `run_id` | B-tree | Run-level item listing |
| `ix_content_item_enrichment` | `enrichment_status` | B-tree, partial: `WHERE enrichment_status = 'pending'` | Enrichment backfill queries |
| `ix_content_item_created_at` | `created_at` | B-tree | Archival/TTL queries |

---

### 1.5 `crawler.enrichment_attempt`

Tracks each Bedrock enrichment call for audit and retry decisions.

| Column | Type | Constraints | Default | Notes |
|---|---|---|---|---|
| `attempt_id` | `uuid` | `PRIMARY KEY` | `gen_random_uuid()` | |
| `item_id` | `uuid` | `NOT NULL`, `REFERENCES crawler.content_item(item_id) ON DELETE CASCADE` | -- | |
| `run_id` | `uuid` | `NOT NULL`, `REFERENCES crawler.crawl_run(run_id)` | -- | |
| `model_id` | `varchar(128)` | `NOT NULL` | -- | Bedrock model ARN or ID used |
| `prompt_tokens` | `integer` | `CHECK (prompt_tokens >= 0)` | `NULL` | For cost tracking |
| `completion_tokens` | `integer` | `CHECK (completion_tokens >= 0)` | `NULL` | |
| `latency_ms` | `integer` | `CHECK (latency_ms >= 0)` | `NULL` | |
| `status` | `varchar(16)` | `NOT NULL`, `CHECK (status IN ('success','throttled','timeout','error'))` | -- | |
| `error_code` | `varchar(48)` | -- | `NULL` | |
| `error_message` | `text` | -- | `NULL` | Truncated at 512 chars |
| `created_at` | `timestamptz` | `NOT NULL` | `now()` | |

**Indexes:**

| Name | Columns | Type | Purpose |
|---|---|---|---|
| `pk_enrichment_attempt` | `attempt_id` | B-tree (PK) | |
| `ix_enrichment_attempt_item_id` | `item_id` | B-tree | History per item |
| `ix_enrichment_attempt_run_id` | `run_id` | B-tree | Cost aggregation per run |

---

## 2. DynamoDB Table: `CrawlerDeduplication`

Single-table design for fast existence checks. DynamoDB is chosen over PostgreSQL for this table because deduplication checks are high-frequency, latency-sensitive, and benefit from TTL auto-expiration without scheduled cleanup jobs.

### Table Configuration

| Setting | Value |
|---|---|
| Table name | `CrawlerDeduplication` |
| Billing mode | On-demand (PAY_PER_REQUEST) |
| Partition key | `pk` (String) |
| Sort key | `sk` (String) |
| TTL attribute | `expires_at` (Number, Unix epoch seconds) |
| Point-in-time recovery | Enabled |
| Encryption | AWS-managed KMS |

### Item Patterns

#### Pattern A: Source+ExternalId dedup (primary)

| Attribute | Value | Type |
|---|---|---|
| `pk` | `SRC#{source_id}` | S |
| `sk` | `EXT#{external_id}` | S |
| `item_id` | UUID of first-seen content_item | S |
| `content_hash` | SHA-256 hex | S |
| `seen_at` | ISO 8601 timestamp | S |
| `expires_at` | Unix epoch seconds (seen_at + ttl_seconds) | N |
| `run_id` | UUID of discovering run | S |

#### Pattern B: ContentHash dedup (secondary/cross-source)

| Attribute | Value | Type |
|---|---|---|
| `pk` | `HASH#{content_hash}` | S |
| `sk` | `META` | S |
| `item_id` | UUID of first-seen content_item | S |
| `source_id` | UUID of first-seen source | S |
| `seen_at` | ISO 8601 timestamp | S |
| `expires_at` | Unix epoch seconds (seen_at + ttl_seconds) | N |
| `run_id` | UUID of discovering run | S |

#### Pattern C: Run lease (CAS guard)

| Attribute | Value | Type |
|---|---|---|
| `pk` | `LEASE#active` | S |
| `sk` | `CURRENT` | S |
| `run_id` | UUID of the currently running task | S |
| `lease_token` | UUID, random per acquisition | S |
| `acquired_at` | ISO 8601 timestamp | S |
| `expires_at` | Unix epoch seconds (acquired_at + max_run_duration) | N |
| `task_arn` | ECS task ARN | S |

**Lease acquisition** uses `PutItem` with `ConditionExpression: attribute_not_exists(pk) OR expires_at < :now`. Release uses `DeleteItem` with `ConditionExpression: lease_token = :expected_token`.

---

## 3. JSONB Type Contracts (TypeScript Interfaces)

### 3.1 FetchConfig

```typescript
interface FetchConfig {
  /** Static headers; MUST NOT contain Authorization, X-Api-Key, Cookie */
  headers: Record<string, string>;
  /** Total timeout per HTTP request attempt (5-60 seconds) */
  timeout_seconds: number;
  /** Max retry attempts on transient failure (0-3) */
  max_retries: number;
  /** Base delay for exponential backoff in ms (200-5000) */
  backoff_base_ms: number;
  /** User-Agent string; must identify the crawler, not spoof a browser */
  user_agent: string;
  /** Optional: max response body size in bytes (default 10MB) */
  max_body_bytes?: number;
  /** Optional: follow redirects limit (default 5, max 10) */
  max_redirects?: number;
}
```

### 3.2 SourceCursor

```typescript
interface SourceCursor {
  /** Cursor kind determines advancement strategy */
  kind: 'etag' | 'last_modified' | 'high_watermark' | 'page_token' | 'none';
  /** Opaque cursor value; interpretation depends on kind */
  value: string | null;
  /** When this cursor position was last written */
  captured_at: string | null; // ISO 8601
  /** False if last run exited before cursor flush completed */
  is_clean: boolean;
  /** Number of times this cursor position has been retried */
  retry_count?: number;
}
```

### 3.3 EnrichmentResult

```typescript
interface EnrichmentResult {
  /** Bedrock-assigned content categories */
  categories: string[];
  /** Short summary (max 280 chars) */
  summary: string | null;
  /** Extracted technology tags */
  tech_tags: string[];
  /** Content language (ISO 639-1) */
  language: string;
  /** Relevance score 0.0-1.0 for content catalog ranking */
  relevance_score: number | null;
  /** Model that produced this result */
  model_id: string;
  /** Timestamp of enrichment */
  enriched_at: string; // ISO 8601
}
```

### 3.4 ContentItem rawPayload envelope

```typescript
interface RawPayloadEnvelope {
  /** Source-native unique identifier */
  external_id: string;
  /** Item title as extracted from feed */
  title: string | null;
  /** Canonical URL */
  url: string;
  /** Publication timestamp from feed (ISO 8601 or null) */
  published_at: string | null;
  /** Author name or handle */
  author: string | null;
  /** Raw description/summary/content from feed */
  content: string | null;
  /** Additional source-specific metadata */
  metadata: Record<string, unknown>;
  /** True if this payload was truncated to fit 64KB limit */
  _truncated?: boolean;
  /** Original byte size before truncation */
  _original_bytes?: number;
}
```

---

## 4. Entity Relationships

```
crawl_source 1 ----< * source_run_result (via source_id)
crawl_run    1 ----< * source_run_result (via run_id)
crawl_source 1 ----< * content_item      (via source_id)
crawl_run    1 ----< * content_item      (via run_id)
content_item 1 ----< * enrichment_attempt (via item_id)
crawl_run    1 ----< * enrichment_attempt (via run_id)
```

Cardinalities:
- One `crawl_source` has 0..N `content_item` over its lifetime (thousands to millions).
- One `crawl_run` typically processes 5-50 sources, discovering 0-500 items per source.
- One `content_item` has 0-3 `enrichment_attempt` records (initial + retries).
- DynamoDB deduplication records reference `content_item.item_id` but are not FK-enforced (cross-store).

---

## 5. Lifecycle State Machines

### 5.1 CrawlRun Status

```
                      +--- lease CAS fails ---> [EXIT: lease_conflict]
                      |
[not_exists] ---(task start)---> [RUNNING]
                                     |
                      +--------------+--------------+
                      |              |              |
              (all sources ok) (some failed)  (fatal/timeout)
                      |              |              |
                      v              v              v
                [COMPLETED]     [PARTIAL]      [FAILED]
                      |              |              |
                      +--------------+--------------+
                                     |
                              (finalized; immutable)
```

Terminal states: COMPLETED, PARTIAL, FAILED. No transitions out of terminal states.

### 5.2 CrawlSource Status (last_run_status)

```
[never_run] ---(first successful run)---> [success]
[never_run] ---(first failed run)-------> [failed]
[success]   ---(next run succeeds)------> [success]  (consecutive_failures = 0)
[success]   ---(next run fails)---------> [failed]   (consecutive_failures++)
[failed]    ---(next run succeeds)------> [success]  (consecutive_failures = 0)
[failed]    ---(consecutive_failures=5)-> [disabled] (enabled=false, reason set)
[partial]   ---(next run succeeds)------> [success]
[partial]   ---(next run fails)---------> [failed]   (consecutive_failures++)
[disabled]  ---(operator re-enables)----> [failed]   (consecutive_failures preserved)
```

### 5.3 ContentItem Enrichment Status

```
[pending] ---(Bedrock call success)---> [enriched]
[pending] ---(enrichment disabled)----> [skipped]
[pending] ---(Bedrock call fails)-----> [failed]
[failed]  ---(backfill retry success)-> [enriched]
[failed]  ---(max retries exceeded)---> [failed] (stays; no auto-skip)
```

### 5.4 DynamoDB Lease Lifecycle

```
[absent]     ---(PutItem conditional)--------> [held]
[held]       ---(DeleteItem with token match)-> [absent]
[held]       ---(TTL expires)-----------------> [absent]  (stale lease auto-cleaned)
[held]       ---(PutItem: expires_at < now)---> [held by new run]
```

---

## 6. Invariants

| ID | Invariant | Enforced By | Violation Response |
|---|---|---|---|
| INV-01 | At most one crawl_run with `status = 'running'` exists at any time | Partial unique index on PostgreSQL + DynamoDB lease CAS | Task exits with `LEASE_CONFLICT`; not an error |
| INV-02 | `lease_expires_at` never exceeds `polling_interval_minutes` of the triggering schedule | Application logic at lease creation | Reject; fail startup |
| INV-03 | `endpoint` resolves exclusively to public IPs (no RFC 1918, no link-local) at both creation and fetch time | SSRF guard in FetchEngine | Block fetch; mark source FAILED |
| INV-04 | `consecutive_failures >= 5` implies `enabled = false` | Application logic in failure counter update | Auto-disable; emit alert |
| INV-05 | Cursor is advanced only after all items from a page are fully dedup-checked and at least one is enqueued or all are confirmed duplicates | Application logic in cursor advancement | Never advance on partial enqueue failure |
| INV-06 | `deduplication_method = 'new'` items must have a corresponding DynamoDB dedup record written after SQS ACK | Application logic post-enqueue | If SQS fails, no dedup record; item retried next run |
| INV-07 | `fetch_config.headers` never contains `Authorization`, `X-Api-Key`, `Cookie`, or values matching `/^(Bearer\|Basic\|AWS4-HMAC)/` | Application validation on source creation/update | Reject write with 422 |
| INV-08 | `raw_payload` serialized size never exceeds 65536 bytes in the queue message | Truncation with `_truncated: true` marker | Truncate and enqueue; do not drop |
| INV-09 | `content_hash` is SHA-256 of the canonical byte representation, never of raw HTTP response | Canonicalization in parser before hashing | Ensures same content from different sources hashes identically |
| INV-10 | Enrichment failure never promotes to item failure; original content is preserved independently | Enrichment is post-enqueue, non-blocking | `enrichment_status = 'failed'`; item remains valid |
| INV-11 | `finished_at` and terminal `status` are written atomically | Single UPDATE statement with both columns | Prevents dangling `running` with `finished_at` set |
| INV-12 | DynamoDB TTL ensures dedup records auto-expire; no manual cleanup job required | DynamoDB TTL on `expires_at` attribute | Items beyond window are re-discoverable |

---

## 7. Partition and Storage Strategy

| Table | Expected Volume (12 months) | Partition Strategy | Retention |
|---|---|---|---|
| `crawl_source` | 10-100 rows | None (small table) | Indefinite |
| `crawl_run` | ~365 rows/year (daily) + backfills | None; archive runs older than 1 year | 1 year hot, archive cold |
| `source_run_result` | ~365 * avg_sources (~50) = ~18K/year | FK index on run_id; no partitioning needed | Follow crawl_run retention |
| `content_item` | ~365 * 50 sources * 10 items = ~180K/year | Partition by `created_at` range (quarterly) if >1M rows | 90 days hot, archive thereafter |
| `enrichment_attempt` | ~180K * 1.1 (10% retry) = ~200K/year | FK index sufficient | Follow content_item retention |
| DynamoDB `CrawlerDeduplication` | ~180K items/year active; TTL-managed | DynamoDB handles internally | Auto-expired by TTL (30 days default) |

**Archival:** Content items older than 90 days are moved to a `crawler.content_item_archive` table (same schema, no FK constraints) via a scheduled pg_cron job or application-level batch. Archived items are not checked during deduplication (DynamoDB TTL handles that window).

---

## Review

The domain entities provide exact SQL column types, constraints with CHECK clauses, DynamoDB single-table patterns with condition expressions, full JSONB TypeScript contracts, lifecycle state machines for all stateful entities, 12 enforceable invariants, and partitioning guidance. Cross-references to upstream artifacts are explicit. The model supports the full crawler lifecycle: source management, lease-based concurrency, incremental cursors, two-tier deduplication, optional enrichment, and per-source partial failure isolation.

**Verdict**: READY -- Opus 4.6 max quality pass
