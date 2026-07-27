# Logical Components — web-shell-core

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Domain Entities | `construction/web-shell-core/functional-design/domain-entities.md` |
| Business Logic Model | `construction/web-shell-core/functional-design/business-logic-model.md` |
| Security Requirements | `construction/web-shell-core/nfr-requirements/security-requirements.md` |
| Performance Requirements | `construction/web-shell-core/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/web-shell-core/nfr-requirements/tech-stack-decisions.md` |

---

## 1. Logical Component Inventory

### 1.1 Component Map

| ID | Component | Responsibility | Runtime | Package Location |
|---|---|---|---|---|
| C1 | **EdgeMiddleware** | JWT verification, route classification, auth redirect, security headers, rate limiting, CSP nonce generation | Edge (V8 isolate) | `app/middleware.ts` |
| C2 | **AuthAdapter** | Cognito OAuth2/OIDC integration: token exchange, refresh, revocation, session lifecycle state machine | Server + Client | `lib/auth/` |
| C3 | **ProviderLayer** | React Context injection of all port implementations; client-side provider tree root | Client | `app/providers.tsx` |
| C4 | **ShellChrome** | Responsive navigation, header, sidebar, mobile bottom bar, breadcrumb, notification badge | Client | `components/shell/` |
| C5 | **PlatformApiClient** | HTTP client (ky) with interceptor chain: auth header, correlation ID, retry, 401 refresh, error normalization | Client + Server | `lib/platform-api/` |
| C6 | **RouterAdapter** | Next.js router abstraction implementing RouterPort; navigation, prefetch, location state | Client | `lib/router/` |
| C7 | **ErrorBoundarySystem** | Hierarchical error boundaries (global, layout, page, component); sanitized error reporting via server action | Client | `components/error/` + `app/error.tsx` |
| C8 | **ObservabilityBridge** | Server action endpoint for client-side events; structured JSON emission to stdout/CloudWatch; PII sanitization | Server | `lib/observability/` |
| C9 | **SSRDataLoaders** | Server-side fetch functions per route; cache strategy configuration; typed response validation | Server (RSC) | `lib/data-loaders/` |
| C10 | **ISRSystem** | Static generation/regeneration for public pages; on-demand revalidation webhook endpoint | Server | `app/api/revalidate/` + page configs |
| C11 | **InterviewAdapter** | WebSocket connection management for interview sessions; ticket-based auth; state machine | Client | `lib/interview/` |
| C12 | **RealtimeAdapter** | Socket.IO/Yjs connection for workspace collaboration; presence, awareness protocol | Client | `lib/realtime/` |
| C13 | **QueryLayer** | @tanstack/query client configuration; default options; devtools; cache memory management | Client | `lib/query/` |
| C14 | **StateStores** | Zustand stores for UI-only state: nav collapse, sidebar, mobile menu, toast queue | Client | `lib/stores/` |

### 1.2 Component Dependency Graph

```
                    +-----+
                    | C1  | EdgeMiddleware
                    +--+--+
                       |
            (passes verified identity via headers)
                       |
                       v
+------+  +------+  +--+--+  +------+
| C10  |  | C9   |  | C2  |  | C8   |
| ISR  |  | SSR  |  | Auth|  | Obs  |
+------+  +--+---+  +--+--+  +------+
              |         |
              |    (session for API auth)
              |         |
              v         v
           +--+---------+--+
           |      C3       | ProviderLayer
           +---+-+-+-+-+---+
               | | | | |
     +---------+ | | | +----------+
     |           | | |             |
     v           v v v             v
  +--+--+  +--+-+-+-+--+  +------+------+
  | C6  |  | C5  | C13 |  | C11  | C12  |
  |Router|  | API | Qry |  | Intv | RT   |
  +-----+  +-----+-----+  +------+------+
     |         |     |
     v         v     v
  +--+--+  +--+-----+--+
  | C4  |  |    C14    |
  |Shell|  |   Stores  |
  +--+--+  +-----+-----+
     |            |
     v            v
  +--+------------+--+
  |       C7         |
  | ErrorBoundaries  |
  +------------------+
```

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 EdgeMiddleware (C1) Contracts

| Interface | Direction | Contract |
|---|---|---|
| C1 -> C2 | Internal | Reads `__Host-session` and `__Host-refresh` cookies; delegates token refresh to Cognito SDK |
| C1 -> Request | Output | Sets `x-user-id`, `x-csp-nonce` custom headers on NextResponse for downstream RSC consumption |
| C1 -> Response | Output | Sets security headers (CSP, HSTS, X-Frame-Options, etc.) on every response |
| C1 -> Rate Limiter | Internal | In-memory sliding window counter keyed by IP; emits 429 with Retry-After on breach |

**SLA**: Must add less than 10ms P95 to any request path.

### 2.2 AuthAdapter (C2) Contracts

| Interface | Direction | Contract |
|---|---|---|
| C2 -> Cognito | External | OAuth2 Authorization Code + PKCE flow; REFRESH_TOKEN_AUTH; RevokeToken; JWKS fetch |
| C2 -> C3 | Provides | `AuthSessionPort` implementation: `getSession()`, `beginSignIn()`, `signOut()`, `onSessionChange()` |
| C2 -> Cookies | Output | Sets/clears `__Host-session` (encrypted JWT) and `__Host-refresh` (refresh token) |
| C2 Internal | State | Token lifecycle state machine (NO_SESSION, AUTHENTICATED, REFRESHING, EXPIRED, SIGNED_OUT) |

**Invariant**: No raw token ever crosses the port boundary. `UiSession` contains identity claims only.

### 2.3 PlatformApiClient (C5) Contracts

| Interface | Direction | Contract |
|---|---|---|
| C5 -> Platform API | External HTTP | Bearer token auth; X-Correlation-ID; X-Request-Deadline; JSON request/response |
| C5 -> C2 | Consumes | Reads id_token from AuthAdapter for Authorization header; triggers refresh on 401 |
| C5 -> C3 | Provides | `PlatformApiPort` implementation: `query<T>()`, `command<T>()` with typed Results |
| C5 -> C13 | Integrates | @tanstack/query uses C5 as the fetch layer; query keys map to API endpoints |

**Retry contract**: GET only; status codes 408, 429, 500, 502, 503, 504; max 3 attempts; exponential backoff 1s-10s.

### 2.4 ObservabilityBridge (C8) Contracts

| Interface | Direction | Contract |
|---|---|---|
| C8 <- All components | Input | Server action `reportObservabilityEvent(event: ShellObservabilityEvent)` |
| C8 -> stdout | Output | Structured JSON (one line per event) to process.stdout; captured by CloudWatch Logs |
| C8 -> PII filter | Internal | All string fields sanitized before emission; email, phone, JWT patterns redacted |

**Invariant**: Never blocks request processing. Fire-and-forget with 3s timeout. Dropped events are acceptable.

### 2.5 ShellChrome (C4) <-> StateStores (C14)

| Interface | Direction | Contract |
|---|---|---|
| C4 <-> C14 | Bidirectional | Zustand selectors for: `navCollapsed`, `sidebarOpen`, `mobileMenuOpen`, `unreadNotificationCount` |
| C4 -> C6 | Consumes | RouterPort for active route detection (highlights current nav item) |
| C4 -> C8 | Emits | Navigation timing events via ObservabilityBridge |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

| Domain | Components | Shared Fate | Impact of Total Failure |
|---|---|---|---|
| **FD-1: Auth Domain** | C1 (EdgeMiddleware), C2 (AuthAdapter) | Cognito availability; JWKS endpoint; session cookie integrity | All authenticated routes inaccessible; users redirected to login; public routes unaffected |
| **FD-2: Data Fetch Domain** | C5 (PlatformApiClient), C9 (SSRDataLoaders), C13 (QueryLayer) | Platform API availability; network connectivity to backend | Authenticated pages show stale cached data or loading skeletons; mutations fail with retry toast |
| **FD-3: Shell UI Domain** | C3 (ProviderLayer), C4 (ShellChrome), C6 (RouterAdapter), C14 (StateStores) | Client JS execution; React hydration | Shell chrome non-functional; error boundary renders full-page fallback |
| **FD-4: Real-Time Domain** | C11 (InterviewAdapter), C12 (RealtimeAdapter) | WebSocket connectivity; backend WS services | Interview and workspace collaboration unavailable; REST fallback for workspace (read-only) |
| **FD-5: Observability Domain** | C8 (ObservabilityBridge) | CloudWatch Logs ingestion; stdout pipe | Blind spot in monitoring; zero user impact (fire-and-forget design) |
| **FD-6: Static/ISR Domain** | C10 (ISRSystem), CloudFront CDN | S3 origin; CDN edge health | Public portfolio pages serve stale; static assets served from browser cache or CDN |

### 3.2 Failure Isolation Boundaries

```
+------------------------------------------------------------------+
|  CloudFront (CDN Layer)                                          |
|  Isolates: Static asset failures don't affect dynamic routes     |
+------------------------------------------------------------------+
        |                           |
        v                           v
+-------------------+     +-------------------+
| Static Origin (S3)|     | Dynamic Origin    |
| FD-6             |     | (App Runner/ECS)  |
+-------------------+     +--------+----------+
                                   |
                    +--------------+---------------+
                    |              |               |
             +------+----+ +------+------+ +------+------+
             | FD-1 Auth | | FD-2 Data   | | FD-4 RT     |
             | C1, C2    | | C5, C9, C13 | | C11, C12    |
             +-----------+ +-------------+ +-------------+
                    |              |
                    v              v
             +------+--------------+------+
             |     FD-3 Shell UI          |
             |     C3, C4, C6, C14        |
             +----------------------------+
                         |
                         v
             +-----------+-----------+
             |    FD-5 Observability |
             |    C8 (decoupled)    |
             +-----------------------+
```

---

## 4. Blast Radius Mapping

### 4.1 Component Failure Impact Matrix

| Failed Component | Direct Impact | Indirect Impact | User-Visible Effect | Recovery |
|---|---|---|---|---|
| **C1 EdgeMiddleware** | All requests fail (502) | Entire application down | Complete outage | App Runner health check restarts instance (30s) |
| **C2 AuthAdapter** | Token refresh fails; new sessions impossible | C5 API calls fail with auth errors | Authenticated users lose access after token expiry (1h max); can still view public pages | Cognito recovery; user re-authenticates |
| **C3 ProviderLayer** | No context available to any component | C4, C5, C6, C11, C12, C13, C14 all fail | White screen (caught by C7 global error boundary) | Page reload |
| **C4 ShellChrome** | No navigation, header, or sidebar | Users cannot navigate between routes | App functional via direct URL; no UI navigation | Error boundary shows fallback; page reload |
| **C5 PlatformApiClient** | No backend data fetch possible | C9 (SSR) fails; C13 (client) fails | Loading states or stale cached data shown | Retry mechanism (3 attempts); user manual retry |
| **C7 ErrorBoundarySystem** | Unhandled errors crash React tree | Full white screen (React default) | Complete page failure | Browser reload only |
| **C8 ObservabilityBridge** | No monitoring events emitted | Zero user impact; blind spot for ops | None visible | Self-healing on next event; no user action needed |
| **C11 InterviewAdapter** | Interview connections fail | Users cannot conduct interviews | Interview feature unavailable; other features work | Reconnect with exponential backoff |
| **C12 RealtimeAdapter** | Workspace collaboration fails | Document co-editing unavailable | Workspace read-only via REST fallback | Reconnect with exponential backoff |
| **C13 QueryLayer** | Client-side caching/dedup broken | Every navigation triggers full re-fetch | Slower navigation; loading spinners on every page | Page reload restores QueryClient |

### 4.2 Cascading Failure Scenarios

| Trigger | Cascade Path | Blast Radius | Circuit Breaker |
|---|---|---|---|
| Cognito outage | C1 cannot verify JWT -> C2 cannot refresh -> C5 gets 401 -> all auth routes fail | All authenticated features | JWKS cache (24h) allows existing sessions to continue; only new sessions and refreshes fail |
| Platform API overload | C5 timeouts -> C9 SSR fails -> C13 retries -> connection pool exhaustion | All data-driven pages | Retry limit (3) + backoff (max 10s) + connection pool cap (50) prevent cascade |
| Memory pressure (OOM) | C13 cache grows -> GC pauses -> C1 middleware slow -> health check fails -> instance killed | Single instance (multi-AZ: 1 of 2+ instances) | @tanstack/query gcTime limits; App Runner replaces instance |
| CloudFront origin timeout | Origin slow -> CDN passes through -> all dynamic requests slow | All non-cached routes | CDN timeout (30s) + origin failover (if multi-origin configured) |

---

## 5. Shared Resource Identification

### 5.1 Shared Resources Within web-shell-core

| Resource | Consumers | Contention Risk | Sizing | Protection |
|---|---|---|---|---|
| **HTTP Connection Pool (platform-api)** | C5, C9 | High under load: SSR data loaders + client API calls compete | 50 connections per instance | Queue overflow returns 503; scale instances to spread |
| **HTTP Connection Pool (Cognito)** | C1, C2 | Medium: token refresh bursts on mass expiry | 10 connections per instance | Mutex deduplicates refresh; stagger token expiry |
| **JWKS In-Memory Cache** | C1 | Low: single Map, read-heavy | < 10KB | Atomic update on refresh; stale-while-revalidate |
| **@tanstack/query Cache** | All client components via C13 | Medium: memory pressure on long sessions | 50MB cap | gcTime enforcement; LRU eviction |
| **Zustand Stores** | C4, C14 | None: tiny state, synchronous | < 1KB | N/A |
| **Next.js Fetch Cache** | C9, C10 | Low: filesystem-based in standalone mode | Bound by disk (ephemeral per deployment) | Cleared on deployment; revalidation mechanisms |
| **Event Loop (Node.js)** | All server-side components | High under CPU-bound RSC renders | 2 vCPU per instance | Scale-out at 70% CPU; 503 at saturation |
| **CSP Nonce Entropy** | C1 | None: `nanoid` is non-blocking | N/A | Cryptographically secure; no external dependency |

### 5.2 External Shared Resources

| Resource | Owner Service | web-shell-core Usage | Failure Impact |
|---|---|---|---|
| Cognito User Pool | AWS (shared) | Auth verification, token refresh | FD-1 failure; JWKS cache mitigates for 24h |
| Platform API | platform-api unit | All data operations | FD-2 failure; cache mitigates for read |
| CloudFront Distribution | AWS (shared) | CDN for static + ISR | FD-6 failure; direct origin fallback |
| S3 Bucket (assets) | shared-infra | Portfolio logos, images | Stale CDN cache serves; graceful image placeholder |
| CloudWatch Logs | AWS (shared) | Observability emission | FD-5 failure; zero user impact |
| Interview WS Service | interview-engine unit | WebSocket connections | FD-4 failure; interview unavailable |
| Realtime Service | workspace-engine unit | Socket.IO connections | FD-4 failure; workspace read-only |

---

## 6. NFR Pattern Placement

### 6.1 Security Pattern Placement

| Pattern | Component(s) | Implementation |
|---|---|---|
| **JWT Verification** | C1 (EdgeMiddleware) | `jose` library; JWKS cache; runs on every protected request |
| **CSRF Protection** | C1 (EdgeMiddleware) + next-auth | SameSite=Strict cookies; Origin validation; double-submit for auth endpoints |
| **CSP Nonce** | C1 (EdgeMiddleware) | Generated per-request; passed via `x-csp-nonce` header to RSC |
| **Security Headers** | C1 (EdgeMiddleware) + next.config.ts | Applied to all responses; 7 security headers |
| **Input Validation** | C5 (PlatformApiClient), C9 (SSRDataLoaders) | Zod schemas validate route params, query params, API responses |
| **PII Sanitization** | C8 (ObservabilityBridge) | Regex-based redaction before log emission |
| **Token Isolation** | C2 (AuthAdapter) | Tokens never cross port boundary; UiSession has claims only |
| **Rate Limiting** | C1 (EdgeMiddleware) | Sliding window counter; 100 req/min per IP |
| **WAF Rules** | CloudFront (external) | Managed rule groups + custom rate limits at CDN edge |

### 6.2 Performance Pattern Placement

| Pattern | Component(s) | Implementation |
|---|---|---|
| **CDN Caching** | C10 (ISRSystem) + CloudFront config | Immutable hashed assets (1yr); ISR pages (300s); dynamic (no-cache) |
| **Server-Side Cache** | C9 (SSRDataLoaders) | Next.js fetch cache with per-route `revalidate` and `tags` |
| **Client-Side Cache** | C13 (QueryLayer) | @tanstack/query with configured staleTime/gcTime per query category |
| **Connection Pooling** | C5 (PlatformApiClient) | undici Agent with 50 connections; keep-alive 30s |
| **Request Deduplication** | C13 (QueryLayer) | @tanstack/query structural sharing; single in-flight per key |
| **Route Prefetch** | C6 (RouterAdapter) | Next.js Link prefetch on hover (desktop) / viewport (mobile) |
| **Code Splitting** | Next.js build config | Per-route chunks; dynamic imports for heavy components |
| **Streaming SSR** | C9 (SSRDataLoaders) + React RSC | Progressive HTML streaming; loading.tsx skeletons |
| **Image Optimization** | Next.js Image component | AVIF/WebP negotiation; responsive srcSet; lazy loading |
| **Bundle Budget** | CI gate | Build fails if shell chunk > 100KB gzip |

### 6.3 Reliability Pattern Placement

| Pattern | Component(s) | Implementation |
|---|---|---|
| **Circuit Breaker (implicit)** | C5 (PlatformApiClient) | Retry limit (3) + backoff + timeout (30s) prevents infinite retry loops |
| **Token Refresh Mutex** | C2 (AuthAdapter) | Single in-flight refresh per session; concurrent callers share result |
| **Error Boundary Hierarchy** | C7 (ErrorBoundarySystem) | Global > Layout > Page > Component; progressive containment |
| **Health Check** | C1 (EdgeMiddleware) / dedicated `/api/health` | 10s interval; 500ms timeout; 503 on unhealthy; triggers instance replacement |
| **Graceful Shutdown** | Process signal handler | SIGTERM: 30s drain for in-flight requests; stop accepting new connections |
| **Optimistic Updates** | C13 (QueryLayer) | Mutations update cache immediately; revert on server failure |
| **Stale-While-Revalidate** | C9, C13, CloudFront | Serve stale data while fetching fresh in background |
| **WebSocket Reconnect** | C11, C12 | Exponential backoff reconnection (1s, 2s, 4s... max 30s); max 10 attempts |
| **Idempotency Keys** | C5 (PlatformApiClient) | Commands include Idempotency-Key header; safe retry after timeout |

### 6.4 Component-to-NFR Pattern Matrix

| Component | Security Patterns | Performance Patterns | Reliability Patterns |
|---|---|---|---|
| C1 EdgeMiddleware | JWT verify, CSP nonce, security headers, rate limit | Fast-path (< 10ms), no DB calls | Health check, graceful shutdown |
| C2 AuthAdapter | Token isolation, PKCE, cookie encryption | Proactive refresh (avoids expiry stall) | Refresh mutex, state machine |
| C3 ProviderLayer | Context isolation (no global state leakage) | Memoized port instances | N/A (stateless wrapper) |
| C4 ShellChrome | N/A (presentation only) | Code-split; RSC for non-interactive parts | N/A |
| C5 PlatformApiClient | Auth header injection, correlation ID | Connection pool, retry backoff, dedup | Circuit breaker (retry limit), idempotency |
| C6 RouterAdapter | N/A | Prefetch strategy | N/A |
| C7 ErrorBoundarySystem | PII sanitization in reports | N/A | Hierarchical containment |
| C8 ObservabilityBridge | PII redaction, audit logging | Batched emission, fire-and-forget | Timeout; drop on failure |
| C9 SSRDataLoaders | Zod response validation | SWR cache, streaming | notFound() fallback |
| C10 ISRSystem | Revalidation secret validation | CDN cache, on-demand revalidation | Serve stale on regen failure |
| C11 InterviewAdapter | Ticket-based auth (short-lived 30s) | N/A | Reconnect backoff |
| C12 RealtimeAdapter | Session-based WS auth | N/A | Reconnect backoff, REST fallback |
| C13 QueryLayer | N/A | staleTime/gcTime config, dedup | Optimistic updates, retry |
| C14 StateStores | N/A | Minimal memory (~1KB) | N/A |

---

## 7. Inter-Unit Integration Points

### 7.1 Dependencies on Other Units

| External Unit | Integration | Protocol | Failure Handling |
|---|---|---|---|
| platform-api | All data CRUD | HTTP REST (JSON) via C5 | Retry + cache + error boundary |
| interview-engine | Live interview sessions | WebSocket via C11 | Reconnect backoff; session survives brief disconnects |
| workspace-engine | Collaborative editing | Socket.IO/Yjs via C12 | Reconnect backoff; REST fallback for read |
| shared-infra | Static assets (S3 + CloudFront) | HTTPS | CDN cache; placeholder on miss |
| cognito (AWS managed) | Authentication | HTTPS (OIDC/OAuth2) | JWKS cache; refresh mutex |

### 7.2 API Surface Exposed by web-shell-core

| Endpoint | Consumer | Purpose |
|---|---|---|
| `/api/auth/*` | Browser (next-auth callbacks) | OAuth2 callback, CSRF token, session management |
| `/api/revalidate` | Platform API (webhook) | On-demand ISR revalidation trigger |
| `/api/csp-report` | Browser (CSP violation reports) | Security monitoring |
| `/api/health` | App Runner / ALB health check | Liveness probe |
