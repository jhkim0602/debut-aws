# Domain Entities — content-ingestion

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-02 (kind: library, parent: U6)
- Consumes: `inception/application-design/components.md` §U6 `content-ingestion`
- Consumes: `inception/application-design/component-methods.md` §8 U6 (SafeFetchPort, ParserRegistry, SourceParser, ContentIngestionApplication, JobPostingUrlImporter)
- Consumes: `inception/requirements-analysis/requirements.md` §FR-CRW-001–006
- Consumes: `construction/data-contracts/functional-design/domain-entities.md`

---

## 1. Architectural Context

`content-ingestion` is a **pure Python library** (no HTTP server, no socket listener, no direct database access). It is imported as a dependency by:

- **D4 `ai-job-worker`** — for user-initiated job-posting URL extraction via `JobPostingUrlImporter.extract_draft`
- **D5 `crawler-task`** — for scheduled source ingestion via `ContentIngestionApplication.ingest`

The library produces structured value objects that the calling runtime persists through its own repository layer. All entities below are **immutable after construction** unless explicitly noted otherwise.

---

## 2. Enumerations and Tagged Unions

### 2.1 `ContentTypeTag` (Enum)

```python
class ContentTypeTag(str, Enum):
    JOB_POSTING = "JOB_POSTING"
    BLOG_POST = "BLOG_POST"
    EVENT = "EVENT"
    DOCUMENTATION = "DOCUMENTATION"
    UNKNOWN = "UNKNOWN"
```

### 2.2 `EnrichmentStatus` (Enum)

```python
class EnrichmentStatus(str, Enum):
    NONE = "NONE"                             # No enrichment requested
    ENRICHMENT_PENDING = "ENRICHMENT_PENDING" # Enrichment dispatched, awaiting result
    ENRICHED = "ENRICHED"                     # Enrichment completed successfully
    ENRICHMENT_FAILED = "ENRICHMENT_FAILED"   # Enrichment attempted and failed
```

**State machine**:
```
NONE ─────────(enrich requested)────────> ENRICHMENT_PENDING
ENRICHMENT_PENDING ─────(success)───────> ENRICHED
ENRICHMENT_PENDING ─────(failure)───────> ENRICHMENT_FAILED
```
Transitions are forward-only. No state may revert to `NONE` after leaving it.

### 2.3 `RunStatus` (Enum)

```python
class RunStatus(str, Enum):
    RUNNING = "RUNNING"       # Fetch/parse in progress
    COMPLETED = "COMPLETED"   # All items succeeded
    PARTIAL = "PARTIAL"       # Some items succeeded, some failed
    FAILED = "FAILED"         # All items failed or fatal error encountered
```

**State machine**:
```
RUNNING ──(all items pass)──────────────> COMPLETED
RUNNING ──(some pass, policy allows)────> PARTIAL
RUNNING ──(all fail / fatal)────────────> FAILED
```
Terminal states (`COMPLETED`, `PARTIAL`, `FAILED`) are immutable.

### 2.4 `SourceType` (Enum)

```python
class SourceType(str, Enum):
    HTML_PAGE = "HTML_PAGE"
    RSS_FEED = "RSS_FEED"
    ATOM_FEED = "ATOM_FEED"
    JSON_LD = "JSON_LD"
    SITEMAP = "SITEMAP"
```

### 2.5 `PartialResultPolicy` (Tagged Union)

```python
class PartialResultPolicy:
    """Base class — discriminated by `kind` field."""
    kind: Literal["FAIL_ALL_ON_ANY_ERROR", "ALLOW_PARTIAL", "REQUIRE_MINIMUM_N"]

class FailAllOnAnyError(PartialResultPolicy):
    kind: Literal["FAIL_ALL_ON_ANY_ERROR"] = "FAIL_ALL_ON_ANY_ERROR"

class AllowPartial(PartialResultPolicy):
    kind: Literal["ALLOW_PARTIAL"] = "ALLOW_PARTIAL"

class RequireMinimumN(PartialResultPolicy):
    kind: Literal["REQUIRE_MINIMUM_N"] = "REQUIRE_MINIMUM_N"
    min_items: int  # >= 1
```

### 2.6 `IngestionErrorCode` (Enum)

```python
class IngestionErrorCode(str, Enum):
    INGESTION_DOMAIN_NOT_ALLOWED = "INGESTION_DOMAIN_NOT_ALLOWED"
    INGESTION_PRIVATE_IP_BLOCKED = "INGESTION_PRIVATE_IP_BLOCKED"
    INGESTION_REDIRECT_BLOCKED = "INGESTION_REDIRECT_BLOCKED"
    INGESTION_TOO_MANY_REDIRECTS = "INGESTION_TOO_MANY_REDIRECTS"
    INGESTION_TLS_FAILED = "INGESTION_TLS_FAILED"
    INGESTION_TIMEOUT = "INGESTION_TIMEOUT"
    INGESTION_SIZE_EXCEEDED = "INGESTION_SIZE_EXCEEDED"
    INGESTION_CONTENT_TYPE_REJECTED = "INGESTION_CONTENT_TYPE_REJECTED"
    INGESTION_HTTP_CLIENT_ERROR = "INGESTION_HTTP_CLIENT_ERROR"      # 4xx
    INGESTION_HTTP_SERVER_ERROR = "INGESTION_HTTP_SERVER_ERROR"      # 5xx
    INGESTION_PARSE_FAILED = "INGESTION_PARSE_FAILED"
    INGESTION_ENRICHMENT_FAILED = "INGESTION_ENRICHMENT_FAILED"
    INGESTION_URL_BLOCKED = "INGESTION_URL_BLOCKED"
    INGESTION_DNS_RESOLUTION_FAILED = "INGESTION_DNS_RESOLUTION_FAILED"
    INGESTION_DECOMPRESSION_BOMB = "INGESTION_DECOMPRESSION_BOMB"
```

---

## 3. Value Objects

### 3.1 `RedirectHop`

Immutable record of a single HTTP redirect hop in the chain.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `url` | `str` | `len <= 2048`, valid absolute URL | Redirect target URL |
| `resolved_ip` | `str` | Valid IPv4/IPv6 literal | IP address resolved for this hop |
| `status_code` | `int` | `300 <= v <= 399` | HTTP redirect status code |
| `tls_verified` | `bool` | — | Whether TLS verification passed for this hop |
| `dns_lookup_ms` | `int` | `>= 0` | DNS resolution latency for this hop |

**Invariants**:
- `resolved_ip` must NOT be in any blocked IP range (see §6 Blocked IP Ranges).
- `url` must NOT contain a userinfo component.
- For `https` scheme hops, `tls_verified` must be `True`.

---

### 3.2 `FetchProvenance`

Complete audit record of a single HTTP fetch operation. Embedded in `FetchedDocument` and propagated to all downstream entities.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `requested_url` | `str` | `len <= 2048` | Raw URL as supplied by caller before any normalisation |
| `final_url` | `str` | `len <= 2048` | URL after redirect chain resolution |
| `redirect_chain` | `list[RedirectHop]` | `len <= 10` | Ordered list of intermediate redirect hops |
| `resolved_ip` | `str` | Valid IPv4/IPv6 literal, public range | Final connection endpoint IP |
| `tls_verified` | `bool` | — | TLS hostname verification outcome |
| `tls_protocol_version` | `str` | e.g. `"TLSv1.3"` | Negotiated TLS version |
| `tls_cipher_suite` | `str` | e.g. `"TLS_AES_256_GCM_SHA384"` | Negotiated cipher suite |
| `certificate_fingerprint_sha256` | `str` | 64-char lowercase hex | SHA-256 of the leaf certificate DER |
| `certificate_not_after` | `datetime` (UTC) | — | Certificate expiry timestamp |
| `dns_lookup_ms` | `int` | `>= 0` | DNS resolution latency (ms) |
| `connect_ms` | `int` | `>= 0` | TCP + TLS handshake latency (ms) |
| `ttfb_ms` | `int` | `>= 0` | Time to first byte (ms) |
| `total_ms` | `int` | `>= 0` | Total round-trip time (ms) |
| `content_hash` | `str` | 64-char lowercase hex SHA-256 | Hash of decompressed response body |
| `compressed_size` | `int` | `>= 0` | Bytes received on the wire (transfer encoding) |
| `decompressed_size` | `int` | `>= 0` | Bytes after content decoding |
| `content_type` | `str` | `len <= 255` | Normalised MIME type |
| `content_encoding` | `str` or `None` | e.g. `"gzip"`, `"br"` | Content-Encoding header value |
| `http_version` | `str` | `"HTTP/1.1"` or `"HTTP/2"` | Protocol version |
| `server_header` | `str` or `None` | `len <= 255` | Server response header (for fingerprinting) |
| `fetched_at` | `datetime` (UTC) | — | Timestamp when the final response body completed |
| `policy_id` | `str` | `len <= 128` | Allowlist policy that authorised this fetch |
| `parser_id` | `str` or `None` | `len <= 128` | Parser selected for this document (set post-selection) |
| `correlation_id` | `str` | `len <= 128` | Caller-supplied trace/correlation identifier |

**Invariants**:
- `tls_verified == True` for all HTTPS fetches; objects with `tls_verified == False` are never constructed for HTTPS URLs (the fetch fails instead).
- `total_ms >= dns_lookup_ms + connect_ms + ttfb_ms` (total includes body transfer time).
- `decompressed_size >= compressed_size` is NOT guaranteed (some payloads compress poorly); no assumption on ratio.
- `content_hash` is always computed from decompressed body; never from compressed bytes.
- Every `RedirectHop.resolved_ip` in `redirect_chain` must pass the private-IP block check independently.
- `certificate_fingerprint_sha256` is populated only for HTTPS; `None` for HTTP (which is only policy-allowed in exceptional testing scenarios).

---

### 3.3 `SalaryRange`

Structured salary information extracted from job postings.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `min_value` | `Decimal` or `None` | `>= 0` | Minimum salary value |
| `max_value` | `Decimal` or `None` | `>= 0` | Maximum salary value |
| `currency` | `str` | ISO 4217, 3 chars | Currency code (e.g. `"KRW"`, `"USD"`) |
| `unit_text` | `str` or `None` | e.g. `"YEAR"`, `"MONTH"`, `"HOUR"` | Pay period |

**Invariants**:
- If both `min_value` and `max_value` are present, `min_value <= max_value`.
- At least one of `min_value` or `max_value` must be non-None.

---

### 3.4 `AiInvocationMeta`

Metadata from an AI enrichment invocation (success or failure).

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `invocation_id` | `str` | `len <= 128` | Unique ID of the AI invocation |
| `model_id` | `str` | `len <= 128` | Model identifier used |
| `input_tokens` | `int` | `>= 0` | Input token count |
| `output_tokens` | `int` | `>= 0` | Output token count |
| `latency_ms` | `int` | `>= 0` | End-to-end invocation latency |
| `invoked_at` | `datetime` (UTC) | — | When the invocation started |
| `completed_at` | `datetime` (UTC) or `None` | — | When it completed (None if timed out) |
| `error_code` | `str` or `None` | — | Error code if failed |
| `error_message` | `str` or `None` | `len <= 1024` | Error message if failed (no PII) |
| `capability` | `str` | `len <= 64` | Enrichment capability requested (e.g. `"CONTENT_ENRICH"`) |

---

## 4. Root Entities

### 4.1 `SafeFetchRequest`

Input value object for `SafeFetchPort.fetch`. Carries all parameters for SSRF-defended fetch execution.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `url` | `str` | `len <= 2048`, valid absolute URL, `https` default | Target URL to fetch |
| `policy_id` | `str` | `len <= 128`, must exist in compiled allowlist | References approved domain policy |
| `allowed_content_types` | `frozenset[str]` | Non-empty, normalised MIME types | Acceptable response MIME types |
| `connect_timeout_ms` | `int` | `1000 <= v <= 30000` | TCP + TLS connection timeout |
| `read_timeout_ms` | `int` | `0 <= v <= 60000` (0 = use total) | Per-read inactivity timeout |
| `total_timeout_ms` | `int` | `1000 <= v <= 120000` | End-to-end deadline |
| `max_compressed_bytes` | `int` | `1024 <= v <= 52428800` (1KB–50MB) | Maximum transfer bytes |
| `max_decompressed_bytes` | `int` | `1024 <= v <= 104857600` (1KB–100MB) | Maximum decoded body size |
| `max_redirect_hops` | `int` | `0 <= v <= 10` | Maximum redirect chain length |
| `follow_redirects` | `bool` | — | If `False`, any 3xx response is an error |
| `caller_correlation_id` | `str` | `len <= 128`, non-empty | Trace ID for provenance and error envelopes |
| `user_agent` | `str` | `len <= 512` | User-Agent header value to send |
| `accept_encoding` | `frozenset[str]` | Default: `{"gzip", "br", "deflate"}` | Accepted content encodings |

**Invariants**:
- `policy_id` must reference an existing `ApprovedDomainPolicy`; unknown ID raises `INGESTION_DOMAIN_NOT_ALLOWED` immediately.
- `url` must NOT contain a userinfo component (any embedded credentials trigger `INGESTION_URL_BLOCKED`).
- `total_timeout_ms >= connect_timeout_ms`; violated construction is rejected.
- `max_decompressed_bytes >= max_compressed_bytes`; violated construction is rejected.
- If `follow_redirects == False`, `max_redirect_hops` has no effect (any redirect is fatal).

---

### 4.2 `FetchedDocument`

Immutable value object produced by `SafeFetchPort.fetch`. Represents a successfully retrieved and validated HTTP response.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `url` | `str` | — | Originally requested URL (caller-supplied) |
| `final_url` | `str` | — | URL after all redirect resolution |
| `redirect_chain` | `tuple[RedirectHop, ...]` | `len <= 10` | Frozen ordered redirect history |
| `status_code` | `int` | `200 <= v <= 299` | HTTP response status (must be 2xx) |
| `content_type` | `str` | Normalised MIME | Response content type |
| `charset` | `str` or `None` | e.g. `"utf-8"` | Declared or detected character encoding |
| `body_bytes` | `bytes` | `len <= max_decompressed_bytes` | Decompressed response body |
| `compressed_size` | `int` | `>= 0` | Original compressed transfer size |
| `decompressed_size` | `int` | `== len(body_bytes)` | Byte length of body_bytes |
| `content_hash` | `str` | 64-char lowercase hex | SHA-256 of `body_bytes` |
| `fetched_at` | `datetime` (UTC) | — | Completion timestamp |
| `provenance` | `FetchProvenance` | — | Full audit record |
| `policy_id` | `str` | — | Policy that authorised this fetch |
| `response_headers` | `dict[str, str]` | Security-relevant subset only | Selected response headers (Content-Security-Policy, X-Robots-Tag, etc.) |

**Invariants**:
- `final_url` resolves to a public IP (not loopback, not RFC-1918, not link-local, not multicast, not carrier-grade NAT, not cloud metadata).
- `body_bytes` is always decompressed; no gzip/brotli/deflate envelope remains.
- `content_hash == sha256(body_bytes).hexdigest()` — always lowercase, no `0x` prefix.
- `decompressed_size == len(body_bytes)` — exact byte count, not an approximation.
- `redirect_chain` length <= the policy's `max_redirect_hops`.
- Object is deeply immutable (frozen dataclass / Pydantic `frozen=True`).

**Lifecycle**: Created exclusively by `SafeFetchPort.fetch`. Consumed by `ParserRegistry.select` and `SourceParser.parse`. Never persisted independently.

---

### 4.3 `CanonicalContent`

Normalised content item produced by a parser. One `FetchedDocument` may yield multiple `CanonicalContent` items (e.g., a feed with multiple entries, or a page with multiple JSON-LD blocks).

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `content_id` | `UUID` | UUID-v5, deterministic | Stable deduplication key: `uuid5(NAMESPACE, f"{content_hash}:{source_url}")` |
| `source_url` | `str` | `len <= 2048` | Canonical URL (post-redirect, normalised) |
| `content_hash` | `str` | 64-char lowercase hex | SHA-256 of the normalised body text |
| `title` | `str` or `None` | `len <= 1024` | Extracted or inferred title |
| `description` | `str` or `None` | `len <= 4096` | Summary or meta-description |
| `body_text` | `str` or `None` | `len <= 1048576` (1MB) | Clean plain-text body (HTML stripped) |
| `body_html_sanitised` | `str` or `None` | `len <= 2097152` (2MB) | Sanitised HTML (allowlisted tags only) |
| `structured_data` | `dict[str, Any]` or `None` | JSON-serialisable, `<= 1MB` serialised | Parsed JSON-LD, microdata, or OpenGraph payload |
| `published_at` | `datetime` (UTC) or `None` | — | Publication timestamp from content metadata |
| `modified_at` | `datetime` (UTC) or `None` | — | Last modification timestamp if available |
| `author` | `str` or `None` | `len <= 512` | Author name or organisation |
| `content_type_tag` | `ContentTypeTag` | — | Classified content type |
| `language` | `str` or `None` | ISO 639-1 (`"ko"`, `"en"`) | Detected or declared language |
| `parser_id` | `str` | `len <= 128` | Identifier of the parser that produced this item |
| `parser_version` | `str` | Semver (e.g. `"1.2.0"`) | Version of the parser |
| `provenance` | `FetchProvenance` | — | Full fetch provenance, propagated from source document |
| `enrichment_status` | `EnrichmentStatus` | — | Current enrichment state |
| `enrichment_meta` | `AiInvocationMeta` or `None` | — | AI enrichment metadata (non-None iff enrichment attempted) |
| `enrichment_payload` | `dict[str, Any]` or `None` | JSON-serialisable | Enrichment output (tags, summary, etc.) |
| `warnings` | `tuple[str, ...]` | — | Non-fatal extraction warnings |
| `partial` | `bool` | — | True when partial-result policy applied |
| `created_at` | `datetime` (UTC) | — | Object creation timestamp |

**Invariants**:
1. `content_id` is deterministic: `uuid5(UUID("6ba7b810-9dad-11d1-80b4-00c04fd430c8"), f"{content_hash}:{source_url}")`. Same content + same URL = same ID, always.
2. `enrichment_status` transitions are forward-only per §2.2 state machine.
3. `enrichment_meta` is `None` iff `enrichment_status in {NONE, ENRICHMENT_PENDING}`.
4. `enrichment_payload` is `None` iff `enrichment_status != ENRICHED`.
5. When `partial == True`, `warnings` must contain at least one entry describing why.
6. AI enrichment failure does NOT discard the item; `body_text` and `structured_data` remain intact.
7. `body_html_sanitised` (if present) contains only allowlisted HTML tags; never `<script>`, `<iframe>`, event handlers.
8. `content_hash` for `CanonicalContent` is SHA-256 of `body_text.encode("utf-8")` — distinct from the `FetchedDocument.content_hash` which hashes raw response bytes.

**Enrichment lifecycle diagram**:
```
[PARSED] ──(no enrichment requested)──> Terminal with enrichment_status=NONE
    |
    +──(enrichment_port.enrich called)──> enrichment_status=ENRICHMENT_PENDING
                                               |
                              +────────────────+────────────────+
                              |                                 |
                    (success)                         (failure)
                              |                                 |
                              v                                 v
              enrichment_status=ENRICHED         enrichment_status=ENRICHMENT_FAILED
              enrichment_payload=<result>        enrichment_meta.error_code=<code>
              enrichment_meta=<meta>             body_text, structured_data PRESERVED
```

---

### 4.4 `IngestionRun`

Represents one complete execution of `ContentIngestionApplication.ingest`. The calling runtime (D4/D5) uses this to persist results and report status.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `run_id` | `UUID` | Caller-assigned, idempotency key | Unique run identifier |
| `source_key` | `str` | `len <= 512` | Stable identifier for the source (e.g., RSS URL, source configuration ID) |
| `source_type` | `SourceType` | — | Classification of the source being ingested |
| `requested_at` | `datetime` (UTC) | — | When the caller triggered the run |
| `started_at` | `datetime` (UTC) | — | When `SafeFetchPort.fetch` was first invoked |
| `completed_at` | `datetime` (UTC) or `None` | — | When the run reached a terminal state |
| `status` | `RunStatus` | — | Current or terminal status |
| `items_fetched` | `int` | `>= 0` | Number of raw HTTP requests made |
| `items_parsed` | `int` | `>= 0` | Number of `CanonicalContent` items produced |
| `items_deduplicated` | `int` | `>= 0` | Items skipped by caller's dedup store (caller reports back) |
| `items_failed` | `int` | `>= 0` | Items that failed parsing |
| `items_enriched` | `int` | `>= 0` | Items that completed enrichment |
| `items_enrichment_failed` | `int` | `>= 0` | Items where enrichment failed (items still preserved) |
| `canonical_items` | `tuple[CanonicalContent, ...]` | — | Successfully produced items (empty on FAILED) |
| `errors` | `tuple[IngestionError, ...]` | — | Per-item non-fatal errors |
| `fatal_error` | `IngestionError` or `None` | — | Set only when `status == FAILED` |
| `partial_result_policy` | `PartialResultPolicy` | — | The policy applied for this run |
| `duration_ms` | `int` or `None` | `>= 0` | Computed: `completed_at - started_at` in ms |

**RunStatus transitions**:
```
RUNNING ──(all items succeed, no fatal)──────────> COMPLETED
    |
    +──(some items fail, partial policy allows)──> PARTIAL
    |
    +──(all items fail / SSRF block / fatal)─────> FAILED
```

**Invariants**:
1. `items_fetched >= items_parsed + items_failed` (dedup is post-parse, does not reduce these counters).
2. `status == FAILED` implies `len(canonical_items) == 0` AND `fatal_error is not None`.
3. `status == PARTIAL` implies `len(errors) > 0` AND `len(canonical_items) > 0`.
4. `status == COMPLETED` implies `len(errors) == 0` AND `fatal_error is None`.
5. `completed_at is not None` iff `status != RUNNING`.
6. A `PARTIAL` run is never silently promoted to `COMPLETED`.
7. `items_enriched + items_enrichment_failed <= items_parsed`.

---

### 4.5 `JobPostingDraft`

Specialised value object returned by `JobPostingUrlImporter.extract_draft`. Never persisted by the library; D4 returns it to U2 `job-control` as the import result payload.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `draft_id` | `UUID` | Deterministic UUID-v5 from `(job_id, content_hash)` | Stable draft identifier |
| `source_url` | `str` | `len <= 2048` | The URL that was fetched (post-redirect) |
| `content_hash` | `str` | 64-char lowercase hex | SHA-256 of the raw fetched body |
| `provenance` | `FetchProvenance` | — | Full fetch audit record |
| `title` | `str` or `None` | `len <= 512` | Job title extracted |
| `company` | `str` or `None` | `len <= 512` | Hiring organisation name |
| `location` | `str` or `None` | `len <= 512` | Location (may be `"REMOTE"`) |
| `employment_type` | `str` or `None` | e.g. `"FULL_TIME"`, `"PART_TIME"`, `"CONTRACT"` | Employment classification |
| `description_html` | `str` or `None` | `len <= 524288` (512KB), sanitised | HTML job description (allowlisted tags only) |
| `description_text` | `str` or `None` | `len <= 262144` (256KB) | Plain-text version of description |
| `requirements` | `tuple[str, ...]` | Each `len <= 2048` | Parsed requirement items |
| `salary_range` | `SalaryRange` or `None` | — | Structured salary if extractable |
| `apply_url` | `str` or `None` | `len <= 2048`, must be HTTPS if present | Application URL if distinct from source |
| `posted_at` | `datetime` (UTC) or `None` | — | Job posting date if available |
| `valid_through` | `datetime` (UTC) or `None` | — | Expiry date if available |
| `structured_data_raw` | `dict[str, Any]` or `None` | JSON-serialisable | Raw JSON-LD JobPosting schema as parsed |
| `extraction_warnings` | `tuple[str, ...]` | — | Fields that could not be reliably extracted |
| `partial` | `bool` | — | True when required fields are missing |
| `extracted_at` | `datetime` (UTC) | — | Extraction completion timestamp |

**Invariants**:
1. `draft_id = uuid5(UUID("6ba7b810-9dad-11d1-80b4-00c04fd430c8"), f"{job_id}:{content_hash}")` — deterministic; same URL body = same draft ID.
2. `description_html` is always sanitised: no `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<input>`, no `on*` event handler attributes, no CSS `url()` references, no `javascript:` URI schemes.
3. When `partial == True`, `extraction_warnings` must contain at least one entry.
4. Extraction failures produce explicit `extraction_warnings` or set `partial = True`; silent empty-field success is never permitted.
5. The library NEVER confirms or persists this draft; confirmation logic belongs to U2 `job-control`.
6. `apply_url` (if present) must be HTTPS; non-HTTPS apply URLs are stripped and recorded in `extraction_warnings`.

---

### 4.6 `IngestionError`

Structured, stable error value object produced at any point in the ingestion pipeline.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `code` | `IngestionErrorCode` | — | Machine-readable stable error code |
| `message` | `str` | `len <= 1024`, no PII, no stack traces | Human-readable description |
| `retryable` | `bool` | — | Whether the calling runtime should schedule a retry |
| `correlation_id` | `str` | `len <= 128` | From `SafeFetchRequest.caller_correlation_id` |
| `url` | `str` or `None` | — | URL that triggered the error (None for parse-time errors) |
| `occurred_at` | `datetime` (UTC) | — | When the error occurred |
| `details` | `dict[str, Any]` or `None` | JSON-serialisable, no secrets | Additional diagnostic context |
| `retry_after_ms` | `int` or `None` | `>= 0` | Suggested retry delay (from Retry-After header or backoff calculation) |

**Error code retryability**:

| Code | Retryable | Rationale |
|------|-----------|-----------|
| `INGESTION_DOMAIN_NOT_ALLOWED` | No | Policy enforcement; configuration change needed |
| `INGESTION_PRIVATE_IP_BLOCKED` | No | Security rule; DNS will likely resolve to same IP |
| `INGESTION_REDIRECT_BLOCKED` | No | Redirect target fails security checks |
| `INGESTION_TOO_MANY_REDIRECTS` | No | Structural; server misconfiguration |
| `INGESTION_TLS_FAILED` | No | Certificate trust chain failure |
| `INGESTION_TIMEOUT` | Yes | Transient network congestion |
| `INGESTION_SIZE_EXCEEDED` | No | Content size is structural |
| `INGESTION_CONTENT_TYPE_REJECTED` | No | MIME mismatch; content won't change |
| `INGESTION_HTTP_CLIENT_ERROR` | No | 4xx: client error, retry won't resolve |
| `INGESTION_HTTP_SERVER_ERROR` | Yes | 5xx: server-side, may recover |
| `INGESTION_PARSE_FAILED` | No | Content structure cannot be parsed |
| `INGESTION_ENRICHMENT_FAILED` | Yes | AI provider may recover |
| `INGESTION_URL_BLOCKED` | No | Pre-flight validation; structural |
| `INGESTION_DNS_RESOLUTION_FAILED` | Yes | DNS may be transiently unreachable |
| `INGESTION_DECOMPRESSION_BOMB` | No | Ratio limit exceeded; intentional attack |

**Invariants**:
- `message` never contains PII, raw stack traces, or internal system paths.
- `details` never contains secrets, tokens, or credentials.
- `retry_after_ms` is populated only when `retryable == True`.

---

### 4.7 `ApprovedDomainPolicy`

Configuration value object loaded at library initialisation. Defines what the library is permitted to fetch.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `policy_id` | `str` | `len <= 128`, unique within the policy set | Unique policy identifier |
| `allowed_domains` | `frozenset[str]` | Non-empty, each `len <= 253` | Exact hostnames or `*.subdomain` patterns |
| `scheme` | `str` | `"https"` (default) or `"http"` (exceptional test-only) | Required URL scheme |
| `allowed_ports` | `frozenset[int]` | Non-empty, each `1 <= v <= 65535` | Permitted ports (default `{443}`) |
| `max_redirect_hops` | `int` | `0 <= v <= 10` | Maximum redirect chain length for this policy |
| `max_compressed_bytes` | `int` | `>= 1024` | Maximum transfer size for this policy |
| `max_decompressed_bytes` | `int` | `>= 1024` | Maximum body size for this policy |
| `rate_limit_rps` | `float` or `None` | `> 0` | Requests per second limit (None = unlimited) |
| `rate_limit_burst` | `int` or `None` | `>= 1` | Burst capacity for rate limiter |
| `robots_txt_compliance` | `bool` | Default `True` | Whether to honour robots.txt for this policy |
| `custom_headers` | `dict[str, str]` | — | Additional request headers (no Authorization or Cookie) |
| `description` | `str` or `None` | `len <= 1024` | Human-readable policy purpose |
| `created_at` | `datetime` (UTC) | — | When this policy was registered |
| `updated_at` | `datetime` (UTC) or `None` | — | Last modification timestamp |

**Invariants**:
1. A policy with empty `allowed_domains` is rejected at load time.
2. Wildcard patterns (`*.example.com`) match exactly one subdomain level: `sub.example.com` matches, `deep.sub.example.com` does not.
3. Double wildcards (`*.*.example.com`) are syntactically invalid and rejected at load time.
4. Policies are **immutable at runtime**; changes require explicit reload via the configuration port (`PolicyReloadPort`).
5. `custom_headers` must NOT contain `Authorization`, `Cookie`, `Proxy-Authorization`, or any header that could leak credentials.
6. `rate_limit_rps` and `rate_limit_burst` are both set or both None.
7. `max_decompressed_bytes >= max_compressed_bytes` (rejected at load time otherwise).

---

### 4.8 `ParserDescriptor`

Registry entry describing a parser's capabilities and selection priority.

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `parser_id` | `str` | `len <= 128`, unique | Stable identifier for the parser |
| `parser_version` | `str` | Semver | Current version |
| `priority` | `int` | `1 <= v <= 1000`, higher = preferred | Selection priority when multiple parsers claim a document |
| `supported_content_types` | `frozenset[str]` | Non-empty | MIME types this parser can handle |
| `url_patterns` | `frozenset[str]` or `None` | Regex patterns | Optional URL-based selection (e.g., `*.github.com/*`) |
| `structural_signals` | `frozenset[str]` or `None` | JSON path expressions | Body signals that indicate affinity (e.g., `@context=schema.org`) |
| `instance` | `SourceParser` | — | The parser implementation |

**Invariants**:
- `parser_id` is unique within the registry; duplicate registration raises at initialisation.
- Selection uses: content_type match -> url_pattern match -> structural_signal match -> priority as tiebreaker.

---

## 5. Entity Relationship Diagram

```
SafeFetchRequest ──(input)──> SafeFetchPort ──(produces)──> FetchedDocument
                                    |                              |
                                    |                              +──(embeds)──> FetchProvenance
                                    |                              |                    |
                                    |                              |                    +──(contains)──> RedirectHop[0..10]
                                    |                              |
                                    +──(enforces)──> ApprovedDomainPolicy
                                                           |
FetchedDocument ──(input)──> ParserRegistry ──(selects)──> ParserDescriptor.instance (SourceParser)
                                                                    |
                                                                    +──(produces)──> CanonicalContent[1..*]
                                                                                          |
                                                                                          +──(embeds)──> FetchProvenance
                                                                                          +──(optional)──> AiInvocationMeta

ContentIngestionApplication.ingest ──(orchestrates)──> IngestionRun
    |                                                       |
    +──(uses)──> SafeFetchPort                              +──(contains)──> CanonicalContent[0..*]
    +──(uses)──> ParserRegistry                             +──(contains)──> IngestionError[0..*]
    +──(uses)──> EnrichmentPort                             +──(governed by)──> PartialResultPolicy

JobPostingUrlImporter.extract_draft ──(specialised facade)──> JobPostingDraft
    |                                                              |
    +──(uses)──> SafeFetchPort                                     +──(embeds)──> FetchProvenance
    +──(uses)──> ParserRegistry                                    +──(optional)──> SalaryRange
```

**Cardinality summary**:
- `SafeFetchRequest` 1:1 `FetchedDocument` (one request = one document or one error)
- `FetchedDocument` 1:1 `FetchProvenance` (composition)
- `FetchProvenance` 1:N `RedirectHop` (0 to max_redirect_hops)
- `FetchedDocument` 1:N `CanonicalContent` (one document may yield multiple parsed items)
- `CanonicalContent` 1:1 `FetchProvenance` (propagated reference)
- `CanonicalContent` 0..1:1 `AiInvocationMeta` (only when enrichment attempted)
- `IngestionRun` 1:N `CanonicalContent` (0 if FAILED)
- `IngestionRun` 1:N `IngestionError` (0 if COMPLETED)
- `ApprovedDomainPolicy` 1:N `SafeFetchPort` invocations (one policy governs many fetches)

---

## 6. Blocked IP Ranges (Reference Table)

All resolved IPs are checked against this table before any TCP connection.

| CIDR | Description | Protocol |
|------|-------------|----------|
| `127.0.0.0/8` | IPv4 loopback | IPv4 |
| `::1/128` | IPv6 loopback | IPv6 |
| `10.0.0.0/8` | RFC-1918 Class A private | IPv4 |
| `172.16.0.0/12` | RFC-1918 Class B private | IPv4 |
| `192.168.0.0/16` | RFC-1918 Class C private | IPv4 |
| `169.254.0.0/16` | Link-local | IPv4 |
| `fe80::/10` | IPv6 link-local | IPv6 |
| `224.0.0.0/4` | Multicast | IPv4 |
| `ff00::/8` | IPv6 multicast | IPv6 |
| `100.64.0.0/10` | Carrier-grade NAT (RFC 6598) | IPv4 |
| `169.254.169.254/32` | AWS EC2 instance metadata v1/v2 | IPv4 |
| `fd00:ec2::254/128` | AWS EC2 IPv6 instance metadata | IPv6 |
| `0.0.0.0/8` | "This" network | IPv4 |
| `192.0.0.0/24` | IETF Protocol Assignments | IPv4 |
| `192.0.2.0/24` | TEST-NET-1 (documentation) | IPv4 |
| `198.51.100.0/24` | TEST-NET-2 (documentation) | IPv4 |
| `203.0.113.0/24` | TEST-NET-3 (documentation) | IPv4 |
| `240.0.0.0/4` | Reserved for future use | IPv4 |
| `fc00::/7` | Unique local address (IPv6 private) | IPv6 |
| `2001:db8::/32` | IPv6 documentation range | IPv6 |

---

## 7. Deduplication Contract

Deduplication is **content-hash based**, not URL-based. The same URL may return different content on successive fetches (hash changes). The library:

1. Always fetches and parses (no short-circuit on URL match).
2. Computes `content_id` deterministically from `(content_hash, source_url)`.
3. Reports `items_deduplicated` count but does NOT suppress items.
4. The calling runtime checks `content_id` against its own dedup store before persisting.

The library provides the dedup signal; the dedup decision belongs to the caller.

---

## 8. Configuration Port Contract

The library exposes a `PolicyReloadPort` for runtime policy updates without process restart:

```python
class PolicyReloadPort(Protocol):
    async def reload_policies(self) -> Result[PolicyReloadReport, ConfigError]: ...
    def get_active_policies(self) -> frozenset[ApprovedDomainPolicy]: ...
    def get_policy(self, policy_id: str) -> ApprovedDomainPolicy | None: ...
```

`reload_policies` is atomic: either all policies are replaced or the previous set remains active. Partial reload is not supported.

---

## Review

All entities are defined with exact types, constraints, invariants, and lifecycle state machines. The entity set covers the full scope of UoW-02 including SSRF defence, parser registry, content normalisation, deduplication, provenance, enrichment, partial-result policy, and approved-domain allowlist.

**Verdict**: READY — Opus 4.6 max quality pass
