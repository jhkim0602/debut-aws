# Performance Requirements -- web-features

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT, §NFR-SAF; functional-design artifacts for web-features

| Artifact | Path | Consumed Sections |
|---|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` | NFR-PERF-001 (load target 100 concurrent sessions), NFR-PERF-002 (p95 API 500ms), NFR-PERF-003 (CWV p75 good), NFR-PERF-005 (external dependency separation) |
| Requirements | `inception/requirements-analysis/requirements.md` | NFR-REL-005 (reconnection recovery), NFR-MNT-005 (error envelope, no silent catch) |
| Domain Entities | `construction/web-features/functional-design/domain-entities.md` | §10 State Machines (polling intervals, form lifecycle, optimistic toggle), §2 Port Contracts, §11 Data Flow |
| Business Rules | `construction/web-features/functional-design/business-rules.md` | BR-WF-19 (cursor pagination), BR-WF-20 (optimistic toggle <16ms), BR-WF-23 (presence debounce 100ms), BR-WF-24 (reconnection backoff) |
| Tech Stack | `construction/web-features/nfr-requirements/tech-stack-decisions.md` | §2.3 @tanstack/query config, §2.1 Next.js 15 streaming SSR, §2.2 React 19 concurrent rendering |
| Security | `construction/web-features/nfr-requirements/security-requirements.md` | SEC-WF-DAR-01 (no persistent client storage), SEC-WF-NET-03 (AbortSignal lifecycle cleanup) |

---

## 1. Core Web Vitals Budget

### 1.1 Targets (NFR-PERF-003)

Measured under: fixed Chromium version, synthetic data, controlled network (Fast 3G simulation for mobile, Cable for desktop), approved viewport set (desktop 1280x800, tablet 768x1024, mobile 390x844).

| Metric | Target (p75) | Hard Ceiling (p99) | Measurement |
|---|---|---|---|
| Largest Contentful Paint (LCP) | <= 2.5s | <= 4.0s | Playwright + Web Vitals library, 3+ runs median per route |
| Interaction to Next Paint (INP) | <= 200ms | <= 500ms | Playwright long-task observer + CrUX simulation |
| Cumulative Layout Shift (CLS) | <= 0.1 | <= 0.25 | Playwright layout-shift observer over full page lifecycle |

**Pass Criterion**: All protected critical journey routes achieve p75 "Good" on all three CWV metrics under the approved measurement conditions.

**Fail Criterion**: Any protected route exceeds the Hard Ceiling on any metric, OR more than 10% of measured routes fail the p75 target.

### 1.2 First Contentful Paint (FCP) Budget

| Route Category | FCP Target (p75) | Rationale |
|---|---|---|
| Shell layout (authenticated) | <= 1.2s | Next.js streaming SSR delivers shell skeleton before feature hydration |
| Public routes (portfolio, blog) | <= 1.0s | Static/ISR pages served from CloudFront edge |
| Feature page hydration | <= 800ms after FCP | Features hydrate within already-rendered shell |

**Pass Criterion**: FCP measured from navigation start to first contentful paint meets targets across all route categories.

**Fail Criterion**: Any route category exceeds FCP target by more than 500ms.

---

## 2. Interaction Latency Budgets

### 2.1 Per-Operation Response Time

All latencies measured from user action (click/keystroke) to visible UI feedback (state change, loading indicator, or optimistic update).

| Operation Category | P50 | P95 | P99 | Notes |
|---|---|---|---|---|
| Navigation (route change) | <= 100ms | <= 300ms | <= 500ms | Shell-level transition; features lazy-loaded |
| Optimistic toggle (like/bookmark/favorite) | <= 16ms | <= 16ms | <= 50ms | Same-frame visual update per BR-WF-20 |
| Form field input | <= 16ms | <= 50ms | <= 100ms | No blocking validation on keystroke |
| Form submission (visible feedback) | <= 100ms | <= 200ms | <= 500ms | Loading indicator or optimistic response |
| List scroll (60fps target) | <= 16ms/frame | <= 16ms/frame | <= 33ms/frame | No dropped frames during smooth scroll |
| Modal/drawer open | <= 100ms | <= 200ms | <= 300ms | Animation start within budget |
| Search/filter apply (visible feedback) | <= 100ms | <= 300ms | <= 500ms | Loading state or filtered result |
| AI streaming first token visible | <= 500ms | <= 2000ms | <= 5000ms | External dependency; show streaming indicator |
| Job polling status update | <= 3000ms | <= 5000ms | <= 10000ms | Polling interval per state machine §10.3 |

**Pass Criterion**: 95th percentile of each operation category meets P95 target in automated interaction testing with representative synthetic data.

**Fail Criterion**: P95 exceeds target for any operation, OR P50 exceeds P95 target (indicating systemic regression).

### 2.2 Time to Interactive After Hydration

| Feature Package | TTI Budget (from hydration start) | Rationale |
|---|---|---|
| Career (resume/cover-letter/portfolio/job-posting) | <= 500ms | Complex forms; lazy-load sub-features |
| Community (feed/posts/comments) | <= 400ms | List-heavy; cursor pagination defers data |
| Interview (setup/session/report) | <= 600ms | WebSocket setup + device check initialization |
| Workspace (room/presence/chat/document) | <= 700ms | Real-time connection establishment included |
| Content (feed/detail/bookmarks) | <= 300ms | Read-only; minimal interactive state |

**Pass Criterion**: Each feature package reaches interactive state within its budget, measured as time from React hydration start to all critical interactive elements responding to input.

**Fail Criterion**: Any package exceeds its TTI budget by more than 200ms.

---

## 3. Bundle Size Budgets

### 3.1 JavaScript Bundle Limits

| Chunk Category | Size Limit (gzipped) | Size Limit (brotli) | Rationale |
|---|---|---|---|
| Shell framework (Next.js + React) | <= 120 KB | <= 95 KB | Shared runtime; cached across navigations |
| Feature package: career | <= 80 KB | <= 65 KB | Largest feature; 4 sub-packages |
| Feature package: community | <= 40 KB | <= 32 KB | Feed + composer + comments |
| Feature package: interview | <= 50 KB | <= 40 KB | Audio/WebSocket handling |
| Feature package: workspace | <= 55 KB | <= 44 KB | Real-time collaboration |
| Feature package: content | <= 25 KB | <= 20 KB | Read-only feed |
| Shared (_shared package) | <= 15 KB | <= 12 KB | Hooks + types only |
| Total initial load (shell + current route) | <= 250 KB | <= 200 KB | Critical for LCP < 2.5s |

**Pass Criterion**: CI bundle analysis (webpack-bundle-analyzer or equivalent) reports all chunks within limits. Regression detected on every PR.

**Fail Criterion**: Any chunk exceeds its brotli limit, OR total initial load exceeds 200 KB brotli.

### 3.2 CSS Budget

| Category | Size Limit (gzipped) | Rationale |
|---|---|---|
| Tailwind utility CSS (total) | <= 30 KB | Dead-CSS elimination by Tailwind 4 purge |
| Critical CSS (above-the-fold) | <= 14 KB | Inlined for FCP; remainder lazy-loaded |

**Pass Criterion**: PostCSS output size after purge meets limits.

**Fail Criterion**: CSS exceeds limit after Tailwind purge, indicating unused utilities or hardcoded styles.

---

## 4. Caching Requirements

### 4.1 @tanstack/query Cache Configuration

| Cache Parameter | Value | Rationale |
|---|---|---|
| Default staleTime | 30,000 ms (30s) | Balance between freshness and network reduction |
| Default gcTime (garbage collection) | 300,000 ms (5 min) | Keep inactive queries for quick back-navigation |
| retry (queries) | 1 | Single retry for transient failures; avoid user-perceived delays |
| retry (mutations) | 0 | Mutations are not retried automatically (idempotency concerns) |
| refetchOnWindowFocus | true | Ensure stale data is refreshed when user returns to tab |
| refetchOnReconnect | true | Refresh after network recovery |

### 4.2 Per-Domain Cache Policy

| Data Domain | staleTime | gcTime | Invalidation Trigger | Rationale |
|---|---|---|---|---|
| Resume list | 30s | 5 min | After resume create/update/delete mutation | Lists change on user action |
| Resume detail | 60s | 10 min | After save/tailoring-complete/export-complete | Detail is heavy; reduce refetches during editing |
| Cover letter list | 30s | 5 min | After create/update/delete | Same as resume |
| Cover letter detail | 60s | 10 min | After save/question-complete | Long-form editing sessions |
| Portfolio list | 30s | 5 min | After create/update/publish/delete | Status transitions invalidate |
| Job posting list | 30s | 5 min | After create/import-confirm/update/delete | Active browsing patterns |
| Job posting detail | 60s | 10 min | After update/attachment/schedule mutation | Detail editing sessions |
| Community feed | 15s | 3 min | After post create/delete | Feeds should feel fresh |
| Post detail + comments | 30s | 5 min | After comment create/delete, like toggle | Social interactions |
| Content feed | 60s | 10 min | Manual refresh only | Crawled content changes daily, not per-second |
| Notifications | 15s | 3 min | After mark-read/mark-all-read | Notifications should feel real-time-ish |
| Workspace list | 30s | 5 min | After workspace create/join/leave | Membership changes |
| Interview session state | 0s (never stale) | 0s | Real-time via subscription | Active sessions are always live |
| User session/profile | 300s | 30 min | After profile update | Rarely changes; expensive to refetch |

**Pass Criterion**: Each domain's cache policy is implemented in query configuration; integration tests verify that mutations correctly invalidate the expected query keys.

**Fail Criterion**: A mutation completes without invalidating its associated list query (stale data persists), OR staleTime is set to 0 for a domain where it causes excessive refetching (>5 requests/minute with no user action).

### 4.3 Cache Size Bounds

| Constraint | Value | Enforcement |
|---|---|---|
| Max cached queries | 200 active query entries | gcTime auto-eviction; oldest inactive evicted first |
| Max single response size in cache | 500 KB | Large responses (e.g., full resume with all sections) are acceptable; no single API response should exceed this |
| No persistent cache | Zero localStorage/IndexedDB usage | SEC-WF-DAR-01; all cache is in-memory only |

**Pass Criterion**: Memory profiling shows query cache does not grow unboundedly during extended use sessions (1 hour of active navigation across all features).

**Fail Criterion**: Memory leak detected in query cache (entries not garbage-collected after gcTime expiry), OR cache exceeds 50 MB browser memory allocation.

---

## 5. Resource Bounds

### 5.1 Concurrent Network Requests

| Constraint | Value | Mechanism | Rationale |
|---|---|---|---|
| Max concurrent API queries | 6 | Browser HTTP/2 connection limit + query deduplication | Prevent request flooding on rapid navigation |
| Max concurrent mutations | 3 | Mutation queue in PlatformApiPort | Prevent server overload from rapid user actions |
| Max concurrent subscriptions (WebSocket channels) | 4 | PlatformApiPort.subscribe() limit | Workspace presence + chat + document + notifications |
| Request timeout (non-streaming) | 30,000 ms | AbortController timeout | NFR-PERF-002: prevent hanging requests |
| Request timeout (streaming/AI) | 120,000 ms | AbortController timeout | AI responses can take up to 2 minutes |
| Upload timeout | 60,000 ms | AbortController timeout | Large portfolio asset uploads |

**Pass Criterion**: Under concurrent load simulation (100 rapid navigations), no more than 6 in-flight queries at any point; mutation queue serializes correctly.

**Fail Criterion**: More than 6 concurrent queries observed, OR a timed-out request hangs without cleanup, OR AbortSignal is not propagated on component unmount.

### 5.2 Memory Bounds

| Constraint | Value | Measurement | Rationale |
|---|---|---|---|
| Heap usage (feature packages total) | <= 80 MB | Chrome DevTools memory snapshot after 30-min active session | Prevent tab crash on lower-end devices |
| Heap growth rate during idle | <= 1 MB / 5 min | Allocation timeline with no user interaction | Detect memory leaks from polling/subscriptions |
| DOM node count (single route) | <= 3,000 nodes | DOM snapshot per route | Excessive nodes degrade INP |
| DOM node count (list with 50 items) | <= 5,000 nodes | DOM snapshot after list load | Virtualization threshold indicator |
| Detached DOM nodes after navigation | 0 (within 5s) | Chrome DevTools retainer check | Prevent memory leaks from unmounted components |

**Pass Criterion**: All memory bounds respected after a standard test session (navigate all feature routes, perform 5 CRUD operations, scroll 3 feeds to 50 items, run 1 AI interaction, join 1 workspace session).

**Fail Criterion**: Heap exceeds 80 MB, OR idle growth rate exceeds 1 MB/5min (indicates subscription/interval leak), OR detached DOM nodes persist after navigation.

### 5.3 CPU Bounds

| Constraint | Value | Measurement | Rationale |
|---|---|---|---|
| Long tasks (>50ms) per interaction | <= 1 | Performance.observer longTask entries | INP target requires minimal main-thread blocking |
| Long tasks (>100ms) | 0 per standard interaction | Performance.observer | Extended blocking causes visible jank |
| React re-render cascade depth | <= 3 | React DevTools Profiler | Deep cascades indicate missing memoization |
| Idle CPU usage (no user action) | <= 5% | CPU profiling over 30s idle | Polling/animations should not burn CPU |

**Pass Criterion**: Standard interaction test suite (click, type, scroll, navigate) produces no tasks exceeding 100ms and at most 1 task exceeding 50ms per interaction.

**Fail Criterion**: Any standard interaction produces a task exceeding 100ms, OR idle CPU usage exceeds 5%.

---

## 6. Async Processing Requirements

### 6.1 Polling Strategy (Job Status)

Per domain-entities.md §10.3 Job Polling State Machine:

| Phase | Polling Interval | Max Duration | Fallback |
|---|---|---|---|
| Initial (0-30s from job submit) | 3,000 ms | 30s | Transition to medium interval |
| Medium (30s-120s) | 5,000 ms | 120s | Transition to slow interval |
| Slow (120s-600s) | 10,000 ms | 600s (10 min) | Show "still processing" + manual refresh button |
| Post-max-duration | No auto-poll | Indefinite | User clicks refresh to check; no background requests |

**Pass Criterion**: Polling transitions occur at correct time boundaries; no polling occurs after 600s unless user explicitly refreshes; AbortSignal cancels polling on component unmount.

**Fail Criterion**: Polling continues after max duration, OR polling continues after component unmount (orphaned intervals), OR interval does not back off at transition points.

### 6.2 Debounce and Throttle Requirements

| Operation | Strategy | Interval | Rationale |
|---|---|---|---|
| Search input (job postings, content) | Debounce | 300ms | Reduce API calls during typing; fire after pause |
| Cover letter auto-save | Debounce | 2,000ms | BR-WF-18: save after typing stops |
| Form field validation | Debounce | 500ms | Validate after user pauses typing |
| Presence cursor updates | Throttle | 100ms | BR-WF-23: max 10 messages/second |
| Window resize (responsive recalc) | Debounce | 150ms | Avoid layout thrashing |
| Scroll event (infinite scroll trigger) | Throttle | 200ms | Prevent rapid-fire load-more requests |
| Optimistic toggle queue | Serialize | N/A (queue) | BR-WF-20: one in-flight per item |

**Pass Criterion**: Each operation respects its debounce/throttle configuration; measured via network request counting during rapid input simulation.

**Fail Criterion**: Debounced operation fires on every keystroke, OR throttled operation exceeds its rate limit, OR serialized queue allows concurrent requests for the same resource.

### 6.3 Streaming Response Handling

| Requirement | Target | Measurement |
|---|---|---|
| First streamed token render | <= 500ms from request start | Performance.mark between command dispatch and first DOM update |
| Token render latency (per chunk) | <= 50ms from receipt | Time from WebSocket/SSE message to DOM paint |
| Stream interruption detection | <= 5,000ms of silence | Timeout triggers "connection interrupted" indicator |
| Stream cancellation cleanup | <= 100ms | AbortSignal propagation to subscription teardown |

**Pass Criterion**: AI coaching, tailoring, and interview panels render streaming tokens within 50ms of receipt; interruption detected within 5s; cancellation cleans up within 100ms.

**Fail Criterion**: Streamed tokens buffer and render in batches (>200ms gaps), OR stream interruption goes undetected, OR cancelled stream leaks resources.

---

## 7. Rendering Performance

### 7.1 List Virtualization Thresholds

| List Type | Virtualization Trigger | Visible Window | Overscan |
|---|---|---|---|
| Resume list | > 20 items | 10 items | 5 items above/below |
| Job posting list | > 30 items | 15 items | 5 items above/below |
| Community feed | > 20 posts | 10 posts | 3 posts above/below |
| Content feed | > 20 items | 10 items | 3 items above/below |
| Notification list | > 30 items | 15 items | 5 items above/below |
| Comment thread | > 50 comments | 20 comments | 5 above/below |
| Workspace chat | > 100 messages | 30 messages | 10 above/below |

**Pass Criterion**: Lists exceeding the virtualization trigger render only the visible window + overscan in the DOM; scrolling maintains 60fps; DOM node count stays within §5.2 bounds.

**Fail Criterion**: Full list renders all items to DOM (causing >5000 nodes), OR scroll jank (dropped frames) occurs in virtualized lists.

### 7.2 Image Loading Strategy

| Context | Strategy | Placeholder | Rationale |
|---|---|---|---|
| Portfolio assets (grid) | Lazy load (IntersectionObserver) | Blur-hash or CSS aspect-ratio box | CLS prevention; defer off-screen loads |
| Avatar images | Eager (critical path) | Initials fallback | Small; contributes to LCP |
| Content thumbnails | Lazy load | Skeleton rectangle | Feed items load progressively |
| Community post images | Lazy load | Aspect-ratio placeholder | Large images; defer until near viewport |
| Hero/banner images | Eager + priority fetch | None (critical LCP element) | Directly impacts LCP metric |

**Pass Criterion**: Lazy-loaded images do not trigger layout shift (CLS contribution = 0); eager images contribute to LCP within 2.5s budget.

**Fail Criterion**: Lazy images cause layout shift (no placeholder dimensions), OR eager critical images load after LCP deadline.

---

## 8. Network Efficiency

### 8.1 Request Deduplication

| Scenario | Expected Behavior | Mechanism |
|---|---|---|
| Same query fired by multiple components | Single network request; result shared | @tanstack/query key deduplication |
| Same query fired during staleTime window | Cache hit; zero network requests | @tanstack/query staleTime |
| Navigation away and back within gcTime | Cache hit; zero network requests | @tanstack/query gcTime |
| Rapid filter changes (search) | Only last debounced request fires | Debounce + AbortController for in-flight |

**Pass Criterion**: Network panel shows at most 1 request per unique query key per staleTime window, regardless of how many components consume the same data.

**Fail Criterion**: Duplicate requests for the same query key within staleTime, OR cancelled (aborted) requests are not properly cleaned up.

### 8.2 Prefetch Strategy

| Trigger | Prefetched Data | staleTime Override | Rationale |
|---|---|---|---|
| List item hover (200ms dwell) | Item detail query | 10s | Predict user will click; preload detail |
| Route link hover (100ms dwell) | Route data dependencies | 15s | Predict navigation; preload route data |
| Form open (modal/drawer) | Dependent select options | 60s | Options needed immediately on open |
| Pagination "Load More" visible | Next cursor page | 30s | Anticipate scroll continuation |

**Pass Criterion**: Prefetch fires on designated trigger; prefetched data is available instantly (0 loading state) when user navigates/clicks.

**Fail Criterion**: Prefetch fires without the hover dwell condition (wasting bandwidth), OR prefetched data is not consumed (staleTime expired before use).

---

## 9. Performance Testing Acceptance Criteria

### 9.1 Automated Performance Tests (CI Gate - Blocking)

| Test | Tool | Pass Criterion | Failure Action |
|---|---|---|---|
| Bundle size regression | bundlesize / size-limit | All chunks within §3 limits | Block integration; investigate new dependency or code split |
| Core Web Vitals (LCP/INP/CLS) | Playwright + web-vitals | p75 meets §1.1 targets on 5 critical routes | Block integration; profile and fix |
| Long task detection | Playwright performance observer | Zero >100ms tasks in standard interactions | Block integration; split work or memoize |
| Memory leak detection | Playwright + Chrome DevTools Protocol | Heap growth <= 1MB/5min idle; 0 detached nodes | Block integration; fix cleanup |
| Request count validation | Playwright network interception | No duplicate requests per staleTime; max concurrent <= 6 | Block integration; fix deduplication |

### 9.2 Manual Performance Tests (Pre-Deployment - Advisory)

| Test | Methodology | Pass Criterion |
|---|---|---|
| Extended session (1 hour) | Active use across all features with memory monitoring | Heap stays below 80MB; no degradation in responsiveness |
| Slow network (3G) | Chrome throttling to Slow 3G; navigate all critical routes | All routes reach interactive within 8s; no timeout errors shown to user |
| Low-end device | CPU 4x slowdown in Chrome DevTools | INP stays below 500ms; no visible jank |
| 100 concurrent sessions (synthetic) | Load test against deployed shell | No client-side errors; server p95 remains within NFR-PERF-002 budget |

### 9.3 Performance Regression Suite (Continuous)

| Area | Test Count (Minimum) | Threshold |
|---|---|---|
| CWV per critical route (5 routes x 3 metrics) | 15 measurements | Zero regressions beyond 10% of target |
| Bundle size per package (6 packages) | 6 size checks | Zero packages exceeding limit |
| Interaction latency (8 operation categories) | 8 timing assertions | P95 within §2.1 targets |
| Memory stability (3 scenarios) | 3 heap analyses | No leaks detected |

---

## Review

This document defines measurable, testable performance requirements for the web-features client-side UI unit. All requirements trace to upstream NFR-PERF-001 through NFR-PERF-005 and NFR-MNT-005. Each requirement specifies explicit pass/fail criteria suitable for CI gating or manual verification. Requirements respect the unit's architecture: browser-only execution, no direct database/AWS access, all network via PlatformApiPort, caching via @tanstack/query in-memory only.

**Verdict**: READY -- Covers latency budgets (P50/P95/P99), CWV targets, bundle size, caching policy, resource bounds (CPU/memory/network), async processing (polling/debounce/streaming), rendering optimization (virtualization/image strategy), and network efficiency (deduplication/prefetch) with explicit acceptance criteria per requirement.
