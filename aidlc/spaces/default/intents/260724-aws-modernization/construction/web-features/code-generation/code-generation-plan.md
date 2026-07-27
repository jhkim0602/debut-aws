# Code Generation Plan -- web-features

## Upstream Coverage

| Artifact | Path |
|---|---|
| Domain Entities | `construction/web-features/functional-design/domain-entities.md` |
| Business Logic Model | `construction/web-features/functional-design/business-logic-model.md` |
| Business Rules | `construction/web-features/functional-design/business-rules.md` |
| Logical Components | `construction/web-features/nfr-design/logical-components.md` |
| Performance Design | `construction/web-features/nfr-design/performance-design.md` |
| Security Design | `construction/web-features/nfr-design/security-design.md` |
| Tech Stack Decisions | `construction/web-features/nfr-requirements/tech-stack-decisions.md` |
| Unit of Work | `inception/units-generation/unit-of-work.md` (UoW-13) |

---

## Gap Analysis

### Current State

The existing codebase at `packages/web-shell/src/` contains:
- Server-side rendered pages (Next.js RSC) with direct `fetch` calls via `src/lib/api.ts`
- No separate `packages/features/` package (feature code lives inside web-shell)
- No port abstraction layer (components call API directly)
- No @tanstack/query integration (all data fetching is server-side)
- No shared hooks (`useAsyncOperation`, `usePagination`, `useOptimisticToggle`, etc.)
- No TypeScript view model types matching the functional design
- No accessibility testing or axe-core integration
- No client-side state management for interactive features
- No MSW mocking layer for tests
- Vitest config exists but no test files present
- Hardcoded color values in components (violates BR-WF-08)
- No `data-testid` attributes on interactive elements

### Target State

Per domain-entities.md and logical-components.md:
- Standalone `packages/features/` workspace package with 6 feature sub-packages + `_shared`
- Port-based dependency injection via React Context (RouterPort, AuthSessionPort, PlatformApiPort)
- @tanstack/query for all server state management
- Complete TypeScript view model types
- Comprehensive test coverage (>= 80% line coverage per package)
- axe-core accessibility validation in every component test
- MSW handlers for API mocking

---

## Implementation Steps

### Phase 1: Package Scaffolding and Shared Infrastructure

- [x] **Step 1.1**: Create `packages/features/` workspace package with `package.json`
  - Dependencies: react, @tanstack/react-query
  - DevDependencies: vitest, @testing-library/react, @testing-library/jest-dom, jsdom, msw, vitest-axe, @vitest/coverage-v8, @axe-core/react
  - TypeScript `tsconfig.json` with strict mode, noUncheckedIndexedAccess, exactOptionalPropertyTypes
  - Vitest config at `packages/features/vitest.config.ts`
  - Vitest setup file with @testing-library/jest-dom matchers
  - **Traces**: UoW-13 (packages/features deployment model), tech-stack-decisions.md section 5

- [x] **Step 1.2**: Create `packages/features/_shared/types/port-contracts.ts`
  - Define `RouterPort`, `AuthSessionPort`, `PlatformApiPort` interfaces
  - Define `ApiQuery<T>`, `ApiCommand<T>`, `ApiResult<T>`, `ApiError`, `ApiErrorCode` types
  - Define `SessionState`, `UiSession`, `AuthUiError` types
  - **Traces**: domain-entities.md section 2 (Port Contracts)

- [x] **Step 1.3**: Create `packages/features/_shared/types/shared.viewmodels.ts`
  - Define `AsyncOperationState<T>`, `AsyncStatus`, `UserFacingError`
  - Define `FormState<TFields>`, `CursorPaginatedResult<T>`, `OffsetPaginatedResult<T>`
  - Define `OptimisticState<T>`, `JobPollingState`, `JobPhase`
  - Define `NotificationItemVM`, `NotificationKind`, `NotificationState`
  - **Traces**: domain-entities.md sections 3, 9

- [x] **Step 1.4**: Create `packages/features/_shared/hooks/useAsyncOperation.ts`
  - Standardized loading/success/error state machine hook
  - Returns `{ status, data, error, execute, reset }`
  - Maps API errors to `UserFacingError` per BR-WF-26
  - **Traces**: logical-components.md section 1.2, business-rules.md BR-WF-26

- [x] **Step 1.5**: Create `packages/features/_shared/hooks/usePagination.ts`
  - Cursor-based infinite scroll with IntersectionObserver
  - Wraps `useInfiniteQuery` from @tanstack/query
  - Throttled scroll trigger (200ms)
  - **Traces**: performance-design.md section 5.1, BR-WF-19

- [x] **Step 1.6**: Create `packages/features/_shared/hooks/useOptimisticToggle.ts`
  - Optimistic mutation with automatic rollback on failure
  - Queue-based serialization (one in-flight per resource)
  - Error notification on revert
  - **Traces**: domain-entities.md section 10.4, BR-WF-20, performance-design.md section 1.3

- [x] **Step 1.7**: Create `packages/features/_shared/hooks/useUnsavedChangesGuard.ts`
  - Dirty form detection via `FormState.isDirty`
  - Integrates with `RouterPort.registerGuard()`
  - `beforeunload` listener for browser close/refresh
  - **Traces**: domain-entities.md section 10.5, BR-WF-13

- [x] **Step 1.8**: Create `packages/features/_shared/hooks/useJobPolling.ts`
  - Adaptive-interval polling: 3s (0-30s) -> 5s (30-120s) -> 10s (120-600s) -> stop
  - Uses @tanstack/query `refetchInterval`
  - Returns `JobPollingState`
  - **Traces**: performance-design.md section 4.1, domain-entities.md section 10.3

- [x] **Step 1.9**: Create `packages/features/_shared/hooks/useNotifications.ts`
  - 30s polling interval
  - Optimistic mark-read/mark-all-read
  - Returns `{ notifications, unreadCount, markRead, markAllRead }`
  - **Traces**: business-logic-model.md (Notification Polling)

- [x] **Step 1.10**: Create `packages/features/_shared/hooks/useDebouncedCallback.ts` and `useThrottledCallback.ts`
  - Reusable debounce/throttle hooks per performance-design.md section 4.2
  - **Traces**: performance-design.md section 4.2

- [x] **Step 1.11**: Create `packages/features/_shared/hooks/usePerformanceMark.ts`
  - `performance.mark()` / `performance.measure()` wrapper
  - **Traces**: performance-design.md section 2.2

- [x] **Step 1.12**: Create port provider context (`packages/features/_shared/context/`)
  - `PortProvider.tsx`: React Context providers for all three ports
  - `useRouter()`, `useAuthSession()`, `usePlatformApi()` consumer hooks
  - **Traces**: BR-WF-04 (port injection via React Context only)

- [x] **Step 1.13**: Create `packages/features/_shared/index.ts` barrel export
  - Export all shared hooks, types, and context

---

### Phase 2: Career Feature Package -- Resume

- [x] **Step 2.1**: Create `packages/features/career/resume/types/resume.viewmodels.ts`
  - All resume-related view model types from domain-entities.md section 4.1
  - `ResumeListItemVM`, `ResumeDetailVM`, `PersonalInfoVM`, `WorkExperienceVM`, `EducationVM`, `SkillGroupVM`, `CertificationVM`, `ProjectVM`, `CompletenessBreakdownVM`, `TailoringResultVM`, `TailoringSuggestionVM`, `ResumeExportOptionsVM`, `ResumeCoachMessageVM`
  - **Traces**: domain-entities.md section 4.1

- [x] **Step 2.2**: Create `packages/features/career/resume/types/resume.states.ts`
  - `ResumeEditorState`, `TailoringReviewState`, `ResumeExportState`
  - Composed from `AsyncOperationState`, `FormState`, `JobPollingState`
  - **Traces**: domain-entities.md sections 3, 10.1

- [x] **Step 2.3**: Create `packages/features/career/resume/utils/completeness-scoring.ts`
  - `computeCompletenessScore(resume: ResumeDetailVM): CompletenessBreakdownVM`
  - Pure function with exact scoring per business-logic-model.md
  - **Traces**: business-logic-model.md (Resume Completeness Scoring)

- [x] **Step 2.4**: Create `packages/features/career/resume/hooks/useResumeList.ts`
  - Cursor-paginated resume list via @tanstack/query
  - Sort: active-first per BR-WF-15
  - Query key: `['resumes', 'list']`, staleTime: 30s, gcTime: 5min
  - **Traces**: logical-components.md section 1.3, performance-design.md section 1.2

- [x] **Step 2.5**: Create `packages/features/career/resume/hooks/useResumeEditor.ts`
  - Implements full state machine from business-logic-model.md (useResumeEditor)
  - `updateField`, `saveChanges` (with 409 conflict handling), `dispatchTailoring`, `pollJobStatus`
  - Integrates `useUnsavedChangesGuard`, `useJobPolling`
  - Read-only mode when `isLocked === true` (BR-WF-16)
  - **Traces**: business-logic-model.md (useResumeEditor), BR-WF-14, BR-WF-16

- [x] **Step 2.6**: Create `packages/features/career/resume/hooks/useTailoringReview.ts`
  - Per-field accept/reject state management
  - `toggleAcceptField`, `acceptAll`, `submitAccepted`
  - Stale detection and advisory banner
  - **Traces**: business-logic-model.md (useTailoringReview), BR-WF-17

- [x] **Step 2.7**: Create `packages/features/career/resume/components/ResumeListView.tsx`
  - Renders paginated resume list with active-first ordering
  - Uses virtual scroll when > 20 items
  - Active resume badge per BR-WF-15
  - `data-testid` on all interactive elements (list items, "New Resume" button)
  - **Traces**: BR-WF-15, performance-design.md section 6.1

- [x] **Step 2.8**: Create `packages/features/career/resume/components/ResumeEditorForm.tsx`
  - Multi-section form with per-field validation
  - Submit button disabled during `isSubmitting` (BR-WF-14)
  - Read-only mode with progress indicator when locked (BR-WF-16)
  - Error display mapping per BR-WF-26
  - `data-testid` on all form inputs and submit buttons
  - **Traces**: BR-WF-12, BR-WF-14, BR-WF-16, BR-WF-26

- [x] **Step 2.9**: Create `packages/features/career/resume/components/TailoringReviewPanel.tsx`
  - Per-suggestion diff display (original vs. suggested)
  - Individual accept/reject toggles + bulk "Accept All"
  - Stale banner rendering
  - `data-testid` on accept/reject buttons
  - **Traces**: BR-WF-17

- [x] **Step 2.10**: Create `packages/features/career/resume/index.ts`
  - Barrel export of all hooks, components, and types (named exports only)
  - **Traces**: domain-entities.md section 1.2 (Export Boundary Contract), INV-WF-13

---

### Phase 3: Career Feature Package -- Cover Letter, Portfolio, Job Posting

- [x] **Step 3.1**: Create `packages/features/career/cover-letter/` package
  - Types: `CoverLetterListItemVM`, `CoverLetterDetailVM`, `CoverLetterQuestionVM`, `CoverLetterWizardStepVM`
  - Hooks: `useCoverLetterList`, `useCoverLetterEditor` (2s auto-save debounce per BR-WF-18), `useCoverLetterWizard`
  - Components: `CoverLetterListView`, `CoverLetterWizardStepper`, `CoverLetterQuestionEditor` (save status indicator)
  - Index barrel
  - **Traces**: domain-entities.md section 4.2, BR-WF-18, performance-design.md section 4.2

- [x] **Step 3.2**: Create `packages/features/career/portfolio/` package
  - Types: `PortfolioListItemVM`, `PortfolioDetailVM`, `PortfolioSectionVM`, `PortfolioAssetVM`, `PortfolioGenerationInputVM`
  - Hooks: `usePortfolioList`, `usePortfolioEditor`, `usePortfolioGeneration` (job polling), `usePortfolioPublish`, `usePortfolioAssets` (10MB/type validation)
  - Components: `PortfolioListView`, `PortfolioEditorLayout`, `PortfolioSectionEditor`, `PortfolioAssetManager`, `PortfolioGenerationStatus`, `PortfolioPublishDialog`, `PortfolioPreviewFrame`
  - Index barrel
  - **Traces**: domain-entities.md section 4.3, security-design.md section 4.2 (file validation)

- [x] **Step 3.3**: Create `packages/features/career/job-posting/` package
  - Types: `JobPostingListItemVM`, `JobPostingDetailVM`, `JobPostingFolderVM`, `JobPostingImportDraftVM`, `ExtractedJobFieldsVM`, `ImportWarningVM`, `CalendarDayVM`, `CalendarEventVM`
  - Hooks: `useJobPostingSearch` (300ms debounce), `useJobPostingDetail`, `useJobPostingUrlImport` (state machine: URL_INPUT->EXTRACTING->REVIEW->CONFIRMING->DONE), `useJobPostingFolders`, `useJobPostingCalendar`
  - Components: `JobPostingSearchView`, `JobPostingUrlImportWizard`, `JobPostingImportReviewStep` (all fields editable), `JobPostingFolderTree`, `JobPostingCalendarView`, `JobPostingStatusBadge`
  - Index barrel
  - **Traces**: domain-entities.md section 4.4, BR-WF-09, BR-WF-21, BR-WF-22

- [x] **Step 3.4**: Create `packages/features/career/index.ts` barrel
  - Re-export all career sub-package named exports

---

### Phase 4: Community Feature Package

- [x] **Step 4.1**: Create `packages/features/community/types/`
  - `FeedPostVM`, `PostDetailVM`, `CommentVM`, `PostComposerFormVM`
  - **Traces**: domain-entities.md section 5

- [x] **Step 4.2**: Create `packages/features/community/hooks/`
  - `useCommunityFeed`: Cursor-paginated feed, optimistic like/bookmark toggles (BR-WF-20)
  - `usePostDetail`: Post with comment thread (cursor-paginated comments)
  - `usePostComposer`: Post creation with unsaved changes guard
  - `useCommentThread`: Comment CRUD with optimistic add/delete
  - **Traces**: business-logic-model.md (useCommunityFeed), performance-design.md section 1.2

- [x] **Step 4.3**: Create `packages/features/community/components/`
  - `CommunityFeedView` (virtual scroll > 20 posts), `FeedPostCard` (React.memo), `PostDetailView`, `PostComposerDialog`, `CommentThread`, `CommentInput`, `ConnectionList`
  - `data-testid` on like/bookmark/comment buttons
  - **Traces**: performance-design.md section 6.1, 6.2

- [x] **Step 4.4**: Create `packages/features/community/utils/content-sanitizer.ts`
  - Sanitized HTML type guard for `dangerouslySetInnerHTML` usage
  - **Traces**: security-design.md section 4.3

- [x] **Step 4.5**: Create `packages/features/community/index.ts` barrel

---

### Phase 5: Interview Feature Package

- [x] **Step 5.1**: Create `packages/features/interview/types/`
  - `InterviewSetupVM`, `InterviewTypeOptionVM`, `DeviceCheckStatus`
  - `InterviewSessionVM`, `InterviewTurnVM`, `TurnEvaluationVM`, `RealtimeConnectionStatus`
  - `InterviewReportVM`, `ReportCategoryScoreVM`, `TurnHighlightVM`
  - **Traces**: domain-entities.md section 6

- [x] **Step 5.2**: Create `packages/features/interview/hooks/`
  - `useInterviewSetup`: Type selection, resume linking, device check state machine
  - `useInterviewSession`: Active session state, turn display, WebSocket connection status via PlatformApiPort.subscribe
  - `useInterviewReport`: Report view with generation polling via useJobPolling
  - **Traces**: business-logic-model.md (useInterviewSession), logical-components.md section 1.5

- [x] **Step 5.3**: Create `packages/features/interview/components/`
  - `InterviewSetupForm`, `InterviewSessionControls`, `InterviewTurnDisplay`, `InterviewReportView`, `InterviewReportSummary`, `InterviewDeviceCheck`
  - `data-testid` on start/stop/pause controls
  - **Traces**: domain-entities.md section 6

- [x] **Step 5.4**: Create `packages/features/interview/index.ts` barrel

---

### Phase 6: Workspace Feature Package

- [x] **Step 6.1**: Create `packages/features/workspace/types/`
  - `WorkspaceListItemVM`, `WorkspaceRoomVM`, `WorkspaceMemberVM`, `WorkspaceDocumentVM`, `WorkspaceChatMessageVM`, `PresenceUpdateVM`
  - **Traces**: domain-entities.md section 7

- [x] **Step 6.2**: Create `packages/features/workspace/hooks/`
  - `useWorkspaceList`: Paginated workspace list with unread indicators
  - `useWorkspacePresence`: Real-time presence subscription, cursor throttled at 100ms (BR-WF-23)
  - `useWorkspaceChat`: Real-time chat messages, cursor-paginated history
  - `useWorkspaceDocument`: Collaborative document state via PlatformApiPort.subscribe
  - **Traces**: business-logic-model.md (useWorkspacePresence), BR-WF-23, BR-WF-24

- [x] **Step 6.3**: Create `packages/features/workspace/components/`
  - `WorkspaceListView`, `WorkspaceRoomLayout`, `WorkspacePresenceBar`, `WorkspaceChatPanel` (virtual scroll > 100 messages), `WorkspaceDocumentEditor`, `WorkspaceMemberList`
  - Connection status indicator + graceful degradation (BR-WF-24)
  - `data-testid` on send/edit/member actions
  - **Traces**: BR-WF-24, performance-design.md section 6.1

- [x] **Step 6.4**: Create `packages/features/workspace/index.ts` barrel

---

### Phase 7: Content Feature Package

- [x] **Step 7.1**: Create `packages/features/content/types/`
  - `ContentItemVM`, `ContentCategory`, `ContentDetailVM`
  - **Traces**: domain-entities.md section 8

- [x] **Step 7.2**: Create `packages/features/content/hooks/`
  - `useContentFeed`: Cursor-paginated with category filter, staleTime 60s
  - `useContentDetail`: Single content item with related items
  - `useContentBookmarks`: Optimistic bookmark toggle via useOptimisticToggle
  - **Traces**: business-logic-model.md (useContentFeed), performance-design.md section 1.2

- [x] **Step 7.3**: Create `packages/features/content/components/`
  - `ContentFeedView` (virtual scroll > 20 items), `ContentCard` (React.memo), `ContentDetailView`, `ContentBookmarkList`, `ContentCategoryFilter`
  - External links with `rel="noopener noreferrer" target="_blank"` (security-design.md section 4.3)
  - `data-testid` on bookmark toggles and category filters
  - **Traces**: security-design.md section 4.3, performance-design.md section 6.1

- [x] **Step 7.4**: Create `packages/features/content/index.ts` barrel

---

### Phase 8: MSW Mock Handlers and Test Infrastructure

- [x] **Step 8.1**: Create `packages/features/__mocks__/handlers/` directory
  - `resume-handlers.ts`: MSW handlers for resume CRUD, tailoring, export
  - `cover-letter-handlers.ts`: MSW handlers for cover letter CRUD, question save
  - `portfolio-handlers.ts`: MSW handlers for portfolio CRUD, generation, publish
  - `job-posting-handlers.ts`: MSW handlers for search, import, folders, calendar
  - `community-handlers.ts`: MSW handlers for feed, posts, comments, like/bookmark
  - `interview-handlers.ts`: MSW handlers for setup, session, report
  - `workspace-handlers.ts`: MSW handlers for list, presence, chat, document
  - `content-handlers.ts`: MSW handlers for feed, detail, bookmarks
  - `notification-handlers.ts`: MSW handlers for list, mark-read
  - **Traces**: tech-stack-decisions.md section 5.1 (MSW)

- [x] **Step 8.2**: Create `packages/features/__mocks__/server.ts`
  - MSW `setupServer` combining all handlers
  - Export for use in test setup

- [x] **Step 8.3**: Create `packages/features/__mocks__/port-mocks.ts`
  - Mock implementations of `RouterPort`, `AuthSessionPort`, `PlatformApiPort`
  - `createMockPortProvider()` test wrapper component
  - **Traces**: BR-WF-04 (port injection testing)

- [x] **Step 8.4**: Create `packages/features/vitest.setup.ts`
  - Import @testing-library/jest-dom matchers
  - Configure MSW server (beforeAll/afterEach/afterAll)
  - Configure axe-core defaults

---

### Phase 9: Unit Tests -- Shared Hooks (10-15 tests each)

- [x] **Step 9.1**: Create `packages/features/_shared/hooks/__tests__/useAsyncOperation.test.ts`
  - Tests: idle state, loading transition, success state, error state, reset, multiple executions, concurrent call handling, error mapping (401/403/404/409/422/5xx/network), retryable flag
  - **Traces**: domain-entities.md section 3.1, BR-WF-26

- [x] **Step 9.2**: Create `packages/features/_shared/hooks/__tests__/usePagination.test.ts`
  - Tests: initial load, cursor-based next page, empty result, hasMore=false stops, IntersectionObserver trigger, throttled scroll (200ms), deduplication within staleTime, error on load-more, reset on filter change, refetch
  - **Traces**: BR-WF-19, performance-design.md section 5.1

- [x] **Step 9.3**: Create `packages/features/_shared/hooks/__tests__/useOptimisticToggle.test.ts`
  - Tests: optimistic apply in same frame, revert on API failure, notification on revert, queue serialization (rapid triple toggle), success confirms server value, concurrent request prevention, different resource IDs independent, error with retryable flag
  - **Traces**: BR-WF-20, domain-entities.md section 10.4

- [x] **Step 9.4**: Create `packages/features/_shared/hooks/__tests__/useUnsavedChangesGuard.test.ts`
  - Tests: clean form no guard, dirty form blocks navigation, confirmation dialog shown, user confirms allows navigation, user cancels stays, successful submit clears guard, beforeunload fires when dirty, beforeunload silent when clean, reset clears dirty state, multiple forms independent
  - **Traces**: BR-WF-13, domain-entities.md section 10.5

- [x] **Step 9.5**: Create `packages/features/_shared/hooks/__tests__/useJobPolling.test.ts`
  - Tests: initial 3s interval, transition to 5s at 30s, transition to 10s at 120s, stop at 600s, COMPLETED terminal state stops, FAILED terminal state stops, CANCELLED terminal state stops, backoff on retryable poll error, fatal poll error terminates, user cancel sends cancel request, progress percentage updates, null jobId disabled
  - **Traces**: performance-design.md section 4.1, domain-entities.md section 10.3

- [x] **Step 9.6**: Create `packages/features/_shared/hooks/__tests__/useNotifications.test.ts`
  - Tests: initial fetch, 30s polling, markRead optimistic update, markRead revert on failure, markAllRead optimistic, markAllRead revert, unreadCount computation, polling stops on unmount, empty notification list, stale data refetch on focus
  - **Traces**: business-logic-model.md (Notification Polling)

- [x] **Step 9.7**: Create `packages/features/_shared/hooks/__tests__/useDebouncedCallback.test.ts`
  - Tests: fires after delay, resets on rapid calls, cleanup on unmount, zero calls during delay, exact delay timing, callback ref update
  - **Traces**: performance-design.md section 4.2

- [x] **Step 9.8**: Create `packages/features/_shared/hooks/__tests__/useThrottledCallback.test.ts`
  - Tests: fires immediately on first call, blocks within interval, fires after interval, rapid calls produce max rate, cleanup on unmount
  - **Traces**: performance-design.md section 4.2

---

### Phase 10: Unit Tests -- Career Resume (10-15 tests each)

- [x] **Step 10.1**: Create `packages/features/career/resume/utils/__tests__/completeness-scoring.test.ts`
  - Tests: empty resume = 0, full resume = 100, personalInfo.fullName += 10, email += 5, linkedInUrl += 5, summary >= 100 chars += 15, 1 workExperience += 20, 2+ workExperiences += 30, 1 education += 10, 5+ skills += 10, 1 certification += 5, 1 project += 10, cap at 100, partial fields
  - **Traces**: business-logic-model.md (computeCompletenessScore)

- [ ] **Step 10.2**: Create `packages/features/career/resume/hooks/__tests__/useResumeList.test.ts`
  - Tests: initial load, active resume first in list, pagination cursor, empty list state, filter by status, loading state, error state, cache invalidation on create, refetch on window focus, staleTime 30s respected
  - **Traces**: BR-WF-15, performance-design.md section 1.2

- [ ] **Step 10.3**: Create `packages/features/career/resume/hooks/__tests__/useResumeEditor.test.ts`
  - Tests: load resume on mount, updateField sets isDirty, saveChanges success clears dirty, saveChanges 409 shows conflict dialog, saveChanges 422 maps field errors, double-submit prevention (isSubmitting), locked resume read-only, dispatchTailoring sets isLocked, pollJobStatus COMPLETED navigates, pollJobStatus FAILED shows error, unsaved guard integration, form validation on blur
  - **Traces**: business-logic-model.md (useResumeEditor), BR-WF-14, BR-WF-16

- [ ] **Step 10.4**: Create `packages/features/career/resume/hooks/__tests__/useTailoringReview.test.ts`
  - Tests: load original + tailored, toggleAcceptField individual, acceptAll selects all, submitAccepted sends only accepted, stale detection shows banner, stale disables acceptAll, empty suggestions edge case, submit error handling, navigation after success, baseRevision mismatch detection
  - **Traces**: business-logic-model.md (useTailoringReview), BR-WF-17

- [x] **Step 10.5**: Create `packages/features/career/resume/components/__tests__/ResumeListView.test.tsx`
  - Tests: renders list items, active badge visible, active first in order, empty state message, loading skeleton, error state with retry, pagination trigger on scroll, link navigation via RouterPort, accessibility (axe-core zero violations), keyboard navigation, data-testid presence
  - **Traces**: BR-WF-15, accessibility contract

- [x] **Step 10.6**: Create `packages/features/career/resume/components/__tests__/ResumeEditorForm.test.tsx`
  - Tests: renders fields, input updates state, submit button disabled during submission, locked mode disables all inputs, locked mode shows progress indicator, API field errors displayed per field, unsaved changes warning on navigate, successful save clears dirty, form accessible (axe-core), keyboard tab order, aria-describedby on errors, data-testid presence
  - **Traces**: BR-WF-12, BR-WF-14, BR-WF-16, accessibility contract

- [x] **Step 10.7**: Create `packages/features/career/resume/components/__tests__/TailoringReviewPanel.test.tsx`
  - Tests: renders per-suggestion diffs, accept/reject toggle per item, Accept All bulk action, only accepted sent on submit, stale banner visible when isStale, disabled acceptAll when stale, diff shows original vs suggested, confidence indicator, axe-core accessibility, keyboard navigation, data-testid presence
  - **Traces**: BR-WF-17, accessibility contract

---

### Phase 11: Unit Tests -- Career Other Packages (10-15 tests each)

- [ ] **Step 11.1**: Create `packages/features/career/cover-letter/hooks/__tests__/useCoverLetterEditor.test.ts`
  - Tests: auto-save fires after 2s debounce, auto-save does NOT mark confirmed, explicit confirm marks CONFIRMED, save status indicator transitions, save error preserves local text, unsaved guard, question progress tracking, draft text persistence across re-render, concurrent save prevention
  - **Traces**: BR-WF-18

- [ ] **Step 11.2**: Create `packages/features/career/job-posting/hooks/__tests__/useJobPostingUrlImport.test.ts`
  - Tests: state machine URL_INPUT->EXTRACTING->REVIEW->CONFIRMING->DONE, no skip from EXTRACTING to CONFIRMING, review step shows all fields, user override merges with extracted, confirm creates posting, navigate away discards draft (BR-WF-22), dirty warning on navigate (BR-WF-13), extraction error handling, invalid URL handling, each field editable in review
  - **Traces**: BR-WF-09, BR-WF-21, BR-WF-22

- [ ] **Step 11.3**: Create `packages/features/career/portfolio/hooks/__tests__/usePortfolioGeneration.test.ts`
  - Tests: dispatch generation job, polling starts after dispatch, COMPLETED stops polling, FAILED stops polling with error, progress percentage updates, cancel job, generation input validation, sourceResumeId required check, navigate to editor on complete
  - **Traces**: logical-components.md section 1.3

- [ ] **Step 11.4**: Create `packages/features/career/portfolio/hooks/__tests__/usePortfolioAssets.test.ts`
  - Tests: upload success, file > 10MB rejected, invalid MIME type rejected, multiple files upload, CDN URL returned, asset deletion, used-in-sections tracking, upload progress, upload error with retry, concurrent upload limit
  - **Traces**: security-design.md section 4.2

---

### Phase 12: Unit Tests -- Community, Interview, Workspace, Content (10-15 tests each)

- [x] **Step 12.1**: Create `packages/features/community/hooks/__tests__/useCommunityFeed.test.ts`
  - Tests: initial load, cursor pagination, optimistic like toggle, like revert on failure, optimistic bookmark toggle, bookmark revert on failure, filter change resets cursor, empty feed state, error state with retry, loading more shows indicator, staleTime 15s, rapid toggle queue serialization
  - **Traces**: business-logic-model.md (useCommunityFeed), BR-WF-20

- [x] **Step 12.2**: Create `packages/features/community/components/__tests__/FeedPostCard.test.tsx`
  - Tests: renders post content, like button toggles, bookmark button toggles, author avatar/name, timestamp display, tag rendering, link card variant, image card variant, axe-core accessibility, keyboard interaction, memoization (React.memo prevents re-render), data-testid presence
  - **Traces**: performance-design.md section 6.2, accessibility contract

- [ ] **Step 12.3**: Create `packages/features/interview/hooks/__tests__/useInterviewSession.test.ts`
  - Tests: start session creates ticket, navigate to session route, WebSocket subscription setup, turn rendering (interviewer/candidate), partial turn (streaming), connection status transitions, disconnected state handling, session complete navigation to report, INTERRUPTED state display, timer/duration tracking
  - **Traces**: business-logic-model.md (useInterviewSession)

- [ ] **Step 12.4**: Create `packages/features/interview/hooks/__tests__/useInterviewReport.test.ts`
  - Tests: load completed report, generation polling when GENERATING, READY state renders report, FAILED state shows error, overall score display, category scores rendering, strengths/improvements lists, turn highlights navigation, job polling integration, report cached after load
  - **Traces**: logical-components.md section 1.5

- [x] **Step 12.5**: Create `packages/features/workspace/hooks/__tests__/useWorkspacePresence.test.ts`
  - Tests: subscription setup on mount, presence events update members, cursor update throttled at 100ms (max 10/s), unsubscribe on unmount, member_joined adds to list, member_left removes from list, connection status tracking, disconnected shows indicator, reconnection automatic, local state preserved during disconnect
  - **Traces**: BR-WF-23, BR-WF-24

- [x] **Step 12.6**: Create `packages/features/workspace/hooks/__tests__/useWorkspaceChat.test.ts`
  - Tests: initial history load (cursor-paginated), real-time message receipt, send message, optimistic message add, message failure revert, load older messages (scroll-up), disconnect disables send, reconnect reconciles, empty chat state, virtual scroll integration (> 100 messages)
  - **Traces**: BR-WF-24, performance-design.md section 6.1

- [x] **Step 12.7**: Create `packages/features/content/hooks/__tests__/useContentFeed.test.ts`
  - Tests: initial load, category filter change, cursor pagination, bookmark toggle optimistic, bookmark revert on failure, staleTime 60s, empty state, error state retry, load more trigger, related items in detail
  - **Traces**: business-logic-model.md (useContentFeed), performance-design.md section 1.2

- [x] **Step 12.8**: Create `packages/features/content/components/__tests__/ContentFeedView.test.tsx`
  - Tests: renders content cards, category filter buttons, external link `rel` attributes, lazy loading images, virtual scroll > 20 items, empty state, loading skeleton, error retry, axe-core accessibility, keyboard navigation, data-testid presence
  - **Traces**: security-design.md section 4.3, accessibility contract

---

### Phase 13: Integration Tests

- [ ] **Step 13.1**: Create `packages/features/__tests__/integration/resume-editor-flow.test.tsx`
  - Full flow: load -> edit -> save -> conflict handling -> tailoring dispatch -> poll -> review
  - Uses MSW handlers with realistic response sequences
  - Verifies cache invalidation across hooks
  - **Traces**: business-logic-model.md complete resume flow

- [ ] **Step 13.2**: Create `packages/features/__tests__/integration/job-import-flow.test.tsx`
  - Full flow: URL input -> extraction -> review/edit -> confirm -> navigate to detail
  - Verifies state machine enforces non-skippable REVIEW step
  - Verifies draft volatility (no persistence before confirm)
  - **Traces**: BR-WF-09, BR-WF-21, BR-WF-22

- [x] **Step 13.3**: Create `packages/features/__tests__/integration/optimistic-toggle-flow.test.tsx`
  - Full flow: toggle -> optimistic update -> API success/failure -> confirm/revert
  - Tests rapid toggling queue serialization across community feed
  - **Traces**: BR-WF-20

- [x] **Step 13.4**: Create `packages/features/__tests__/integration/session-expiry-flow.test.tsx`
  - Full flow: authenticated -> session expires -> all queries abort -> cache clear -> redirect to login
  - Verifies cross-feature impact (career + community hooks both react)
  - **Traces**: security-design.md section 1.2

- [ ] **Step 13.5**: Create `packages/features/__tests__/integration/unsaved-changes-flow.test.tsx`
  - Full flow: edit form -> dirty state -> navigate attempt -> confirmation dialog -> confirm/cancel
  - Tests across resume editor, cover letter editor, post composer
  - **Traces**: BR-WF-13

---

### Phase 14: Shell Integration Layer (web-shell-core port providers)

- [ ] **Step 14.1**: Create `packages/web-shell/src/providers/PlatformApiProvider.tsx`
  - Implements `PlatformApiPort` using the generated OpenAPI client
  - Bearer token injection from session
  - Correlation ID generation (X-Correlation-ID)
  - 30s timeout via AbortController
  - Error envelope parsing to `ApiResult<T>`
  - **Traces**: domain-entities.md section 2.3, security-design.md section 7.1

- [ ] **Step 14.2**: Create `packages/web-shell/src/providers/AuthSessionProvider.tsx`
  - Implements `AuthSessionPort` wrapping next-auth session
  - Maps next-auth session to `SessionState` and `UiSession`
  - Session expiry detection and state emission
  - **Traces**: domain-entities.md section 2.2, security-design.md section 1.1

- [ ] **Step 14.3**: Create `packages/web-shell/src/providers/RouterProvider.tsx`
  - Implements `RouterPort` wrapping Next.js App Router
  - `useRouter()` adapter for navigate, refresh
  - `registerGuard()` integration with route change events
  - **Traces**: domain-entities.md section 2.1

- [ ] **Step 14.4**: Create `packages/web-shell/src/providers/QueryClientProvider.tsx`
  - Shared `QueryClient` instance with global defaults from performance-design.md
  - staleTime: 30s, gcTime: 5min, retry: 1 for queries, retry: 0 for mutations
  - Clear on session expiry
  - **Traces**: performance-design.md section 1.2

- [ ] **Step 14.5**: Update `packages/web-shell/src/app/(dashboard)/layout.tsx`
  - Wrap children with provider hierarchy: AuthSessionProvider -> PlatformApiProvider -> RouterProvider -> QueryClientProvider -> ErrorBoundary
  - Preserve existing auth redirect behavior
  - Preserve existing notification bell
  - **Traces**: logical-components.md section 2.1

---

### Phase 15: ESLint Configuration for Feature Package Isolation

- [ ] **Step 15.1**: Create `packages/features/.eslintrc.js` (flat config)
  - `no-restricted-imports`: block `next/*`, `react-router-dom`, `amazon-cognito-identity-js`, `@aws-amplify/*`, `aws-amplify`, `next-auth`, `axios`, `ky`, `got`, `node-fetch`
  - `no-restricted-globals`: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`
  - `jsx-a11y` plugin enabled with recommended rules
  - **Traces**: BR-WF-01, BR-WF-02, BR-WF-03, security-design.md section 1.2

---

### Phase 16: Package Wiring

- [x] **Step 16.1**: Update root `pnpm-workspace.yaml` to include `packages/features`
  - Add workspace reference
  - **Traces**: UoW-13 (packages/features deployment model)

- [ ] **Step 16.2**: Add `@aws-debut/features` dependency to `packages/web-shell/package.json`
  - Workspace protocol reference: `"@aws-debut/features": "workspace:*"`
  - Add @tanstack/react-query, @tanstack/react-query-devtools to web-shell dependencies
  - Add MSW to web-shell devDependencies for integration testing
  - **Traces**: tech-stack-decisions.md section 2.3

---

## Summary

| Phase | Steps | Focus |
|---|---|---|
| 1 | 13 steps | Shared infrastructure: types, hooks, context, barrel |
| 2 | 10 steps | Career/Resume: types, hooks, components, barrel |
| 3 | 4 steps | Career/CoverLetter, Portfolio, JobPosting |
| 4 | 5 steps | Community: types, hooks, components, utils, barrel |
| 5 | 4 steps | Interview: types, hooks, components, barrel |
| 6 | 4 steps | Workspace: types, hooks, components, barrel |
| 7 | 4 steps | Content: types, hooks, components, barrel |
| 8 | 4 steps | MSW handlers, mock providers, test infrastructure |
| 9 | 8 steps | Shared hooks unit tests (10-15 tests each) |
| 10 | 7 steps | Resume unit tests (10-15 tests each) |
| 11 | 4 steps | CoverLetter, JobPosting, Portfolio tests |
| 12 | 8 steps | Community, Interview, Workspace, Content tests |
| 13 | 5 steps | Integration tests (multi-hook flows) |
| 14 | 5 steps | Shell provider implementations |
| 15 | 1 step | ESLint isolation rules |
| 16 | 2 steps | Package wiring |
| **Total** | **88 steps** | |

---

## Verification Criteria

1. `pnpm typecheck` passes across all packages (zero TypeScript errors)
2. `pnpm --filter @aws-debut/features test` passes with >= 80% line coverage per feature package
3. Zero axe-core critical/serious violations in component tests
4. ESLint `no-restricted-imports` rule reports zero violations in `packages/features/`
5. All interactive elements have `data-testid` attributes
6. No direct `fetch`, `WebSocket`, or auth SDK imports in feature packages
7. All forms implement unsaved changes guard when dirty
8. All submit buttons disabled during `isSubmitting`
9. All feeds use cursor-based pagination (zero `page`/`offset` parameters)
10. All optimistic toggles revert on API failure with error notification
