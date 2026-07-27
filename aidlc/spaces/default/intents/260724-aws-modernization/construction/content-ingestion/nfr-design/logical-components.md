# Logical Components — content-ingestion

## Upstream Coverage

- Consumes: `construction/content-ingestion/nfr-requirements/security-requirements.md` (6-layer SSRF, STRIDE model)
- Consumes: `construction/content-ingestion/nfr-requirements/tech-stack-decisions.md` (undici, cheerio, DOMPurify, neverthrow)
- Consumes: `construction/content-ingestion/functional-design/domain-entities.md` (entity relationships, ports)
- Consumes: `construction/content-ingestion/functional-design/business-logic-model.md` (SafeFetch, ParserRegistry, ingest workflow)

---

## 1. Logical Component Inventory

### 1.1 Component Map

```
@aws-debut/content-ingestion (library package)
│
├── safe-fetch/                  ← SSRF-defended HTTP client
│   ├── SafeFetchPort            (public facade)
│   ├── UrlValidator             (L1-L2 pre-flight)
│   ├── DnsResolver              (L3 resolution + IP check)
│   ├── IpRangeChecker           (20-CIDR blocked range validation)
│   ├── TlsConnector             (L4 DNS-pinned TLS connection)
│   ├── RedirectFollower         (L5 per-hop re-validation)
│   ├── StreamingBodyReader      (size + decompression bomb defence)
│   └── RateLimiter              (per-policy token bucket)
│
├── parser/                      ← Content parsing + normalisation
│   ├── ParserRegistry           (selection by content-type/signals)
│   ├── HtmlJsonLdParser         (HTML + JSON-LD + OG extraction)
│   ├── RssAtomParser            (RSS 2.0 / Atom 1.0 feed parsing)
│   ├── JsonParser               (plain JSON / JSON-LD detection)
│   └── HtmlSanitizer            (DOMPurify allowlist wrapper)
│
├── orchestration/               ← High-level workflows
│   ├── ContentIngestionApp      (ingest orchestrator)
│   ├── JobPostingUrlImporter    (specialised job posting facade)
│   └── PartialResultPolicy      (success/failure classification)
│
├── enrichment/                  ← AI enrichment integration
│   └── EnrichmentPort           (interface — caller provides impl)
│
├── policy/                      ← Configuration management
│   ├── PolicyReloadPort         (interface — caller provides impl)
│   ├── PolicyValidator          (load-time constraint checking)
│   └── ApprovedDomainPolicy     (immutable policy value object)
│
├── hashing/                     ← Content identity
│   ├── ContentHasher            (SHA-256 computation)
│   └── ContentIdGenerator       (UUID-v5 deterministic ID)
│
└── error/                       ← Structured error handling
    ├── IngestionError           (value object with code + context)
    └── ErrorClassifier          (retryability determination)
```

### 1.2 Component Responsibilities

| Component | Responsibility | Public Surface |
|-----------|---------------|----------------|
| **SafeFetchPort** | Orchestrates the 6-layer SSRF defence pipeline; single entry point for all HTTP fetches | `fetch(request: SafeFetchRequest): Promise<Result<FetchedDocument, IngestionError>>` |
| **UrlValidator** | WHATWG URL parsing, scheme/port/userinfo/domain validation against policy | `validate(url: string, policy: ApprovedDomainPolicy): Result<ValidatedUrl, IngestionError>` |
| **DnsResolver** | Resolves hostname to IP set; validates all IPs against blocked ranges | `resolve(hostname: string): Promise<Result<ResolvedIps, IngestionError>>` |
| **IpRangeChecker** | Bitwise CIDR matching for 20 blocked ranges (IPv4 + IPv6 + mapped) | `isBlocked(ip: string): boolean` |
| **TlsConnector** | Creates undici Agent pinned to validated IP; enforces TLS 1.2+ | `connect(hostname: string, ip: string, port: number): Agent` |
| **RedirectFollower** | Follows 3xx chains re-validating each hop through L1-L4 | `followRedirects(response, hops, policy): Promise<Result<FinalResponse, IngestionError>>` |
| **StreamingBodyReader** | Streams response body with compressed/decompressed byte counting and ratio enforcement | `readBody(response, limits): Promise<Result<BodyBytes, IngestionError>>` |
| **RateLimiter** | Per-policy token bucket; blocks or queues excess requests | `acquire(policyId: string, config: RateConfig): Promise<void>` |
| **ParserRegistry** | Selects parser by content-type, URL pattern, and structural signals | `select(document: FetchedDocument): Result<SourceParser, IngestionError>` |
| **HtmlJsonLdParser** | Extracts JSON-LD, Open Graph, HTML title/description; classifies content type | `parse(document: FetchedDocument): Promise<Result<CanonicalContent[], IngestionError>>` |
| **RssAtomParser** | Parses RSS 2.0 / Atom 1.0 feeds into individual content items | `parse(document: FetchedDocument): Promise<Result<CanonicalContent[], IngestionError>>` |
| **JsonParser** | Handles application/json; detects JSON-LD by `@context` key | `parse(document: FetchedDocument): Promise<Result<CanonicalContent[], IngestionError>>` |
| **HtmlSanitizer** | DOMPurify wrapper with strict allowlist; strips XSS vectors | `sanitize(html: string): string` |
| **ContentIngestionApp** | Orchestrates fetch → parse → enrich → result classification | `ingest(ctx, command): Promise<Result<IngestionRun, IngestionError>>` |
| **JobPostingUrlImporter** | Facade for single-URL job posting extraction with strict error policy | `extractDraft(ctx, request): Promise<Result<JobPostingDraft, IngestionError>>` |
| **PartialResultPolicy** | Classifies run outcome (COMPLETED/PARTIAL/FAILED) based on item success counts | `apply(items, policy): ClassifiedResult` |
| **PolicyValidator** | Validates ApprovedDomainPolicy at load time (rejects empty domains, auth headers, invalid wildcards) | `validate(raw: unknown): Result<ApprovedDomainPolicy, ValidationError>` |
| **ContentHasher** | SHA-256 over decompressed body bytes | `hash(bytes: Buffer): string` |
| **ContentIdGenerator** | Deterministic UUID-v5 from content_hash + source_url | `generateId(hash: string, url: string): string` |
| **IngestionError** | Immutable error value with code, message (no PII), retryable flag, correlation_id | Constructor + factory functions per error code |
| **ErrorClassifier** | Maps error codes to retryable/non-retryable with suggested retry_after_ms | `classify(code: IngestionErrorCode): ErrorClassification` |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Dependency Graph (Internal)

```
ContentIngestionApp ──────┬──> SafeFetchPort ──> UrlValidator
                          │                  ──> DnsResolver ──> IpRangeChecker
                          │                  ──> TlsConnector
                          │                  ──> RedirectFollower ──> UrlValidator
                          │                  │                   ──> DnsResolver
                          │                  ──> StreamingBodyReader
                          │                  ──> RateLimiter
                          │
                          ├──> ParserRegistry ──> HtmlJsonLdParser ──> HtmlSanitizer
                          │                  ──> RssAtomParser
                          │                  ──> JsonParser
                          │
                          ├──> ContentHasher
                          ├──> ContentIdGenerator
                          ├──> PartialResultPolicy
                          └──> EnrichmentPort (interface; caller-provided)

JobPostingUrlImporter ────┬──> SafeFetchPort
                          ├──> ParserRegistry
                          ├──> HtmlSanitizer
                          ├──> ContentHasher
                          └──> ContentIdGenerator
```

### 2.2 Component Contracts

| Caller | Callee | Contract | Error Handling |
|--------|--------|----------|----------------|
| ContentIngestionApp | SafeFetchPort | `Result<FetchedDocument, IngestionError>` | Err propagated as `run.fatal_error` |
| ContentIngestionApp | ParserRegistry | `Result<SourceParser, IngestionError>` | Err propagated as `run.fatal_error` |
| ContentIngestionApp | SourceParser.parse | `Result<CanonicalContent[], IngestionError>` | Err classified by PartialResultPolicy |
| ContentIngestionApp | EnrichmentPort | `Result<EnrichmentResponse, EnrichmentError>` | Err → item.enrichment_status = FAILED; item preserved |
| SafeFetchPort | UrlValidator | `Result<ValidatedUrl, IngestionError>` | Err → immediate return, no network call |
| SafeFetchPort | DnsResolver | `Result<ResolvedIps, IngestionError>` | Err → INGESTION_DNS_RESOLUTION_FAILED |
| SafeFetchPort | IpRangeChecker | `boolean` (synchronous) | true → INGESTION_PRIVATE_IP_BLOCKED |
| SafeFetchPort | TlsConnector | `Agent` | Throws on TLS failure → INGESTION_TLS_FAILED |
| SafeFetchPort | StreamingBodyReader | `Result<BodyBytes, IngestionError>` | Err → SIZE_EXCEEDED or DECOMPRESSION_BOMB |
| SafeFetchPort | RateLimiter | `Promise<void>` (blocks until token available) | Times out → INGESTION_TIMEOUT |
| HtmlJsonLdParser | HtmlSanitizer | `string` (sanitised HTML) | Never fails — strips unknown content silently |

### 2.3 External Port Contracts (Caller-Provided)

| Port | Provider | Contract | Library's Guarantee |
|------|----------|----------|-------------------|
| PolicyReloadPort | ai-jobs worker / crawler-task | Supplies `ApprovedDomainPolicy` set | Library validates at load; rejects invalid policies |
| EnrichmentPort | ai-jobs worker (wraps Bedrock) | `enrich(request) → Result` | Library never discards items on enrichment failure |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domain Map

| Failure Domain | Components | Failure Mode | Containment |
|----------------|-----------|--------------|-------------|
| **FD-1: Network/DNS** | DnsResolver, TlsConnector | DNS timeout, NXDOMAIN, DNS rebinding | Contained within SafeFetchPort; returns IngestionError; no state leakage |
| **FD-2: Remote Server** | StreamingBodyReader, RedirectFollower | Slow response, large body, decompression bomb, redirect loops | Streaming enforcement with hard byte limits and timeouts; partial body discarded on breach |
| **FD-3: Content Parsing** | HtmlJsonLdParser, RssAtomParser, JsonParser, HtmlSanitizer | Malformed HTML, invalid JSON-LD, encoding errors | Parser failures isolated per-item; PartialResultPolicy allows surviving items |
| **FD-4: AI Enrichment** | EnrichmentPort (external) | Bedrock timeout, throttle, model error | Enrichment failure never drops items; status set to ENRICHMENT_FAILED with original data intact |
| **FD-5: Policy Configuration** | PolicyValidator, PolicyReloadPort | Invalid policy, empty allowlist, malformed wildcards | Atomic reload — all policies replaced or previous set retained; invalid policy rejected at load |
| **FD-6: Rate Limiting** | RateLimiter | Token exhaustion under burst | Request queued until token available or total_timeout_ms fires; never silently dropped |

### 3.2 Isolation Guarantees

| Isolation Property | Mechanism |
|-------------------|-----------|
| No cross-invocation state | No module-level mutable variables; each `ingest()` call starts fresh |
| No shared connections | undici Agent created per-fetch with pinned IP; disposed after response |
| No shared buffers | Body bytes scoped to function; GC reclaims after Result returned |
| No partial state on error | Every error path returns a complete `IngestionError` or `IngestionRun` with status |
| Parser isolation | Each parser receives only `FetchedDocument` — no access to other parsers' state |
| Enrichment isolation | EnrichmentPort called per-item; one item's failure does not affect others |

---

## 4. Blast Radius Mapping

### 4.1 Component Failure Impact

| If This Fails | What Breaks | What Survives | Blast Radius |
|---------------|-------------|---------------|--------------|
| **IpRangeChecker** (bug: allows private IP) | SSRF possible — attacker reaches internal services | All other security layers still active (TLS, size, sanitizer) | **Critical** — compromises primary security control |
| **UrlValidator** (bug: accepts userinfo) | Credential leakage via URL | IP check still blocks internal targets | **High** — credentials in URL exposed to target server |
| **DnsResolver** (bug: allows rebinding) | DNS rebinding SSRF | TLS hostname mismatch likely catches | **High** — IP pinning is the primary defence |
| **TlsConnector** (bug: accepts invalid cert) | MITM possible | Content hash detects tampering post-facto | **Medium** — integrity at risk, not confidentiality of library's requests (GET only) |
| **StreamingBodyReader** (bug: skips ratio check) | Decompression bomb → OOM in hosting runtime | Other invocations unaffected (no shared state) | **Medium** — affects current process only |
| **HtmlSanitizer** (bug: passes script tag) | XSS in consumer UI | Stored XSS if caller persists unsanitised | **High** — downstream users at risk |
| **RateLimiter** (bug: no enforcement) | Target server overwhelmed; IP banned | Fetch still succeeds; just too fast | **Low** — no security breach; reputation/availability risk |
| **ParserRegistry** (bug: selects wrong parser) | Incorrect content extraction | CanonicalContent may be empty/wrong | **Low** — data quality issue, not security |
| **ContentHasher** (bug: non-deterministic) | Dedup fails; duplicate content persisted | No security impact | **Low** — data duplication only |
| **PolicyValidator** (bug: accepts auth headers) | Credentials sent on outbound requests | Only to allowed domains (L2 still active) | **Medium** — credential exposure limited to allowlist |
| **EnrichmentPort** (external failure) | Items lack AI enrichment | Items preserved with ENRICHMENT_FAILED status | **Minimal** — graceful degradation by design |

### 4.2 Dependency Failure Propagation

```
undici (Node.js built-in)
  └── If compromised: All HTTP fetches affected → Critical
      Mitigation: Node.js LTS security updates

cheerio
  └── If compromised: Malicious extraction logic → High
      Mitigation: Pinned version; npm audit; output sanitised by DOMPurify

dompurify
  └── If compromised: XSS bypass → Critical
      Mitigation: Cure53 maintained; extensive test suite; linkedom isolation

linkedom
  └── If compromised: DOM manipulation for DOMPurify bypass → High
      Mitigation: Minimal surface; no network/fs; audited by DOMPurify team

pdf-parse
  └── If compromised: Malicious content during PDF parse → Medium
      Mitigation: Output sanitised; no persistence in library

neverthrow
  └── If compromised: Type-level only; no runtime behaviour → Minimal
      Mitigation: Pure type utility; 15KB; trivially auditable

uuid
  └── If compromised: Non-deterministic IDs → Low
      Mitigation: Standards-body maintained; determinism tested via fast-check
```

---

## 5. Shared Resource Identification

### 5.1 Resources Shared Across Invocations

| Resource | Scope | Sharing Pattern | Risk |
|----------|-------|-----------------|------|
| **ApprovedDomainPolicy set** | Process lifetime | Read-only after atomic load; shared across all invocations | Low — immutable; reload is atomic swap |
| **ParserRegistry** | Process lifetime | Stateless descriptors; shared across invocations | None — pure predicates, no mutable state |
| **IpRangeChecker CIDR table** | Compile-time constant | Frozen array of parsed CIDR ranges | None — immutable constant |
| **HtmlSanitizer DOMPurify instance** | Per-factory-call (reusable) | Single linkedom window reused for sanitization | Low — DOMPurify cleans DOM between uses |
| **RateLimiter token buckets** | Per policy_id, per process | Token state persists across invocations for rate enforcement | By design — rate limiting requires cross-call state |

### 5.2 Resources NOT Shared (by Design)

| Resource | Why Not Shared |
|----------|---------------|
| undici Agent / connections | Created per-fetch with pinned IP; disposed after use |
| Body buffers | Scoped to individual fetch; GC'd after Result returned |
| Correlation IDs | Per-invocation; never reused |
| IngestionRun state | Per-invocation; returned to caller |
| CanonicalContent items | Per-invocation; returned to caller |

### 5.3 No External Shared Resources

The library has zero shared external resources:
- No database connection pool
- No cache cluster (Redis/ElastiCache)
- No message queue (SQS)
- No shared filesystem
- No distributed lock

All external resource management is delegated to the hosting runtime.

---

## 6. NFR Pattern Placement

### 6.1 Security Pattern Placement

| Pattern | Component | Placement Rationale |
|---------|-----------|-------------------|
| **SSRF defence (6-layer)** | SafeFetchPort → UrlValidator → DnsResolver → IpRangeChecker → TlsConnector → RedirectFollower | Single chokepoint — all HTTP exits go through SafeFetchPort |
| **Input sanitization** | HtmlSanitizer (called by HtmlJsonLdParser) | Applied at parse output boundary — before content leaves parser |
| **Size enforcement** | StreamingBodyReader (within SafeFetchPort) | Applied during byte transfer — stops before full buffer allocation |
| **Rate limiting** | RateLimiter (within SafeFetchPort, pre-connection) | Applied before network I/O — prevents outbound flood |
| **Error scrubbing** | IngestionError factory functions | Applied at error construction — guarantees no PII/secrets in any error |
| **Policy validation** | PolicyValidator (at load time) | Applied once at startup/reload — rejects misconfigured policies early |
| **Credential prevention** | PolicyValidator.validateHeaders + UrlValidator.rejectUserinfo | Applied at configuration boundary and URL boundary — two-layer defence |

### 6.2 Reliability Pattern Placement

| Pattern | Component | Placement Rationale |
|---------|-----------|-------------------|
| **Timeout enforcement** (3-dimensional) | SafeFetchPort (outer total_timeout wrapping connect + read timeouts) | Wraps entire fetch pipeline; fires regardless of which sub-step hangs |
| **Graceful degradation** (enrichment) | ContentIngestionApp.enrich_items | Enrichment failure preserves item with ENRICHMENT_FAILED — caller gets usable content |
| **Partial result policy** | ContentIngestionApp via PartialResultPolicy | Applied after parsing — decides whether partial success is acceptable |
| **Atomic policy reload** | PolicyReloadPort contract | All-or-nothing swap — prevents half-loaded policy state |
| **Deterministic retry classification** | ErrorClassifier | Applied at error creation — caller knows immediately whether to retry |
| **Result monad (no exceptions)** | All components via `neverthrow` | Every function returns `Result<T, E>` — no uncaught exceptions escape to caller |

### 6.3 Performance Pattern Placement

| Pattern | Component | Placement Rationale |
|---------|-----------|-------------------|
| **Streaming body processing** | StreamingBodyReader | Avoids buffering entire response before size check — O(1) memory for enforcement |
| **Early termination** | SafeFetchPort (check order: domain → IP → TLS → content-type → body) | Fails fast at cheapest check; expensive operations (body read) last |
| **Lightweight DOM** | HtmlSanitizer (linkedom vs jsdom) | ~2MB vs ~30MB; ~5ms vs ~50ms per document parse |
| **No connection pooling** | SafeFetchPort (per-fetch Agent with pinned IP) | Security trumps performance — IP pinning requires fresh connections |
| **Synchronous hashing** | ContentHasher (crypto.createHash) | Body already buffered post-stream; sync hash avoids async overhead |
| **Token bucket (in-memory)** | RateLimiter | O(1) acquire/refill; no external dependency (Redis) needed for single-process |

### 6.4 Observability Pattern Placement

| Pattern | Component | What is Captured |
|---------|-----------|-----------------|
| **Provenance recording** | SafeFetchPort → FetchProvenance | URL, IP, TLS cert, timing (dns/connect/ttfb/total), hash, redirect chain |
| **Correlation ID propagation** | All components (via `caller_correlation_id`) | Passed through to every error, provenance, and enrichment metadata |
| **Structured error codes** | IngestionError (15 distinct codes) | Machine-parseable codes for alerting and dashboarding |
| **Item-level counters** | IngestionRun (items_fetched/parsed/failed/enriched) | Enables per-source success rate metrics |
| **Timing breakdown** | FetchProvenance (dns_lookup_ms, connect_ms, ttfb_ms, total_ms) | Enables latency decomposition per target |

### 6.5 Component-to-NFR Matrix

| Component | Security | Reliability | Performance | Observability |
|-----------|----------|-------------|-------------|---------------|
| SafeFetchPort | SSRF (L1-L6), TLS, Rate limit | Timeout, Result monad | Early termination, Streaming | FetchProvenance |
| UrlValidator | Domain allowlist, Credential rejection | Result monad | Fast pre-flight (no I/O) | Error codes |
| DnsResolver | IP range blocking, Rebinding prevention | Timeout, Result monad | Single resolution (pinned) | Resolved IP in provenance |
| IpRangeChecker | 20-CIDR enforcement | Pure function (cannot fail) | Bitwise O(n) check, n=20 | — |
| TlsConnector | TLS 1.2+, Cert validation | Connection timeout | — | TLS version + cipher in provenance |
| RedirectFollower | Per-hop re-validation | Hop limit, Timeout | — | Redirect chain in provenance |
| StreamingBodyReader | Size + decompression bomb | Streaming termination | O(1) memory enforcement | Compressed/decompressed sizes |
| RateLimiter | Outbound rate control | Queue until available | Token bucket O(1) | — |
| ParserRegistry | — | Result monad, priority selection | — | parser_id in CanonicalContent |
| HtmlJsonLdParser | — | Result monad | cheerio (5ms parse) | Extraction warnings |
| HtmlSanitizer | XSS prevention (DOMPurify) | Never throws (strips silently) | linkedom (lightweight) | — |
| ContentIngestionApp | — | Partial result, Enrichment degradation | — | IngestionRun counters |
| JobPostingUrlImporter | — | Strict error policy (FAIL_ALL) | — | Extraction warnings |
| PolicyValidator | Auth header rejection, Wildcard validation | Atomic reject on invalid | Load-time only | Validation errors |
| ContentHasher | Integrity verification | Deterministic (no failure mode) | Sync hash | Hash in provenance |
| ContentIdGenerator | — | Deterministic UUID-v5 | — | content_id for dedup |
| IngestionError | Error scrubbing (no PII/secrets) | Retryability classification | — | Structured codes + correlation_id |

---

## 7. Module Boundary Rules

### 7.1 Export Surface

The library exposes a minimal public API:

```typescript
// Public entry points (index.ts re-exports)
export { SafeFetchPort } from './safe-fetch/safe-fetch-port';
export { ParserRegistry } from './parser/parser-registry';
export { ContentIngestionApp } from './orchestration/content-ingestion-app';
export { JobPostingUrlImporter } from './orchestration/job-posting-url-importer';

// Public types (for caller integration)
export type { SafeFetchRequest, FetchedDocument, FetchProvenance } from './safe-fetch/types';
export type { CanonicalContent, IngestionRun, JobPostingDraft } from './orchestration/types';
export type { ApprovedDomainPolicy, PolicyReloadPort } from './policy/types';
export type { EnrichmentPort } from './enrichment/types';
export type { IngestionError, IngestionErrorCode } from './error/types';

// Public factories
export { createContentIngestionApp } from './orchestration/factory';
export { createSafeFetchPort } from './safe-fetch/factory';
```

### 7.2 Internal Boundaries (Not Exported)

| Internal Module | Why Not Exported |
|----------------|-----------------|
| IpRangeChecker | Implementation detail of DnsResolver |
| TlsConnector | Implementation detail of SafeFetchPort |
| RedirectFollower | Implementation detail of SafeFetchPort |
| StreamingBodyReader | Implementation detail of SafeFetchPort |
| RateLimiter | Implementation detail of SafeFetchPort |
| HtmlSanitizer | Implementation detail of HtmlJsonLdParser |
| UrlValidator | Implementation detail of SafeFetchPort |
| PolicyValidator | Implementation detail of PolicyReloadPort |
| ErrorClassifier | Implementation detail of IngestionError |
| ContentHasher | Implementation detail of orchestration |
| ContentIdGenerator | Implementation detail of orchestration |

### 7.3 Dependency Direction Rule

Dependencies flow **inward** only:

```
orchestration/ ──> safe-fetch/, parser/, policy/, enrichment/, hashing/, error/
safe-fetch/    ──> policy/, error/
parser/        ──> error/
policy/        ──> error/
enrichment/    ──> error/
hashing/       ──> (no internal deps)
error/         ──> (no internal deps — leaf)
```

No circular dependencies. `error/` is the leaf module depended upon by all others.
