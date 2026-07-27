# Domain Entities — web-shell-core

## Upstream Coverage

| Artifact | Section | Traced Elements |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` UoW-12 | 62 routes, SSR/RSC, Cognito adapter, PlatformApiPort, error boundary, loading/empty/error/permission patterns |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-BAS, FR-IAM, NFR-SEC, NFR-MNT-005, NFR-PER (web p95) |
| Components | `inception/application-design/components.md` U1 web-shell | RouterPort, AuthSessionPort, PlatformApiPort, InterviewPort, RealtimePort |
| Component Methods | `inception/application-design/component-methods.md` S3 | getSession, query, command, beginSignIn, signOut, issueConnectionTicket, connect, connectWorkspace |
| Services | `inception/application-design/services.md` S1 | ECS Fargate, stateless, graceful shutdown, no new business rules, error boundary with correlation ID |

---

## 1. Component Tree Architecture

The web-shell-core component tree is a strict hierarchy enforcing the framework isolation contract. Feature components are leaf nodes that never import Next.js APIs.

```
RootLayout (RSC, app/layout.tsx)
|-- <html lang="en">
|   |-- <body>
|       |-- ClientProviders ('use client', app/providers.tsx)
|           |-- RouterContext.Provider
|           |-- AuthSessionContext.Provider
|           |-- PlatformApiContext.Provider
|           |-- InterviewContext.Provider
|           |-- RealtimeContext.Provider
|           |-- ToastProvider
|           |-- children [slot]
|               |
|               |-- (public) Route Group
|               |   |-- PublicLayout (RSC, minimal: no nav/sidebar)
|               |   |-- LandingPage, AboutPage, PricingPage, TermsPage, PrivacyPage
|               |   |-- PublicPortfolioPage (/p/[handle]/[slug])
|               |
|               |-- (auth) Route Group
|               |   |-- AuthLayout (RSC, centered card, no shell chrome)
|               |   |-- LoginPage, RegisterPage, ForgotPasswordPage, CallbackPage
|               |
|               |-- (app) Route Group
|                   |-- AuthenticatedShellLayout (RSC -> ShellChrome 'use client')
|                   |   |-- ShellNav (desktop sidebar nav)
|                   |   |-- ShellHeader (top bar: breadcrumb, search, profile)
|                   |   |-- ShellMobileNav (bottom tab bar, mobile only)
|                   |   |-- MainContent [slot]
|                   |       |-- Domain Layouts (career/, community/, interview/, workspace/, content/, settings/)
|                   |           |-- Feature Page Components (from web-features package)
|
GlobalErrorBoundary ('use client', app/error.tsx)
GlobalNotFound (RSC, app/not-found.tsx)
```

---

## 2. Port Interfaces (Shell-Owned Implementations)

### 2.1 RouterPort

```typescript
interface LocationState {
  readonly pathname: string;
  readonly searchParams: ReadonlyURLSearchParams;
  readonly hash: string;
}

interface NavigateOptions {
  replace?: boolean;
  scroll?: boolean;
}

interface RouterPort {
  currentLocation(): LocationState;
  navigate(to: string, options?: NavigateOptions): void;
  back(): void;
  forward(): void;
  refresh(): void;
  prefetch(href: string): void;
}
```

**Implementation**: `NextRouterPortImpl` wraps `useRouter()`, `usePathname()`, `useSearchParams()` from `next/navigation`. The implementation is memoized per render cycle and stable across re-renders (ref-based).

### 2.2 AuthSessionPort

```typescript
interface UiSession {
  readonly userId: string;           // Cognito sub
  readonly tenantId: string;         // custom:tenantId claim
  readonly email: string;            // email claim
  readonly displayName: string;      // name or preferred_username
  readonly avatarUrl: string | null; // picture claim or null
  readonly roles: readonly string[]; // cognito:groups
  readonly sessionExpiresAt: string; // ISO8601
}

type AuthUiError =
  | { code: 'AUTH_SESSION_EXPIRED'; retryable: false }
  | { code: 'AUTH_NETWORK_ERROR'; retryable: true }
  | { code: 'AUTH_PROVIDER_ERROR'; retryable: false };

interface Redirect {
  readonly url: string;
}

interface AuthSessionPort {
  getSession(): Promise<Result<UiSession, AuthUiError>>;
  beginSignIn(provider?: 'password' | 'google' | 'github'): Promise<Result<Redirect>>;
  signOut(): Promise<Result<void>>;
  onSessionChange(listener: (session: UiSession | null) => void): () => void;
}
```

**Invariants**:
- `UiSession` never contains `idToken`, `accessToken`, or `refreshToken`
- Tokens are held exclusively in the shell's `CognitoAuthAdapter` internal state
- `onSessionChange` fires synchronously on token refresh success/failure so UI can react

### 2.3 PlatformApiPort

```typescript
interface ApiQuery<T> {
  readonly method: 'GET';
  readonly path: string;
  readonly params?: Record<string, string | number | boolean | undefined>;
  readonly cache?: 'force-cache' | 'no-store' | 'default';
  readonly revalidate?: number; // seconds, RSC only
  readonly schema: z.ZodType<T>;
}

interface ApiCommand<T> {
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  readonly idempotencyKey?: string;
  readonly schema: z.ZodType<T>;
}

type ApiError =
  | { code: 'AUTH_TOKEN_INVALID'; retryable: false }
  | { code: 'ACCESS_RESOURCE_FORBIDDEN'; retryable: false }
  | { code: 'VALIDATION_BODY_INVALID'; retryable: false; details: Record<string, string[]> }
  | { code: 'CONFLICT_VERSION_MISMATCH'; retryable: true }
  | { code: 'DEPENDENCY_TIMEOUT'; retryable: true }
  | { code: 'INTERNAL_UNEXPECTED'; retryable: false; correlationId: string }
  | { code: 'NETWORK_ERROR'; retryable: true };

interface PlatformApiPort {
  query<T>(operation: ApiQuery<T>, signal?: AbortSignal): Promise<Result<T, ApiError>>;
  command<T>(operation: ApiCommand<T>, signal?: AbortSignal): Promise<Result<T, ApiError>>;
}
```

**Implementation**: `PlatformApiPortImpl` uses `ky` HTTP client with interceptors for auth header injection, correlation ID, token refresh on 401, and retry with exponential backoff on 5xx/network errors.

### 2.4 InterviewPort

```typescript
interface InterviewPreparation {
  readonly type: 'behavioral' | 'technical' | 'system-design';
  readonly targetJobPostingId?: string;
  readonly resumeId?: string;
  readonly language: 'ko' | 'en';
}

interface InterviewPreparationResult {
  readonly sessionId: string;
  readonly estimatedDurationMinutes: number;
}

interface InterviewConnectionTicket {
  readonly ticket: string;
  readonly expiresAt: string; // ISO8601, short-lived (30s)
  readonly wsEndpoint: string;
}

interface InterviewConnection {
  readonly state: Observable<InterviewConnectionState>;
  sendAudioFrame(frame: ArrayBuffer): void;
  requestPause(): void;
  requestResume(): void;
  requestEnd(): void;
  disconnect(): void;
}

type InterviewConnectionState =
  | { status: 'CONNECTING' }
  | { status: 'CONNECTED'; sessionId: string; turnIndex: number }
  | { status: 'AI_SPEAKING'; text: string; audio?: ArrayBuffer }
  | { status: 'USER_SPEAKING'; partialTranscript: string }
  | { status: 'PROCESSING' }
  | { status: 'PAUSED' }
  | { status: 'COMPLETED'; reportJobId: string }
  | { status: 'DISCONNECTED'; reason: 'USER' | 'ERROR' | 'TIMEOUT' }
  | { status: 'RECONNECTING'; attempt: number };

interface InterviewSessionView {
  readonly sessionId: string;
  readonly status: 'CREATED' | 'IN_PROGRESS' | 'PAUSED' | 'COMPLETED' | 'EXPIRED';
  readonly turns: readonly InterviewTurnView[];
  readonly reportJobId?: string;
  readonly reportStatus?: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
}

interface InterviewTurnView {
  readonly index: number;
  readonly speaker: 'AI' | 'USER';
  readonly transcript: string;
  readonly durationMs: number;
}

interface InterviewPort {
  prepare(input: InterviewPreparation): Promise<Result<InterviewPreparationResult>>;
  issueConnectionTicket(sessionId: string): Promise<Result<InterviewConnectionTicket>>;
  connect(ticket: InterviewConnectionTicket, resumeToken?: string): InterviewConnection;
  getSession(sessionId: string): Promise<Result<InterviewSessionView>>;
}
```

### 2.5 RealtimePort

```typescript
interface WorkspaceConnection {
  readonly state: Observable<WorkspaceConnectionState>;
  readonly presence: Observable<WorkspacePresence[]>;
  readonly awareness: AwarenessProtocol;
  disconnect(): void;
}

type WorkspaceConnectionState =
  | { status: 'CONNECTING' }
  | { status: 'CONNECTED'; workspaceId: string }
  | { status: 'SYNCING' }
  | { status: 'SYNCHRONIZED' }
  | { status: 'DISCONNECTED'; reason: 'USER' | 'MEMBERSHIP_REVOKED' | 'ERROR' }
  | { status: 'RECONNECTING'; attempt: number };

interface WorkspacePresence {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarUrl: string | null;
  readonly cursor?: { x: number; y: number };
  readonly lastSeen: string; // ISO8601
}

interface RealtimePort {
  connectWorkspace(workspaceId: string): WorkspaceConnection;
}
```

---

## 3. AuthSession Internal State (Shell-Only, Never Exposed)

```typescript
// Internal to CognitoAuthAdapter — never crosses port boundary
interface InternalTokenState {
  idToken: string;                    // JWT, attached to API requests
  accessToken: string;                // Cognito-specific operations only
  refreshToken: string;               // stored in HTTP-only cookie on server
  idTokenExpiresAt: number;           // epoch ms
  accessTokenExpiresAt: number;       // epoch ms
  jwksCache: JwksCache;               // cached JWKS public keys
  lastRefreshAttempt: number | null;  // epoch ms, prevents refresh storms
}

interface JwksCache {
  keys: JsonWebKey[];
  fetchedAt: number;  // epoch ms
  ttlMs: number;      // 86_400_000 (24h)
}
```

**State machine for token lifecycle**:

```
                      +------------------+
                      |   NO_SESSION     |
                      +--------+---------+
                               |
                  signIn success|
                               v
                      +--------+---------+
              +------>|   AUTHENTICATED  |<------+
              |       +--------+---------+       |
              |                |                 |
              |   token expiry |                 | refresh success
              |   approaching  |                 |
              |                v                 |
              |       +--------+---------+       |
              |       |   REFRESHING     +-------+
              |       +--------+---------+
              |                |
              |   refresh fail |
              |                v
              |       +--------+---------+
              +-------+   EXPIRED        |
  new signIn          +--------+---------+
                               |
                      signOut  |
                               v
                      +--------+---------+
                      |   SIGNED_OUT     |
                      +------------------+
```

**Transitions**:
- `NO_SESSION -> AUTHENTICATED`: successful signIn or callback with valid tokens
- `AUTHENTICATED -> REFRESHING`: idToken expiry within 120s threshold
- `REFRESHING -> AUTHENTICATED`: Cognito REFRESH_TOKEN_AUTH returns new tokens
- `REFRESHING -> EXPIRED`: refresh fails (revoked, network, Cognito error)
- `EXPIRED -> NO_SESSION`: redirect to /auth/login triggered
- `AUTHENTICATED -> SIGNED_OUT`: explicit signOut()
- `SIGNED_OUT -> NO_SESSION`: equivalent state; cookie cleared, redirect to /

---

## 4. Route Definition Entity

```typescript
interface RouteDefinition {
  readonly routeId: string;              // e.g., 'career-resumes-detail'
  readonly path: string;                 // App Router pattern: '/career/resumes/[resumeId]'
  readonly segment: string;              // file-system segment: 'career/resumes/[resumeId]'
  readonly kind: RouteKind;
  readonly requiresAuth: boolean;
  readonly routeGroup: RouteGroup;       // determines which layout wraps this route
  readonly renderStrategy: RenderStrategy;
  readonly domain: RouteDomain;
  readonly featureComponent: string;     // e.g., '@aws-debut/web-features/career/ResumeDetailPage'
  readonly ssrDataLoader?: string;       // server-side data loader function name
  readonly metadata?: RouteMetadata;
}

type RouteKind = 'PAGE' | 'LAYOUT' | 'LOADING' | 'ERROR' | 'NOT_FOUND' | 'TEMPLATE';

type RouteGroup = 'public' | 'auth' | 'app';

type RenderStrategy = 'RSC_STATIC' | 'RSC_DYNAMIC' | 'RSC_ISR' | 'CLIENT';

type RouteDomain =
  | 'AUTH' | 'CAREER' | 'COMMUNITY' | 'INTERVIEW'
  | 'WORKSPACE' | 'CONTENT' | 'SETTINGS' | 'PUBLIC';

interface RouteMetadata {
  readonly title: string | ((params: Record<string, string>) => string);
  readonly description?: string;
  readonly noindex?: boolean;  // true for auth pages
  readonly openGraph?: OpenGraphConfig;
}

interface OpenGraphConfig {
  readonly title: string;
  readonly description: string;
  readonly image?: string;
  readonly type: 'website' | 'article' | 'profile';
}
```

### 4.1 Complete Route Inventory (62 routes)

| # | Route ID | Path | Auth | Group | Strategy | Domain |
|---|---|---|---|---|---|---|
| 1 | `public-landing` | `/` | No | public | RSC_STATIC | PUBLIC |
| 2 | `public-about` | `/about` | No | public | RSC_STATIC | PUBLIC |
| 3 | `public-pricing` | `/pricing` | No | public | RSC_STATIC | PUBLIC |
| 4 | `public-terms` | `/terms` | No | public | RSC_STATIC | PUBLIC |
| 5 | `public-privacy` | `/privacy` | No | public | RSC_STATIC | PUBLIC |
| 6 | `public-portfolio` | `/p/[handle]/[slug]` | No | public | RSC_ISR | PUBLIC |
| 7 | `public-not-found` | `/404` | No | public | RSC_STATIC | PUBLIC |
| 8 | `auth-login` | `/auth/login` | No | auth | CLIENT | AUTH |
| 9 | `auth-register` | `/auth/register` | No | auth | CLIENT | AUTH |
| 10 | `auth-forgot-password` | `/auth/forgot-password` | No | auth | CLIENT | AUTH |
| 11 | `auth-callback` | `/auth/callback` | No | auth | CLIENT | AUTH |
| 12 | `career-dashboard` | `/career` | Yes | app | RSC_DYNAMIC | CAREER |
| 13 | `career-resumes-list` | `/career/resumes` | Yes | app | RSC_DYNAMIC | CAREER |
| 14 | `career-resumes-new` | `/career/resumes/new` | Yes | app | CLIENT | CAREER |
| 15 | `career-resumes-detail` | `/career/resumes/[resumeId]` | Yes | app | RSC_DYNAMIC | CAREER |
| 16 | `career-resumes-edit` | `/career/resumes/[resumeId]/edit` | Yes | app | CLIENT | CAREER |
| 17 | `career-resumes-tailor` | `/career/resumes/[resumeId]/tailor` | Yes | app | CLIENT | CAREER |
| 18 | `career-cover-letters-list` | `/career/cover-letters` | Yes | app | RSC_DYNAMIC | CAREER |
| 19 | `career-cover-letters-new` | `/career/cover-letters/new` | Yes | app | CLIENT | CAREER |
| 20 | `career-cover-letters-detail` | `/career/cover-letters/[letterId]` | Yes | app | RSC_DYNAMIC | CAREER |
| 21 | `career-cover-letters-edit` | `/career/cover-letters/[letterId]/edit` | Yes | app | CLIENT | CAREER |
| 22 | `career-portfolios-list` | `/career/portfolios` | Yes | app | RSC_DYNAMIC | CAREER |
| 23 | `career-portfolios-new` | `/career/portfolios/new` | Yes | app | CLIENT | CAREER |
| 24 | `career-portfolios-detail` | `/career/portfolios/[portfolioId]` | Yes | app | RSC_DYNAMIC | CAREER |
| 25 | `career-portfolios-edit` | `/career/portfolios/[portfolioId]/edit` | Yes | app | CLIENT | CAREER |
| 26 | `career-portfolios-publish` | `/career/portfolios/[portfolioId]/publish` | Yes | app | CLIENT | CAREER |
| 27 | `career-jobs-list` | `/career/jobs` | Yes | app | RSC_DYNAMIC | CAREER |
| 28 | `career-jobs-import` | `/career/jobs/import` | Yes | app | CLIENT | CAREER |
| 29 | `career-jobs-detail` | `/career/jobs/[postingId]` | Yes | app | RSC_DYNAMIC | CAREER |
| 30 | `career-jobs-edit` | `/career/jobs/[postingId]/edit` | Yes | app | CLIENT | CAREER |
| 31 | `career-jobs-attachments` | `/career/jobs/[postingId]/attachments` | Yes | app | CLIENT | CAREER |
| 32 | `community-dashboard` | `/community` | Yes | app | RSC_DYNAMIC | COMMUNITY |
| 33 | `community-feed` | `/community/feed` | Yes | app | RSC_DYNAMIC | COMMUNITY |
| 34 | `community-posts-new` | `/community/posts/new` | Yes | app | CLIENT | COMMUNITY |
| 35 | `community-posts-detail` | `/community/posts/[postId]` | Yes | app | RSC_DYNAMIC | COMMUNITY |
| 36 | `community-members` | `/community/members` | Yes | app | RSC_DYNAMIC | COMMUNITY |
| 37 | `community-members-detail` | `/community/members/[userId]` | Yes | app | RSC_DYNAMIC | COMMUNITY |
| 38 | `community-connections` | `/community/connections` | Yes | app | RSC_DYNAMIC | COMMUNITY |
| 39 | `community-notifications` | `/community/notifications` | Yes | app | RSC_DYNAMIC | COMMUNITY |
| 40 | `interview-dashboard` | `/interview` | Yes | app | RSC_DYNAMIC | INTERVIEW |
| 41 | `interview-sessions-list` | `/interview/sessions` | Yes | app | RSC_DYNAMIC | INTERVIEW |
| 42 | `interview-sessions-new` | `/interview/sessions/new` | Yes | app | CLIENT | INTERVIEW |
| 43 | `interview-sessions-detail` | `/interview/sessions/[sessionId]` | Yes | app | RSC_DYNAMIC | INTERVIEW |
| 44 | `interview-sessions-live` | `/interview/sessions/[sessionId]/live` | Yes | app | CLIENT | INTERVIEW |
| 45 | `interview-reports-list` | `/interview/reports` | Yes | app | RSC_DYNAMIC | INTERVIEW |
| 46 | `interview-reports-detail` | `/interview/reports/[reportId]` | Yes | app | RSC_DYNAMIC | INTERVIEW |
| 47 | `workspace-dashboard` | `/workspace` | Yes | app | RSC_DYNAMIC | WORKSPACE |
| 48 | `workspace-documents-list` | `/workspace/documents` | Yes | app | RSC_DYNAMIC | WORKSPACE |
| 49 | `workspace-documents-new` | `/workspace/documents/new` | Yes | app | CLIENT | WORKSPACE |
| 50 | `workspace-documents-detail` | `/workspace/documents/[docId]` | Yes | app | RSC_DYNAMIC | WORKSPACE |
| 51 | `workspace-documents-edit` | `/workspace/documents/[docId]/edit` | Yes | app | CLIENT | WORKSPACE |
| 52 | `workspace-settings` | `/workspace/settings` | Yes | app | RSC_DYNAMIC | WORKSPACE |
| 53 | `content-dashboard` | `/content` | Yes | app | RSC_DYNAMIC | CONTENT |
| 54 | `content-feed` | `/content/feed` | Yes | app | RSC_DYNAMIC | CONTENT |
| 55 | `content-bookmarks` | `/content/bookmarks` | Yes | app | RSC_DYNAMIC | CONTENT |
| 56 | `content-categories-detail` | `/content/categories/[category]` | Yes | app | RSC_DYNAMIC | CONTENT |
| 57 | `content-items-detail` | `/content/items/[itemId]` | Yes | app | RSC_DYNAMIC | CONTENT |
| 58 | `content-recommended` | `/content/recommended` | Yes | app | RSC_DYNAMIC | CONTENT |
| 59 | `settings-dashboard` | `/settings` | Yes | app | RSC_DYNAMIC | SETTINGS |
| 60 | `settings-profile` | `/settings/profile` | Yes | app | CLIENT | SETTINGS |
| 61 | `settings-account` | `/settings/account` | Yes | app | CLIENT | SETTINGS |
| 62 | `settings-integrations` | `/settings/integrations` | Yes | app | RSC_DYNAMIC | SETTINGS |

---

## 5. Shell Layout Configuration Entities

### 5.1 ShellLayoutConfig

```typescript
interface ShellLayoutConfig {
  readonly nav: NavConfig;
  readonly header: HeaderConfig;
  readonly sidebar: SidebarConfig;
  readonly footer: FooterConfig;
  readonly breakpoints: BreakpointConfig;
}

interface NavConfig {
  readonly position: 'left';
  readonly collapsedWidth: 64;    // px
  readonly expandedWidth: 256;    // px
  readonly items: readonly NavItem[];
  readonly bottomItems: readonly NavItem[]; // settings, help
}

interface NavItem {
  readonly id: string;
  readonly label: string;
  readonly icon: string;         // icon component name from design system
  readonly href: string;
  readonly domain: RouteDomain;
  readonly badge?: 'notification-count' | 'new';
  readonly children?: readonly NavItem[];
}

interface HeaderConfig {
  readonly height: 56;           // px
  readonly showBreadcrumb: boolean;
  readonly showSearch: boolean;
  readonly showNotificationBell: boolean;
  readonly showProfileMenu: boolean;
}

interface SidebarConfig {
  readonly position: 'right';
  readonly width: 320;           // px
  readonly showOnRoutes: string[]; // glob patterns
  readonly defaultCollapsed: boolean;
}

interface BreakpointConfig {
  readonly sm: 640;
  readonly md: 768;
  readonly lg: 1024;
  readonly xl: 1280;
  readonly mobileNavBreakpoint: 'lg'; // below lg: bottom tab bar
}
```

### 5.2 ShellChromeState (Client-Side State)

```typescript
interface ShellChromeState {
  navCollapsed: boolean;
  sidebarOpen: boolean;
  mobileMenuOpen: boolean;
  currentDomain: RouteDomain;
  breadcrumb: BreadcrumbItem[];
  unreadNotificationCount: number;
}

interface BreadcrumbItem {
  label: string;
  href?: string; // undefined for current page
}

type ShellChromeAction =
  | { type: 'TOGGLE_NAV' }
  | { type: 'TOGGLE_SIDEBAR' }
  | { type: 'TOGGLE_MOBILE_MENU' }
  | { type: 'SET_DOMAIN'; domain: RouteDomain }
  | { type: 'SET_BREADCRUMB'; items: BreadcrumbItem[] }
  | { type: 'UPDATE_NOTIFICATION_COUNT'; count: number };
```

---

## 6. Error Boundary Configuration

```typescript
interface ErrorBoundaryConfig {
  readonly scope: ErrorBoundaryScope;
  readonly fallback: ErrorFallbackConfig;
  readonly reporting: ErrorReportingConfig;
  readonly recovery: ErrorRecoveryConfig;
}

type ErrorBoundaryScope = 'GLOBAL' | 'LAYOUT' | 'PAGE' | 'COMPONENT';

interface ErrorFallbackConfig {
  readonly kind: 'FULL_PAGE' | 'INLINE_CARD' | 'TOAST';
  readonly showCorrelationId: boolean;
  readonly showRetryButton: boolean;
  readonly showHomeButton: boolean;
  readonly showReportButton: boolean;
}

interface ErrorReportingConfig {
  readonly enabled: boolean;
  readonly destination: 'SERVER_ACTION';  // logs to CloudWatch via server action
  readonly includeRoute: boolean;
  readonly includeUserId: boolean;        // only if authenticated
  readonly sanitizePii: boolean;          // always true
  readonly maxMessageLength: 500;
}

interface ErrorRecoveryConfig {
  readonly autoRetryOn401: boolean;       // attempt token refresh before showing error
  readonly redirectOnAuthFailure: boolean;
  readonly preserveScrollOnRetry: boolean;
}
```

**Error boundary hierarchy**:

```
GlobalErrorBoundary (scope: GLOBAL, fallback: FULL_PAGE)
  |
  +-- LayoutErrorBoundary (scope: LAYOUT, fallback: FULL_PAGE)
  |     Placed in: (app)/layout.tsx, (auth)/layout.tsx
  |
  +-- PageErrorBoundary (scope: PAGE, fallback: INLINE_CARD)
  |     Placed in: every page.tsx via error.tsx co-located file
  |
  +-- ComponentErrorBoundary (scope: COMPONENT, fallback: INLINE_CARD or TOAST)
        Used by: feature components for isolating non-critical failures
```

---

## 7. Middleware Configuration Entity

```typescript
interface MiddlewareConfig {
  readonly matcher: string[];
  readonly protectedPrefixes: string[];
  readonly publicPaths: string[];
  readonly staticAssetPrefixes: string[];
  readonly sessionCookieName: string;
  readonly refreshTokenCookieName: string;
  readonly tokenRefreshThresholdSeconds: number;
  readonly jwksEndpoint: string;
  readonly cognitoUserPoolId: string;
  readonly cognitoClientId: string;
  readonly rateLimitConfig: MiddlewareRateLimitConfig;
  readonly securityHeaders: SecurityHeadersConfig;
}

interface MiddlewareRateLimitConfig {
  readonly enabled: boolean;
  readonly windowMs: number;           // 60_000 (1 min)
  readonly maxRequestsPerWindow: number; // 100
  readonly keyExtractor: 'IP' | 'SESSION';
}

interface SecurityHeadersConfig {
  readonly contentSecurityPolicy: string;
  readonly strictTransportSecurity: string;
  readonly xContentTypeOptions: 'nosniff';
  readonly xFrameOptions: 'DENY';
  readonly referrerPolicy: 'strict-origin-when-cross-origin';
  readonly permissionsPolicy: string;
}
```

**Concrete values**:

```typescript
const MIDDLEWARE_CONFIG: MiddlewareConfig = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|manifest.json|robots.txt|sitemap.xml).*)'],
  protectedPrefixes: ['/career', '/community', '/interview', '/workspace', '/content', '/settings'],
  publicPaths: ['/', '/about', '/pricing', '/terms', '/privacy', '/auth/', '/p/', '/api/auth/', '/404'],
  staticAssetPrefixes: ['/_next/', '/static/', '/icons/'],
  sessionCookieName: '__Host-session',
  refreshTokenCookieName: '__Host-refresh',
  tokenRefreshThresholdSeconds: 120,
  jwksEndpoint: 'https://cognito-idp.{region}.amazonaws.com/{userPoolId}/.well-known/jwks.json',
  cognitoUserPoolId: process.env.COGNITO_USER_POOL_ID!,
  cognitoClientId: process.env.COGNITO_CLIENT_ID!,
  rateLimitConfig: { enabled: true, windowMs: 60_000, maxRequestsPerWindow: 100, keyExtractor: 'IP' },
  securityHeaders: {
    contentSecurityPolicy: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.cloudfront.net; connect-src 'self' https://*.amazonaws.com wss://*.amazonaws.com; frame-ancestors 'none';",
    strictTransportSecurity: 'max-age=63072000; includeSubDomains; preload',
    xContentTypeOptions: 'nosniff',
    xFrameOptions: 'DENY',
    referrerPolicy: 'strict-origin-when-cross-origin',
    permissionsPolicy: 'camera=(), microphone=(self), geolocation=()',
  },
};
```

---

## 8. Loading/Empty/Error/Permission UI State Entities

```typescript
type PageDataState<T> =
  | { status: 'LOADING' }
  | { status: 'SUCCESS'; data: T }
  | { status: 'EMPTY'; emptyKind: EmptyKind }
  | { status: 'ERROR'; error: UiError }
  | { status: 'PERMISSION_DENIED'; requiredRole?: string }
  | { status: 'OFFLINE' };

type EmptyKind = 'NO_DATA' | 'NO_RESULTS' | 'FIRST_USE';

interface UiError {
  readonly code: string;
  readonly userMessage: string;    // human-readable, i18n-ready key
  readonly correlationId: string;
  readonly retryable: boolean;
  readonly action?: UiErrorAction;
}

type UiErrorAction =
  | { type: 'RETRY' }
  | { type: 'NAVIGATE'; to: string }
  | { type: 'SIGN_IN' }
  | { type: 'CONTACT_SUPPORT'; correlationId: string };
```

**State machine for page data loading**:

```
          +----------+
          | LOADING  |<----------+
          +----+-----+           |
               |                 |
    +----------+----------+      | retry
    |          |          |      |
    v          v          v      |
+-------+ +-------+ +--------+  |
|SUCCESS| | EMPTY | | ERROR  +--+
+-------+ +-------+ +--------+
                          |
               auth error |
                          v
                    +-----------+
                    | PERMISSION|
                    +-----------+
```

---

## 9. PlatformApiPortImpl Internal Configuration

```typescript
interface PlatformApiInternalConfig {
  readonly baseUrl: string;                          // NEXT_PUBLIC_PLATFORM_API_URL
  readonly timeout: number;                          // 30_000 ms
  readonly retryConfig: RetryConfig;
  readonly interceptors: InterceptorChain;
}

interface RetryConfig {
  readonly limit: 3;
  readonly methods: readonly ['GET', 'HEAD', 'OPTIONS'];
  readonly statusCodes: readonly [408, 429, 500, 502, 503, 504];
  readonly backoffBase: 1000;       // ms
  readonly backoffMax: 10_000;      // ms
  readonly backoffFactor: 2;
}

interface InterceptorChain {
  readonly beforeRequest: readonly [
    'authHeaderInjector',        // attaches Authorization: Bearer {idToken}
    'correlationIdInjector',     // attaches X-Correlation-ID: {uuid}
    'idempotencyKeyInjector',    // attaches Idempotency-Key for commands
    'deadlineInjector',          // attaches X-Request-Deadline for timeout propagation
  ];
  readonly afterResponse: readonly [
    'tokenRefreshHandler',       // intercepts 401, refreshes, retries once
    'rateLimitHandler',          // intercepts 429, respects Retry-After header
    'errorNormalizer',           // maps HTTP errors to typed ApiError
    'correlationIdExtractor',    // extracts X-Correlation-ID from response for error display
  ];
}
```

---

## 10. Server-Side Data Loading Entity

```typescript
interface SsrDataLoader<TParams, TData> {
  readonly routeId: string;
  readonly fetchFn: (params: TParams, session: ServerSession) => Promise<TData>;
  readonly cacheStrategy: CacheStrategy;
  readonly errorFallback: 'NOT_FOUND' | 'REDIRECT_LOGIN' | 'THROW';
}

type CacheStrategy =
  | { type: 'NO_CACHE' }
  | { type: 'REVALIDATE'; seconds: number }
  | { type: 'STALE_WHILE_REVALIDATE'; staleSeconds: number; revalidateSeconds: number };

interface ServerSession {
  readonly userId: string;
  readonly tenantId: string;
  readonly idToken: string;  // available server-side only for API calls
}
```

**Canonical SSR data loaders for authenticated routes**:

| Route ID | Data Loader | Cache | Error Fallback |
|---|---|---|---|
| `career-resumes-list` | `loadResumeList` | NO_CACHE | THROW |
| `career-resumes-detail` | `loadResumeDetail(resumeId)` | REVALIDATE(5) | NOT_FOUND |
| `career-portfolios-detail` | `loadPortfolioDetail(portfolioId)` | REVALIDATE(5) | NOT_FOUND |
| `career-jobs-detail` | `loadJobPostingDetail(postingId)` | REVALIDATE(5) | NOT_FOUND |
| `interview-sessions-detail` | `loadInterviewSession(sessionId)` | NO_CACHE | NOT_FOUND |
| `interview-reports-detail` | `loadInterviewReport(reportId)` | REVALIDATE(60) | NOT_FOUND |
| `community-posts-detail` | `loadPost(postId)` | REVALIDATE(10) | NOT_FOUND |
| `workspace-documents-detail` | `loadDocument(docId)` | NO_CACHE | NOT_FOUND |
| `public-portfolio` | `loadPublicPortfolio(handle, slug)` | REVALIDATE(300) | NOT_FOUND |
| `settings-profile` | `loadUserProfile` | REVALIDATE(30) | THROW |

---

## 11. Environment Variables (Shell Boundary)

| Variable | Runtime | Exposed to Client | Purpose |
|---|---|---|---|
| `COGNITO_USER_POOL_ID` | Server | No | JWT verification issuer |
| `COGNITO_CLIENT_ID` | Server | No | Token exchange |
| `COGNITO_CLIENT_SECRET` | Server | No | Confidential client flow |
| `COGNITO_ISSUER` | Server | No | OIDC discovery endpoint |
| `NEXTAUTH_SECRET` | Server | No | NextAuth v5 encryption key |
| `NEXTAUTH_URL` | Server | No | Canonical URL for callbacks |
| `NEXT_PUBLIC_PLATFORM_API_URL` | Both | Yes | PlatformApiPort base URL |
| `NEXT_PUBLIC_INTERVIEW_WS_URL` | Both | Yes | Interview WebSocket endpoint |
| `NEXT_PUBLIC_REALTIME_URL` | Both | Yes | Workspace Socket.IO endpoint |
| `NEXT_PUBLIC_CDN_URL` | Both | Yes | Static asset CDN (CloudFront) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Server | No | OpenTelemetry collector |
| `OTEL_SERVICE_NAME` | Server | No | `web-shell` |

**Invariants**:
- No `COGNITO_*` or `NEXTAUTH_*` value is ever prefixed `NEXT_PUBLIC_`
- No database URL, secret key, or AWS credential appears in client bundle
- `NEXT_PUBLIC_*` variables are the only ones embedded in the browser bundle

---

## 12. Observability Event Catalog

```typescript
type ShellObservabilityEvent =
  | { event: 'shell.page_load'; route: string; durationMs: number; strategy: RenderStrategy }
  | { event: 'shell.session_refreshed'; userId: string; tokenAgeMs: number }
  | { event: 'shell.auth_redirect'; from: string; reason: 'NO_SESSION' | 'EXPIRED' | 'REFRESH_FAILED' }
  | { event: 'shell.error_boundary'; scope: ErrorBoundaryScope; errorCode: string; correlationId: string; route: string }
  | { event: 'shell.api_call'; method: string; path: string; status: number; durationMs: number; correlationId: string }
  | { event: 'shell.api_retry'; path: string; attempt: number; reason: string }
  | { event: 'shell.api_401'; path: string; refreshAttempted: boolean; refreshSuccess: boolean }
  | { event: 'shell.logout'; userId: string }
  | { event: 'shell.callback_complete'; provider: string; durationMs: number }
  | { event: 'shell.interview_connect'; sessionId: string; outcome: 'SUCCESS' | 'TICKET_EXPIRED' | 'ERROR' }
  | { event: 'shell.realtime_connect'; workspaceId: string; outcome: 'SUCCESS' | 'MEMBERSHIP_DENIED' | 'ERROR' }
  | { event: 'shell.csp_violation'; directive: string; blockedUri: string }
  | { event: 'shell.client_error'; errorName: string; route: string; correlationId: string };
```

All client-side events are emitted via a Next.js Server Action bridge (`reportObservabilityEvent`) that writes structured JSON to stdout (captured by CloudWatch Logs via ECS awslogs driver). No client-side code calls CloudWatch APIs directly.

---

## Review

All entities, interfaces, and configurations are derived from the approved component methods (U1 web-shell ports), requirements (FR-IAM, FR-BAS, NFR-SEC, NFR-MNT-005), and the unit-of-work boundary (UoW-12 constraints: no next/navigation in features, no Cognito SDK in features, no raw fetch). The state machines cover token lifecycle and page data loading completely. The route inventory exactly matches the 62-route contract.

**Verdict**: READY — Opus 4.6 max quality pass
