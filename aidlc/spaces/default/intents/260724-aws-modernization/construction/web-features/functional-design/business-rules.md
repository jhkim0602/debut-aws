# Business Rules -- web-features

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` | UoW-13 constraints, port-only dependency |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-CAR, FR-COM, FR-INT, FR-COL, NFR-UX, NFR-MNT-005, NFR-SEC |
| Components | `inception/application-design/components.md` | U1 web-shell S6 boundary, S8 trust boundary |
| Component Methods | `inception/application-design/component-methods.md` | S3 port contracts, S2 error envelope |
| Services | `inception/application-design/services.md` | D1 owned vs excluded responsibilities |
| Interaction Spec | `inception/refined-mockups/interaction-spec.md` | S2 common interaction state model, S3 journey specs |
| Accessibility Checklist | `inception/refined-mockups/accessibility-checklist.md` | Full WCAG 2.1 AA requirements |

---

## Component Isolation Rules

**BR-WF-01 -- No Direct Framework Router Imports**

| Attribute | Value |
|---|---|
| Statement | Feature components MUST NOT import from `next/navigation`, `next/router`, `react-router-dom`, `@tanstack/router`, or any framework-specific routing module. All navigation MUST flow through the injected `RouterPort` interface. |
| Rationale | Framework neutrality guarantees portability across Next.js versions and potential future shell replacements without modifying feature packages. UoW-13 constraint: "RouterPort, AuthSessionPort, PlatformApiPort만 의존." |
| Scope | ESLint `no-restricted-imports` rule applied to all files under `packages/features/` |
| Pass Criterion | `grep -r "from.*next/" packages/features/` returns zero matches; `grep -r "from.*react-router" packages/features/` returns zero matches; ESLint CI exits 0. |
| Fail Criterion | Any import statement resolving to a framework router module in any file under `packages/features/`. |

**BR-WF-02 -- No Direct Auth SDK Imports**

| Attribute | Value |
|---|---|
| Statement | Feature components MUST NOT import from `amazon-cognito-identity-js`, `@aws-amplify/auth`, `aws-amplify`, `@auth0/*`, or any authentication SDK. Session identity is accessed exclusively through `AuthSessionPort`. |
| Rationale | Auth provider coupling prevents IdP migration. The shell (web-shell-core) owns the auth adapter; features consume only the port abstraction. |
| Scope | ESLint `no-restricted-imports` on `packages/features/**` |
| Pass Criterion | Zero imports matching auth SDK patterns across all feature package source files. |
| Fail Criterion | Any direct import of an auth SDK module or its sub-packages. |

**BR-WF-03 -- No Direct HTTP Client Construction**

| Attribute | Value |
|---|---|
| Statement | Feature components MUST NOT construct or import `fetch`, `axios`, `ky`, `got`, `node-fetch`, `XMLHttpRequest`, `WebSocket`, or `EventSource` directly. All network access flows through `PlatformApiPort.query()`, `PlatformApiPort.command()`, or `PlatformApiPort.subscribe()`. |
| Rationale | Centralized network access enables consistent auth header injection, correlation ID propagation, error envelope parsing, retry policy, and request cancellation via AbortSignal. |
| Scope | ESLint `no-restricted-globals` (fetch, XMLHttpRequest, WebSocket, EventSource) + `no-restricted-imports` on `packages/features/**` |
| Pass Criterion | Zero direct network constructors or imports in feature packages; all data access routed through port hooks. |
| Fail Criterion | Any file in `packages/features/` that directly invokes `fetch()`, `new XMLHttpRequest()`, `new WebSocket()`, or imports a client library. |

**BR-WF-04 -- Port Injection via React Context Only**

| Attribute | Value |
|---|---|
| Statement | Ports (RouterPort, AuthSessionPort, PlatformApiPort) are provided by the shell layer via React Context. Feature components consume them via designated hooks (`useRouter()`, `useAuthSession()`, `usePlatformApi()`). Feature packages MUST NOT call `React.createContext()` for port contracts and MUST NOT accept ports as component props. |
| Rationale | Single injection point prevents provider duplication, simplifies testing (mock at context level), and enforces the shell-owns-ports boundary. |
| Scope | All feature package source files |
| Pass Criterion | Port access occurs only through the three designated hooks; no `createContext` calls for port-shaped types exist in feature packages. |
| Fail Criterion | A feature component defines its own context provider for a port contract, or passes a port object as a React prop between components. |

---

## Accessibility Rules

**BR-WF-05 -- Zero Critical and Serious Axe Violations**

| Attribute | Value |
|---|---|
| Statement | Every rendered feature component MUST pass axe-core automated accessibility checks with zero `critical` or `serious` severity violations. Violations at `moderate` or `minor` severity are tracked but non-blocking. |
| Rationale | WCAG 2.1 AA compliance is a non-negotiable baseline per UoW-13 contract: "axe-core critical/serious 0". Accessibility failures exclude users with disabilities. |
| Scope | Vitest + jsdom axe-core runner for unit-level; Playwright axe-core for integration-level; CI pipeline gate |
| Pass Criterion | `axe-core` reports zero `critical` findings AND zero `serious` findings for every component render scenario (loading, ready, empty, error states). |
| Fail Criterion | Any single `critical` or `serious` axe violation in any component under any tested state combination. |

**BR-WF-06 -- Keyboard Focus Trap in Modals and Drawers**

| Attribute | Value |
|---|---|
| Statement | Modal dialogs, drawer overlays, and bottom sheets MUST trap keyboard focus within their visible bounds while open. On close, focus MUST return to the DOM element that triggered the open action. Tab cycling must wrap from last to first focusable element and vice versa. |
| Rationale | WCAG 2.1.2 (No Keyboard Trap) compliance. Users navigating via keyboard or screen reader must not lose context when dialogs open or close. UoW-13 constraint: "키보드 함정 0." |
| Scope | All modal/drawer/sheet components across all feature packages |
| Pass Criterion | Automated keyboard-navigation test confirms: (1) focus moves into modal on open, (2) Tab/Shift+Tab cycles within modal bounds, (3) Escape closes modal, (4) focus returns to trigger element after close. |
| Fail Criterion | Focus escapes modal bounds via Tab, or focus does not return to trigger element on close, or Escape fails to dismiss. |

**BR-WF-07 -- Visible Focus Indicator on All Interactive Elements**

| Attribute | Value |
|---|---|
| Statement | Every interactive element (button, link, input, select, textarea, checkbox, radio, tab, menu item) MUST display a visible focus indicator when focused via keyboard (`:focus-visible`). The indicator MUST have at least 3:1 contrast ratio against adjacent colors. |
| Rationale | WCAG 2.4.7 (Focus Visible). UoW-13 constraint: "가시적 포커스." |
| Scope | All interactive elements in feature components; enforced by design-system token usage |
| Pass Criterion | Visual regression tests confirm focus rings on all interactive elements; contrast analysis of focus indicator meets 3:1. |
| Fail Criterion | An interactive element has no visible state change on `:focus-visible`, or focus indicator contrast is below 3:1. |

**BR-WF-08 -- Color Exclusively via Design Tokens**

| Attribute | Value |
|---|---|
| Statement | Feature components MUST NOT use hardcoded color values (hex, rgb, hsl, named colors). All color references MUST use design-system tokens from `packages/ui/primitives`. Token values are validated for WCAG AA contrast at the design-system CI level. |
| Rationale | Centralized color management ensures contrast compliance across all components without per-component verification. Prevents regressions from one-off color additions. |
| Scope | All CSS/styled-components/Tailwind classes in `packages/features/**` |
| Pass Criterion | Stylelint `color-no-hex` + custom rule detecting raw color functions reports zero violations. |
| Fail Criterion | Any hardcoded color literal in feature package styles or inline styles. |

---

## Data Trust and Security Rules

**BR-WF-09 -- Client-Extracted Values Are Untrusted**

| Attribute | Value |
|---|---|
| Statement | When a feature component extracts data from external sources (URL import, clipboard paste, drag-and-drop, QR scan), the extracted values MUST be presented to the user in a mandatory review/confirm step before any API submission. The component MUST NOT submit auto-extracted data without explicit user confirmation. |
| Rationale | External data may be malformed, misleading, or injected. User review prevents silent ingestion of incorrect job postings or malicious content. Aligns with U2 draft-confirm pipeline and trust boundary S8. |
| Scope | Job posting URL import, any future external data import flow |
| Pass Criterion | The import flow state machine enforces a `REVIEW` step between `EXTRACTING` and `CONFIRMING`; the confirm action is gated on user interaction; no API mutation occurs during extraction. |
| Fail Criterion | Extracted data is submitted to API without passing through a user-visible review step, or the review step can be programmatically skipped. |

**BR-WF-10 -- No Client-Side Authorization Gating**

| Attribute | Value |
|---|---|
| Statement | Feature components MUST NOT hide, disable, or remove UI elements based on client-side role/permission checks for the purpose of security enforcement. Authorization is enforced server-side by the platform API. Components MAY use role information for UX adaptation (e.g., showing "upgrade" labels) but MUST NOT rely on it as a security boundary. |
| Rationale | Client-side role checks are trivially bypassable. Hiding UI creates a false sense of security. The API rejects unauthorized requests regardless of what the UI shows. |
| Scope | All feature components that render actions |
| Pass Criterion | No component conditionally renders an action button solely based on `roles.includes(X)` without a corresponding API-enforced check; all actions are submittable from UI and properly rejected by API when unauthorized. |
| Fail Criterion | A feature hides a mutation action based on role check, and an unauthorized user who bypasses the UI check (e.g., via DevTools) would reach the action. |

**BR-WF-11 -- No Sensitive Data in Component State**

| Attribute | Value |
|---|---|
| Statement | Feature components MUST NOT store, log, or persist in localStorage/sessionStorage: auth tokens, refresh tokens, API keys, raw passwords, raw audio transcripts, personal identification numbers, or medical information. Session tokens are managed exclusively by the shell auth adapter. |
| Rationale | Sensitive data in component state is vulnerable to XSS extraction, browser extension sniffing, and memory dump attacks. |
| Scope | All feature packages |
| Pass Criterion | Code review and grep confirm zero instances of token storage in component state, localStorage, or sessionStorage within feature packages. |
| Fail Criterion | Any feature component stores an auth token, password, or PII beyond what is in the server-provided view model. |

---

## Form Interaction Rules

**BR-WF-12 -- Client Validation is Advisory Only**

| Attribute | Value |
|---|---|
| Statement | Client-side form validation provides immediate UX feedback but is NEVER authoritative. When the API returns a validation error for a field that passed client-side validation, the component MUST display the API error without discarding user input. API validation errors always override client errors for the same field. |
| Rationale | Business rules evolve on the server; the client cannot always replicate them. Users must see actual rejection reasons from the API. NFR-MNT-005 requires explicit error surfacing. |
| Scope | All form components across all feature packages |
| Pass Criterion | After a 422 API response, the form displays API-provided field errors AND retains user input in all fields; client-side errors for fields with API errors are suppressed. |
| Fail Criterion | API validation error is swallowed, or user input is cleared on error, or client error is shown instead of API error for the same field. |

**BR-WF-13 -- Unsaved Changes Navigation Guard**

| Attribute | Value |
|---|---|
| Statement | Any form with `FormState.isDirty === true` MUST warn the user before allowing navigation away. Warning occurs via `RouterPort.registerGuard()` for in-app navigation and `window.beforeunload` for browser close/refresh. The guard MUST NOT fire when the form is pristine or in post-successful-submit state. |
| Rationale | Prevents accidental data loss from unintentional navigation. False-positive warnings (firing on clean forms) degrade UX. |
| Scope | All forms with persistent state (resume editor, cover letter editor, portfolio editor, job posting form, post composer) |
| Pass Criterion | (1) Dirty form + navigate attempt shows confirmation dialog. (2) Clean form + navigate does not show dialog. (3) Successful submit + navigate does not show dialog. (4) Browser close on dirty form triggers beforeunload. |
| Fail Criterion | Navigation away from dirty form succeeds without warning, OR clean/post-submit form shows false warning. |

**BR-WF-14 -- Submit Button Double-Click Prevention**

| Attribute | Value |
|---|---|
| Statement | The primary submit action MUST be disabled while `FormState.isSubmitting === true`. Re-enablement occurs only when the API responds (success or error). Prevention MUST NOT rely solely on network debounce or setTimeout. |
| Rationale | Double-submission causes duplicate records, duplicate job dispatches, or inconsistent state. Debounce alone is unreliable under slow networks. |
| Scope | All form submit buttons |
| Pass Criterion | Rapid double-click on submit produces exactly one API call; button is visually and programmatically disabled during submission. |
| Fail Criterion | Two rapid clicks produce two API calls, or the button remains enabled during an in-flight request. |

---

## Career Package Rules

**BR-WF-15 -- Active Resume Visual Distinction**

| Attribute | Value |
|---|---|
| Statement | The resume list MUST visually distinguish the single active resume from draft/archived resumes using a dedicated badge or status indicator. The active resume MUST appear first in the list regardless of sort order. |
| Rationale | Users need to immediately identify which resume is their primary (sent to employers). Active-first reduces cognitive load. |
| Scope | `ResumeListView` component |
| Pass Criterion | With 3+ resumes (1 active, 1 draft, 1 archived), the active resume shows a unique badge AND appears at position 0 in the rendered list. |
| Fail Criterion | Active resume is indistinguishable from others, or sort order places a non-active resume first. |

**BR-WF-16 -- Locked Resume Read-Only Mode**

| Attribute | Value |
|---|---|
| Statement | When `ResumeDetailVM.isLocked === true`, the resume editor MUST render all form fields in read-only/disabled mode with a visible progress indicator showing the in-flight job type. Edit actions (save, delete, section add/remove) are disabled but NOT hidden. The user MUST see what job is running and its progress. |
| Rationale | Background jobs (tailoring, generation, export) may modify the resume. Concurrent edits would conflict (409). Showing disabled controls + job status communicates clearly what is happening. Hiding controls violates the "no authorization gating" principle. |
| Scope | `ResumeEditorForm`, `ResumeEditorToolbar` |
| Pass Criterion | When isLocked=true: (1) all inputs are disabled, (2) save/delete buttons are disabled, (3) progress indicator is visible with job type label, (4) after job completes (polling detects COMPLETED/FAILED), editor returns to editable. |
| Fail Criterion | Editor allows mutation of a locked resume, or locked state shows no job indicator, or controls are hidden instead of disabled. |

**BR-WF-17 -- Tailoring Suggestions Per-Field Accept/Reject**

| Attribute | Value |
|---|---|
| Statement | AI tailoring results MUST be presented as individual per-field suggestion diffs (original vs. suggested). The user MUST be able to accept or reject each suggestion independently. An "Accept All" bulk action is permitted. The diff view MUST show original and suggested content side by side (or inline diff). Accepted suggestions are submitted as a set; rejected suggestions are discarded. |
| Rationale | Users retain control over their resume content. Blanket auto-apply of AI suggestions violates the "no auto-save without confirmation" principle. Per-field granularity lets users cherry-pick improvements. |
| Scope | `TailoringReviewPanel`, `TailoringSuggestionDiff` |
| Pass Criterion | (1) Each suggestion shows original + suggested. (2) Individual accept/reject toggles work independently. (3) "Accept All" selects all. (4) Only accepted fields are sent in `applyGeneratedDraft` command's `acceptedSections`. |
| Fail Criterion | Suggestions are applied without review, or individual accept/reject is unavailable, or unselected suggestions are included in the apply command. |

**BR-WF-18 -- Cover Letter Question Progress Persistence**

| Attribute | Value |
|---|---|
| Statement | Cover letter question draft text MUST be auto-saved to server at debounced intervals (minimum 2 seconds after last keystroke) via `saveQuestionProgress`. Auto-save MUST NOT mark the question as "confirmed." Only explicit user action (`complete`) marks it confirmed. The UI MUST indicate save status (saved/saving/error). |
| Rationale | Prevents data loss from browser crash or navigation during long-form writing. Clear distinction between "saved draft" and "user confirmed final answer." |
| Scope | `CoverLetterQuestionEditor` |
| Pass Criterion | (1) Typing stops for 2s -> auto-save fires -> "Saved" indicator appears. (2) Auto-saved question shows status "DRAFTING" not "CONFIRMED". (3) Explicit "Confirm" button changes status to "CONFIRMED". (4) Save failure shows error + preserves local text. |
| Fail Criterion | Draft text is lost on navigation/crash, or auto-save marks question as confirmed, or save error silently swallows the failure. |

---

## Content and Feed Rules

**BR-WF-19 -- Cursor-Based Feed Pagination**

| Attribute | Value |
|---|---|
| Statement | All feed-style lists (community feed, content feed, notification list) MUST use cursor-based pagination. Page-number navigation is forbidden for feeds. The permitted UX patterns are "Load More" button or intersection-observer infinite scroll. |
| Rationale | Offset-based pagination causes item shifting as new content is added (users see duplicate or missed items). Cursor-based guarantees stable position. |
| Scope | `useCommunityFeed`, `useContentFeed`, `useNotifications` |
| Pass Criterion | Feed hooks request data with `cursor` parameter; API returns `nextCursor`; no `page` or `offset` parameter exists in feed queries. |
| Fail Criterion | A feed query uses `page` or `offset` parameter, or renders page-number navigation controls. |

**BR-WF-20 -- Optimistic Toggle with Guaranteed Revert**

| Attribute | Value |
|---|---|
| Statement | All binary toggle actions (like/unlike, bookmark/unbookmark, favorite/unfavorite) MUST apply an optimistic UI update immediately upon user interaction. If the API call fails, the toggle MUST revert to its pre-interaction state AND display an error notification. During the in-flight API call, additional toggle attempts for the same item are queued (not fired concurrently). |
| Rationale | Instant feedback for low-latency feel; guaranteed revert prevents UI/server state divergence. Queue prevents race conditions from rapid toggling. |
| Scope | `useOptimisticToggle` (shared hook), consumed by like/bookmark/favorite toggles |
| Pass Criterion | (1) Toggle visually applies in <16ms (same frame). (2) API failure reverts visual state. (3) Error notification appears. (4) Three rapid toggles produce at most one in-flight request at a time (others queued). |
| Fail Criterion | Toggle shows loading delay before visual change, or failed toggle stays in wrong state, or concurrent API calls fire for the same toggle. |

---

## Job Posting Import Rules

**BR-WF-21 -- Mandatory Review Step for URL Import**

| Attribute | Value |
|---|---|
| Statement | The job posting URL import flow MUST enforce the state sequence: `URL_INPUT -> EXTRACTING -> REVIEW -> CONFIRMING -> DONE`. The `REVIEW` step is non-skippable and displays all extracted fields (company, title, description, requirements, location, salary, deadline) with individual edit capability. Submission of unreviewed auto-extracted data is architecturally prevented by the state machine. |
| Rationale | Untrusted external data (BR-WF-09). Server-side also enforces draft-confirm (U2 job-posting-application-tracking), but the UI must prevent accidental submission of incorrect extracted data. |
| Scope | `useJobPostingUrlImport`, `JobPostingUrlImportWizard`, `JobPostingImportReviewStep` |
| Pass Criterion | State machine has no transition from `EXTRACTING` directly to `CONFIRMING` or `DONE`. The `REVIEW` state requires explicit user "Confirm" action to advance. Each field is editable in the review step. |
| Fail Criterion | It is possible to reach CONFIRMING without passing through REVIEW, or any field is non-editable in the review step. |

**BR-WF-22 -- Import Draft Volatility**

| Attribute | Value |
|---|---|
| Statement | A URL import draft (extracted fields + user overrides) exists ONLY in component state. It is NOT persisted to any storage (API, localStorage, sessionStorage) until the user explicitly confirms via the "Confirm and Create" action. Navigating away before confirmation discards the draft (with BR-WF-13 dirty-state warning). |
| Rationale | No half-imported job postings should pollute the user's data. Draft confirmation is the single atomic creation point. |
| Scope | `useJobPostingUrlImport` state management |
| Pass Criterion | (1) No API call or storage write occurs between URL submission and user confirm. (2) Navigate away -> draft is gone on return. (3) Dirty warning fires before navigation. |
| Fail Criterion | Partial draft is persisted before user confirmation, or draft survives navigation without explicit user action. |

---

## Workspace Rules

**BR-WF-23 -- Presence Updates Debounced**

| Attribute | Value |
|---|---|
| Statement | Cursor/selection presence updates sent to `PlatformApiPort.subscribe` channel MUST be debounced at 100ms minimum interval. Raw input events (every keystroke, every cursor pixel movement) MUST NOT propagate as individual presence messages. |
| Rationale | Unbounded presence updates saturate WebSocket bandwidth and cause UI jitter for collaborators. 100ms provides smooth visual tracking without flooding. |
| Scope | `useWorkspacePresence` hook |
| Pass Criterion | Under continuous cursor movement, presence messages fire at most every 100ms (10/s maximum rate). |
| Fail Criterion | Presence messages fire at input event rate (potentially 60+/s during scrolling). |

**BR-WF-24 -- Connection Loss Graceful Degradation**

| Attribute | Value |
|---|---|
| Statement | When workspace realtime connection status transitions to `disconnected`, the UI MUST: (1) show a visible "Disconnected" indicator, (2) disable collaborative actions (send message, edit document), (3) preserve local uncommitted state, (4) attempt automatic reconnection with exponential backoff (1s, 2s, 4s, 8s, max 30s), (5) on reconnection success, reconcile local state with server state. |
| Rationale | Users must know they are disconnected (no silent offline mode) and must not lose local work. Automatic reconnection reduces manual intervention. |
| Scope | `useWorkspacePresence`, `useWorkspaceChat`, `useWorkspaceDocument` |
| Pass Criterion | Network disconnect shows indicator in <1s, disables collab actions, preserves local edits, reconnects automatically, reconciles on reconnection. |
| Fail Criterion | Disconnection is silent, or local edits are lost, or reconnection is not attempted, or post-reconnection state is corrupted. |

---

## Integration Boundary Rules

**BR-WF-25 -- Feature Package Cannot Own Routing Decisions**

| Attribute | Value |
|---|---|
| Statement | Feature packages MUST NOT define route paths, route parameters, or route guards. Route definitions, layouts, and navigation guards belong to the shell (web-shell-core). Feature packages receive navigation-related data (current path, route params) as props or context values and dispatch navigation intents via `RouterPort.navigate()`. |
| Rationale | Routing is a framework concern (Next.js App Router). Features are portable; routes are shell infrastructure. Mixing them recreates the coupling UoW-13 eliminates. |
| Scope | All feature package exports |
| Pass Criterion | No file in `packages/features/` contains route path constants, dynamic route definitions, or route middleware/guard implementations. |
| Fail Criterion | A feature package exports or internally defines route paths or implements route-level middleware. |

---

## Error Handling Rules

**BR-WF-26 -- Standardized Error Mapping**

| Attribute | Value |
|---|---|
| Statement | All API errors received through PlatformApiPort MUST be mapped to `UserFacingError` before reaching component render. The mapping MUST follow: 401 -> "Session expired, please sign in again" + redirect to auth. 403 -> "Permission denied." 404 -> "Item not found." 409 -> specific conflict message from API. 422 -> field-level error display. 5xx -> "Something went wrong. Please try again." + correlation ID. Network error -> "Unable to connect. Check your connection." Raw error codes, stack traces, and internal messages MUST NEVER reach the UI. |
| Rationale | NFR-MNT-005 requires stable error codes and user-facing messages. Raw errors leak implementation details and confuse users. |
| Scope | Shared error mapping layer consumed by all hooks |
| Pass Criterion | For each error category, the user sees only the prescribed message format; no raw API error code or stack trace appears in the rendered DOM. |
| Fail Criterion | A raw error object, code like `VALIDATION_BODY_INVALID`, or a stack trace is rendered to the user. |

---

## Review

This document specifies 26 business rules governing the web-features unit across component isolation, accessibility, data trust, forms, career-specific behavior, feeds, import flows, workspace interactions, integration boundaries, and error handling. Each rule includes a precise statement, rationale, scope, and testable pass/fail criteria. Rules are designed to be verifiable through automated tooling (ESLint, axe-core, keyboard tests, visual regression) and code review.

**Verdict**: READY -- Opus 4.6 max quality pass
