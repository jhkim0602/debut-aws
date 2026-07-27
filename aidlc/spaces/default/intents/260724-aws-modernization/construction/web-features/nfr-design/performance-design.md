# Performance Design -- web-features

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Performance Requirements | `construction/web-features/nfr-requirements/performance-requirements.md` | §1-§9 (CWV, latency, bundles, caching, resources, async, rendering, network, testing) |
| Tech Stack Decisions | `construction/web-features/nfr-requirements/tech-stack-decisions.md` | §2.3 @tanstack/query config, §2.1 Next.js 15, §2.5 Tailwind CSS 4 |
| Domain Entities | `construction/web-features/functional-design/domain-entities.md` | §10 State Machines, §11 Data Flow |
| Business Logic Model | `construction/web-features/functional-design/business-logic-model.md` | Polling, optimistic updates, error handling |

---

## 1. Caching Architecture

### 1.1 Cache Tier Design

```text
Tier 0: React Component State (ephemeral)
  - Form drafts, UI toggle state, local selections
  - Scope: single component lifecycle
  - TTL: until unmount
  - Size: negligible (< 1 KB per component)

Tier 1: @tanstack/query In-Memory Cache (session-duration)
  - All server-state data (lists, details, notifications)
  - Scope: entire React tree (shared QueryClient)
  - TTL: per-domain staleTime + gcTime
  - Size: bounded to 200 active entries, max 50 MB total
  - Persistence: NONE (in-memory only per SEC-WF-DAR-01)

Tier 2: Browser HTTP Cache (infrastructure-managed)
  - Static assets (JS chunks, CSS, images, fonts)
  - Scope: browser disk cache
  - TTL: immutable for hashed assets; no-store for API responses
  - Size: browser-managed
  - Headers: Cache-Control set by CloudFront/platform-api

Tier 3: CloudFront Edge Cache (CDN)
  - Static assets (JS/CSS bundles, portfolio images, tech logos)
  - Scope: CDN edge location
  - TTL: 1 year for hashed assets; 0 for API proxy (pass-through)
  - Invalidation: deployment pipeline invalidates on release
```

### 1.2 @tanstack/query Cache Configuration

**Global Defaults:**

```typescript
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,          // 30s before background refetch
      gcTime: 300_000,            // 5min before inactive eviction
      retry: 1,                   // single retry for transient errors
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
      refetchOnWindowFocus: true, // refresh stale data on tab return
      refetchOnReconnect: true,   // refresh after network recovery
      networkMode: 'online',      // pause queries when offline
    },
    mutations: {
      retry: 0,                   // no auto-retry (idempotency concerns)
      networkMode: 'online',
    },
  },
});
```

**Per-Domain Cache Policies:**

| Domain | Query Key Prefix | staleTime | gcTime | Invalidation Triggers |
|---|---|---|---|---|
| Resume list | `['resumes', 'list']` | 30s | 5min | create/update/delete resume mutation |
| Resume detail | `['resumes', resumeId]` | 60s | 10min | save, tailoring-complete, export-complete |
| Cover letter list | `['cover-letters', 'list']` | 30s | 5min | create/update/delete mutation |
| Cover letter detail | `['cover-letters', id]` | 60s | 10min | save, question-complete mutation |
| Portfolio list | `['portfolios', 'list']` | 30s | 5min | create/update/publish/delete mutation |
| Job posting list | `['job-postings', 'list']` | 30s | 5min | create/import/update/delete mutation |
| Job posting detail | `['job-postings', id]` | 60s | 10min | update/attachment/schedule mutation |
| Community feed | `['community', 'feed']` | 15s | 3min | post create/delete mutation |
| Post detail | `['community', 'post', id]` | 30s | 5min | comment create/delete, like toggle |
| Content feed | `['content', 'feed']` | 60s | 10min | Manual refresh only |
| Notifications | `['notifications']` | 15s | 3min | mark-read/mark-all-read mutation |
| Workspace list | `['workspaces', 'list']` | 30s | 5min | create/join/leave mutation |
| Interview session | `['interview', sessionId]` | 0s | 0s | Real-time via subscription (never cached) |
| User profile | `['user', 'profile']` | 300s | 30min | profile update mutation |

### 1.3 Cache Invalidation Strategy

```typescript
// Mutation-driven invalidation pattern (applied in every hook)
const createResumeMutation = useMutation({
  mutationFn: (data) => platformApi.command(createResumeOp(data)),
  onSuccess: () => {
    // Invalidate list (triggers background refetch)
    queryClient.invalidateQueries({ queryKey: ['resumes', 'list'] });
  },
  onError: (error) => {
    // No cache change on failure
    handleApiError(error);
  },
});

// Optimistic update pattern (for toggles)
const toggleLikeMutation = useMutation({
  mutationFn: (postId) => platformApi.command(toggleLikeOp(postId)),
  onMutate: async (postId) => {
    await queryClient.cancelQueries({ queryKey: ['community', 'feed'] });
    const previous = queryClient.getQueryData(['community', 'feed']);
    queryClient.setQueryData(['community', 'feed'], (old) =>
      optimisticallyToggleLike(old, postId)
    );
    return { previous };
  },
  onError: (_err, _postId, context) => {
    queryClient.setQueryData(['community', 'feed'], context.previous);
    showNotification({ type: 'error', message: 'Action failed. Please try again.' });
  },
  onSettled: () => {
    queryClient.invalidateQueries({ queryKey: ['community', 'feed'] });
  },
});
```

### 1.4 Cache Size Management

| Constraint | Value | Enforcement |
|---|---|---|
| Max active query entries | 200 | gcTime auto-eviction; LRU-based inactive removal |
| Max single cached response | 500 KB | API pagination limits (20-50 items/page) |
| Total cache memory ceiling | 50 MB | gcTime + manual monitoring via Performance API |
| Session expiry flush | Complete cache clear | `queryClient.clear()` on session expiry |
| Navigation pattern | Back-navigation hits gcTime cache (no refetch) | Standard @tanstack/query behavior |

---

## 2. Latency Budgets and Measurement

### 2.1 Per-Operation Latency Targets

| Operation | P50 Target | P95 Target | P99 Target | Measurement Point |
|---|---|---|---|---|
| Route navigation | 100ms | 300ms | 500ms | `performance.mark()` at click to first paint of new route |
| Optimistic toggle (like/bookmark) | 16ms | 16ms | 50ms | `performance.mark()` at click to DOM update |
| Form field input | 16ms | 50ms | 100ms | Input event to reflected value in DOM |
| Form submission feedback | 100ms | 200ms | 500ms | Submit click to loading indicator or optimistic response |
| List scroll (60fps) | 16ms/frame | 16ms/frame | 33ms/frame | `requestAnimationFrame` frame budget |
| Modal/drawer open | 100ms | 200ms | 300ms | Trigger to animation start |
| Search/filter apply | 100ms | 300ms | 500ms | Input to loading state or filtered result |
| AI streaming first token | 500ms | 2000ms | 5000ms | Command dispatch to first DOM token render |
| Job polling status | 3000ms | 5000ms | 10000ms | Polling interval per state machine |

### 2.2 Measurement Implementation

```typescript
// Performance measurement hook (used in critical paths)
function usePerformanceMark(operationName: string) {
  const markStart = useCallback(() => {
    performance.mark(`${operationName}-start`);
  }, [operationName]);

  const markEnd = useCallback(() => {
    performance.mark(`${operationName}-end`);
    performance.measure(operationName, `${operationName}-start`, `${operationName}-end`);
  }, [operationName]);

  return { markStart, markEnd };
}

// Automated measurement in Playwright tests
async function measureOperation(page, action, expectedP95) {
  const start = Date.now();
  await action();
  const duration = Date.now() - start;
  expect(duration).toBeLessThanOrEqual(expectedP95);
}
```

### 2.3 Core Web Vitals Monitoring

| Metric | P75 Target | Hard Ceiling (P99) | Measurement Tool |
|---|---|---|---|
| LCP | 2.5s | 4.0s | web-vitals library + Playwright synthetic |
| INP | 200ms | 500ms | PerformanceObserver (long-task + event-timing) |
| CLS | 0.1 | 0.25 | PerformanceObserver (layout-shift) |
| FCP (shell) | 1.2s | 1.7s | web-vitals library |
| FCP (public routes) | 1.0s | 1.5s | web-vitals library |

**CWV Regression Detection (CI):**

```text
For each of 5 critical routes:
  1. Playwright navigates with Fast 3G throttling (mobile) or Cable (desktop)
  2. web-vitals library captures LCP, INP, CLS
  3. 3 runs per route, take median
  4. Compare against baseline stored in repo
  5. Fail CI if any metric exceeds target by >10%
```

---

## 3. Connection and Resource Management

### 3.1 Network Request Bounds

| Resource | Limit | Enforcement Mechanism |
|---|---|---|
| Concurrent API queries | 6 max | Browser HTTP/2 limit + @tanstack/query deduplication |
| Concurrent mutations | 3 max | Mutation queue in hooks (serialize per-resource) |
| Concurrent WebSocket channels | 4 max | PlatformApiPort.subscribe() connection pool |
| Request timeout (standard) | 30,000ms | AbortController auto-timeout |
| Request timeout (streaming/AI) | 120,000ms | AbortController with extended timeout |
| Upload timeout | 60,000ms | AbortController with upload-specific timeout |

### 3.2 AbortController Lifecycle Management

```typescript
// Pattern: every query/mutation is tied to component lifecycle
function useResumeDetail(resumeId: string) {
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortControllerRef.current = new AbortController();
    return () => {
      // Cleanup: cancel in-flight requests on unmount
      abortControllerRef.current?.abort();
    };
  }, [resumeId]);

  // @tanstack/query handles this via its own signal propagation
  return useQuery({
    queryKey: ['resumes', resumeId],
    queryFn: ({ signal }) => platformApi.query(getResumeOp(resumeId), signal),
    staleTime: 60_000,
    gcTime: 600_000,
  });
}
```

### 3.3 Memory Budget Enforcement

| Constraint | Budget | Detection Method |
|---|---|---|
| Total heap (feature packages) | 80 MB max | Chrome DevTools Protocol heap snapshot in Playwright |
| Idle heap growth rate | 1 MB / 5 min max | Allocation timeline during idle period |
| DOM nodes (single route) | 3,000 max | `document.querySelectorAll('*').length` assertion |
| DOM nodes (list with 50 items) | 5,000 max | Post-scroll DOM count |
| Detached DOM nodes after navigation | 0 within 5s | Chrome DevTools retainer check |

---

## 4. Async Processing Design

### 4.1 Job Polling Implementation

```typescript
// Adaptive polling with backoff (per performance-requirements.md §6.1)
function useJobPolling(jobId: string | null) {
  const [phase, setPhase] = useState<'initial' | 'medium' | 'slow' | 'stopped'>('initial');
  const startTime = useRef(Date.now());

  const getInterval = useCallback(() => {
    const elapsed = Date.now() - startTime.current;
    if (elapsed < 30_000) { setPhase('initial'); return 3_000; }
    if (elapsed < 120_000) { setPhase('medium'); return 5_000; }
    if (elapsed < 600_000) { setPhase('slow'); return 10_000; }
    setPhase('stopped'); return false; // stop polling
  }, []);

  return useQuery({
    queryKey: ['job-status', jobId],
    queryFn: ({ signal }) => platformApi.query(getJobStatusOp(jobId!), signal),
    enabled: !!jobId && phase !== 'stopped',
    refetchInterval: getInterval,
    staleTime: 0,  // always refetch on interval
  });
}
```

**Polling State Transitions:**

| Phase | Interval | Duration | Trigger |
|---|---|---|---|
| Initial | 3,000ms | 0-30s | Job submitted |
| Medium | 5,000ms | 30s-120s | 30s elapsed |
| Slow | 10,000ms | 120s-600s | 120s elapsed |
| Stopped | No auto-poll | After 600s | Show "still processing" + manual refresh |

### 4.2 Debounce and Throttle Implementation

```typescript
// Debounce hook (reusable)
function useDebouncedCallback<T extends (...args: any[]) => void>(
  callback: T,
  delay: number
): T {
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>();
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => () => clearTimeout(timeoutRef.current), []);

  return useCallback((...args: Parameters<T>) => {
    clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => callbackRef.current(...args), delay);
  }, [delay]) as T;
}

// Throttle hook (reusable)
function useThrottledCallback<T extends (...args: any[]) => void>(
  callback: T,
  interval: number
): T {
  const lastCalledRef = useRef(0);
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  return useCallback((...args: Parameters<T>) => {
    const now = Date.now();
    if (now - lastCalledRef.current >= interval) {
      lastCalledRef.current = now;
      callbackRef.current(...args);
    }
  }, [interval]) as T;
}
```

**Applied Debounce/Throttle Configuration:**

| Operation | Strategy | Interval | Hook |
|---|---|---|---|
| Search input | Debounce | 300ms | useJobPostingSearch, useContentFeed |
| Cover letter auto-save | Debounce | 2,000ms | useCoverLetterEditor |
| Form field validation | Debounce | 500ms | All form hooks |
| Presence cursor updates | Throttle | 100ms | useWorkspacePresence |
| Window resize | Debounce | 150ms | Layout hooks |
| Scroll (infinite scroll trigger) | Throttle | 200ms | usePagination |
| Optimistic toggle | Serialize (queue) | N/A | useOptimisticToggle |

### 4.3 Streaming Response Rendering

```typescript
// AI streaming token rendering (coach, tailoring, interview)
function useStreamingResponse(channel: string) {
  const [tokens, setTokens] = useState<string[]>([]);
  const [status, setStatus] = useState<'idle' | 'streaming' | 'complete' | 'interrupted'>('idle');
  const lastTokenTime = useRef(Date.now());
  const interruptionTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    const unsubscribe = platformApi.subscribe(channel, (event) => {
      lastTokenTime.current = Date.now();
      clearTimeout(interruptionTimer.current);

      if (event.type === 'token') {
        setTokens((prev) => [...prev, event.content]);
        setStatus('streaming');
        // Set interruption detection (5s silence)
        interruptionTimer.current = setTimeout(() => setStatus('interrupted'), 5_000);
      } else if (event.type === 'complete') {
        setStatus('complete');
      }
    });

    return () => {
      unsubscribe();
      clearTimeout(interruptionTimer.current);
    };
  }, [channel]);

  return { tokens, status, renderedText: tokens.join('') };
}
```

**Streaming Performance Targets:**

| Metric | Target | Measurement |
|---|---|---|
| First token render | 500ms from request | performance.mark between dispatch and first DOM update |
| Per-chunk render latency | 50ms from receipt | WebSocket message timestamp to DOM paint |
| Interruption detection | 5,000ms silence | setTimeout from last token receipt |
| Cancellation cleanup | 100ms | AbortSignal to subscription teardown |

---

## 5. Query Optimization Strategy

### 5.1 Cursor-Based Pagination

```typescript
// Standard cursor pagination hook (all list views)
function useCursorPagination<T>(queryKey: string[], fetchFn: (cursor: string | null) => Promise<CursorPaginatedResult<T>>) {
  return useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => fetchFn(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.hasMore ? lastPage.nextCursor : undefined,
    staleTime: 30_000,
  });
}
```

**Pagination Configuration:**

| List Type | Page Size | Prefetch Next | Virtualization Trigger |
|---|---|---|---|
| Resume list | 20 items | Yes (on scroll near bottom) | > 20 items |
| Job posting list | 20 items | Yes | > 30 items |
| Community feed | 20 posts | Yes | > 20 posts |
| Content feed | 20 items | Yes | > 20 items |
| Notification list | 20 items | No | > 30 items |
| Comment thread | 20 comments | No | > 50 comments |
| Workspace chat | 30 messages | Yes (on scroll near top) | > 100 messages |

### 5.2 Request Deduplication

| Mechanism | Scope | How It Works |
|---|---|---|
| Query key deduplication | Same query key across components | @tanstack/query shares one in-flight request per key |
| staleTime window | Same query key within TTL | Cache hit, zero network requests |
| gcTime back-navigation | Navigation away and back | Inactive cache entry served instantly |
| Debounced search | Rapid filter changes | Only last debounced value fires; in-flight aborted |

### 5.3 Prefetch Strategy

```typescript
// Prefetch on hover (detail pages)
function useListItemPrefetch(itemId: string, queryKey: string[]) {
  const queryClient = useQueryClient();
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>();

  const onMouseEnter = useCallback(() => {
    timeoutRef.current = setTimeout(() => {
      queryClient.prefetchQuery({
        queryKey: [...queryKey, itemId],
        queryFn: ({ signal }) => platformApi.query(getDetailOp(itemId), signal),
        staleTime: 10_000,  // prefetched data valid for 10s
      });
    }, 200);  // 200ms dwell time before prefetch
  }, [itemId, queryKey, queryClient]);

  const onMouseLeave = useCallback(() => {
    clearTimeout(timeoutRef.current);
  }, []);

  return { onMouseEnter, onMouseLeave };
}
```

| Trigger | Prefetched Data | Dwell Time | staleTime |
|---|---|---|---|
| List item hover | Item detail query | 200ms | 10s |
| Route link hover | Route data dependencies | 100ms | 15s |
| Form/modal open | Dependent select options | 0ms (immediate) | 60s |
| "Load More" visible | Next cursor page | 0ms (IntersectionObserver) | 30s |

---

## 6. Rendering Optimization

### 6.1 List Virtualization

```typescript
// Virtual list implementation (applied per performance-requirements.md §7.1)
// Using @tanstack/virtual or react-window pattern
function useVirtualList<T>(items: T[], config: VirtualConfig) {
  const { visibleWindow, overscan, estimateSize } = config;
  // Renders only visible items + overscan buffer
  // DOM contains visibleWindow + 2*overscan items max
}
```

**Virtualization Thresholds:**

| List | Trigger (item count) | Visible Window | Overscan | Estimated Item Height |
|---|---|---|---|---|
| Resume list | > 20 | 10 | 5 | 80px |
| Job posting list | > 30 | 15 | 5 | 72px |
| Community feed | > 20 | 10 | 3 | 200px (variable) |
| Content feed | > 20 | 10 | 3 | 120px |
| Notification list | > 30 | 15 | 5 | 64px |
| Comment thread | > 50 | 20 | 5 | 96px (variable) |
| Workspace chat | > 100 | 30 | 10 | 48px (variable) |

### 6.2 React Memoization Strategy

| Pattern | When Applied | Purpose |
|---|---|---|
| `React.memo()` | List item components (ResumeListItem, FeedPostCard, etc.) | Prevent re-render when parent list updates unrelated items |
| `useMemo()` | Computed derived values (completeness score, filter results) | Avoid recalculation on unrelated state changes |
| `useCallback()` | Event handlers passed as props to memoized children | Stable reference prevents child re-render |
| Query select | `useQuery({ select: (data) => transform(data) })` | Structural sharing; component only re-renders if selected slice changes |

### 6.3 Image Loading Strategy

| Context | Loading | Placeholder | Priority | Size Attributes |
|---|---|---|---|---|
| Portfolio grid assets | `loading="lazy"` (IntersectionObserver) | CSS aspect-ratio box + blur-hash | Low | width/height set to prevent CLS |
| Avatar images | `loading="eager"` | Initials fallback component | High | Fixed 32x32 or 48x48 |
| Content thumbnails | `loading="lazy"` | Skeleton rectangle | Low | Explicit width/height |
| Community post images | `loading="lazy"` | Aspect-ratio placeholder | Low | Container-based sizing |
| Hero/banner | `loading="eager"` + `fetchpriority="high"` | None (critical LCP) | Highest | Full-width responsive |

### 6.4 Bundle Splitting Strategy

```text
Route-based code splitting (Next.js App Router automatic):
  /career/*        -> career chunk (80 KB gzip max)
  /community/*     -> community chunk (40 KB gzip max)
  /interview/*     -> interview chunk (50 KB gzip max)
  /workspace/*     -> workspace chunk (55 KB gzip max)
  /content/*       -> content chunk (25 KB gzip max)

Shared chunk (_shared):
  - Cross-feature hooks (useAsyncOperation, usePagination, etc.)
  - Shared types (15 KB gzip max)
  - Loaded once, cached across navigations

Shell framework chunk:
  - Next.js runtime + React 19 (120 KB gzip max)
  - Loaded on initial page load, cached indefinitely (content-hash)
```

---

## 7. Performance Testing Gates

### 7.1 CI-Blocking Gates

| Test | Tool | Pass Criterion | Frequency |
|---|---|---|---|
| Bundle size | size-limit | All chunks within §3 limits | Every PR |
| CWV (5 critical routes) | Playwright + web-vitals | P75 meets targets | Every PR |
| Long task detection | Playwright PerformanceObserver | Zero >100ms tasks | Every PR |
| Memory leak detection | Playwright + CDP | Heap growth <=1MB/5min idle | Every PR |
| Request deduplication | Playwright network interception | No duplicates per staleTime | Every PR |
| React re-render depth | React DevTools Profiler (automated) | <= 3 cascade depth | Every PR |

### 7.2 Pre-Deployment Validation (Advisory)

| Test | Methodology | Pass Criterion |
|---|---|---|
| Extended session (1 hour) | Active use across all features | Heap < 80MB; no degradation |
| Slow 3G network | Chrome throttling | Interactive within 8s all routes |
| Low-end device (4x CPU slowdown) | Chrome throttling | INP < 500ms |
| 100 concurrent sessions | Synthetic load test | No client errors; server P95 within budget |
