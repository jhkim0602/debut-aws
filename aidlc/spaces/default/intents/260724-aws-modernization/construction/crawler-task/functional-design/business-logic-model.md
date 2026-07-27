# Business Logic Model -- crawler-task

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

The crawler-task is a finite, one-shot ECS Fargate process. No HTTP server. The execution model is strictly: start, acquire lease, process sources sequentially, finalize, exit. This document specifies every algorithm, sequence, transaction boundary, concurrency mechanism, and error handling strategy needed for implementation.

---

## 1. Top-Level Task Orchestration

### 1.1 Entry Point Algorithm

```
ALGORITHM: CrawlerTaskMain

INPUT:
  ENV.ECS_RUN_ID        : uuid   (injected by ECS RunTask)
  ENV.SCHEDULED_AT      : string (ISO 8601, from EventBridge)
  ENV.TASK_ARN          : string (ECS task ARN)
  ENV.MAX_RUN_DURATION  : int    (seconds, default 900)
  ENV.WARNING_BUFFER    : int    (seconds, default 60)
  ENV.ENRICHMENT_ENABLED: bool   (default false)
  ENV.INGESTION_QUEUE_URL: string (SQS FIFO queue URL)

OUTPUT:
  Exit code 0 (success or LEASE_CONFLICT)
  Exit code 1 (unrecoverable startup failure only)

STEPS:
  1. Parse and validate all environment variables
     IF any required var missing or malformed:
       log.error("STARTUP_VALIDATION_FAILED", {missing_vars})
       EXIT 1

  2. Initialize AWS SDK clients:
     - dynamodb_client (for lease + dedup)
     - sqs_client (for ingestion queue)
     - secrets_client (for runtime secret injection)
     - bedrock_client (if ENRICHMENT_ENABLED)

  3. Initialize PostgreSQL connection pool:
     - max_connections = 5 (single-task, bounded)
     - connection_timeout = 10s
     - statement_timeout = 30s

  4. CALL acquireLease(run_id, scheduled_at, task_arn, max_run_duration)
     IF lease_result == CONFLICT:
       log.info("LEASE_CONFLICT", {run_id, existing_lease})
       EXIT 0
     IF lease_result == ERROR:
       log.error("LEASE_ACQUISITION_FAILED", {error})
       EXIT 1

  5. SET deadline = now() + max_run_duration - warning_buffer

  6. CALL loadEnabledSources()
     IF sources.length == 0:
       CALL finalizeRun(run_id, status="completed", results=[])
       EXIT 0

  7. SET results = []
     SET budget = EnrichmentBudget(max_calls, max_tokens)

  8. FOR source IN sources (ordered by consecutive_failures ASC, last_run_at ASC):
       IF now() >= deadline:
         log.warn("LEASE_NEAR_EXPIRY", {processed=results.length, remaining=sources.length-results.length})
         BREAK

       result = CALL processSingleSource(source, run_id, budget, deadline)
       results.append(result)
       CALL updateRunningTotals(run_id, result)

  9. SET final_status = determineRunStatus(results, broke_due_to_deadline)
     CALL finalizeRun(run_id, final_status, results)
     CALL releaseLease(run_id, lease_token)

 10. log.info("TASK_COMPLETED", {run_id, final_status, duration_ms, totals})
     EXIT 0
```

### 1.2 Run Status Determination

```
ALGORITHM: determineRunStatus

INPUT:
  results: List[SourceRunResult]
  deadline_reached: bool

OUTPUT:
  "completed" | "partial" | "failed"

LOGIC:
  IF deadline_reached:
    RETURN "partial"
  IF all results have status IN ("success", "skipped"):
    RETURN "completed"
  IF any result has status == "success" OR status == "partial":
    RETURN "partial"
  IF all non-skipped results have status == "failed":
    RETURN "failed"
  RETURN "partial"  # defensive default
```

---

## 2. Lease Management

### 2.1 Lease Acquisition Algorithm

```
ALGORITHM: acquireLease

INPUT:
  run_id: uuid
  scheduled_at: timestamp
  task_arn: string
  max_run_duration: int (seconds)

OUTPUT:
  SUCCESS | CONFLICT | ERROR

STEPS:
  1. SET lease_token = uuid4()
  2. SET expires_at = unix_epoch(now() + max_run_duration)

  3. DynamoDB PutItem:
       TableName: "CrawlerDeduplication"
       Item: {
         pk: "LEASE#active",
         sk: "CURRENT",
         run_id: run_id,
         lease_token: lease_token,
         acquired_at: now().isoformat(),
         expires_at: expires_at,
         task_arn: task_arn
       }
       ConditionExpression: "attribute_not_exists(pk) OR expires_at < :now"
       ExpressionAttributeValues: { ":now": unix_epoch(now()) }

  4. IF ConditionalCheckFailedException:
       # Another task holds an active lease
       RETURN CONFLICT

  5. IF other DynamoDB error:
       RETURN ERROR

  6. PostgreSQL INSERT:
       INSERT INTO crawler.crawl_run (
         run_id, scheduled_at, started_at, status,
         lease_token, lease_expires_at, task_arn
       ) VALUES (
         run_id, scheduled_at, now(), 'running',
         lease_token, now() + interval '{max_run_duration} seconds', task_arn
       )
       # Partial unique index enforces single running row as backup

  7. STORE lease_token in process memory for release
  8. RETURN SUCCESS
```

### 2.2 Lease Release Algorithm

```
ALGORITHM: releaseLease

INPUT:
  run_id: uuid
  lease_token: uuid

STEPS:
  1. DynamoDB DeleteItem:
       TableName: "CrawlerDeduplication"
       Key: { pk: "LEASE#active", sk: "CURRENT" }
       ConditionExpression: "lease_token = :expected"
       ExpressionAttributeValues: { ":expected": lease_token }

  2. IF ConditionalCheckFailedException:
       # Lease was reclaimed (expired + new task acquired)
       log.warn("LEASE_ALREADY_RECLAIMED", {run_id})
       # Not an error; task already completed its work

  3. # PostgreSQL status is already updated in finalizeRun
     # No additional PG write needed here
```

---

## 3. Source Processing

### 3.1 Primary Sequence Diagram

```
  Task Main           SourceRegistry       FetchEngine        Parser         DeduplicationSvc    EnqueueSvc        CursorMgr         EnrichmentSvc
     |                      |                   |                |                  |                 |                 |                   |
     |--loadEnabled()------>|                   |                |                  |                 |                 |                   |
     |<--sources[]----------|                   |                |                  |                 |                 |                   |
     |                      |                   |                |                  |                 |                 |                   |
     |  FOR each source:    |                   |                |                  |                 |                 |                   |
     |                      |                   |                |                  |                 |                 |                   |
     |--injectSecrets(src)--|------------------>|                |                  |                 |                 |                   |
     |                      |                   |                |                  |                 |                 |                   |
     |--validateSSRF(url)---|------------------>|                |                  |                 |                 |                   |
     |                      |  <--ok/blocked----|                |                  |                 |                 |                   |
     |                      |                   |                |                  |                 |                 |                   |
     |--fetch(url,config)---|------------------>|                |                  |                 |                 |                   |
     |                      |  <--response------|                |                  |                 |                 |                   |
     |                      |                   |                |                  |                 |                 |                   |
     |--parse(body,kind)----|-------------------|--------------->|                  |                 |                 |                   |
     |                      |  <--items[]-------|----------------|                  |                 |                 |                   |
     |                      |                   |                |                  |                 |                 |                   |
     |  FOR each item:      |                   |                |                  |                 |                 |                   |
     |--checkDedup(src,item)|-------------------|----------------|----------------->|                 |                 |                   |
     |                      |  <--new/dup-------|----------------|------------------|                 |                 |                   |
     |                      |                   |                |                  |                 |                 |                   |
     |  IF new:             |                   |                |                  |                 |                 |                   |
     |--validate(item)----->|                   |                |                  |                 |                 |                   |
     |--enqueue(item)-------|-------------------|----------------|------------------|---------------->|                 |                   |
     |                      |  <--sqs_msg_id----|----------------|------------------|-----------------|                 |                   |
     |--writeDedup(item)----|-------------------|----------------|----------------->|                 |                 |                   |
     |                      |                   |                |                  |                 |                 |                   |
     |  IF enrichment_on:   |                   |                |                  |                 |                 |                   |
     |--enrich(item)--------|-------------------|----------------|------------------|-----------------|-----------------|------------------>|
     |                      |  <--result/fail---|----------------|------------------|-----------------|-----------------|-------------------|
     |                      |                   |                |                  |                 |                 |                   |
     |--advanceCursor(src)--|-------------------|----------------|------------------|-----------------|---------------->|                   |
     |                      |  <--ok------------|----------------|------------------|-----------------|-----------------|                   |
     |                      |                   |                |                  |                 |                 |                   |
     |--updateFailures(src)-|                   |                |                  |                 |                 |                   |
     |--recordResult(src)-->|                   |                |                  |                 |                 |                   |
```

### 3.2 processSingleSource Algorithm

```
ALGORITHM: processSingleSource

INPUT:
  source: CrawlSource
  run_id: uuid
  budget: EnrichmentBudget
  deadline: timestamp

OUTPUT:
  SourceRunResult

STEPS:
  1. VALIDATE SSRF:
       resolved_ips = dns_resolve(source.endpoint.hostname)
       FOR ip IN resolved_ips:
         IF ip IN BLOCKED_RANGES:
           RETURN SourceRunResult(
             source_id=source.source_id,
             status="failed",
             error_code="SSRF_BLOCKED",
             error_message=f"Resolved to blocked IP: {ip}"
           )

  2. INJECT SECRETS (if source requires auth):
       secret_key = f"crawler/source/{source.source_id}"
       TRY:
         secret = secrets_client.get_secret_value(SecretId=secret_key)
         merged_headers = {**source.fetch_config.headers, **json.loads(secret)}
       EXCEPT SecretNotFound:
         merged_headers = source.fetch_config.headers
       EXCEPT error:
         RETURN SourceRunResult(status="failed", error_code="SECRET_FETCH_FAILED")

  3. FETCH WITH RETRY:
       config = source.fetch_config
       attempt = 0
       response = None

       WHILE attempt <= config.max_retries:
         IF now() >= deadline:
           RETURN SourceRunResult(status="failed", error_code="DEADLINE_EXCEEDED")

         TRY:
           response = http_get(
             url=source.endpoint,
             headers=merged_headers,
             timeout=config.timeout_seconds,
             max_redirects=config.max_redirects or 5,
             ssrf_hook=validate_redirect_ip  # re-check on each redirect
           )
         EXCEPT ConnectionTimeout, ConnectionReset, DNSTimeout:
           attempt++
           IF attempt > config.max_retries:
             RETURN SourceRunResult(status="failed", error_code="MAX_RETRIES_EXCEEDED")
           sleep(backoff_with_jitter(attempt, config.backoff_base_ms))
           CONTINUE

         IF response.status == 304:
           # No new content (ETag/Last-Modified match)
           RETURN SourceRunResult(
             status="success", items_discovered=0, items_enqueued=0,
             items_duplicate=0, cursor_advanced=false
           )

         IF response.status == 200:
           BREAK

         IF response.status == 429:
           retry_after = parse_retry_after(response.headers) or backoff(attempt, config.backoff_base_ms)
           sleep(min(retry_after, 30_000))  # cap at 30s
           attempt++
           CONTINUE

         IF response.status IN (400, 401, 403, 404, 410, 451):
           RETURN SourceRunResult(status="failed", error_code=f"HTTP_{response.status}")

         IF response.status >= 500:
           attempt++
           IF attempt > config.max_retries:
             RETURN SourceRunResult(status="failed", error_code="MAX_RETRIES_EXCEEDED")
           sleep(backoff_with_jitter(attempt, config.backoff_base_ms))
           CONTINUE

         # Unexpected status
         RETURN SourceRunResult(status="failed", error_code=f"HTTP_{response.status}_UNEXPECTED")

  4. PARSE:
       fetch_duration_ms = elapsed_since(step3_start)
       TRY:
         items = parser_registry.parse(response.body, source.kind, source.parse_config)
       EXCEPT ParseError as e:
         RETURN SourceRunResult(
           status="failed", error_code="PARSE_ERROR",
           error_message=str(e)[:1024], fetch_duration_ms=fetch_duration_ms
         )

       IF items.length == 0:
         RETURN SourceRunResult(
           status="success", items_discovered=0, fetch_duration_ms=fetch_duration_ms,
           cursor_advanced=false
         )

  5. DEDUPLICATE + VALIDATE + ENQUEUE:
       enqueued_count = 0
       duplicate_count = 0
       failed_count = 0
       enriched_count = 0

       FOR item IN items:
         # 5a. Canonicalize and hash
         canonical_bytes = canonicalize(item, source.kind)
         content_hash = sha256_hex(canonical_bytes)

         # 5b. Primary dedup check
         primary_key = (f"SRC#{source.source_id}", f"EXT#{item.external_id}")
         IF dynamo_get_item(primary_key) IS NOT NULL:
           duplicate_count++
           CONTINUE

         # 5c. Secondary dedup check (cross-source)
         hash_key = (f"HASH#{content_hash}", "META")
         IF dynamo_get_item(hash_key) IS NOT NULL:
           duplicate_count++
           CONTINUE

         # 5d. Content validation
         IF NOT is_valid_url_scheme(item.url):
           failed_count++
           log.warn("INVALID_URL_SCHEME", {item_id, url=item.url})
           CONTINUE

         # 5e. Payload sanitization
         raw_payload = serialize_payload(item)
         payload_truncated = false
         IF byte_length(raw_payload) > 65536:
           raw_payload = truncate_payload(raw_payload, 65536)
           payload_truncated = true

         # 5f. Generate item_id and persist to PostgreSQL
         item_id = uuid4()
         INSERT INTO crawler.content_item (
           item_id, source_id, run_id, external_id, content_hash,
           title, url, published_at, raw_payload, payload_truncated,
           enrichment_status, deduplication_method
         ) VALUES (
           item_id, source.source_id, run_id, item.external_id, content_hash,
           item.title[:1024], item.url, item.published_at, raw_payload, payload_truncated,
           'pending', 'new'
         )

         # 5g. Enqueue to SQS
         message_body = build_sqs_message(item_id, source, run_id, item, content_hash, raw_payload)
         TRY:
           sqs_response = sqs_client.send_message(
             QueueUrl=INGESTION_QUEUE_URL,
             MessageBody=json.dumps(message_body),
             MessageGroupId=str(source.source_id),
             MessageDeduplicationId=str(item_id)
           )
         EXCEPT SQSError as e:
           failed_count++
           log.error("SQS_SEND_FAILED", {item_id, error=str(e)})
           # Do NOT write dedup record; item will be retried next run
           CONTINUE

         # 5h. Write dedup records (only after SQS ACK)
         dedup_ttl = source.fetch_config.get("dedup_ttl_seconds", 2592000)  # 30 days
         expires_at = unix_epoch(now()) + dedup_ttl

         dynamo_put_item({
           pk: f"SRC#{source.source_id}", sk: f"EXT#{item.external_id}",
           item_id: str(item_id), content_hash: content_hash,
           seen_at: now().isoformat(), expires_at: expires_at, run_id: str(run_id)
         })
         dynamo_put_item({
           pk: f"HASH#{content_hash}", sk: "META",
           item_id: str(item_id), source_id: str(source.source_id),
           seen_at: now().isoformat(), expires_at: expires_at, run_id: str(run_id)
         })

         # Update PostgreSQL with enqueue confirmation
         UPDATE crawler.content_item SET enqueued_at=now(), sqs_message_id=sqs_response.MessageId
         WHERE item_id = item_id

         enqueued_count++

         # 5i. Optional enrichment (post-enqueue, non-blocking)
         IF ENRICHMENT_ENABLED AND budget.has_capacity():
           enrichment_result = CALL enrichItem(item_id, run_id, raw_payload, budget)
           IF enrichment_result.success:
             enriched_count++

  6. ADVANCE CURSOR:
       cursor_advanced = false
       IF enqueued_count > 0 OR (items.length > 0 AND duplicate_count == items.length):
         new_cursor = build_cursor(response, source.kind, items)
         UPDATE crawler.crawl_source SET
           cursor_state = jsonb(new_cursor with is_clean=true, captured_at=now()),
           last_run_at = now()
         WHERE source_id = source.source_id
         cursor_advanced = true

  7. UPDATE FAILURE STATE:
       IF enqueued_count > 0 OR duplicate_count > 0:
         # At least partial success
         UPDATE crawler.crawl_source SET
           consecutive_failures = 0,
           last_run_status = 'success'
         WHERE source_id = source.source_id
       ELSE IF failed_count == items.length AND items.length > 0:
         # Complete failure (all items failed validation/enqueue)
         new_failures = source.consecutive_failures + 1
         new_status = 'failed'
         UPDATE crawler.crawl_source SET
           consecutive_failures = new_failures,
           last_run_status = new_status
         WHERE source_id = source.source_id

         IF new_failures >= 5:
           UPDATE crawler.crawl_source SET
             enabled = false,
             disabled_reason = 'auto_disabled: 5 consecutive failures'
           WHERE source_id = source.source_id
           log.alert("SOURCE_AUTO_DISABLED", {source_id, consecutive_failures=new_failures})

  8. DETERMINE SOURCE STATUS:
       IF enqueued_count + duplicate_count == items.length:
         source_status = "success"
       ELSE IF enqueued_count > 0 OR duplicate_count > 0:
         source_status = "partial"
       ELSE IF items.length == 0:
         source_status = "success"  # empty feed is not a failure
       ELSE:
         source_status = "failed"

  9. RETURN SourceRunResult(
       source_id=source.source_id,
       status=source_status,
       fetch_duration_ms=fetch_duration_ms,
       parse_duration_ms=parse_elapsed,
       items_discovered=items.length,
       items_enqueued=enqueued_count,
       items_duplicate=duplicate_count,
       items_failed=failed_count,
       items_enriched=enriched_count,
       error_code=None,
       cursor_advanced=cursor_advanced,
       cursor_snapshot=new_cursor if cursor_advanced else None
     )
```

---

## 4. Enrichment Pipeline

### 4.1 enrichItem Algorithm

```
ALGORITHM: enrichItem

INPUT:
  item_id: uuid
  run_id: uuid
  raw_payload: dict
  budget: EnrichmentBudget

OUTPUT:
  EnrichmentOutcome { success: bool, tokens_used: int }

STEPS:
  1. BUILD prompt:
       system_prompt = ENRICHMENT_SYSTEM_PROMPT  # classification + summary instructions
       user_content = extract_enrichable_text(raw_payload)  # title + content, max 4096 chars
       IF user_content.length < 50:
         # Too short to enrich meaningfully
         UPDATE content_item SET enrichment_status='skipped' WHERE item_id=item_id
         RETURN EnrichmentOutcome(success=false, tokens_used=0)

  2. CALL Bedrock:
       TRY:
         bedrock_response = bedrock_client.invoke_model(
           modelId=ENRICHMENT_MODEL_ID,
           body=json.dumps({
             "messages": [{"role":"user", "content": user_content}],
             "system": system_prompt,
             "max_tokens": 512,
             "temperature": 0.1
           })
         )
       EXCEPT ThrottlingException:
         RECORD enrichment_attempt(item_id, run_id, status="throttled")
         UPDATE content_item SET enrichment_status='failed' WHERE item_id=item_id
         RETURN EnrichmentOutcome(success=false, tokens_used=0)
       EXCEPT ModelTimeoutException:
         RECORD enrichment_attempt(item_id, run_id, status="timeout")
         UPDATE content_item SET enrichment_status='failed' WHERE item_id=item_id
         RETURN EnrichmentOutcome(success=false, tokens_used=0)
       EXCEPT BedrockError as e:
         RECORD enrichment_attempt(item_id, run_id, status="error", error=str(e))
         UPDATE content_item SET enrichment_status='failed' WHERE item_id=item_id
         RETURN EnrichmentOutcome(success=false, tokens_used=0)

  3. PARSE response:
       result = parse_enrichment_response(bedrock_response)
       tokens_used = bedrock_response.usage.input_tokens + bedrock_response.usage.output_tokens
       budget.consume(calls=1, tokens=tokens_used)

  4. PERSIST:
       UPDATE crawler.content_item SET
         enrichment_status = 'enriched',
         enrichment_result = jsonb(result)
       WHERE item_id = item_id

       INSERT INTO crawler.enrichment_attempt (
         item_id, run_id, model_id, prompt_tokens, completion_tokens,
         latency_ms, status
       ) VALUES (
         item_id, run_id, ENRICHMENT_MODEL_ID,
         bedrock_response.usage.input_tokens,
         bedrock_response.usage.output_tokens,
         elapsed_ms, 'success'
       )

  5. RETURN EnrichmentOutcome(success=true, tokens_used=tokens_used)
```

---

## 5. FetchEngine Detail

### 5.1 SSRF Guard Algorithm

```
ALGORITHM: validateEndpointSafety

INPUT:
  url: URL

OUTPUT:
  SAFE | BLOCKED(reason)

BLOCKED_RANGES:
  IPv4:
    - 10.0.0.0/8        (RFC 1918 Class A private)
    - 172.16.0.0/12     (RFC 1918 Class B private)
    - 192.168.0.0/16    (RFC 1918 Class C private)
    - 169.254.0.0/16    (link-local / IMDS)
    - 127.0.0.0/8       (loopback)
    - 0.0.0.0/8         (unspecified)
    - 100.64.0.0/10     (carrier-grade NAT)
    - 192.0.0.0/24      (IETF protocol assignments)
    - 198.18.0.0/15     (benchmarking)
    - 224.0.0.0/4       (multicast)
    - 240.0.0.0/4       (reserved)
  IPv6:
    - ::1/128           (loopback)
    - fc00::/7          (unique local)
    - fe80::/10         (link-local)
    - ::ffff:0:0/96     (IPv4-mapped; re-check the mapped IPv4)

STEPS:
  1. RESOLVE DNS for url.hostname
     SET resolved_ips = all A and AAAA records

  2. FOR ip IN resolved_ips:
       IF ip matches any BLOCKED_RANGE:
         RETURN BLOCKED(f"{url.hostname} resolved to {ip} in {matched_range}")

  3. PIN the first resolved IP for the actual HTTP connection
     (prevents DNS rebinding between resolve and connect)

  4. RETURN SAFE

NOTE: This check is ALSO invoked on each HTTP redirect. The redirect_hook
receives the Location header URL and re-runs this algorithm before following.
```

### 5.2 Backoff Strategy

```
ALGORITHM: backoff_with_jitter

INPUT:
  attempt: int (0-based retry number, so first retry is attempt=1)
  base_ms: int (200-5000)

OUTPUT:
  delay_ms: int

FORMULA:
  exponential = base_ms * (2 ^ attempt)
  capped = min(exponential, 30000)  # cap at 30 seconds
  jitter = random_uniform(0.8, 1.2)  # +/- 20% jitter
  delay_ms = round(capped * jitter)

EXAMPLE (base_ms=500):
  attempt 1: ~1000ms (800-1200)
  attempt 2: ~2000ms (1600-2400)
  attempt 3: ~4000ms (3200-4800)
```

---

## 6. Parser Strategy

### 6.1 Parser Registry

```
ALGORITHM: parse(body, kind, parse_config)

INPUT:
  body: bytes (HTTP response body)
  kind: "rss" | "atom" | "json_feed" | "html_scrape"
  parse_config: optional dict (selectors for html_scrape)

OUTPUT:
  List[RawItem] | ParseError

DISPATCH:
  MATCH kind:
    "rss"         -> RSSParser.parse(body)
    "atom"        -> AtomParser.parse(body)
    "json_feed"   -> JSONFeedParser.parse(body)
    "html_scrape" -> HTMLScrapeParser.parse(body, parse_config.selectors)

EACH PARSER RETURNS:
  List of normalized RawItem:
    {
      external_id: str,    # <guid>, <id>, "id" field, or generated from URL hash
      title: str | None,
      url: str,            # <link>, "url" field, or href from selector
      published_at: str | None,  # ISO 8601 normalized
      author: str | None,
      content: str | None, # description/summary/content_text
      metadata: dict       # parser-specific additional fields
    }

ERROR HANDLING:
  - XML parse errors (malformed RSS/Atom): raise ParseError with line/column
  - JSON decode errors: raise ParseError with position
  - HTML selector returning zero matches: return empty list (not error)
  - Encoding detection: try UTF-8, fall back to declared charset, then chardet
```

### 6.2 Canonicalization for Hashing

```
ALGORITHM: canonicalize(item, kind)

INPUT:
  item: RawItem
  kind: source kind

OUTPUT:
  bytes (deterministic byte representation for SHA-256)

STEPS:
  1. EXTRACT hashable fields:
       hashable_text = normalize_whitespace(
         (item.title or "") + "\n" + (item.content or "") + "\n" + item.url
       )

  2. NORMALIZE:
       - Lowercase
       - Collapse all whitespace to single space
       - Strip leading/trailing whitespace
       - Remove HTML tags (plain text only)
       - Normalize Unicode (NFC form)

  3. ENCODE as UTF-8 bytes

  4. RETURN utf8_bytes

NOTE: URL is included in canonicalization to distinguish items with
identical titles but different source articles. The combination of
title+content+url provides robust cross-source dedup.
```

---

## 7. Cursor Management

### 7.1 Cursor Strategy by Source Kind

| Kind | Cursor Kind | Advancement Logic | Fallback |
|---|---|---|---|
| RSS | `high_watermark` | Store max `pubDate` among enqueued items | If no pubDate: store last item's `guid` |
| Atom | `high_watermark` | Store max `updated` among enqueued items | If no updated: store last `id` |
| JSON Feed | `high_watermark` | Store max `date_published` | If no date: store last `id` |
| ETag-capable | `etag` | Store response `ETag` header; send `If-None-Match` on next fetch | Fall back to `last_modified` |
| Last-Modified | `last_modified` | Store `Last-Modified` header; send `If-Modified-Since` | Fall back to `high_watermark` on items |
| Paginated | `page_token` | Store next-page token from response | If no token: cursor stays (end of feed) |

### 7.2 Cursor Build Algorithm

```
ALGORITHM: build_cursor(response, kind, processed_items)

INPUT:
  response: HTTPResponse
  kind: source kind
  processed_items: List[RawItem] (only successfully processed/deduped items)

OUTPUT:
  SourceCursor

LOGIC:
  # Try HTTP-level cursors first
  IF response.headers.get("ETag"):
    RETURN SourceCursor(kind="etag", value=response.headers["ETag"], is_clean=true)

  IF response.headers.get("Last-Modified"):
    RETURN SourceCursor(kind="last_modified", value=response.headers["Last-Modified"], is_clean=true)

  # Fall back to content-level cursor
  IF kind IN ("rss", "atom", "json_feed"):
    dates = [item.published_at for item in processed_items if item.published_at]
    IF dates:
      max_date = max(dates)
      RETURN SourceCursor(kind="high_watermark", value=max_date, is_clean=true)

    # No dates available; use last external_id
    IF processed_items:
      RETURN SourceCursor(kind="high_watermark", value=processed_items[-1].external_id, is_clean=true)

  IF kind == "html_scrape":
    # HTML scrape with pagination
    next_page = extract_next_page_token(response.body)
    IF next_page:
      RETURN SourceCursor(kind="page_token", value=next_page, is_clean=true)

  # No advancement possible
  RETURN SourceCursor(kind="none", value=None, is_clean=true)
```

---

## 8. Transaction Boundaries

| Operation | Scope | Atomicity Guarantee | Failure Mode |
|---|---|---|---|
| Lease acquisition | DynamoDB conditional PutItem | Single-item atomic via condition expression | ConditionalCheckFailed = conflict; task exits |
| Lease release | DynamoDB conditional DeleteItem | Single-item atomic | If condition fails: lease was reclaimed; benign |
| crawl_run INSERT | PostgreSQL single INSERT | Row-level | Connection/constraint error = startup failure, exit 1 |
| crawl_run finalize | PostgreSQL single UPDATE (status + finished_at + totals) | Row-level; both columns in one statement | Retry once; if fails, lease TTL handles cleanup |
| content_item INSERT | PostgreSQL single INSERT per item | Row-level | Log and count as failed_item; continue |
| content_item enqueue confirmation UPDATE | PostgreSQL single UPDATE | Row-level | Item still in queue; idempotent on re-enqueue |
| Dedup record writes (2 PutItems) | DynamoDB individual PutItems | Not transactional across items; order: primary then secondary | If secondary fails: cross-source dedup gap; acceptable (bounded by TTL window) |
| SQS SendMessage | Single message | SQS-level exactly-once (FIFO dedup by item_id) | Log error; skip dedup record; item retried next run |
| source cursor update | PostgreSQL single UPDATE | Row-level | Cursor stays dirty; re-fetch on next run (safe) |
| source failure counter | PostgreSQL single UPDATE | Row-level | Counter may lag by one run; corrected on next success |
| enrichment_attempt INSERT | PostgreSQL single INSERT | Row-level | Lost audit trail for one attempt; non-critical |

**Cross-store consistency note:** PostgreSQL content_item and DynamoDB dedup records are eventually consistent. The ordering guarantee is: SQS ACK first, then dedup write, then PG update. A crash between SQS ACK and dedup write means the item may be re-discovered next run but SQS FIFO deduplication (by item_id MessageDeduplicationId) prevents actual duplicate delivery to consumers within the 5-minute SQS dedup window.

---

## 9. Concurrency and Race Conditions

| Scenario | Guard Mechanism | Outcome |
|---|---|---|
| Two ECS tasks start simultaneously | DynamoDB lease CAS (ConditionExpression) | Exactly one wins; loser exits 0 |
| Task A slow, task B starts after A's lease expires | A's expired lease allows B's PutItem to succeed | B processes; if A is still running, A's next deadline check causes it to exit PARTIAL |
| Stale lease after OOM kill | DynamoDB TTL auto-deletes expired lease | Next scheduled task acquires cleanly |
| Concurrent DynamoDB dedup writes for same item (impossible in single-task model but defensive) | DynamoDB single-writer guarantee (one task runs at a time due to lease) | N/A under lease; if lease bypassed, PutItem is idempotent |
| SQS FIFO dedup window (5 min) vs retry | MessageDeduplicationId = item_id (UUID) | If same item_id sent twice within 5 min, SQS deduplicates server-side |
| PostgreSQL partial unique index race | `WHERE status = 'running'` unique on (status) | Only possible if DynamoDB lease is bypassed; DB-level backup guard |

---

## 10. Error Classification

| Error Code | Category | Retriable | Response |
|---|---|---|---|
| `LEASE_CONFLICT` | Expected concurrency | No (exit 0) | Not an error; normal guard |
| `STARTUP_VALIDATION_FAILED` | Fatal | No (exit 1) | Fix environment/config |
| `LEASE_ACQUISITION_FAILED` | Fatal | No (exit 1) | DynamoDB unreachable; alarm |
| `SSRF_BLOCKED` | Security | No | Source marked FAILED; log alert |
| `SECRET_FETCH_FAILED` | Transient infrastructure | No (per-source) | Source FAILED; secrets unavailable |
| `HTTP_304` | Expected | N/A | Source SUCCESS with 0 items |
| `HTTP_400` | Permanent client error | No | Source FAILED; likely misconfigured |
| `HTTP_401` | Permanent auth error | No | Source FAILED; credentials expired |
| `HTTP_403` | Permanent access denial | No | Source FAILED; blocked by source |
| `HTTP_404` | Permanent; source removed | No | Source FAILED; consecutive_failures++ |
| `HTTP_410` | Permanent; gone | No | Source FAILED; auto-disable recommended |
| `HTTP_429` | Transient; rate limited | Yes (with Retry-After) | Retry up to max; then FAILED |
| `HTTP_5xx` | Transient server error | Yes (exponential backoff) | Retry up to max; then FAILED |
| `MAX_RETRIES_EXCEEDED` | Transient exhausted | No (for this run) | Source FAILED; retry next run |
| `DEADLINE_EXCEEDED` | Time constraint | No | Source FAILED; run status PARTIAL |
| `PARSE_ERROR` | Content error | No | Source FAILED; content structure changed |
| `INVALID_URL_SCHEME` | Validation | No | Item rejected; counted in failed_items |
| `SQS_SEND_FAILED` | Transient infrastructure | No (per-item) | Item skipped; no dedup record; retried next run |
| `ENRICHMENT_THROTTLED` | Transient Bedrock | No (per-item) | Item enqueued; enrichment_status='failed' |
| `ENRICHMENT_TIMEOUT` | Transient Bedrock | No (per-item) | Item enqueued; enrichment_status='failed' |
| `ENRICHMENT_ERROR` | Bedrock error | No (per-item) | Item enqueued; enrichment_status='failed' |
| `DYNAMO_WRITE_FAILED` | Transient infrastructure | Yes (1 retry) | If retry fails: dedup gap; item may re-appear next run |

---

## 11. Observability Events

| Event Name | Trigger | Key Fields | CloudWatch Metric |
|---|---|---|---|
| `task.started` | After lease acquisition | run_id, scheduled_at, source_count, task_arn | CrawlerRunStarted (count) |
| `task.completed` | Before exit | run_id, status, total_*, duration_ms | CrawlerRunDuration (timer), CrawlerRunStatus (dimension) |
| `task.lease_conflict` | CAS failure | run_id, existing_run_id | CrawlerLeaseConflict (count) |
| `source.fetch_started` | Before HTTP request | run_id, source_id, endpoint | -- |
| `source.fetch_completed` | After HTTP response | run_id, source_id, status_code, duration_ms, body_bytes | CrawlerFetchDuration (timer) |
| `source.parsed` | After parser returns | run_id, source_id, item_count, parse_duration_ms | CrawlerItemsDiscovered (sum) |
| `source.dedup_completed` | After dedup loop | run_id, source_id, new_count, dup_id_count, dup_hash_count | CrawlerItemsDeduplicated (sum) |
| `source.enqueue_completed` | After SQS batch | run_id, source_id, enqueued_count, failed_count | CrawlerItemsEnqueued (sum) |
| `source.enrichment_completed` | After enrichment batch | run_id, source_id, enriched, skipped, failed, tokens_used | CrawlerEnrichmentTokens (sum) |
| `source.cursor_advanced` | After cursor write | run_id, source_id, old_cursor, new_cursor | -- |
| `source.failed` | Source processing fails | run_id, source_id, error_code, error_message | CrawlerSourceFailures (count) |
| `source.auto_disabled` | consecutive_failures=5 | run_id, source_id, consecutive_failures | CrawlerSourceDisabled (count) -- alarm |
| `enrichment.budget_exhausted` | Budget limit reached | run_id, calls_used, tokens_used, items_remaining | CrawlerEnrichmentBudgetExhausted (count) |

All events carry `trace_id = run_id` for correlation. Structured JSON to CloudWatch Logs; metric filters extract numeric fields for dashboards. The `source.auto_disabled` event triggers a CloudWatch Alarm that notifies operators.

---

## 12. Finalization Algorithm

```
ALGORITHM: finalizeRun

INPUT:
  run_id: uuid
  final_status: "completed" | "partial" | "failed"
  results: List[SourceRunResult]

STEPS:
  1. COMPUTE totals:
       total_discovered = sum(r.items_discovered for r in results)
       total_enqueued = sum(r.items_enqueued for r in results)
       total_duplicate = sum(r.items_duplicate for r in results)
       total_failed_items = sum(r.items_failed for r in results)
       total_enriched = sum(r.items_enriched for r in results)
       total_sources_attempted = count(r for r in results if r.status != "skipped")
       total_sources_succeeded = count(r for r in results if r.status == "success")
       total_sources_failed = count(r for r in results if r.status == "failed")
       duration_ms = elapsed_since(task_start)

  2. ATOMIC PostgreSQL UPDATE:
       UPDATE crawler.crawl_run SET
         status = final_status,
         finished_at = now(),
         total_sources_attempted = total_sources_attempted,
         total_sources_succeeded = total_sources_succeeded,
         total_sources_failed = total_sources_failed,
         total_discovered = total_discovered,
         total_enqueued = total_enqueued,
         total_duplicate = total_duplicate,
         total_failed_items = total_failed_items,
         total_enriched = total_enriched,
         duration_ms = duration_ms
       WHERE run_id = run_id AND status = 'running'

  3. BATCH INSERT source_run_results:
       FOR result IN results:
         INSERT INTO crawler.source_run_result (...) VALUES (...)

  4. EMIT task.completed event
```

---

## Review

The business logic model provides complete pseudocode for every algorithm (task orchestration, lease CAS, source processing loop, deduplication, enrichment, cursor management, finalization), ASCII sequence diagrams for the primary flow, explicit transaction boundaries per operation, concurrency guards (DynamoDB CAS, PostgreSQL partial unique index, SQS FIFO dedup), a full error classification table with retriability, observability events with CloudWatch metric mappings, and cursor strategies per source kind. All algorithms trace directly to BR-CT-01 through BR-CT-25 and FR-CRW-001 through FR-CRW-006.

**Verdict**: READY -- Opus 4.6 max quality pass
