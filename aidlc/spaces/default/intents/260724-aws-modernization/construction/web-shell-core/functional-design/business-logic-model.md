# Business Logic Model — web-shell-core

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-12-web-shell-core.md` |
| Requirements | `inception/requirements-analysis/requirements.md` |
| Components | `inception/application-design/components.md` |
| Component Methods | `inception/application-design/component-methods.md` |
| Services | `inception/application-design/services.md` |

---

## Overview

The web-shell-core implements three primary concerns: (1) the Next.js App Router structure that hosts 62 routes with shared layouts, (2) the Cognito authentication adapter that provides session management, token refresh, and auth callbacks, and (3) the port injection layer that provides `RouterPort`, `AuthSessionPort`, and `PlatformApiPortImpl` to feature components via React Context.

---

## Application Directory Structure

```
app/
  layout.tsx              <- Root layout (providers, fonts, global CSS)
  error.tsx               <- Global error boundary
  not-found.tsx           <- Global 404
  (public)/               <- Route group: public pages (no auth)
    page.tsx              <- Landing /
    about/page.tsx
    pricing/page.tsx
    terms/page.tsx
    privacy/page.tsx
    p/[handle]/[slug]/
      page.tsx            <- Public portfolio view (PublicPortfolioQuery)
  (auth)/                 <- Route group: auth pages (no shell nav)
    layout.tsx
    login/page.tsx
    register/page.tsx
    forgot-password/page.tsx
    callback/page.tsx
  (app)/                  <- Route group: authenticated shell
    layout.tsx            <- Shell layout (nav, sidebar, header)
    career/...            <- 20 career routes
    community/...         <- 8 community routes
    interview/...         <- 7 interview routes
    workspace/...         <- 6 workspace routes
    content/...           <- 6 content routes
    settings/...          <- 4 settings routes
middleware.ts             <- Auth check for protected routes
```

---

## Middleware: Auth Gate Flow

```
FILE: middleware.ts

RUNS ON: every request matching matcher = ['/(app)/.*', '/career/.*', '/community/.*', ...]

LOGIC:
  request = incoming NextRequest

  1. EXTRACT session token:
     token = request.cookies.get(SESSION_COOKIE_NAME)?.value

  2. IF token IS NULL:
     returnUrl = encodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)
     RETURN NextResponse.redirect('/auth/login?returnUrl=' + returnUrl)

  3. VERIFY token (fast path: JWT signature check without network call):
     payload = verifyJwt(token, COGNITO_JWKS_URL)
     IF invalid or expired:
       IF request.cookies.get(REFRESH_TOKEN_COOKIE):
         # Attempt server-side refresh
         newTokens = await cognitoClient.refreshToken(refreshToken)
         IF success:
           response = NextResponse.next()
           response.cookies.set(SESSION_COOKIE_NAME, newTokens.idToken, {
             httpOnly: true, secure: true, sameSite: 'strict',
             maxAge: newTokens.expiresIn })
           RETURN response
         ELSE:
           RETURN redirect to /auth/login
       ELSE:
         RETURN redirect to /auth/login

  4. IF token valid:
     Attach userId to request headers (x-user-id) for server components
     RETURN NextResponse.next()
```

The middleware uses JWKS-based JWT verification with cached public keys (refreshed every 24 h). No Cognito API call is made on the happy path.

---

## Root Layout: Provider Injection

```
FILE: app/layout.tsx  (RSC)

EXPORTS: default RootLayout({ children })

  1. SETUP fonts and global styles (server-side; no client JS)
  2. RETURN:
     <html lang="en">
       <body>
         <Providers>  <- 'use client' boundary
           {children}
         </Providers>
       </body>
     </html>

FILE: app/providers.tsx  ('use client')

SETUP:
  1. CREATE RouterPortImpl = useMemo(() => new NextRouterPortImpl(), [])
  2. CREATE AuthSessionPortImpl = useMemo(() => new CognitoAuthSessionPortImpl(), [])
  3. CREATE PlatformApiPortImpl = useMemo(() =>
       new PlatformApiPortImpl({ baseUrl: process.env.NEXT_PUBLIC_PLATFORM_API_URL }),
       [])

INJECT via Context:
  <RouterContext.Provider value={RouterPortImpl}>
    <AuthSessionContext.Provider value={AuthSessionPortImpl}>
      <PlatformApiContext.Provider value={PlatformApiPortImpl}>
        {children}
      </PlatformApiContext.Provider>
    </AuthSessionContext.Provider>
  </RouterContext.Provider>
```

---

## Authenticated Shell Layout

```
FILE: app/(app)/layout.tsx  (RSC)

LOGIC:
  1. GET auth session: session = await getAuthSession() [server-side]
     IF session IS NULL: redirect('/auth/login')

  2. FETCH user profile for nav (name, avatar) via server-side PlatformApiPortImpl
     # Cached with Next.js fetch cache (stale-while-revalidate 60 s)

  3. RETURN:
     <ShellLayout
       userProfile={profile}
       nav={<ShellNav activeSegment={currentSegment} />}
       sidebar={<ShellSidebar />}
     >
       {children}
     </ShellLayout>

ShellLayout ('use client'):
  - Renders responsive nav, sidebar, main content area
  - Handles mobile sidebar toggle state
  - Uses design system tokens for layout; no hardcoded colors
```

---

## Cognito Auth Adapter

```
CLASS: CognitoAuthAdapter

IMPLEMENTS: AuthSessionPort

METHODS:

  async getSession(): Promise<AuthSession | null>
    1. READ idToken from secure storage (server: cookie; client: memory)
    2. IF null: RETURN null
    3. VERIFY JWT signature (JWKS cache)
    4. IF expired: attempt refresh
    5. PARSE claims: userId=sub, tenantId=custom:tenantId, email, roles=cognito:groups
    6. RETURN AuthSession (no idToken or accessToken in the returned object)

  async signIn(email, password): Promise<void>
    1. CALL Cognito InitiateAuth (USER_PASSWORD_AUTH flow)
    2. ON success: store idToken, refreshToken in HTTP-only cookies
    3. NAVIGATE to returnUrl or /career
    4. ON MFA challenge: NAVIGATE to /auth/mfa

  async signOut(): Promise<void>
    1. CALL Cognito RevokeToken (revoke refresh token)
    2. DELETE session cookies
    3. CLEAR in-memory token state
    4. NAVIGATE to /

  async refreshTokens(): Promise<boolean>
    1. READ refreshToken from HTTP-only cookie
    2. IF null: RETURN false
    3. CALL Cognito InitiateAuth (REFRESH_TOKEN_AUTH flow)
    4. ON success: store new idToken in session; RETURN true
    5. ON failure: DELETE all cookies; RETURN false

  async handleCallback(code: string): Promise<void>
    # OAuth2 callback from Cognito Hosted UI
    1. EXCHANGE code for tokens (TOKEN endpoint)
    2. STORE idToken, refreshToken in HTTP-only cookies
    3. NAVIGATE to returnUrl from state parameter or /career
```

---

## PlatformApiPort Implementation

```
CLASS: PlatformApiPortImpl (in providers.tsx, 'use client')

CONSTRUCTOR:
  this.client = ky.create({
    prefixUrl: baseUrl,
    credentials: 'include',
    timeout: 30000,
    retry: {
      limit: 3,
      methods: ['get'],
      statusCodes: [408, 429, 500, 502, 503, 504],
      backoffLimit: 10000
    },
    hooks: {
      beforeRequest: [
        // Attach Authorization header
        async (request) => {
          token = await authSessionPort.getSession()?.idToken
          IF token: request.headers.set('Authorization', 'Bearer ' + token)
          // Attach correlation ID
          request.headers.set('X-Correlation-ID', crypto.randomUUID())
        }
      ],
      afterResponse: [
        // Handle 401 — token expired mid-session
        async (request, options, response) => {
          IF response.status == 401:
            refreshed = await authSessionPort.refreshTokens()
            IF refreshed:
              return ky(request)  // retry with new token
            ELSE:
              router.navigate('/auth/login')
              throw new AuthExpiredError()
        }
      ]
    }
  })

METHODS:
  All methods are thin wrappers over this.client.get/.post/.put/.patch/.delete
  They return typed response objects (generated from OpenAPI spec)
  They do not contain business logic
  They map HTTP errors to typed error objects before throwing
```

---

## Public Portfolio Route Handler

```
FILE: app/(public)/p/[handle]/[slug]/page.tsx  (RSC)

LOGIC:
  1. FETCH PublicPortfolioQuery from platform-api:
     data = await fetch(`/api/v1/public/portfolio/${handle}/${slug}`,
       { next: { revalidate: 300 } })  // CDN-level cache + Next.js ISR

  2. IF 404: notFound() [renders not-found.tsx]

  3. GENERATE metadata:
     return {
       title: data.seoTitle || data.title,
       description: data.seoDescription,
       openGraph: { title, description, url: `/p/${handle}/${slug}` }
     }

  4. RENDER <PublicPortfolioPage data={data.snapshotData} />
     # PublicPortfolioPage is in web-features (framework-neutral React)
     # No auth required for this route
```

---

## Error Boundary: Global Handler

```
FILE: app/error.tsx  ('use client')

RENDERS: user-friendly error page

LOGIC:
  useEffect(() => {
    1. logErrorToObservability({
         correlationId: generateCorrelationId(),  // stable within session
         route: window.location.pathname,
         errorName: error.name,
         errorMessage: sanitize(error.message),  // strip any PII patterns
         timestamp: new Date().toISOString()
       })
    # logErrorToObservability is a Next.js server action
    # Never logs raw stack trace or user data
  }, [error])

  RENDER:
    <ErrorPage
      title="Something went wrong"
      message="We're working on fixing this. Please try again."
      correlationId={correlationId}  // shown to user for support
      actions={[
        <RetryButton onClick={reset} />,
        <HomeButton />
      ]}
    />
```

---

## Route Inventory Test

```
FILE: __tests__/routes.test.ts

LOGIC:
  1. IMPORT routeRegistry from app/route-registry.ts
  2. SCAN app/ directory for all page.tsx files
  3. BUILD appPaths from file paths
  4. BUILD registryPaths from routeRegistry

  ASSERT:
    appPaths.length == 62
    registryPaths.length == 62
    symmetric_difference(appPaths, registryPaths) == empty set

  EACH route must have:
    - requiresAuth is a boolean
    - layout is a valid enum value
    - domain matches the path prefix

  FAIL if any route lacks a test in route-coverage.test.ts
```

---

## Observability Events

| Event | Trigger |
|---|---|
| `shell.session_refreshed` | Token refresh via middleware or interceptor |
| `shell.auth_redirect` | Unauthenticated request redirected to login |
| `shell.error_boundary_triggered` | Global error.tsx rendered |
| `shell.api_401` | API 401 intercepted |
| `shell.logout` | User signs out |
| `shell.callback_complete` | OAuth callback processed |

All events are emitted via a server action that writes to CloudWatch Logs. Client-side events go through the server action bridge to avoid CORS issues with direct CloudWatch access.

---

## Review

**Verdict**: READY (gate: false — per-unit iteration, no gate at this step)
