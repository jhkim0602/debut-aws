# Code Generation Plan — content-ingestion

## Upstream Coverage

- Consumes: `construction/content-ingestion/functional-design/domain-entities.md`
- Consumes: `construction/content-ingestion/functional-design/business-rules.md` (BR-CI-01 to BR-CI-25)
- Consumes: `construction/content-ingestion/functional-design/business-logic-model.md`
- Consumes: `construction/content-ingestion/nfr-design/logical-components.md`
- Consumes: `construction/content-ingestion/nfr-design/security-design.md`
- Consumes: `construction/content-ingestion/nfr-requirements/tech-stack-decisions.md`
- Consumes: `construction/content-ingestion/infrastructure-design/cicd-pipeline.md`
- Consumes: `inception/units-generation/unit-of-work.md` §UoW-02

---

## Gap Analysis

### Current State

The legacy implementation exists as a **Python** package at `packages/crawler-task/` with:
- `fetcher.py`: Basic SafeFetcher using httpx with minimal SSRF (domain allowlist, basic IP check, no redirect validation, no TLS provenance, no decompression bomb, no streaming size enforcement)
- `parser.py`: Simple HTML parsers (JobBoardParser, BlogParser) using selectolax with CSS selectors; no JSON-LD, no RSS/Atom, no content-type detection
- `dedup.py`: In-memory set-based dedup (incomplete; TODO for DB check)
- `config.py`: Hardcoded settings via pydantic-settings

### Target State

A brand-new TypeScript library package `@aws-debut/content-ingestion` at `packages/content-ingestion/` per logical-components.md, implementing the complete 6-layer SSRF defence, parser registry, content normalisation, enrichment port, and partial-result policy.

### Key Gaps

1. **No TypeScript package exists** — entire library must be created from scratch
2. **No 6-layer SSRF defence** — legacy has only basic domain check + rudimentary IP check
3. **No DNS pinning** — legacy re-resolves DNS (TOCTOU vulnerability)
4. **No streaming size enforcement** — legacy buffers entire response then checks size
5. **No decompression bomb detection** — absent from legacy
6. **No TLS provenance recording** — absent from legacy
7. **No redirect per-hop validation** — legacy uses httpx built-in redirect following
8. **No parser registry with priority selection** — legacy maps source_type string to parser class
9. **No HTML sanitisation** — legacy returns raw extracted text
10. **No JSON-LD extraction** — absent from legacy
11. **No RSS/Atom feed parser** — absent from legacy
12. **No Result monad** — legacy throws exceptions
13. **No content-id UUID-v5 generation** — legacy uses simple SHA-256 hash only
14. **No enrichment port** — absent from legacy
15. **No partial-result policy** — absent from legacy
16. **No rate limiter** — absent from legacy
17. **No vitest configuration** — package does not exist yet

---

## Implementation Plan

### Phase 1: Package Scaffolding

- [x] **Step 1.1**: Create `packages/content-ingestion/` directory structure per logical-components.md §1.1:
  ```
  packages/content-ingestion/
  ├── package.json
  ├── tsconfig.json
  ├── vitest.config.ts
  ├── src/
  │   ├── index.ts
  │   ├── error/
  │   ├── hashing/
  │   ├── policy/
  │   ├── safe-fetch/
  │   ├── parser/
  │   ├── enrichment/
  │   └── orchestration/
  └── tests/
  ```
  - Trace: UoW-02 (library deployment model), logical-components.md §7.3 (dependency direction)

- [x] **Step 1.2**: Create `package.json` with:
  - Name: `@aws-debut/content-ingestion`
  - Type: `module`
  - Engines: `node >= 22.0.0`
  - Dependencies: cheerio ^1.0.0, dompurify ^3.2.0, linkedom ^0.18.0, pdf-parse ^1.1.1, neverthrow ^8.1.0, uuid ^11.0.0
  - DevDependencies: typescript ^5.7.0, vitest ^3.0.0, @vitest/coverage-v8 ^3.0.0, msw ^2.7.0, nock ^14.0.0, @faker-js/faker ^9.3.0, fast-check ^4.0.0, eslint ^9.0.0, @typescript-eslint/eslint-plugin ^8.0.0, eslint-plugin-security ^3.0.0
  - Trace: tech-stack-decisions.md §7.1, §7.2

- [x] **Step 1.3**: Create `tsconfig.json` with strict mode flags per tech-stack-decisions.md §1.1:
  - strict: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true
  - target: ES2023, module: NodeNext, moduleResolution: NodeNext
  - Trace: tech-stack-decisions.md §1.1

- [x] **Step 1.4**: Create `vitest.config.ts`:
  - Environment: node
  - Include: `tests/**/*.{test,spec}.ts`
  - Coverage provider: v8, include src/**, threshold: 80% lines
  - Trace: tech-stack-decisions.md §5.1

- [x] **Step 1.5**: Add `content-ingestion` to `packages/pnpm-workspace.yaml`
  - Trace: cicd-pipeline.md §1.2

### Phase 2: Error Module (Leaf — No Internal Dependencies)

- [x] **Step 2.1**: Create `src/error/types.ts` — Define `IngestionErrorCode` enum (15 codes per domain-entities.md §2.6), `IngestionError` value object with code, message, retryable, correlation_id, url, occurred_at, details, retry_after_ms
  - Trace: domain-entities.md §4.6, BR-CI-21

- [x] **Step 2.2**: Create `src/error/error-classifier.ts` — Map each error code to retryable boolean per domain-entities.md §4.6 retryability table
  - Trace: business-logic-model.md §9

- [x] **Step 2.3**: Create `src/error/factories.ts` — Factory functions per error code that enforce no-PII, no-stack-trace constraints (BR-CI-21)
  - Trace: security-design.md §6.3

### Phase 3: Hashing Module

- [x] **Step 3.1**: Create `src/hashing/content-hasher.ts` — SHA-256 via `node:crypto` createHash; deterministic lowercase hex output (BR-CI-13)
  - Trace: business-logic-model.md §7, tech-stack-decisions.md §2.5

- [x] **Step 3.2**: Create `src/hashing/content-id-generator.ts` — UUID-v5 using fixed namespace `6ba7b810-9dad-11d1-80b4-00c04fd430c8` with format `{content_hash}:{source_url}` (BR-CI-19)
  - Trace: business-logic-model.md §8, domain-entities.md §4.3 invariant 1

### Phase 4: Policy Module

- [x] **Step 4.1**: Create `src/policy/types.ts` — `ApprovedDomainPolicy` interface (domain-entities.md §4.7), `PolicyReloadPort` interface (domain-entities.md §8), `PolicyReloadReport`, `ConfigError`
  - Trace: domain-entities.md §4.7, §8

- [x] **Step 4.2**: Create `src/policy/policy-validator.ts` — Load-time validation: reject empty allowed_domains, reject double wildcards, reject auth headers in custom_headers, validate rate_limit pair, validate max_decompressed >= max_compressed (§4.7 invariants 1-7)
  - Trace: security-design.md §1.2, BR-CI-01 pre-flight

### Phase 5: Safe-Fetch Module (Core SSRF Defence)

- [x] **Step 5.1**: Create `src/safe-fetch/types.ts` — `SafeFetchRequest`, `FetchedDocument`, `FetchProvenance`, `RedirectHop` value objects per domain-entities.md §3.1, §3.2, §4.1, §4.2
  - Trace: domain-entities.md §3-4

- [x] **Step 5.2**: Create `src/safe-fetch/ip-range-checker.ts` — Bitwise CIDR matching for 20 blocked ranges (IPv4 + IPv6 + IPv4-mapped IPv6) per security-design.md §4.2
  - Trace: domain-entities.md §6, BR-CI-02, security-design.md §4.2

- [x] **Step 5.3**: Create `src/safe-fetch/url-validator.ts` — WHATWG URL parse, scheme/port/userinfo/domain checks (L1+L2) per security-design.md §3.4
  - Trace: BR-CI-01, BR-CI-10, business-logic-model.md §2.1

- [x] **Step 5.4**: Create `src/safe-fetch/dns-resolver.ts` — DNS resolution via `node:dns/promises`; validate ALL resolved IPs against blocked ranges; return pinned IP (L3)
  - Trace: BR-CI-02, BR-CI-03, security-design.md §4.1

- [x] **Step 5.5**: Create `src/safe-fetch/tls-connector.ts` — undici Agent creation with IP pinning (DNS rebinding defence L4), minVersion TLS 1.2, rejectUnauthorized: true
  - Trace: BR-CI-03, BR-CI-05, security-design.md §4.3

- [x] **Step 5.6**: Create `src/safe-fetch/redirect-follower.ts` — Per-hop re-validation through L1-L4; scheme downgrade rejection (L5+L6); max_redirect_hops enforcement
  - Trace: BR-CI-04, BR-CI-23, business-logic-model.md §2.2

- [x] **Step 5.7**: Create `src/safe-fetch/streaming-body-reader.ts` — Streaming size enforcement (compressed + decompressed byte counting); decompression bomb detection (100:1 ratio per 64KB chunk); Content-Type validation before streaming body
  - Trace: BR-CI-07, BR-CI-08, BR-CI-09, security-design.md §3.3

- [x] **Step 5.8**: Create `src/safe-fetch/rate-limiter.ts` — Per-policy token bucket keyed by policy_id; blocks until token available or total_timeout fires
  - Trace: BR-CI-22, tech-stack-decisions.md §2.7

- [x] **Step 5.9**: Create `src/safe-fetch/safe-fetch-port.ts` — Public facade orchestrating L1-L6 pipeline: validate URL -> rate limit -> DNS resolve -> IP check -> TLS connect (pinned) -> redirect follow -> stream body -> compute hash -> build FetchProvenance -> return FetchedDocument
  - Trace: business-logic-model.md §2.1-2.3, logical-components.md §2.1

- [x] **Step 5.10**: Create `src/safe-fetch/factory.ts` — `createSafeFetchPort(policies)` factory function
  - Trace: logical-components.md §7.1

### Phase 6: Parser Module

- [x] **Step 6.1**: Create `src/parser/types.ts` — `SourceParser` interface, `ParserDescriptor` interface per domain-entities.md §4.8, `CanonicalContent` type per domain-entities.md §4.3, enums (ContentTypeTag, EnrichmentStatus, SourceType)
  - Trace: domain-entities.md §2, §4.3, §4.8

- [x] **Step 6.2**: Create `src/parser/html-sanitizer.ts` — DOMPurify + linkedom wrapper with strict allowlist per security-design.md §3.2; allowed tags matching BR-CI-15
  - Trace: BR-CI-15, security-design.md §3.2

- [x] **Step 6.3**: Create `src/parser/html-jsonld-parser.ts` — Extracts JSON-LD from script tags, falls back to Open Graph meta tags, then HTML title/description; classifies content type; uses HtmlSanitizer for output HTML
  - Trace: business-logic-model.md §3.2 (html_jsonld_v1)

- [x] **Step 6.4**: Create `src/parser/rss-atom-parser.ts` — Parses RSS 2.0 and Atom 1.0 feeds; returns one CanonicalContent per feed item
  - Trace: business-logic-model.md §3.2 (rss_atom_v1)

- [x] **Step 6.5**: Create `src/parser/json-parser.ts` — Handles application/json; detects JSON-LD via `@context` key; falls back to top-level string fields
  - Trace: business-logic-model.md §3.2 (json_v1)

- [x] **Step 6.6**: Create `src/parser/parser-registry.ts` — Selection by content_type match -> url_pattern match -> structural_signal match -> priority tiebreaker; explicit failure when zero parsers match (BR-CI-11); empty-result guard (BR-CI-12)
  - Trace: business-logic-model.md §3.1, BR-CI-11, BR-CI-12

### Phase 7: Enrichment Module

- [x] **Step 7.1**: Create `src/enrichment/types.ts` — `EnrichmentPort` interface, `EnrichmentRequest`, `EnrichmentResponse`, `EnrichmentError`, `AiInvocationMeta` (domain-entities.md §3.4)
  - Trace: domain-entities.md §3.4, logical-components.md §2.3

### Phase 8: Orchestration Module

- [x] **Step 8.1**: Create `src/orchestration/types.ts` — `IngestionRun` (domain-entities.md §4.4), `RunStatus` enum, `PartialResultPolicy` tagged union (domain-entities.md §2.5), `JobPostingDraft` (domain-entities.md §4.5), `SalaryRange` (domain-entities.md §3.3), `IngestCommand`, `JobPostingUrlRequest`
  - Trace: domain-entities.md §2.5, §3.3, §4.4, §4.5

- [x] **Step 8.2**: Create `src/orchestration/partial-result-policy.ts` — FAIL_ALL_ON_ANY_ERROR, ALLOW_PARTIAL, REQUIRE_MINIMUM_N classification logic per business-logic-model.md §4.2
  - Trace: BR-CI-20, business-logic-model.md §4.2

- [x] **Step 8.3**: Create `src/orchestration/content-ingestion-app.ts` — High-level `ingest(ctx, command)` workflow: build request -> fetch -> select parser -> parse -> apply policy -> optional enrich -> build IngestionRun
  - Trace: business-logic-model.md §4, BR-CI-14

- [x] **Step 8.4**: Create `src/orchestration/job-posting-url-importer.ts` — Specialised facade using FAIL_ALL_ON_ANY_ERROR policy; HTML sanitisation of description; salary extraction; partial draft handling
  - Trace: business-logic-model.md §5, BR-CI-15, BR-CI-16

- [x] **Step 8.5**: Create `src/orchestration/factory.ts` — `createContentIngestionApp(config)` factory function wiring all components
  - Trace: logical-components.md §7.1

### Phase 9: Public API Index

- [x] **Step 9.1**: Create `src/index.ts` — Re-exports per logical-components.md §7.1 (SafeFetchPort, ParserRegistry, ContentIngestionApp, JobPostingUrlImporter, all public types, factory functions)
  - Trace: logical-components.md §7.1

### Phase 10: Unit Tests — Error Module

- [x] **Step 10.1**: Create `tests/error/error-classifier.test.ts`
  - Test all 15 error codes map to correct retryable/non-retryable classification
  - Test retry_after_ms is only populated when retryable == true
  - Test error message factory strips PII patterns (/home/, /Users/, stack traces)
  - **10-12 test cases**
  - Trace: BR-CI-21, security-design.md §6.3, SEC-T-31 to SEC-T-33

### Phase 11: Unit Tests — Hashing Module

- [x] **Step 11.1**: Create `tests/hashing/content-hasher.test.ts`
  - Test SHA-256 determinism (same input = same output)
  - Test output format (64-char lowercase hex, no prefix)
  - Test empty input handling
  - Property-based test with fast-check: arbitrary bytes always produce 64-char hex
  - **5-6 test cases**
  - Trace: BR-CI-13

- [x] **Step 11.2**: Create `tests/hashing/content-id-generator.test.ts`
  - Test UUID-v5 determinism (same hash+url = same UUID)
  - Test different inputs produce different UUIDs
  - Test format (valid UUID string)
  - Property-based test: idempotency under repeated calls
  - **5-6 test cases**
  - Trace: BR-CI-19

### Phase 12: Unit Tests — Policy Module

- [x] **Step 12.1**: Create `tests/policy/policy-validator.test.ts`
  - Test rejection of empty allowed_domains
  - Test rejection of double wildcards (`*.*.example.com`)
  - Test rejection of auth headers in custom_headers (Authorization, Cookie, Proxy-Authorization, Set-Cookie)
  - Test rejection when max_decompressed_bytes < max_compressed_bytes
  - Test rejection when rate_limit_rps set but rate_limit_burst absent (and vice versa)
  - Test valid policy passes validation
  - Test single-level wildcard matching (`*.example.com` matches `sub.example.com` but not `deep.sub.example.com`)
  - **10-12 test cases**
  - Trace: domain-entities.md §4.7 invariants, SEC-AUTH-03, SEC-AUTHZ-01

### Phase 13: Unit Tests — Safe-Fetch Module (SSRF Defence)

- [x] **Step 13.1**: Create `tests/safe-fetch/ip-range-checker.test.ts`
  - Parametrized tests for all 20 blocked CIDR ranges
  - Test IPv4-mapped IPv6 detection (::ffff:127.0.0.1)
  - Test public IP passes (e.g., 8.8.8.8, 1.1.1.1)
  - Test boundary IPs (first/last in each range)
  - **15 test cases**
  - Trace: SEC-T-01 to SEC-T-07, domain-entities.md §6

- [x] **Step 13.2**: Create `tests/safe-fetch/url-validator.test.ts`
  - Test rejection of userinfo (http://user:pass@host)
  - Test rejection of non-allowed scheme (ftp://)
  - Test rejection of disallowed port
  - Test rejection of domain not in allowlist
  - Test acceptance of valid HTTPS URL in allowlist
  - Test IP-literal hostname against blocked ranges
  - Test fragment-only URL rejection
  - **10-12 test cases**
  - Trace: BR-CI-10, SEC-T-08 to SEC-T-10

- [x] **Step 13.3**: Create `tests/safe-fetch/streaming-body-reader.test.ts`
  - Test enforcement at compressed_bytes limit
  - Test enforcement at decompressed_bytes limit
  - Test decompression bomb detection (ratio > 100:1)
  - Test normal gzip content passes (ratio < 100:1)
  - Test content-type validation (reject non-allowed MIME)
  - **10-12 test cases**
  - Trace: BR-CI-07, BR-CI-08, BR-CI-09, SEC-T-26 to SEC-T-30

- [x] **Step 13.4**: Create `tests/safe-fetch/rate-limiter.test.ts`
  - Test token acquisition within rate limit
  - Test blocking when tokens exhausted
  - Test token refill over time
  - Test per-policy isolation (different policy_ids have separate buckets)
  - **6-8 test cases**
  - Trace: BR-CI-22

- [x] **Step 13.5**: Create `tests/safe-fetch/safe-fetch-port.test.ts`
  - Integration test: successful fetch with full provenance
  - Test DNS resolution failure → INGESTION_DNS_RESOLUTION_FAILED
  - Test private IP → INGESTION_PRIVATE_IP_BLOCKED
  - Test domain not allowed → INGESTION_DOMAIN_NOT_ALLOWED
  - Test redirect to private IP → INGESTION_REDIRECT_BLOCKED
  - Test redirect scheme downgrade → INGESTION_URL_BLOCKED
  - Test timeout → INGESTION_TIMEOUT
  - Test TLS failure → INGESTION_TLS_FAILED
  - Test correlation_id propagation in all outputs
  - **12-15 test cases**
  - Trace: BR-CI-01 to BR-CI-06, BR-CI-23, BR-CI-24

### Phase 14: Unit Tests — Parser Module

- [x] **Step 14.1**: Create `tests/parser/html-sanitizer.test.ts`
  - Test removal of script tags
  - Test removal of iframe, object, embed, form, input, style tags
  - Test removal of on* event handlers
  - Test removal of javascript: URI scheme in href
  - Test preservation of allowed tags (p, ul, li, a[href], etc.)
  - Test OWASP XSS vectors (at least 10 from cheat sheet)
  - **12-15 test cases**
  - Trace: BR-CI-15, SEC-T-11 to SEC-T-20

- [x] **Step 14.2**: Create `tests/parser/html-jsonld-parser.test.ts`
  - Test JSON-LD extraction from script[type="application/ld+json"]
  - Test Open Graph fallback when no JSON-LD present
  - Test plain HTML title/description fallback
  - Test content type classification (JOB_POSTING from JSON-LD @type)
  - Test multiple JSON-LD blocks produce multiple CanonicalContent items
  - Test malformed JSON-LD handled gracefully (returns error, not crash)
  - **10-12 test cases**
  - Trace: business-logic-model.md §3.2, BR-CI-12

- [x] **Step 14.3**: Create `tests/parser/rss-atom-parser.test.ts`
  - Test RSS 2.0 feed parsing (multiple items)
  - Test Atom 1.0 feed parsing
  - Test published_at extraction from pubDate/updated
  - Test empty feed handling (explicit error per BR-CI-12)
  - Test malformed XML handling
  - **8-10 test cases**
  - Trace: business-logic-model.md §3.2

- [x] **Step 14.4**: Create `tests/parser/parser-registry.test.ts`
  - Test selection by content-type match
  - Test priority tiebreaker when multiple parsers match
  - Test explicit failure when no parser matches (INGESTION_PARSE_FAILED)
  - Test URL pattern-based selection
  - Test structural signal detection (@context)
  - **8-10 test cases**
  - Trace: BR-CI-11, business-logic-model.md §3.1

### Phase 15: Unit Tests — Orchestration Module

- [x] **Step 15.1**: Create `tests/orchestration/partial-result-policy.test.ts`
  - Test FAIL_ALL_ON_ANY_ERROR: any failure → FAILED status, empty canonical_items
  - Test ALLOW_PARTIAL: some success + some failure → PARTIAL status
  - Test ALLOW_PARTIAL: all fail → FAILED
  - Test REQUIRE_MINIMUM_N: below minimum → FAILED
  - Test REQUIRE_MINIMUM_N: above minimum with failures → PARTIAL
  - Test COMPLETED status: zero errors invariant
  - **10-12 test cases**
  - Trace: BR-CI-20, business-logic-model.md §4.2

- [x] **Step 15.2**: Create `tests/orchestration/content-ingestion-app.test.ts`
  - Test successful ingest flow (fetch → parse → result)
  - Test fetch failure → FAILED run with fatal_error
  - Test parser not found → FAILED run
  - Test parse failure → classified by partial-result policy
  - Test enrichment failure preserves item (BR-CI-14)
  - Test enrichment success attaches metadata
  - Test correlation_id propagation through entire pipeline
  - Test items_fetched, items_parsed, items_failed counters accuracy
  - **12-15 test cases**
  - Trace: business-logic-model.md §4, BR-CI-14, BR-CI-24

- [x] **Step 15.3**: Create `tests/orchestration/job-posting-url-importer.test.ts`
  - Test successful extraction with JSON-LD JobPosting
  - Test fallback extraction without structured data (partial=true)
  - Test HTML sanitisation of description_html
  - Test salary range extraction
  - Test apply_url HTTPS enforcement (strip non-HTTPS)
  - Test deterministic draft_id generation
  - Test FAIL_ALL_ON_ANY_ERROR policy enforcement (BR-CI-16)
  - Test empty extraction → INGESTION_PARSE_FAILED
  - **10-12 test cases**
  - Trace: business-logic-model.md §5, BR-CI-15, BR-CI-16

### Phase 16: Architecture Boundary Tests

- [x] **Step 16.1**: Create `tests/architecture/boundary.test.ts`
  - SEC-T-34: No database driver imports (sqlalchemy, asyncpg, drizzle-orm, pg)
  - SEC-T-35: No HTTP server framework imports (express, fastify, nestjs/core, hono)
  - SEC-T-36: No fs.writeFile, fs.appendFile, fs.createWriteStream imports
  - SEC-T-37: No process.env access
  - No socket.listen, socket.bind, asyncio.start_server
  - Verify dependency direction (no circular imports)
  - **6-8 test cases**
  - Trace: BR-CI-17, BR-CI-18, security-design.md §5, SEC-T-34 to SEC-T-37

### Phase 17: Property-Based Tests

- [x] **Step 17.1**: Create `tests/property/hash-determinism.test.ts`
  - fast-check: For any arbitrary Buffer, `hash(input) === hash(input)` always
  - fast-check: Hash output is always 64 lowercase hex chars
  - fast-check: content_id(hash, url) is idempotent
  - fast-check: Different (hash, url) pairs produce different content_ids with high probability
  - **4-6 property tests**
  - Trace: BR-CI-13, BR-CI-19

---

## Story-to-Code Traceability

| Business Rule | Implementation File | Test File |
|---------------|-------------------|-----------|
| BR-CI-01 (Domain allowlist) | `src/safe-fetch/url-validator.ts` | `tests/safe-fetch/url-validator.test.ts` |
| BR-CI-02 (Private IP block) | `src/safe-fetch/ip-range-checker.ts`, `src/safe-fetch/dns-resolver.ts` | `tests/safe-fetch/ip-range-checker.test.ts` |
| BR-CI-03 (DNS pinning) | `src/safe-fetch/tls-connector.ts` | `tests/safe-fetch/safe-fetch-port.test.ts` |
| BR-CI-04 (Redirect validation) | `src/safe-fetch/redirect-follower.ts` | `tests/safe-fetch/safe-fetch-port.test.ts` |
| BR-CI-05 (TLS strict) | `src/safe-fetch/tls-connector.ts` | `tests/safe-fetch/safe-fetch-port.test.ts` |
| BR-CI-06 (Timeout) | `src/safe-fetch/safe-fetch-port.ts` | `tests/safe-fetch/safe-fetch-port.test.ts` |
| BR-CI-07 (Size enforcement) | `src/safe-fetch/streaming-body-reader.ts` | `tests/safe-fetch/streaming-body-reader.test.ts` |
| BR-CI-08 (Decompression bomb) | `src/safe-fetch/streaming-body-reader.ts` | `tests/safe-fetch/streaming-body-reader.test.ts` |
| BR-CI-09 (Content-Type) | `src/safe-fetch/streaming-body-reader.ts` | `tests/safe-fetch/streaming-body-reader.test.ts` |
| BR-CI-10 (URL preflight) | `src/safe-fetch/url-validator.ts` | `tests/safe-fetch/url-validator.test.ts` |
| BR-CI-11 (Parser selection) | `src/parser/parser-registry.ts` | `tests/parser/parser-registry.test.ts` |
| BR-CI-12 (Parser non-empty) | `src/orchestration/content-ingestion-app.ts` | `tests/parser/parser-registry.test.ts` |
| BR-CI-13 (Hash determinism) | `src/hashing/content-hasher.ts` | `tests/hashing/content-hasher.test.ts`, `tests/property/hash-determinism.test.ts` |
| BR-CI-14 (Enrichment preservation) | `src/orchestration/content-ingestion-app.ts` | `tests/orchestration/content-ingestion-app.test.ts` |
| BR-CI-15 (HTML sanitisation) | `src/parser/html-sanitizer.ts` | `tests/parser/html-sanitizer.test.ts` |
| BR-CI-16 (Job strict policy) | `src/orchestration/job-posting-url-importer.ts` | `tests/orchestration/job-posting-url-importer.test.ts` |
| BR-CI-17 (No network listener) | Architecture constraint | `tests/architecture/boundary.test.ts` |
| BR-CI-18 (No DB access) | Architecture constraint | `tests/architecture/boundary.test.ts` |
| BR-CI-19 (Idempotent content_id) | `src/hashing/content-id-generator.ts` | `tests/hashing/content-id-generator.test.ts`, `tests/property/hash-determinism.test.ts` |
| BR-CI-20 (Partial result policy) | `src/orchestration/partial-result-policy.ts` | `tests/orchestration/partial-result-policy.test.ts` |
| BR-CI-21 (Error safety) | `src/error/factories.ts` | `tests/error/error-classifier.test.ts` |
| BR-CI-22 (Rate limiting) | `src/safe-fetch/rate-limiter.ts` | `tests/safe-fetch/rate-limiter.test.ts` |
| BR-CI-23 (Scheme downgrade) | `src/safe-fetch/redirect-follower.ts` | `tests/safe-fetch/safe-fetch-port.test.ts` |
| BR-CI-24 (Correlation ID) | All components | `tests/orchestration/content-ingestion-app.test.ts` |
| BR-CI-25 (No retry logic) | Architecture constraint | `tests/architecture/boundary.test.ts` |

---

## Test Coverage Summary

| Test File | Estimated Test Count | Coverage Focus |
|-----------|---------------------|----------------|
| `tests/error/error-classifier.test.ts` | 10-12 | Error codes, retryability, message safety |
| `tests/hashing/content-hasher.test.ts` | 5-6 | SHA-256 determinism |
| `tests/hashing/content-id-generator.test.ts` | 5-6 | UUID-v5 determinism |
| `tests/policy/policy-validator.test.ts` | 10-12 | Policy constraint validation |
| `tests/safe-fetch/ip-range-checker.test.ts` | 15 | 20 CIDR ranges + boundaries |
| `tests/safe-fetch/url-validator.test.ts` | 10-12 | URL structure validation |
| `tests/safe-fetch/streaming-body-reader.test.ts` | 10-12 | Size + bomb + MIME |
| `tests/safe-fetch/rate-limiter.test.ts` | 6-8 | Token bucket |
| `tests/safe-fetch/safe-fetch-port.test.ts` | 12-15 | Full pipeline integration |
| `tests/parser/html-sanitizer.test.ts` | 12-15 | XSS prevention |
| `tests/parser/html-jsonld-parser.test.ts` | 10-12 | JSON-LD + OG + fallback |
| `tests/parser/rss-atom-parser.test.ts` | 8-10 | Feed parsing |
| `tests/parser/parser-registry.test.ts` | 8-10 | Selection logic |
| `tests/orchestration/partial-result-policy.test.ts` | 10-12 | Result classification |
| `tests/orchestration/content-ingestion-app.test.ts` | 12-15 | Full orchestration |
| `tests/orchestration/job-posting-url-importer.test.ts` | 10-12 | Job posting extraction |
| `tests/architecture/boundary.test.ts` | 6-8 | Import graph rules |
| `tests/property/hash-determinism.test.ts` | 4-6 | Property-based |
| **TOTAL** | **~160-180 tests** | **>80% line coverage target** |

---

## Execution Order

Phases 1-9 implement source code bottom-up following the dependency direction rule (error → hashing → policy → safe-fetch → parser → enrichment → orchestration → index). Phases 10-17 implement tests module-by-module. Each phase is independently verifiable.

---

## Constraints

- No file at `packages/content-ingestion/` currently exists — this is a greenfield TypeScript package within the brownfield monorepo
- The legacy Python crawler-task at `packages/crawler-task/` remains untouched; it will be migrated/replaced in a separate unit
- No vitest config exists for this package — Step 1.4 creates it
- `pnpm-workspace.yaml` must be updated to include the new package (Step 1.5)
- All code uses ESM (`import`/`export`) only; no CommonJS
- All public functions return `Result<T, E>` from neverthrow; no thrown exceptions escape the library boundary
