# Tech Stack Decisions — content-ingestion

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for content-ingestion

---

## 1. Runtime & Language

### 1.1 TypeScript 5.7

| Aspect | Decision |
|--------|----------|
| Language | TypeScript 5.7.x (strict mode) |
| Runtime | Node.js 22 LTS (22.x) |
| Module system | ESM (`"type": "module"` in package.json) |
| Strict flags | `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noUnusedLocals: true`, `noUnusedParameters: true` |
| Target | `ES2023` (aligns with Node.js 22 engine capabilities) |

**Rationale**: The project standardizes on TypeScript 5.7+ across all packages (@aws-debut/platform-api, @aws-debut/data-contracts, @aws-debut/web-shell). Node.js 22 LTS provides native fetch, crypto.subtle, and stable ESM support required by this library. Strict mode enforces type safety at compile time, catching null/undefined errors and type mismatches before runtime.

**Constraints respected**:
- Project-wide TypeScript version alignment (package.json shows `^5.7.0`)
- ESM-only as established by data-contracts package
- No CommonJS dual-publish complexity

---

## 2. Framework & Libraries

### 2.1 HTTP Client: undici (Node.js built-in)

| Aspect | Decision |
|--------|----------|
| Library | `undici` 7.x (ships with Node.js 22; explicit dependency for type imports) |
| Why not node-fetch | node-fetch v3 is a polyfill for an older Fetch API; undici is the native HTTP client powering `globalThis.fetch` in Node.js 22 with full control over socket-level behavior |
| Why not axios | axios bundles unnecessary browser compatibility; lacks socket-level IP pinning; heavier dependency tree |
| Key feature | `undici.Agent` with `connect` option allows DNS-resolved IP pinning (BR-CI-03) |
| Socket control | `undici.Dispatcher` API provides pre-connect hooks for IP validation before TCP SYN |

**Version**: `undici@^7.0.0` (explicit dev dependency for `@types`; runtime uses Node.js built-in)

### 2.2 HTML Parser: cheerio 1.0

| Aspect | Decision |
|--------|----------|
| Library | `cheerio@^1.0.0` |
| Parse engine | `parse5` (HTML5 spec-compliant parser, bundled by cheerio) |
| Why cheerio over raw parse5 | cheerio provides jQuery-like API for extraction (CSS selectors); parse5 alone requires manual tree traversal |
| Why not jsdom | jsdom instantiates a full browser environment (expensive: ~50ms startup, ~30MB memory per document); cheerio is parse-only (~5ms, ~5MB) |
| Why not htmlparser2 | htmlparser2 is streaming/SAX-style — better for huge documents but harder for structured extraction. cheerio wraps htmlparser2 and parse5 behind a consistent API |

**Performance target**: HTML parse < 500ms per document (typical: 5-50ms for cheerio on 500KB HTML)

### 2.3 HTML Sanitizer: DOMPurify + linkedom

| Aspect | Decision |
|--------|----------|
| Library | `dompurify@^3.2.0` with `linkedom@^0.18.0` as DOM backend |
| Why DOMPurify | Industry-standard allowlist-based sanitizer; maintained by Cure53 security team; passes all OWASP XSS vectors; operates on a DOM tree (not regex) per BR-CI-15 |
| Why linkedom | DOMPurify requires a DOM implementation; linkedom is the lightest server-side DOM (~2MB vs jsdom's ~30MB) |
| Why not sanitize-html | sanitize-html uses regex-based approach for some transformations; DOMPurify is strictly DOM-based (BR-CI-15 requires DOM-based sanitization) |

**Configuration**: Strict allowlist matching BR-CI-15 tags: `p, br, ul, ol, li, strong, em, b, i, h1, h2, h3, h4, h5, h6, pre, code, blockquote, a, table, thead, tbody, tr, td, th, dl, dt, dd, span`

### 2.4 PDF Parser: pdf-parse 1.1

| Aspect | Decision |
|--------|----------|
| Library | `pdf-parse@^1.1.1` |
| Why pdf-parse over pdfjs-dist | pdf-parse wraps pdf.js with a simpler Node.js API; pdfjs-dist is designed for browsers (canvas rendering, web workers) and carries unnecessary browser code |
| Limitation | pdf-parse is maintenance-mode; if it falls behind, migration to `unpdf` (Wasm-based PDF.js wrapper) is the fallback |
| Why not pdf2json | pdf2json produces JSON structure of PDF layout rather than text extraction; wrong abstraction for content ingestion |

**Performance target**: PDF parse < 2s per 10MB document

### 2.5 Content Hashing: Node.js crypto (built-in)

| Aspect | Decision |
|--------|----------|
| Module | `node:crypto` (built-in, zero dependencies) |
| Algorithm | SHA-256 |
| Output format | Lowercase hexadecimal string (64 characters) |
| Why not crypto.subtle (WebCrypto) | WebCrypto's `subtle.digest` is async-only; for synchronous hash computation on already-buffered content, `crypto.createHash` is simpler and equally fast |
| Why not xxhash/murmurhash | SHA-256 provides cryptographic collision resistance needed for deduplication correctness; non-cryptographic hashes risk collisions at scale |

### 2.6 UUID Generation: Node.js crypto (built-in)

| Aspect | Decision |
|--------|----------|
| Module | `node:crypto` with `crypto.createHash` for UUID-v5 implementation |
| Alternative | `uuid@^11.0.0` package for standards-compliant UUID-v5 generation |
| Why UUID-v5 | Deterministic: same namespace + name always produces same UUID (BR-CI-19) |
| Namespace | Fixed: `6ba7b810-9dad-11d1-80b4-00c04fd430c8` |

**Decision**: Use `uuid@^11.0.0` for correctness guarantee on UUID-v5 RFC 9562 compliance.

### 2.7 Rate Limiting: Custom Token Bucket

| Aspect | Decision |
|--------|----------|
| Implementation | In-library token bucket (< 50 lines; no external dependency needed) |
| Why not bottleneck | bottleneck is cluster-aware with Redis backends; overkill for a single-process library rate limiter |
| Why not p-limit | p-limit controls concurrency (parallel count), not rate (requests/second) |
| Key | Keyed by `policy_id`; separate bucket per policy |
| Algorithm | Standard token bucket: refill at `rate_limit_rps`, burst capacity = `rate_limit_burst` |

### 2.8 Result Type: neverthrow

| Aspect | Decision |
|--------|----------|
| Library | `neverthrow@^8.1.0` |
| Why | Provides `Result<T, E>`, `Ok`, `Err` types for explicit error handling without exceptions; matches the functional-design's `Result[T, E]` pattern |
| Why not effect-ts | effect-ts is a full effect system (> 100KB); neverthrow is < 5KB and covers only Result/Option |
| Why not plain throw | Thrown exceptions bypass TypeScript's type system; Result forces callers to handle errors explicitly |

---

## 3. Database & Storage

### 3.1 No Database

| Aspect | Decision |
|--------|----------|
| Database access | None (BR-CI-18) |
| ORM/query builder | None |
| Migrations | N/A |
| Connection pool | N/A |

**Rationale**: `content-ingestion` is a pure processing library. It produces value objects; the calling runtime (ai-jobs worker via NestJS + drizzle-orm, or crawler-task) handles persistence.

### 3.2 No Filesystem Storage

| Aspect | Decision |
|--------|----------|
| Temp files | None — all processing is in-memory |
| Cache | None — library is stateless; caller manages caching if needed |
| Config files | None — configuration injected via PolicyReloadPort |

---

## 4. AWS Services

### 4.1 Direct AWS Service Usage: None

| Aspect | Decision |
|--------|----------|
| AWS SDK | Not imported by the library |
| S3 | N/A — library does not store fetched content |
| SQS | N/A — queue interaction is the caller's responsibility |
| Secrets Manager | N/A — library has no secrets to retrieve |
| CloudWatch | N/A — metrics emission is the caller's responsibility |
| Bedrock | N/A — AI enrichment calls go through an EnrichmentPort adapter provided by the caller |

### 4.2 AWS Integration via Callers

The library integrates with AWS indirectly through its hosting runtimes:

| Caller | AWS Services Used (by caller, not library) |
|--------|---------------------------------------------|
| ai-jobs worker (D4) | SQS (job queue), DynamoDB or RDS (job state), Bedrock (AI enrichment), CloudWatch (metrics) |
| crawler-task (D5) | EventBridge (scheduling), SQS (task queue), RDS (content store), S3 (raw content archive) |

### 4.3 AWS-Only Target State Alignment

| Concern | How Library Supports AWS-Only |
|---------|-------------------------------|
| Compute | Library runs within ECS/Fargate tasks (caller's deployment) — no library-level infra |
| Networking | Library respects VPC DNS resolution; blocked ranges include AWS metadata endpoints |
| Observability | Library emits structured results with correlation IDs; caller forwards to CloudWatch/X-Ray |
| AI enrichment | EnrichmentPort abstraction allows caller to route to Bedrock without library coupling |

---

## 5. Testing Stack

### 5.1 Unit Testing: Vitest 3.x

| Aspect | Decision |
|--------|----------|
| Framework | `vitest@^3.0.0` |
| Why vitest over jest | Native ESM support (no transform workarounds); TypeScript support via esbuild (faster than ts-jest); compatible with project's existing vitest usage in web-shell |
| Coverage tool | `@vitest/coverage-v8` (V8's built-in coverage; no Istanbul instrumentation overhead) |
| Coverage floor | 80% line coverage (project mandate) |
| Watch mode | `vitest --watch` for development; `vitest run` for CI |

### 5.2 Test Utilities

| Library | Purpose | Version |
|---------|---------|---------|
| `msw@^2.7.0` | Mock HTTP responses (intercepts at network layer for SSRF defense tests) | ^2.7.0 |
| `nock@^14.0.0` | Alternative HTTP mock with explicit DNS/socket control for IP-pinning tests | ^14.0.0 |
| `@faker-js/faker@^9.3.0` | Synthetic test data generation (URLs, HTML content, JSON-LD) | ^9.3.0 |
| `fast-check@^4.0.0` | Property-based testing for hash determinism (BR-CI-13), UUID idempotency (BR-CI-19) | ^4.0.0 |

### 5.3 Security Testing

| Tool | Purpose |
|------|---------|
| XSS test vectors | Embedded OWASP XSS Filter Evasion Cheat Sheet payloads as fixture data |
| SSRF test suite | Parametrized tests for all 20 blocked CIDR ranges |
| TLS test servers | Self-signed, expired, mismatched certs via `selfsigned` package for test setup |

### 5.4 Static Analysis

| Tool | Purpose | Version |
|------|---------|---------|
| `eslint@^9.0.0` | Linting with TypeScript-aware rules | ^9.0.0 |
| `@typescript-eslint/eslint-plugin@^8.0.0` | TypeScript-specific lint rules | ^8.0.0 |
| `eslint-plugin-security@^3.0.0` | Detect security anti-patterns (eval, exec, regex DoS) | ^3.0.0 |
| TypeScript compiler (`tsc --noEmit`) | Type checking | ^5.7.0 |

### 5.5 Dependency Auditing

| Tool | Purpose |
|------|---------|
| `npm audit` / `pnpm audit` | Known CVE detection in dependency tree |
| `better-npm-audit` | CI-friendly audit with configurable severity threshold (fail on High+Critical) |

---

## 6. Alternatives Rejected

### 6.1 Language Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| Python | Functional design was prototyped in Python pseudocode, but all project packages use TypeScript. A Python library would require a separate runtime, packaging, and deployment pipeline. Team expertise is TypeScript-first. |
| Go | Excellent HTTP performance but would require CGo bindings for HTML parsing libraries; team has no Go expertise; no Go packages in the monorepo |
| Rust | Best performance but excessive compile times for a library this size; no Rust in the project; FFI complexity to integrate with Node.js callers |

### 6.2 HTTP Client Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| `node-fetch@^3.3.0` | Polyfill for older Fetch API; lacks socket-level control for IP pinning; maintenance mode since Node.js 18+ has native fetch |
| `axios@^1.7.0` | Bundles browser/Node dual support; interceptor model is flexible but hides connection-level details needed for SSRF defense; no native IP pinning |
| `got@^14.0.0` | Good Node.js HTTP client but relies on cacheable-request internals; undici is the platform-native choice with better long-term support |
| `ky@^1.7.0` | Browser-first fetch wrapper; unnecessary abstraction over Node.js native fetch |

### 6.3 HTML Parser Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| `jsdom@^25.0.0` | Full browser environment instantiation (~50ms startup, ~30MB memory per document); overkill for extraction; DOM write capabilities create attack surface |
| `htmlparser2@^9.1.0` | SAX/streaming parser — efficient but requires manual tree building for structured extraction; cheerio wraps it with better DX |
| `parse5@^7.2.0` (raw) | Spec-compliant but low-level; manual tree walking for every extraction point; cheerio provides CSS selector abstraction |
| `fast-html-parser@^1.0.0` | Unmaintained; last publish 2019; known parsing edge cases |

### 6.4 HTML Sanitizer Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| `sanitize-html@^2.13.0` | Uses regex for some transformations (BR-CI-15 requires DOM-based); less battle-tested against XSS bypass vectors |
| `xss@^1.0.0` | Whitelist-based but processes HTML as string, not DOM; known bypasses exist |
| `isomorphic-dompurify@^2.16.0` | Wraps DOMPurify + jsdom; jsdom is too heavy — linkedom is a lighter DOM backend |

### 6.5 PDF Parser Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| `pdfjs-dist@^4.9.0` | Designed for browser rendering (canvas, web workers); carries ~8MB of browser code; extraction-only use doesn't justify the weight |
| `unpdf@^0.12.0` | Wasm-based PDF.js wrapper; promising but younger project with less production mileage; considered as future migration path |
| `pdf2json@^3.1.0` | Produces layout JSON (coordinates, fonts) rather than text; wrong abstraction for content extraction |
| `pdfplumber` (Python) | Python-only; would require cross-runtime IPC |

### 6.6 Testing Framework Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| `jest@^29.7.0` | Used by platform-api but requires ts-jest transform for TypeScript; ESM support is experimental and fragile; slower startup than vitest |
| `mocha@^10.8.0` + `chai@^5.0.0` | Requires separate assertion library, coverage tool, and TypeScript compilation; more assembly required |
| `ava@^6.2.0` | Good ESM support but smaller ecosystem; less team familiarity |

### 6.7 Result Type Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| Thrown exceptions | Bypass TypeScript type checking; callers can forget to catch; no exhaustive error handling |
| `effect@^3.0.0` | Full effect system is architecturally excellent but 100KB+ bundle; learning curve; overkill for a focused library |
| `fp-ts@^2.16.0` | Functional programming toolkit; heavy type gymnastics; team unfamiliar with HKT encoding |
| `oxide.ts@^1.1.0` | Good Rust-inspired Result but smaller community; neverthrow is more widely adopted in TypeScript ecosystem |

---

## 7. Dependency Summary

### 7.1 Production Dependencies

| Package | Version | Size (unpacked) | Purpose |
|---------|---------|-----------------|---------|
| `cheerio` | ^1.0.0 | ~2MB | HTML parsing + extraction |
| `dompurify` | ^3.2.0 | ~180KB | HTML sanitization (XSS prevention) |
| `linkedom` | ^0.18.0 | ~400KB | Server-side DOM for DOMPurify |
| `pdf-parse` | ^1.1.1 | ~100KB | PDF text extraction |
| `neverthrow` | ^8.1.0 | ~15KB | Result type for explicit error handling |
| `uuid` | ^11.0.0 | ~30KB | RFC 9562 UUID-v5 generation |

**Total production dependency footprint**: ~2.7MB unpacked (excluding Node.js built-ins)

### 7.2 Dev Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
| `typescript` | ^5.7.0 | Compiler |
| `vitest` | ^3.0.0 | Test framework |
| `@vitest/coverage-v8` | ^3.0.0 | Coverage |
| `msw` | ^2.7.0 | HTTP mocking |
| `nock` | ^14.0.0 | Low-level HTTP mocking with socket control |
| `@faker-js/faker` | ^9.3.0 | Test data generation |
| `fast-check` | ^4.0.0 | Property-based testing |
| `eslint` | ^9.0.0 | Linting |
| `@typescript-eslint/eslint-plugin` | ^8.0.0 | TS lint rules |
| `eslint-plugin-security` | ^3.0.0 | Security lint rules |

---

## 8. Version Pinning Strategy

| Category | Strategy |
|----------|----------|
| Direct dependencies | Caret ranges (`^`) in package.json; pnpm lockfile pins exact versions |
| Node.js runtime | `"engines": { "node": ">=22.0.0" }` in package.json |
| TypeScript | `^5.7.0` — minor updates allowed; major requires explicit upgrade |
| Security updates | Automated via Dependabot/Renovate; Critical/High CVEs addressed within 48h |
| Lock file | `pnpm-lock.yaml` committed; CI uses `pnpm install --frozen-lockfile` |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
