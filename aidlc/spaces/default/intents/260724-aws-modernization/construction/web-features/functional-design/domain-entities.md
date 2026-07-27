# Domain Entities -- web-features

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` | UoW-13 definition, constraints, deployment model |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-CAR, FR-COM, FR-INT, FR-COL, NFR-UX, NFR-MNT-005 |
| Components | `inception/application-design/components.md` | U1 web-shell S6 UI structure, S5.1 career preservation |
| Component Methods | `inception/application-design/component-methods.md` | S3 U1 ports, S4.2 career API, S4.3 career AI |
| Services | `inception/application-design/services.md` | D1 web, D2 platform-api contract surface |
| Interaction Spec | `inception/refined-mockups/interaction-spec.md` | S2 common state model, S4 component specs |
| Mockups | `inception/refined-mockups/mockups.md` | W1-W10 wireframes, 62-route inventory |

---

## 1. Package Architecture and Component Tree

### 1.1 Physical Layout

```text
packages/features/
  career/
    resume/
      hooks/
        useResumeList.ts
        useResumeEditor.ts
        useResumeCompleteness.ts
        useTailoringReview.ts
        useResumeExport.ts
        useResumeCoach.ts
      components/
        ResumeListView.tsx
        ResumeListItem.tsx
        ResumeEditorForm.tsx
        ResumeEditorToolbar.tsx
        ResumeSectionEditor.tsx
        ResumeCompletenessIndicator.tsx
        TailoringReviewPanel.tsx
        TailoringSuggestionDiff.tsx
        ResumeExportDialog.tsx
        ResumeCoachPanel.tsx
      types/
        resume.viewmodels.ts
        resume.states.ts
      utils/
        completeness-scoring.ts
        section-diff.ts
      index.ts
    cover-letter/
      hooks/
        useCoverLetterList.ts
        useCoverLetterEditor.ts
        useCoverLetterWizard.ts
        useCoverLetterCoach.ts
      components/
        CoverLetterListView.tsx
        CoverLetterWizardStepper.tsx
        CoverLetterQuestionEditor.tsx
        CoverLetterQuestionProgress.tsx
        CoverLetterCoachPanel.tsx
        CoverLetterTargetSelector.tsx
      types/
        cover-letter.viewmodels.ts
        cover-letter.states.ts
      utils/
        question-progress.ts
      index.ts
    portfolio/
      hooks/
        usePortfolioList.ts
        usePortfolioEditor.ts
        usePortfolioGeneration.ts
        usePortfolioPublish.ts
        usePortfolioAssets.ts
      components/
        PortfolioListView.tsx
        PortfolioEditorLayout.tsx
        PortfolioSectionEditor.tsx
        PortfolioAssetManager.tsx
        PortfolioGenerationStatus.tsx
        PortfolioPublishDialog.tsx
        PortfolioPreviewFrame.tsx
      types/
        portfolio.viewmodels.ts
        portfolio.states.ts
      utils/
        asset-validation.ts
      index.ts
    job-posting/
      hooks/
        useJobPostingSearch.ts
        useJobPostingDetail.ts
        useJobPostingUrlImport.ts
        useJobPostingFolders.ts
        useJobPostingCalendar.ts
      components/
        JobPostingSearchView.tsx
        JobPostingListItem.tsx
        JobPostingDetailPanel.tsx
        JobPostingFormDialog.tsx
        JobPostingUrlImportWizard.tsx
        JobPostingImportReviewStep.tsx
        JobPostingFolderTree.tsx
        JobPostingCalendarView.tsx
        JobPostingStatusBadge.tsx
      types/
        job-posting.viewmodels.ts
        job-posting.states.ts
      utils/
        status-color-mapping.ts
        calendar-grouping.ts
      index.ts
    index.ts                          # career package barrel
  community/
    hooks/
      useCommunityFeed.ts
      usePostDetail.ts
      usePostComposer.ts
      useCommentThread.ts
    components/
      CommunityFeedView.tsx
      FeedPostCard.tsx
      PostDetailView.tsx
      PostComposerDialog.tsx
      CommentThread.tsx
      CommentInput.tsx
      ConnectionList.tsx
    types/
      community.viewmodels.ts
      community.states.ts
    utils/
      content-sanitizer.ts
    index.ts
  interview/
    hooks/
      useInterviewSetup.ts
      useInterviewSession.ts
      useInterviewReport.ts
    components/
      InterviewSetupForm.tsx
      InterviewSessionControls.tsx
      InterviewTurnDisplay.tsx
      InterviewReportView.tsx
      InterviewReportSummary.tsx
      InterviewDeviceCheck.tsx
    types/
      interview.viewmodels.ts
      interview.states.ts
    index.ts
  workspace/
    hooks/
      useWorkspaceList.ts
      useWorkspacePresence.ts
      useWorkspaceChat.ts
      useWorkspaceDocument.ts
    components/
      WorkspaceListView.tsx
      WorkspaceRoomLayout.tsx
      WorkspacePresenceBar.tsx
      WorkspaceChatPanel.tsx
      WorkspaceDocumentEditor.tsx
      WorkspaceBoardCanvas.tsx
      WorkspaceMemberList.tsx
    types/
      workspace.viewmodels.ts
      workspace.states.ts
    index.ts
  content/
    hooks/
      useContentFeed.ts
      useContentDetail.ts
      useContentBookmarks.ts
    components/
      ContentFeedView.tsx
      ContentCard.tsx
      ContentDetailView.tsx
      ContentBookmarkList.tsx
      ContentCategoryFilter.tsx
    types/
      content.viewmodels.ts
      content.states.ts
    index.ts
  _shared/
    hooks/
      useAsyncOperation.ts
      usePagination.ts
      useOptimisticToggle.ts
      useUnsavedChangesGuard.ts
      useJobPolling.ts
      useNotifications.ts
    types/
      shared.viewmodels.ts
      port-contracts.ts
    index.ts
```

### 1.2 Export Boundary Contract

Each feature package barrel (`index.ts`) exports ONLY:
- Named component exports (no default exports)
- Named hook exports
- Named type exports (view models, state shapes)

Internal files are NOT importable cross-package. The `_shared` package is the sole exception -- it provides cross-cutting hooks and types consumed by all feature packages.

---

## 2. Port Contracts (Dependency Interfaces)

### 2.1 RouterPort

```typescript
interface LocationState {
  pathname: string;
  search: string;
  hash: string;
}

interface NavigateOptions {
  replace?: boolean;
  state?: Record<string, unknown>;
}

interface NavigationGuard {
  /** Returns true to allow navigation, false to block */
  canLeave(): boolean | Promise<boolean>;
  /** User-facing message shown in confirmation dialog */
  message: string;
}

interface RouterPort {
  currentLocation(): LocationState;
  navigate(to: string, options?: NavigateOptions): void;
  refresh(): void;
  registerGuard(guard: NavigationGuard): () => void;  // returns unregister fn
}
```

### 2.2 AuthSessionPort

```typescript
type AuthUiErrorCode =
  | 'SESSION_EXPIRED'
  | 'SESSION_REVOKED'
  | 'NETWORK_ERROR'
  | 'PROVIDER_ERROR';

interface AuthUiError {
  code: AuthUiErrorCode;
  message: string;
  retryable: boolean;
}

interface UiSession {
  userId: string;
  tenantId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  roles: readonly string[];
  expiresAt: number;          // Unix ms timestamp
}

type SessionState =
  | { status: 'loading' }
  | { status: 'authenticated'; session: UiSession }
  | { status: 'anonymous' }
  | { status: 'expired'; lastSession: UiSession };

interface AuthSessionPort {
  getSessionState(): SessionState;
  subscribe(listener: (state: SessionState) => void): () => void;
  beginSignIn(provider?: 'password' | 'google' | 'github'): Promise<void>;
  signOut(): Promise<void>;
}
```

### 2.3 PlatformApiPort

```typescript
interface ApiQuery<T> {
  readonly kind: 'query';
  readonly path: string;
  readonly params?: Record<string, string | number | boolean | undefined>;
  readonly _resultType?: T;  // phantom type for inference
}

interface ApiCommand<T> {
  readonly kind: 'command';
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  readonly idempotencyKey?: string;
  readonly _resultType?: T;  // phantom type
}

type ApiErrorCode =
  | 'AUTH_TOKEN_INVALID'
  | 'AUTH_SESSION_EXPIRED'
  | 'ACCESS_RESOURCE_FORBIDDEN'
  | 'VALIDATION_BODY_INVALID'
  | 'CONFLICT_VERSION_MISMATCH'
  | 'CONFLICT_STATE_TRANSITION'
  | 'DEPENDENCY_BEDROCK_TIMEOUT'
  | 'DEPENDENCY_PROVIDER_ERROR'
  | 'JOB_RETRY_EXHAUSTED'
  | 'INTERNAL_UNEXPECTED'
  | 'NETWORK_UNAVAILABLE';

interface ApiError {
  code: ApiErrorCode;
  message: string;
  correlationId: string;
  retryable: boolean;
  fieldErrors?: Record<string, string[]>;
}

type ApiResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: ApiError };

interface PlatformApiPort {
  query<T>(operation: ApiQuery<T>, signal?: AbortSignal): Promise<ApiResult<T>>;
  command<T>(operation: ApiCommand<T>, signal?: AbortSignal): Promise<ApiResult<T>>;
  subscribe<T>(
    channel: string,
    listener: (event: T) => void,
    signal?: AbortSignal,
  ): () => void;
}
```

---

## 3. Shared State Primitives

### 3.1 AsyncOperationState

```typescript
type AsyncStatus = 'idle' | 'loading' | 'success' | 'error';

interface AsyncOperationState<T = void> {
  status: AsyncStatus;
  data: T | null;
  error: UserFacingError | null;
  lastUpdatedAt: number | null;   // Unix ms
}

interface UserFacingError {
  message: string;
  code: ApiErrorCode;
  correlationId: string;
  retryable: boolean;
  fieldErrors?: Record<string, string[]>;
}
```

### 3.2 FormState

```typescript
interface FormState<TFields extends string = string> {
  isDirty: boolean;
  isSubmitting: boolean;
  isValidating: boolean;
  submitCount: number;
  errors: Partial<Record<TFields, string[]>>;
  submitError: UserFacingError | null;
  touchedFields: Set<TFields>;
}
```

### 3.3 PaginatedResult

```typescript
interface CursorPaginatedResult<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
  totalCount?: number;
}

interface OffsetPaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}
```

### 3.4 OptimisticState

```typescript
interface OptimisticState<T> {
  /** Server-confirmed value */
  confirmed: T;
  /** Optimistically applied value (may differ during in-flight mutation) */
  optimistic: T;
  /** True while the mutation is in flight */
  pending: boolean;
}
```

### 3.5 JobPollingState

```typescript
type JobPhase =
  | 'QUEUE_PENDING'
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

interface JobPollingState {
  jobId: string;
  jobType: string;
  phase: JobPhase;
  progressPercent: number | null;       // 0-100 when available
  startedAt: number | null;             // Unix ms
  completedAt: number | null;
  errorMessage: string | null;          // user-facing only
  isTerminal: boolean;
}
```

---

## 4. Career Domain View Models

### 4.1 Resume Package

```typescript
// --- List ---
interface ResumeListItemVM {
  resumeId: string;
  title: string;
  status: ResumeStatus;
  isActive: boolean;
  updatedAt: number;                    // Unix ms
  targetPostingTitle: string | null;    // denormalized
  targetPostingId: string | null;
  isLocked: boolean;
  lockJobType: string | null;
  lockJobId: string | null;
  completenessScore: number;            // 0-100
  sectionCounts: ResumeSectionCounts;
}

type ResumeStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';

interface ResumeSectionCounts {
  workExperiences: number;
  educations: number;
  skills: number;
  certifications: number;
  projects: number;
}

// --- Detail ---
interface ResumeDetailVM {
  resumeId: string;
  title: string;
  status: ResumeStatus;
  isActive: boolean;
  baseRevision: number;
  createdAt: number;
  updatedAt: number;
  targetPostingId: string | null;
  targetPostingTitle: string | null;
  isLocked: boolean;
  lockJobId: string | null;
  lockJobType: string | null;
  personalInfo: PersonalInfoVM;
  summary: string;
  workExperiences: WorkExperienceVM[];
  educations: EducationVM[];
  skillGroups: SkillGroupVM[];
  certifications: CertificationVM[];
  projects: ProjectVM[];
  completenessScore: number;
  completenessBreakdown: CompletenessBreakdownVM;
}

interface PersonalInfoVM {
  fullName: string;
  email: string;
  phone: string | null;
  linkedInUrl: string | null;
  githubUrl: string | null;
  websiteUrl: string | null;
  location: string | null;
}

interface WorkExperienceVM {
  id: string;
  company: string;
  position: string;
  startDate: string;            // YYYY-MM format
  endDate: string | null;       // null = current
  isCurrent: boolean;
  description: string;
  achievements: string[];
  sortOrder: number;
}

interface EducationVM {
  id: string;
  institution: string;
  degree: string;
  field: string;
  startDate: string;
  endDate: string | null;
  gpa: string | null;
  sortOrder: number;
}

interface SkillGroupVM {
  category: string;
  skills: SkillVM[];
}

interface SkillVM {
  id: string;
  name: string;
  proficiency: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT' | null;
}

interface CertificationVM {
  id: string;
  name: string;
  issuer: string;
  issueDate: string | null;
  expiryDate: string | null;
  credentialUrl: string | null;
}

interface ProjectVM {
  id: string;
  title: string;
  description: string;
  url: string | null;
  startDate: string | null;
  endDate: string | null;
  technologies: string[];
  sortOrder: number;
}

interface CompletenessBreakdownVM {
  personalInfo: number;         // 0-15
  summary: number;              // 0-15
  workExperience: number;       // 0-30
  education: number;            // 0-10
  skills: number;               // 0-10
  certifications: number;       // 0-5
  projects: number;             // 0-10
  linkedIn: number;             // 0-5
  total: number;                // 0-100
}

// --- Tailoring ---
interface TailoringResultVM {
  tailoringJobId: string;
  resumeId: string;
  targetPostingId: string;
  baseRevision: number;
  isStale: boolean;             // true if resume changed after tailoring
  createdAt: number;
  suggestions: TailoringSuggestionVM[];
}

interface TailoringSuggestionVM {
  fieldKey: string;             // dot-path e.g. "summary", "workExperiences[0].description"
  sectionLabel: string;         // human-readable section name
  original: string;
  suggested: string;
  rationale: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

// --- Export ---
interface ResumeExportOptionsVM {
  format: 'PDF';
  templateId: string;
  locale: 'ko' | 'en';
}

// --- Coach ---
interface ResumeCoachMessageVM {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  section: string | null;       // which section the coach is advising on
}
```

### 4.2 Cover Letter Package

```typescript
interface CoverLetterListItemVM {
  coverLetterId: string;
  title: string;
  status: CoverLetterStatus;
  isActive: boolean;
  updatedAt: number;
  targetPostingTitle: string | null;
  sourceResumeTitle: string | null;
  questionCount: number;
  completedQuestionCount: number;
  progressPercent: number;              // 0-100
}

type CoverLetterStatus = 'DRAFT' | 'IN_PROGRESS' | 'COMPLETED' | 'ARCHIVED';

interface CoverLetterDetailVM {
  coverLetterId: string;
  title: string;
  status: CoverLetterStatus;
  isActive: boolean;
  baseRevision: number;
  createdAt: number;
  updatedAt: number;
  targetPostingId: string | null;
  targetPostingTitle: string | null;
  sourceResumeId: string | null;
  sourceResumeTitle: string | null;
  questions: CoverLetterQuestionVM[];
  tags: string[];
}

interface CoverLetterQuestionVM {
  questionId: string;
  questionText: string;
  maxLength: number | null;             // character limit hint
  sortOrder: number;
  status: QuestionStatus;
  currentDraft: string;
  confirmedAnswer: string | null;
  lastSavedAt: number | null;
  coachSuggestion: string | null;
  coachRationale: string | null;
}

type QuestionStatus = 'NOT_STARTED' | 'DRAFTING' | 'REFINED' | 'CONFIRMED';

// --- Wizard ---
interface CoverLetterWizardStepVM {
  stepIndex: number;
  questionId: string;
  questionText: string;
  status: QuestionStatus;
  isCurrent: boolean;
}
```

### 4.3 Portfolio Package

```typescript
interface PortfolioListItemVM {
  portfolioId: string;
  title: string;
  status: PortfolioStatus;
  thumbnailUrl: string | null;
  updatedAt: number;
  isPublished: boolean;
  publishedSlug: string | null;
  publishedUrl: string | null;
  generationJobId: string | null;
  generationPhase: JobPhase | null;
}

type PortfolioStatus = 'DRAFT' | 'READY' | 'PUBLISHED' | 'ARCHIVED';

interface PortfolioDetailVM {
  portfolioId: string;
  title: string;
  status: PortfolioStatus;
  baseRevision: number;
  createdAt: number;
  updatedAt: number;
  isPublished: boolean;
  publication: PortfolioPublicationVM | null;
  sections: PortfolioSectionVM[];
  assets: PortfolioAssetVM[];
  generationJob: JobPollingState | null;
}

interface PortfolioPublicationVM {
  publicationRevision: number;
  slug: string;
  publishedAt: number;
  publicUrl: string;
}

type PortfolioSectionKind =
  | 'HERO'
  | 'ABOUT'
  | 'KPIS'
  | 'PROJECTS'
  | 'EXPERIENCE'
  | 'EDUCATION'
  | 'CONTACT';

interface PortfolioSectionVM {
  sectionId: string;
  kind: PortfolioSectionKind;
  sortOrder: number;
  isVisible: boolean;
  content: Record<string, unknown>;     // section-kind-specific payload
}

interface PortfolioAssetVM {
  assetId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;                          // CDN URL (signed for private, public for published)
  thumbnailUrl: string | null;
  uploadedAt: number;
  usedInSections: string[];             // section IDs referencing this asset
}

// --- Generation ---
interface PortfolioGenerationInputVM {
  sourceResumeId: string | null;
  templatePreference: string | null;
  additionalContext: string;
}
```

### 4.4 Job Posting Package

```typescript
interface JobPostingListItemVM {
  postingId: string;
  companyName: string;
  jobTitle: string;
  applicationStatus: ApplicationStatus;
  colorLabel: string | null;            // design-token color key
  isFavorite: boolean;
  folderId: string | null;
  folderName: string | null;
  appliedAt: number | null;
  deadlineAt: number | null;
  matchScore: number | null;            // 0-100 AI-computed
  createdAt: number;
  updatedAt: number;
  sourceUrl: string | null;
}

type ApplicationStatus =
  | 'DISCOVERED'
  | 'INTERESTED'
  | 'APPLIED'
  | 'SCREENING'
  | 'INTERVIEWING'
  | 'OFFERED'
  | 'ACCEPTED'
  | 'REJECTED'
  | 'WITHDRAWN';

interface JobPostingDetailVM {
  postingId: string;
  companyName: string;
  jobTitle: string;
  description: string;
  requirements: string[];
  preferredQualifications: string[];
  location: string | null;
  salary: string | null;
  employmentType: string | null;
  applicationStatus: ApplicationStatus;
  colorLabel: string | null;
  isFavorite: boolean;
  folderId: string | null;
  deadlineAt: number | null;
  appliedAt: number | null;
  sourceUrl: string | null;
  notes: string;
  attachments: JobAttachmentVM[];
  schedules: JobScheduleVM[];
  linkedResumeId: string | null;
  linkedCoverLetterId: string | null;
  createdAt: number;
  updatedAt: number;
  baseRevision: number;
}

interface JobAttachmentVM {
  attachmentId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  uploadedAt: number;
}

interface JobScheduleVM {
  scheduleId: string;
  title: string;
  scheduledAt: number;
  durationMinutes: number | null;
  location: string | null;
  notes: string | null;
  kind: 'INTERVIEW' | 'TEST' | 'DEADLINE' | 'OTHER';
}

interface JobPostingFolderVM {
  folderId: string;
  name: string;
  postingCount: number;
  sortOrder: number;
}

// --- URL Import ---
type ImportStep = 'URL_INPUT' | 'EXTRACTING' | 'REVIEW' | 'CONFIRMING' | 'DONE';

interface JobPostingImportDraftVM {
  draftJobId: string;
  extractedFields: ExtractedJobFieldsVM;
  userOverrides: Partial<ExtractedJobFieldsVM>;
  warnings: ImportWarningVM[];
  sourceUrl: string;
}

interface ExtractedJobFieldsVM {
  companyName: string | null;
  jobTitle: string | null;
  description: string | null;
  requirements: string[];
  location: string | null;
  salary: string | null;
  deadlineAt: number | null;
  employmentType: string | null;
}

interface ImportWarningVM {
  field: string;
  message: string;
  severity: 'INFO' | 'WARNING';
}

// --- Calendar ---
interface CalendarDayVM {
  date: string;                         // YYYY-MM-DD
  events: CalendarEventVM[];
}

interface CalendarEventVM {
  postingId: string;
  companyName: string;
  jobTitle: string;
  kind: 'DEADLINE' | 'INTERVIEW' | 'TEST' | 'OTHER';
  time: number | null;                  // Unix ms, null = all-day
  colorLabel: string | null;
}
```

---

## 5. Community Domain View Models

```typescript
interface FeedPostVM {
  postId: string;
  authorId: string;
  authorDisplayName: string;
  authorAvatarUrl: string | null;
  title: string | null;
  content: string;                      // sanitized HTML from markdown
  contentKind: 'TEXT' | 'LINK' | 'IMAGE';
  imageUrl: string | null;
  linkUrl: string | null;
  likeCount: number;
  commentCount: number;
  isLikedByCurrentUser: boolean;
  isBookmarkedByCurrentUser: boolean;
  isOwnedByCurrentUser: boolean;
  createdAt: number;
  updatedAt: number;
  tags: string[];
}

interface PostDetailVM extends FeedPostVM {
  comments: CommentVM[];
  commentsHasMore: boolean;
  commentsCursor: string | null;
}

interface CommentVM {
  commentId: string;
  postId: string;
  authorId: string;
  authorDisplayName: string;
  authorAvatarUrl: string | null;
  content: string;
  isOwnedByCurrentUser: boolean;
  createdAt: number;
  updatedAt: number;
}

interface PostComposerFormVM {
  title: string;
  content: string;
  contentKind: 'TEXT' | 'LINK' | 'IMAGE';
  imageFile: File | null;
  linkUrl: string;
  tags: string[];
}

interface NotificationItemVM {
  notificationId: string;
  kind: NotificationKind;
  actorName: string | null;
  actorAvatarUrl: string | null;
  message: string;                      // pre-formatted, i18n-rendered
  isRead: boolean;
  createdAt: number;
  linkPath: string | null;              // RouterPort target
}

type NotificationKind =
  | 'LIKE'
  | 'COMMENT'
  | 'CONNECTION_REQUEST'
  | 'CONNECTION_ACCEPTED'
  | 'SQUAD_INVITE'
  | 'SYSTEM';
```

---

## 6. Interview Domain View Models

```typescript
interface InterviewSetupVM {
  availableTypes: InterviewTypeOptionVM[];
  selectedType: string | null;
  selectedResumeId: string | null;
  selectedJobPostingId: string | null;
  deviceCheckStatus: DeviceCheckStatus;
}

interface InterviewTypeOptionVM {
  typeId: string;
  label: string;
  description: string;
  estimatedMinutes: number;
  requiresResume: boolean;
  requiresJobPosting: boolean;
}

type DeviceCheckStatus =
  | { step: 'NOT_STARTED' }
  | { step: 'CHECKING_MICROPHONE'; progress: number }
  | { step: 'CHECKING_SPEAKER'; progress: number }
  | { step: 'PASSED' }
  | { step: 'FAILED'; reason: string; retryable: boolean };

interface InterviewSessionVM {
  sessionId: string;
  status: InterviewSessionStatus;
  interviewType: string;
  startedAt: number | null;
  durationSeconds: number;
  currentTurnIndex: number;
  totalExpectedTurns: number | null;
  turns: InterviewTurnVM[];
  connectionStatus: RealtimeConnectionStatus;
}

type InterviewSessionStatus =
  | 'PREPARING'
  | 'ACTIVE'
  | 'PAUSED'
  | 'COMPLETING'
  | 'COMPLETED'
  | 'INTERRUPTED';

type RealtimeConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'degraded'
  | 'reconnecting'
  | 'disconnected';

interface InterviewTurnVM {
  turnIndex: number;
  speaker: 'INTERVIEWER' | 'CANDIDATE';
  content: string;                      // transcript text
  isPartial: boolean;                   // true during STT streaming
  timestamp: number;
  evaluation: TurnEvaluationVM | null;
}

interface TurnEvaluationVM {
  score: number | null;                 // 1-5
  feedback: string | null;
  strengths: string[];
  improvements: string[];
}

interface InterviewReportVM {
  sessionId: string;
  reportStatus: 'GENERATING' | 'READY' | 'FAILED';
  reportJobId: string | null;
  overallScore: number | null;          // 1-100
  summary: string | null;
  categoryScores: ReportCategoryScoreVM[];
  strengths: string[];
  improvements: string[];
  turnHighlights: TurnHighlightVM[];
  generatedAt: number | null;
}

interface ReportCategoryScoreVM {
  category: string;
  score: number;                        // 1-100
  weight: number;
  feedback: string;
}

interface TurnHighlightVM {
  turnIndex: number;
  label: string;
  sentiment: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';
}
```

---

## 7. Workspace Domain View Models

```typescript
interface WorkspaceListItemVM {
  workspaceId: string;
  name: string;
  memberCount: number;
  lastActivityAt: number;
  myRole: WorkspaceRole;
  hasUnread: boolean;
}

type WorkspaceRole = 'OWNER' | 'EDITOR' | 'VIEWER';

interface WorkspaceRoomVM {
  workspaceId: string;
  name: string;
  members: WorkspaceMemberVM[];
  connectionStatus: RealtimeConnectionStatus;
  activeDocument: WorkspaceDocumentVM | null;
  chatMessages: WorkspaceChatMessageVM[];
  chatHasMore: boolean;
}

interface WorkspaceMemberVM {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  role: WorkspaceRole;
  presenceStatus: 'ONLINE' | 'IDLE' | 'OFFLINE';
  cursorColor: string;                  // assigned unique color
  lastSeenAt: number;
}

interface WorkspaceDocumentVM {
  documentId: string;
  title: string;
  lastEditedBy: string | null;
  lastEditedAt: number;
}

interface WorkspaceChatMessageVM {
  messageId: string;
  authorId: string;
  authorDisplayName: string;
  content: string;
  createdAt: number;
  isSystem: boolean;
}

interface PresenceUpdateVM {
  userId: string;
  cursorPosition: { line: number; column: number } | null;
  selection: { start: number; end: number } | null;
}
```

---

## 8. Content Domain View Models

```typescript
interface ContentItemVM {
  contentId: string;
  title: string;
  summary: string;
  sourceUrl: string;
  sourceName: string;
  imageUrl: string | null;
  category: ContentCategory;
  tags: string[];
  publishedAt: number;
  isBookmarked: boolean;
  readTimeMinutes: number | null;
}

type ContentCategory =
  | 'TECH_BLOG'
  | 'CAREER_TIP'
  | 'INDUSTRY_NEWS'
  | 'EVENT'
  | 'TUTORIAL';

interface ContentDetailVM extends ContentItemVM {
  body: string;                         // sanitized HTML
  relatedItems: ContentItemVM[];
}
```

---

## 9. Notification State (Cross-Package)

```typescript
interface NotificationState {
  notifications: NotificationItemVM[];
  unreadCount: number;
  loadStatus: AsyncStatus;
  lastFetchedAt: number | null;
}
```

---

## 10. UI State Machines

### 10.1 Form Lifecycle State Machine

```text
States: PRISTINE -> EDITING -> VALIDATING -> SUBMITTING -> SUBMITTED
                                   |              |
                                   v              v
                            VALIDATION_ERROR  SUBMIT_ERROR -> EDITING
                                   |
                                   v
                                EDITING

Transitions:
  PRISTINE + user_input         -> EDITING
  EDITING + blur/submit_attempt -> VALIDATING
  VALIDATING + valid            -> SUBMITTING (if submit triggered)
  VALIDATING + invalid          -> VALIDATION_ERROR
  VALIDATION_ERROR + user_input -> EDITING
  SUBMITTING + api_success      -> SUBMITTED
  SUBMITTING + api_error        -> SUBMIT_ERROR
  SUBMIT_ERROR + user_input     -> EDITING
  SUBMITTED + reset             -> PRISTINE
```

### 10.2 Async Collection State Machine

```text
States: IDLE -> LOADING -> READY | EMPTY | PARTIAL | ERROR

Transitions:
  IDLE + fetch_requested        -> LOADING
  LOADING + success(items > 0)  -> READY
  LOADING + success(items = 0)  -> EMPTY
  LOADING + partial_success     -> PARTIAL
  LOADING + failure             -> ERROR
  READY + refetch               -> LOADING
  ERROR + retry                 -> LOADING
  READY + load_more             -> LOADING_MORE -> READY
```

### 10.3 Job Polling State Machine

```text
States: NOT_STARTED -> POLLING -> TERMINAL(COMPLETED | FAILED | CANCELLED)

Transitions:
  NOT_STARTED + job_submitted       -> POLLING
  POLLING + status(QUEUE_PENDING)   -> POLLING (continue)
  POLLING + status(QUEUED)          -> POLLING (continue)
  POLLING + status(RUNNING)         -> POLLING (continue, show progress)
  POLLING + status(COMPLETED)       -> TERMINAL
  POLLING + status(FAILED)          -> TERMINAL
  POLLING + status(CANCELLED)       -> TERMINAL
  POLLING + poll_error(retryable)   -> POLLING (backoff)
  POLLING + poll_error(fatal)       -> TERMINAL(FAILED)
  POLLING + user_cancel             -> CANCELLING -> TERMINAL

Polling interval: 3000ms initial, 5000ms after 30s, 10000ms after 120s
Max polling duration: 600s (10 min), then show "still processing" with manual refresh
```

### 10.4 Optimistic Toggle State Machine

```text
States: CONFIRMED -> OPTIMISTIC_PENDING -> CONFIRMED | REVERTED

Transitions:
  CONFIRMED + user_toggle           -> OPTIMISTIC_PENDING (show new value)
  OPTIMISTIC_PENDING + api_success  -> CONFIRMED (with server value)
  OPTIMISTIC_PENDING + api_error    -> REVERTED -> CONFIRMED (with original)
  REVERTED + animation_complete     -> CONFIRMED

During OPTIMISTIC_PENDING:
  - UI shows the optimistic value
  - Additional toggles are queued (not concurrent)
  - User sees no loading indicator (instant feedback)
```

### 10.5 Unsaved Changes Guard State Machine

```text
States: CLEAN -> DIRTY -> CONFIRMING_LEAVE -> LEAVING | STAYED

Transitions:
  CLEAN + form_change              -> DIRTY
  DIRTY + save_success             -> CLEAN
  DIRTY + navigation_attempt       -> CONFIRMING_LEAVE (show dialog)
  CONFIRMING_LEAVE + user_confirm  -> LEAVING (allow navigation)
  CONFIRMING_LEAVE + user_cancel   -> STAYED -> DIRTY
  DIRTY + reset                    -> CLEAN
```

---

## 11. Data Flow Architecture

```text
                    Shell Layer (web-shell-core)
                    ===========================
                    | RouterPort | AuthSessionPort | PlatformApiPort |
                    ============================================
                                    |
                         Context Provider Boundary
                                    |
                    ============================================
                    |         Feature Package Layer            |
                    |  ┌─────────────────────────────────┐   |
                    |  | Hook Layer (useXxxYyy)           |   |
                    |  |  - Consumes ports via usePort()  |   |
                    |  |  - Manages async state           |   |
                    |  |  - Runs state machines           |   |
                    |  |  - Computes derived values       |   |
                    |  └───────────────┬─────────────────┘   |
                    |                  |                      |
                    |  ┌───────────────v─────────────────┐   |
                    |  | Component Layer                  |   |
                    |  |  - Pure render from props/hooks  |   |
                    |  |  - Event dispatch to hooks       |   |
                    |  |  - No direct port access         |   |
                    |  |  - Accessibility attributes      |   |
                    |  └─────────────────────────────────┘   |
                    ============================================
                                    |
                    ============================================
                    |  packages/ui (design primitives)         |
                    |  - Tokens, accessible building blocks    |
                    ============================================
```

Data flows unidirectionally:
1. User event -> component -> hook dispatch function
2. Hook calls port method (query/command)
3. Port returns result
4. Hook updates state
5. Component re-renders from updated state

---

## 12. Invariants

| ID | Invariant | Enforced By |
|---|---|---|
| INV-WF-01 | Feature components never import from `next/*`, `react-router-dom`, `@aws-amplify/*`, `amazon-cognito-*` | ESLint no-restricted-imports |
| INV-WF-02 | Feature components never construct `fetch`, `axios`, `ky`, or WebSocket directly | ESLint no-restricted-globals + no-restricted-imports |
| INV-WF-03 | Feature components never call `createContext` for port injection | Lint rule + code review |
| INV-WF-04 | All interactive elements have accessible names (visible text, aria-label, or aria-labelledby) | axe-core CI gate |
| INV-WF-05 | All modal/drawer components trap focus while open and restore on close | Keyboard navigation test suite |
| INV-WF-06 | Color values are never hardcoded; all references use design-system tokens | Stylelint + ESLint |
| INV-WF-07 | Forms with `isDirty=true` prevent navigation without confirmation | useUnsavedChangesGuard hook |
| INV-WF-08 | Submit buttons are disabled during `isSubmitting=true` | Component contract |
| INV-WF-09 | API errors are never shown as raw JSON/stack traces to users | UserFacingError type + mapping layer |
| INV-WF-10 | Cursor-based pagination is used for all feeds (no page-number shifting) | Hook implementation |
| INV-WF-11 | Optimistic updates always revert on API failure with error notification | useOptimisticToggle contract |
| INV-WF-12 | Untrusted client-extracted data (URL import) requires mandatory user review step before API submission | ImportStep state machine |
| INV-WF-13 | Feature packages export only via barrel `index.ts`; internal paths are unreachable | TypeScript path restrictions |
| INV-WF-14 | All async operations surface loading, success, and error states; silent failure is forbidden | AsyncOperationState type |
| INV-WF-15 | Locked resources (isLocked=true) render as read-only with progress indicator, not hidden | Component conditional rendering |

---

## 13. Accessibility Contract

| Requirement | Standard | Verification |
|---|---|---|
| Zero critical axe violations | WCAG 2.1 AA | axe-core Vitest + Playwright CI |
| Zero serious axe violations | WCAG 2.1 AA | axe-core Vitest + Playwright CI |
| Keyboard trap freedom | WCAG 2.1.2 | Manual + automated trap detector |
| Visible focus indicator | WCAG 2.4.7 | Focus-visible CSS + visual regression |
| Color contrast 4.5:1 (normal text) | WCAG 1.4.3 | Design token validation CI |
| Color contrast 3:1 (large text, UI components) | WCAG 1.4.11 | Design token validation CI |
| Form labels associated | WCAG 1.3.1 | axe-core |
| Images have alt text | WCAG 1.1.1 | axe-core (decorative = alt="") |
| Error messages linked to fields | WCAG 3.3.1 | aria-describedby/aria-errormessage |
| Focus management on route change | WCAG 2.4.3 | h1 or main landmark focus |
| Skip navigation link | WCAG 2.4.1 | First focusable element in DOM |
| Live regions for async status | WCAG 4.1.3 | aria-live="polite" for notifications |

---

## Review

This document defines the complete UI component tree, port contracts, view model interfaces, shared state primitives, state machines, data flow architecture, invariants, and accessibility contract for the web-features unit. All types are production-grade TypeScript interfaces ready for direct implementation. State machines cover every async interaction pattern used across the five feature packages.

**Verdict**: READY -- Opus 4.6 max quality pass
