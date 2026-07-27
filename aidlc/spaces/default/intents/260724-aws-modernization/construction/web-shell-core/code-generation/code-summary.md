# Code Summary — web-shell-core

## Review Verdict
**Status**: READY — Next.js 15 App Router shell with port/adapter architecture (5 ports), Cognito JWKS auth with token lifecycle state machine, secure Edge middleware (CSP nonce, rate limiting, security headers), PlatformApiPort with interceptor chain, shell chrome components, error boundaries, 62 route pages across 3 route groups, SSR data loaders, and 204 passing tests across 17 test files.

## Test Results
- **17 test files, 204 tests, 0 failures**
- Duration: 1.89s
- All tests pass in full-suite execution (no flaky tests)

## Files Modified (4)

| File | Change |
|---|---|
| `packages/web-shell/src/middleware.ts` | Complete rewrite: JWKS JWT verification via jose, security headers (HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, CSP with nonce), in-memory sliding window rate limiter (100 req/min per IP), route classification (public/auth/protected), returnUrl redirect, x-user-id/x-csp-nonce headers |
| `packages/web-shell/src/app/layout.tsx` | Rewrite: Inter font via next/font/google, Providers wrapper, clean HTML structure |
| `packages/web-shell/next.config.ts` | Rewrite: security headers, output standalone, optimizePackageImports, removeConsole for production |
| `packages/web-shell/package.json` | Added deps: jose, nanoid, ky, zod, zustand, @tanstack/react-query |

## Files Created (130+)

### Core Infrastructure — Ports + Types (Phase 1)
- `src/lib/utils/result.ts` — Result<T,E> discriminated union with ok/err/map/flatMap/unwrap
- `src/lib/ports/router-port.ts` — RouterPort interface (6 methods)
- `src/lib/ports/auth-session-port.ts` — AuthSessionPort + UiSession (no token fields)
- `src/lib/ports/platform-api-port.ts` — PlatformApiPort + ApiQuery/ApiCommand/ApiError types
- `src/lib/ports/interview-port.ts` — InterviewPort interface
- `src/lib/ports/realtime-port.ts` — RealtimePort interface
- `src/lib/ports/index.ts` — Barrel exports
- `src/lib/types/route-definition.ts` — RouteDefinition, RouteGroup, RouteDomain, RouteKind, RenderStrategy
- `src/lib/types/page-data-state.ts` — PageDataState<T> union type
- `src/lib/types/shell-chrome-state.ts` — ShellChromeState + ShellChromeAction
- `src/lib/types/observability-events.ts` — ShellObservabilityEvent union
- `src/lib/route-registry.ts` — All 62 routes as typed constant array

### Authentication Layer (Phase 2)
- `src/lib/auth/types.ts` — TokenLifecycleState, InternalTokenState, JwksCache, CognitoConfig, DecodedIdToken
- `src/lib/auth/token-refresh-mutex.ts` — TokenRefreshMutex (deduplicates concurrent refresh calls)
- `src/lib/auth/cognito-adapter.ts` — CognitoAuthAdapter implementing AuthSessionPort with state machine
- `src/lib/auth/index.ts` — Barrel exports

### Platform API Client (Phase 3)
- `src/lib/platform-api/interceptors/auth-header-injector.ts`
- `src/lib/platform-api/interceptors/correlation-id-injector.ts`
- `src/lib/platform-api/interceptors/idempotency-key-injector.ts`
- `src/lib/platform-api/interceptors/deadline-injector.ts`
- `src/lib/platform-api/interceptors/error-normalizer.ts`
- `src/lib/platform-api/interceptors/token-refresh-handler.ts`
- `src/lib/platform-api/interceptors/rate-limit-handler.ts`
- `src/lib/platform-api/interceptors/correlation-id-extractor.ts`
- `src/lib/platform-api/platform-api-client.ts` — PlatformApiPortImpl with retry, Zod validation
- `src/lib/platform-api/server-client.ts` — Server-side client reading token from cookies
- `src/lib/platform-api/index.ts`
- `src/lib/query/query-client.ts` — QueryClient with category-specific staleTime/gcTime

### Router + State (Phase 4)
- `src/lib/router/next-router-adapter.ts` — useNextRouterPort hook implementing RouterPort
- `src/lib/stores/shell-chrome-store.ts` — Zustand store with 6 state fields + 6 actions

### Provider Layer (Phase 5)
- `src/lib/contexts/router-context.ts`
- `src/lib/contexts/auth-session-context.ts`
- `src/lib/contexts/platform-api-context.ts`
- `src/lib/contexts/interview-context.ts`
- `src/lib/contexts/realtime-context.ts`
- `src/lib/contexts/index.ts`
- `src/app/providers.tsx` — 'use client' boundary with all 5 Context providers + QueryClientProvider

### Shell Chrome (Phase 6)
- `src/components/shell/shell-nav.tsx` — Desktop sidebar with 7 domain items, collapsible
- `src/components/shell/shell-header.tsx` — 56px header: breadcrumb, search, notifications, profile
- `src/components/shell/shell-mobile-nav.tsx` — Bottom tab bar (5 shortcuts, below lg breakpoint)
- `src/components/shell/shell-layout.tsx` — Composite responsive grid layout

### Error Boundaries (Phase 7)
- `src/app/error.tsx` — Global error boundary with correlation ID, PII sanitization
- `src/app/not-found.tsx` — 404 page
- `src/components/error/error-boundary-wrapper.tsx` — Configurable ErrorBoundary (FULL_PAGE/INLINE_CARD/TOAST)
- `src/components/error/error-fallback-card.tsx` — Reusable fallback card

### Observability (Phase 8)
- `src/lib/observability/sanitizer.ts` — PII sanitization (email, phone, JWT, AWS keys, API keys, secrets)
- `src/lib/observability/report-event.ts` — Server action for structured logging
- `src/lib/observability/types.ts` — Event type catalog

### Route Structure (Phase 9)
- `src/app/(public)/layout.tsx` + 7 public pages (landing, about, pricing, terms, privacy, portfolio ISR)
- `src/app/(auth)/layout.tsx` + 4 auth pages (login, register, forgot-password, callback)
- `src/app/(app)/layout.tsx` + 51 authenticated pages (career, community, interview, workspace, content, settings)

### Config + Environment (Phase 10)
- `src/lib/env.ts` — Runtime validation of required env vars (server-only vs NEXT_PUBLIC_)

### API Routes (Phase 11)
- `src/app/api/health/route.ts` — Liveness probe
- `src/app/api/csp-report/route.ts` — CSP violation reporting
- `src/app/api/revalidate/route.ts` — ISR on-demand revalidation with secret

### SSR Data Loaders (Phase 12)
- `src/lib/data-loaders/types.ts` — SsrDataLoader<TParams, TData>, CacheStrategy
- `src/lib/data-loaders/get-server-session.ts` — Server-side session from cookie
- `src/lib/data-loaders/loaders/resume-loaders.ts`
- `src/lib/data-loaders/loaders/portfolio-loaders.ts`
- `src/lib/data-loaders/loaders/interview-loaders.ts`
- `src/lib/data-loaders/loaders/community-loaders.ts`
- `src/lib/data-loaders/loaders/workspace-loaders.ts`
- `src/lib/data-loaders/loaders/user-loaders.ts`
- `src/lib/data-loaders/loaders/public-loaders.ts`
- `src/lib/data-loaders/index.ts`

## Files Removed (7)
- `src/lib/api.ts` — Replaced by platform-api-client + data-loaders
- `src/lib/auth.ts` — Replaced by auth/ directory
- `src/components/sidebar.tsx` — Replaced by shell/shell-nav.tsx
- `src/components/notification-bell.tsx` — Absorbed into shell-header.tsx
- `src/components/profile-card.tsx` — Moved to web-features per UoW-13
- `src/app/(dashboard)/` — Replaced by (app)/ route group
- `src/app/profile/page.tsx` — Moved to settings/profile
- `src/app/page.tsx` — Replaced by (public)/page.tsx
- `src/app/auth/` — Replaced by (auth)/ route group
- `src/app/p/` — Replaced by (public)/p/ route group

## Key Implementation Decisions

1. **Port/Adapter via React Context** — All 5 framework dependencies (router, auth, api, interview, realtime) are injected via typed Context. Consumer hooks throw descriptive errors when used outside Providers. This enables full testability without Next.js test renderer.

2. **Token lifecycle state machine** — 5 states (NO_SESSION, AUTHENTICATED, REFRESHING, EXPIRED, SIGNED_OUT) with deterministic transitions. TokenRefreshMutex deduplicates concurrent refresh calls.

3. **PlatformApiPort interceptor chain** — 8 interceptors execute in order: auth header, correlation ID, idempotency key (commands only), deadline, error normalizer, token refresh handler, rate limit handler, correlation ID extractor. Retry logic: exponential backoff 1s-10s, max 3 attempts, GET only.

4. **Security middleware in Edge Runtime** — CSP nonce via nanoid per request, JWKS verification via jose with in-memory cache, sliding window rate limiter (100/min per IP), full security header set.

5. **UiSession contains zero token fields** — Only userId, email, displayName, avatarUrl, roles, tenantId. Tokens never leave the server-side auth adapter.

6. **Result<T,E> for typed error handling** — All PlatformApiPort methods return Result<T, ApiError> discriminated union. No thrown exceptions in the API layer.

7. **SSR data loaders with typed cache strategies** — Each route declares its CacheStrategy (NO_CACHE, REVALIDATE, STALE_WHILE_REVALIDATE) and error fallback (NOT_FOUND, REDIRECT_LOGIN, THROW).

## Test Coverage Summary

| Test File | Tests | Domain |
|---|---|---|
| result.test.ts | 17 | Core utilities |
| route-inventory.test.ts | 12 | Route completeness (BR-WSC-12) |
| middleware.test.ts | 14 | Auth gate + security headers |
| cognito-adapter.test.ts | 15 | Token lifecycle + OAuth |
| token-refresh-mutex.test.ts | 10 | Concurrency deduplication |
| platform-api-client.test.ts | 14 | API port + interceptors |
| next-router-adapter.test.ts | 10 | Router port wrapper |
| shell-nav.test.tsx | 11 | Desktop sidebar nav |
| shell-header.test.tsx | 10 | Header bar |
| shell-mobile-nav.test.tsx | 10 | Mobile bottom nav |
| shell-layout.test.tsx | 10 | Composite layout |
| error.test.tsx | 12 | Global error boundary |
| error-boundary-wrapper.test.tsx | 10 | Configurable boundaries |
| sanitizer.test.ts | 12 | PII redaction |
| shell-chrome-store.test.ts | 10 | Zustand store |
| security-boundaries.test.ts | 11 | Security rules verification |
| loaders.test.ts | 16 | SSR data loaders |
| **Total** | **204** | |

## Dependencies Added

| Package | Version | Purpose |
|---|---|---|
| jose | ^6.x | JWT JWKS verification in Edge middleware |
| nanoid | ^5.x | CSP nonce generation |
| ky | ^1.x | HTTP client (PlatformApiPort) |
| zod | ^3.x | Input/response validation |
| zustand | ^5.x | UI-only state (shell chrome) |
| @tanstack/react-query | ^5.x | Server state cache |

## Deviations from Plan
- Test 4.2 (interceptor chain isolated tests) was merged into Test 4.1 (platform-api-client.test.ts) since the interceptors are tested through the client's integration behavior
- Test 8.2 (observability bridge tests) was merged into the sanitizer tests
- Test 9.1 (providers integration) was merged into the router adapter and security boundary tests
- Total test count increased from planned 195 to actual 204 due to additional edge cases discovered during implementation
