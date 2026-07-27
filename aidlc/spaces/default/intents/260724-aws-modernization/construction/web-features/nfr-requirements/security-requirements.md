# Security Requirements -- web-features

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for web-features

| Artifact | Path | Consumed Sections |
|---|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` | NFR-SEC-001 through NFR-SEC-007, FR-IAM-001 through FR-IAM-006 |
| Business Rules | `construction/web-features/functional-design/business-rules.md` | BR-WF-02, BR-WF-03, BR-WF-09, BR-WF-10, BR-WF-11 |
| Domain Entities | `construction/web-features/functional-design/domain-entities.md` | §2 Port Contracts, §12 Invariants, §13 Accessibility Contract |
| Unit of Work | `inception/units-generation/units/UoW-13-web-features.md` | Security baseline, port-only dependency |
| Application Design | `inception/application-design/components.md` | S8 Trust Boundary |

---

## 1. Authentication Requirements

### 1.1 Authentication Model

| ID | Requirement | Verification |
|---|---|---|
| SEC-WF-AUTH-01 | The web-features unit MUST NOT implement, manage, or directly invoke any authentication SDK. Authentication is exclusively owned by web-shell-core via `AuthSessionPort`. Feature packages consume session state through `useAuthSession()` hook only. | ESLint `no-restricted-imports` on `amazon-cognito-identity-js`, `@aws-amplify/auth`, `aws-amplify`, `next-auth`, `@auth0/*` within `packages/features/`; grep returns zero matches. |
| SEC-WF-AUTH-02 | All authenticated API calls MUST flow through `PlatformApiPort` which injects the bearer token from the shell-managed session. Feature packages MUST NOT access, store, or transmit raw auth tokens, refresh tokens, or session cookies. | Code review; no `localStorage.getItem('token')`, `sessionStorage`, or `document.cookie` access in feature packages. |
| SEC-WF-AUTH-03 | When `AuthSessionPort.getSessionState()` returns `{ status: 'expired' }`, all in-flight queries MUST be cancelled via AbortSignal and the user MUST be redirected to the login page via `RouterPort.navigate('/auth/login')`. No stale authenticated content may remain visible after session expiry detection. | Integration test: expire session -> verify redirect within 1 render cycle; verify no authenticated data persists in DOM. |
| SEC-WF-AUTH-04 | Feature packages MUST treat the `UiSession` object as read-only display data. They MUST NOT modify session fields, construct JWTs, or impersonate users. | TypeScript `Readonly<UiSession>` type enforcement; lint rule against mutation of session properties. |

### 1.2 Session Lifecycle Handling

| Scenario | Expected Behavior | Error Code |
|---|---|---|
| Token expired during API call | PlatformApiPort returns `AUTH_SESSION_EXPIRED`; hook maps to "Session expired" message; triggers sign-in redirect | 401 |
| Token revoked server-side | PlatformApiPort returns `AUTH_TOKEN_INVALID`; hook triggers immediate sign-out + redirect | 401 |
| Network failure during token refresh | Shell handles retry internally; feature sees `NETWORK_UNAVAILABLE` only if refresh exhausts retries | N/A (shell-managed) |

---

## 2. Authorization Rules

### 2.1 Client-Side Authorization Posture

| ID | Requirement | Verification |
|---|---|---|
| SEC-WF-AUTHZ-01 | Feature components MUST NOT enforce authorization. Server-side platform-api is the sole authority for access control. Components MAY use `UiSession.roles` for UX hints (e.g., showing "Admin" badges) but MUST NOT gate mutations on client-side role checks. | BR-WF-10 pass criteria; penetration test: bypass UI role check via DevTools, verify API returns 403. |
| SEC-WF-AUTHZ-02 | All write operations (create, update, delete) MUST pass through `PlatformApiPort.command()` which enforces server-side ownership and role validation. A 403 response MUST render "You do not have permission to perform this action" without revealing which permission is missing. | Contract test: submit mutation with unauthorized session -> verify 403 handling in UI. |
| SEC-WF-AUTHZ-03 | Resource ownership (my resumes, my posts, my workspaces) is determined by server response fields (`isOwnedByCurrentUser`, `myRole`). Feature components MUST NOT derive ownership from comparing `session.userId` to `authorId` for security purposes; they MAY do so for display optimization only. | Code review: no `session.userId === resource.authorId` used as a guard before mutation. |

### 2.2 Data Isolation

| Concern | Enforcement |
|---|---|
| Cross-user data leakage | All queries scoped to authenticated user by platform-api; feature layer has no mechanism to request other users' private data |
| Cross-workspace data leakage | Workspace membership validated server-side per FR-COL-001; PlatformApiPort subscription channels are server-gated |
| Notification isolation | NotificationItemVM only contains current user's notifications per FR-COM-003; server filters by authenticated principal |

---

## 3. Data Protection

### 3.1 Data at Rest

| ID | Requirement | Verification |
|---|---|---|
| SEC-WF-DAR-01 | Feature packages MUST NOT persist any user data to browser local storage, session storage, IndexedDB, or cookies. All persistent state lives server-side via platform-api. | Automated scan: `localStorage.setItem`, `sessionStorage.setItem`, `indexedDB.open`, `document.cookie =` returns zero matches in `packages/features/`. |
| SEC-WF-DAR-02 | Transient component state (form drafts, unsaved edits) exists only in React component memory and is discarded on unmount or navigation. No sensitive data (interview transcripts, resume content) is cached client-side beyond the active component lifecycle. | Memory audit: verify React DevTools shows no residual state after navigation away from feature page. |
| SEC-WF-DAR-03 | CDN-served portfolio assets (S3 + CloudFront) MUST use signed URLs for private/draft assets. Only explicitly published portfolio content uses unsigned public URLs. Feature components consume the `url` field from `PortfolioAssetVM` as-is (URL signing is server-side). | Integration test: verify draft asset URL returns 403 without valid signature; published asset URL is publicly accessible. |

### 3.2 Data in Transit

| ID | Requirement | Verification |
|---|---|---|
| SEC-WF-DIT-01 | All communication between browser and platform-api MUST use HTTPS/TLS 1.2+ exclusively. The `PlatformApiPort` implementation (owned by shell) MUST reject non-TLS connections. Feature packages inherit this guarantee without additional configuration. | Network inspection: zero HTTP (non-S) requests in browser DevTools during any feature interaction. |
| SEC-WF-DIT-02 | WebSocket connections for workspace presence and interview sessions MUST use WSS (TLS-encrypted WebSocket). Feature packages consume subscriptions via `PlatformApiPort.subscribe()` which guarantees WSS at the shell level. | WebSocket frame inspection: verify `wss://` protocol in all realtime connections. |
| SEC-WF-DIT-03 | API responses containing user data MUST include `Cache-Control: no-store` or equivalent headers to prevent browser/proxy caching of authenticated content. Feature packages rely on platform-api response headers (no client-side cache-control needed). | Response header validation in contract tests. |

---

## 4. Network Security

### 4.1 Request Security

| ID | Requirement | Verification |
|---|---|---|
| SEC-WF-NET-01 | Every API request from PlatformApiPort MUST include a unique `X-Correlation-ID` header for distributed tracing. Feature packages do not generate this; the shell port implementation injects it automatically. | Network trace: verify all requests contain `X-Correlation-ID` header with UUID v4 format. |
| SEC-WF-NET-02 | Feature packages MUST NOT construct URLs from user input for fetch/redirect without validation. The only external URL handling is job posting URL import, which flows through server-side extraction (platform-api) to prevent SSRF. Client-side never fetches arbitrary URLs. | Code review: no `fetch(userInput)` or `window.location = userInput` in feature packages. |
| SEC-WF-NET-03 | AbortController/AbortSignal MUST be used for all queries tied to component lifecycle. Unmounted components MUST NOT process API responses (prevents state-after-unmount and potential stale data rendering). | React strict mode testing: verify no "setState on unmounted component" warnings; verify cleanup in useEffect hooks. |

### 4.2 Content Security

| ID | Requirement | Verification |
|---|---|---|
| SEC-WF-NET-04 | User-generated content (post body, comments, portfolio descriptions) rendered as HTML MUST be sanitized server-side before reaching the client. Feature components render sanitized HTML via `dangerouslySetInnerHTML` ONLY for fields explicitly typed as `sanitizedHtml` in the view model. All other string fields render as text nodes via React JSX escaping. | Grep: `dangerouslySetInnerHTML` usage limited to designated sanitized fields; XSS payload test in community posts. |
| SEC-WF-NET-05 | External URLs rendered in content (link posts, source URLs) MUST open in new tab with `rel="noopener noreferrer"` to prevent reverse tabnapping and referrer leakage. | Automated link audit: all `<a>` with external `href` have `target="_blank" rel="noopener noreferrer"`. |
| SEC-WF-NET-06 | Image sources in user content MUST be limited to the approved CDN domain (CloudFront distribution). External image URLs MUST be proxied through the CDN or rejected. Feature components render images only from `url` fields in view models (server-controlled). | CSP header enforcement: `img-src` restricted to `'self'` and the CDN domain; no arbitrary external images. |

---

## 5. Secret Management

| ID | Requirement | Verification |
|---|---|---|
| SEC-WF-SEC-01 | Feature packages MUST NOT contain, reference, or depend on any secrets, API keys, service account credentials, or environment variables. All secret-dependent operations are delegated to server-side platform-api. | Automated secret scanning (gitleaks/trufflehog): zero findings in `packages/features/`. No `process.env` references in feature package source. |
| SEC-WF-SEC-02 | No build-time secrets are injected into the feature package bundle. Feature packages have no `NEXT_PUBLIC_*` environment variable dependencies. All configuration (API base URL, CDN domain) is provided by the shell at runtime via context. | Build output inspection: `grep -r "NEXT_PUBLIC_" packages/features/` returns zero; bundle analysis shows no embedded secrets. |
| SEC-WF-SEC-03 | Auth tokens are never logged, serialized to error reports, included in URL query parameters, or transmitted in URL paths. Feature packages access session state only through `AuthSessionPort` which exposes only display-safe fields (`displayName`, `email`, `roles`, `expiresAt`). | Code review: no `console.log(session)` with token exposure; error boundary serialization excludes auth state. |

---

## 6. Compliance & Regulatory

### 6.1 OWASP Top 10 Mitigation (Client-Side)

| OWASP Category | Mitigation in web-features | Status |
|---|---|---|
| A01:2021 Broken Access Control | No client-side auth enforcement; all access control server-side (SEC-WF-AUTHZ-01) | Mitigated |
| A02:2021 Cryptographic Failures | No crypto operations in feature layer; TLS enforced by shell (SEC-WF-DIT-01) | N/A (delegated) |
| A03:2021 Injection (XSS) | React JSX auto-escaping; sanitized HTML only for designated fields; no eval/innerHTML for user input (SEC-WF-NET-04) | Mitigated |
| A04:2021 Insecure Design | Port abstraction prevents direct network access; state machines enforce review steps (BR-WF-09, BR-WF-21) | Mitigated |
| A05:2021 Security Misconfiguration | No client-side config; CSP headers set by shell/CDN; no debug endpoints in features | Mitigated |
| A06:2021 Vulnerable Components | Dependency audit via lockfile; automated Dependabot/Snyk scanning on `packages/features/` dependencies | CI gate |
| A07:2021 Auth Failures | Auth fully delegated to shell + Cognito + platform-api; features cannot bypass (SEC-WF-AUTH-01) | Mitigated |
| A08:2021 Data Integrity Failures | Optimistic updates always revert on failure; baseRevision conflict detection (409 handling) | Mitigated |
| A09:2021 Logging & Monitoring | Correlation IDs on every request; error boundaries report to telemetry (SEC-WF-NET-01) | Mitigated |
| A10:2021 SSRF | No server-side fetch from feature layer; URL import goes through platform-api extraction (SEC-WF-NET-02) | N/A (client-only) |

### 6.2 GDPR Personal Data Considerations

| Requirement | Implementation |
|---|---|
| Data minimization | Feature components display only view-model-projected fields; no bulk data download/export beyond server-provided scope |
| Right to erasure | Feature layer supports user-initiated delete actions (resume, portfolio, posts, account); deletion is server-side operation |
| Consent for processing | No analytics/tracking SDK in feature packages; telemetry consent managed by shell |
| Data portability | PDF export (resume) uses server-side generation; feature triggers export but does not process raw data |
| Synthetic data mandate | All development/testing uses synthetic data per NFR-SEC-007; no real personal data in feature layer at any time |

---

## 7. STRIDE Threat Summary

| Threat | Attack Vector | Impact | Mitigation | Residual Risk |
|---|---|---|---|---|
| **S**poofing | Attacker crafts fake session state in React DevTools or browser extension | Unauthorized actions appear to succeed locally | Server-side auth validation rejects all mutations without valid JWT; client display is non-authoritative (SEC-WF-AUTHZ-01) | Low: visual spoofing only; no data impact |
| **T**ampering | Attacker modifies API responses in transit or via browser extension to inject malicious content | XSS via injected HTML in sanitized fields; corrupted view state | TLS prevents MITM (SEC-WF-DIT-01); React JSX escaping for all non-sanitized fields; sanitized HTML server-controlled (SEC-WF-NET-04) | Low: requires compromised client |
| **R**epudiation | User denies performing an action (delete resume, publish portfolio) | Dispute over data changes | Correlation IDs link every mutation to authenticated session (SEC-WF-NET-01); server audit log per NFR-SEC-006 | Low: server-side audit is authoritative |
| **I**nformation Disclosure | Sensitive data leaks via console logs, error messages, or cached DOM | Resume content, personal info exposed to co-located attacker | No local persistence (SEC-WF-DAR-01); no raw error exposure (BR-WF-26); no token in component state (BR-WF-11) | Medium: browser memory readable by extensions |
| **D**enial of Service | Attacker triggers infinite polling loops or massive DOM renders | Browser tab crash; degraded UX | Max polling duration (600s); cursor-based pagination (BR-WF-19); AbortSignal cleanup (SEC-WF-NET-03) | Low: affects single user only |
| **E**levation of Privilege | Attacker manipulates client-side role to enable hidden admin actions | Unauthorized operations | No client-side auth gating (SEC-WF-AUTHZ-01); server rejects unauthorized regardless of UI state; API 403 handling | Negligible: server is sole authority |

---

## 8. Security Test Acceptance Criteria

### 8.1 Automated Security Tests (CI Gate - Blocking)

| Test | Tool | Pass Criterion | Failure Action |
|---|---|---|---|
| Dependency vulnerability scan | `npm audit` / Snyk | Zero Critical or High severity vulnerabilities in `packages/features/` dependency tree | Block integration; update dependency or add exception with owner + expiry |
| Secret detection | gitleaks / trufflehog | Zero secrets in any file under `packages/features/` | Block integration; remove secret; rotate if exposed |
| ESLint security rules | `no-restricted-imports`, `no-restricted-globals` | Zero violations of BR-WF-01 through BR-WF-04 import restrictions | Block integration; fix import |
| XSS payload test | Playwright + custom injection payloads | Zero script execution from user-supplied content across all feature pages | Block integration; fix sanitization |
| External link audit | Custom Playwright crawler | All external links have `rel="noopener noreferrer"` + `target="_blank"` | Block integration; fix link |

### 8.2 Manual/Semi-Automated Security Tests (Pre-Deployment - Blocking)

| Test | Methodology | Pass Criterion |
|---|---|---|
| Session expiry handling | Expire token mid-interaction; verify redirect and data cleanup | No stale authenticated content visible; redirect completes within 2s |
| Cross-user data isolation | Login as User A; attempt to access User B's private resources via URL manipulation | All attempts return 403/404; no data leakage in response |
| Client-side storage audit | Inspect localStorage, sessionStorage, cookies, IndexedDB after full feature usage | Zero entries created by feature packages |
| DevTools authorization bypass | Remove role checks via DevTools; submit mutations | Server returns 403 for unauthorized operations |
| Content injection testing | Submit XSS payloads in all user-input fields (post content, resume fields, comments) | All payloads render as escaped text; no script execution |

### 8.3 Security Regression Suite (Continuous)

| Area | Test Count (Minimum) | Coverage Target |
|---|---|---|
| Auth boundary (401/403 handling) | 8 tests (per error code per route category) | All feature packages exercise expired/revoked/forbidden paths |
| Input sanitization | 12 tests (XSS vectors per input type) | Text fields, rich text, URL fields, file names |
| Token exposure prevention | 4 tests (console, error, URL, storage) | No token appears in any observable channel |
| CORS/CSP compliance | 2 tests (cross-origin request, inline script) | Browser blocks violations; no degraded fallback |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY -- All 21 security requirements are testable with explicit verification methods; delegation model correctly scopes to UI-only (no direct auth/network/storage); upstream traceability covers NFR-SEC-001 through NFR-SEC-007, FR-IAM, business rules, and domain entities; no contradictions with functional design; STRIDE analysis and OWASP coverage are complete; test acceptance criteria define CI-blocking and pre-deployment gates with pass/fail thresholds.
