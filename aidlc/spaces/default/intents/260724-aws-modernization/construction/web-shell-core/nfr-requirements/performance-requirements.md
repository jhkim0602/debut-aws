# Performance Requirements — web-shell-core

## Upstream Coverage

| Upstream Artifact | Section | Traced Elements |
|---|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` §NFR-PERF-001 | 100 concurrent web sessions; 5 min ramp + 30 min steady state |
| Requirements | `inception/requirements-analysis/requirements.md` §NFR-PERF-002 | p95 non-streaming API < 500ms; system 5xx < 1%; data loss 0 |
| Requirements | `inception/requirements-analysis/requirements.md` §NFR-PERF-003 | Core Web Vitals p75 "good" for protected web journeys (Chromium, synthetic, fixed conditions) |
| Requirements | `inception/requirements-analysis/requirements.md` §NFR-PERF-005 | External dependency latency separated from internal processing; timeout/retry exposed to user |
| Requirements | `inception/requirements-analysis/requirements.md` §NFR-REL-001 | 99.5% availability over 30-day window |
| Requirements | `inception/requirements-analysis/requirements.md` §NFR-MNT-005 | Stable error codes, envelopes, correlation IDs; no silent catch |
| Functional Design | `construction/web-shell-core/functional-design/domain-entities.md` §9 | PlatformApiPortImpl: timeout 30s, retry limit 3, backoff 1s-10s |
| Functional Design | `construction/web-shell-core/functional-design/domain-entities.md` §7 | Middleware rate limit: 100 req/min per IP |
| Tech Stack | `construction/web-shell-core/nfr-requirements/tech-stack-decisions.md` §2.1 | Next.js 15 App Router, RSC, standalone output, < 100KB shell bundle target |
| Tech Stack | `construction/web-shell-core/nfr-requirements/tech-stack-decisions.md` §3.2 | Cache strategy: CDN 1yr static, ISR 300s portfolio, SWR 60s profile, JWKS 24h, TanStack default 5min staleTime |

---

## 1. Latency Budgets

### 1.1 Page Load and Navigation

| Operation | P50 | P95 | P99 | Measurement Point | Trace |
|---|---|---|---|---|---|
| Initial page load (RSC, cold) — authenticated route | <= 800ms | <= 1500ms | <= 2500ms | Time to First Byte (TTFB) measured at browser | NFR-PERF-003 |
| Initial page load (RSC, warm) — authenticated route | <= 300ms | <= 500ms | <= 800ms | TTFB with Next.js fetch cache warm | NFR-PERF-003 |
| Client-side route transition (prefetched) | <= 100ms | <= 200ms | <= 400ms | Route change to meaningful paint (measured via Performance.mark) | NFR-PERF-003 |
| Client-side route transition (non-prefetched) | <= 300ms | <= 500ms | <= 800ms | Route change to meaningful paint | NFR-PERF-003 |
| Public static page (RSC_STATIC via CDN) | <= 50ms | <= 150ms | <= 300ms | TTFB at CloudFront edge | NFR-PERF-003 |
| Public portfolio page (ISR via CDN, cache hit) | <= 80ms | <= 200ms | <= 400ms | TTFB at CloudFront edge | NFR-PERF-003 |

**Pass criterion**: Under NFR-PERF-001 load (100 concurrent sessions, 30 min steady state), sampled synthetic journeys achieve the P95 targets above. Measurement uses Playwright `performance.timing` and custom marks in a fixed Chromium version.

**Fail criterion**: P95 of any operation category exceeds its target during steady-state load test window.

### 1.2 Core Web Vitals (Client-Side)

| Metric | p75 Target | Measurement Conditions | Trace |
|---|---|---|---|
| Largest Contentful Paint (LCP) | <= 2.5s | Fixed Chromium, synthetic user, desktop viewport (1280x800), 4G throttled network | NFR-PERF-003 |
| Interaction to Next Paint (INP) | <= 200ms | Same conditions; interactions: nav click, form submit, modal open | NFR-PERF-003 |
| Cumulative Layout Shift (CLS) | <= 0.1 | Same conditions; full page lifecycle including lazy images/fonts | NFR-PERF-003 |

**Pass criterion**: 3+ consecutive measurement runs yield p75 values within the "good" threshold. Conditions, Chromium version, and network profile are fixed at M1 baseline and reused for all subsequent comparisons.

**Fail criterion**: Any CWV metric at p75 exceeds the "good" threshold in the standard measurement run.

### 1.3 API Communication (Shell to Platform-API)

| Operation Type | P50 | P95 | P99 | Timeout | Trace |
|---|---|---|---|---|---|
| PlatformApiPort.query (GET) — list endpoints | <= 80ms | <= 250ms | <= 500ms | 30,000ms | NFR-PERF-002 |
| PlatformApiPort.query (GET) — detail endpoints | <= 50ms | <= 150ms | <= 300ms | 30,000ms | NFR-PERF-002 |
| PlatformApiPort.command (POST/PUT/PATCH/DELETE) | <= 100ms | <= 300ms | <= 500ms | 30,000ms | NFR-PERF-002 |
| Auth token refresh (Cognito REFRESH_TOKEN_AUTH) | <= 150ms | <= 400ms | <= 800ms | 5,000ms | NFR-PERF-005 |
| JWKS fetch (cold cache) | <= 100ms | <= 300ms | <= 600ms | 5,000ms | NFR-PERF-005 |

**Note**: These are the shell-internal overhead targets (time from shell request initiation to response receipt). The upstream NFR-PERF-002 p95 < 500ms budget applies end-to-end including platform-api processing. The shell's contribution to that budget must not exceed 50ms overhead (serialization, interceptors, retry decision).

**Pass criterion**: During load test, the shell-internal API communication overhead (measured as total response time minus platform-api server processing time from X-Server-Timing header) remains under 50ms at P95.

**Fail criterion**: Shell overhead exceeds 50ms at P95, consuming more than 10% of the 500ms end-to-end budget.

### 1.4 Authentication Operations

| Operation | P50 | P95 | P99 | Trace |
|---|---|---|---|---|
| Middleware JWT verification (cached JWKS) | <= 2ms | <= 5ms | <= 10ms | NFR-PERF-002 |
| Session cookie decryption (next-auth) | <= 3ms | <= 8ms | <= 15ms | NFR-PERF-002 |
| Full auth callback (code exchange + session creation) | <= 500ms | <= 1000ms | <= 2000ms | NFR-PERF-005 |
| Token refresh (proactive, within 120s window) | <= 150ms | <= 400ms | <= 800ms | NFR-PERF-005 |
| Sign-out (Cognito revoke + cookie clear) | <= 200ms | <= 500ms | <= 1000ms | NFR-PERF-005 |

**Pass criterion**: Middleware processing adds no more than 10ms at P95 to any request path. Token refresh completes transparently without user-perceived delay (< 400ms P95) and without duplicate API failures.

**Fail criterion**: Auth middleware adds > 10ms at P95. Token refresh causes visible page stall or API error visible to the user.

---

## 2. Throughput Targets

### 2.1 Concurrent Users and Sessions

| Metric | Mandatory Target | Stretch Target | Trace |
|---|---|---|---|
| Concurrent authenticated web sessions | 100 | 500 (capacity model only; not a pass/fail gate) | NFR-PERF-001, NFR-PERF-004 |
| Requests per second (mixed read/write, steady state) | >= 200 RPS sustained | >= 1000 RPS burst (5s) | NFR-PERF-001 |
| Concurrent SSR renders (RSC) | >= 50 parallel | >= 100 parallel | NFR-PERF-001 |
| WebSocket connections (interview + workspace, shell proxy/initiation) | 30 concurrent (10 interview + 20 workspace) | n/a (connections held by backend services) | NFR-PERF-001 |

**Pass criterion**: Load test with 100 concurrent sessions, approved journey mix, 30 min steady state sustains >= 200 RPS with error rate < 1% and no data loss.

**Fail criterion**: Error rate exceeds 1%, any request timeout causes data loss, or throughput degrades below 200 RPS during steady state.

### 2.2 Rate Limiting

| Dimension | Limit | Window | Action on Breach | Trace |
|---|---|---|---|---|
| Per IP (unauthenticated) | 100 requests | 60 seconds | 429 Too Many Requests with Retry-After header | NFR-PERF-001 (resource protection) |
| Per session (authenticated) | 300 requests | 60 seconds | 429 with Retry-After; logged as abuse signal | NFR-PERF-001 |
| Auth endpoints (/auth/*, /api/auth/*) | 10 requests | 60 seconds per IP | 429; exponential backoff before retry | NFR-SEC-001 |

**Pass criterion**: Legitimate user traffic under 100 concurrent sessions never triggers rate limits. Synthetic abuse traffic is correctly throttled with proper 429 + Retry-After.

**Fail criterion**: Legitimate users receive 429 errors during normal operation. Abuse traffic bypasses rate limits.

---

## 3. Caching Requirements

### 3.1 CDN Cache (CloudFront)

| Content | Cache Behavior | TTL | Invalidation | Trace |
|---|---|---|---|---|
| `/_next/static/*` (JS/CSS/fonts) | Immutable | 365 days (31,536,000s) | New deployment produces new content hashes; no explicit invalidation needed | NFR-PERF-003 (LCP) |
| `/static/*` (portfolio tech logos, images) | Long-lived | 30 days (2,592,000s) | Manual invalidation via CloudFront API if asset updated | NFR-PERF-003 |
| `/p/[handle]/[slug]` (public portfolio ISR) | Stale-while-revalidate | 300s (5 min) TTL; background revalidation on stale hit | On-demand revalidation via platform-api webhook on portfolio publish/unpublish | NFR-PERF-003 |
| `/_next/image/*` (optimized images) | Cache with validation | 60 days | Content-hash in URL; new optimization produces new path | NFR-PERF-003 |
| Dynamic routes (authenticated) | No CDN cache | 0 (private, no-store) | n/a — all requests go to origin | NFR-SEC (auth data) |

**Pass criterion**: CDN cache hit ratio >= 85% for static assets. ISR pages serve stale content within 300s TTL without origin hit. No authenticated data appears in CDN cache.

**Fail criterion**: Authenticated responses cached at CDN edge. CDN cache hit ratio for static assets below 70%. Stale portfolio visible > 10 minutes after publish.

### 3.2 Server-Side Cache (Next.js)

| Data | Cache Type | TTL | Invalidation Mechanism | Trace |
|---|---|---|---|---|
| JWKS public keys | In-memory Map | 24 hours (86,400,000ms) | Force refresh on JWT signature verification failure | NFR-PERF-002 (middleware speed) |
| User profile (shell layout) | Next.js fetch cache | 60s stale-while-revalidate | `revalidateTag('user-profile')` triggered by profile update mutation | NFR-PERF-003 |
| Route metadata (SEO) | Next.js fetch cache | 300s revalidate | Deployment clears cache | NFR-PERF-003 |
| Public portfolio detail | ISR with revalidate(300) | 300s | On-demand `revalidatePath('/p/[handle]/[slug]')` | NFR-PERF-003 |
| Interview session detail | No cache (NO_CACHE) | 0 | n/a — always fresh | Data correctness |
| Workspace document | No cache (NO_CACHE) | 0 | n/a — real-time data | Data correctness |

**Pass criterion**: Cached data serves within its TTL. Mutations trigger invalidation and subsequent request returns fresh data within 1 request cycle. No unbounded caches exist.

**Fail criterion**: User sees stale data after their own mutation for more than 1 subsequent request. Cache grows unbounded. JWKS cache causes auth failure when keys rotate.

### 3.3 Client-Side Cache (@tanstack/query)

| Query Type | staleTime | gcTime | Refetch Strategy | Trace |
|---|---|---|---|---|
| List queries (resumes, jobs, posts) | 30s | 5 min | Refetch on window focus + mount | NFR-PERF-003 (INP) |
| Detail queries (single resource) | 60s | 10 min | Refetch on window focus | NFR-PERF-003 |
| User session/profile | 5 min | 30 min | Refetch on auth event only | NFR-PERF-002 |
| Notification count | 15s | 2 min | Polling every 30s when tab visible | UX freshness |
| Static reference data (categories, config) | 30 min | 60 min | Refetch on mount only | NFR-PERF-003 |

**Pass criterion**: Mutations optimistically update the cache and trigger background revalidation. Navigation between previously visited pages uses cached data (no loading spinner for stale-acceptable data). Memory usage from cache does not exceed 50MB per tab.

**Fail criterion**: Every navigation triggers a full re-fetch showing loading state. Optimistic update fails to revert on server error. Cache memory grows unbounded causing tab crash.

---

## 4. Resource Bounds

### 4.1 Client-Side (Browser)

| Resource | Budget | Measurement | Trace |
|---|---|---|---|
| Shell JS bundle (initial) | <= 100KB gzipped | `next build` output; `_next/static/chunks/` main bundle | NFR-PERF-003 (LCP, FCP) |
| Total JS transferred (initial page) | <= 200KB gzipped | Network tab total JS for cold authenticated route load | NFR-PERF-003 |
| Shell CSS (critical) | <= 15KB gzipped | Inlined critical CSS from Tailwind JIT | NFR-PERF-003 (CLS) |
| DOM nodes (shell chrome only) | <= 500 nodes | Shell layout without feature content (nav + header + sidebar skeleton) | NFR-PERF-003 (INP) |
| Memory (tab, idle) | <= 80MB | Chrome DevTools heap snapshot after initial render, idle 30s | Stability |
| Memory (tab, active use 30 min) | <= 200MB | Heap snapshot after 30 min active navigation across domains | Stability |
| Long tasks (main thread > 50ms) | 0 during idle; <= 2 during route transition | Performance Observer LongTask entries | NFR-PERF-003 (INP) |

**Pass criterion**: Build output respects bundle budgets (CI gate on `next build` sizes). Runtime memory stays within bounds during 30 min active session. No long tasks during idle.

**Fail criterion**: Shell bundle exceeds 100KB gzip. Memory leak causes tab to exceed 200MB within 30 min. Long tasks block input during idle.

### 4.2 Server-Side (App Runner / ECS Fargate)

| Resource | Minimum | Maximum | Auto-Scale Trigger | Trace |
|---|---|---|---|---|
| vCPU per instance | 0.5 vCPU | 2 vCPU | Scale up at 70% CPU sustained 60s | NFR-PERF-001 |
| Memory per instance | 1 GB | 4 GB | Scale up at 80% memory sustained 60s | NFR-PERF-001 |
| Instances (min) | 2 (multi-AZ) | n/a | n/a | NFR-REL-001 (availability) |
| Instances (max) | n/a | 10 | Cost alarm at 6 instances sustained 10 min | NFR-PERF-001, cost control |
| Instance startup time | n/a | <= 30s (to healthy) | Health check passes within 30s of container start | NFR-REL-001 |
| Graceful shutdown | n/a | 30s drain period | SIGTERM handler completes in-flight requests | NFR-REL-001 |

**Pass criterion**: Under 100 concurrent sessions (NFR-PERF-001 load), the service operates on 2-4 instances without CPU or memory alarms. New instances reach healthy state within 30s. Scale-up responds within 90s of trigger condition.

**Fail criterion**: Service requires > 6 instances for 100 concurrent sessions. Instance startup exceeds 30s. OOM kills occur during normal load.

### 4.3 Connection Limits

| Connection | Pool Size / Limit | Timeout | Trace |
|---|---|---|---|
| Outbound HTTP to platform-api (per instance) | Max 50 concurrent (Node.js agent) | 30s per request | NFR-PERF-002 |
| Outbound HTTPS to Cognito (per instance) | Max 10 concurrent | 5s per request | NFR-PERF-005 |
| Outbound HTTPS to JWKS endpoint | Max 2 concurrent (deduplicated) | 5s per request | NFR-PERF-005 |
| Inbound HTTP connections (per instance) | Max 1000 (App Runner / ALB default) | 120s keep-alive | NFR-PERF-001 |

**Pass criterion**: Under load, outbound connections to platform-api do not exceed pool limit (queuing instead of rejection). Cognito connection pool is never exhausted during normal auth flows.

**Fail criterion**: Connection pool exhaustion causes request failures. ECONNRESET or socket hang-up errors during normal load.

---

## 5. Async Processing Requirements

### 5.1 Background Operations (Client-Side)

| Operation | Trigger | Max Duration | Failure Handling | Trace |
|---|---|---|---|---|
| Proactive token refresh | idToken expiry within 120s threshold | 5s timeout | Retry once after 1s; on second failure transition to EXPIRED state and redirect to login | NFR-PERF-005, FR-IAM-005 |
| Route prefetch | Link hover or viewport entry | 3s timeout | Silently abandon; full load on navigation | NFR-PERF-003 |
| Error report (server action) | Error boundary catch | 5s timeout | Fire-and-forget; never block user recovery | NFR-MNT-005 |
| @tanstack/query background refetch | staleTime expiry + trigger condition | 30s (inherits PlatformApiPort timeout) | Show stale data; display refresh-failed toast after 3 consecutive failures | NFR-PERF-003 |
| Service Worker cache update (static assets) | New deployment detected | 60s | Prompt user to reload; do not force | NFR-PERF-003 |

**Pass criterion**: Background operations never block the main thread for more than 50ms. Token refresh completes transparently without user-visible delay in 95% of cases. Failed background operations degrade gracefully without data loss.

**Fail criterion**: Token refresh blocks API calls for > 400ms. Background refetch failure causes blank page. Error reporting delays user recovery action.

### 5.2 Background Operations (Server-Side)

| Operation | Trigger | Max Duration | Failure Handling | Trace |
|---|---|---|---|---|
| ISR page regeneration | Stale request + revalidation period elapsed | 10s (next.config revalidate timeout) | Serve stale; log regeneration failure; retry on next request | NFR-PERF-003 |
| On-demand revalidation (webhook) | Platform-api portfolio publish event | 5s | Return 200 to webhook; log failure; page stays stale until next periodic revalidation | NFR-PERF-003 |
| Observability event flush | Batch every 5s or 100 events | 3s timeout | Drop batch on timeout; log locally; never block request processing | NFR-MNT-005 |
| Health check response | Load balancer probe every 10s | 500ms | Fail open (return 503 if unhealthy); trigger instance replacement | NFR-REL-001 |

**Pass criterion**: ISR regeneration never blocks user-facing responses. Webhook revalidation acknowledges within 1s. Observability flush never contributes to request latency.

**Fail criterion**: ISR regeneration blocks concurrent requests. Webhook timeout causes platform-api retry storm. Observability flush adds measurable latency to user requests.

### 5.3 Concurrency Controls

| Concern | Mechanism | Limit | Trace |
|---|---|---|---|
| Token refresh deduplication | Mutex/lock per session; concurrent callers await same promise | 1 in-flight refresh per session | BR-WSC-08 |
| API request deduplication | @tanstack/query structural sharing + request keys | 1 in-flight per unique query key | NFR-PERF-002 |
| SSR render concurrency | Node.js event loop + App Runner concurrency | Limited by instance vCPU; degrade gracefully via 503 at saturation | NFR-PERF-001 |
| Prefetch concurrency | Browser-native (6 connections per origin) | No shell-level limit beyond browser default | NFR-PERF-003 |

**Pass criterion**: Token refresh mutex prevents multiple Cognito calls for same session. @tanstack/query deduplicates identical in-flight requests. Server responds with 503 (not crash) when saturated.

**Fail criterion**: Multiple concurrent token refresh calls to Cognito for same session. Duplicate API requests reach platform-api for same query. Server crashes (OOM/unhandled rejection) under saturation.

---

## 6. Performance Monitoring and Alerting

### 6.1 Key Performance Indicators (KPIs)

| KPI | Threshold (Warn) | Threshold (Critical) | Data Source | Trace |
|---|---|---|---|---|
| P95 TTFB (authenticated routes) | > 800ms | > 1500ms | CloudWatch custom metric via shell observability event | NFR-PERF-002 |
| P95 client route transition | > 300ms | > 500ms | Client-side Performance Observer, reported via server action | NFR-PERF-003 |
| Error boundary trigger rate | > 1/min sustained 5 min | > 5/min sustained 2 min | CloudWatch metric from `shell.error_boundary` event | NFR-MNT-005 |
| Token refresh failure rate | > 2% of refresh attempts in 5 min | > 10% in 5 min | CloudWatch metric from `shell.api_401` event | NFR-REL-001 |
| 5xx response rate | > 0.5% in 5 min | > 1% in 5 min | ALB/App Runner access logs | NFR-PERF-002 |
| Instance CPU sustained | > 70% for 3 min | > 90% for 1 min | CloudWatch ECS/App Runner metrics | NFR-PERF-001 |
| Client JS bundle size (build) | > 90KB gzip | > 100KB gzip | CI build step output | NFR-PERF-003 |

**Pass criterion**: During steady-state operation, no CRITICAL alert fires for more than 5 minutes. WARN alerts trigger investigation within 1 hour.

**Fail criterion**: CRITICAL alert sustained without auto-remediation (scale-up, restart) or operator response within SLA.

---

## Review

All performance requirements trace to upstream NFR-PERF-001 through NFR-PERF-005, NFR-REL-001, and NFR-MNT-005. Each requirement has explicit numerical targets, measurement methodology, and pass/fail criteria. The requirements are specific to the web-shell-core unit's role as a stateless presentation layer: it owns client-side rendering performance, auth middleware latency, and shell overhead on API communication, while delegating backend processing and data latency to platform-api.

**Verdict**: READY
