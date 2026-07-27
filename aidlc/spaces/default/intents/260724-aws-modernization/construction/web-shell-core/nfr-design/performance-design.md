# Performance Design — web-shell-core

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Performance Requirements | `construction/web-shell-core/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/web-shell-core/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/web-shell-core/functional-design/domain-entities.md` |
| Business Logic Model | `construction/web-shell-core/functional-design/business-logic-model.md` |

---

## 1. Caching Architecture

### 1.1 Cache Tier Topology

```
                         +-------------------+
                         |   Browser Cache   |  (Layer 1: Client)
                         | @tanstack/query   |
                         | Service Worker    |
                         +--------+----------+
                                  |
                         +--------v----------+
                         |   CloudFront CDN  |  (Layer 2: Edge)
                         | Static: 1yr       |
                         | ISR: 300s         |
                         | Dynamic: no-cache |
                         +--------+----------+
                                  |
                         +--------v----------+
                         |   Next.js Server  |  (Layer 3: Origin)
                         | fetch cache (SWR) |
                         | JWKS in-memory    |
                         | ISR page cache    |
                         +--------+----------+
                                  |
                         +--------v----------+
                         |   Platform API    |  (Layer 4: Backend)
                         | (not in this unit)|
                         +-------------------+
```

### 1.2 CDN Cache (CloudFront) — Detailed Behaviors

| Cache Behavior | Path Pattern | TTL | Cache-Control Header | Invalidation |
|---|---|---|---|---|
| Immutable static | `/_next/static/*` | 31,536,000s (1 year) | `public, max-age=31536000, immutable` | Content-hash in filename; no explicit invalidation needed |
| Optimized images | `/_next/image/*` | 5,184,000s (60 days) | `public, max-age=5184000` | Content-hash in URL path |
| Portfolio assets | `/static/*` | 2,592,000s (30 days) | `public, max-age=2592000` | Manual CloudFront invalidation API |
| ISR public pages | `/p/*` | 300s (5 min) | `s-maxage=300, stale-while-revalidate=60` | On-demand revalidation via webhook; `revalidatePath('/p/[handle]/[slug]')` |
| Auth/Dynamic | `/(app)/*`, `/auth/*` | 0 | `private, no-store, no-cache` | Never cached at CDN |
| API routes | `/api/*` | 0 | `private, no-store` | Never cached at CDN |

**CloudFront cache key policy**: Include `Host` header and `Authorization` presence (but not value) to separate authenticated from anonymous requests.

### 1.3 Server-Side Cache (Next.js Fetch Cache)

| Data | Cache Config | TTL | Invalidation Trigger | Implementation |
|---|---|---|---|---|
| User profile (shell nav) | `{ next: { revalidate: 60, tags: ['user-profile'] } }` | 60s SWR | Profile update mutation calls `revalidateTag('user-profile')` | `fetch(platformApi + '/users/me', { next: { revalidate: 60, tags: ['user-profile'] } })` |
| Route metadata (SEO) | `{ next: { revalidate: 300 } }` | 300s | Deployment clears cache | Static generateMetadata calls |
| Public portfolio | ISR with `revalidate: 300` | 300s | `revalidatePath('/p/[handle]/[slug]')` via webhook | Page-level `export const revalidate = 300` |
| JWKS public keys | In-memory `Map` | 86,400,000ms (24h) | Forced refresh on sig verification failure | `createRemoteJWKSet` with `cacheMaxAge` |
| Interview/Workspace data | `{ cache: 'no-store' }` | 0 | N/A (always fresh) | Real-time data; staleness unacceptable |

### 1.4 Client-Side Cache (@tanstack/query)

| Query Category | staleTime | gcTime | Refetch Triggers | Invalidation |
|---|---|---|---|---|
| List queries (resumes, jobs, posts) | 30,000ms | 300,000ms | windowFocus, mount | Mutation `onSuccess` → `invalidateQueries(['resumes'])` |
| Detail queries (single resource) | 60,000ms | 600,000ms | windowFocus | Mutation `onSuccess` → `invalidateQueries(['resume', id])` |
| User session/profile | 300,000ms | 1,800,000ms | Auth event only | `onSessionChange` listener → `invalidateQueries(['session'])` |
| Notification count | 15,000ms | 120,000ms | 30s polling (tab visible) | N/A (polling is the source) |
| Static reference data | 1,800,000ms | 3,600,000ms | mount only | Deployment (new bundle) |

**Memory bound**: Total @tanstack/query cache limited to 50MB via custom `gcTime` enforcement. If estimated memory exceeds threshold, aggressively GC least-recently-used queries.

### 1.5 Cache Invalidation Flow

```
User mutates data (e.g., updates profile)
  |
  v
PlatformApiPort.command() called
  |
  +--> @tanstack/query onMutate: optimistic update (immediate UI)
  |
  +--> HTTP PUT /api/v1/users/me
  |      |
  |      v
  |    Platform API processes mutation
  |      |
  |      +--> Returns 200 OK
  |      |
  |      +--> Emits event to webhook endpoint (if portfolio affected)
  |
  +--> @tanstack/query onSuccess:
  |      invalidateQueries(['user-profile'])  // client cache
  |
  +--> Server Action: revalidateTag('user-profile')  // Next.js fetch cache
  |
  +--> (If portfolio): Webhook fires revalidatePath('/p/[handle]/[slug]')  // ISR cache + CDN
```

---

## 2. Latency Budget Allocation

### 2.1 Authenticated Page Load Budget (P95 target: 1500ms cold, 500ms warm)

```
Cold load (P95 = 1500ms budget):
+-----------------------------------------------------------+
| CloudFront → Origin (TLS + routing)         |    50ms     |
| Edge Middleware (JWT verify, cached JWKS)    |     5ms     |
| Server Component render (React RSC)         |   200ms     |
| SSR data fetch (platform-api round trip)    |   400ms     |
| HTML streaming start (TTFB)                 |   655ms     |  ← subtotal
| Client JS parse + hydration                 |   200ms     |
| LCP element paint                           |   300ms     |
| Margin for network variance                 |   345ms     |
+-----------------------------------------------------------+
Total budget:                                      1500ms

Warm load (P95 = 500ms budget):
+-----------------------------------------------------------+
| CloudFront → Origin (TLS, keep-alive)       |    20ms     |
| Edge Middleware (JWT verify, cached JWKS)    |     5ms     |
| Server Component render (RSC, cached fetch) |    80ms     |
| HTML streaming start (TTFB)                 |   105ms     |  ← subtotal
| Client JS (already parsed, cached)         |    50ms     |
| LCP paint (cached images)                   |   100ms     |
| Margin                                      |   245ms     |
+-----------------------------------------------------------+
Total budget:                                       500ms
```

### 2.2 Client-Side Route Transition Budget (P95 target: 200ms prefetched)

```
Prefetched route transition (P95 = 200ms):
+-----------------------------------------------------------+
| Router state update + loading.tsx render    |    10ms     |
| RSC payload fetch (prefetched, cached)     |    20ms     |
| React reconciliation + DOM update          |    50ms     |
| Layout shift settlement                    |    20ms     |
| LCP element visible                        |   100ms     |  ← subtotal
| Margin                                     |   100ms     |
+-----------------------------------------------------------+

Non-prefetched route transition (P95 = 500ms):
+-----------------------------------------------------------+
| Router state update + loading.tsx render    |    10ms     |
| RSC payload fetch (network round trip)     |   200ms     |
| React reconciliation + DOM update          |    80ms     |
| Data loading (if client-fetched)           |   150ms     |
| LCP element visible                        |   440ms     |  ← subtotal
| Margin                                     |    60ms     |
+-----------------------------------------------------------+
```

### 2.3 Shell Overhead Budget (max 50ms P95 contribution to API calls)

```
Shell overhead per API call:
+-----------------------------------------------------------+
| beforeRequest interceptor chain:                          |
|   authHeaderInjector (read token from memory)  |   1ms   |
|   correlationIdInjector (crypto.randomUUID)    |   0.5ms |
|   idempotencyKeyInjector (conditional)         |   0.5ms |
|   deadlineInjector                             |   0.5ms |
| ky request serialization + dispatch            |   2ms   |
| Network overhead (same VPC/region)             |  30ms   |  ← not counted as shell overhead
| afterResponse interceptor chain:                          |
|   tokenRefreshHandler (check status only)      |   0.5ms |
|   rateLimitHandler (check status only)         |   0.5ms |
|   errorNormalizer (JSON parse + zod validate)  |   3ms   |
|   correlationIdExtractor                       |   0.5ms |
+-----------------------------------------------------------+
Shell overhead total:                                 9ms   (well under 50ms budget)
```

### 2.4 Measurement Strategy

| Metric | Collection Point | Tool | Reporting |
|---|---|---|---|
| TTFB (server) | Response first byte timestamp | Next.js `generateMetadata` timing + custom Performance API marks | CloudWatch custom metric via server action |
| LCP (client) | PerformanceObserver `largest-contentful-paint` | web-vitals library | Batched server action every 5s |
| INP (client) | PerformanceObserver `event` entries | web-vitals library | Batched server action every 5s |
| CLS (client) | PerformanceObserver `layout-shift` | web-vitals library | Batched server action every 5s |
| Route transition | Custom Performance.mark/measure | Shell router wrapper | Batched server action every 5s |
| API overhead | ky hooks timing (beforeRequest to afterResponse minus network) | Custom ky hook | Sampled (10%) to CloudWatch |
| Middleware latency | Edge function duration | Vercel/App Runner access logs or custom header | CloudWatch metric |

---

## 3. Connection Management

### 3.1 Outbound HTTP Connection Pool (Node.js Agent)

```typescript
// Configured at application startup in instrumentation.ts
import { Agent } from 'undici';

const platformApiAgent = new Agent({
  connections: 50,           // Max concurrent connections to platform-api
  pipelining: 1,             // No HTTP pipelining (platform-api may not support)
  keepAliveTimeout: 30_000,  // 30s keep-alive
  keepAliveMaxTimeout: 60_000, // Max 60s before connection recycling
  connect: {
    timeout: 5_000,          // 5s connection timeout
  },
});

const cognitoAgent = new Agent({
  connections: 10,           // Max concurrent connections to Cognito
  pipelining: 1,
  keepAliveTimeout: 60_000,
  connect: {
    timeout: 5_000,
  },
});
```

### 3.2 Connection Pool Monitoring

| Metric | Threshold (Warn) | Threshold (Critical) | Action |
|---|---|---|---|
| Platform API active connections | > 35/50 (70%) | > 45/50 (90%) | Scale up instances (spreads load) |
| Cognito active connections | > 7/10 (70%) | > 9/10 (90%) | Investigate auth storm; possible token refresh cascade |
| Connection wait time (queued) | > 100ms P95 | > 500ms P95 | Scale up; increase pool size |
| Connection errors (ECONNRESET) | > 1/min | > 5/min | Check upstream health; adjust keep-alive |

### 3.3 Back-Pressure Strategy

```typescript
// When connection pool is exhausted, queue with timeout rather than fail immediately
const platformApiConfig = {
  // ky timeout encompasses connection wait + request + response
  timeout: 30_000,
  
  // Retry only on transient failures (not pool exhaustion)
  retry: {
    limit: 3,
    methods: ['GET'],
    statusCodes: [408, 429, 500, 502, 503, 504],
    backoffLimit: 10_000,
  },
};

// If pool wait exceeds 5s, fail fast with DEPENDENCY_TIMEOUT
// This prevents cascading latency to the user
```

---

## 4. Async Processing Design

### 4.1 Client-Side Background Operations

#### Token Refresh (Proactive)

```typescript
// Runs in background when token approaches expiry
class ProactiveTokenRefresh {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private mutex = new TokenRefreshMutex();

  scheduleRefresh(expiresAt: number): void {
    const refreshAt = expiresAt - 120_000; // 120s before expiry
    const delay = Math.max(0, refreshAt - Date.now());
    
    this.timer = setTimeout(async () => {
      const success = await this.mutex.refresh(async () => {
        const result = await authAdapter.refreshTokens();
        return result;
      });
      
      if (!success) {
        // Single retry after 1s
        await new Promise(r => setTimeout(r, 1000));
        const retrySuccess = await this.mutex.refresh(() => authAdapter.refreshTokens());
        if (!retrySuccess) {
          authAdapter.transitionToExpired(); // Triggers redirect to login
        }
      }
    }, delay);
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
```

#### Route Prefetch Strategy

```typescript
// Prefetch on link hover (desktop) or viewport entry (mobile)
// Uses Next.js built-in prefetch with custom heuristics

const PREFETCH_CONFIG = {
  desktop: {
    trigger: 'hover',
    delay: 100,        // 100ms hover intent detection
    timeout: 3000,     // Abandon after 3s
    maxConcurrent: 3,  // Max 3 concurrent prefetches
  },
  mobile: {
    trigger: 'viewport',
    rootMargin: '200px', // Start prefetch 200px before viewport
    timeout: 3000,
    maxConcurrent: 2,
  },
};
```

#### @tanstack/query Background Refetch

```typescript
// QueryClient configuration
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 300_000,
      refetchOnWindowFocus: true,
      refetchOnMount: true,
      refetchOnReconnect: true,
      retry: 2,
      retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 10_000),
      // Never block UI for background refetch
      networkMode: 'online',
    },
    mutations: {
      // Optimistic updates handled per-mutation
      networkMode: 'online',
    },
  },
});
```

### 4.2 Server-Side Background Operations

#### ISR Regeneration

```typescript
// Page-level ISR configuration
// app/(public)/p/[handle]/[slug]/page.tsx
export const revalidate = 300; // 5 minutes

// On-demand revalidation webhook
// app/api/revalidate/route.ts
export async function POST(request: Request) {
  const { secret, path } = await request.json();
  
  if (secret !== process.env.REVALIDATION_SECRET) {
    return new Response('Unauthorized', { status: 401 });
  }
  
  // Non-blocking: acknowledge immediately, revalidate in background
  revalidatePath(path);
  return new Response('OK', { status: 200 });
}
```

#### Observability Event Batching

```typescript
// Server-side event buffer — flushes every 5s or at 100 events
class ObservabilityBuffer {
  private buffer: ObservabilityEvent[] = [];
  private flushTimer: NodeJS.Timeout;
  private readonly MAX_BATCH = 100;
  private readonly FLUSH_INTERVAL = 5_000;
  private readonly FLUSH_TIMEOUT = 3_000;

  constructor() {
    this.flushTimer = setInterval(() => this.flush(), this.FLUSH_INTERVAL);
  }

  push(event: ObservabilityEvent): void {
    this.buffer.push(event);
    if (this.buffer.length >= this.MAX_BATCH) {
      this.flush();
    }
  }

  private async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const batch = this.buffer.splice(0, this.MAX_BATCH);
    
    // Fire-and-forget with timeout; never blocks request processing
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.FLUSH_TIMEOUT);
    
    try {
      // Write to stdout as structured JSON (CloudWatch Logs picks up via awslogs driver)
      for (const event of batch) {
        process.stdout.write(JSON.stringify(event) + '\n');
      }
    } catch {
      // Drop silently on failure; observability must never impact user requests
    } finally {
      clearTimeout(timeout);
    }
  }
}
```

### 4.3 Concurrency Controls

| Concern | Mechanism | Limit | Overflow Behavior |
|---|---|---|---|
| Token refresh | Promise-based mutex per session | 1 concurrent | Subsequent callers await same promise |
| API request dedup | @tanstack/query structural key matching | 1 per unique key | Concurrent callers share single response |
| Prefetch concurrency | Custom queue with drain | 3 desktop / 2 mobile | Excess queued; oldest dropped if queue > 10 |
| SSR render concurrency | Node.js event loop | CPU-bound; ~50 concurrent at 2 vCPU | 503 response at saturation (App Runner concurrency limit) |
| Observability flush | Single flush promise | 1 concurrent flush | New events buffer while flush in progress |

---

## 5. Bundle Size Optimization

### 5.1 Code Splitting Strategy

```
Entry points (separate chunks):
  1. Shell chrome (nav, header, sidebar)     ~25KB gzip
  2. Auth adapter (CognitoAuthAdapter)        ~8KB gzip
  3. Platform API client (ky + interceptors)  ~6KB gzip
  4. React + React-DOM (shared)              ~45KB gzip
  5. @tanstack/query runtime                  ~12KB gzip
  6. Zustand stores                           ~1KB gzip
                                             --------
  Total shell initial load:                  ~97KB gzip (under 100KB target)

Route-level code splitting (loaded on navigation):
  - Each domain route loads its feature component chunk
  - Feature components are in web-features package (tree-shaken per route)
  - Dynamic imports for heavy components (rich text editor, chart library)
```

### 5.2 Tree Shaking Configuration

```typescript
// next.config.ts
const nextConfig = {
  experimental: {
    optimizePackageImports: [
      '@tanstack/react-query',
      'zustand',
      'ky',
    ],
  },
  // Ensure dead code elimination
  compiler: {
    removeConsole: { exclude: ['error', 'warn'] }, // Production only
  },
};
```

### 5.3 Bundle Size CI Gate

```yaml
# CI step: fail build if shell bundle exceeds budget
- name: Bundle size check
  run: |
    pnpm --filter web-shell build
    SHELL_SIZE=$(find .next/static/chunks -name "*.js" | head -20 | xargs gzip -c | wc -c)
    if [ $SHELL_SIZE -gt 102400 ]; then  # 100KB in bytes
      echo "FAIL: Shell bundle ${SHELL_SIZE} bytes exceeds 100KB budget"
      exit 1
    fi
```

---

## 6. Resource Optimization

### 6.1 Image Optimization

| Image Type | Optimization | Delivery |
|---|---|---|
| User avatars | Next.js Image component with `sizes` prop; AVIF/WebP format negotiation | `/_next/image` with CDN cache (60 days) |
| Portfolio tech logos | Pre-optimized SVG (from S3); served via CloudFront | `/static/logos/*` with 30-day CDN cache |
| Portfolio content images | Next.js Image with blur placeholder (LQIP); lazy loading below fold | `/_next/image` with responsive `srcSet` |
| Shell UI icons | Inline SVG via React components (no network request) | Bundled in shell chunk |

### 6.2 Font Loading Strategy

```typescript
// app/layout.tsx — font loading optimized for LCP
import { Inter } from 'next/font/google';

const inter = Inter({
  subsets: ['latin'],
  display: 'swap',       // Prevent FOIT; show fallback immediately
  preload: true,         // Preload font file in <head>
  variable: '--font-inter',
});
```

### 6.3 Critical CSS

Tailwind CSS 4.x with JIT compilation produces only the CSS classes used in the initial render. The critical CSS for the shell chrome (nav + header + layout grid) is inlined in the HTML `<head>` by Next.js, eliminating a render-blocking CSS request.

Target: Shell critical CSS under 15KB gzipped.

---

## 7. Performance Monitoring Dashboard

### 7.1 CloudWatch Metrics (Custom)

| Metric Name | Unit | Dimensions | Source |
|---|---|---|---|
| `web-shell/TTFB` | Milliseconds | route, renderStrategy | Server-side timing header |
| `web-shell/LCP` | Milliseconds | route | Client web-vitals report |
| `web-shell/INP` | Milliseconds | route, interactionType | Client web-vitals report |
| `web-shell/CLS` | Score | route | Client web-vitals report |
| `web-shell/RouteTransition` | Milliseconds | fromRoute, toRoute, prefetched | Client Performance.measure |
| `web-shell/APIOverhead` | Milliseconds | endpoint, method | ky hook timing |
| `web-shell/MiddlewareLatency` | Milliseconds | outcome (pass/redirect/refresh) | Edge function timing |
| `web-shell/BundleSize` | Bytes | chunk | CI build output |
| `web-shell/CacheHitRatio` | Percent | cacheLayer (CDN/server/client) | CloudFront logs + Next.js cache headers |

### 7.2 Alerting Thresholds

| Metric | WARN | CRITICAL | Auto-Remediation |
|---|---|---|---|
| P95 TTFB (authenticated) | > 800ms for 3 min | > 1500ms for 1 min | Scale up App Runner instances |
| P75 LCP | > 2.0s for 5 min | > 2.5s for 3 min | Page investigation; check CDN cache |
| P75 INP | > 150ms for 5 min | > 200ms for 3 min | Bundle investigation; check long tasks |
| Shell bundle size (build) | > 90KB | > 100KB | Build fails (CI gate) |
| 5xx rate | > 0.5% for 5 min | > 1% for 2 min | Scale up + PagerDuty |
| Instance CPU | > 70% for 3 min | > 90% for 1 min | Auto-scale trigger |

---

## 8. Graceful Degradation

### 8.1 Degradation Hierarchy

| Failure | Degradation | User Impact |
|---|---|---|
| CDN cache miss (CloudFront origin fetch slow) | Serve stale if available; streaming SSR starts immediately | Slower initial load; content appears progressively |
| Platform API slow (> 5s) | Show loading skeleton; @tanstack/query retries in background | Loading state visible; data appears when ready |
| Platform API down (5xx) | Show cached data if available; error toast for mutations | Read-only mode with stale data; mutations fail gracefully |
| Cognito slow (token refresh) | Queue API calls; serve from cache | Transparent to user for up to 5s; then auth redirect |
| Client offline | @tanstack/query network mode; show cached data | Read-only with stale data; mutations queued (if applicable) |
| Memory pressure (client) | Aggressive GC of @tanstack/query cache | Stale queries re-fetched; no data loss |
