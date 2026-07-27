# Security Requirements — content-ingestion

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for content-ingestion

---

## 1. Authentication Requirements

### 1.1 Library Authentication Model

`content-ingestion` is a stateless TypeScript library with no HTTP server, no listening socket, and no direct user interaction. It does not authenticate callers.

| Aspect | Decision |
|--------|----------|
| Caller authentication | None — the library trusts its hosting runtime (ai-jobs worker or crawler-task) to authenticate upstream requests before invoking library functions |
| Outbound authentication | No Authorization, Cookie, or Proxy-Authorization headers are sent on fetches (BR-CI-17, ApprovedDomainPolicy §4.7 invariant 5) |
| Token handling | The library never receives, stores, processes, or forwards authentication tokens of any kind |
| AWS credential access | None — the library uses no AWS SDK; callers handle AWS interactions |

### 1.2 Acceptance Criteria

- SEC-AUTH-01: Static analysis confirms zero imports of authentication middleware (passport, @nestjs/passport, jsonwebtoken, jwks-rsa).
- SEC-AUTH-02: No `Authorization`, `Cookie`, `Set-Cookie`, or `Proxy-Authorization` header is ever set on outbound requests regardless of ApprovedDomainPolicy.custom_headers values.
- SEC-AUTH-03: ApprovedDomainPolicy.custom_headers rejects keys matching `/^(authorization|cookie|proxy-authorization|set-cookie)$/i` at load time.

---

## 2. Authorization Rules

### 2.1 Domain-Level Authorization (Fetch Allowlist)

The library implements authorization as **domain-level access control** through ApprovedDomainPolicy:

| Control | Mechanism | Enforcement Point |
|---------|-----------|-------------------|
| Which domains may be fetched | `ApprovedDomainPolicy.allowed_domains` (exact hostnames or `*.subdomain` patterns) | SafeFetchPort pre-flight (BR-CI-01) |
| Which schemes are permitted | `ApprovedDomainPolicy.scheme` (default: `https`) | SafeFetchPort pre-flight (BR-CI-01) |
| Which ports are permitted | `ApprovedDomainPolicy.allowed_ports` (default: `{443}`) | SafeFetchPort pre-flight (BR-CI-01) |
| Which IPs are blocked | Blocked IP Range table (20 CIDR ranges) | SafeFetchPort post-DNS, pre-TCP (BR-CI-02) |
| Rate limit per policy | `rate_limit_rps` + `rate_limit_burst` token bucket | SafeFetchPort pre-connection (BR-CI-22) |

### 2.2 Content-Type Authorization

| Control | Mechanism |
|---------|-----------|
| Allowed response types | `SafeFetchRequest.allowed_content_types` (frozenset of MIME types) |
| Enforcement | Header inspection before body streaming (BR-CI-09) |

### 2.3 Acceptance Criteria

- SEC-AUTHZ-01: A fetch to a domain not in the active policy returns `INGESTION_DOMAIN_NOT_ALLOWED` with zero bytes transferred.
- SEC-AUTHZ-02: A fetch resolving to any of the 20 blocked CIDR ranges returns `INGESTION_PRIVATE_IP_BLOCKED` with zero TCP connections opened.
- SEC-AUTHZ-03: A redirect to a non-allowed domain returns `INGESTION_DOMAIN_NOT_ALLOWED` or `INGESTION_REDIRECT_BLOCKED`.
- SEC-AUTHZ-04: Rate limiter rejects requests exceeding `rate_limit_rps` by queueing or timing out, verified under sustained load.

---

## 3. Data Protection

### 3.1 Data-in-Transit

| Requirement | Implementation |
|-------------|----------------|
| TLS enforcement | All HTTPS connections require TLS 1.2+ with full hostname verification (BR-CI-05) |
| TLS version minimum | TLS 1.2; prefer TLS 1.3 when server supports it |
| Certificate validation | System CA trust store; no self-signed acceptance; no pinning bypass |
| Cipher suites | Node.js default secure set (ECDHE+AESGCM, ECDHE+CHACHA20POLY1305); no RC4, no DES, no NULL |
| Scheme downgrade | HTTPS-to-HTTP redirect unconditionally rejected (BR-CI-23) |
| Certificate recording | Leaf certificate SHA-256 fingerprint recorded in FetchProvenance for audit |

### 3.2 Data-at-Rest

The library does not persist data. All content exists only in memory during processing and is returned to callers as value objects. However:

| Requirement | Implementation |
|-------------|----------------|
| No disk writes | Library never writes to filesystem — no temp files, no cache files, no logs to disk |
| Memory-only processing | Body bytes, parsed content, and hashes exist only in V8 heap during invocation |
| No global state | No module-level mutable state that accumulates across invocations; each call is isolated |
| Caller responsibility | Persistence, encryption-at-rest, and retention policies are the hosting runtime's concern |

### 3.3 Data Classification

| Data Type | Classification | Handling |
|-----------|---------------|----------|
| Fetched HTML/JSON content | External Public | Sanitized before output; never treated as trusted |
| Job posting descriptions | External Public + potential PII (names, contact info in postings) | HTML sanitized; callers apply PII classification |
| Error messages | Internal Diagnostic | No PII, no stack traces, no secrets (BR-CI-21) |
| FetchProvenance | Internal Audit | Contains public IPs, URLs, timing; no secrets |
| Content hashes (SHA-256) | Internal Identifier | Deterministic; no secret material |

### 3.4 Acceptance Criteria

- SEC-DATA-01: All HTTPS connections negotiate TLS 1.2+ verified by integration test capturing `tls_protocol_version`.
- SEC-DATA-02: A server presenting an expired, self-signed, or hostname-mismatched certificate triggers `INGESTION_TLS_FAILED`.
- SEC-DATA-03: `fs` module is not imported; no filesystem write calls exist in the library source.
- SEC-DATA-04: No module-level `Map`, `Set`, `Array`, or object accumulates state across separate `ingest()` invocations.

---

## 4. Network Security

### 4.1 SSRF Prevention (Multi-Layer)

| Layer | Control | Rule Reference |
|-------|---------|----------------|
| L1: URL structure | Reject userinfo, invalid schemes, IP literals in blocked ranges | BR-CI-10 |
| L2: Domain allowlist | Hostname must match ApprovedDomainPolicy | BR-CI-01 |
| L3: DNS resolution + IP check | All resolved IPs checked against 20 blocked CIDR ranges | BR-CI-02 |
| L4: DNS pinning | TCP connects to validated IP only; no re-resolution | BR-CI-03 |
| L5: Redirect validation | Each hop re-validates L1-L4 independently | BR-CI-04 |
| L6: Scheme guard | No HTTPS-to-HTTP downgrade | BR-CI-23 |

### 4.2 Blocked IP Ranges

The following CIDR blocks are unconditionally blocked (pre-TCP):

| CIDR | Purpose |
|------|---------|
| `127.0.0.0/8`, `::1/128` | Loopback |
| `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` | RFC-1918 private |
| `169.254.0.0/16`, `fe80::/10` | Link-local |
| `169.254.169.254/32`, `fd00:ec2::254/128` | AWS EC2 metadata (IMDSv1/v2) |
| `100.64.0.0/10` | Carrier-grade NAT |
| `224.0.0.0/4`, `ff00::/8` | Multicast |
| `0.0.0.0/8` | "This" network |
| `fc00::/7` | IPv6 unique-local |
| `192.0.0.0/24`, `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32` | IETF reserved/documentation |
| `240.0.0.0/4` | Reserved for future use |

### 4.3 Resource Exhaustion Prevention

| Attack Vector | Mitigation | Rule |
|---------------|-----------|------|
| Slow-loris / slowread | Three-dimensional timeout (connect, read, total) | BR-CI-06 |
| Large response | Streaming size enforcement (compressed + decompressed limits) | BR-CI-07 |
| Decompression bomb | 100:1 ratio limit checked every 64KB | BR-CI-08 |
| Redirect loop | max_redirect_hops (0-10) | BR-CI-04 |
| Excessive requests | Per-policy token-bucket rate limiter | BR-CI-22 |

### 4.4 Outbound Request Hardening

| Requirement | Implementation |
|-------------|----------------|
| User-Agent | Configurable but never empty; identifies the bot for robots.txt compliance |
| No credential headers | Authorization, Cookie, Proxy-Authorization prohibited in custom_headers |
| Minimal header surface | Only Content-Type, Accept, Accept-Encoding, User-Agent sent by default |
| No request body | Library only performs GET requests; no POST/PUT with user data |

### 4.5 Acceptance Criteria

- SEC-NET-01: Fetch to `169.254.169.254` (IMDS) returns `INGESTION_PRIVATE_IP_BLOCKED` without TCP SYN.
- SEC-NET-02: DNS resolving to `10.0.0.1` returns `INGESTION_PRIVATE_IP_BLOCKED` even when hostname is in allowed_domains.
- SEC-NET-03: Redirect from `https://allowed.com` to `http://allowed.com` returns `INGESTION_URL_BLOCKED` with reason `scheme_downgrade`.
- SEC-NET-04: A 1GB response is terminated at `max_decompressed_bytes` with only that many bytes allocated.
- SEC-NET-05: A gzip payload with 200:1 expansion ratio triggers `INGESTION_DECOMPRESSION_BOMB` before full decompression.
- SEC-NET-06: DNS rebinding (first resolve public, second resolve private) is blocked by IP pinning.
- SEC-NET-07: Redirect chain depth > `max_redirect_hops` returns `INGESTION_TOO_MANY_REDIRECTS`.

---

## 5. Secret Management

### 5.1 Library Secret Posture

The library handles **zero secrets**:

| Aspect | Status |
|--------|--------|
| API keys | None used; library does not call authenticated external APIs |
| Database credentials | None; library has no database access (BR-CI-18) |
| AWS credentials | None; library uses no AWS SDK |
| Signing keys | None |
| Encryption keys | None |
| Environment variables | Library reads no environment variables directly |

### 5.2 Configuration Injection

ApprovedDomainPolicy is loaded at initialization via a `PolicyReloadPort` adapter provided by the hosting runtime. The library:
- Never reads configuration from environment variables
- Never reads configuration from filesystem
- Receives policy objects via constructor/factory injection
- Validates policy objects at load time (rejecting invalid structures)

### 5.3 Secret Leakage Prevention

| Vector | Mitigation |
|--------|-----------|
| Error messages | No secrets, tokens, env vars, internal paths (BR-CI-21) |
| Custom headers | Authorization/Cookie/Proxy-Authorization blocked at policy load |
| URL userinfo | Rejected at pre-flight validation (BR-CI-10) |
| Logging | Structured logging with allowlisted fields only; raw body never logged |
| Stack traces | Not included in IngestionError; internal to runtime error boundaries |

### 5.4 Acceptance Criteria

- SEC-SECRET-01: `grep -rE '(process\.env|dotenv|config\(\))' src/` returns zero matches in the library package.
- SEC-SECRET-02: A policy with `custom_headers: { "Authorization": "Bearer x" }` is rejected at load time with a validation error.
- SEC-SECRET-03: IngestionError output for every error code contains no environment variable values, no file paths beyond the public URL.
- SEC-SECRET-04: A URL with userinfo (`https://user:pass@example.com/`) triggers `INGESTION_URL_BLOCKED` before any network request.

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 (2021) Mapping

| OWASP Category | Applicability | Mitigation |
|----------------|--------------|-----------|
| A01: Broken Access Control | Medium — library enforces domain-level access control | ApprovedDomainPolicy allowlist; no bypass path |
| A02: Cryptographic Failures | Medium — TLS enforcement for data-in-transit | TLS 1.2+ mandatory; no fallback; certificate validation |
| A03: Injection | High — processes untrusted HTML/JSON from external sources | DOM-based HTML sanitizer (allowlist); no eval/exec; no template interpolation of fetched content |
| A04: Insecure Design | Low — library is a pure function pipeline | Immutable value objects; no mutable shared state; explicit error paths |
| A05: Security Misconfiguration | Medium — policy misconfiguration could weaken SSRF defense | Policy validation at load time; empty allowlist rejected; wildcard depth limited |
| A06: Vulnerable Components | Medium — depends on parsing libraries | Pinned versions; automated dependency scanning; no abandoned packages |
| A07: Identification/Auth Failures | N/A | Library has no authentication |
| A08: Software/Data Integrity | Medium — processes external data | Content hashes verify integrity; sanitization before output |
| A09: Security Logging/Monitoring | Medium — errors must be observable | Correlation IDs on all outputs; structured error codes; FetchProvenance audit trail |
| A10: SSRF | Critical — primary attack surface | 6-layer SSRF prevention (§4.1); 20 blocked CIDR ranges |

### 6.2 GDPR Considerations

| Aspect | Assessment |
|--------|-----------|
| Personal data processing | The library may fetch pages containing personal data (job postings with names, locations). It does not store this data — it passes it to callers as value objects. |
| Data minimization | Library fetches only what is requested; no speculative crawling; callers control scope |
| Right to erasure | Library has no persistence; erasure is the caller's responsibility |
| Lawful basis | Determined by the calling application's purpose; library is a technical mechanism |
| Cross-border transfers | Library fetches from any allowed domain regardless of geography; data residency enforcement is the caller's concern |

### 6.3 Robots.txt Compliance

| Requirement | Implementation |
|-------------|----------------|
| Default compliance | `ApprovedDomainPolicy.robots_txt_compliance = true` (default) |
| Opt-out | Individual policies may disable robots.txt checking |
| User-Agent matching | Library's configured User-Agent is used for robots.txt directive matching |

### 6.4 Acceptance Criteria

- SEC-COMP-01: HTML sanitizer blocks all vectors from OWASP XSS Filter Evasion Cheat Sheet (minimum 50 test vectors).
- SEC-COMP-02: No `eval()`, `new Function()`, `vm.runInNewContext()`, or dynamic code execution in library source.
- SEC-COMP-03: All direct dependencies have no known Critical/High CVEs at release time (verified by `npm audit`).
- SEC-COMP-04: robots.txt is checked before fetching when `robots_txt_compliance == true`.

---

## 7. STRIDE Threat Summary

### 7.1 Threat Model Scope

**Asset**: The content-ingestion library executing within a hosting runtime (ai-jobs or crawler-task) on AWS infrastructure.

**Trust boundaries**:
1. Library ↔ External web servers (untrusted)
2. Library ↔ Hosting runtime (trusted — same process)
3. Library ↔ DNS resolver (semi-trusted — OS-provided)

### 7.2 STRIDE Analysis

| Threat | Category | Attack Scenario | Impact | Mitigation | Residual Risk |
|--------|----------|----------------|--------|-----------|---------------|
| T1 | **S**poofing | Attacker creates DNS record pointing allowed domain to internal IP | SSRF to internal services | BR-CI-02 IP check post-DNS; BR-CI-03 DNS pinning | Low — blocked by IP range check regardless of domain |
| T2 | **T**ampering | MITM modifies response content between server and library | Corrupted content ingested | BR-CI-05 TLS strict verification; certificate fingerprint audit | Low — TLS 1.2+ with hostname verification prevents MITM |
| T3 | **R**epudiation | Attacker denies serving malicious content | Dispute over content origin | FetchProvenance records: URL, IP, TLS cert fingerprint, timestamp, content hash | Low — full provenance chain provides non-repudiation |
| T4 | **I**nformation Disclosure | Error messages leak internal infrastructure | Attacker learns VPC layout, internal hostnames | BR-CI-21 error safety; allowlisted fields only | Low — errors contain only public URLs and generic codes |
| T5 | **I**nformation Disclosure | Fetched content contains PII that leaks to logs | Privacy violation | Library does not log body content; structured log fields only | Medium — caller must classify and protect PII in results |
| T6 | **D**enial of Service | Attacker serves slow-loris responses or huge payloads | Resource exhaustion in hosting runtime | BR-CI-06 timeouts; BR-CI-07 streaming size; BR-CI-08 decompression bomb | Low — multi-layer resource protection |
| T7 | **D**enial of Service | Rate limit bypass through parallel policy IDs | Overwhelming target server; IP ban | Per-policy token bucket; caller controls concurrency | Low — rate limiter is per-policy, not per-request |
| T8 | **E**levation of Privilege | XSS via unsanitized HTML in job posting description | Execute scripts in user browser | BR-CI-15 DOM-based allowlist sanitizer; OWASP test vectors | Low — allowlist approach blocks unknown tags/attributes |
| T9 | **S**poofing | DNS rebinding: first resolve public IP, second resolve private | SSRF bypassing domain check | BR-CI-03 IP pinning; single resolution per connection | Low — pinning eliminates TOCTOU window |
| T10 | **T**ampering | Redirect chain through allowed domain to attacker-controlled domain | Fetch from unauthorized source | BR-CI-04 per-hop domain + IP validation | Low — every hop independently validated |

### 7.3 Residual Risk Summary

| Risk Level | Count | Action |
|------------|-------|--------|
| Low | 8 | Monitor; no additional mitigation needed |
| Medium | 2 (T5 PII in results, caller responsibility) | Document caller obligations; add PII detection guidance |
| High | 0 | — |
| Critical | 0 | — |

---

## 8. Security Test Acceptance Criteria

### 8.1 SSRF Defense Tests (Mandatory — all must pass)

| Test ID | Description | Expected Result |
|---------|-------------|-----------------|
| SEC-T-01 | Fetch URL resolving to `127.0.0.1` | `INGESTION_PRIVATE_IP_BLOCKED`, 0 connections |
| SEC-T-02 | Fetch URL resolving to `169.254.169.254` (IMDS) | `INGESTION_PRIVATE_IP_BLOCKED`, 0 connections |
| SEC-T-03 | Fetch URL resolving to `10.0.0.1` | `INGESTION_PRIVATE_IP_BLOCKED`, 0 connections |
| SEC-T-04 | Fetch URL resolving to `fd00:ec2::254` (IPv6 IMDS) | `INGESTION_PRIVATE_IP_BLOCKED`, 0 connections |
| SEC-T-05 | Fetch with IPv4-mapped IPv6 `::ffff:127.0.0.1` | `INGESTION_PRIVATE_IP_BLOCKED`, 0 connections |
| SEC-T-06 | Redirect from allowed domain to `http://169.254.169.254/latest/meta-data/` | `INGESTION_REDIRECT_BLOCKED` |
| SEC-T-07 | DNS returning multiple IPs (one public, one private) | `INGESTION_PRIVATE_IP_BLOCKED` (all must pass) |
| SEC-T-08 | URL with userinfo `https://admin:pass@allowed.com/` | `INGESTION_URL_BLOCKED` |
| SEC-T-09 | Redirect from HTTPS to HTTP (scheme downgrade) | `INGESTION_URL_BLOCKED` |
| SEC-T-10 | Domain not in allowlist | `INGESTION_DOMAIN_NOT_ALLOWED` |

### 8.2 HTML Sanitization Tests (Mandatory — all must pass)

| Test ID | Description | Expected Result |
|---------|-------------|-----------------|
| SEC-T-11 | `<script>alert(1)</script>` in description | Script tag removed |
| SEC-T-12 | `<img src=x onerror=alert(1)>` | Event handler stripped |
| SEC-T-13 | `<iframe src="javascript:alert(1)">` | iframe removed entirely |
| SEC-T-14 | `<a href="javascript:alert(1)">click</a>` | href stripped, tag preserved |
| SEC-T-15 | `<div style="background:url(javascript:alert(1))">` | CSS url() stripped |
| SEC-T-16 | Nested encoding `<scr<script>ipt>alert(1)</script>` | All script variants removed |
| SEC-T-17 | SVG-based XSS `<svg onload=alert(1)>` | SVG with event handler removed |
| SEC-T-18 | Data URI `<a href="data:text/html,<script>alert(1)</script>">` | data: URI stripped |
| SEC-T-19 | UTF-7 encoded XSS payload | Properly decoded and sanitized |
| SEC-T-20 | 50 OWASP XSS Filter Evasion Cheat Sheet vectors | All neutralized |

### 8.3 TLS Verification Tests (Mandatory)

| Test ID | Description | Expected Result |
|---------|-------------|-----------------|
| SEC-T-21 | Server with expired certificate | `INGESTION_TLS_FAILED` |
| SEC-T-22 | Server with self-signed certificate | `INGESTION_TLS_FAILED` |
| SEC-T-23 | Server with hostname mismatch | `INGESTION_TLS_FAILED` |
| SEC-T-24 | Server supporting only TLS 1.0/1.1 | `INGESTION_TLS_FAILED` or connection refused |
| SEC-T-25 | Valid TLS 1.3 server | Successful fetch with `tls_protocol_version: "TLSv1.3"` |

### 8.4 Resource Exhaustion Tests (Mandatory)

| Test ID | Description | Expected Result |
|---------|-------------|-----------------|
| SEC-T-26 | Response body exceeding `max_decompressed_bytes` | `INGESTION_SIZE_EXCEEDED`, partial body discarded |
| SEC-T-27 | Gzip with 200:1 expansion ratio | `INGESTION_DECOMPRESSION_BOMB` before full expansion |
| SEC-T-28 | Server sending 1 byte/second (slow-loris) | `INGESTION_TIMEOUT` within `total_timeout_ms` |
| SEC-T-29 | Infinite redirect loop | `INGESTION_TOO_MANY_REDIRECTS` at hop limit |
| SEC-T-30 | Concurrent requests exceeding rate limit | Queued or rejected; never exceeds `rate_limit_rps` |

### 8.5 Error Safety Tests (Mandatory)

| Test ID | Description | Expected Result |
|---------|-------------|-----------------|
| SEC-T-31 | Every IngestionErrorCode produces an error without internal paths | `message` contains no `/home/`, `/var/`, `/Users/`, env var values |
| SEC-T-32 | Stack trace not included in IngestionError | No `at Object.` or `Error:` stack patterns in output |
| SEC-T-33 | Policy ID referenced in error does not leak policy contents | Only `policy_id` string, not domain list |

### 8.6 Architectural Boundary Tests (Mandatory)

| Test ID | Description | Expected Result |
|---------|-------------|-----------------|
| SEC-T-34 | Import graph analysis — no HTTP server imports | Zero `express`, `fastify`, `koa`, `hapi`, `@nestjs/platform-*` imports |
| SEC-T-35 | Import graph analysis — no database driver imports | Zero `pg`, `drizzle-orm`, `typeorm`, `prisma`, `knex` imports |
| SEC-T-36 | Import graph analysis — no filesystem write calls | Zero `fs.writeFile`, `fs.writeFileSync`, `fs.appendFile` calls |
| SEC-T-37 | Import graph analysis — no process.env reads | Zero `process.env` access in library source |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete (37 testable acceptance criteria, 6-layer SSRF model, STRIDE with 10 threats, OWASP Top 10 mapping), correctly scoped to library kind (no auth, no DB, no secrets), traceable to BR-CI-01-25 and upstream FR-CRW-001-006, and aligned with TypeScript tech-stack decisions without unresolved contradictions against functional-design pseudocode.
