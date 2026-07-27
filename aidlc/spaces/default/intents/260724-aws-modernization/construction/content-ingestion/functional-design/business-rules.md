# Business Rules — content-ingestion

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-02 (kind: library, parent: U6)
- Consumes: `inception/application-design/components.md` §U6, §5.1 security constraints
- Consumes: `inception/application-design/component-methods.md` §8 U6 (SafeFetchPort, ParserRegistry, SourceParser, ContentIngestionApplication, JobPostingUrlImporter)
- Consumes: `inception/requirements-analysis/requirements.md` §FR-CRW-001–006
- Consumes: `construction/content-ingestion/functional-design/domain-entities.md`
- Consumes: `inception/application-design/services.md` (D4 ai-job-worker, D5 crawler-task boundaries)

---

## Business Rules

---

### BR-CI-01 — Approved Domain Allowlist Enforcement

**Statement**: Every URL submitted to `SafeFetchPort.fetch` must match an active `ApprovedDomainPolicy` entry. A URL whose hostname is not covered by the referenced `policy_id` is rejected before any network connection is attempted.

**Rationale**: Prevents the library from being used as an open proxy. Only explicitly approved sources may be fetched, limiting attack surface and ensuring compliance with source terms of service (FR-CRW-006).

**Scope**: Enforced by `SafeFetchPort` at the start of every fetch invocation.

**Pass criterion**: The URL's hostname matches at least one entry in `policy.allowed_domains`, the scheme matches `policy.scheme`, and the port is in `policy.allowed_ports`.

**Fail criterion**: `INGESTION_DOMAIN_NOT_ALLOWED` is raised (non-retryable) if `policy_id` is unknown or the hostname/scheme/port combination fails to match. No DNS lookup, no TCP connection, no bytes transferred.

---

### BR-CI-02 — SSRF Private-IP Block (Pre-Connection)

**Statement**: After DNS resolution and before any TCP connection is initiated, every resolved IP address must be validated against the blocked IP range table (domain-entities.md §6). This check applies to the initial request and is repeated for every redirect hop.

**Rationale**: Prevents server-side request forgery (SSRF) attacks that use DNS rebinding, redirects, or internal service discovery to reach private infrastructure, cloud metadata endpoints, or other restricted network resources.

**Scope**: Enforced by `SafeFetchPort` after DNS resolution, before TCP SYN.

**Pass criterion**: All resolved IP addresses (including all A/AAAA records when DNS returns multiple) are in public, non-reserved ranges.

**Fail criterion**: `INGESTION_PRIVATE_IP_BLOCKED` is raised (non-retryable) on the first blocked IP encountered. Connection is never attempted. The blocked IP and the DNS-resolved hostname are logged in `IngestionError.details` for audit.

---

### BR-CI-03 — DNS Rebinding Defence

**Statement**: The IP address used for the actual TCP connection must be the same IP address that passed the pre-connection validation. The library must pin the resolved IP for the connection and must not re-resolve DNS between validation and connection.

**Rationale**: DNS rebinding attacks return a legitimate IP on first resolution and a private IP on second resolution. Pinning prevents time-of-check/time-of-use (TOCTOU) exploits.

**Scope**: Enforced by `SafeFetchPort` connection layer (socket-level IP pinning).

**Pass criterion**: The TCP connection is made to exactly the IP that was validated, with no intermediate DNS re-resolution.

**Fail criterion**: If the runtime re-resolves DNS and gets a different IP, the connection is aborted with `INGESTION_PRIVATE_IP_BLOCKED` and the discrepancy is logged.

---

### BR-CI-04 — Redirect Chain Validation

**Statement**: Each HTTP redirect hop is individually validated. Every redirect target must pass domain allowlist (BR-CI-01), private-IP check (BR-CI-02), and DNS pinning (BR-CI-03). The total redirect chain must not exceed `max_redirect_hops`.

**Rationale**: Redirects are a common SSRF vector. An attacker may redirect from an allowed domain to an internal IP. Each hop must be independently validated to prevent chained bypass attacks (FR-CRW-001 safety requirement).

**Scope**: Enforced by `SafeFetchPort` on every 3xx response when `follow_redirects == True`.

**Pass criterion**: All hops have public IPs, allowed domains, allowed schemes, no credentials in URL, and total hops <= `max_redirect_hops`.

**Fail criterion**:
- Domain mismatch on any hop: `INGESTION_DOMAIN_NOT_ALLOWED`
- Private IP on any hop: `INGESTION_REDIRECT_BLOCKED`
- Hop count exceeded: `INGESTION_TOO_MANY_REDIRECTS`
- Credentials in redirect URL: `INGESTION_URL_BLOCKED`
- Scheme downgrade (HTTPS -> HTTP) on any hop: `INGESTION_URL_BLOCKED`

---

### BR-CI-05 — TLS Strict Verification

**Statement**: All HTTPS connections must complete TLS handshake with full hostname verification, valid certificate chain, and trusted CA. No TLS bypass, no certificate pinning override, no self-signed certificate acceptance.

**Rationale**: Ensures data integrity and prevents man-in-the-middle interception of fetched content. Certificate details are recorded in provenance for audit trail.

**Scope**: Enforced by `SafeFetchPort` TLS layer on every HTTPS connection.

**Pass criterion**: TLS handshake completes with: (1) hostname matches certificate SAN or CN, (2) certificate chain terminates at a system-trusted CA, (3) certificate is within its validity period, (4) no revocation detected (if OCSP stapling available).

**Fail criterion**: `INGESTION_TLS_FAILED` is raised (non-retryable). The specific failure reason (expired, hostname mismatch, untrusted CA, revoked) is recorded in `IngestionError.details`.

---

### BR-CI-06 — Multi-Dimensional Timeout Enforcement

**Statement**: Three independent timeout dimensions are enforced: connect timeout (TCP + TLS), read timeout (per-read inactivity), and total timeout (end-to-end deadline). Exceeding any single dimension terminates the operation.

**Rationale**: Prevents resource exhaustion from slow-loris attacks, unresponsive servers, and large response streaming. Ensures the library never blocks indefinitely (FR-CRW-003 retry boundary).

**Scope**: Enforced by `SafeFetchPort` at the transport and application layers.

**Pass criterion**: All three dimensions complete within their respective limits.

**Fail criterion**: `INGESTION_TIMEOUT` is raised (retryable). The specific dimension that was exceeded is recorded in `IngestionError.details.timeout_type` (`"connect"` | `"read"` | `"total"`).

---

### BR-CI-07 — Streaming Response Size Enforcement

**Statement**: Response body size limits are enforced during streaming, not after buffering. Both compressed (transfer) and decompressed (content) bytes are counted in real-time. Exceeding either limit immediately terminates the connection.

**Rationale**: Prevents memory exhaustion from unexpectedly large responses. Streaming enforcement means no oversized buffer is ever allocated (FR-CRW-001 safety, FR-CRW-003 isolation).

**Scope**: Enforced by `SafeFetchPort` body reader.

**Pass criterion**: `compressed_bytes <= max_compressed_bytes` AND `decompressed_bytes <= max_decompressed_bytes` at all times during streaming.

**Fail criterion**: `INGESTION_SIZE_EXCEEDED` is raised (non-retryable). Connection is immediately closed. Partial body bytes are discarded (not returned as partial result at this layer).

---

### BR-CI-08 — Decompression Bomb Detection

**Statement**: If the ratio of decompressed bytes to compressed bytes exceeds 100:1 at any point during streaming, the response is treated as a potential decompression bomb and rejected.

**Rationale**: Prevents zip-bomb-style attacks where a small compressed payload expands to exhaust memory. The 100:1 ratio threshold catches intentional abuse while allowing normal gzip efficiency (typically 3:1 to 10:1 for text).

**Scope**: Enforced by `SafeFetchPort` decompression layer.

**Pass criterion**: `decompressed_bytes / compressed_bytes <= 100` at every streaming checkpoint (checked every 64KB of decompressed output).

**Fail criterion**: `INGESTION_DECOMPRESSION_BOMB` is raised (non-retryable). Connection immediately closed.

---

### BR-CI-09 — Content-Type Validation

**Statement**: The response `Content-Type` header must be present and must match one of the MIME types in `SafeFetchRequest.allowed_content_types` after normalisation (lowercase, parameters stripped for comparison).

**Rationale**: Prevents processing of unexpected content (binary executables, archives, multimedia) that could exploit parser vulnerabilities or waste resources.

**Scope**: Enforced by `SafeFetchPort` after receiving response headers, before streaming body.

**Pass criterion**: Normalised MIME type (e.g., `text/html`, `application/json`) matches at least one allowed type.

**Fail criterion**: `INGESTION_CONTENT_TYPE_REJECTED` is raised (non-retryable). Body is never streamed or buffered.

---

### BR-CI-10 — URL Pre-Flight Validation

**Statement**: Before DNS resolution, the URL undergoes structural validation: (1) valid absolute URL syntax, (2) no userinfo component (embedded credentials), (3) scheme matches policy, (4) no fragment-only URL, (5) hostname is not an IP literal in a blocked range.

**Rationale**: Catches trivially invalid or dangerous URLs before any network activity. Prevents credential leakage through URL-embedded auth.

**Scope**: Enforced by `SafeFetchPort` as the first step of `fetch`.

**Pass criterion**: URL parses correctly, has no userinfo, has an allowed scheme, and if the host component is an IP literal it passes BR-CI-02.

**Fail criterion**: `INGESTION_URL_BLOCKED` is raised (non-retryable). No DNS lookup is performed.

---

### BR-CI-11 — Parser Explicit Selection (No Silent Fallback)

**Statement**: `ParserRegistry.select` must return exactly one parser or fail explicitly. There is no catch-all "default" parser that silently processes unknown content types. When multiple parsers claim a document, the highest-priority parser wins and an ambiguity warning is logged.

**Rationale**: Prevents silent data quality degradation from wrong-parser selection. Forces explicit parser coverage decisions (FR-CRW-001 normalisation correctness).

**Scope**: Enforced by `ParserRegistry.select`.

**Pass criterion**: Exactly one parser claims the document (or the highest-priority parser among multiple claimants is selected, with warning logged).

**Fail criterion**: `INGESTION_PARSE_FAILED` is raised when zero parsers claim the document. The content type, URL, and registered parser IDs are logged for debugging.

---

### BR-CI-12 — Parser Must Produce At Least One Item or Fail Explicitly

**Statement**: A parser invocation must either produce at least one `CanonicalContent` item or return an explicit `IngestionError`. Returning an empty list without an error is forbidden.

**Rationale**: Prevents silent data loss where a parser silently fails and returns nothing, causing the run to appear successful with zero items.

**Scope**: Enforced by `ContentIngestionApplication` after `SourceParser.parse` returns.

**Pass criterion**: `len(parse_result) >= 1` OR `parse_result.is_err`.

**Fail criterion**: If `parse_result` is `Ok([])` (empty success), the orchestrator converts it to `INGESTION_PARSE_FAILED` with message "Parser returned empty result without error".

---

### BR-CI-13 — Content Hash Determinism

**Statement**: Content hashes must be computed deterministically from the normalised content bytes, with no dependency on fetch timestamp, caller context, request parameters, or response headers. The same content always produces the same hash.

**Rationale**: Deduplication correctness depends on hash determinism. Non-deterministic hashes would cause phantom duplicates or missed dedup (FR-CRW-001 deduplication contract).

**Scope**: Enforced by `SafeFetchPort` (raw body hash) and `CanonicalContent` construction (normalised text hash).

**Pass criterion**: `FetchedDocument.content_hash == sha256(body_bytes).hexdigest()` AND `CanonicalContent.content_hash == sha256(body_text.encode("utf-8")).hexdigest()`. Both are lowercase hex, no prefix.

**Fail criterion**: Any non-determinism in hash computation is an implementation defect. Verified by property-based tests with identical inputs.

---

### BR-CI-14 — AI Enrichment Failure Preservation

**Statement**: A failed AI enrichment invocation must NEVER discard, corrupt, or modify the successfully parsed `CanonicalContent`. The item is preserved with `enrichment_status = ENRICHMENT_FAILED`, all original fields intact, and the failure metadata recorded in `enrichment_meta`.

**Rationale**: FR-CRW-004 mandates that AI failure must not lose original normalised content. The system must degrade gracefully — content without enrichment is strictly better than no content at all.

**Scope**: Enforced by `ContentIngestionApplication` enrichment sub-workflow.

**Pass criterion**: After enrichment failure: (1) `enrichment_status == ENRICHMENT_FAILED`, (2) `body_text` is unchanged, (3) `structured_data` is unchanged, (4) `enrichment_meta` contains failure metadata, (5) item is included in `IngestionRun.canonical_items`, (6) warning is appended to `warnings`.

**Fail criterion**: If any of: item is dropped from results, body_text is None/empty after failure, structured_data is modified, enrichment_meta is None after failure attempt, or status shows ENRICHED despite failure.

---

### BR-CI-15 — JobPosting HTML Sanitisation

**Statement**: `JobPostingDraft.description_html` must be processed through an allowlist-based DOM sanitiser before inclusion in the draft. The sanitiser operates on a parsed DOM tree (not regex substitution).

**Rationale**: Prevents XSS via job posting content that will be rendered in the user's browser. DOM-based sanitisation is required because regex sanitisation is bypass-prone.

**Scope**: Enforced by `JobPostingUrlImporter` during draft construction.

**Pass criterion**: Output contains only allowlisted tags (`p, br, ul, ol, li, strong, em, b, i, h1-h6, pre, code, blockquote, a[href], table, thead, tbody, tr, td, th, dl, dt, dd, span`). All `on*` attributes removed. All `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<input>`, `<style>` tags removed. All CSS `url()` removed. All `javascript:`, `data:`, `vbscript:` URI schemes in `href`/`src` removed.

**Fail criterion**: Any prohibited element or attribute survives sanitisation. Verified by feeding known XSS payloads (OWASP XSS Filter Evasion Cheat Sheet vectors) through the sanitiser.

---

### BR-CI-16 — JobPosting Strict Partial-Result Policy

**Statement**: `JobPostingUrlImporter` always uses `FAIL_ALL_ON_ANY_ERROR` policy. A partial job posting draft that fails to extract any content from the URL cannot be confirmed by U2 and must fail explicitly rather than returning a meaningless empty draft.

**Rationale**: The user-facing job import workflow requires actionable content. An empty draft with no title, no description, no structured data provides no value and creates a confusing user experience.

**Scope**: Enforced by `JobPostingUrlImporter.extract_draft`.

**Pass criterion**: Either a complete/partial draft is returned (with `partial=True` and extraction warnings for optional missing fields), OR `INGESTION_PARSE_FAILED` is returned.

**Fail criterion**: Returning a draft with all extractable fields as None (silent success with no useful content). Returning `COMPLETED` status when the parser produced nothing.

---

### BR-CI-17 — No Direct Network Exposure

**Statement**: The library must not open any network listening socket, bind to any port, or import any HTTP server framework. All entry points are Python function calls invoked by the hosting runtime (D4 or D5).

**Rationale**: Architectural boundary enforcement. The library is a pure dependency; network exposure, authentication, rate limiting, and request routing belong to the hosting runtime.

**Scope**: Enforced by code review and static analysis. Verified by import graph inspection.

**Pass criterion**: No `socket.listen`, `socket.bind`, `asyncio.start_server`, no Flask/FastAPI/Starlette/aiohttp server imports, no `uvicorn`/`gunicorn` usage anywhere in the library package.

**Fail criterion**: Any network listener or HTTP framework server import detected in the `content_ingestion` package.

---

### BR-CI-18 — No Direct Database Access

**Statement**: The library must not import any database driver, ORM, or connection pool. It produces structured value objects; persistence is the caller's responsibility.

**Rationale**: Separation of concerns. Database connection management, transaction boundaries, and retry logic belong to the hosting runtime (D4/D5), not to the content processing library.

**Scope**: Enforced by code review and import inspection.

**Pass criterion**: No `sqlalchemy`, `asyncpg`, `psycopg`, `databases`, `tortoise-orm`, or any database driver import in the library package.

**Fail criterion**: Any database access or connection import detected.

---

### BR-CI-19 — Idempotent Content ID Generation

**Statement**: `content_id` is a deterministic UUID-v5 computed as `uuid5(NAMESPACE_CONTENT, f"{content_hash}:{source_url}")` using the fixed namespace `6ba7b810-9dad-11d1-80b4-00c04fd430c8`. The same hash + URL always produces the same `content_id`, regardless of when, where, or how many times the computation runs.

**Rationale**: Enables callers to implement idempotent upsert without prior state queries. Two independent runs that fetch the same content from the same URL produce the same ID (FR-CRW-001 deduplication).

**Scope**: Enforced by `CanonicalContent` construction.

**Pass criterion**: For any fixed `(content_hash, source_url)` pair, repeated calls to the ID generator always return the same UUID.

**Fail criterion**: Non-determinism in UUID generation (e.g., using uuid4, or including timestamps in the input).

---

### BR-CI-20 — Partial Result Policy Correctness

**Statement**: The partial result policy must be applied exactly as configured. `FAIL_ALL_ON_ANY_ERROR` produces `FAILED` on any item failure. `ALLOW_PARTIAL` returns successful items and records failures. `REQUIRE_MINIMUM_N` requires at least N successes. A `PARTIAL` status is never silently promoted to `COMPLETED`.

**Rationale**: Callers depend on accurate status to make persistence and retry decisions. Silent promotion of PARTIAL to COMPLETED would hide data quality issues (FR-CRW-004).

**Scope**: Enforced by `ContentIngestionApplication.apply_partial_policy`.

**Pass criterion**: Final `RunStatus` exactly reflects the policy semantics. `PARTIAL` runs always have `len(errors) > 0`. `COMPLETED` runs always have `len(errors) == 0`.

**Fail criterion**: Status mismatch (e.g., COMPLETED with non-empty errors, PARTIAL with empty canonical_items, FAILED with non-empty canonical_items).

---

### BR-CI-21 — Error Message Safety

**Statement**: All `IngestionError.message` and `IngestionError.details` fields must be free of: PII, raw stack traces, internal file paths, secrets, tokens, environment variable values, and infrastructure identifiers (VPC IDs, security group names, internal hostnames).

**Rationale**: Error messages may be surfaced to callers, logged to shared observability systems, or included in user-facing error responses. Leaking internal details creates security and compliance risks.

**Scope**: Enforced by `IngestionError` construction and the error boundary in each entry point.

**Pass criterion**: Error messages contain only: the error code, the public URL that failed, the failure category, and generic timing/size information.

**Fail criterion**: Any internal path, stack frame, environment variable, token, or infrastructure identifier appears in error output.

---

### BR-CI-22 — Rate Limit Compliance

**Statement**: When an `ApprovedDomainPolicy` specifies `rate_limit_rps` and `rate_limit_burst`, the library must enforce a token-bucket rate limiter keyed by `policy_id`. Requests that exceed the rate are queued (up to the total timeout) or rejected with `INGESTION_TIMEOUT` if the total timeout expires while waiting.

**Rationale**: Prevents the library from overwhelming external sources, which could trigger IP blocks, violate terms of service, or cause service degradation (FR-CRW-006 source compliance).

**Scope**: Enforced by `SafeFetchPort` before initiating the HTTP connection.

**Pass criterion**: Under sustained load, actual request rate does not exceed `rate_limit_rps` for any policy, with burst tolerance up to `rate_limit_burst` tokens.

**Fail criterion**: Requests exceed the configured rate (verified by instrumented rate-limiter metrics under load test).

---

### BR-CI-23 — Scheme Downgrade Prevention

**Statement**: A redirect from HTTPS to HTTP is unconditionally rejected. The library never follows a downgrade redirect regardless of domain or policy configuration.

**Rationale**: HTTPS-to-HTTP downgrade exposes response content to interception and modification. Even if the HTTP target is an allowed domain, the security degradation is unacceptable.

**Scope**: Enforced by `SafeFetchPort` redirect handler.

**Pass criterion**: All redirect hops maintain or upgrade the scheme (HTTP->HTTPS allowed, HTTPS->HTTPS allowed, HTTP->HTTP allowed only if policy scheme is HTTP).

**Fail criterion**: `INGESTION_URL_BLOCKED` is raised (non-retryable) with `details.reason = "scheme_downgrade"`.

---

### BR-CI-24 — Correlation ID Propagation

**Statement**: The `caller_correlation_id` from `SafeFetchRequest` must be propagated to: `FetchProvenance.correlation_id`, every `IngestionError.correlation_id`, every `CanonicalContent`'s embedded provenance, and the `IngestionRun`'s fatal error (if any). No error or result may lack a correlation ID.

**Rationale**: Enables end-to-end request tracing from the user action (D4) or scheduled task (D5) through the ingestion pipeline to any error or result. Essential for incident investigation and observability (FR-CRW-005).

**Scope**: Enforced by all entry points and error constructors.

**Pass criterion**: Given a correlation ID input, every output object (success or failure) contains that exact correlation ID, traceable in logs and metrics.

**Fail criterion**: Any `IngestionError` or `FetchProvenance` with a missing, empty, or mismatched correlation ID.

---

### BR-CI-25 — Integration Boundary: No Retry Logic

**Statement**: The library must NOT implement retry logic internally. It executes exactly one attempt per invocation. Retry scheduling, exponential backoff, circuit breaking, and dead-letter routing are the exclusive responsibility of the calling runtime (D4 or D5).

**Rationale**: Retry logic requires persistent state (attempt count, backoff timers, circuit breaker state) and infrastructure awareness (queue visibility timeout, DLQ routing) that belong to the runtime, not a pure library. The library provides `retryable` classification; the runtime makes the retry decision (FR-CRW-003).

**Scope**: Entire library codebase.

**Pass criterion**: No `while/for` retry loops, no `tenacity`/`retrying` library imports, no `time.sleep`/`asyncio.sleep` for backoff within the library.

**Fail criterion**: Any internal retry mechanism detected.

---

## Review

25 rules covering: domain/IP/redirect/TLS security (BR-CI-01–05), resource protection (BR-CI-06–09), input validation (BR-CI-10), parser correctness (BR-CI-11–13), content preservation (BR-CI-14), output safety (BR-CI-15–16, BR-CI-21), architectural boundaries (BR-CI-17–18, BR-CI-25), idempotency (BR-CI-19–20), compliance (BR-CI-22–23), and observability (BR-CI-24).

**Verdict**: READY — Opus 4.6 max quality pass
