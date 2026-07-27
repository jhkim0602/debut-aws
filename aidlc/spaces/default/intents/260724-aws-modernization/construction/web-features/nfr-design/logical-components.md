# Logical Components -- web-features

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Domain Entities | `construction/web-features/functional-design/domain-entities.md` | §1 Package Architecture, §2 Port Contracts, §10 State Machines, §11 Data Flow, §12 Invariants |
| Business Logic Model | `construction/web-features/functional-design/business-logic-model.md` | All package logic models |
| Tech Stack Decisions | `construction/web-features/nfr-requirements/tech-stack-decisions.md` | §2 Framework & Libraries, §5 Testing Stack |
| Security Requirements | `construction/web-features/nfr-requirements/security-requirements.md` | SEC-WF-AUTH, SEC-WF-AUTHZ, SEC-WF-NET |
| Performance Requirements | `construction/web-features/nfr-requirements/performance-requirements.md` | §4 Caching, §5 Resources, §6 Async, §7 Rendering |

---

## 1. Logical Component Inventory

### 1.1 Shell Integration Layer (consumed from web-shell-core)

| Component | Responsibility | Owns |
|---|---|---|
| **AuthSessionProvider** | Provides `SessionState` to all features via React context | Cognito SDK lifecycle, token refresh, session expiry detection |
| **PlatformApiProvider** | Provides `PlatformApiPort` implementation via React context | HTTP client, bearer token injection, correlation IDs, request timeout |
| **RouterProvider** | Provides `RouterPort` implementation via React context | Next.js router adapter, navigation guards, route change events |
| **QueryClientProvider** | Provides shared `QueryClient` instance | Cache configuration, default options, devtools |
| **ErrorBoundaryRoot** | Catches unhandled render errors; reports telemetry | Error serialization (no sensitive data), fallback UI |

### 1.2 Shared Infrastructure (_shared package)

| Component | Responsibility | Consumers |
|---|---|---|
| **useAsyncOperation** | Standardized loading/success/error state machine | All feature hooks |
| **usePagination** | Cursor-based infinite scroll with IntersectionObserver | All list views |
| **useOptimisticToggle** | Optimistic mutation with automatic rollback on failure | Like, bookmark, favorite toggles |
| **useUnsavedChangesGuard** | Dirty form detection + navigation confirmation dialog | All editor forms |
| **useJobPolling** | Adaptive-interval job status polling (3s/5s/10s/stop) | Resume tailoring, portfolio generation, export |
| **useNotifications** | Notification polling (30s) + mark-read optimistic updates | Shell notification bell |
| **useDebouncedCallback** | Reusable debounce hook | Search, auto-save, validation |
| **useThrottledCallback** | Reusable throttle hook | Presence updates, scroll events |
| **usePerformanceMark** | Performance.mark/measure for latency tracking | Critical path operations |

### 1.3 Career Feature Package

| Component | Responsibility | Key Dependencies |
|---|---|---|
| **useResumeList** | Fetches paginated resume list; manages filter/sort state | PlatformApiPort, usePagination |
| **useResumeEditor** | Resume CRUD; field validation; save with conflict detection (409) | PlatformApiPort, useUnsavedChangesGuard, useJobPolling |
| **useResumeCompleteness** | Pure computation of completeness score from resume data | None (pure function) |
| **useTailoringReview** | Loads tailoring result; manages accept/reject per suggestion | PlatformApiPort |
| **useResumeExport** | Triggers PDF export job; polls for completion | PlatformApiPort, useJobPolling |
| **useResumeCoach** | AI coaching streaming conversation for resume sections | PlatformApiPort (subscribe for streaming) |
| **useCoverLetterList** | Paginated cover letter list with progress indicators | PlatformApiPort, usePagination |
| **useCoverLetterEditor** | Question-by-question editor with auto-save (2s debounce) | PlatformApiPort, useUnsavedChangesGuard, useDebouncedCallback |
| **useCoverLetterWizard** | Step-through wizard state machine for question flow | Local state machine |
| **useCoverLetterCoach** | AI streaming suggestions per question | PlatformApiPort (subscribe) |
| **usePortfolioList** | Paginated portfolio list with generation status | PlatformApiPort, usePagination |
| **usePortfolioEditor** | Section-based portfolio editor with asset management | PlatformApiPort, useUnsavedChangesGuard |
| **usePortfolioGeneration** | Triggers AI generation job; polls status | PlatformApiPort, useJobPolling |
| **usePortfolioPublish** | Publication flow (slug validation, publish command) | PlatformApiPort |
| **usePortfolioAssets** | Asset upload, validation (10MB/type), CDN URL management | PlatformApiPort |
| **useJobPostingSearch** | Debounced search (300ms) with filter/sort state | PlatformApiPort, useDebouncedCallback, usePagination |
| **useJobPostingDetail** | Detail view with linked resume/cover-letter references | PlatformApiPort |
| **useJobPostingUrlImport** | URL import wizard: input -> extract -> review -> confirm | PlatformApiPort (multi-step state machine) |
| **useJobPostingFolders** | Folder CRUD and assignment | PlatformApiPort |
| **useJobPostingCalendar** | Calendar view data aggregation by date | PlatformApiPort (derived computation) |

### 1.4 Community Feature Package

| Component | Responsibility | Key Dependencies |
|---|---|---|
| **useCommunityFeed** | Paginated feed with optimistic like/bookmark toggles | PlatformApiPort, usePagination, useOptimisticToggle |
| **usePostDetail** | Single post with comment thread (cursor-paginated) | PlatformApiPort, usePagination |
| **usePostComposer** | Post creation form (text/link/image) with validation | PlatformApiPort, useUnsavedChangesGuard |
| **useCommentThread** | Comment CRUD with optimistic add/delete | PlatformApiPort, useOptimisticToggle |

### 1.5 Interview Feature Package

| Component | Responsibility | Key Dependencies |
|---|---|---|
| **useInterviewSetup** | Type selection, resume linking, device check state machine | PlatformApiPort, browser MediaDevices API (via shell) |
| **useInterviewSession** | Active session state; turn display; WebSocket connection status | PlatformApiPort (subscribe), streaming rendering |
| **useInterviewReport** | Report view; generation polling if not ready | PlatformApiPort, useJobPolling |

### 1.6 Workspace Feature Package

| Component | Responsibility | Key Dependencies |
|---|---|---|
| **useWorkspaceList** | Paginated workspace list with unread indicators | PlatformApiPort, usePagination |
| **useWorkspacePresence** | Real-time presence subscription; cursor position throttled (100ms) | PlatformApiPort (subscribe), useThrottledCallback |
| **useWorkspaceChat** | Real-time chat messages; cursor-paginated history | PlatformApiPort (subscribe + query), usePagination |
| **useWorkspaceDocument** | Collaborative document state (Yjs awareness via shell) | PlatformApiPort (subscribe) |

### 1.7 Content Feature Package

| Component | Responsibility | Key Dependencies |
|---|---|---|
| **useContentFeed** | Paginated content feed with category filter | PlatformApiPort, usePagination |
| **useContentDetail** | Content detail with related items | PlatformApiPort |
| **useContentBookmarks** | Bookmark list + toggle (optimistic) | PlatformApiPort, useOptimisticToggle, usePagination |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Boundary Diagram

```text
+------------------------------------------------------------------+
|                     web-shell-core (Host)                          |
|  Provides: AuthSessionPort, PlatformApiPort, RouterPort,          |
|            QueryClient, ErrorBoundary                              |
+------------------------------------------------------------------+
         |                    |                     |
   React Context        React Context         React Context
         |                    |                     |
+------------------------------------------------------------------+
|                   packages/features/*                              |
|                                                                    |
|  +------------------+  +------------------+  +-----------------+  |
|  | career/          |  | community/       |  | interview/      |  |
|  |  resume/         |  |  hooks + comps   |  |  hooks + comps  |  |
|  |  cover-letter/   |  +------------------+  +-----------------+  |
|  |  portfolio/      |                                             |
|  |  job-posting/    |  +------------------+  +-----------------+  |
|  +------------------+  | workspace/       |  | content/        |  |
|                        |  hooks + comps   |  |  hooks + comps  |  |
|  +------------------+  +------------------+  +-----------------+  |
|  | _shared/         |                                             |
|  |  reusable hooks  |  <-- consumed by ALL feature packages       |
|  |  shared types    |                                             |
|  +------------------+                                             |
+------------------------------------------------------------------+
         |
+------------------------------------------------------------------+
|                   packages/ui (Design System)                      |
|  Provides: Radix primitives + Tailwind tokens + accessible atoms  |
+------------------------------------------------------------------+
```

### 2.2 Inter-Component Contracts

| Boundary | Contract | Direction | Mechanism |
|---|---|---|---|
| Shell -> Features | Port interfaces (AuthSessionPort, PlatformApiPort, RouterPort) | Downward (provider to consumer) | React Context + TypeScript interfaces |
| Feature -> Feature | NONE (no cross-feature imports allowed) | N/A | ESLint `no-restricted-imports` on cross-package paths |
| Feature -> _shared | Named exports from `_shared/index.ts` | Import (type-checked) | Barrel export boundary |
| Feature -> ui | Named exports from `packages/ui/index.ts` | Import (type-checked) | Design token primitives only |
| Hook -> Component | Hook return type (state + dispatch functions) | Props/hook call | TypeScript return type contract |
| Component -> Hook | Event callbacks (onClick, onChange, onSubmit) | Dispatch | Typed callback parameters |

### 2.3 Data Contract (PlatformApiPort)

All feature packages communicate with the backend exclusively through `PlatformApiPort`:

| Operation Type | Contract | Error Contract |
|---|---|---|
| `query<T>(op, signal)` | Returns `ApiResult<T>` (ok + value OR error) | `ApiError` with code, message, correlationId, retryable, fieldErrors |
| `command<T>(op, signal)` | Returns `ApiResult<T>` (ok + value OR error) | Same as query |
| `subscribe<T>(channel, listener, signal)` | Returns unsubscribe function; listener receives typed events | Connection status via RealtimeConnectionStatus type |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

| Domain | Components | Failure Mode | User Impact |
|---|---|---|---|
| **Auth Domain** | AuthSessionPort, session state | Token expiry/revocation, Cognito outage | All features lose access; redirect to login |
| **API Domain** | PlatformApiPort queries/commands | API timeout (30s), 5xx errors, network failure | Affected feature shows error state; other features continue |
| **Realtime Domain** | WebSocket subscriptions (presence, chat, interview) | Connection drop, degraded state | Affected real-time feature shows "reconnecting"; non-realtime features unaffected |
| **CDN Domain** | CloudFront static assets, portfolio images | CDN edge failure, S3 origin failure | Images/assets fail to load; feature logic continues with placeholders |
| **AI Streaming Domain** | Bedrock-backed streaming (coach, tailoring, interview AI) | Timeout (120s), interruption, model error | AI panel shows "interrupted" state; manual retry available; non-AI features unaffected |
| **Job Processing Domain** | Async jobs (tailoring, generation, export) | Job failure, timeout (600s), queue backlog | Progress indicator shows failure; user can retry or cancel; other features unaffected |

### 3.2 Isolation Boundaries

```text
Feature Package Isolation:
  - Each feature package is independently deployable (separate chunk)
  - Failure in career/ does not crash community/ or workspace/
  - React ErrorBoundary wraps each feature route segment
  - @tanstack/query errors are scoped to individual query keys

Hook-Level Isolation:
  - Each hook manages its own AsyncOperationState independently
  - A failing useResumeEditor does not crash useResumeList
  - Error states are local to the hook instance

Component-Level Isolation:
  - Suspense boundaries per route segment (feature-level)
  - ErrorBoundary per feature page (catches render errors)
  - Individual component errors caught by nearest boundary
```

### 3.3 Failure Propagation Matrix

| Failing Component | Propagates To | Contained By |
|---|---|---|
| Single API query failure | Hook error state only | @tanstack/query error handling; component shows error UI |
| Auth session expiry | All features (global) | AuthSessionPort subscription triggers redirect; cache cleared |
| WebSocket disconnect | Workspace presence, chat, interview session | RealtimeConnectionStatus shows "reconnecting"; exponential backoff |
| Single mutation failure | Hook + optimistic rollback | useOptimisticToggle reverts; notification shown |
| React render error | Current component tree | ErrorBoundary catches; renders fallback; reports telemetry |
| Bundle load failure | Target route | Next.js error boundary; retry on navigation |

---

## 4. Blast Radius Mapping

### 4.1 Per-Component Blast Radius

| Component Failure | Direct Impact | Indirect Impact | Max Users Affected |
|---|---|---|---|
| **AuthSessionProvider** crash | All features non-functional | No API calls possible | All active sessions |
| **PlatformApiProvider** crash | All data fetching fails | Features show empty/error states | All active sessions |
| **QueryClient** corruption | Stale/incorrect data displayed | Potential state inconsistency | Current user session |
| **useResumeEditor** bug | Resume editing broken | Resume list still works; other features unaffected | Users editing resumes |
| **useCommunityFeed** bug | Feed not loading | Post detail still works if navigated directly | Users viewing community |
| **useWorkspacePresence** bug | Presence indicators broken | Chat and document collaboration still function | Users in workspace rooms |
| **useInterviewSession** bug | Active interview broken | Setup and report views still work | Users in active interviews |
| **_shared/useOptimisticToggle** bug | All toggles (like, bookmark, favorite) broken | List/detail views still render; toggles fail gracefully | All users performing toggles |
| **_shared/usePagination** bug | All list scrolling broken | Detail pages still accessible via direct URL | All users browsing lists |
| **_shared/useJobPolling** bug | Job status not updating | Jobs still complete server-side; manual refresh works | Users waiting on async jobs |

### 4.2 Shared Resource Blast Radius

| Shared Resource | Failure Mode | Blast Radius | Mitigation |
|---|---|---|---|
| QueryClient instance | Memory corruption / state inconsistency | All cached data potentially stale | Session-level ErrorBoundary resets QueryClient |
| AbortController (global session) | Premature abort | In-flight requests cancelled | Per-hook AbortController isolation |
| PlatformApiPort connection pool | All 6 slots exhausted | New queries queued; UI shows loading indefinitely | 30s timeout; AbortController cleanup on unmount |
| WebSocket connection | Disconnect | All real-time features degrade | Independent reconnection per subscription |

---

## 5. Shared Resource Identification

### 5.1 Shared Resources

| Resource | Type | Consumers | Capacity | Contention Strategy |
|---|---|---|---|---|
| **QueryClient** | In-memory cache | All feature hooks (query/mutation) | 200 active entries; 50 MB max | gcTime eviction; staleTime deduplication |
| **PlatformApiPort HTTP connection** | Browser HTTP/2 connection | All feature queries/commands | 6 concurrent requests (browser limit) | @tanstack/query request queue; deduplication by key |
| **PlatformApiPort mutation slot** | Serialized mutation queue | All feature mutations | 3 concurrent mutations max | Per-resource serialization in hooks |
| **WebSocket connection pool** | Persistent connections | Workspace presence, chat, document, interview | 4 concurrent channels max | Shell-managed pool; features subscribe via port |
| **Browser main thread** | CPU execution time | All feature renders, event handlers, state updates | 16ms frame budget at 60fps | React concurrent rendering; virtualization; memoization |
| **Browser memory** | Heap allocation | All component trees, query cache, closures | 80 MB feature budget | gcTime eviction; unmount cleanup; virtualization |

### 5.2 Resource Ownership

| Resource | Owner | Lifecycle |
|---|---|---|
| QueryClient instance | web-shell-core | Created at app mount; cleared on session expiry; destroyed at unmount |
| HTTP client (fetch) | PlatformApiPort (shell) | Persistent; bearer token refreshed automatically |
| WebSocket connections | PlatformApiPort (shell) | Created on subscribe; closed on unsubscribe or session end |
| AbortControllers | Individual hooks | Created on mount; aborted on unmount or dependency change |
| IntersectionObservers | usePagination, image lazy-load | Created on mount; disconnected on unmount |
| Performance marks | usePerformanceMark | Created per operation; cleared after measurement |

---

## 6. NFR Pattern Placement

### 6.1 Authentication Checks

| Location | Pattern | Purpose |
|---|---|---|
| Shell AuthSessionProvider | Session state subscription | Detect expiry globally; redirect to login |
| Every feature hook (via useAuthSession) | Early return if `status !== 'authenticated'` | Prevent API calls without valid session |
| PlatformApiPort (shell) | Bearer token injection on every request | Transparent auth for all API calls |
| useUnsavedChangesGuard | Check session before blocking navigation | Allow expiry redirect even with dirty form |

### 6.2 Cache Placement

| Location | Cache Type | Purpose |
|---|---|---|
| QueryClient (global) | @tanstack/query in-memory | All server state caching; deduplication; background refresh |
| useMemo in hooks | Computed value memoization | Derived data (completeness score, filtered lists) |
| React.memo on list items | Render memoization | Prevent unnecessary re-renders in large lists |
| CloudFront edge (infra) | CDN cache | Static assets (JS, CSS, images) with content-hash |

### 6.3 Circuit Breaker / Retry Placement

| Location | Pattern | Configuration |
|---|---|---|
| @tanstack/query (queries) | Automatic retry with exponential backoff | 1 retry; delay = min(1000 * 2^attempt, 10000) |
| @tanstack/query (mutations) | No retry (idempotency risk) | retry: 0 |
| WebSocket reconnection (shell) | Exponential backoff with jitter | Initial 1s; max 30s; per BR-WF-24 |
| Job polling (useJobPolling) | Adaptive interval backoff | 3s -> 5s -> 10s -> stop at 600s |
| AbortController timeout | Request-level circuit breaker | 30s standard; 120s streaming; 60s upload |

### 6.4 Rate Limiting / Back-Pressure

| Location | Pattern | Configuration |
|---|---|---|
| Search input hooks | Debounce | 300ms (fire after pause) |
| Auto-save (cover letter) | Debounce | 2,000ms (fire after typing stops) |
| Presence updates | Throttle | 100ms max rate (10 updates/second) |
| Scroll-triggered load-more | Throttle | 200ms (prevent rapid-fire pagination) |
| Optimistic toggle queue | Serialize | One in-flight mutation per resource |
| Concurrent mutations | Queue (shell) | Max 3 concurrent mutations |

### 6.5 Virtualization Placement

| Component | Trigger | Technique |
|---|---|---|
| ResumeListView | > 20 items | Virtual scroll (10 visible + 5 overscan) |
| JobPostingSearchView | > 30 items | Virtual scroll (15 visible + 5 overscan) |
| CommunityFeedView | > 20 posts | Virtual scroll (10 visible + 3 overscan) |
| ContentFeedView | > 20 items | Virtual scroll (10 visible + 3 overscan) |
| CommentThread | > 50 comments | Virtual scroll (20 visible + 5 overscan) |
| WorkspaceChatPanel | > 100 messages | Virtual scroll (30 visible + 10 overscan) |

### 6.6 Error Boundary Placement

```text
App Root
  +-- ErrorBoundaryRoot (shell: catches catastrophic errors)
       +-- AuthSessionProvider
            +-- PlatformApiProvider
                 +-- QueryClientProvider
                      +-- Route Layout
                           +-- ErrorBoundary (per feature route segment)
                                +-- Suspense (loading fallback)
                                     +-- Feature Page Component
                                          +-- Hook-level error states (inline)
```

| Boundary | Catches | Fallback |
|---|---|---|
| Root ErrorBoundary | Unhandled render errors in shell | "Something went wrong. Reload page." |
| Route-segment ErrorBoundary | Feature-level render errors | "This section encountered an error. Try again." + report button |
| Suspense boundary | Async component loading | Skeleton/loading indicator |
| Hook error state | API errors, validation errors | Inline error message with retry option |

### 6.7 Input Validation Placement

| Boundary | What Is Validated | Method |
|---|---|---|
| HTML form elements | Basic constraints (required, type, maxlength) | Native HTML5 validation |
| Hook validation functions | Business rules (format, range, cross-field) | Custom validators (debounced 500ms) |
| PlatformApiPort response | Server-side field errors (422) | ApiError.fieldErrors mapped to FormState.errors |
| Component rendering | Nullable/undefined data from API | TypeScript + conditional rendering |
| TypeScript compiler | Type correctness at build time | `strict: true`, `noUncheckedIndexedAccess` |
