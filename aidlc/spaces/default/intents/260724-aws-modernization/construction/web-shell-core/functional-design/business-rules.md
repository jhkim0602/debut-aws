# Business Rules — web-shell-core

## Upstream Coverage

| Artifact | Section | Traced Elements |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` UoW-12 | framework-neutral features, Cognito adapter only, PlatformApiPort, error boundary, loading/empty/error/permission |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-IAM (auth), FR-BAS (UI contract), NFR-SEC (no secrets in bundle), NFR-MNT-005 (explicit failures), NFR-PER (p95 web) |
| Components | `inception/application-design/components.md` U1 | Port boundary: RouterPort, AuthSessionPort, PlatformApiPort, InterviewPort, RealtimePort |
| Component Methods | `inception/application-design/component-methods.md` S3 U1 | getSession, query, command, beginSignIn, signOut; error contract; correlation ID |
| Services | `inception/application-design/services.md` S1 | Stateless, no business rules, no table writes, graceful shutdown, error boundary with stable code |

---

## Framework Isolation Rules

### BR-WSC-01 — Feature Components Must Not Import Next.js APIs

**Statement**: No source file inside the `web-features` package may contain an import from any `next/*` module (`next/navigation`, `next/image`, `next/headers`, `next/cookies`, `next/link`, `next/font`, `next/server`, `next/dynamic`).

**Rationale**: Framework-neutral feature components allow testing without a Next.js runtime, enable future framework migration, and enforce the adapter boundary mandated by UoW-12.

**Scope**: Enforced by ESLint `no-restricted-imports` rule in `packages/web-features/.eslintrc.*` and validated by a CI grep check.

**Pass criterion**: `grep -rE "from ['\"]next/" packages/web-features/src/` returns zero matches. ESLint reports no violations.

**Fail criterion**: Any import matching `next/*` in a web-features source file. CI job `lint-and-typecheck` fails.

---

### BR-WSC-02 — Port Injection via React Context at Root Layout

**Statement**: The five ports (RouterPort, AuthSessionPort, PlatformApiPort, InterviewPort, RealtimePort) are provided via React Context in `app/providers.tsx`. Feature components consume them exclusively through typed hooks (`useRouter`, `useAuth`, `usePlatformApi`, `useInterview`, `useRealtime`). The shell never passes port implementations as component props.

**Rationale**: Context injection decouples feature components from shell internals and enables test doubles without modifying component signatures.

**Scope**: Shell package (`packages/web-shell`). The provider component is the sole `'use client'` boundary that instantiates port implementations.

**Pass criterion**: All 5 ports accessible via their respective hooks in any feature component. Unit tests successfully mock ports via test provider wrapper.

**Fail criterion**: A feature component receives a port as a prop. A port is instantiated outside `providers.tsx`.

---

### BR-WSC-03 — RouterPort Exposes Only Defined Interface Methods

**Statement**: The shell's `NextRouterPortImpl` wraps `next/navigation` hooks but exposes only the methods defined in the `RouterPort` interface: `currentLocation()`, `navigate()`, `back()`, `forward()`, `refresh()`, `prefetch()`. The full Next.js router object is never leaked to consumers.

**Rationale**: Prevents feature components from depending on Next.js-specific router internals (e.g., `push` vs `replace` distinction, `useParams`, `useSelectedLayoutSegment`).

**Scope**: Shell implementation of `RouterPort`.

**Pass criterion**: TypeScript compilation of web-features succeeds with only the `RouterPort` interface available. No type assertion or `as any` to access additional methods.

**Fail criterion**: Feature code accesses undocumented router methods via type widening or direct import.

---

### BR-WSC-04 — No Direct Cognito SDK Usage Outside CognitoAuthAdapter

**Statement**: The `@aws-sdk/client-cognito-identity-provider` and `amazon-cognito-identity-js` packages are imported only within `packages/web-shell/src/lib/auth/cognito-adapter.ts`. No other file in the monorepo may import these packages.

**Rationale**: Centralizes all Cognito-specific logic (token exchange, refresh, revocation) in a single adapter that implements `AuthSessionPort`.

**Scope**: Entire monorepo. Enforced by package.json dependency placement (only in web-shell) and ESLint restricted-imports in web-features.

**Pass criterion**: `grep -rE "@aws-sdk/client-cognito|amazon-cognito-identity" --include="*.ts" --include="*.tsx" | grep -v "cognito-adapter"` returns zero matches.

**Fail criterion**: Any Cognito SDK import found outside the designated adapter file.

---

### BR-WSC-05 — Feature Components Must Not Use Raw fetch or HTTP Libraries

**Statement**: Feature components must not call `fetch()`, `axios`, `ky`, `got`, or any other HTTP client directly. All server communication flows through `PlatformApiPort.query()` or `PlatformApiPort.command()`.

**Rationale**: Ensures consistent auth header injection, correlation ID propagation, retry policy, error normalization, and token refresh across all API calls.

**Scope**: web-features package. Enforced by ESLint rule banning `fetch`, `axios`, and `ky` imports in feature source.

**Pass criterion**: No direct HTTP library import or `globalThis.fetch` usage in web-features source. All API calls use port methods.

**Fail criterion**: Feature component makes a direct HTTP request, bypassing PlatformApiPort interceptors.

---

## Authentication and Session Rules

### BR-WSC-06 — Middleware Auth Gate for Protected Routes

**Statement**: Next.js middleware runs before any RSC rendering on all requests matching protected prefixes (`/career/*`, `/community/*`, `/interview/*`, `/workspace/*`, `/content/*`, `/settings/*`). If no valid session token exists or the token is expired and refresh fails, the middleware returns a 307 redirect to `/auth/login?returnUrl={encodedCurrentPath}`.

**Rationale**: Prevents any flash of unauthenticated content on protected routes. Centralizes auth decision at the edge before rendering work begins.

**Scope**: `packages/web-shell/src/middleware.ts`.

**Pass criterion**: Unauthenticated request to any protected route returns 307 to login with correct returnUrl. No protected page RSC executes without valid session.

**Fail criterion**: Protected route renders (even partially) before auth check completes. Redirect missing returnUrl parameter.

---

### BR-WSC-07 — Token Storage Security

**Statement**: The `idToken` is stored server-side in an encrypted HTTP-only, SameSite=Strict, Secure, `__Host-`-prefixed cookie. The `refreshToken` is stored in a separate `__Host-`-prefixed HTTP-only cookie with same security attributes. No token of any kind is stored in `localStorage`, `sessionStorage`, or accessible via `document.cookie` in client-side JavaScript.

**Rationale**: HTTP-only cookies are immune to XSS token theft. `__Host-` prefix prevents subdomain/path scoping attacks. SameSite=Strict prevents CSRF with cookie-bearing requests.

**Scope**: CognitoAuthAdapter cookie management in shell package.

**Pass criterion**: Browser DevTools shows tokens only in HTTP-only cookies with `__Host-` prefix. `document.cookie` does not contain any token. No `localStorage`/`sessionStorage` keys contain tokens.

**Fail criterion**: Token visible in JavaScript-accessible storage. Cookie missing HttpOnly, Secure, or SameSite=Strict flag.

---

### BR-WSC-08 — Proactive Token Refresh Before Expiry

**Statement**: The auth interceptor checks `idTokenExpiresAt` before every API call. If the token expires within 120 seconds (`tokenRefreshThresholdSeconds`), it initiates a Cognito REFRESH_TOKEN_AUTH flow before attaching the Authorization header. Refresh is transparent to the calling feature component; no duplicate request is issued.

**Rationale**: Prevents 401 cascades during active user sessions. The 120-second window accommodates network latency and clock skew.

**Scope**: PlatformApiPortImpl `beforeRequest` interceptor and CognitoAuthAdapter `refreshTokens()`.

**Pass criterion**: API calls made within 120s of token expiry complete successfully with a fresh token. Only one concurrent refresh operation runs (mutex/lock prevents race).

**Fail criterion**: Multiple simultaneous refresh requests to Cognito. API call fails with 401 when proactive refresh should have fired.

---

### BR-WSC-09 — Session Data Boundary Between Shell and Features

**Statement**: The `AuthSessionPort.getSession()` method returns `UiSession` containing only: `userId`, `tenantId`, `email`, `displayName`, `avatarUrl`, `roles`, `sessionExpiresAt`. It never returns `idToken`, `accessToken`, or `refreshToken`. Tokens are exclusively accessible within the shell's internal adapter.

**Rationale**: Feature components have no need for raw tokens. Exposing tokens would allow features to make unauthenticated-style requests bypassing the PlatformApiPort interceptor chain.

**Scope**: AuthSessionPort interface contract, CognitoAuthAdapter implementation.

**Pass criterion**: TypeScript type of `UiSession` has no token fields. Runtime inspection of `getSession()` return value contains no token strings.

**Fail criterion**: Any token value accessible through AuthSessionPort or leaked via React Context value.

---

### BR-WSC-10 — Logout Clears All Token Artifacts

**Statement**: `signOut()` executes in order: (1) Cognito RevokeToken API call to invalidate the refresh token server-side, (2) delete `__Host-session` cookie, (3) delete `__Host-refresh` cookie, (4) clear any in-memory token state, (5) redirect to `/`. After completion, no token or session artifact remains in any storage.

**Rationale**: Prevents session fixation and ensures a logged-out user cannot accidentally reuse stale credentials.

**Scope**: CognitoAuthAdapter.signOut() implementation.

**Pass criterion**: After signOut, all cookies are cleared, Cognito refresh token is revoked, and subsequent API calls fail with AUTH_SESSION_EXPIRED.

**Fail criterion**: Stale refresh token remains valid after logout. Any cookie or in-memory state survives signOut.

---

### BR-WSC-11 — OAuth Callback Must Validate State Parameter

**Statement**: The `/auth/callback` handler validates the `state` parameter against the value stored in an HTTP-only cookie before exchanging the authorization code. Mismatched state causes an immediate redirect to `/auth/login` with error `AUTH_STATE_MISMATCH` and no token exchange.

**Rationale**: Prevents CSRF attacks on the OAuth callback flow where an attacker could inject their own authorization code.

**Scope**: Auth callback route handler in shell package.

**Pass criterion**: Callback with manipulated or missing state parameter results in rejection without token exchange.

**Fail criterion**: Token exchange proceeds with invalid state parameter.

---

## Route Inventory and Structure Rules

### BR-WSC-12 — Route Inventory Completeness Test

**Statement**: A test file (`__tests__/route-inventory.test.ts`) validates bidirectional completeness: (1) every entry in `route-registry.ts` has a corresponding `page.tsx` file in the `app/` directory, and (2) every `page.tsx` file has a corresponding registry entry. The test asserts exactly 62 routes.

**Rationale**: Prevents undocumented routes (security surface) and documented-but-unimplemented routes (dead config). The count serves as a change detector.

**Scope**: Test infrastructure in web-shell package.

**Pass criterion**: `route-inventory.test.ts` passes. Route count equals 62. Symmetric difference between file system and registry is empty.

**Fail criterion**: Test fails on count mismatch or orphaned entries in either direction.

---

### BR-WSC-13 — Route Group Layout Isolation

**Statement**: The three route groups (`(public)`, `(auth)`, `(app)`) have mutually exclusive layouts: public routes render with minimal chrome (header + footer only), auth routes render with a centered card (no navigation), and app routes render with the full shell (nav + header + sidebar + main). A route must belong to exactly one group.

**Rationale**: Prevents layout nesting conflicts and ensures consistent user experience per authentication state.

**Scope**: App Router file structure in web-shell. Validated by route inventory test checking `routeGroup` assignment.

**Pass criterion**: Each route's rendered layout matches its group assignment. No layout bleed between groups.

**Fail criterion**: Auth page shows app navigation. App page renders without shell chrome.

---

## SSR and Rendering Rules

### BR-WSC-14 — Server Components Must Not Pass Non-Serializable Props

**Statement**: RSC (React Server Components) passing data to `'use client'` components must only pass JSON-serializable values: primitives, plain objects, arrays, null. Functions, class instances, Promises, Symbols, and Dates (non-JSON) must not cross the server/client boundary.

**Rationale**: Next.js App Router serializes props at the RSC boundary. Non-serializable values cause runtime hydration errors.

**Scope**: All RSC page/layout files in web-shell that render client components.

**Pass criterion**: TypeScript strict mode with serialization-aware types. No `Function`, `Promise`, or class instance in client component props.

**Fail criterion**: Hydration mismatch error in development. Runtime serialization failure.

---

### BR-WSC-15 — SSR Data Loaders Must Use PlatformApiPort Server-Side Instance

**Statement**: Server-side data fetching in RSC pages calls the platform-api via a server-side `PlatformApiPortImpl` instance (not the client-side one from context). This instance attaches the idToken from the server-side session cookie directly, without going through the client refresh cycle.

**Rationale**: RSC runs on the server where React Context is unavailable. A dedicated server-side port instance ensures proper auth header attachment and request correlation.

**Scope**: SSR data loader functions in `packages/web-shell/src/lib/loaders/`.

**Pass criterion**: All RSC data fetches use the server-side port instance. API requests from RSC carry valid Authorization headers.

**Fail criterion**: RSC attempts to use `usePlatformApi()` hook (impossible in server component). Data fetch omits auth header.

---

## Error Handling Rules

### BR-WSC-16 — Global Error Boundary Catches All Unhandled Errors

**Statement**: `app/error.tsx` is a `'use client'` component that catches any unhandled exception from any route. It renders a user-friendly error page with: a generic message (never raw error text), a correlation ID for support reference, a retry button that calls `reset()`, and a home navigation button.

**Rationale**: Users must never see raw stack traces, internal error messages, or blank pages. The correlation ID enables support-side error tracing.

**Scope**: Root error boundary in web-shell.

**Pass criterion**: Any unhandled throw in a page component renders the error UI with correlation ID. No raw error text visible.

**Fail criterion**: White screen on error. Stack trace visible to user. Missing correlation ID.

---

### BR-WSC-17 — Error Logging Sanitizes PII

**Statement**: Error reports sent to CloudWatch via the server action include: `correlationId`, `route`, `errorCode`, `sanitizedMessage` (max 500 chars, PII patterns stripped), `userId` (if authenticated), `timestamp`. They exclude: raw stack traces, request bodies, response bodies, user input, email addresses, and tokens.

**Rationale**: Observability must not become a PII leakage vector. Error logs are retained for 30 days in CloudWatch and must comply with data minimization.

**Scope**: `reportObservabilityEvent` server action and its sanitizer.

**Pass criterion**: Log entries pass PII regex scan (email, phone, token patterns). No raw user input in log.

**Fail criterion**: PII detected in CloudWatch log entries. Stack trace with user data logged.

---

### BR-WSC-18 — 401 Response Triggers Refresh-Then-Redirect

**Statement**: When PlatformApiPort `afterResponse` interceptor receives a 401 status, it: (1) attempts token refresh via CognitoAuthAdapter, (2) on success retries the original request exactly once with the new token, (3) on refresh failure fires `RouterPort.navigate('/auth/login')` and throws `AuthExpiredError` to the caller. The feature component sees either a successful retry or an auth error — never a raw 401.

**Rationale**: Graceful session recovery prevents unnecessary login redirects when tokens expire during active use.

**Scope**: PlatformApiPortImpl `tokenRefreshHandler` interceptor.

**Pass criterion**: Expired token API call that succeeds on refresh returns data to the feature component. Failed refresh redirects to login.

**Fail criterion**: Raw 401 response reaches feature component. Multiple retry loops on refresh failure.

---

## Security Rules

### BR-WSC-19 — No Secrets in Client Bundle

**Statement**: The Next.js build must not embed any environment variable not prefixed with `NEXT_PUBLIC_` into the client-side JavaScript bundle. Server-only variables (`COGNITO_CLIENT_SECRET`, `NEXTAUTH_SECRET`, `OTEL_EXPORTER_OTLP_ENDPOINT`, database URLs, AWS credentials) are verified absent from the `.next/static/` output.

**Rationale**: Client bundles are publicly downloadable. Any secret in the bundle is compromised.

**Scope**: Build verification step in CI.

**Pass criterion**: `grep -r "COGNITO_CLIENT_SECRET\|NEXTAUTH_SECRET\|DATABASE_URL\|AWS_SECRET" .next/static/` returns zero matches.

**Fail criterion**: Any server-only secret string found in client bundle files.

---

### BR-WSC-20 — Content Security Policy Blocks Inline Scripts

**Statement**: All responses from the web-shell include a `Content-Security-Policy` header. The policy must not include `unsafe-eval`. Inline scripts are permitted only via nonce (generated per request by middleware) or hash. External script sources are limited to `'self'`.

**Rationale**: CSP is the primary defense against XSS. `unsafe-eval` enables arbitrary code execution from injected strings.

**Scope**: Security headers in middleware and `next.config.ts` headers configuration.

**Pass criterion**: CSP header present on all responses. No `unsafe-eval` in directive. `csp-evaluator` tool reports no HIGH findings.

**Fail criterion**: Missing CSP header. `unsafe-eval` present. External script loads from unauthorized origin.

---

### BR-WSC-21 — CORS Allows Only Explicit Origins

**Statement**: API route handlers and server actions that handle authenticated requests set `Access-Control-Allow-Origin` to the specific deployment origin (from `NEXTAUTH_URL`). Wildcard `*` is never used on routes that accept credentials. The `Access-Control-Allow-Credentials: true` header is set only with explicit origin.

**Rationale**: Wildcard CORS with credentials is forbidden by the spec and would be a security misconfiguration.

**Scope**: CORS configuration in Next.js API routes and middleware.

**Pass criterion**: Response headers show specific origin, not `*`, on credentialed routes. Preflight (OPTIONS) returns correct allowed origin.

**Fail criterion**: `Access-Control-Allow-Origin: *` on any credentialed route.

---

## Performance and Caching Rules

### BR-WSC-22 — No Server-Side Cache Without Invalidation Contract

**Statement**: The shell must not cache API responses server-side (in Next.js Data Cache or in-memory) unless there is a documented invalidation mechanism. Allowed caching: (1) JWKS keys with 24h TTL, (2) static page content with ISR revalidation period, (3) user profile in RSC fetch with `revalidate: 30`. Arbitrary response caching without explicit TTL and staleness semantics is forbidden.

**Rationale**: Stale data displayed as current is a correctness defect. The shell is not a source of truth; it must defer freshness to the platform-api.

**Scope**: All data fetching in web-shell (RSC fetch options, ky interceptors).

**Pass criterion**: Every cached fetch has an explicit `revalidate` or `next.revalidate` value. No unbounded cache.

**Fail criterion**: API response cached indefinitely. User sees stale data after mutation.

---

### BR-WSC-23 — Client Components Must Abort Stale Requests on Unmount

**Statement**: Feature components that initiate API calls via `PlatformApiPort` must pass an `AbortSignal` (from `useEffect` cleanup or an `AbortController`) so that in-flight requests are cancelled when the component unmounts or the user navigates away.

**Rationale**: Prevents memory leaks, state-update-after-unmount warnings, and wasted network bandwidth from abandoned requests.

**Scope**: All client components making API calls. Pattern enforced via custom hook `useApiQuery` / `useApiCommand` that automatically manage AbortController.

**Pass criterion**: Navigation away from a page with pending API calls results in aborted requests (network tab shows cancelled). No React "can't perform state update on unmounted component" warning.

**Fail criterion**: Requests complete after navigation. State update warning in console.

---

## Integration Boundary Rules

### BR-WSC-24 — Shell Must Not Contain Business Logic

**Statement**: The web-shell-core unit must not implement domain business rules (validation formulas, state machine transitions, eligibility checks, pricing calculations). Its responsibility is limited to: routing, layout, auth adapter, port injection, error boundary, loading states, and framework-specific concerns. All business logic resides in platform-api (server) or web-features (client-side presentation logic only).

**Rationale**: Business logic in the shell creates coupling that prevents feature teams from iterating independently and makes the shell a bottleneck for domain changes.

**Scope**: All source files in `packages/web-shell/`.

**Pass criterion**: Code review confirms no domain validation, state machine, or business calculation in shell source. Shell files contain only infrastructure/framework concerns.

**Fail criterion**: Shell file contains domain-specific validation (e.g., "resume must have at least 3 sections") or business state transition logic.

---

### BR-WSC-25 — Shell Must Not Write to Database

**Statement**: The web-shell-core unit has no database connection, no ORM configuration, no migration files, and no SQL queries. All data persistence flows through PlatformApiPort to the platform-api service.

**Rationale**: UoW-12 explicitly excludes direct DB access. The shell is a stateless presentation layer that delegates all writes to the backend service.

**Scope**: Package dependencies and source code of web-shell.

**Pass criterion**: `packages/web-shell/package.json` has no database driver dependency (pg, prisma, drizzle, typeorm, knex). No SQL strings in source.

**Fail criterion**: Database driver in dependencies. SQL query or ORM model in shell source.

---

## Review

All 25 rules are numbered BR-WSC-01 through BR-WSC-25, each with explicit statement, rationale, enforcement scope, and bidirectional (pass/fail) test criteria. Rules cover: framework isolation (01-05), authentication/session security (06-11), route structure (12-13), SSR rendering (14-15), error handling (16-18), security hardening (19-21), performance discipline (22-23), and integration boundaries (24-25). Every rule traces to at least one upstream requirement (FR-IAM, FR-BAS, NFR-SEC, NFR-MNT-005) or UoW-12 constraint.

**Verdict**: READY — Opus 4.6 max quality pass
