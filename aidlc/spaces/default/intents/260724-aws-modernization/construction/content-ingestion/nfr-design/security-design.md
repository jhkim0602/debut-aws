# Security Design — content-ingestion

## Upstream Coverage

- Consumes: `construction/content-ingestion/nfr-requirements/security-requirements.md` (STRIDE, OWASP mapping, 37 acceptance criteria)
- Consumes: `construction/content-ingestion/nfr-requirements/tech-stack-decisions.md` (undici, DOMPurify+linkedom, cheerio, neverthrow)
- Consumes: `construction/content-ingestion/functional-design/domain-entities.md` (ApprovedDomainPolicy, IngestionError, FetchProvenance)
- Consumes: `construction/content-ingestion/functional-design/business-logic-model.md` (SafeFetch algorithm, 6-layer SSRF defence)

---

## 1. Authentication and Authorization Architecture

### 1.1 Authentication Model: None (Library Boundary)

`content-ingestion` is a stateless TypeScript library with no HTTP server, no listening socket, and no direct user interaction. Authentication is entirely the caller's responsibility.

| Decision | Rationale |
|----------|-----------|
| No authentication middleware imported | Library trusts hosting runtime (ai-jobs worker, crawler-task) authenticated upstream before invocation |
| No outbound credential headers | BR-CI-17 prohibits Authorization, Cookie, Proxy-Authorization on all outbound requests |
| No token storage or forwarding | Library never touches JWTs, session cookies, API keys, or AWS credentials |
| No AWS SDK dependency | Caller handles all AWS service interaction; library has zero IAM surface |

**Enforcement**: Static analysis rule (SEC-AUTH-01) confirms zero imports of authentication packages (passport, jsonwebtoken, jwks-rsa, @nestjs/passport).

### 1.2 Authorization Model: Domain-Level Access Control

Authorization is implemented as a **fetch allowlist** through `ApprovedDomainPolicy`, not as user-level permissions.

```
┌─────────────────────────────────────────────────────────────┐
│                    Caller (ai-jobs / crawler-task)           │
│  ┌──────────────┐                                           │
│  │ User AuthN/Z │ ← Caller's responsibility                │
│  └──────┬───────┘                                           │
│         │ Authenticated request                             │
│         ▼                                                   │
│  ┌──────────────────────────────────────────────────┐       │
│  │           content-ingestion library              │       │
│  │  ┌────────────────────────────────────────────┐  │       │
│  │  │ ApprovedDomainPolicy (domain-level authz)  │  │       │
│  │  │  - allowed_domains (exact / *.sub)         │  │       │
│  │  │  - allowed_ports ({443})                   │  │       │
│  │  │  - scheme (https only)                     │  │       │
│  │  │  - blocked IP ranges (20 CIDRs)           │  │       │
│  │  │  - rate_limit_rps + burst                  │  │       │
│  │  │  - custom_headers (no auth headers)        │  │       │
│  │  └────────────────────────────────────────────┘  │       │
│  └──────────────────────────────────────────────────┘       │
└─────────────────────────────────────────────────────────────┘
```

**Policy validation at load time**:
- Empty `allowed_domains` rejected
- Double wildcards (`*.*.example.com`) rejected
- `custom_headers` keys matching `/^(authorization|cookie|proxy-authorization|set-cookie)$/i` rejected (SEC-AUTH-03)
- `rate_limit_rps` and `rate_limit_burst` both present or both absent
- `max_decompressed_bytes >= max_compressed_bytes`

---

## 2. Encryption Design

### 2.1 Encryption in Transit

| Aspect | Implementation | Library/Module |
|--------|---------------|----------------|
| TLS enforcement | All HTTPS connections require TLS 1.2+ | `undici` Agent with `minVersion: 'TLSv1.2'` via `tls.connect` options |
| TLS preference | TLS 1.3 preferred when server supports | Node.js 22 default cipher order |
| Certificate validation | System CA trust store; `rejectUnauthorized: true` | Node.js `tls` module defaults |
| Hostname verification | Strict hostname matching against certificate SAN | undici built-in (no override) |
| Cipher suites | Node.js secure defaults (ECDHE+AESGCM, ECDHE+CHACHA20POLY1305) | No explicit cipher list — rely on Node.js 22 hardened defaults |
| Scheme downgrade rejection | HTTPS-to-HTTP redirect unconditionally blocked | SafeFetchPort redirect validation (BR-CI-23) |
| Certificate fingerprinting | Leaf certificate SHA-256 recorded in FetchProvenance | `tls.TLSSocket.getPeerCertificate()` → `fingerprint256` |

**undici Agent TLS configuration**:
```typescript
import { Agent } from 'undici';

const secureAgent = new Agent({
  connect: {
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    // No maxVersion cap — allow TLS 1.3
    // No explicit ciphers — Node.js 22 secure defaults
  },
});
```

### 2.2 Encryption at Rest

The library does **not persist data**. All content exists only in V8 heap memory during invocation.

| Aspect | Decision |
|--------|----------|
| Disk writes | None — library never writes to filesystem (SEC-DATA-03) |
| Temp files | None — all processing in-memory |
| Module-level state | None — no mutable global accumulators (SEC-DATA-04) |
| Caller responsibility | Persistence encryption (RDS TDE, S3 SSE-KMS, EBS encryption) is the hosting runtime's concern |

**Verification**: `fs` module is not imported; `fs.writeFile`, `fs.writeFileSync`, `fs.appendFile` calls are absent from library source (SEC-T-36).

---

## 3. Input Validation Strategy

### 3.1 Validation Layers

Input validation follows a defence-in-depth model with six sequential layers, each using specific TypeScript libraries:

| Layer | What is Validated | Library/Technique | Failure Mode |
|-------|-------------------|-------------------|--------------|
| L1: URL structure | Scheme, userinfo, port, absolute format | `new URL()` (WHATWG URL parser, Node.js built-in) | `INGESTION_URL_BLOCKED` |
| L2: Domain allowlist | Hostname in ApprovedDomainPolicy | String matching with `*.` wildcard support (custom) | `INGESTION_DOMAIN_NOT_ALLOWED` |
| L3: DNS + IP check | All resolved IPs against 20 blocked CIDRs | `node:dns/promises` + custom CIDR checker (bitwise) | `INGESTION_PRIVATE_IP_BLOCKED` |
| L4: TLS verification | Certificate chain, hostname, protocol version | `undici` + Node.js `tls` module | `INGESTION_TLS_FAILED` |
| L5: Content-Type | Response MIME against allowed set | `String.prototype.startsWith` on normalised header | `INGESTION_CONTENT_TYPE_REJECTED` |
| L6: Body size | Streaming byte counter (compressed + decompressed) | undici body streaming with `TransformStream` | `INGESTION_SIZE_EXCEEDED` |

### 3.2 HTML Sanitization

| Aspect | Implementation |
|--------|---------------|
| Library | `dompurify@^3.2.0` + `linkedom@^0.18.0` |
| Approach | DOM-based allowlist (not regex) per BR-CI-15 |
| Allowed tags | `p, br, ul, ol, li, strong, em, b, i, h1-h6, pre, code, blockquote, a, table, thead, tbody, tr, td, th, dl, dt, dd, span` |
| Stripped elements | `script, iframe, object, embed, form, input, style, svg, math` |
| Attribute handling | All `on*` event handlers stripped; `href` validated (HTTPS only); `style` attribute stripped; `class` and `id` preserved |
| URI schemes | Only `https:` allowed in `href`; `javascript:`, `data:`, `vbscript:` blocked |

**DOMPurify configuration**:
```typescript
import DOMPurify from 'dompurify';
import { parseHTML } from 'linkedom';

function createSanitizer(): (html: string) => string {
  const { window } = parseHTML('<!DOCTYPE html><html><body></body></html>');
  const purify = DOMPurify(window);

  purify.setConfig({
    ALLOWED_TAGS: ['p', 'br', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'blockquote',
      'a', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'dl', 'dt', 'dd', 'span'],
    ALLOWED_ATTR: ['href', 'class', 'id'],
    ALLOWED_URI_REGEXP: /^https:\/\//i,
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'style', 'svg', 'math'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus', 'onblur', 'style'],
    ALLOW_DATA_ATTR: false,
    USE_PROFILES: { html: true },
  });

  return (html: string) => purify.sanitize(html);
}
```

### 3.3 Decompression Bomb Prevention

| Control | Implementation |
|---------|---------------|
| Ratio tracking | Custom `TransformStream` counting compressed input vs decompressed output every 64KB chunk |
| Ratio limit | 100:1 maximum (configurable per policy) |
| Enforcement | Stream aborted immediately when ratio exceeded; partial body discarded |
| Error code | `INGESTION_DECOMPRESSION_BOMB` |

### 3.4 URL Validation Details

```typescript
function validateUrlPreflight(url: string, policy: ApprovedDomainPolicy): Result<URL, IngestionError> {
  // 1. Parse — reject malformed URLs
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err(ingestionError('INGESTION_URL_BLOCKED', 'Malformed URL'));
  }

  // 2. Reject userinfo (embedded credentials)
  if (parsed.username || parsed.password) {
    return err(ingestionError('INGESTION_URL_BLOCKED', 'URL contains userinfo'));
  }

  // 3. Scheme check
  if (parsed.protocol !== `${policy.scheme}:`) {
    return err(ingestionError('INGESTION_URL_BLOCKED', 'Scheme not allowed'));
  }

  // 4. Port check
  const port = parsed.port ? parseInt(parsed.port, 10) : (policy.scheme === 'https' ? 443 : 80);
  if (!policy.allowed_ports.has(port)) {
    return err(ingestionError('INGESTION_URL_BLOCKED', 'Port not allowed'));
  }

  // 5. Domain allowlist
  if (!matchesDomainPolicy(parsed.hostname, policy.allowed_domains)) {
    return err(ingestionError('INGESTION_DOMAIN_NOT_ALLOWED', 'Domain not in allowlist'));
  }

  return ok(parsed);
}
```

---

## 4. SSRF Prevention Architecture (6-Layer)

### 4.1 Layer Diagram

```
Request URL
    │
    ▼
┌─────────────────────────┐
│ L1: URL Structure       │  Reject: userinfo, invalid schemes, IP literals in blocked ranges
│    (WHATWG URL parser)   │  → INGESTION_URL_BLOCKED
└───────────┬─────────────┘
            │ pass
            ▼
┌─────────────────────────┐
│ L2: Domain Allowlist    │  Hostname must match ApprovedDomainPolicy.allowed_domains
│    (exact + *.sub)      │  → INGESTION_DOMAIN_NOT_ALLOWED
└───────────┬─────────────┘
            │ pass
            ▼
┌─────────────────────────┐
│ L3: DNS Resolution +    │  Resolve hostname; check ALL IPs against 20 blocked CIDRs
│    IP Validation        │  → INGESTION_PRIVATE_IP_BLOCKED
│    (node:dns/promises)  │
└───────────┬─────────────┘
            │ all IPs pass
            ▼
┌─────────────────────────┐
│ L4: DNS Pinning         │  TCP connects ONLY to validated IP; no re-resolution
│    (undici connect hook) │  Eliminates DNS rebinding TOCTOU
└───────────┬─────────────┘
            │ pinned
            ▼
┌─────────────────────────┐
│ L5: Redirect Validation │  Each redirect hop re-validates L1-L4 independently
│    (per-hop loop)       │  → INGESTION_REDIRECT_BLOCKED / INGESTION_TOO_MANY_REDIRECTS
└───────────┬─────────────┘
            │ pass (or no redirect)
            ▼
┌─────────────────────────┐
│ L6: Scheme Guard        │  HTTPS→HTTP downgrade unconditionally rejected
│    (protocol compare)   │  → INGESTION_URL_BLOCKED (reason: scheme_downgrade)
└───────────┬─────────────┘
            │ pass
            ▼
     TCP + TLS Connection
```

### 4.2 IP Range Checker Implementation

```typescript
import { isIPv4, isIPv6 } from 'node:net';

interface CidrRange {
  readonly address: bigint;
  readonly mask: bigint;
  readonly bits: 32 | 128;
}

const BLOCKED_RANGES: readonly CidrRange[] = [
  // IPv4
  parseCidr('127.0.0.0/8'),
  parseCidr('10.0.0.0/8'),
  parseCidr('172.16.0.0/12'),
  parseCidr('192.168.0.0/16'),
  parseCidr('169.254.0.0/16'),
  parseCidr('169.254.169.254/32'),  // AWS IMDS
  parseCidr('100.64.0.0/10'),
  parseCidr('224.0.0.0/4'),
  parseCidr('0.0.0.0/8'),
  parseCidr('192.0.0.0/24'),
  parseCidr('192.0.2.0/24'),
  parseCidr('198.51.100.0/24'),
  parseCidr('203.0.113.0/24'),
  parseCidr('240.0.0.0/4'),
  // IPv6
  parseCidr('::1/128'),
  parseCidr('fe80::/10'),
  parseCidr('fd00:ec2::254/128'),  // AWS IPv6 IMDS
  parseCidr('ff00::/8'),
  parseCidr('fc00::/7'),
  parseCidr('2001:db8::/32'),
];

function isBlockedIp(ip: string): boolean {
  const ipBigInt = ipToBigInt(ip);
  const bits = isIPv4(ip) ? 32 : 128;

  // Handle IPv4-mapped IPv6 (::ffff:127.0.0.1)
  const normalised = normaliseIpv4Mapped(ipBigInt, bits);

  return BLOCKED_RANGES.some(range =>
    range.bits === normalised.bits &&
    (normalised.value & range.mask) === range.address
  );
}
```

### 4.3 DNS Pinning via undici

```typescript
import { Agent, buildConnector } from 'undici';
import { lookup } from 'node:dns/promises';

async function createPinnedConnection(
  hostname: string,
  validatedIp: string,
  port: number
): Promise<Agent> {
  const connector = buildConnector({
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    servername: hostname,  // SNI uses original hostname
  });

  return new Agent({
    connect: (opts, cb) => {
      // Force connection to validated IP, not re-resolved hostname
      connector({ ...opts, hostname: validatedIp, port }, cb);
    },
  });
}
```

---

## 5. Secrets Management

### 5.1 Zero-Secret Posture

The library handles **zero secrets**. This is enforced architecturally:

| Vector | Prevention |
|--------|-----------|
| Environment variables | Library reads no `process.env` (SEC-SECRET-01, SEC-T-37) |
| Configuration files | No filesystem reads; policy injected via `PolicyReloadPort` |
| Hardcoded credentials | No string literals matching secret patterns; ESLint `eslint-plugin-security` detects |
| Custom headers | Authorization/Cookie/Proxy-Authorization rejected at policy load time (SEC-SECRET-02) |
| URL userinfo | Rejected at pre-flight validation before any network request (SEC-SECRET-04) |
| Error messages | No env vars, no internal paths, no stack traces (SEC-SECRET-03, SEC-T-31-33) |

### 5.2 Configuration Injection Pattern

```typescript
// PolicyReloadPort — provided by caller, not read from env/filesystem
interface PolicyReloadPort {
  reloadPolicies(): Promise<Result<PolicyReloadReport, ConfigError>>;
  getActivePolicies(): ReadonlySet<ApprovedDomainPolicy>;
  getPolicy(policyId: string): ApprovedDomainPolicy | undefined;
}

// EnrichmentPort — provided by caller, wraps AWS Bedrock calls
interface EnrichmentPort {
  enrich(request: EnrichmentRequest): Promise<Result<EnrichmentResponse, EnrichmentError>>;
}
```

Callers (ai-jobs worker, crawler-task) manage:
- AWS credentials via IRSA/OIDC (ECS task roles)
- Database connection strings via AWS Secrets Manager
- API keys via AWS Systems Manager Parameter Store

The library never sees, stores, or forwards any of these.

### 5.3 Static Analysis Enforcement

| Rule | Tool | Check |
|------|------|-------|
| No `process.env` access | ESLint custom rule + grep | `grep -rE 'process\.env' src/` = 0 matches |
| No `dotenv` import | ESLint `no-restricted-imports` | `dotenv`, `@nestjs/config` blocked |
| No hardcoded secrets | `eslint-plugin-security` | `detect-non-literal-require`, `detect-object-injection` |
| No eval/exec | `eslint-plugin-security` | `detect-eval-with-expression`, `detect-child-process` |
| No fs writes | ESLint custom rule | `fs.writeFile`, `fs.appendFile`, `fs.createWriteStream` blocked |

---

## 6. Audit Logging Design

### 6.1 Structured Output (Not Logging Infrastructure)

The library does **not** own logging infrastructure. It produces structured value objects (`FetchProvenance`, `IngestionError`, `AiInvocationMeta`) that the hosting runtime forwards to its observability stack.

| Output | Content | Consumer |
|--------|---------|----------|
| `FetchProvenance` | URL, resolved IP, TLS cert fingerprint, timing, content hash, redirect chain, policy_id, correlation_id | Caller forwards to CloudWatch Logs / X-Ray |
| `IngestionError` | Error code, correlation_id, URL, timestamp, retryable flag, details (no PII) | Caller logs and forwards to error tracking |
| `AiInvocationMeta` | Model ID, token counts, latency, error code | Caller records for cost attribution |
| `IngestionRun` counters | items_fetched, items_parsed, items_failed, items_enriched, duration_ms | Caller emits as CloudWatch metrics |

### 6.2 Correlation ID Propagation

Every operation receives a `caller_correlation_id` (max 128 chars) from the hosting runtime. This ID appears in:
- Every `FetchProvenance.correlation_id`
- Every `IngestionError.correlation_id`
- Every `AiInvocationMeta` (passed through to EnrichmentPort)

This enables distributed tracing without the library importing any tracing SDK.

### 6.3 Error Safety for Audit Trails

All error outputs are scrubbed:

| Prohibited Content | Enforcement |
|-------------------|-------------|
| Internal file paths (`/home/`, `/var/`, `/Users/`) | Error message template validation in tests (SEC-T-31) |
| Stack traces | `IngestionError` never includes `stack` property (SEC-T-32) |
| Environment variable values | No `process.env` access eliminates source |
| Policy contents (domain lists) | Only `policy_id` string exposed, not the policy object (SEC-T-33) |
| Raw response bodies | Never included in error details; only `content_hash` |

### 6.4 Security Event Taxonomy

The library emits structured events that callers classify for security monitoring:

| Event Category | Error Codes | Severity | Caller Action |
|---------------|-------------|----------|---------------|
| SSRF Attempt | `PRIVATE_IP_BLOCKED`, `REDIRECT_BLOCKED` | High | Alert + investigate source |
| Policy Violation | `DOMAIN_NOT_ALLOWED`, `URL_BLOCKED` | Medium | Log + review policy coverage |
| TLS Failure | `TLS_FAILED` | Medium | Investigate target server |
| Resource Attack | `SIZE_EXCEEDED`, `DECOMPRESSION_BOMB`, `TIMEOUT` | Medium | Rate-limit source |
| Normal Failure | `HTTP_CLIENT_ERROR`, `HTTP_SERVER_ERROR`, `PARSE_FAILED` | Low | Standard retry/skip |

---

## 7. Compliance Controls Traceability

### 7.1 OWASP Top 10 (2021) Control Mapping

| OWASP | Risk | Control | Implementation | Test Coverage |
|-------|------|---------|----------------|---------------|
| A01: Broken Access Control | Medium | Domain allowlist + IP blocking | ApprovedDomainPolicy + 6-layer SSRF | SEC-T-01 to SEC-T-10 |
| A02: Cryptographic Failures | Medium | TLS 1.2+ mandatory | undici Agent minVersion | SEC-T-21 to SEC-T-25 |
| A03: Injection | High | DOM-based HTML sanitizer | DOMPurify + linkedom | SEC-T-11 to SEC-T-20 |
| A04: Insecure Design | Low | Immutable value objects | TypeScript `readonly` + frozen classes | Architecture tests (SEC-T-34-37) |
| A05: Security Misconfig | Medium | Policy validation at load | Constructor validation + rejection | SEC-AUTHZ-01 to SEC-AUTHZ-04 |
| A06: Vulnerable Components | Medium | Pinned deps + audit | pnpm lockfile + `pnpm audit` in CI | SEC-COMP-03 |
| A07: Auth Failures | N/A | Library has no auth | N/A | SEC-AUTH-01 to SEC-AUTH-03 |
| A08: Data Integrity | Medium | Content hashing | SHA-256 via `node:crypto` | Hash determinism property tests |
| A09: Logging/Monitoring | Medium | Structured provenance | FetchProvenance + correlation IDs | Integration tests |
| A10: SSRF | Critical | 6-layer defence | Full SSRF prevention stack | SEC-T-01 to SEC-T-10, SEC-NET-01 to SEC-NET-07 |

### 7.2 Security Requirements Traceability

| Security Requirement | Design Control | Verification |
|---------------------|---------------|--------------|
| SEC-AUTH-01: No auth middleware | No authentication imports | Static analysis grep |
| SEC-AUTH-02: No credential headers | custom_headers validation | Load-time rejection test |
| SEC-AUTH-03: Header key rejection | Regex filter at policy load | SEC-SECRET-02 test |
| SEC-AUTHZ-01: Domain enforcement | L2 allowlist check | SEC-T-10 |
| SEC-AUTHZ-02: IP blocking | L3 CIDR check post-DNS | SEC-T-01 to SEC-T-07 |
| SEC-DATA-01: TLS 1.2+ | undici minVersion config | SEC-T-25 (capture tls_protocol_version) |
| SEC-DATA-02: Cert validation | rejectUnauthorized: true | SEC-T-21 to SEC-T-23 |
| SEC-DATA-03: No fs writes | No fs import | SEC-T-36 |
| SEC-DATA-04: No global state | No module-level mutables | Architecture review + test |
| SEC-NET-01 to -07: SSRF | 6-layer stack | SEC-T-01 to SEC-T-10 |
| SEC-SECRET-01 to -04: No secrets | Zero-secret architecture | SEC-T-37, SEC-T-31 to SEC-T-33 |
| SEC-COMP-01: XSS prevention | DOMPurify allowlist | SEC-T-11 to SEC-T-20 |
| SEC-COMP-02: No code execution | No eval/Function/vm | Static analysis |
| SEC-COMP-03: No known CVEs | pnpm audit in CI | CI gate |
| SEC-COMP-04: robots.txt | Policy flag + pre-fetch check | Integration test |

### 7.3 STRIDE Threat Residual Controls

| Threat ID | Control Location in Design |
|-----------|---------------------------|
| T1 (DNS spoofing → SSRF) | L3 IP check + L4 DNS pinning (ss4.2, ss4.3) |
| T2 (MITM tampering) | TLS strict verification (ss2.1) |
| T3 (Repudiation) | FetchProvenance with cert fingerprint + content hash (ss6.1) |
| T4 (Info disclosure via errors) | Error safety scrubbing (ss6.3) |
| T5 (PII in results) | Documented as caller obligation; library does not log bodies |
| T6 (DoS via slow/large responses) | Streaming size + 3-dimensional timeout (ss3.3) |
| T7 (Rate limit bypass) | Per-policy token bucket keyed by policy_id |
| T8 (XSS via HTML) | DOMPurify allowlist sanitizer (ss3.2) |
| T9 (DNS rebinding) | L4 IP pinning eliminates TOCTOU (ss4.3) |
| T10 (Redirect to unauthorized) | L5 per-hop re-validation (ss4.1) |

---

## 8. Security Testing Strategy

### 8.1 Test Categories and Coverage

| Category | Test Count | Framework | Approach |
|----------|-----------|-----------|----------|
| SSRF defence | 10 (SEC-T-01 to -10) | Vitest + nock (DNS/socket control) | Parametrized over 20 CIDR ranges |
| HTML sanitization | 10 (SEC-T-11 to -20) | Vitest + OWASP fixture data | 50 XSS vectors from OWASP cheat sheet |
| TLS verification | 5 (SEC-T-21 to -25) | Vitest + `selfsigned` package | Self-signed, expired, mismatched, TLS 1.0/1.1, valid 1.3 |
| Resource exhaustion | 5 (SEC-T-26 to -30) | Vitest + msw (streaming mock) | Size, decompression ratio, slowloris, redirects, rate |
| Error safety | 3 (SEC-T-31 to -33) | Vitest | Iterate all error codes; verify no leaked info |
| Architecture boundary | 4 (SEC-T-34 to -37) | Vitest + import graph analysis | Zero forbidden imports |
| Property-based | ~100 generated | fast-check | Hash determinism, UUID idempotency, CIDR coverage |

### 8.2 Security Test Infrastructure

```typescript
// Test setup for SSRF tests using nock for DNS control
import nock from 'nock';

function mockDnsResolving(hostname: string, ips: string[]): void {
  // nock intercepts at socket level, allowing IP validation testing
  nock(`https://${hostname}`)
    .get('/')
    .reply(200, 'OK');
}

// Test setup for TLS tests using selfsigned
import { generate } from 'selfsigned';

function createTestCert(options: { expired?: boolean; wrongHost?: boolean }): TlsTestServer {
  const attrs = [{ name: 'commonName', value: options.wrongHost ? 'wrong.example.com' : 'test.example.com' }];
  const pems = generate(attrs, {
    days: options.expired ? -1 : 365,
    keySize: 2048,
  });
  return startTlsServer(pems);
}
```

---

## 9. Dependency Security Posture

### 9.1 Supply Chain Controls

| Control | Implementation |
|---------|---------------|
| Lock file committed | `pnpm-lock.yaml` in version control |
| Frozen installs in CI | `pnpm install --frozen-lockfile` |
| Audit in CI | `pnpm audit --audit-level=high` blocks on High/Critical |
| Dependabot/Renovate | Automated PRs for security updates; Critical/High within 48h |
| Minimal dependency tree | 6 production deps totalling ~2.7MB |
| No abandoned packages | All deps have recent releases (within 12 months) |
| ESLint security plugin | `eslint-plugin-security@^3.0.0` detects anti-patterns |

### 9.2 Production Dependency Risk Assessment

| Package | Risk | Rationale |
|---------|------|-----------|
| cheerio | Low | Widely adopted; active maintenance; HTML parsing only |
| dompurify | Low | Maintained by Cure53 security team; audit-proven |
| linkedom | Low | Lightweight DOM; no network/fs capability |
| pdf-parse | Medium | Maintenance-mode; migration path to `unpdf` documented |
| neverthrow | Low | Tiny (15KB); pure type utility; no runtime risk |
| uuid | Low | Standards body maintained; cryptographic correctness |

---

## 10. Runtime Security Boundaries

### 10.1 Process Isolation

The library runs within the caller's Node.js process. Security boundaries are:

| Boundary | Isolation Mechanism |
|----------|-------------------|
| Library ↔ External web | TLS + SSRF stack + rate limiting |
| Library ↔ Caller | TypeScript type system + Result monad (no exceptions escape) |
| Library ↔ OS | No fs access, no child_process, no net.Server |
| Library ↔ AWS | No AWS SDK; caller mediates all AWS calls |

### 10.2 Memory Safety

| Concern | Mitigation |
|---------|-----------|
| Memory exhaustion from large responses | Streaming size enforcement (max_decompressed_bytes) |
| Decompression bomb | 100:1 ratio limit checked every 64KB |
| Accumulated state | No module-level mutable state; each invocation isolated |
| Prototype pollution | Immutable value objects; no user-controlled property assignment to shared prototypes |
| ReDoS | No user-controlled regex execution; cheerio CSS selectors are pre-compiled |
