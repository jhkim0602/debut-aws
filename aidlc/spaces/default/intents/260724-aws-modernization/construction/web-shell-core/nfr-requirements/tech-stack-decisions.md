# Tech Stack Decisions — web-shell-core

## Document Status

| Field | Value |
|---|---|
| Unit | web-shell-core |
| Phase | Construction / NFR Requirements |
| Kind | UI (Next.js 15 App Router shell) |
| Depth | Comprehensive |
| Decision Authority | Architecture + User approval |

---

## 1. Runtime and Language

### 1.1 Node.js Runtime

| Aspect | Decision |
|---|---|
| Runtime | Node.js 22.x LTS (Active LTS as of 2025-10) |
| Rationale | Next.js 15 requires Node.js 18.18+; Node 22 provides native fetch, WebCrypto for Edge middleware, and ESM-first support; LTS guarantees security patches through April 2027 |
| Alternative rejected | Node.js 20 LTS — still supported but lacks performance improvements in V8 12.x (faster async/await, improved garbage collection) that benefit SSR throughput |
| Constraint | App Runner and ECS Fargate both support Node 22 via custom Docker image |

### 1.2 TypeScript

| Aspect | Decision |
|---|---|
| Language | TypeScript 5.7.x (strict mode) |
| Strict mode flags | `strict: true` (enables `strictNullChecks`, `strictFunctionTypes`, `noImplicitAny`, `noImplicitReturns`, `noUncheckedIndexedAccess`) |
| Rationale | Type safety reduces runtime errors in auth flows and route guards; strict mode catches null/undefined session states at compile time; required by NFR-MNT-002 |
| Alternative rejected | JavaScript with JSDoc types — insufficient enforcement for security-critical auth flows; team already uses TypeScript |
| Build target | ES2017 (current tsconfig); bundled by Next.js SWC compiler |

### 1.3 Package Manager

| Aspect | Decision |
|---|---|
| Package manager | pnpm 9.x (workspace-level; already in use) |
| Rationale | Strict dependency isolation prevents phantom dependencies; content-addressable store reduces CI cache size; workspace protocol for monorepo |
| Lockfile | `pnpm-lock.yaml` committed; `pnpm install --frozen-lockfile` in CI |

---

## 2. Framework and Libraries

### 2.1 Next.js 15

| Aspect | Decision |
|---|---|
| Framework | Next.js 15.1.x (App Router) |
| Version | `^15.1.0` (current in package.json) |
| Router | App Router (not Pages Router); file-system based routing with route groups |
| Rendering strategy | Server Components (RSC) by default; `'use client'` boundary only for interactive components |
| Output | `standalone` (Docker-optimized; minimal production footprint) |
| Rationale | App Router provides server-first rendering for faster LCP, streaming SSR, React Server Components for zero-JS shell layout, built-in middleware for Edge auth, and native fetch caching for API responses |
| Performance tie-in | Shell JS bundle < 100KB gzip achievable with RSC (layout/nav rendered server-side, no client JS); route transitions < 200ms via prefetch and client navigation |
| Alternative rejected | Remix 2.x — strong DX but less mature AWS deployment story (no native standalone output); Vite+React SPA — no SSR means worse LCP and SEO for public portfolio pages |

### 2.2 React 19

| Aspect | Decision |
|---|---|
| Library | React 19.0.x |
| Version | `^19.0.0` (current in package.json) |
| Key features used | Server Components, `use` hook for async data, `useOptimistic` for auth state transitions, Actions for form submissions |
| Rationale | Required by Next.js 15; Server Components eliminate client bundle for non-interactive shell chrome |
| Alternative rejected | React 18 — incompatible with Next.js 15 App Router optimizations; would require Pages Router fallback |

### 2.3 Authentication — next-auth v5

| Aspect | Decision |
|---|---|
| Library | next-auth 5.0.x (Auth.js for Next.js) |
| Version | `5.0.0-beta.25` (current); will pin to stable 5.0.0 when released |
| Provider | `CognitoProvider` (OIDC-compliant; uses Authorization Code + PKCE) |
| Session strategy | JWT (encrypted in HTTP-only cookie) |
| Rationale | Native Next.js 15 App Router integration; Edge-compatible middleware auth; built-in CSRF protection; encrypted session storage; Cognito provider maintained by community |
| Configuration | Custom callbacks for JWT enrichment (access_token), session augmentation, and custom login page |
| Alternative rejected | AWS Amplify Auth v6 — heavier client SDK (adds ~40KB gzip to client bundle); ties to Amplify ecosystem patterns; less control over cookie attributes and middleware integration |
| Alternative rejected | Custom OAuth implementation — high security risk for 2-person team; next-auth battle-tested with security advisories process |

### 2.4 State Management — Zustand 5.x

| Aspect | Decision |
|---|---|
| Library | Zustand 5.x |
| Version | `^5.0.0` (to be added) |
| Use cases | Client-side UI state only: sidebar toggle, mobile nav state, toast notifications, theme preference |
| Rationale | Minimal bundle size (~1KB gzip); no boilerplate; works with React 19 concurrent features; no provider wrapper needed (reduces component tree depth) |
| Boundary | Zustand stores hold NO auth state, NO user data, NO API responses (those live in server components or @tanstack/query cache) |
| Alternative rejected | Redux Toolkit — overkill for UI-only state in a server-first architecture; adds ~12KB gzip |
| Alternative rejected | Jotai — similar size but atom-based API less intuitive for the simple toggle/notification patterns needed |
| Alternative rejected | React Context alone — sufficient for injection (ports) but causes unnecessary re-renders for frequently changing UI state |

### 2.5 API Client — @tanstack/query 5.x

| Aspect | Decision |
|---|---|
| Library | @tanstack/react-query 5.x |
| Version | `^5.60.0` (to be added) |
| Use cases | Client-side data fetching from platform-api; cache management; optimistic updates; retry logic |
| Rationale | Automatic cache invalidation; request deduplication; built-in retry with backoff (aligns with PlatformApiPortImpl retry spec); stale-while-revalidate pattern; devtools for debugging |
| Boundary | Server Components use native `fetch` with Next.js cache; @tanstack/query used only in client components that need real-time data updates |
| Alternative rejected | SWR 2.x — fewer features (no mutation support, no devtools comparable to TanStack); less suitable for complex cache invalidation patterns |

### 2.6 Styling — Tailwind CSS 4.x

| Aspect | Decision |
|---|---|
| Library | Tailwind CSS 4.x |
| Version | `^4.0.0` (current in devDependencies) |
| PostCSS | `@tailwindcss/postcss ^4.0.0` (current) |
| Rationale | Zero-runtime CSS (no JS bundle impact); utility-first for consistent design tokens; JIT compilation produces only used styles; aligns with < 100KB shell bundle target |
| Design tokens | CSS custom properties via Tailwind theme config; no hardcoded colors in components |
| Alternative rejected | styled-components/emotion — runtime CSS-in-JS adds to client bundle and conflicts with RSC (Server Components cannot use runtime styling) |
| Alternative rejected | CSS Modules — viable but less consistent for design system tokens; more verbose for responsive patterns |

### 2.7 HTTP Client — ky 1.x

| Aspect | Decision |
|---|---|
| Library | ky 1.x (used in PlatformApiPortImpl per functional design) |
| Version | `^1.7.0` (to be added) |
| Rationale | Tiny (~3KB gzip); native fetch wrapper with retry, timeout, hooks (beforeRequest/afterResponse) matching the functional design spec exactly; TypeScript-first |
| Alternative rejected | axios — larger bundle (~14KB gzip); XMLHttpRequest legacy unnecessary |
| Alternative rejected | Native fetch alone — would require manual retry logic, timeout implementation, and interceptor patterns |

---

## 3. Database and Storage

### 3.1 web-shell-core Storage Requirements

The web-shell-core unit has NO direct database access. All data operations are delegated to platform-api via HTTP.

| Storage concern | Handled by |
|---|---|
| User profiles | platform-api (PostgreSQL) |
| Session state | Encrypted JWT in HTTP-only cookie (stateless on server; no session database) |
| JWKS cache | In-memory (Next.js server process; ephemeral) |
| Fetch cache | Next.js built-in fetch cache (filesystem in standalone mode; volatile across deployments) |
| Static assets | S3 + CloudFront CDN |

### 3.2 Cache Strategy

| Cache Layer | Mechanism | TTL | Invalidation |
|---|---|---|---|
| CDN (CloudFront) | Static assets (JS/CSS/images) | 1 year (immutable hashed filenames) | New deployment produces new hashes |
| CDN (CloudFront) | Public portfolio pages (ISR) | 300s (5 min) | On-demand revalidation via platform-api webhook |
| Next.js fetch cache | User profile in shell layout | 60s stale-while-revalidate | Profile update triggers revalidateTag |
| JWKS key cache | In-memory Map | 24 hours | Forced refresh on signature verification failure |
| @tanstack/query | Client-side API data | Per-query configuration (default 5min staleTime) | Mutation-triggered invalidation |

---

## 4. AWS Services

### 4.1 Compute

| Service | Role | Rationale |
|---|---|---|
| AWS App Runner (primary candidate) | Hosts Next.js standalone server | Auto-scaling, managed TLS, VPC connector for private resources, no cluster management; aligns with no-EKS constraint |
| AWS ECS Fargate (alternative) | Hosts Next.js standalone server | More control over networking and task definitions; slightly more operational overhead than App Runner |
| Decision timing | Final selection at Infrastructure Design stage based on VPC connector needs and cost model |

### 4.2 CDN and Static Assets

| Service | Role | Configuration |
|---|---|---|
| Amazon CloudFront | CDN for static assets and public pages | Custom domain, managed TLS certificate (ACM), cache behaviors for `/_next/static/*` (immutable) and `/p/*` (ISR) |
| Amazon S3 | Origin for static assets (portfolio tech logos, images) | Private bucket, OAC (Origin Access Control) to CloudFront only, server-side encryption (SSE-S3) |

### 4.3 Authentication

| Service | Role | Configuration |
|---|---|---|
| Amazon Cognito User Pool | Identity provider | OAuth2/OIDC endpoints, Hosted UI, PKCE flow, user groups for roles, advanced security features (compromised credential detection) |
| Cognito App Client | OAuth client for web-shell | Authorization Code Grant, PKCE required, allowed callback/logout URLs, token validity settings |

### 4.4 Secrets and Configuration

| Service | Role | Items Stored |
|---|---|---|
| AWS Secrets Manager | Runtime secrets | AUTH_SECRET, COGNITO_CLIENT_SECRET |
| AWS Systems Manager Parameter Store | Non-secret configuration | COGNITO_CLIENT_ID, COGNITO_ISSUER, PLATFORM_API_URL, feature flags |

### 4.5 Observability

| Service | Role | Usage |
|---|---|---|
| Amazon CloudWatch Logs | Application logs | Structured JSON logs from Next.js server; error boundary events; auth events |
| Amazon CloudWatch Metrics | Custom metrics | Shell LCP, route transition time, auth refresh count, error boundary trigger rate |
| AWS X-Ray | Distributed tracing | Correlation ID propagation from shell through platform-api; trace sampling for auth flows |

### 4.6 Security

| Service | Role | Configuration |
|---|---|---|
| AWS WAF | Web application firewall | Rate limiting, geo-blocking (if needed), managed rule groups (Core, SQL injection, known bad inputs) attached to CloudFront |
| AWS Certificate Manager (ACM) | TLS certificates | Managed certificate for custom domain; auto-renewal |

---

## 5. Testing Stack

### 5.1 Unit and Integration Tests

| Tool | Version | Purpose |
|---|---|---|
| Vitest | `^2.1.0` (current) | Test runner; Jest-compatible API; native ESM; fast execution |
| @testing-library/react | `^16.1.0` (current) | Component rendering and interaction testing; accessibility-first queries |
| @testing-library/jest-dom | `^6.6.0` (current) | DOM assertion matchers |
| jsdom | `^25.0.0` (current) | Browser environment simulation for component tests |
| @vitejs/plugin-react | `^4.3.0` (current) | React Fast Refresh and JSX transform for test environment |
| @vitest/coverage-v8 | `^2.1.0` (current) | Coverage reporting; v8-native for accuracy |

### 5.2 Coverage Requirements

| Metric | Target | Enforcement |
|---|---|---|
| Line coverage | >= 80% (per NFR-MNT-001) | CI gate; `vitest run --coverage` with threshold config |
| Branch coverage | >= 75% | CI gate |
| Changed-code coverage | No regression from baseline | PR-level diff coverage check |
| Critical paths (auth middleware, route guards) | 100% branch coverage | Explicit test plan requirement |

### 5.3 E2E and Visual Regression (consumed from shared testing infrastructure)

| Tool | Version | Purpose |
|---|---|---|
| Playwright | `^1.48.0` | Browser automation for E2E; Chromium required browser (NFR-UX-002) |
| @axe-core/playwright | `^4.10.0` | Accessibility testing in E2E (NFR-UX-003) |
| Playwright visual comparisons | Built-in | Screenshot comparison for visual regression (NFR-UX-001) |

### 5.4 Security Testing

| Tool | Purpose | Integration Point |
|---|---|---|
| ESLint security plugin (`eslint-plugin-security`) | Static analysis for common JS security issues | CI lint step |
| npm audit / pnpm audit | Dependency vulnerability scanning | CI pre-merge check |
| Semgrep (OSS rules) | SAST for auth patterns, secret detection | CI pre-merge check |
| OWASP ZAP (lightweight scan) | DAST against isolated validation environment only | Pre-deployment validation window |

---

## 6. Alternatives Rejected

### 6.1 Framework Alternatives

| Option | Reason for Rejection |
|---|---|
| Remix 2.x | Less mature AWS deployment; no `standalone` output equivalent; smaller ecosystem for auth libraries |
| Vite + React SPA | No SSR; poor LCP for public portfolio pages; no middleware for server-side auth; SEO limitations |
| Astro 5.x | Excellent for static but awkward for highly interactive authenticated shell; React island pattern adds complexity for full-app auth |
| Angular 19 | Team expertise is React; would require complete rewrite of all existing components |

### 6.2 Auth Library Alternatives

| Option | Reason for Rejection |
|---|---|
| AWS Amplify Auth v6 | ~40KB client bundle addition; opinionated Amplify patterns conflict with port architecture; less control over cookie security attributes |
| Lucia Auth | Good lightweight option but would require custom Cognito adapter; less battle-tested than next-auth for production |
| Custom OAuth2 implementation | High security risk for 2-person team; no established security advisory process; duplicates solved problems |
| Iron Session | Too low-level; would need to build all OAuth/OIDC logic manually |

### 6.3 State Management Alternatives

| Option | Reason for Rejection |
|---|---|
| Redux Toolkit | ~12KB gzip overhead for simple UI state; overkill when server components handle data state |
| MobX | Larger bundle; proxy-based reactivity can conflict with React 19 compiler optimizations |
| React Context (for everything) | Causes re-render cascades for frequently changing state (sidebar toggle); appropriate only for dependency injection (ports) |

### 6.4 Styling Alternatives

| Option | Reason for Rejection |
|---|---|
| styled-components / Emotion | Runtime CSS-in-JS incompatible with React Server Components; adds to client bundle |
| Vanilla Extract | Build-time CSS but requires separate .css.ts files; more complex setup; less ecosystem support than Tailwind |
| Sass/SCSS modules | Viable but less consistent for design system tokens; more verbose for responsive utility patterns |

### 6.5 Compute Alternatives

| Option | Reason for Rejection |
|---|---|
| AWS Lambda + API Gateway | Cold start latency (1-3s) incompatible with < 500ms TTFB requirement for server components; WebSocket limitations |
| EKS / Kubernetes | Explicitly forbidden by project constraints |
| AWS Lightsail | Insufficient auto-scaling; no VPC connector; limited observability integration |
| Vercel | External vendor; project targets AWS-only (scope constraint); less control over networking and secrets |

### 6.6 CDN Alternatives

| Option | Reason for Rejection |
|---|---|
| Cloudflare CDN | Project targets AWS-only infrastructure |
| S3 static website hosting (direct) | No TLS on custom domain without CloudFront; no edge caching; no WAF integration |

---

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for web-shell-core

| Upstream Requirement | Decision Mapping |
|---|---|
| NFR-PERF-001 (100 concurrent web sessions) | App Runner/Fargate auto-scaling; stateless architecture (no in-memory session) |
| NFR-PERF-002 (p95 API < 500ms) | ky client with timeout + retry; @tanstack/query deduplication |
| NFR-PERF-003 (Core Web Vitals good) | RSC for zero-JS shell; Tailwind (no runtime CSS); < 100KB bundle target |
| NFR-SEC-001 (Boundary input validation) | CSP headers; typed API client; React auto-escaping |
| NFR-SEC-002 (TLS + encryption) | CloudFront TLS; next-auth encrypted cookies; Secrets Manager |
| NFR-SEC-004 (OIDC, no long-term keys) | Cognito OIDC; GitHub Actions OIDC to AWS |
| NFR-REL-001 (99.5% availability) | App Runner/Fargate multi-AZ; CloudFront edge; health checks |
| NFR-MNT-001 (80% coverage) | Vitest + v8 coverage; CI gate |
| NFR-MNT-002 (Toolchain) | TypeScript strict + ESLint + Prettier; pnpm lockfile |
| NFR-MNT-004 (Replaceable adapters) | Port architecture (AuthSessionPort, RouterPort, PlatformApiPort) |
| NFR-MNT-005 (Error envelopes) | ky error mapping; typed error objects; correlation IDs |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
