# Tech Stack Decisions -- web-features

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for web-features

| Artifact | Path | Consumed Sections |
|---|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` | NFR-PERF-003 (CWV), NFR-MNT-001 (coverage), NFR-MNT-002 (toolchain), NFR-UX-002 (browser) |
| Domain Entities | `construction/web-features/functional-design/domain-entities.md` | §1 Package Architecture, §2 Port Contracts, §11 Data Flow |
| Business Rules | `construction/web-features/functional-design/business-rules.md` | BR-WF-01 through BR-WF-08 (isolation and tooling) |
| Application Design | `inception/application-design/components.md` | U1 web deployment unit, D1 Next.js shell |
| Web Shell package.json | `packages/web-shell/package.json` | Actual dependency versions |

---

## 1. Runtime & Language

### 1.1 TypeScript

| Attribute | Value |
|---|---|
| Version | ^5.7.0 (strict mode) |
| Compiler Options | `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true` |
| Rationale | TypeScript strict mode catches null/undefined errors at compile time, enforces port contract adherence, and enables safe refactoring across 170+ component and hook files. The `noUncheckedIndexedAccess` flag prevents silent undefined access in arrays and records, critical for view model data that may arrive incomplete from API. |
| Constraint Respected | NFR-MNT-002 mandates TypeScript with `tsc` as part of the executable toolchain. |
| AWS Target State | TypeScript compiles to JavaScript for browser delivery; no AWS runtime dependency. CDK (infra package) uses the same TypeScript version for consistency. |

### 1.2 Node.js Runtime (Build Only)

| Attribute | Value |
|---|---|
| Version | ^20.0.0 LTS (build/dev server only) |
| Rationale | Next.js 15 requires Node.js >= 18.17; selecting 20 LTS provides security patches through April 2026 and aligns with Lambda/ECS runtime targets in other units. Feature packages never execute in Node at runtime (they are client-side React). |
| AWS Target State | Node.js 20 is the approved Lambda runtime for server-side rendering in the web-shell-core unit. |

---

## 2. Framework & Libraries

### 2.1 Next.js 15 App Router

| Attribute | Value |
|---|---|
| Version | ^15.1.0 |
| Usage in web-features | Feature packages do NOT import from Next.js directly (BR-WF-01). They are framework-agnostic React packages consumed by the Next.js shell (web-shell-core) which defines routes, layouts, and middleware. |
| Rationale | Next.js 15 App Router provides React Server Components, streaming SSR, and partial prerendering. The shell uses these capabilities to deliver initial page loads meeting LCP < 3s. Feature packages export client components that hydrate within server-rendered shells. |
| Constraint Respected | Port isolation (BR-WF-01, BR-WF-25) ensures features remain portable if the shell framework changes. |
| AWS Target State | Next.js deployed via OpenNext adapter to Lambda@Edge or ECS Fargate (shell-core decision); feature packages are static bundled assets served via CloudFront. |

### 2.2 React 19

| Attribute | Value |
|---|---|
| Version | ^19.0.0 |
| Key Features Used | `use()` hook for promise unwrapping in server components; concurrent rendering for responsive UI during heavy list renders; `useActionState` for form mutations; automatic batching for optimistic updates. |
| Rationale | React 19 is the minimum version for Next.js 15 App Router full feature set. Its concurrent rendering model enables smooth 60fps scrolling in feed-heavy pages (community, content, job postings) while background data fetches complete. |
| Constraint Respected | NFR-PERF-003 (Core Web Vitals good); React 19 streaming SSR directly contributes to LCP < 3s. |
| AWS Target State | Client-side only; no AWS service dependency for React runtime. |

### 2.3 @tanstack/query 5.x

| Attribute | Value |
|---|---|
| Version | ^5.60.0 |
| Usage | Server state management for all API queries and mutations via PlatformApiPort. Provides cache invalidation, background refetch, optimistic updates, and request deduplication. |
| Key Configuration | `staleTime: 30_000` (30s default), `gcTime: 300_000` (5min), `retry: 1` for queries, `retry: 0` for mutations, `refetchOnWindowFocus: true` |
| Rationale | Eliminates hand-rolled caching, request deduplication, and background refresh logic. Built-in optimistic mutation support aligns with BR-WF-20. DevTools integration accelerates debugging. |
| Alternative Considered | SWR 2.x (Vercel) -- rejected: lacks built-in mutation primitives and optimistic update rollback; requires more custom code for the patterns in business-logic-model.md. |
| Constraint Respected | Centralized cache management supports NFR-MNT-004 (replaceable adapters); query keys map 1:1 to PlatformApiPort operations. |
| AWS Target State | Client-side only; no AWS dependency. |

### 2.4 Generated OpenAPI Client

| Attribute | Value |
|---|---|
| Generator | openapi-typescript + openapi-fetch (from data-contracts package) |
| Version | openapi-typescript ^7.0.0, openapi-fetch ^0.12.0 |
| Usage | Type-safe HTTP client generated from the canonical OpenAPI spec in data-contracts. Provides compile-time path/parameter/body/response type checking. Consumed exclusively within the shell's PlatformApiPort implementation (not directly by features). |
| Rationale | Single source of truth for API contract types. Eliminates manual type maintenance. Breaking API changes surface as TypeScript errors at build time. |
| Constraint Respected | BR-WF-03 (no direct HTTP); NFR-MNT-004 (versioned contract, replaceable adapter). |
| AWS Target State | Generated client targets the platform-api load balancer endpoint (ALB or API Gateway); TLS termination at AWS edge. |

### 2.5 Tailwind CSS 4.x

| Attribute | Value |
|---|---|
| Version | ^4.0.0 (with @tailwindcss/postcss ^4.0.0) |
| Usage | Utility-first styling for all feature components. Design tokens defined in `packages/ui/primitives` and consumed via Tailwind theme extension. |
| Rationale | Tailwind 4.x provides CSS-first configuration, zero-runtime overhead, and automatic dead-CSS elimination. Its atomic class approach prevents specificity conflicts between independently developed feature packages. The design-token theme system enforces BR-WF-08 (colors via tokens only). |
| Alternative Considered | CSS Modules -- rejected: cross-package token sharing requires additional tooling; component library integration more complex; no built-in responsive utility system. |
| Constraint Respected | NFR-UX-001 (responsive breakpoints); Tailwind breakpoints map to the approved CSS breakpoint inventory (sm:640, md:768, lg:1024, xl:1280). |
| AWS Target State | CSS is static; served via CloudFront CDN. Zero AWS runtime dependency. |

### 2.6 @radix-ui Primitives

| Attribute | Value |
|---|---|
| Version | Latest stable per-component (e.g., @radix-ui/react-dialog ^1.1.0, @radix-ui/react-dropdown-menu ^2.1.0) |
| Usage | Headless accessible UI primitives for modals, dropdowns, tabs, tooltips, popovers, and select menus. Provides ARIA patterns, keyboard navigation, and focus management out-of-the-box. |
| Rationale | Radix primitives deliver WCAG 2.1 AA-compliant interaction patterns without visual opinion. Directly satisfies BR-WF-06 (focus trap), BR-WF-07 (focus visible), and accessibility contract (§13 domain entities). Avoids building custom focus management for 30+ interactive component patterns. |
| Alternative Considered | Headless UI (Tailwind Labs) -- rejected: fewer primitives (no calendar, no combobox), slower release cadence, and less mature ARIA compliance testing. |
| Constraint Respected | NFR-UX-003 (zero critical/serious axe violations); Radix components pass axe-core out-of-the-box. |
| AWS Target State | Client-side only; no AWS dependency. |

---

## 3. Database & Storage

### 3.1 No Direct Database Access

| Attribute | Value |
|---|---|
| Statement | The web-features unit has ZERO direct database connectivity. All data access flows through platform-api via the PlatformApiPort interface. |
| Rationale | UI layer separation (UoW-13 constraint). Feature packages are pure client-side React; they execute in the browser and have no server-side database access path. |
| Data Storage | All persistent data (resumes, portfolios, posts, interviews) is stored in PostgreSQL managed by the platform-api unit. |
| Caching | @tanstack/query provides in-memory client-side cache with TTL-based invalidation. No persistent client-side cache (SEC-WF-DAR-01). |
| AWS Target State | Platform-api uses RDS PostgreSQL or Aurora; web-features is entirely decoupled from this choice. |

### 3.2 Static Asset Storage (CDN Consumption)

| Attribute | Value |
|---|---|
| CDN | Amazon CloudFront distribution |
| Origin | S3 bucket for portfolio static assets (tech logos, backgrounds, user-uploaded images) |
| Access Pattern | Feature components render `url` fields from view models; URLs point to CloudFront. Private assets use signed URLs (generated server-side). |
| Constraint Respected | FR-CAR-003 mandates CDN delivery of portfolio static assets. |

---

## 4. AWS Services

### 4.1 Services Consumed Indirectly (via platform-api)

| AWS Service | Consumption Path | Feature Impact |
|---|---|---|
| Amazon Cognito | Shell AuthSessionPort adapter -> Cognito | Session state in UiSession type |
| Amazon CloudFront | CDN URLs in PortfolioAssetVM.url, ContentItemVM.imageUrl | Image/asset rendering |
| Amazon S3 | Signed URLs for draft assets; public URLs for published | Asset display and download |
| Amazon Bedrock | AI coaching, tailoring, interview via platform-api | Streaming responses rendered in coach/interview panels |
| Amazon SQS | Job dispatch (tailoring, generation, export) via platform-api | Job polling state in feature hooks |

### 4.2 Services Consumed Directly

| AWS Service | Usage | Justification |
|---|---|---|
| None | Feature packages have zero direct AWS SDK dependencies | BR-WF-03 prohibits direct network access; all AWS interaction is mediated by platform-api |

### 4.3 AWS Target State Alignment

| Principle | Implementation |
|---|---|
| AWS-only target | All backend services consumed by features are AWS-native (Cognito, Bedrock, S3, CloudFront, RDS) |
| No EKS | Feature layer is serverless (CloudFront + Lambda@Edge or Fargate for SSR) |
| Single account/region/VPC | All API calls route to single platform-api endpoint in primary region |
| Short-lived credentials | OIDC for CI/CD; Cognito tokens for end-user auth (managed by shell) |

---

## 5. Testing Stack

### 5.1 Unit Testing

| Tool | Version | Purpose |
|---|---|---|
| Vitest | ^2.1.0 | Test runner with native ESM, TypeScript, and React support |
| @testing-library/react | ^16.1.0 | Component rendering and user-event simulation |
| @testing-library/jest-dom | ^6.6.0 | DOM assertion matchers |
| jsdom | ^25.0.0 | Browser environment simulation for unit tests |
| @vitest/coverage-v8 | ^2.1.0 | V8-based code coverage (line, branch, function) |
| MSW (Mock Service Worker) | ^2.6.0 | API mocking at the network level for hook integration tests |

### 5.2 Accessibility Testing

| Tool | Version | Purpose |
|---|---|---|
| vitest-axe | ^1.0.0 | Axe-core integration for component-level accessibility checks |
| @axe-core/playwright | ^4.10.0 | Page-level accessibility scanning in integration tests |
| eslint-plugin-jsx-a11y | ^6.10.0 | Static accessibility lint rules |

### 5.3 Visual Regression Testing

| Tool | Version | Purpose |
|---|---|---|
| Playwright | ^1.48.0 | Cross-browser E2E and visual regression screenshots |
| @playwright/test | ^1.48.0 | Test runner for Playwright with built-in screenshot comparison |

### 5.4 Linting & Formatting

| Tool | Version | Purpose |
|---|---|---|
| ESLint | ^9.0.0 (flat config) | Code quality, security rules, import restrictions |
| eslint-config-next | ^15.1.0 | Next.js-specific rules (for shell integration tests only) |
| Prettier | ^3.4.0 | Code formatting (single source of formatting truth) |
| Stylelint | ^16.0.0 | CSS/Tailwind linting (color-no-hex, no-hardcoded-values) |

### 5.5 Coverage Requirements

| Metric | Target | Enforcement |
|---|---|---|
| Line coverage | >= 80% per feature package | Vitest coverage gate in CI; per-package threshold |
| Branch coverage | >= 75% per feature package | Vitest coverage gate |
| Changed-code coverage | No regression from baseline | diff-cover integration; blocks merge if new code is below threshold |
| Accessibility test coverage | Every component render state (loading, ready, empty, error) | axe-core in every component test file |

---

## 6. Alternatives Rejected

### 6.1 State Management

| Alternative | Reason for Rejection |
|---|---|
| Redux Toolkit | Excessive boilerplate for server-state-heavy app; @tanstack/query handles 95% of state needs (cache, mutations, optimistic updates) natively. Redux adds unnecessary bundle size (~15KB) and conceptual overhead for a UI layer that has no complex client-side business logic beyond what hooks encapsulate. |
| Zustand | Lighter than Redux but still unnecessary given @tanstack/query. Zustand excels at client-side state; web-features has minimal client-only state (form drafts managed by hook-local useState). Adding a third state layer (React state + @tanstack/query + Zustand) violates simplicity principle. |
| Jotai / Recoil | Atomic state libraries suited for deeply shared client state. Web-features data flow is unidirectional from server; atoms add complexity without benefit for the port-based architecture. |

### 6.2 Styling

| Alternative | Reason for Rejection |
|---|---|
| CSS Modules | No built-in responsive utilities; cross-package token sharing requires CSS custom properties plus additional build tooling; less ergonomic for rapid prototyping of 170+ components. |
| styled-components / Emotion | Runtime CSS-in-JS adds ~12KB bundle + runtime overhead (style injection on every render). Incompatible with React Server Components. Violates performance targets (NFR-PERF-003 LCP). |
| Vanilla Extract | Build-time CSS-in-JS is viable but introduces TypeScript-as-CSS complexity; smaller ecosystem than Tailwind; team unfamiliarity adds learning overhead for 2-person team. |

### 6.3 Component Library

| Alternative | Reason for Rejection |
|---|---|
| Material UI (MUI) | Opinionated visual design conflicts with existing approved UI/UX. Heavy bundle (~100KB+). Theme customization to match current design requires more effort than building from Radix primitives + Tailwind. |
| Chakra UI v3 | Better than MUI for customization but still carries visual opinions and larger bundle. Runtime style injection overhead. |
| shadcn/ui | Copy-paste component library built on Radix + Tailwind. Viable but locks component implementations into the project; we prefer Radix primitives directly for maximum control and lighter dependency footprint. May adopt select shadcn patterns where they match exactly. |
| Ant Design | Enterprise-focused; heavy bundle; CJK-first but visual style does not match approved mockups. Difficult to customize. |

### 6.4 Build Tools

| Alternative | Reason for Rejection |
|---|---|
| Webpack | Slower builds; Next.js 15 uses Turbopack by default in dev. No advantage over the built-in Next.js bundler. |
| Vite (standalone) | Feature packages are consumed by Next.js (not served independently). Running Vite alongside Next.js creates tooling duplication. Vitest (Vite-based) is used for testing only. |
| esbuild (direct) | Insufficient for the Next.js App Router code-splitting and route-based chunking requirements. |

### 6.5 Testing

| Alternative | Reason for Rejection |
|---|---|
| Jest | Slower startup than Vitest; ESM support requires additional configuration; @testing-library/react works equally well with both. Vitest native TypeScript support eliminates babel transform step. |
| Cypress (component) | Heavier setup; slower execution; better suited for full E2E than unit component tests. Playwright covers the E2E/visual regression niche with better performance and multi-browser support. |
| Storybook (testing) | Useful for visual development but adds build complexity and maintenance overhead for a 2-person team. Playwright screenshots provide equivalent visual regression coverage with less infrastructure. |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY -- Tech decisions align with UI-kind unit constraints (zero direct AWS dependencies, zero database access); all major choices include alternatives-rejected with concrete rationale (bundle size, team capacity, port architecture compatibility); version pins are current and justified; testing stack covers unit, accessibility, visual regression, and coverage enforcement at 80%/75% thresholds; no contradictions with domain-entities port contracts or business-rules isolation requirements.
