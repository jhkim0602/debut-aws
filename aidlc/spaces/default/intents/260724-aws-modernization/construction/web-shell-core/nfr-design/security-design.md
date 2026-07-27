# Security Design — web-shell-core

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Security Requirements | `construction/web-shell-core/nfr-requirements/security-requirements.md` |
| Tech Stack Decisions | `construction/web-shell-core/nfr-requirements/tech-stack-decisions.md` |
| Performance Requirements | `construction/web-shell-core/nfr-requirements/performance-requirements.md` |
| Domain Entities | `construction/web-shell-core/functional-design/domain-entities.md` |
| Business Logic Model | `construction/web-shell-core/functional-design/business-logic-model.md` |

---

## 1. Authentication Architecture

### 1.1 Authentication Flow Implementation

```
Browser                    Next.js Edge Middleware         Next.js Server          Cognito
  |                              |                            |                      |
  |-- GET /career ------------->|                            |                      |
  |                              |-- read __Host-session ---->|                      |
  |                              |   cookie                   |                      |
  |                              |                            |                      |
  |                              |-- verifyJwt(token, JWKS) --|                      |
  |                              |   (in-memory cache, 24h)   |                      |
  |                              |                            |                      |
  |                  [IF VALID]  |-- NextResponse.next() ---->|                      |
  |                              |   + x-user-id header       |                      |
  |                              |                            |                      |
  |          [IF EXPIRED]        |                            |                      |
  |                              |-- read __Host-refresh ---->|                      |
  |                              |                            |-- REFRESH_TOKEN_AUTH->|
  |                              |                            |<-- new tokens --------|
  |                              |<-- set-cookie (new session)|                      |
  |                              |-- NextResponse.next() ---->|                      |
  |                              |                            |                      |
  |       [IF NO TOKEN/REVOKED]  |                            |                      |
  |<-- 302 /auth/login?returnUrl=|                            |                      |
```

### 1.2 JWT Verification Design

| Component | Implementation |
|---|---|
| Library | `jose` (Edge-compatible JWKS verification) |
| JWKS Source | `https://cognito-idp.{region}.amazonaws.com/{userPoolId}/.well-known/jwks.json` |
| Cache Location | In-memory `Map<kid, CryptoKey>` in Edge runtime |
| Cache TTL | 24 hours; forced refresh on signature failure |
| Verification Steps | 1. Parse JWT header for `kid`; 2. Lookup key in cache (fetch if miss); 3. Verify RS256 signature; 4. Validate `iss`, `aud`, `exp`, `token_use` claims |
| Clock Skew Tolerance | 30 seconds |
| Failure Action | Clear session cookie, redirect to `/auth/login` |

```typescript
// Concrete implementation pattern for middleware JWT check
import { jwtVerify, createRemoteJWKSet } from 'jose';

const JWKS = createRemoteJWKSet(
  new URL(process.env.COGNITO_JWKS_URL!),
  { cacheMaxAge: 86_400_000 } // 24h
);

async function verifyToken(token: string): Promise<JWTPayload | null> {
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: process.env.COGNITO_ISSUER!,
      audience: process.env.COGNITO_CLIENT_ID!,
      clockTolerance: 30,
    });
    return payload;
  } catch {
    return null;
  }
}
```

### 1.3 Session Cookie Security

| Attribute | Value | Rationale |
|---|---|---|
| Name | `__Host-session` | `__Host-` prefix enforces Secure, Path=/, no Domain (prevents domain-scoping attacks) |
| HttpOnly | `true` | Prevents JavaScript access (XSS token theft) |
| Secure | `true` | Required by `__Host-` prefix; HTTPS only |
| SameSite | `Strict` | Prevents cross-origin cookie attachment (CSRF) |
| Path | `/` | Required by `__Host-` prefix |
| Max-Age | `3600` (1 hour) | Matches Cognito id_token TTL |
| Encryption | AES-256-GCM via next-auth `AUTH_SECRET` | Encrypted JWT strategy; tamper-evident |

### 1.4 Token Refresh Mutex

```typescript
// Prevents refresh token storms from concurrent requests
class TokenRefreshMutex {
  private refreshPromise: Promise<boolean> | null = null;

  async refresh(refreshFn: () => Promise<boolean>): Promise<boolean> {
    if (this.refreshPromise) {
      return this.refreshPromise; // Deduplicate concurrent refresh attempts
    }
    this.refreshPromise = refreshFn().finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }
}
```

---

## 2. Authorization Architecture

### 2.1 Multi-Layer Authorization Model

```
Layer 1: CloudFront + WAF (network-level)
  - Rate limiting (100 req/min per IP)
  - Managed rule groups (Core, SQLi, Known Bad Inputs)
  - Geo-blocking (if activated)

Layer 2: Next.js Edge Middleware (request-level)
  - Route-based access control via matcher patterns
  - JWT signature verification (no network call on happy path)
  - Role-based route filtering (operator routes)

Layer 3: Server Components (rendering-level)
  - getAuthSession() double-check in (app)/layout.tsx
  - Role-conditional UI rendering (presentation only)
  - SSR data loaders pass userId, never trust client headers

Layer 4: Platform API (data-level, not in this unit)
  - Bearer token re-validated
  - Ownership checks on resource access
  - Row-level security enforcement
```

### 2.2 Route Authorization Matrix Implementation

```typescript
// middleware.ts — concrete route classification
const ROUTE_AUTH_MAP = {
  public: [
    '/', '/about', '/pricing', '/terms', '/privacy',
    '/p/:handle/:slug', '/404',
  ],
  auth: ['/auth/login', '/auth/register', '/auth/forgot-password', '/auth/callback'],
  protected: ['/career', '/community', '/interview', '/workspace', '/content', '/settings'],
  operator: ['/settings/admin'], // Future; requires cognito:groups contains 'operators'
} as const;

function classifyRoute(pathname: string): 'public' | 'auth' | 'protected' | 'operator' {
  // Match against patterns; operator is a subset of protected
  // Implementation uses path-to-regexp for pattern matching
}
```

### 2.3 Operator Access Guard

```typescript
// Placed in operator-only layouts
async function requireOperatorRole(session: ServerSession): void {
  const roles = session.roles; // from cognito:groups claim
  if (!roles.includes('operators')) {
    redirect('/access-denied');
  }
  // Log operator access for audit trail
  await emitAuditEvent({
    actor: session.userId,
    action: 'OPERATOR_ACCESS',
    resource: headers().get('x-pathname')!,
    timestamp: new Date().toISOString(),
    correlationId: headers().get('x-correlation-id')!,
  });
}
```

---

## 3. Encryption Design

### 3.1 Encryption in Transit

| Channel | Protocol | Certificate | Enforcement |
|---|---|---|---|
| Browser to CloudFront | TLS 1.2+ (TLS 1.3 preferred) | ACM-managed certificate, auto-renewal | CloudFront security policy `TLSv1.2_2021` |
| CloudFront to Origin (App Runner/ALB) | TLS 1.2+ | Origin uses App Runner managed TLS or ALB certificate | Origin protocol HTTPS-only |
| Next.js to Platform API | TLS 1.2+ | Internal ALB or service discovery with TLS | VPC-internal, no plaintext HTTP |
| Next.js to Cognito | TLS 1.3 | AWS SDK enforces TLS | AWS PrivateLink or NAT gateway |

### 3.2 Encryption at Rest

| Data | Encryption Mechanism | Key Management |
|---|---|---|
| Session cookie value | AES-256-GCM (next-auth `AUTH_SECRET`) | Key in AWS Secrets Manager; 90-day rotation with dual-key window |
| S3 static assets | SSE-S3 (AES-256) | AWS-managed keys |
| CloudWatch Logs | AWS-managed encryption (default) | AWS KMS service key |
| Secrets Manager secrets | AWS KMS CMK | Automatic rotation configured per secret |

### 3.3 Key Rotation Strategy

```
AUTH_SECRET rotation (90-day cycle):
1. Day 0: New key generated and stored as PENDING in Secrets Manager
2. Day 0: Application config updated to accept both OLD and NEW keys
   (next-auth v5 supports multiple secrets: [NEW, OLD])
3. Day 1-7: Monitor for session validation failures
4. Day 7: Remove OLD key from application config
5. Day 7: Mark OLD key as DEPRECATED in Secrets Manager
6. Day 30: Delete OLD key version from Secrets Manager

COGNITO_CLIENT_SECRET rotation (90-day cycle):
1. New app client secret generated via Cognito API
2. Both secrets valid during transition window (Cognito supports this)
3. Application restarts pick up new secret from Secrets Manager
4. Old secret revoked after confirmation
```

---

## 4. Input Validation Strategy

### 4.1 Validation Boundaries

| Boundary | Input Type | Validation Library | Strategy |
|---|---|---|---|
| URL path parameters | Route params (`[resumeId]`, `[handle]`) | `zod` schema validation | Validate format (UUID, slug pattern) before passing to data loader |
| Query parameters | Search, pagination, filters | `zod` with `.transform()` | Coerce types, reject unexpected keys, cap pagination limits |
| OAuth callback params | `code`, `state` | next-auth built-in | Validate `state` matches stored CSRF token; `code` is opaque to shell |
| API response bodies | Platform API JSON responses | `zod` schemas per endpoint | Validate response shape before rendering; malformed data triggers error boundary |
| WebSocket messages | Interview/Workspace events | Discriminated union schemas | Validate `type` field before processing; unknown types logged and ignored |

### 4.2 Concrete Validation Examples

```typescript
// Route parameter validation (server component data loader)
import { z } from 'zod';

const ResumeIdParam = z.string().uuid('Invalid resume ID format');
const HandleParam = z.string().regex(/^[a-z0-9][a-z0-9-]{2,38}[a-z0-9]$/, 'Invalid handle format');
const SlugParam = z.string().regex(/^[a-z0-9-]{1,100}$/, 'Invalid slug format');

// Pagination query validation
const PaginationQuery = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['created_at', 'updated_at', 'title']).default('updated_at'),
  order: z.enum(['asc', 'desc']).default('desc'),
});

// API response validation (PlatformApiPortImpl)
async query<T>(operation: ApiQuery<T>): Promise<Result<T, ApiError>> {
  const response = await this.client.get(operation.path, { searchParams: operation.params });
  const raw = await response.json();
  const parsed = operation.schema.safeParse(raw);
  if (!parsed.success) {
    return err({ code: 'INTERNAL_UNEXPECTED', retryable: false, correlationId: extractCorrelationId(response) });
  }
  return ok(parsed.data);
}
```

### 4.3 XSS Prevention

| Vector | Mitigation |
|---|---|
| Reflected XSS (URL params in render) | React auto-escaping; no `dangerouslySetInnerHTML` in shell components |
| Stored XSS (API response data) | React auto-escaping; portfolio content rendered via sanitized HTML component in web-features |
| DOM-based XSS | CSP nonce policy blocks inline scripts; no `eval()` or `new Function()` |
| Third-party script injection | Subresource Integrity (SRI) for any CDN-loaded script (currently none) |

---

## 5. Security Headers Implementation

### 5.1 Header Configuration (next.config.ts)

```typescript
// next.config.ts — security headers applied to all responses
const securityHeaders = [
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'X-Frame-Options',
    value: 'DENY',
  },
  {
    key: 'Referrer-Policy',
    value: 'strict-origin-when-cross-origin',
  },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(self), geolocation=(), payment=()',
  },
  {
    key: 'X-DNS-Prefetch-Control',
    value: 'off',
  },
];
```

### 5.2 Content Security Policy (Nonce-Based)

```typescript
// middleware.ts — CSP with per-request nonce generation
import { nanoid } from 'nanoid';

function generateCspHeader(nonce: string): string {
  return [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}'`,
    `style-src 'self' 'unsafe-inline'`, // Tailwind injects styles; CSP Level 3 nonce for styles not yet universally supported
    `img-src 'self' data: https://*.cloudfront.net`,
    `font-src 'self'`,
    `connect-src 'self' https://*.cognito.amazonaws.com https://${process.env.PLATFORM_API_DOMAIN} wss://${process.env.INTERVIEW_WS_DOMAIN} wss://${process.env.REALTIME_DOMAIN}`,
    `frame-ancestors 'none'`,
    `base-uri 'self'`,
    `form-action 'self' https://*.auth.${process.env.AWS_REGION}.amazoncognito.com`,
    `object-src 'none'`,
    `upgrade-insecure-requests`,
  ].join('; ');
}

// Middleware applies nonce to response and passes to RSC via header
export function middleware(request: NextRequest) {
  const nonce = nanoid(32);
  const cspHeader = generateCspHeader(nonce);
  
  const response = NextResponse.next({
    headers: { 'x-csp-nonce': nonce },
  });
  response.headers.set('Content-Security-Policy', cspHeader);
  return response;
}
```

### 5.3 CSP Violation Reporting

```typescript
// Report-only mode for initial deployment, then enforce
// CSP report endpoint is a Next.js API route that forwards to CloudWatch
// app/api/csp-report/route.ts
export async function POST(request: Request) {
  const report = await request.json();
  console.log(JSON.stringify({
    event: 'shell.csp_violation',
    directive: report['csp-report']?.['violated-directive'],
    blockedUri: report['csp-report']?.['blocked-uri'],
    documentUri: report['csp-report']?.['document-uri'],
    timestamp: new Date().toISOString(),
  }));
  return new Response(null, { status: 204 });
}
```

---

## 6. Secrets Management

### 6.1 Secret Storage Architecture

```
+-------------------+     +--------------------+     +------------------+
| AWS Secrets       |     | AWS SSM Parameter  |     | Environment      |
| Manager           |     | Store              |     | Variables        |
+--------+----------+     +---------+----------+     +--------+---------+
         |                          |                          |
         | (sensitive)              | (config)                 | (build-time public)
         v                          v                          v
+--------+----------+     +---------+----------+     +--------+---------+
| AUTH_SECRET       |     | COGNITO_CLIENT_ID  |     | NEXT_PUBLIC_*    |
| COGNITO_CLIENT_   |     | COGNITO_ISSUER     |     | (platform API    |
|   SECRET          |     | PLATFORM_API_URL   |     |  URL, CDN URL,   |
+-------------------+     | FEATURE_FLAGS      |     |  WS endpoints)   |
                          +--------------------+     +------------------+
                                    |
                                    v
                          +---------+----------+
                          | App Runner/ECS     |
                          | Task Definition    |
                          | (runtime injection)|
                          +--------------------+
```

### 6.2 Secret Access Pattern

```typescript
// Infrastructure-level: secrets injected at container startup
// App Runner service configuration (IaC):
// secrets:
//   - name: AUTH_SECRET
//     valueFrom: arn:aws:secretsmanager:{region}:{account}:secret:web-shell/auth-secret
//   - name: COGNITO_CLIENT_SECRET
//     valueFrom: arn:aws:secretsmanager:{region}:{account}:secret:web-shell/cognito-client-secret

// Application code NEVER fetches secrets at runtime
// process.env.AUTH_SECRET is available after container initialization
// No AWS SDK calls for secret retrieval in application code
```

### 6.3 Secret Detection in CI

```yaml
# CI pipeline step — pre-merge gate
- name: Secret scan
  run: |
    # Semgrep rules for secret patterns
    semgrep scan --config p/secrets --error
    # git-secrets check
    git secrets --scan
    # Verify no NEXT_PUBLIC_ prefix on sensitive vars
    grep -rn 'NEXT_PUBLIC_.*SECRET\|NEXT_PUBLIC_.*PASSWORD\|NEXT_PUBLIC_.*KEY' --include='*.ts' --include='*.tsx' && exit 1 || true
```

---

## 7. Audit Logging Design

### 7.1 Security Event Catalog

| Event | Trigger | Fields | Destination |
|---|---|---|---|
| `auth.login_success` | OAuth callback completes | userId, provider, ip, userAgent, correlationId, timestamp | CloudWatch Logs (structured JSON) |
| `auth.login_failure` | Invalid code/state in callback | reason, ip, userAgent, correlationId, timestamp | CloudWatch Logs |
| `auth.token_refresh` | Proactive or reactive token refresh | userId, tokenAgeMs, success, correlationId | CloudWatch Logs |
| `auth.logout` | Explicit sign-out | userId, sessionDurationMs, correlationId | CloudWatch Logs |
| `auth.session_revoked` | Cognito GlobalSignOut detected | userId, correlationId | CloudWatch Logs |
| `access.protected_route` | Unauthenticated request to protected route | pathname, ip, correlationId | CloudWatch Logs |
| `access.operator_action` | Any operator-only route accessed | actor, resource, action, correlationId, timestamp | CloudWatch Logs (separate log group for audit) |
| `security.csp_violation` | CSP report received | directive, blockedUri, documentUri | CloudWatch Logs |
| `security.rate_limit_hit` | Rate limit triggered | ip, pathname, windowRequests, correlationId | CloudWatch Logs |

### 7.2 Audit Event Structure

```typescript
interface SecurityAuditEvent {
  readonly timestamp: string;       // ISO8601
  readonly event: string;           // dot-namespaced event name
  readonly correlationId: string;   // UUID, propagated across services
  readonly severity: 'INFO' | 'WARN' | 'ERROR' | 'CRITICAL';
  readonly actor?: {
    readonly userId?: string;       // Cognito sub (never email/name)
    readonly ip: string;            // X-Forwarded-For (CloudFront)
    readonly userAgent: string;     // sanitized (truncated to 256 chars)
  };
  readonly resource?: {
    readonly type: string;          // 'route' | 'session' | 'token'
    readonly id: string;
  };
  readonly outcome: 'SUCCESS' | 'FAILURE' | 'DENIED';
  readonly metadata?: Record<string, string | number | boolean>;
}
```

### 7.3 PII Sanitization in Logs

```typescript
// Applied before any log emission
function sanitizeForLogging(value: string): string {
  return value
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL_REDACTED]')
    .replace(/\b\d{3}[-.]?\d{3,4}[-.]?\d{4}\b/g, '[PHONE_REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]')
    .replace(/(?:sk|pk|ak)_[a-zA-Z0-9]{20,}/g, '[KEY_REDACTED]');
}
```

---

## 8. CSRF Protection

### 8.1 CSRF Strategy

| Endpoint Type | Protection Mechanism | Rationale |
|---|---|---|
| next-auth endpoints (`/api/auth/*`) | Double-submit cookie + synchronizer token (next-auth built-in) | Framework-managed; no custom implementation needed |
| Server Actions (Next.js) | Origin header validation (Next.js built-in) | Next.js 15 validates Origin header on all server action POSTs |
| Platform API calls (via ky) | Bearer token in Authorization header | Token-based auth is inherently CSRF-resistant (not cookie-based auth to API) |
| OAuth state parameter | Cryptographic `state` value bound to session | Prevents authorization code injection attacks |

### 8.2 SameSite Cookie Configuration

All cookies use `SameSite=Strict` which prevents cross-origin attachment. Combined with `__Host-` prefix, cookies are bound to the specific origin and cannot be scoped to parent domains.

---

## 9. Dependency Security

### 9.1 Supply Chain Protection

| Control | Implementation | Gate |
|---|---|---|
| Lockfile integrity | `pnpm install --frozen-lockfile` in CI | Pre-merge; build fails on lockfile drift |
| Vulnerability scanning | `pnpm audit --production` | Pre-merge; block on Critical/High |
| Known malware detection | Semgrep OSS rules + Socket.dev (if available) | Pre-merge |
| License compliance | `license-checker` for OSS license audit | Weekly CI job; flag GPL/AGPL in production deps |
| Dependabot | Automated PRs for security patches | Daily scan; auto-merge patch versions with green CI |

### 9.2 Allowed Direct Dependencies (Security-Relevant)

| Package | Purpose | Security Note |
|---|---|---|
| `next-auth@5.x` | OAuth/session management | Active security advisory process; community-audited |
| `jose@5.x` | JWT/JWKS verification | Maintained by auth0; Edge-compatible; no native deps |
| `zod@3.x` | Input/response validation | Zero dependencies; TypeScript-native |
| `ky@1.x` | HTTP client | Minimal surface; native fetch wrapper |
| `nanoid@5.x` | CSP nonce generation | Cryptographically secure; no external entropy |

---

## 10. Compliance Controls Traceability

| Control | OWASP | Implementation | Verification |
|---|---|---|---|
| A01: Route guards | Middleware + server layout double-check | SEC-AUTH-001 through SEC-AUTH-008 |
| A02: Session encryption | AES-256-GCM via AUTH_SECRET | SEC-SEC-001, SEC-SEC-002 |
| A03: CSP nonce policy | Per-request nonce; no dangerouslySetInnerHTML | SEC-HDR-001, SEC-HDR-002 |
| A04: Port isolation | Auth logic isolated in CognitoAuthAdapter | Architecture review |
| A05: Security headers | 7 headers in next.config + middleware | SEC-HDR-001 |
| A06: Dependency scanning | pnpm audit + Semgrep in CI | SEC-DEP-001, SEC-DEP-002 |
| A07: Cognito brute-force protection | Advanced security features enabled | Cognito config audit |
| A08: Signed artifacts | Docker image digest; immutable deployment | SEC-SEC-002 |
| A09: Structured audit events | All auth events to CloudWatch | SEC-AUTH audit events |
| A10: No user-input URL fetching | PlatformApiPort uses hardcoded baseUrl only | Code review; Semgrep rule |

---

## 11. AWS WAF Configuration

### 11.1 Rule Groups (Attached to CloudFront Distribution)

| Rule Group | Priority | Action | Purpose |
|---|---|---|---|
| AWS-AWSManagedRulesCommonRuleSet | 1 | Block | Core protections (body size, query string length, header anomalies) |
| AWS-AWSManagedRulesSQLiRuleSet | 2 | Block | SQL injection patterns (defense-in-depth; shell has no DB) |
| AWS-AWSManagedRulesKnownBadInputsRuleSet | 3 | Block | Log4j, Spring, known exploit patterns |
| Custom-RateLimit-Per-IP | 4 | Block | 2000 requests per 5 minutes per IP (broader than app-level; catches before compute) |
| Custom-Auth-Endpoint-RateLimit | 5 | Block | 30 requests per 5 minutes to `/auth/*` and `/api/auth/*` |
| Custom-GeoRestriction | 6 | Count (initially) | Geo-based logging; blocking activated if needed |

### 11.2 WAF Logging

WAF logs are sent to S3 via Kinesis Data Firehose for cost-effective storage and ad-hoc analysis. Blocked requests generate CloudWatch metrics for alerting.

---

## 12. Security Testing Integration

### 12.1 CI Pipeline Security Gates

```
Pre-merge (every PR):
  1. pnpm audit --production (zero Critical/High)
  2. Semgrep scan (secrets + auth patterns)
  3. ESLint security plugin (eslint-plugin-security)
  4. TypeScript strict compilation (catches null session access)
  5. Unit tests for auth middleware (100% branch coverage)
  6. Lockfile integrity verification

Pre-deployment (validation window):
  7. OWASP ZAP lightweight scan against isolated environment
  8. Security header verification (automated HTTP assertions)
  9. Cookie attribute verification
  10. CSP effectiveness test (injected inline script must be blocked)
```

### 12.2 Security Monitoring (Runtime)

| Signal | Threshold | Alert Action |
|---|---|---|
| Failed login rate | > 10/min from single IP | WAF auto-block IP for 10 min |
| Token refresh failure rate | > 10% in 5 min window | PagerDuty WARN; investigate Cognito health |
| CSP violation spike | > 50/min | WARN; potential XSS attempt or legitimate integration issue |
| 401 response spike (platform-api) | > 20% of requests in 2 min | CRITICAL; possible token signing key rotation issue |
| Rate limit (429) to legitimate sessions | Any occurrence | Investigate; legitimate users must never be rate-limited |
