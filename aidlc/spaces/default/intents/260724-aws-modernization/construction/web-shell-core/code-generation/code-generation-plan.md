# Code Generation Plan — web-shell-core

## Upstream Traceability

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` UoW-12 |
| Requirements | `inception/requirements-analysis/requirements.md` FR-BAS, FR-IAM, NFR-SEC, NFR-MNT-005, NFR-PERF |
| Functional Design | `construction/web-shell-core/functional-design/` |
| NFR Design | `construction/web-shell-core/nfr-design/` |
| Security Design | `construction/web-shell-core/nfr-design/security-design.md` |
| Performance Design | `construction/web-shell-core/nfr-design/performance-design.md` |
| Logical Components | `construction/web-shell-core/nfr-design/logical-components.md` |

## Gap Analysis Summary

### Current State (existing code at packages/web-shell)

The existing implementation is a minimal Next.js 15 scaffold with:
- Basic next-auth Cognito provider (no JWKS verification, no __Host- cookies, no security headers)
- A flat `apiFetch` wrapper (no typed ports, no retry, no correlation IDs, no interceptor chain)
- Middleware that delegates to next-auth (no explicit JWKS verification, no rate limiting, no security headers, no CSP nonce)
- A single `(dashboard)` route group instead of the required `(public)`, `(auth)`, `(app)` groups
- Only ~15 route pages vs. the required 62
- No error boundaries (global, layout, or page level)
- No providers.tsx with typed Context injection
- No port interfaces (RouterPort, AuthSessionPort, PlatformApiPort)
- No observability bridge
- No route registry or route inventory test
- No tests at all (zero test files)
- No security headers in next.config.ts
- No shell chrome (ShellNav, ShellHeader, ShellMobileNav)

### Target Architecture (from functional-design + nfr-design)

14 logical components (C1-C14) organized into 6 failure domains, implementing 25 business rules (BR-WSC-01 through BR-WSC-25), supporting 62 routes across 3 route groups.

---

## Implementation Plan

### Phase 1: Core Infrastructure (Port Interfaces + Providers)

- [x] **Step 1.1** — Create port interface definitions
  - File: `src/lib/ports/router-port.ts`
  - File: `src/lib/ports/auth-session-port.ts`
  - File: `src/lib/ports/platform-api-port.ts`
  - File: `src/lib/ports/interview-port.ts`
  - File: `src/lib/ports/realtime-port.ts`
  - File: `src/lib/ports/index.ts` (barrel export)
  - Content: TypeScript interfaces exactly as defined in domain-entities.md sections 2.1-2.5
  - Includes: `Result<T, E>` utility type, `ApiQuery`, `ApiCommand`, `ApiError` discriminated union, `UiSession`, `AuthUiError`
  - Traces to: BR-WSC-02, BR-WSC-03, FR-IAM-003, NFR-MNT-004

- [x] **Step 1.2** — Create shared types and utilities
  - File: `src/lib/types/route-definition.ts` (RouteDefinition, RouteKind, RouteGroup, RenderStrategy, RouteDomain, RouteMetadata)
  - File: `src/lib/types/page-data-state.ts` (PageDataState<T>, EmptyKind, UiError, UiErrorAction)
  - File: `src/lib/types/shell-chrome-state.ts` (ShellChromeState, ShellChromeAction, BreadcrumbItem)
  - File: `src/lib/types/observability-events.ts` (ShellObservabilityEvent union type)
  - File: `src/lib/utils/result.ts` (Result<T,E> type with ok/err constructors)
  - Traces to: BR-WSC-16, domain-entities.md sections 4, 5, 8, 12

- [x] **Step 1.3** — Create route registry
  - File: `src/lib/route-registry.ts`
  - Content: All 62 route definitions as a typed constant array conforming to `RouteDefinition`
  - Traces to: BR-WSC-12, BR-WSC-13, FR-BAS-001

### Phase 2: Authentication Layer (C1 + C2)

- [x] **Step 2.1** — Rewrite middleware with JWKS verification, security headers, CSP nonce, and rate limiting
  - File: `src/middleware.ts` (replace existing)
  - Implements: JWT verification via `jose` library with cached JWKS
  - Implements: Route classification (public/auth/protected/operator)
  - Implements: Security headers (HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, X-DNS-Prefetch-Control)
  - Implements: CSP nonce generation via `nanoid`
  - Implements: `returnUrl` parameter on auth redirect
  - Implements: `x-user-id` and `x-csp-nonce` custom response headers
  - Implements: In-memory sliding window rate limiter (100 req/min per IP)
  - Dependencies to add: `jose`, `nanoid`
  - Traces to: BR-WSC-06, BR-WSC-07, BR-WSC-19, BR-WSC-20, BR-WSC-21, security-design.md sections 1-2, 5

- [x] **Step 2.2** — Rewrite auth adapter with Cognito token lifecycle state machine
  - File: `src/lib/auth/cognito-adapter.ts` (new; replaces current `src/lib/auth.ts`)
  - File: `src/lib/auth/token-refresh-mutex.ts`
  - File: `src/lib/auth/types.ts` (InternalTokenState, JwksCache)
  - File: `src/lib/auth/index.ts` (barrel export)
  - Implements: `CognitoAuthAdapter` class implementing `AuthSessionPort`
  - Implements: Token lifecycle state machine (NO_SESSION, AUTHENTICATED, REFRESHING, EXPIRED, SIGNED_OUT)
  - Implements: Proactive token refresh (120s threshold)
  - Implements: `signOut()` with full cleanup sequence (revoke, delete cookies, clear memory, redirect)
  - Implements: OAuth callback with state parameter validation
  - Implements: `__Host-session` and `__Host-refresh` HTTP-only Secure SameSite=Strict cookies
  - Implements: `onSessionChange` listener pattern
  - Traces to: BR-WSC-04, BR-WSC-07, BR-WSC-08, BR-WSC-09, BR-WSC-10, BR-WSC-11, FR-IAM-001, FR-IAM-002, FR-IAM-005

- [x] **Step 2.3** — Update next-auth configuration for Cognito with encrypted session
  - File: `src/lib/auth/next-auth-config.ts` (replaces current auth.ts next-auth setup)
  - Maintains: next-auth v5 integration for OAuth flow handling
  - Adds: Encrypted JWT session strategy
  - Adds: Custom callbacks for session enrichment (userId, tenantId, roles from cognito:groups)
  - Removes: Raw accessToken from session (BR-WSC-09)
  - Traces to: security-design.md section 1.3

- [x] **Step 2.4** — Create auth callback handler
  - File: `src/app/(auth)/callback/page.tsx`
  - Implements: OAuth2 code exchange with state validation
  - Implements: Redirect to returnUrl or default `/career`
  - Traces to: BR-WSC-11, FR-IAM-001

### Phase 3: Platform API Client (C5 + C13)

- [x] **Step 3.1** — Implement PlatformApiPortImpl with ky HTTP client and interceptor chain
  - File: `src/lib/platform-api/platform-api-client.ts`
  - File: `src/lib/platform-api/interceptors/auth-header-injector.ts`
  - File: `src/lib/platform-api/interceptors/correlation-id-injector.ts`
  - File: `src/lib/platform-api/interceptors/idempotency-key-injector.ts`
  - File: `src/lib/platform-api/interceptors/deadline-injector.ts`
  - File: `src/lib/platform-api/interceptors/token-refresh-handler.ts`
  - File: `src/lib/platform-api/interceptors/rate-limit-handler.ts`
  - File: `src/lib/platform-api/interceptors/error-normalizer.ts`
  - File: `src/lib/platform-api/interceptors/correlation-id-extractor.ts`
  - File: `src/lib/platform-api/index.ts`
  - Implements: `PlatformApiPort` interface with `query<T>()` and `command<T>()` methods
  - Implements: Zod schema response validation
  - Implements: Retry with exponential backoff (1s-10s, max 3 attempts, GET only)
  - Implements: 401 → token refresh → single retry → redirect to login
  - Implements: Error normalization to typed `ApiError` discriminated union
  - Dependencies to add: `ky`, `zod`
  - Traces to: BR-WSC-05, BR-WSC-08, BR-WSC-18, BR-WSC-22, BR-WSC-23, NFR-MNT-005, logical-components.md C5

- [x] **Step 3.2** — Create server-side PlatformApiPort instance for SSR data loaders
  - File: `src/lib/platform-api/server-client.ts`
  - Implements: Server-side port instance that reads idToken from cookie (no React Context)
  - Implements: Typed data loader pattern per route
  - Traces to: BR-WSC-15, BR-WSC-24

- [x] **Step 3.3** — Configure @tanstack/query client
  - File: `src/lib/query/query-client.ts`
  - Implements: QueryClient with category-specific staleTime/gcTime defaults
  - Implements: 50MB memory cap with aggressive GC
  - Implements: Default retry (2 attempts), refetch on window focus/mount/reconnect
  - Dependencies to add: `@tanstack/react-query`
  - Traces to: performance-design.md section 1.4, logical-components.md C13

### Phase 4: Router Adapter + State Stores (C6 + C14)

- [x] **Step 4.1** — Implement RouterPort with Next.js router wrapper
  - File: `src/lib/router/next-router-adapter.ts`
  - Implements: `NextRouterPortImpl` wrapping `useRouter()`, `usePathname()`, `useSearchParams()`
  - Implements: Only the 6 methods defined in RouterPort interface (no leakage)
  - Traces to: BR-WSC-03, logical-components.md C6

- [x] **Step 4.2** — Create Zustand state stores for UI-only state
  - File: `src/lib/stores/shell-chrome-store.ts`
  - Implements: `navCollapsed`, `sidebarOpen`, `mobileMenuOpen`, `currentDomain`, `breadcrumb`, `unreadNotificationCount`
  - Implements: Actions: TOGGLE_NAV, TOGGLE_SIDEBAR, TOGGLE_MOBILE_MENU, SET_DOMAIN, SET_BREADCRUMB, UPDATE_NOTIFICATION_COUNT
  - Dependencies to add: `zustand`
  - Traces to: domain-entities.md section 5.2, logical-components.md C14

### Phase 5: Provider Layer + Context Injection (C3)

- [x] **Step 5.1** — Create providers.tsx with all 5 port Context providers
  - File: `src/app/providers.tsx` ('use client' boundary)
  - File: `src/lib/contexts/router-context.ts`
  - File: `src/lib/contexts/auth-session-context.ts`
  - File: `src/lib/contexts/platform-api-context.ts`
  - File: `src/lib/contexts/interview-context.ts`
  - File: `src/lib/contexts/realtime-context.ts`
  - File: `src/lib/contexts/index.ts`
  - Implements: Typed React Context creation with null initial values and safe hooks
  - Implements: `useRouter`, `useAuth`, `usePlatformApi`, `useInterview`, `useRealtime` consumer hooks
  - Implements: Memoized port instances via useMemo
  - Implements: QueryClientProvider wrapping
  - Traces to: BR-WSC-02, BR-WSC-03, logical-components.md C3

### Phase 6: Shell Chrome (C4)

- [x] **Step 6.1** — Rebuild Sidebar as ShellNav with responsive behavior
  - File: `src/components/shell/shell-nav.tsx` (replaces existing sidebar.tsx)
  - Implements: Desktop sidebar with collapsible state (64px collapsed / 256px expanded)
  - Implements: All 7 domain navigation items with icons and active state
  - Implements: Career sub-navigation with expandable children
  - Implements: `data-testid` on all interactive elements
  - Traces to: domain-entities.md section 5.1, FR-BAS-001

- [x] **Step 6.2** — Create ShellHeader with breadcrumb, search, notification, profile
  - File: `src/components/shell/shell-header.tsx`
  - Implements: 56px height header with breadcrumb, search trigger, notification bell, profile menu
  - Implements: `data-testid` on all interactive elements
  - Traces to: domain-entities.md section 5.1 HeaderConfig

- [x] **Step 6.3** — Create ShellMobileNav (bottom tab bar for mobile)
  - File: `src/components/shell/shell-mobile-nav.tsx`
  - Implements: Bottom tab bar visible below lg breakpoint
  - Implements: 5 primary domain shortcuts
  - Implements: `data-testid` on all interactive elements
  - Traces to: domain-entities.md section 5.1 BreakpointConfig

- [x] **Step 6.4** — Create ShellLayout composite component
  - File: `src/components/shell/shell-layout.tsx`
  - Implements: Responsive grid combining ShellNav + ShellHeader + ShellMobileNav + main content slot
  - Implements: Mobile sidebar toggle state
  - Traces to: business-logic-model.md Authenticated Shell Layout

### Phase 7: Error Boundary System (C7)

- [x] **Step 7.1** — Create global error boundary
  - File: `src/app/error.tsx` (replace existing if any; 'use client')
  - Implements: User-friendly error page with correlation ID, retry button, home button
  - Implements: `logErrorToObservability` server action call
  - Implements: PII sanitization (strips email/phone/JWT patterns from error message)
  - Implements: Max 500 chars for error message
  - Traces to: BR-WSC-16, BR-WSC-17, NFR-MNT-005

- [x] **Step 7.2** — Create global not-found page
  - File: `src/app/not-found.tsx`
  - Implements: Friendly 404 page with home navigation
  - Traces to: FR-BAS-001

- [x] **Step 7.3** — Create reusable ErrorBoundary component for page/layout/component scopes
  - File: `src/components/error/error-boundary-wrapper.tsx`
  - File: `src/components/error/error-fallback-card.tsx`
  - Implements: Configurable fallback (FULL_PAGE, INLINE_CARD, TOAST)
  - Implements: Hierarchical error containment per domain-entities.md section 6
  - Traces to: BR-WSC-16, logical-components.md C7

### Phase 8: Observability Bridge (C8)

- [x] **Step 8.1** — Create server action for client-side event reporting
  - File: `src/lib/observability/report-event.ts` (server action)
  - File: `src/lib/observability/sanitizer.ts` (PII sanitization)
  - File: `src/lib/observability/types.ts` (ShellObservabilityEvent catalog)
  - Implements: `reportObservabilityEvent` server action
  - Implements: Structured JSON to stdout (CloudWatch capture)
  - Implements: Fire-and-forget with 3s timeout
  - Implements: Email/phone/JWT/key pattern redaction
  - Traces to: BR-WSC-17, domain-entities.md section 12, security-design.md section 7

### Phase 9: Route Structure Rebuild

- [x] **Step 9.1** — Restructure app/ directory into (public), (auth), (app) route groups
  - Remove: `src/app/(dashboard)/` route group
  - Create: `src/app/(public)/` with layout.tsx (minimal chrome)
  - Create: `src/app/(auth)/` with layout.tsx (centered card, no shell chrome)
  - Create: `src/app/(app)/` with layout.tsx (full shell chrome)
  - Traces to: BR-WSC-13, business-logic-model.md Application Directory Structure

- [x] **Step 9.2** — Create (public) route pages
  - File: `src/app/(public)/page.tsx` (landing page)
  - File: `src/app/(public)/about/page.tsx`
  - File: `src/app/(public)/pricing/page.tsx`
  - File: `src/app/(public)/terms/page.tsx`
  - File: `src/app/(public)/privacy/page.tsx`
  - File: `src/app/(public)/p/[handle]/[slug]/page.tsx` (public portfolio with ISR)
  - File: `src/app/(public)/layout.tsx`
  - Traces to: FR-IAM-001, route inventory routes 1-7

- [x] **Step 9.3** — Create (auth) route pages
  - File: `src/app/(auth)/login/page.tsx` (replaces existing)
  - File: `src/app/(auth)/register/page.tsx`
  - File: `src/app/(auth)/forgot-password/page.tsx`
  - File: `src/app/(auth)/callback/page.tsx`
  - File: `src/app/(auth)/layout.tsx`
  - Traces to: FR-IAM-001, route inventory routes 8-11

- [x] **Step 9.4** — Create (app) authenticated layout with shell chrome
  - File: `src/app/(app)/layout.tsx`
  - Implements: Auth session check with redirect
  - Implements: User profile fetch for nav (stale-while-revalidate 60s)
  - Implements: ShellLayout render
  - Traces to: business-logic-model.md Authenticated Shell Layout, BR-WSC-06

- [x] **Step 9.5** — Create all 51 authenticated route pages within (app)/
  - Career routes (20): dashboard, resumes (list/new/detail/edit/tailor), cover-letters (list/new/detail/edit), portfolios (list/new/detail/edit/publish), jobs (list/import/detail/edit/attachments)
  - Community routes (8): dashboard, feed, posts-new, posts-detail, members, members-detail, connections, notifications
  - Interview routes (7): dashboard, sessions-list, sessions-new, sessions-detail, sessions-live, reports-list, reports-detail
  - Workspace routes (6): dashboard, documents-list, documents-new, documents-detail, documents-edit, settings
  - Content routes (6): dashboard, feed, bookmarks, categories-detail, items-detail, recommended
  - Settings routes (4): dashboard, profile, account, integrations
  - Each page: minimal RSC/client stub that renders a placeholder until web-features implements the full feature component
  - Each page: loading.tsx co-located for streaming skeleton
  - Traces to: BR-WSC-12, FR-BAS-001 (62 route completeness)

### Phase 10: Root Layout + Config Updates

- [x] **Step 10.1** — Rewrite root layout.tsx with providers
  - File: `src/app/layout.tsx` (replace existing)
  - Implements: Font loading (Inter via next/font/google with display: swap)
  - Implements: Global CSS import
  - Implements: `<Providers>` wrapper (client boundary)
  - Removes: SessionProvider from next-auth (replaced by custom Cognito adapter)
  - Traces to: business-logic-model.md Root Layout

- [x] **Step 10.2** — Update next.config.ts with security headers and optimization
  - File: `next.config.ts` (replace existing)
  - Implements: Security headers (HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, X-DNS-Prefetch-Control)
  - Implements: `output: 'standalone'`
  - Implements: `optimizePackageImports` for @tanstack/react-query, zustand, ky
  - Implements: `removeConsole` for production (keep error/warn)
  - Traces to: BR-WSC-20, security-design.md section 5.1, performance-design.md section 5.2

- [x] **Step 10.3** — Update package.json with new dependencies
  - Adds: `jose`, `nanoid`, `ky`, `zod`, `zustand`, `@tanstack/react-query`
  - Removes: None (keep existing deps for backwards compat during transition)
  - Traces to: security-design.md section 9.2

- [x] **Step 10.4** — Create environment variable validation
  - File: `src/lib/env.ts`
  - Implements: Runtime validation of required env vars at startup
  - Implements: Type-safe access to environment configuration
  - Implements: Separation of server-only vs. NEXT_PUBLIC_ variables
  - Traces to: BR-WSC-19, domain-entities.md section 11

### Phase 11: API Routes

- [x] **Step 11.1** — Create API route handlers
  - File: `src/app/api/auth/[...nextauth]/route.ts` (update existing)
  - File: `src/app/api/revalidate/route.ts` (ISR on-demand revalidation with secret)
  - File: `src/app/api/csp-report/route.ts` (CSP violation reporting)
  - File: `src/app/api/health/route.ts` (liveness probe for App Runner)
  - Traces to: logical-components.md section 7.2, security-design.md section 5.3, performance-design.md section 4.2

### Phase 12: SSR Data Loaders (C9)

- [x] **Step 12.1** — Create server-side data loader infrastructure
  - File: `src/lib/data-loaders/types.ts` (SsrDataLoader<TParams, TData>, CacheStrategy, ServerSession)
  - File: `src/lib/data-loaders/get-server-session.ts` (reads session from cookie server-side)
  - File: `src/lib/data-loaders/loaders/resume-loaders.ts`
  - File: `src/lib/data-loaders/loaders/portfolio-loaders.ts`
  - File: `src/lib/data-loaders/loaders/interview-loaders.ts`
  - File: `src/lib/data-loaders/loaders/community-loaders.ts`
  - File: `src/lib/data-loaders/loaders/workspace-loaders.ts`
  - File: `src/lib/data-loaders/loaders/user-loaders.ts`
  - File: `src/lib/data-loaders/loaders/public-loaders.ts`
  - File: `src/lib/data-loaders/index.ts`
  - Implements: Cache strategy per route (NO_CACHE, REVALIDATE, STALE_WHILE_REVALIDATE)
  - Implements: Error fallback (NOT_FOUND, REDIRECT_LOGIN, THROW) per route
  - Traces to: BR-WSC-15, BR-WSC-22, domain-entities.md section 10

---

## Test Plan

### Phase T1: Port Interface and Utility Tests

- [x] **Test 1.1** — Result utility tests
  - File: `src/lib/utils/__tests__/result.test.ts`
  - Tests: ok() creation, err() creation, isOk/isErr checks, map/flatMap, unwrap behavior
  - Count: 10 tests

- [x] **Test 1.2** — Route registry completeness test
  - File: `src/__tests__/route-inventory.test.ts`
  - Tests: Exactly 62 routes in registry, each has requiresAuth boolean, each has valid routeGroup enum, each has valid domain, symmetric difference with filesystem is 0
  - Count: 12 tests
  - Traces to: BR-WSC-12

### Phase T2: Middleware Tests

- [x] **Test 2.1** — Middleware auth gate tests
  - File: `src/__tests__/middleware.test.ts`
  - Tests: Unauthenticated request to protected route redirects to login with returnUrl, valid token passes through, expired token triggers refresh, failed refresh redirects, public routes pass without token, auth routes pass without token, security headers present on all responses, CSP header with nonce present, rate limit returns 429 after 100 requests, x-user-id header set on valid session
  - Count: 15 tests
  - Traces to: BR-WSC-06, BR-WSC-20

### Phase T3: Auth Adapter Tests

- [x] **Test 3.1** — CognitoAuthAdapter unit tests
  - File: `src/lib/auth/__tests__/cognito-adapter.test.ts`
  - Tests: getSession returns UiSession without tokens, getSession returns null when no token, signIn initiates Cognito flow, signOut clears all cookies and revokes refresh token, refreshTokens deduplicates concurrent calls (mutex), token lifecycle state transitions (all 5 states), proactive refresh fires at 120s threshold, onSessionChange fires on refresh success/failure, OAuth callback validates state parameter, callback with invalid state rejects without token exchange
  - Count: 15 tests
  - Traces to: BR-WSC-04, BR-WSC-07, BR-WSC-08, BR-WSC-09, BR-WSC-10, BR-WSC-11

- [x] **Test 3.2** — Token refresh mutex tests
  - File: `src/lib/auth/__tests__/token-refresh-mutex.test.ts`
  - Tests: Single refresh at a time, concurrent callers share same promise, mutex resets after completion, failed refresh propagates to waiters
  - Count: 10 tests

### Phase T4: Platform API Client Tests

- [x] **Test 4.1** — PlatformApiPortImpl unit tests
  - File: `src/lib/platform-api/__tests__/platform-api-client.test.ts`
  - Tests: query() validates response with zod schema, query() returns typed Result.ok on success, query() returns typed Result.err on validation failure, command() includes idempotency key, Authorization header injected from auth adapter, X-Correlation-ID header generated per request, retry fires on 500/502/503/504 for GET, no retry on POST/PUT/DELETE, 401 triggers token refresh then retry, 401 after refresh failure redirects to login, network error maps to NETWORK_ERROR ApiError, timeout maps to DEPENDENCY_TIMEOUT
  - Count: 15 tests
  - Traces to: BR-WSC-05, BR-WSC-08, BR-WSC-18

- [x] **Test 4.2** — Interceptor chain tests
  - File: `src/lib/platform-api/__tests__/interceptors.test.ts`
  - Tests: auth-header-injector attaches bearer token, correlation-id-injector generates UUID, idempotency-key-injector adds key for commands only, deadline-injector propagates timeout, error-normalizer maps all HTTP status codes to correct ApiError variants, rate-limit-handler respects Retry-After header
  - Count: 12 tests

### Phase T5: Router Adapter Tests

- [x] **Test 5.1** — NextRouterPortImpl tests
  - File: `src/lib/router/__tests__/next-router-adapter.test.ts`
  - Tests: currentLocation returns pathname/searchParams/hash, navigate calls router.push, navigate with replace calls router.replace, back calls router.back, forward calls router.forward, refresh calls router.refresh, prefetch calls router.prefetch, no additional methods leak beyond RouterPort interface
  - Count: 10 tests
  - Traces to: BR-WSC-03

### Phase T6: Shell Chrome Component Tests

- [x] **Test 6.1** — ShellNav component tests
  - File: `src/components/shell/__tests__/shell-nav.test.tsx`
  - Tests: Renders all 7 navigation items, highlights active item based on pathname, expands career sub-nav when career route active, collapses to 64px width when collapsed state, all interactive elements have data-testid, keyboard navigation (tab/enter) works, mobile: hidden on small screens (lg breakpoint)
  - Count: 12 tests

- [x] **Test 6.2** — ShellHeader component tests
  - File: `src/components/shell/__tests__/shell-header.test.tsx`
  - Tests: Renders breadcrumb, renders notification bell with count, renders profile menu trigger, all interactive elements have data-testid, notification badge shows 9+ for counts above 9
  - Count: 10 tests

- [x] **Test 6.3** — ShellMobileNav component tests
  - File: `src/components/shell/__tests__/shell-mobile-nav.test.tsx`
  - Tests: Renders 5 domain shortcuts, highlights active domain, all interactive elements have data-testid, visible only below lg breakpoint
  - Count: 10 tests

- [x] **Test 6.4** — ShellLayout integration test
  - File: `src/components/shell/__tests__/shell-layout.test.tsx`
  - Tests: Renders nav + header + main content slot, mobile toggle shows/hides nav, responsive behavior at breakpoints, sidebar toggle works
  - Count: 10 tests

### Phase T7: Error Boundary Tests

- [x] **Test 7.1** — Global error boundary tests
  - File: `src/app/__tests__/error.test.tsx`
  - Tests: Renders user-friendly message (not raw error), shows correlation ID, retry button calls reset(), home button navigates to /, no stack trace visible, no PII in rendered output, calls reportObservabilityEvent server action
  - Count: 12 tests
  - Traces to: BR-WSC-16, BR-WSC-17

- [x] **Test 7.2** — Error boundary wrapper tests
  - File: `src/components/error/__tests__/error-boundary-wrapper.test.tsx`
  - Tests: Catches child errors, renders correct fallback type (FULL_PAGE vs INLINE_CARD), does not catch errors from siblings, nested boundaries contain errors at correct level
  - Count: 10 tests

### Phase T8: Observability Tests

- [x] **Test 8.1** — PII sanitizer tests
  - File: `src/lib/observability/__tests__/sanitizer.test.ts`
  - Tests: Strips email patterns, strips phone patterns, strips JWT patterns, strips API key patterns, truncates to 500 chars, handles empty string, handles null/undefined input, does not strip non-PII text
  - Count: 12 tests
  - Traces to: BR-WSC-17

- [x] **Test 8.2** — Observability bridge tests
  - File: `src/lib/observability/__tests__/report-event.test.ts`
  - Tests: Emits structured JSON to stdout, includes required fields (timestamp, event, correlationId), sanitizes all string fields before emission, handles timeout gracefully (fire-and-forget)
  - Count: 10 tests

### Phase T9: Provider Layer Tests

- [x] **Test 9.1** — Providers integration tests
  - File: `src/app/__tests__/providers.test.tsx`
  - Tests: All 5 port hooks return non-null when wrapped in Providers, hooks throw meaningful error when used outside Providers, port instances are memoized (referential equality across re-renders), test provider wrapper allows mocking all ports
  - Count: 12 tests
  - Traces to: BR-WSC-02

### Phase T10: Security Rule Verification Tests

- [x] **Test 10.1** — Security boundary tests
  - File: `src/__tests__/security-boundaries.test.ts`
  - Tests: No token fields in UiSession type (compile-time), no Cognito SDK imports outside cognito-adapter (grep), no raw fetch in web-features (grep), no NEXT_PUBLIC_ prefix on sensitive vars (grep), no database driver in package.json dependencies
  - Count: 10 tests
  - Traces to: BR-WSC-04, BR-WSC-05, BR-WSC-19, BR-WSC-24, BR-WSC-25

### Phase T11: Data Loader Tests

- [x] **Test 11.1** — SSR data loader tests
  - File: `src/lib/data-loaders/__tests__/loaders.test.ts`
  - Tests: Each loader uses server-side port (not client context), each loader validates response with zod, NOT_FOUND fallback returns notFound(), REDIRECT_LOGIN fallback redirects, cache config matches specification per route, auth header attached from server session
  - Count: 12 tests
  - Traces to: BR-WSC-15, BR-WSC-22

### Phase T12: Zustand Store Tests

- [x] **Test 12.1** — Shell chrome store tests
  - File: `src/lib/stores/__tests__/shell-chrome-store.test.ts`
  - Tests: Initial state matches defaults, TOGGLE_NAV toggles navCollapsed, TOGGLE_SIDEBAR toggles sidebarOpen, TOGGLE_MOBILE_MENU toggles mobileMenuOpen, SET_DOMAIN updates currentDomain, SET_BREADCRUMB updates breadcrumb array, UPDATE_NOTIFICATION_COUNT updates count, state persistence across re-renders
  - Count: 10 tests

---

## Dependency Installation Summary

| Package | Version | Purpose | Component |
|---|---|---|---|
| `jose` | ^6.x | JWT verification, JWKS cache | C1 EdgeMiddleware |
| `nanoid` | ^5.x | CSP nonce generation | C1 EdgeMiddleware |
| `ky` | ^1.x | HTTP client with interceptors | C5 PlatformApiClient |
| `zod` | ^3.x | Input/response validation | C5, C9 |
| `zustand` | ^5.x | UI state management | C14 StateStores |
| `@tanstack/react-query` | ^5.x | Server state cache | C13 QueryLayer |

---

## Vitest Configuration

The existing `vitest.config.ts` is already correctly configured with:
- jsdom environment
- @vitejs/plugin-react
- vitest.setup.ts with @testing-library/jest-dom
- Coverage via v8 provider
- Path alias `@/` -> `src/`
- `--passWithNoTests` in package.json script

No changes needed to vitest configuration.

---

## File Cleanup (after implementation)

- Remove: `src/lib/api.ts` (replaced by platform-api-client + data-loaders)
- Remove: `src/lib/auth.ts` (replaced by auth/ directory)
- Remove: `src/components/sidebar.tsx` (replaced by shell/shell-nav.tsx)
- Remove: `src/components/notification-bell.tsx` (absorbed into shell-header.tsx)
- Remove: `src/components/profile-card.tsx` (moved to web-features per UoW-13)
- Remove: `src/app/(dashboard)/` (replaced by (app)/ route group)
- Remove: `src/app/profile/page.tsx` (moved to settings/profile in new structure)

---

## Execution Order

1. Phase 1 (Ports + Types) — no dependencies
2. Phase 2 (Auth) — depends on Phase 1
3. Phase 3 (Platform API) — depends on Phase 1 + 2
4. Phase 4 (Router + Stores) — depends on Phase 1
5. Phase 5 (Providers) — depends on Phase 1-4
6. Phase 6 (Shell Chrome) — depends on Phase 4-5
7. Phase 7 (Error Boundaries) — depends on Phase 8
8. Phase 8 (Observability) — depends on Phase 1
9. Phase 9 (Routes) — depends on Phase 5-7
10. Phase 10 (Root Layout + Config) — depends on Phase 5
11. Phase 11 (API Routes) — depends on Phase 2
12. Phase 12 (Data Loaders) — depends on Phase 3

Tests execute after their corresponding implementation phase.

---

## Total Scope

- Implementation steps: 31
- Test steps: 18
- Estimated test count: ~195 tests total
- Files created/modified: ~100+
- Coverage target: 80%+ line coverage across all new code
