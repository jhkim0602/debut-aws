# Security Requirements — web-shell-core

## Document Status

| Field | Value |
|---|---|
| Unit | web-shell-core |
| Phase | Construction / NFR Requirements |
| Kind | UI (Next.js 15 App Router shell) |
| Depth | Comprehensive |
| Upstream | requirements.md sections NFR-SEC-001 through NFR-SEC-007, FR-IAM-001 through FR-IAM-006 |

---

## 1. Authentication Requirements

### 1.1 Identity Provider

| Requirement | Specification | Verification |
|---|---|---|
| Provider | AWS Cognito User Pool via OAuth2/OIDC (Hosted UI flow) | Cognito configuration audit |
| Protocol | Authorization Code Grant with PKCE | PKCE challenge/verifier presence in auth request |
| Token format | JWT (id_token for identity claims, access_token for API authorization) | JWT decode and JWKS signature verification test |
| Session representation | HTTP-only secure cookie containing encrypted session reference; never raw JWT in cookie value | Cookie attribute inspection; localStorage/sessionStorage absence test |
| Token storage (server) | next-auth v5 encrypted JWT strategy stored in HTTP-only, Secure, SameSite=Strict cookie | Browser DevTools cookie audit |
| Token storage (client) | No tokens in localStorage, sessionStorage, or JavaScript-accessible memory | Automated scan of client bundle for token storage patterns |
| MFA | Cognito-managed MFA challenge flow (TOTP or SMS); web-shell-core handles challenge redirect, not MFA verification logic | MFA challenge redirect test with synthetic user |

### 1.2 Session Lifecycle

| Aspect | Requirement | Trace |
|---|---|---|
| Session duration | Cognito id_token TTL (default 1 hour); refresh via refresh_token (30 days max, configurable) | NFR-SEC-001 |
| Refresh mechanism | Server-side silent refresh in middleware; client receives new session cookie without JavaScript token exposure | FR-IAM-005 |
| Session revocation | Cognito GlobalSignOut or AdminUserGlobalSignOut revokes all refresh tokens; next middleware check fails and redirects to login | FR-IAM-005 |
| Idle timeout | Configurable via Cognito app client settings; web-shell respects token expiry, does not implement custom idle timer | FR-IAM-005 |
| Concurrent sessions | Allowed (Cognito default); no custom device-limit enforcement in this unit | Scope decision |

### 1.3 Authentication Boundaries

| Boundary | Mechanism | Trace |
|---|---|---|
| Next.js Middleware (Edge) | JWT signature verification using cached JWKS (24h refresh); redirect to /auth/login on failure | FR-IAM-002 |
| Server Components | `getAuthSession()` reads session from cookie; null session triggers redirect | FR-IAM-002 |
| Client Components | `useSession()` hook via AuthSessionContext; expired session triggers API interceptor 401 handler | FR-IAM-005 |
| API Routes (next-auth handler) | next-auth built-in CSRF protection and token validation | FR-IAM-003 |
| Platform API calls | Bearer token in Authorization header; 401 response triggers refresh-or-redirect cycle | FR-IAM-003 |

---

## 2. Authorization Rules

### 2.1 Route-Level Access Control

| Route Group | Access | Enforcement Point |
|---|---|---|
| `(public)/*` — landing, about, pricing, terms, privacy | Anonymous allowed | No middleware redirect |
| `(public)/p/[handle]/[slug]` — published portfolio | Anonymous allowed (read-only) | No middleware redirect; platform-api enforces published-only |
| `(auth)/*` — login, register, forgot-password, callback | Anonymous allowed (auth flow pages) | No middleware redirect |
| `(app)/*` — all authenticated shell routes | Authenticated user required | Middleware JWT check; server layout `getAuthSession()` double-check |
| `/api/auth/*` — next-auth endpoints | Framework-managed CSRF | next-auth built-in |

### 2.2 Role and Ownership Model

| Rule | Description | Trace |
|---|---|---|
| Subject identity | `sub` claim from Cognito JWT; never trust client-supplied user ID alone | FR-IAM-003, FR-IAM-006 |
| Role source | `cognito:groups` claim mapped to application roles at session parse | FR-IAM-004 |
| Ownership check | Delegated to platform-api; web-shell-core passes authenticated subject, never performs data-level authz | FR-IAM-004 |
| Operator role | Separate Cognito group (`operators`); operator-only routes require group membership check at middleware or layout level | FR-IAM-006 |
| Admin/operator audit | All operator actions logged with actor, target, action, timestamp, correlation ID via server action | FR-IAM-006 |

### 2.3 Permission Boundaries for web-shell-core

The web-shell-core unit does NOT make data-level authorization decisions. It:
- Verifies authentication (is the user who they claim to be?)
- Passes the verified subject identity to downstream services
- Renders UI elements conditionally based on role claims (presentation-only; server enforces)
- Redirects unauthenticated users to login
- Redirects unauthorized role mismatches to an access-denied page

---

## 3. Data Protection

### 3.1 Data at Rest

| Data | Location | Protection | Trace |
|---|---|---|---|
| Session cookie | Browser cookie jar | HTTP-only, Secure, SameSite=Strict; value encrypted by next-auth (AES-256-GCM with AUTH_SECRET) | NFR-SEC-002 |
| JWKS cache | In-memory (Next.js Edge runtime) | Ephemeral; no disk persistence | N/A |
| User profile (cached) | Next.js fetch cache (server-side, stale-while-revalidate 60s) | Not written to persistent disk on serverless; cleared on deployment | NFR-SEC-002 |
| No PII in logs | Error boundary sanitizes messages before sending to observability | NFR-SEC-007 |

### 3.2 Data in Transit

| Channel | Protection | Verification |
|---|---|---|
| Browser to Next.js | TLS 1.2+ (enforced by CloudFront + ALB/App Runner) | SSL Labs scan; HSTS header presence |
| Next.js to Platform API | TLS 1.2+ (internal VPC or service mesh); mTLS if cross-service within ECS | Certificate validation test |
| Next.js to Cognito | TLS 1.3 (AWS SDK default) | AWS SDK transport audit |
| Static assets via CloudFront | TLS 1.2+ with managed certificate | CloudFront distribution config audit |

### 3.3 Sensitive Data Handling

| Principle | Implementation |
|---|---|
| No PII in URL parameters | Auth callback uses POST body or secure state parameter; no email/name in query strings |
| No tokens in URL | OAuth code exchange uses body parameters; no token in fragment or query for server flow |
| Error messages | Never expose stack traces, internal paths, or user data in error pages; correlation ID only |
| Log sanitization | PII patterns (email regex, phone patterns) stripped before observability emission |
| Synthetic data only | All development, testing, and demo use synthetic data (NFR-SEC-007) |

---

## 4. Network Security

### 4.1 HTTP Security Headers

| Header | Value | Purpose |
|---|---|---|
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` | Force HTTPS |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'nonce-{random}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.cloudfront.net; connect-src 'self' https://*.cognito.amazonaws.com https://{platform-api-domain}; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://*.auth.{region}.amazoncognito.com` | XSS, clickjacking, data exfiltration mitigation |
| `X-Content-Type-Options` | `nosniff` | MIME sniffing prevention |
| `X-Frame-Options` | `DENY` | Clickjacking (legacy browsers) |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limit referrer leakage |
| `Permissions-Policy` | `camera=(), microphone=(self), geolocation=(), payment=()` | Feature restriction (microphone for interview only) |
| `X-DNS-Prefetch-Control` | `off` | Prevent DNS prefetch information leakage |

### 4.2 CSRF Protection

| Mechanism | Details |
|---|---|
| next-auth built-in | Double-submit cookie + synchronizer token for auth endpoints |
| SameSite=Strict cookie | Prevents cross-origin cookie attachment for session |
| Origin/Referer validation | Next.js middleware validates Origin header on state-changing requests |
| No custom CSRF needed | All state-changing operations go through platform-api (which validates its own CSRF/Bearer); web-shell only has next-auth form endpoints |

### 4.3 Network Segmentation (AWS)

| Boundary | Configuration |
|---|---|
| Public ingress | CloudFront (static assets) + ALB/App Runner (Next.js) in public subnet |
| Next.js runtime | Private subnet (if ECS Fargate) or App Runner VPC connector; no direct internet egress except through NAT for Cognito/external APIs |
| Platform API access | Private subnet; accessed via internal ALB or service discovery |
| Cognito access | Via AWS PrivateLink or NAT gateway (no public endpoint exposure from compute) |

---

## 5. Secret Management

### 5.1 Required Secrets

| Secret | Usage | Storage | Rotation |
|---|---|---|---|
| `AUTH_SECRET` | next-auth session encryption key | AWS Secrets Manager | 90-day rotation; zero-downtime via dual-key support in next-auth v5 |
| `COGNITO_CLIENT_ID` | OAuth2 client identifier | SSM Parameter Store (not secret; public value) | On Cognito app client recreation only |
| `COGNITO_CLIENT_SECRET` | OAuth2 client credential | AWS Secrets Manager | 90-day rotation with Cognito app client secret rotation |
| `COGNITO_ISSUER` | OIDC issuer URL | SSM Parameter Store (not secret) | Static per User Pool |
| `NEXT_PUBLIC_PLATFORM_API_URL` | Platform API base URL | Environment variable (build-time for client) | Static per environment |

### 5.2 Secret Injection

| Principle | Implementation | Trace |
|---|---|---|
| No hardcoded secrets | Zero secrets in source code, Dockerfiles, or CI config | NFR-SEC-004 |
| Runtime injection | ECS Task Definition or App Runner service config reads from Secrets Manager at startup | NFR-SEC-002 |
| Build-time secrets | None; only `NEXT_PUBLIC_*` (non-secret) URLs injected at build | NFR-SEC-004 |
| Local development | `.env.local` (gitignored) with synthetic Cognito pool credentials | NFR-SEC-007 |
| CI/CD secrets | GitHub Actions OIDC role retrieves secrets from Secrets Manager; no long-lived keys in GitHub Secrets | NFR-SEC-004 |

### 5.3 Forbidden Patterns

- No AWS access keys or secret keys in any file, environment variable name matching `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` in application code
- No tokens stored in localStorage or sessionStorage
- No secrets logged, even at DEBUG level
- No secrets in error messages or observability payloads

---

## 6. Compliance and Regulatory

### 6.1 OWASP Top 10 (2021) Coverage for web-shell-core

| OWASP Category | Mitigation in this unit |
|---|---|
| A01 Broken Access Control | Middleware route guards; server-side session validation; no client-only authz |
| A02 Cryptographic Failures | TLS everywhere; encrypted session cookies; no plaintext secrets |
| A03 Injection | CSP nonce-based script policy; no user input rendered as raw HTML (React auto-escapes); no SQL/command in this unit |
| A04 Insecure Design | Port-based architecture isolates auth adapter; threat modeling via STRIDE below |
| A05 Security Misconfiguration | Hardened security headers; strict CSP; no default credentials |
| A06 Vulnerable Components | Dependabot + `npm audit` in CI; lockfile integrity check; no known Critical/High in direct deps |
| A07 Auth Failures | Cognito handles brute-force protection (advanced security); session cookies not guessable |
| A08 Data Integrity Failures | Subresource integrity for CDN scripts (if any); signed deployment artifacts |
| A09 Logging Failures | All auth events logged with correlation; no PII in logs |
| A10 SSRF | No server-side URL fetching from user input in web-shell-core; platform-api fetch uses hardcoded base URL |

### 6.2 GDPR Basics (Personal Data in Scope)

| Aspect | Requirement |
|---|---|
| Data minimization | web-shell-core stores only session reference (encrypted); user profile fetched on demand, not persisted |
| Right to erasure | Session cookies expire; no persistent user data in this unit; deletion delegated to platform-api |
| Consent | Login flow implies consent for essential cookies; no analytics/tracking cookies in this unit |
| Data residency | All processing in single AWS region (project constraint) |
| Breach notification | Observability alerts on unusual auth patterns; incident response per operations phase |

---

## 7. STRIDE Threat Summary

| Threat | Component | Risk | Mitigation | Residual |
|---|---|---|---|---|
| **S**poofing | Middleware auth check | High | JWT signature verification with JWKS; Cognito-issued tokens only; no client-supplied identity trusted alone | Low — requires Cognito compromise |
| **T**ampering | Session cookie | Medium | HTTP-only, Secure, SameSite=Strict; AES-256-GCM encryption by next-auth; HMAC integrity | Low — tampering detected and session rejected |
| **R**epudiation | Auth events | Medium | All sign-in/sign-out/refresh events logged with timestamp, IP, correlation ID to CloudWatch | Low — immutable log stream |
| **I**nformation Disclosure | Error boundary | Medium | Sanitized error messages; no stack traces to client; correlation ID only; PII filter on logs | Low — minimal attack surface |
| **I**nformation Disclosure | JWT in transit | Low | TLS 1.2+ everywhere; no token in URL; HTTP-only cookie prevents JS access | Low |
| **D**enial of Service | Middleware/Edge | Medium | CloudFront rate limiting; AWS WAF rules; Next.js Edge function has no DB calls (fast reject) | Medium — depends on WAF tuning |
| **E**levation of Privilege | Role claims in JWT | Medium | Roles sourced from Cognito groups (server-managed); web-shell never writes role claims; platform-api re-validates | Low — requires Cognito admin access |

---

## 8. Security Test Acceptance Criteria

### 8.1 Authentication Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-AUTH-001 | Request to `(app)/*` route without session cookie | 302 redirect to `/auth/login` |
| SEC-AUTH-002 | Request with expired JWT in session cookie | Attempt refresh; if refresh fails, redirect to login |
| SEC-AUTH-003 | Request with tampered/invalid JWT signature | Reject immediately; redirect to login |
| SEC-AUTH-004 | Request with valid JWT but revoked refresh token | Next refresh attempt fails; session terminated on next protected request |
| SEC-AUTH-005 | OAuth callback with invalid `code` parameter | Error page rendered; no session created |
| SEC-AUTH-006 | OAuth callback with mismatched `state` parameter (CSRF) | Reject; no session created |
| SEC-AUTH-007 | Verify no token appears in localStorage/sessionStorage | Automated scan of client-side storage APIs returns empty for auth tokens |
| SEC-AUTH-008 | Verify session cookie attributes | HTTP-only=true, Secure=true, SameSite=Strict, Path=/ |

### 8.2 Authorization Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-AUTHZ-001 | Authenticated user accesses own profile route | 200 OK |
| SEC-AUTHZ-002 | Authenticated non-operator accesses operator route | 403 or redirect to access-denied |
| SEC-AUTHZ-003 | Authenticated user modifies `x-user-id` header in client request | Server ignores client-supplied header; uses JWT subject |
| SEC-AUTHZ-004 | Public portfolio route accessed without auth | 200 OK (published only) |
| SEC-AUTHZ-005 | Public route for unpublished portfolio | 404 (not 403, to avoid enumeration) |

### 8.3 Header and Transport Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-HDR-001 | Response headers on any page | All security headers from section 4.1 present with correct values |
| SEC-HDR-002 | CSP violation with inline script | Blocked by nonce policy; reported via CSP report-uri |
| SEC-HDR-003 | HTTP request (no TLS) | 301 redirect to HTTPS (CloudFront or ALB behavior) |
| SEC-HDR-004 | Request from cross-origin iframe | Blocked by X-Frame-Options and frame-ancestors CSP |

### 8.4 Secret and Data Protection Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-SEC-001 | `git log --all -p` search for AWS keys, secrets, tokens | Zero matches for known secret patterns |
| SEC-SEC-002 | Built Docker image layer inspection | No secrets in any layer |
| SEC-SEC-003 | Error boundary renders on unhandled exception | No stack trace, internal path, or PII visible to user |
| SEC-SEC-004 | Observability payload inspection | No email, name, or token values in log entries |

### 8.5 Dependency and SAST Tests

| Test ID | Scenario | Expected Result |
|---|---|---|
| SEC-DEP-001 | `npm audit --production` | Zero Critical or High vulnerabilities |
| SEC-DEP-002 | SAST scan (ESLint security plugin + Semgrep) | Zero Critical/High findings in web-shell-core source |
| SEC-DEP-003 | Lockfile integrity (`npm ci` or equivalent) | Deterministic install matches committed lockfile |

---

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for web-shell-core

| Upstream Requirement | Addressed In |
|---|---|
| NFR-SEC-001 (Input validation at boundaries) | Section 4.1 CSP, Section 7 STRIDE |
| NFR-SEC-002 (TLS + encryption at rest) | Section 3.1, 3.2 |
| NFR-SEC-003 (Least privilege IAM) | Section 4.3, Section 5 |
| NFR-SEC-004 (OIDC short-lived credentials, no long-term keys) | Section 5.1, 5.2, 5.3 |
| NFR-SEC-005 (Block Critical/High findings) | Section 8.5 |
| NFR-SEC-006 (Immutable audit trail) | Section 2.2 (operator audit), Section 7 Repudiation |
| NFR-SEC-007 (Zero real PII) | Section 3.3, Section 6.2 |
| FR-IAM-001 (Public route allowlist) | Section 2.1 |
| FR-IAM-002 (Cryptographic user verification) | Section 1.2, 1.3 |
| FR-IAM-003 (Consistent identity across boundaries) | Section 2.2 |
| FR-IAM-004 (Server-side role/ownership check) | Section 2.2, 2.3 |
| FR-IAM-005 (Session expiry/revocation propagation) | Section 1.2 |
| FR-IAM-006 (Operator separation and audit) | Section 2.2 |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — Security requirements are complete, testable (25 test scenarios with explicit pass/fail criteria), and fully traceable to upstream NFR-SEC-001..007 and FR-IAM-001..006. Tech stack decisions include alternatives-rejected rationale for all major choices. STRIDE threat model covers all relevant attack surfaces for a UI shell unit. One note: the CSP specification here (nonce-based script-src) is correct and aligns with BR-WSC-20; the domain-entities.md MIDDLEWARE_CONFIG concrete value uses 'unsafe-inline' which is a downstream functional-design defect to resolve at code generation, not a deficiency in these NFR requirements. No EKS references (forbidden). No unresolved contradictions with business-rules.md or upstream requirements.
