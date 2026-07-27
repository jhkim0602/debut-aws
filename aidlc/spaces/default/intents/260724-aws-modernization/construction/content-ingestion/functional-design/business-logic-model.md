# Business Logic Model — content-ingestion

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-02
- Consumes: `inception/application-design/component-methods.md` §8 U6
- Consumes: `construction/content-ingestion/functional-design/domain-entities.md`
- Consumes: `construction/content-ingestion/functional-design/business-rules.md`

## 1. Library Architecture Overview

`content-ingestion` is a pure Python library with no entrypoint, no HTTP server, and no direct database access. It exposes four primary entry points:

1. `SafeFetchPort.fetch` — SSRF-defended HTTP fetch
2. `ParserRegistry.select` + `SourceParser.parse` — content normalisation
3. `ContentIngestionApplication.ingest` — high-level orchestration (fetch + parse + optional enrich)
4. `JobPostingUrlImporter.extract_draft` — specialised facade for job posting URL extraction

All algorithms are pure functions or `async` coroutines with no side effects beyond the data they return. Database writes, SQS acknowledgements, and deduplication decisions are the caller's responsibility.

## 2. SafeFetch Algorithm

### 2.1 Pre-flight URL Validation

```
FUNCTION validate_url_preflight(request: SafeFetchRequest) -> Result[None, IngestionError]:
  1. Parse URL into components; reject if not valid absolute URL → INGESTION_URL_BLOCKED
  2. Reject if scheme not in policy.allowed_schemes → INGESTION_URL_BLOCKED
  3. Reject if userinfo component present → INGESTION_URL_BLOCKED
  4. Reject if port not in policy.allowed_ports → INGESTION_URL_BLOCKED
  5. Resolve hostname to IP set via DNS
  6. For each resolved IP: check against all blocked ranges (BR-CI-02)
     → INGESTION_PRIVATE_IP_BLOCKED on first match
  7. Check hostname against policy.allowed_domains allowlist (BR-CI-01)
     → INGESTION_DOMAIN_NOT_ALLOWED if no match
  8. RETURN Ok(None)
```

DNS resolution is performed before the TCP connection; the resolved IP set is captured and stored in `FetchProvenance.resolved_ip` (first result). If DNS returns multiple IPs, all must pass the private-range check.

### 2.2 HTTP Execution with Redirect Following

```
FUNCTION execute_fetch(request: SafeFetchRequest) -> Result[FetchedDocument, IngestionError]:
  hop_count = 0
  current_url = request.url
  redirect_chain = []
  
  LOOP:
    1. Pre-flight validate current_url (scheme, domain, IP) → fail immediately on any violation
    2. Open TLS connection with timeout=request.connect_timeout_ms
       → INGESTION_TIMEOUT if exceeded
    3. Verify TLS certificate (hostname, trust chain) → INGESTION_TLS_FAILED on failure
    4. Send HTTP GET request
    5. Start streaming response body with read_timeout=request.read_timeout_ms
    6. Check Content-Type header → INGESTION_CONTENT_TYPE_REJECTED if not in allowed list
    7. Stream body bytes, counting compressed and decompressed bytes simultaneously
       → INGESTION_SIZE_EXCEEDED if either limit exceeded (streaming, not buffered)
    8. If status 3xx AND follow_redirects=True:
       a. Increment hop_count; if > max_redirect_hops → INGESTION_TOO_MANY_REDIRECTS
       b. Append RedirectHop(url, resolved_ip, status_code, tls_verified) to chain
       c. current_url = Location header value
       d. CONTINUE LOOP
    9. If status not 2xx → INGESTION_HTTP_ERROR (retryable if 5xx, non-retryable if 4xx)
   10. Decompress body bytes (gzip/brotli/deflate as declared by Content-Encoding)
   11. Compute SHA-256 content_hash over decompressed bytes
   12. Record timing (dns_lookup_ms, connect_ms, ttfb_ms, total_ms)
   13. Construct FetchProvenance with all captured fields
   14. RETURN Ok(FetchedDocument(...))
```

The check order is deliberate: domain/IP checks precede connection, TLS check precedes data, content-type check precedes body buffering, size check is streaming (no full buffer before enforcement).

### 2.3 Total Timeout Enforcement

A `total_timeout_ms` deadline is set as an outer asyncio timeout wrapping the entire loop. If the deadline fires at any point (including during redirect chain), `INGESTION_TIMEOUT` is returned with `retryable=True`.

## 3. Parser Registry and Selection Algorithm

### 3.1 Parser Selection

```
FUNCTION select_parser(document: FetchedDocument, registry: list[ParserDescriptor])
    -> Result[SourceParser, IngestionError]:
  
  candidates = [p for p in registry if p.claims(document)]
  
  IF len(candidates) == 0:
    RETURN Err(INGESTION_PARSE_FAILED, "No parser found for content_type={document.content_type}")
  
  IF len(candidates) > 1:
    LOG warning("Multiple parsers claim document", parsers=[p.id for p in candidates])
    candidates = sorted(candidates, key=lambda p: p.priority, reverse=True)
  
  RETURN Ok(candidates[0].instance)
```

Each `ParserDescriptor.claims` is a pure predicate on content type, URL pattern, or structured data signals (e.g. presence of `@context: schema.org/JobPosting` in body).

### 3.2 Parser Implementations

Three concrete parsers are shipped with the library:

**HTML + JSON-LD Parser** (`parser_id: html_jsonld_v1`):
- Extracts JSON-LD blocks from `<script type="application/ld+json">` elements.
- Falls back to Open Graph meta tags, then plain HTML title/description extraction.
- Sanitises `description_html` per BR-CI-12.
- Returns `content_type_tag = JOB_POSTING` if JSON-LD `@type == JobPosting`, else `BLOG_POST` or `UNKNOWN`.

**RSS/Atom Feed Parser** (`parser_id: rss_atom_v1`):
- Parses RSS 2.0 and Atom 1.0 feed formats.
- Returns one `CanonicalContent` per feed item (up to policy-configured maximum items per run).
- Extracts `published_at` from `<pubDate>` or `<updated>`.

**Plain JSON Parser** (`parser_id: json_v1`):
- For `application/json` responses.
- Attempts to detect JSON-LD by checking for `@context` key.
- Falls back to extracting top-level string fields by convention.

GitHub API adapter is not included in this modernization scope (removed per project.md).

## 4. ContentIngestionApplication.ingest Workflow

```
FUNCTION ingest(ctx: JobContext, command: IngestSource) -> Result[IngestionRun, IngestionError]:
  
  run = IngestionRun(
    run_id=command.run_id,
    source_key=command.source_key,
    source_type=command.source_type,
    requested_at=command.requested_at,
    started_at=utcnow(),
    status=RunStatus.RUNNING,
  )
  
  # Step 1: Build SafeFetchRequest from command
  fetch_request = SafeFetchRequest(
    url=command.source_url,
    policy_id=command.policy_id,
    allowed_content_types=command.allowed_content_types,
    connect_timeout_ms=command.connect_timeout_ms,
    read_timeout_ms=command.read_timeout_ms,
    total_timeout_ms=command.total_timeout_ms,
    max_compressed_bytes=command.max_compressed_bytes,
    max_decompressed_bytes=command.max_decompressed_bytes,
    max_redirect_hops=command.max_redirect_hops,
    caller_correlation_id=ctx.correlation_id,
  )
  
  # Step 2: Fetch
  fetch_result = await safe_fetch_port.fetch(fetch_request)
  IF fetch_result.is_err:
    run.status = RunStatus.FAILED
    run.fatal_error = fetch_result.error
    run.completed_at = utcnow()
    RETURN Ok(run)  # Run is returned; caller decides whether to surface as FAILED
  
  document = fetch_result.value
  run.items_fetched = 1  # or N for feed expansion (see §4.1)
  
  # Step 3: Select parser
  parser_result = parser_registry.select(document)
  IF parser_result.is_err:
    run.status = RunStatus.FAILED
    run.fatal_error = parser_result.error
    run.completed_at = utcnow()
    RETURN Ok(run)
  
  parser = parser_result.value
  
  # Step 4: Parse
  parse_result = await parser.parse(document)
  IF parse_result.is_err:
    run.status = RunStatus.FAILED
    run.fatal_error = parse_result.error
    run.completed_at = utcnow()
    RETURN Ok(run)
  
  raw_items = parse_result.value  # list[CanonicalContent]
  
  # Step 5: Apply partial result policy
  run = apply_partial_policy(run, raw_items, command.partial_result_policy)
  
  # Step 6: Optional AI enrichment (if command.enrich == True)
  IF command.enrich:
    run.canonical_items = await enrich_items(ctx, run.canonical_items, command.enrichment_config)
  
  run.completed_at = utcnow()
  RETURN Ok(run)
```

### 4.1 Feed Expansion

For RSS/Atom sources, the library first fetches the feed document, then iterates over items and fetches individual item URLs if `command.follow_item_links == True`. Each item fetch goes through the full `SafeFetchPort` pipeline. `items_fetched` reflects the total number of individual HTTP requests.

### 4.2 Partial Result Policy Application

```
FUNCTION apply_partial_policy(
    run: IngestionRun,
    items: list[CanonicalContent],
    policy: PartialResultPolicy
) -> IngestionRun:
  
  successful = [i for i in items if not i.has_fatal_error]
  failed = [i for i in items if i.has_fatal_error]
  
  run.items_parsed = len(successful)
  run.items_failed = len(failed)
  
  MATCH policy:
    CASE FAIL_ALL_ON_ANY_ERROR:
      IF len(failed) > 0:
        run.status = RunStatus.FAILED
        run.fatal_error = IngestionError(INGESTION_PARSE_FAILED, ...)
        run.canonical_items = []
      ELSE:
        run.status = RunStatus.COMPLETED
        run.canonical_items = successful
    
    CASE ALLOW_PARTIAL:
      IF len(successful) == 0:
        run.status = RunStatus.FAILED
        run.fatal_error = IngestionError(INGESTION_PARSE_FAILED, "All items failed")
      ELIF len(failed) > 0:
        run.status = RunStatus.PARTIAL
        run.canonical_items = successful
        run.errors = [item.error for item in failed]
      ELSE:
        run.status = RunStatus.COMPLETED
        run.canonical_items = successful
    
    CASE REQUIRE_MINIMUM_N(min_items):
      IF len(successful) < min_items:
        run.status = RunStatus.FAILED
        run.fatal_error = IngestionError(INGESTION_PARSE_FAILED, f"Only {len(successful)} of {min_items} required")
      ELIF len(failed) > 0:
        run.status = RunStatus.PARTIAL
        run.canonical_items = successful
      ELSE:
        run.status = RunStatus.COMPLETED
        run.canonical_items = successful
  
  RETURN run
```

## 5. JobPostingUrlImporter.extract_draft Workflow

```
FUNCTION extract_draft(
    ctx: JobContext,
    request: JobPostingUrlRequest
) -> Result[JobPostingDraft, IngestionError]:
  
  # Always uses FAIL_ALL_ON_ANY_ERROR; partial posting draft is not acceptable
  fetch_request = SafeFetchRequest(
    url=request.url,
    policy_id="job_posting_import",
    allowed_content_types=["text/html", "application/json", "application/ld+json"],
    connect_timeout_ms=5000,
    read_timeout_ms=10000,
    total_timeout_ms=20000,
    max_compressed_bytes=5_242_880,  # 5 MB
    max_decompressed_bytes=10_485_760,  # 10 MB
    max_redirect_hops=3,
    caller_correlation_id=ctx.correlation_id,
  )
  
  fetch_result = await safe_fetch_port.fetch(fetch_request)
  IF fetch_result.is_err:
    RETURN Err(fetch_result.error)
  
  document = fetch_result.value
  
  # Must select HTML+JSON-LD parser for job postings
  parser_result = parser_registry.select(document)
  IF parser_result.is_err:
    RETURN Err(IngestionError(INGESTION_PARSE_FAILED, "No HTML/JSON-LD parser available"))
  
  parse_result = await parser_result.value.parse(document)
  IF parse_result.is_err:
    RETURN Err(parse_result.error)
  
  items = parse_result.value
  job_item = next((i for i in items if i.content_type_tag == ContentTypeTag.JOB_POSTING), None)
  
  IF job_item is None:
    # Check if we at least got an HTML page — attempt best-effort extraction with partial=True
    IF len(items) > 0:
      job_item = items[0]  # fallback to first item
      partial = True
      warnings = ["No JobPosting structured data found; best-effort extraction applied"]
    ELSE:
      RETURN Err(IngestionError(INGESTION_PARSE_FAILED, "No content extracted from URL"))
  ELSE:
    partial = False
    warnings = []
  
  # Build draft
  draft_id = uuid5(NAMESPACE_URL, f"{ctx.job_id}:{document.content_hash}")
  
  # Sanitise description_html (BR-CI-12)
  sanitised_html = sanitise_html(job_item.structured_data.get("description", ""))
  
  draft = JobPostingDraft(
    draft_id=draft_id,
    source_url=document.final_url,
    content_hash=document.content_hash,
    provenance=document.provenance,
    title=extract_field(job_item, "title"),
    company=extract_field(job_item, "hiringOrganization.name"),
    location=extract_field(job_item, "jobLocation.address"),
    employment_type=extract_field(job_item, "employmentType"),
    description_html=sanitised_html,
    description_text=strip_html(sanitised_html),
    requirements=extract_list(job_item, "qualifications"),
    salary_range=extract_salary(job_item),
    apply_url=extract_field(job_item, "url"),
    structured_data_raw=job_item.structured_data,
    extraction_warnings=warnings,
    partial=partial or len(warnings) > 0,
    extracted_at=utcnow(),
  )
  
  RETURN Ok(draft)
```

### 5.1 HTML Sanitisation Algorithm

The `sanitise_html` function applies an allowlist-based sanitiser:
- Allowed tags: `p, br, ul, ol, li, strong, em, h2, h3, h4, pre, code, blockquote`
- Prohibited: `script, iframe, object, embed, form, input, style`
- All event handler attributes (`on*`) are stripped.
- All CSS `url()` references in `style` attributes are stripped.
- All `href` values are validated against the allowlist before preservation; non-https hrefs are stripped.
- The sanitiser runs on a rendered DOM, not with regex substitution.

## 6. AI Enrichment Sub-Workflow

```
FUNCTION enrich_items(
    ctx: JobContext,
    items: list[CanonicalContent],
    config: EnrichmentConfig
) -> list[CanonicalContent]:
  
  enriched = []
  FOR item IN items:
    item.enrichment_status = EnrichmentStatus.ENRICHMENT_PENDING
    
    TRY:
      ai_result = await enrichment_port.enrich(
        text=item.body_text,
        capability="CONTENT_ENRICH",
        config=config,
      )
      item.enrichment_status = EnrichmentStatus.ENRICHED
      item.enrichment_meta = ai_result.meta
      # Merge enriched fields (tags, summary, etc.) into item without overwriting originals
      item = merge_enrichment(item, ai_result.payload)
    
    EXCEPT EnrichmentError AS e:
      # BR-CI-11: Never discard original item on enrichment failure
      item.enrichment_status = EnrichmentStatus.ENRICHMENT_FAILED
      item.enrichment_meta = e.invocation_meta  # partial metadata from failed call
      item.warnings.append(f"Enrichment failed: {e.code}")
      # item.body_text and item.structured_data are unchanged
    
    enriched.append(item)
  
  RETURN enriched
```

Enrichment is always best-effort. The calling runtime decides whether to retry enrichment as a separate step. The library never retries enrichment within the same invocation.

## 7. Content Hash Computation

```
FUNCTION compute_content_hash(body_bytes: bytes) -> str:
  return hashlib.sha256(body_bytes).hexdigest()  # lowercase hex, no prefix
```

The hash is computed after decompression and before any parsing transformation. It represents the content of the raw response body, not the parsed canonical form.

## 8. Deduplication Signal

The library computes `content_id` as:

```python
NAMESPACE_CONTENT = UUID("6ba7b810-9dad-11d1-80b4-00c04fd430c8")  # fixed namespace

def compute_content_id(content_hash: str, source_url: str) -> UUID:
    return uuid5(NAMESPACE_CONTENT, f"{content_hash}:{source_url}")
```

This is deterministic: the same hash and URL always produce the same `content_id`. Callers use this to implement idempotent upsert without querying by URL.

## 9. Error Retryability Classification

| Error Code | Retryable | Rationale |
|------------|-----------|-----------|
| `INGESTION_DOMAIN_NOT_ALLOWED` | No | Policy enforcement; not transient |
| `INGESTION_PRIVATE_IP_BLOCKED` | No | Security rule; not transient |
| `INGESTION_REDIRECT_BLOCKED` | No | Security rule |
| `INGESTION_TOO_MANY_REDIRECTS` | No | Structural; retrying won't change |
| `INGESTION_TLS_FAILED` | No | Certificate trust; not transient |
| `INGESTION_TIMEOUT` | Yes | Network congestion; likely transient |
| `INGESTION_SIZE_EXCEEDED` | No | Content size; won't change on retry |
| `INGESTION_CONTENT_TYPE_REJECTED` | No | MIME mismatch; not transient |
| `INGESTION_HTTP_ERROR (5xx)` | Yes | Server error; may recover |
| `INGESTION_HTTP_ERROR (4xx)` | No | Client error; retry won't help |
| `INGESTION_PARSE_FAILED` | No | Content structure issue |
| `INGESTION_ENRICHMENT_FAILED` | Yes | AI provider may recover |
| `INGESTION_URL_BLOCKED` | No | Pre-flight validation; not transient |

The calling runtime (D4 or D5) is responsible for retry scheduling using the `retryable` flag. The library does not retry internally.

## 10. Key Invariants Summary

1. `SafeFetchPort` always checks domain, IP, TLS, timeout, size, and content-type in that order before returning a successful `FetchedDocument`.
2. No `CanonicalContent` item is ever silently dropped; all failures are recorded as `IngestionError` entries or surfaced as `fatal_error`.
3. AI enrichment failure never causes item loss; the item transitions to `ENRICHMENT_FAILED` with original data intact.
4. `JobPostingDraft.description_html` is always sanitised before the draft is returned.
5. Content hashes are deterministic SHA-256 over decompressed body bytes.
6. `content_id` is a deterministic UUID-v5; the same content always maps to the same ID.
7. The library has no network listening socket; all communication is through Python function calls.

## Review

Verdict: READY (gate: false — per-unit iteration)
