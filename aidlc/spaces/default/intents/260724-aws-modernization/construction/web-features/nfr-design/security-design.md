# Security Design -- web-features

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Security Requirements | `construction/web-features/nfr-requirements/security-requirements.md` | SEC-WF-AUTH-01 through SEC-WF-AUTH-04, SEC-WF-AUTHZ-01 through SEC-WF-AUTHZ-03, SEC-WF-DAR-01 through SEC-WF-DIT-03, SEC-WF-NET-01 through SEC-WF-NET-06, SEC-WF-SEC-01 through SEC-WF-SEC-03 |
| Tech Stack Decisions | `construction/web-features/nfr-requirements/tech-stack-decisions.md` | §2 Framework & Libraries, §4 AWS Services, §5 Testing Stack |
| Domain Entities | `construction/web-features/functional-design/domain-entities.md` | §2 Port Contracts, §11 Data Flow, §12 Invariants |
| Business Logic Model | `construction/web-features/functional-design/business-logic-model.md` | Cross-Package Error Handling Pattern |

---

## 1. Authentication Architecture

### 1.1 Delegated Authentication Model

The web-features unit operates exclusively as a consumer of authentication state. It never participates in authentication flows directly.

```text
Browser Tab
+----------------------------------------------------------+
|  web-shell-core (Next.js 15 App Router)                   |
|  +------------------------------------------------------+ |
|  | AuthSessionPort Implementation                        | |
|  |  - Cognito SDK: amazon-cognito-identity-js            | |
|  |  - Token lifecycle: acquire, refresh, revoke          | |
|  |  - Secure storage: httpOnly cookie (managed by shell) | |
|  +------------------------------------------------------+ |
|                         |                                  |
|        React Context (SessionState)                        |
|                         |                                  |
|  +------------------------------------------------------+ |
|  | web-features (packages/features/*)                     | |
|  |  - useAuthSession() hook (read-only consumer)         | |
|  |  - Renders: displayName, avatarUrl, roles             | |
|  |  - NEVER sees: accessToken, refreshToken, idToken     | |
|  +------------------------------------------------------+ |
+----------------------------------------------------------+
```

**Implementation Details:**

| Concern | Design Decision | Rationale |
|---|---|---|
| Token access | Feature packages receive `Readonly<UiSession>` with display-safe fields only | SEC-WF-AUTH-04: prevents token leakage through feature layer |
| Session subscription | `AuthSessionPort.subscribe()` pushes state changes reactively | Features react to expiry without polling |
| Expired session | Hook detects `status: 'expired'` and triggers `RouterPort.navigate('/auth/login')` within same render cycle | SEC-WF-AUTH-03: no stale authenticated content |
| Token injection | `PlatformApiPort` implementation (shell-owned) attaches Bearer token to every request | Features never handle raw tokens |

### 1.2 Session Expiry Cleanup Sequence

```text
1. AuthSessionPort emits { status: 'expired' }
2. useAuthSession() hook receives state change
3. All in-flight @tanstack/query queries aborted via shared AbortController
4. @tanstack/query cache cleared (queryClient.clear())
5. RouterPort.navigate('/auth/login', { replace: true })
6. React tree unmounts feature components (state discarded)
```

**ESLint Enforcement:**

```javascript
// .eslintrc (flat config) - packages/features/**
{
  rules: {
    'no-restricted-imports': ['error', {
      paths: [
        { name: 'amazon-cognito-identity-js', message: 'Auth is shell-only (SEC-WF-AUTH-01)' },
        { name: '@aws-amplify/auth', message: 'Auth is shell-only (SEC-WF-AUTH-01)' },
        { name: 'aws-amplify', message: 'Auth is shell-only (SEC-WF-AUTH-01)' },
        { name: 'next-auth', message: 'Auth is shell-only (SEC-WF-AUTH-01)' },
      ],
      patterns: [
        { group: ['@auth0/*'], message: 'Auth is shell-only (SEC-WF-AUTH-01)' }
      ]
    }]
  }
}
```

---

## 2. Authorization Architecture

### 2.1 Server-Authoritative Model

```text
Feature UI Layer             Platform API (server)
+-----------------------+    +---------------------------+
| UiSession.roles used  |    | JWT validation            |
| ONLY for UX hints:    |    | Role-based access control |
|  - Show "Admin" badge |    | Resource ownership check  |
|  - Conditionally show |    | Tenant isolation          |
|    admin nav items     |    | 403 on unauthorized       |
|                       |    |                           |
| NEVER gates mutations |    | SOLE authority for        |
| on client-side roles  |    | all access decisions      |
+-----------------------+    +---------------------------+
```

**Authorization Error Handling in Features:**

```typescript
// Pattern applied in every hook that calls PlatformApiPort.command()
async function handleCommand<T>(operation: ApiCommand<T>): Promise<T | null> {
  const result = await platformApi.command(operation, signal);
  if (!result.ok) {
    switch (result.error.code) {
      case 'ACCESS_RESOURCE_FORBIDDEN':
        // SEC-WF-AUTHZ-02: generic message, no permission detail leaked
        showNotification({
          type: 'error',
          message: 'You do not have permission to perform this action.'
        });
        return null;
      case 'AUTH_SESSION_EXPIRED':
      case 'AUTH_TOKEN_INVALID':
        // Handled by AuthSessionPort subscription (session-level)
        return null;
      // ... other codes
    }
  }
  return result.value;
}
```

### 2.2 Data Isolation Enforcement

| Boundary | Client-Side Design | Server-Side Guarantee |
|---|---|---|
| Cross-user | All queries scoped by authenticated principal; feature layer cannot override query scope | Platform-api filters by `session.userId` at query layer |
| Cross-workspace | `workspaceId` parameter required for all workspace operations; server validates membership | Platform-api checks `workspace_members` table |
| Cross-tenant | `tenantId` embedded in JWT; feature layer never sees or sets it | Platform-api enforces tenant isolation at row level |

---

## 3. Encryption Design

### 3.1 Encryption in Transit

| Channel | Protocol | Termination Point | Feature Layer Responsibility |
|---|---|---|---|
| Browser to CloudFront (CDN) | TLS 1.2+ (CloudFront minimum) | CloudFront edge | None (infrastructure) |
| Browser to ALB (API) | TLS 1.2+ | ALB listener | None (shell PlatformApiPort enforces HTTPS) |
| WebSocket (presence, interview) | WSS (TLS over WebSocket) | ALB/API Gateway | None (shell PlatformApiPort.subscribe() enforces WSS) |
| CloudFront to S3 origin | TLS 1.2+ (origin protocol policy) | S3 endpoint | None (infrastructure) |

**Feature Layer Enforcement:**
- `PlatformApiPort` implementation rejects any `http://` base URL at construction time
- `SEC-WF-DIT-01` verification: zero `http://` requests observable in browser DevTools

### 3.2 Encryption at Rest (Client-Side)

| Storage Type | Design Decision | Justification |
|---|---|---|
| localStorage | PROHIBITED (SEC-WF-DAR-01) | No user data persists client-side |
| sessionStorage | PROHIBITED (SEC-WF-DAR-01) | Transient state lives in React component memory only |
| IndexedDB | PROHIBITED (SEC-WF-DAR-01) | No structured storage needed |
| Cookies | NOT SET by feature packages | Auth cookies managed exclusively by shell |
| React component state | In-memory only; discarded on unmount/navigation | No encryption needed for ephemeral render state |
| @tanstack/query cache | In-memory only; cleared on session expiry | gcTime-based eviction; no persistence adapter |

---

## 4. Input Validation Strategy

### 4.1 Validation Layers

```text
Layer 1: TypeScript Compiler (compile-time)
  - strict mode with noUncheckedIndexedAccess
  - Port contract types enforce shape at boundaries
  - View model types prevent invalid data propagation

Layer 2: React Component Props (render-time)
  - TypeScript prop types prevent invalid data reaching renders
  - Conditional rendering for nullable/optional fields

Layer 3: Form Validation (interaction-time)
  - Client-side validation for UX feedback (debounced 500ms)
  - NOT a security boundary (server validates independently)
  - Libraries: native HTML5 constraints + custom hook validators

Layer 4: Server-Side Validation (authoritative)
  - PlatformApiPort returns fieldErrors in ApiError
  - Feature hooks map fieldErrors to form error state
  - 422 response triggers per-field error display
```

### 4.2 Client-Side Validation Rules (UX Only, Not Security)

| Field Type | Validation | Library/Method | Feedback Timing |
|---|---|---|---|
| Email | RFC 5322 pattern | Native `type="email"` + custom regex | On blur |
| URL | Valid URL format | `URL` constructor try/catch | On blur |
| Required text | Non-empty after trim | Custom hook check | On blur or submit |
| Max length | Character count | `String.length` check | Live counter display |
| Date range | Start before end | Date comparison | On change of either field |
| File size | Max 10MB for portfolio assets | `File.size` check | Immediate on selection |
| File type | Allowed MIME types | `File.type` check against allowlist | Immediate on selection |

### 4.3 Content Sanitization

| Content Type | Rendering Method | Sanitization Owner |
|---|---|---|
| User text (names, titles) | React JSX text nodes (auto-escaped) | React runtime |
| Markdown content (posts, descriptions) | Server returns pre-sanitized HTML | Platform-api (DOMPurify server-side) |
| Sanitized HTML rendering | `dangerouslySetInnerHTML` ONLY for `sanitizedHtml`-typed fields | Strict TypeScript typing prevents misuse |
| External URLs in content | `<a>` with `rel="noopener noreferrer" target="_blank"` | Component template enforcement |
| Image sources | Only from CDN domain via CSP `img-src` restriction | Shell/CloudFront CSP header |

---

## 5. Security Headers

### 5.1 Content Security Policy (CSP)

Delivered by CloudFront response headers policy (not feature-layer responsibility, but features must be compatible):

```text
Content-Security-Policy:
  default-src 'self';
  script-src 'self' 'unsafe-inline' 'unsafe-eval';  // Next.js requires these for hydration
  style-src 'self' 'unsafe-inline';                  // Tailwind CSS injects styles
  img-src 'self' https://<cloudfront-distribution>.cloudfront.net data:;
  font-src 'self';
  connect-src 'self' https://<api-domain> wss://<api-domain>;
  frame-ancestors 'none';
  base-uri 'self';
  form-action 'self';
  object-src 'none';
```

**Feature Layer Compatibility Requirements:**
- No inline `<script>` tags in feature components
- No `eval()` or `Function()` constructor usage
- Images loaded only from CDN domain (PortfolioAssetVM.url, ContentItemVM.imageUrl)
- No third-party script injection (analytics, tracking managed by shell if needed)
- No `<iframe>` embedding of external content

### 5.2 Additional Security Headers

| Header | Value | Delivery Point |
|---|---|---|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains; preload` | CloudFront response headers policy |
| `X-Frame-Options` | `DENY` | CloudFront response headers policy |
| `X-Content-Type-Options` | `nosniff` | CloudFront response headers policy |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | CloudFront response headers policy |
| `Permissions-Policy` | `camera=(), microphone=(self), geolocation=()` | CloudFront (microphone for interview feature) |
| `Cache-Control` | `no-store` (authenticated API responses) | Platform-api response headers |
| `X-Correlation-ID` | UUID v4 per request | PlatformApiPort implementation (shell) |

### 5.3 Feature Layer Header Compliance

Features ensure compatibility by:
1. Never injecting scripts or styles via DOM manipulation
2. Never loading images from arbitrary external domains
3. Never opening frames or embedding third-party content
4. Using only `<a>` with proper `rel` attributes for external links
5. Using only approved CDN URLs from view model `url` fields

---

## 6. Secrets Management

### 6.1 Zero-Secret Architecture

```text
web-features packages contain ZERO secrets:
  - No API keys
  - No service account credentials
  - No NEXT_PUBLIC_* environment variables
  - No build-time embedded secrets
  - No process.env references

All configuration is runtime-injected by shell via React Context:
  - API base URL: provided by shell's environment config
  - CDN domain: provided by shell's environment config
  - Feature flags: provided by shell's config port
```

### 6.2 Secret Exposure Prevention

| Vector | Prevention Mechanism | Verification |
|---|---|---|
| Source code | No secrets to commit; gitleaks/trufflehog CI gate | Zero findings in `packages/features/` |
| Build output | No `NEXT_PUBLIC_*` vars; no embedded config | Bundle grep returns zero matches |
| Console logs | No `console.log(session)` with auth data; error boundaries exclude auth state | Code review + lint rule |
| URL parameters | Tokens never placed in URL query/path; all auth via headers | No `?token=` patterns |
| Error reports | `UserFacingError` type strips internal details; correlationId for tracing without data exposure | Error boundary serialization test |
| Network requests | Bearer token injected by shell (PlatformApiPort); features never see raw token | Network trace audit |

### 6.3 AWS Secrets Manager Integration (Infrastructure Context)

While web-features never directly accesses secrets, the supporting infrastructure uses:

| Secret | Storage | Consumer | Rotation |
|---|---|---|---|
| Cognito client secret | AWS Secrets Manager | web-shell-core SSR layer | 90-day auto-rotation |
| API signing key | AWS Secrets Manager | Platform-api | 30-day auto-rotation |
| Database credentials | AWS Secrets Manager | Platform-api | 7-day auto-rotation via RDS integration |
| CloudFront signing key | AWS Secrets Manager | Platform-api (signed URL generation) | Manual rotation on compromise |

---

## 7. Audit Logging Design

### 7.1 Client-Side Telemetry (Non-Sensitive)

```text
Feature Layer Emits:
  - Correlation ID (X-Correlation-ID) on every API request
  - Operation type (query/command) + path
  - Response status (ok/error) + error code (no error body)
  - User action category (navigation, mutation, view)
  - Performance marks (TTI, interaction timing)

Feature Layer NEVER Emits:
  - Auth tokens or session secrets
  - User-entered form data content
  - Personal information fields
  - Raw API response bodies
```

### 7.2 Audit Trail Architecture

```text
User Action (browser)
       |
       v
Feature Hook (dispatch)
       |
       +-- correlationId generated by PlatformApiPort (shell)
       |
       v
Platform-API (server)
       |
       +-- Server-side audit log:
       |     - correlationId
       |     - authenticated userId
       |     - action (method + path)
       |     - resource ID
       |     - timestamp
       |     - IP address
       |     - result (success/failure + reason)
       |
       v
CloudWatch Logs / Audit table (persistent, immutable)
```

### 7.3 Error Boundary Reporting

```typescript
// ErrorBoundary telemetry contract (shell-provided)
interface ErrorReport {
  correlationId: string;
  componentStack: string;        // React component tree (no user data)
  errorMessage: string;          // User-facing message only
  errorCode: ApiErrorCode | 'RENDER_ERROR' | 'UNHANDLED';
  route: string;                 // Current path (no query params with data)
  timestamp: number;
  // EXCLUDED: session tokens, form values, API response bodies
}
```

---

## 8. Compliance Controls Traceability

| Compliance Requirement | Security Design Control | Verification Method |
|---|---|---|
| NFR-SEC-001 (HTTPS everywhere) | TLS 1.2+ on all channels; PlatformApiPort rejects HTTP | Network trace: zero HTTP requests |
| NFR-SEC-002 (Auth delegation) | AuthSessionPort read-only consumer; no auth SDK in features | ESLint no-restricted-imports |
| NFR-SEC-003 (Input sanitization) | Server-side DOMPurify; React auto-escaping; CSP img-src | XSS payload test suite |
| NFR-SEC-004 (No client storage) | Zero localStorage/sessionStorage/IndexedDB/cookie usage | Automated storage scan |
| NFR-SEC-005 (Dependency security) | npm audit / Snyk CI gate; zero Critical/High in features | CI blocking gate |
| NFR-SEC-006 (Audit trail) | Correlation IDs; server-side immutable audit log | Audit log query validation |
| NFR-SEC-007 (Synthetic data) | No real PII in development/testing; synthetic fixtures | Fixture review + data scan |
| OWASP A01 (Broken Access Control) | Server-authoritative; no client-side auth gating | Penetration test: bypass UI |
| OWASP A03 (Injection/XSS) | React JSX escaping; sanitized HTML typing; CSP | XSS payload CI suite |
| OWASP A07 (Auth Failures) | Auth fully delegated to Cognito + shell + platform-api | Integration test: expired/revoked paths |
| GDPR Data Minimization | View models project only display-necessary fields | Type review: no bulk/raw data |
| GDPR Right to Erasure | Delete actions flow through platform-api (user-initiated) | E2E test: account deletion |
| GDPR Synthetic Data | Development/test uses only synthetic fixtures | Fixture audit CI step |

---

## 9. Security Testing Integration

### 9.1 CI Pipeline Security Gates (Blocking)

| Gate | Tool | Trigger | Pass/Fail |
|---|---|---|---|
| Dependency scan | `npm audit --production` + Snyk | Every PR | Zero Critical/High |
| Secret detection | gitleaks pre-commit + CI | Every commit | Zero findings |
| Import restriction | ESLint `no-restricted-imports` | Every PR | Zero violations |
| XSS regression | Playwright injection payloads (12 vectors) | Every PR | Zero script execution |
| External link audit | Playwright crawler checking `rel` attributes | Every PR | All external links compliant |
| Storage audit | Playwright: inspect storage APIs post-interaction | Every PR | Zero entries from features |

### 9.2 Pre-Deployment Security Validation (Blocking)

| Validation | Frequency | Owner |
|---|---|---|
| Session expiry handling | Per release | QA automation |
| Cross-user isolation | Per release | QA automation |
| DevTools authorization bypass | Per release | Security review |
| Content injection (manual payloads) | Per release | Security review |
| CSP header validation | Per deployment | Infrastructure automation |
| HSTS/X-Frame/nosniff headers | Per deployment | Infrastructure automation |
