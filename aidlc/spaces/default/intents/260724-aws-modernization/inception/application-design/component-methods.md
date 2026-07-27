# AWS Debut 컴포넌트 공개 인터페이스

## 1. 목적과 입력

이 문서는 `components.md`의 8개 개발 유닛이 외부에 노출하는 고수준
메서드와 메시지 계약을 정의한다. 상세 업무 규칙과 필드별 validation은
Functional Design에서 확정한다.

설계 근거는 `requirements.md`, `stories.md`, brownfield CodeKB
`aidlc/spaces/default/codekb/aws-debut/architecture.md`,
`aidlc/spaces/default/codekb/aws-debut/component-inventory.md`,
`team-practices.md`,
`application-design-questions.md`다. 특히 인증·권한(FR-IAM),
AI 면접(FR-INT), 협업(FR-COL), 데이터(FR-DAT), 명시적 실패
(NFR-MNT-005)를 모든 인터페이스에 공통 적용한다.

## 2. 공통 타입과 오류 계약

### 2.1 공통 식별·요청 타입

```typescript
type UUID = string;
type ISO8601 = string;
type CorrelationId = string;

interface Principal {
  subject: string;
  issuer: string;
  audience: string[];
  scopes: string[];
  roles: string[];
  authenticatedAt: ISO8601;
}

interface PrincipalVerifierPort {
  verify(token: BearerToken): Promise<Result<Principal>>;
}

interface RequestContext {
  principal: Principal;
  correlationId: CorrelationId;
  idempotencyKey?: string;
  deadline?: ISO8601;
}

interface PublicRequestContext {
  correlationId: CorrelationId;
  rateLimitKey: string;
  deadline?: ISO8601;
}

interface ServicePrincipal {
  service: string;
  scopes: string[];
  authenticatedAt: ISO8601;
}

interface ServiceActorContext {
  service: ServicePrincipal;
  actor: Principal;
  correlationId: CorrelationId;
  idempotencyKey: string;
}

interface WorkerContext {
  service: ServicePrincipal;
  correlationId: CorrelationId;
}

type Result<T, E extends AppError = AppError> =
  | { ok: true; value: T }
  | { ok: false; error: E };
```

U7은 `Principal`과 `PrincipalVerifierPort`의 language-neutral schema만
소유한다. runtime 검증 구현은 각 배포 단위의 bootstrap adapter가
소유하며, D2에서는 `D2BootstrapJwtVerifier`가 유일한 구현이다.
`Principal`은 이 adapter가 검증한 Cognito JWT 또는 승인된 전환
adapter에서만 만들 수 있고 transport header의 사용자 ID를 그대로
대입할 수 없다.

### 2.2 안정된 오류 봉투

```typescript
interface AppError {
  code: string;
  message: string;
  correlationId: CorrelationId;
  retryable: boolean;
  details?: Record<string, unknown>;
}

interface HttpErrorEnvelope {
  error: AppError;
}

interface RealtimeErrorMessage {
  type: "error";
  code: string;
  correlationId: CorrelationId;
  retryable: boolean;
  recoverableAction?: "REAUTHENTICATE" | "RECONNECT" | "RETRY" | "RESUME_LATER";
}
```

공통 오류 code family는 다음과 같다.

| Family | 예 | 의미 |
|---|---|---|
| `AUTH_*` | `AUTH_TOKEN_INVALID` | 인증 실패 |
| `ACCESS_*` | `ACCESS_RESOURCE_FORBIDDEN` | 소유권·membership·role 거부 |
| `VALIDATION_*` | `VALIDATION_BODY_INVALID` | 경계 입력 실패 |
| `CONFLICT_*` | `CONFLICT_VERSION_MISMATCH` | 낙관적 동시성·상태 전이 충돌 |
| `DEPENDENCY_*` | `DEPENDENCY_BEDROCK_TIMEOUT` | 외부 공급자 명시적 실패 |
| `JOB_*` | `JOB_RETRY_EXHAUSTED` | 비동기 작업 실패 |
| `REALTIME_*` | `REALTIME_BACKPRESSURE` | 연결·frame·재동기화 실패 |
| `INGESTION_*` | `INGESTION_URL_BLOCKED` | 안전 fetch·parser 실패 |
| `INTERNAL_*` | `INTERNAL_UNEXPECTED` | 원시 예외를 감춘 내부 실패 |

오류 응답은 성공, 정상 빈 결과 또는 HTTP 200으로 위장하지 않는다.
`message`와 `details`에는 토큰·원본 음성·실제 개인정보·stack trace를
포함하지 않는다.

### 2.3 비동기 메시지 봉투

```typescript
interface MessageEnvelope<TType extends string, TPayload> {
  schemaVersion: string;
  messageId: UUID;
  type: TType;
  occurredAt: ISO8601;
  correlationId: CorrelationId;
  causationId?: UUID;
  idempotencyKey: string;
  actorSubject?: string;
  resourceRef?: ResourceRef;
  inputSnapshotRef?: SnapshotRef;
  inputHash?: string;
  deadlineAt?: ISO8601;
  payload: TPayload;
}
```

SQS는 at-least-once 전달로 간주한다. consumer는 `messageId`와
`idempotencyKey`로 중복을 흡수하며, 재시도 가능한 오류만 제한된
backoff를 거쳐 재처리한다.

### 2.4 AI capability와 실행 추적

```typescript
type AiCapability =
  | "INTERVIEW_QUESTION"
  | "INTERVIEW_FOLLOW_UP"
  | "TURN_EVALUATION"
  | "INTERVIEW_REPORT"
  | "JOB_POSTING_EXTRACT"
  | "RESUME_NORMALIZE"
  | "RESUME_TARGET_GENERATE"
  | "RESUME_COACH"
  | "COVER_LETTER_COACH"
  | "PORTFOLIO_DRAFT"
  | "PORTFOLIO_PATCH"
  | "PORTFOLIO_GENERATE"
  | "CONTENT_ENRICH";

interface AiInvocationMeta {
  capability: AiCapability;
  provider: string;
  model: string;
  inferenceProfile?: string;
  promptVersion: string;
  schemaVersion: string;
  inputHash: string;
  latencyMs: number;
  usage?: { inputTokens?: number; outputTokens?: number };
  fallbackReason?: string;
}
```

Bedrock-first는 모든 기능이 같은 process에서 실행된다는 뜻이 아니다.
D2, D3, D4, D5의 capability별 adapter가 동일 metadata와 error contract를
구현한다. 기존 provider fallback은 capability, 승인자, 사유, 만료일과
제거 조건이 등록된 경우에만 허용한다. provider·JSON parse·schema 오류를
빈 결과나 성공으로 바꾸지 않는다.

## 3. U1 `web-shell`

기능 UI가 Next.js·Cognito·transport 구현과 직접 결합되지 않도록 다음
port를 사용한다.

```typescript
interface RouterPort {
  currentLocation(): LocationState;
  navigate(to: string, options?: { replace?: boolean }): void;
  refresh(): void;
}

interface AuthSessionPort {
  getSession(): Promise<Result<UiSession, AuthUiError>>;
  beginSignIn(provider?: "password" | "google" | "github"): Promise<Result<Redirect>>;
  signOut(): Promise<Result<void>>;
}

interface PlatformApiPort {
  query<T>(operation: ApiQuery<T>, signal?: AbortSignal): Promise<Result<T>>;
  command<T>(operation: ApiCommand<T>, signal?: AbortSignal): Promise<Result<T>>;
}

interface InterviewPort {
  prepare(input: InterviewPreparation): Promise<Result<InterviewPreparationResult>>;
  issueConnectionTicket(sessionId: UUID): Promise<Result<InterviewConnectionTicket>>;
  connect(ticket: InterviewConnectionTicket, resumeToken?: string): InterviewConnection;
  getSession(sessionId: UUID): Promise<Result<InterviewSessionView>>;
}

interface RealtimePort {
  connectWorkspace(workspaceId: UUID): WorkspaceConnection;
}
```

| 메서드 | 목적 | 주요 실패 |
|---|---|---|
| `getSession` | 화면이 사용할 검증된 세션 view 반환 | `AUTH_SESSION_EXPIRED` |
| `query` | side effect 없는 일반 업무 조회 | auth, validation, dependency |
| `command` | idempotency가 필요한 업무 변경 | access, validation, conflict |
| `issueConnectionTicket` | 인증된 HTTPS에서 session-bound one-time ticket 발급 | token, ownership, rate limit |
| `connect` | ticket을 upgrade credential로 쓰는 면접 WebSocket 연결·resume | ticket expiry/replay, ownership, reconnect |
| `getSession` | 실시간 면접 session·turn 상태 조회 | ownership, unavailable |
| `connectWorkspace` | workspace realtime 연결 | membership, protocol version |

UI adapter는 transport 실패를 공통 loading/empty/error/permission/retry
state로 변환하고, 확인되지 않은 mutation을 성공으로 표시하지 않는다.
보고서 job 상태와 결과는 `PlatformApiPort`가 U2 `JobApplication`을
소비해 조회하며 `InterviewPort`가 D3에서 직접 report를 읽지 않는다.

## 4. U2 `platform-domains`

### 4.1 Identity와 authorization

```typescript
interface IdentityService {
  mapExternalIdentity(ctx: RequestContext, claims: OidcClaims): Promise<Result<UserIdentity>>;
  authorizeOwnedResource(
    ctx: RequestContext,
    action: Action,
    resource: U2OwnedResourceRef,
  ): Promise<Result<Grant>>;
  recordAudit(ctx: RequestContext, event: AuditEventInput): Promise<Result<void>>;
}
```

JWT의 issuer, audience, signature, expiry, token use 검증은 U2 domain
service가 아니라 D2 bootstrap의 `D2BootstrapJwtVerifier`가 담당한다.
`authorizeOwnedResource`는 U2가 소유한 resource의 owner 또는 운영자
role만 판정하며 workspace membership을 조회하거나 판정하지 않는다.

### 4.2 경력 준비와 일반 업무 capability

```typescript
interface CareerProfileApplication {
  getProfile(ctx: RequestContext): Promise<Result<ProfileView>>;
  updateProfile(ctx: RequestContext, command: UpdateProfile): Promise<Result<ProfileView>>;
}

interface ResumeDocumentApplication {
  list(ctx: RequestContext, query: ResumeQuery): Promise<Result<ResumePage>>;
  get(ctx: RequestContext, resumeId: UUID): Promise<Result<ResumeDocument>>;
  create(ctx: RequestContext, command: CreateResume): Promise<Result<ResumeDocument>>;
  update(ctx: RequestContext, command: UpdateResume): Promise<Result<ResumeDocument>>;
  remove(ctx: RequestContext, resumeId: UUID): Promise<Result<void>>;
  setActive(ctx: RequestContext, resumeId: UUID): Promise<Result<ResumeDocument>>;
  linkTarget(
    ctx: RequestContext,
    command: LinkResumeToJobPosting,
  ): Promise<Result<ResumeDocument>>;
  startImport(
    ctx: RequestContext,
    request: NormalizeResumeRequest,
  ): Promise<Result<JobAccepted>>;
  startTargetGeneration(
    ctx: RequestContext,
    request: GenerateTargetResumeRequest,
  ): Promise<Result<JobAccepted>>;
  applyGeneratedDraft(
    ctx: RequestContext,
    command: ApplyGeneratedResumeDraft,
  ): Promise<Result<ResumeDocument>>;
  export(
    ctx: RequestContext,
    command: ExportResume,
  ): Promise<Result<ExportReceipt>>;
}

interface CoverLetterApplication {
  list(ctx: RequestContext, query: CoverLetterQuery): Promise<Result<CoverLetterPage>>;
  get(ctx: RequestContext, coverLetterId: UUID): Promise<Result<CoverLetterDocument>>;
  create(ctx: RequestContext, command: CreateCoverLetter): Promise<Result<CoverLetterDocument>>;
  update(ctx: RequestContext, command: UpdateCoverLetter): Promise<Result<CoverLetterDocument>>;
  remove(ctx: RequestContext, coverLetterId: UUID): Promise<Result<void>>;
  setActive(
    ctx: RequestContext,
    coverLetterId: UUID,
  ): Promise<Result<CoverLetterDocument>>;
  linkTarget(
    ctx: RequestContext,
    command: LinkCoverLetterTarget,
  ): Promise<Result<CoverLetterDocument>>;
  saveQuestionProgress(
    ctx: RequestContext,
    command: SaveCoverLetterQuestionProgress,
  ): Promise<Result<CoverLetterDocument>>;
  complete(
    ctx: RequestContext,
    command: CompleteCoverLetter,
  ): Promise<Result<CoverLetterDocument>>;
  applyGeneratedDraft(
    ctx: RequestContext,
    command: ApplyGeneratedCoverLetterDraft,
  ): Promise<Result<CoverLetterDocument>>;
}

interface PortfolioApplication {
  list(ctx: RequestContext, query: PortfolioQuery): Promise<Result<PortfolioPage>>;
  get(ctx: RequestContext, portfolio: PortfolioRef): Promise<Result<PortfolioDocument>>;
  create(ctx: RequestContext, command: CreatePortfolio): Promise<Result<PortfolioDocument>>;
  update(ctx: RequestContext, command: UpdatePortfolio): Promise<Result<PortfolioDocument>>;
  remove(ctx: RequestContext, portfolio: PortfolioRef): Promise<Result<void>>;
  manageAsset(
    ctx: RequestContext,
    command: ManagePortfolioAsset,
  ): Promise<Result<PortfolioAsset>>;
  listAssets(
    ctx: RequestContext,
    portfolio: PortfolioRef,
  ): Promise<Result<PortfolioAssetPage>>;
  startGeneration(
    ctx: RequestContext,
    request: GeneratePortfolioRequest,
  ): Promise<Result<JobAccepted>>;
  getGenerationStatus(
    ctx: RequestContext,
    jobId: UUID,
  ): Promise<Result<JobStatusView>>;
  cancelGeneration(
    ctx: RequestContext,
    jobId: UUID,
  ): Promise<Result<CancelJobResult>>;
  applyPatch(
    ctx: RequestContext,
    command: ApplyPortfolioPatch,
  ): Promise<Result<PortfolioDocument>>;
  applyGeneratedDraft(
    ctx: RequestContext,
    command: ApplyGeneratedPortfolioDraft,
  ): Promise<Result<PortfolioDocument>>;
  publish(ctx: RequestContext, command: PublishPortfolio): Promise<Result<Publication>>;
  unpublish(ctx: RequestContext, command: UnpublishPortfolio): Promise<Result<void>>;
}

interface JobPostingApplication {
  search(ctx: RequestContext, query: JobPostingQuery): Promise<Result<JobPostingPage>>;
  get(ctx: RequestContext, jobPostingId: UUID): Promise<Result<JobPostingDetail>>;
  getCalendar(ctx: RequestContext, query: CalendarQuery): Promise<Result<CalendarView>>;
  listFolders(ctx: RequestContext): Promise<Result<JobPostingFolder[]>>;
  createFolder(
    ctx: RequestContext,
    command: CreateJobPostingFolder,
  ): Promise<Result<JobPostingFolder>>;
  renameFolder(
    ctx: RequestContext,
    command: RenameJobPostingFolder,
  ): Promise<Result<JobPostingFolder>>;
  deleteFolder(
    ctx: RequestContext,
    command: DeleteJobPostingFolder,
  ): Promise<Result<void>>;
  create(ctx: RequestContext, command: CreateJobPosting): Promise<Result<JobPostingDetail>>;
  update(ctx: RequestContext, command: UpdateJobPosting): Promise<Result<JobPostingDetail>>;
  remove(ctx: RequestContext, jobPostingId: UUID): Promise<Result<void>>;
  setFavorite(ctx: RequestContext, command: SetJobPostingFavorite): Promise<Result<JobPostingDetail>>;
  changeStatus(ctx: RequestContext, command: ChangeJobPostingStatus): Promise<Result<JobPostingDetail>>;
  moveFolder(ctx: RequestContext, command: MoveJobPostingFolder): Promise<Result<JobPostingDetail>>;
  manageSchedule(ctx: RequestContext, command: ManageJobSchedule): Promise<Result<JobSchedule>>;
  manageAttachment(
    ctx: RequestContext,
    command: ManageJobAttachment,
  ): Promise<Result<JobAttachmentResult>>;
  startUrlImport(
    ctx: RequestContext,
    request: ImportJobPostingUrlRequest,
  ): Promise<Result<JobAccepted>>;
  getUrlImportStatus(
    ctx: RequestContext,
    jobId: UUID,
  ): Promise<Result<JobStatusView>>;
  confirmImportedDraft(
    ctx: RequestContext,
    command: ConfirmJobPostingDraft,
  ): Promise<Result<JobPostingDetail>>;
  createInterviewPrefill(
    ctx: RequestContext,
    jobPostingId: UUID,
  ): Promise<Result<InterviewPrefill>>;
}

interface PublicPortfolioQuery {
  getPublished(
    ctx: PublicRequestContext,
    input: {
      slug: string;
      publicationRevision?: number;
    },
  ): Promise<Result<PublishedPortfolioView>>;
}

interface CommunityApplication {
  queryContent(ctx: RequestContext, query: CommunityQuery): Promise<Result<CommunityView>>;
  executeContentCommand(
    ctx: RequestContext,
    command: CommunityCommand,
  ): Promise<Result<CommunityMutationResult, AppError>>;
}

interface ContentCatalogApplication {
  listContent(ctx: RequestContext, query: ContentQuery): Promise<Result<ContentPage>>;
  getContent(ctx: RequestContext, contentId: UUID): Promise<Result<ContentDetail>>;
}
```

각 경력 aggregate는 독립 owner·revision을 가지며, source resume·target
posting·attachment 관계는 owner 검증을 통과한 식별자로만 연결한다.
`setActive`는 사용자당 active resume 하나라는 invariant를 transaction으로
보장한다. 레거시 JSON과 정규화 table에 같은 자소서를 세 번 쓰는 동작,
포트폴리오의 process-memory job 상태, 관계 없는 attachment scalar는
public interface에 포함하지 않는다. `start*`와 status/cancel method는
해당 capability의 owner·revision을 검사한 뒤 같은 D2의 `JobApplication`에
위임하며 별도 job table을 만들지 않는다. attachment·schedule은 단건
transaction 또는 항목별 typed result를 반환하고 일부 실패를 전체 성공으로
표시하지 않는다. JobPosting은 legacy/showcase table을 알지 않고
`PortfolioRef`로만 자료를 연결한다.

`PublicPortfolioQuery`만 인증 없는 호출을 허용한다. U2
`portfolio-publishing`은 publication revision별 allowlisted
`PublishedPortfolioView`를 만들며 draft, source snapshot, owner-only field,
비공개 asset URL을 포함하지 않는다. private·unlisted·removed·존재하지
않는 slug는 구분되지 않는 `404`를 반환하고 rate limit으로 enumeration을
완화한다. `publish`는 document revision과 public projection을 같은
transaction에 고정하고, `unpublish`는 publication을 원자적으로 폐기한 뒤
CDN/cache tag invalidation을 요청한다.

### 4.3 짧은 경력 AI 작업

```typescript
interface CareerAiApplication {
  streamResumeCoach(
    ctx: RequestContext,
    request: ResumeCoachRequest,
  ): AsyncIterable<CareerAiStreamEvent>;
  streamCoverLetterCoach(
    ctx: RequestContext,
    request: CoverLetterCoachRequest,
  ): AsyncIterable<CareerAiStreamEvent>;
  createPortfolioDraft(
    ctx: RequestContext,
    request: PortfolioDraftRequest,
  ): Promise<Result<GeneratedDraft<PortfolioDraft>>>;
  createPortfolioPatch(
    ctx: RequestContext,
    request: PortfolioPatchRequest,
  ): Promise<Result<DraftPatchResult>>;
}

interface GeneratedDraft<T> {
  draftId: UUID;
  resourceRef: ResourceRef;
  baseRevision: number;
  operationId: UUID;
  inputHash: string;
  expiresAt: ISO8601;
  payload: T;
  meta: AiInvocationMeta;
}

interface AiDraftReference {
  draftId: UUID;
  resourceRef: ResourceRef;
  baseRevision: number;
  operationId: UUID;
  inputHash: string;
}

interface ApplyGeneratedResumeDraft {
  draft: AiDraftReference;
  acceptedSections: ResumeSectionKey[];
  idempotencyKey: string;
}

interface ApplyGeneratedCoverLetterDraft {
  draft: AiDraftReference;
  acceptedQuestionIds: UUID[];
  idempotencyKey: string;
}

interface ApplyGeneratedPortfolioDraft {
  draft: AiDraftReference;
  acceptedSectionIds: UUID[];
  idempotencyKey: string;
}

interface ApplyPortfolioPatch {
  draft: AiDraftReference;
  acceptedPatchIndexes: number[];
  idempotencyKey: string;
}

interface PublishPortfolio {
  portfolio: PortfolioRef;
  baseRevision: number;
  slug: string;
  publicFieldPolicyVersion: string;
  publicAssetIds: UUID[];
  idempotencyKey: string;
}

interface UnpublishPortfolio {
  portfolio: PortfolioRef;
  publicationRevision: number;
  idempotencyKey: string;
}

type CareerAiStreamEvent =
  | { version: "1"; type: "started"; operationId: UUID; sequence: 0 }
  | { version: "1"; type: "state"; operationId: UUID; sequence: number; state: string }
  | { version: "1"; type: "delta"; operationId: UUID; sequence: number; text: string }
  | {
      version: "1";
      type: "final";
      operationId: UUID;
      sequence: number;
      draft: GeneratedDraft<string>;
      meta: AiInvocationMeta;
    }
  | {
      version: "1";
      type: "error";
      operationId: UUID;
      sequence: number;
      error: AppError;
    };

interface DraftPatchResult {
  draftId: UUID;
  resourceRef: ResourceRef;
  baseRevision: number;
  operationId: UUID;
  inputHash: string;
  expiresAt: ISO8601;
  patches: PortfolioPatch[];
  warnings: string[];
  meta: AiInvocationMeta;
}
```

D2의 `career-ai` adapter는 Bedrock Converse/ConverseStream을 호출하되
resume coach, 자소서 문항 direction/draft/refine, 작은 포트폴리오 draft와
patch에만 사용한다. 별도 concurrency·token budget·timeout bulkhead를
가지며 첫 byte 전에만 안전한 transport retry를 허용한다. 첫 token 뒤
투명 재시도는 중복 문장을 만들 수 있으므로 금지하고 versioned `error`
event로 종료한다. AI 결과는 `generated draft`이며 사용자의 별도
`applyGeneratedDraft`·`applyPatch` 전에는 canonical 문서를 덮어쓰지
않는다. 이 command는 `AiDraftReference`를 그대로 받아 owner와 expiry를
재검증하고 owner repository에서 revision compare-and-set을 수행한다.
conflict이면 canonical write는 0건이고 비교 가능한 draft는 만료 시점까지
보존한다. stream 중 다른 탭 편집, duplicate final, 만료 draft와 두 탭
동시 apply를 contract fixture로 고정한다.

### 4.4 비동기 job 접수

```typescript
interface JobApplication {
  submit(ctx: RequestContext, request: JobRequest): Promise<Result<JobAccepted>>;
  submitInterviewReport(
    ctx: ServiceActorContext,
    request: InterviewReportRequest,
  ): Promise<Result<JobAccepted>>;
  getStatus(ctx: RequestContext, jobId: UUID): Promise<Result<JobStatusView>>;
  retry(ctx: RequestContext, jobId: UUID): Promise<Result<JobAccepted>>;
  cancel(ctx: RequestContext, jobId: UUID): Promise<Result<CancelJobResult>>;
}

type JobRequest =
  | ImportJobPostingUrlRequest
  | NormalizeResumeRequest
  | GenerateTargetResumeRequest
  | GeneratePortfolioRequest;

interface JobCommandEnvelope<T extends JobRequest> {
  schemaVersion: "1";
  jobId: UUID;
  jobType: T["type"];
  actorSubject: string;
  resourceRef: ResourceRef;
  inputSnapshotRef: SnapshotRef;
  inputHash: string;
  idempotencyKey: string;
  correlationId: CorrelationId;
  causationId?: UUID;
  requestedAt: ISO8601;
  deadlineAt: ISO8601;
  capability: AiCapability;
  promptVersion: string;
  request: T;
}

type CancelJobResult =
  | { outcome: "CANCEL_ACCEPTED"; status: "CANCEL_REQUESTED" | "CANCELLED" }
  | {
      outcome: "TOO_LATE_ALREADY_TERMINAL";
      status: "COMPLETED" | "FAILED" | "CANCELLED";
    };

interface ConfirmJobPostingDraft {
  jobId: UUID;
  draftId: UUID;
  resultHash: string;
  target:
    | { mode: "CREATE" }
    | { mode: "PATCH"; jobPostingId: UUID; baseRevision: number };
  acceptedFields: JobPostingDraftField[];
  idempotencyKey: string;
}
```

`submit`은 owner·input·idempotency를 검증하고 같은 DB transaction에서
job record와 outbox를 생성한다. `JobAccepted`는 **durable acceptance**를
뜻하며 SQS 전달 완료를 뜻하지 않는다. outbox relay 전에는
`QUEUE_PENDING`, 전달 후에는 `QUEUED`, 한도 내 전달 실패는
`QUEUE_RETRYING`, 소진 시 `QUEUE_FAILED`를 반환한다. `retry`는 owner,
retryable terminal state와 동일 idempotency scope를 검사한다.

`submitInterviewReport`는 D3 service principal의
`submit:interview-report` scope, D3가 검증한 actor subject, owned
session reference와 completion sequence를 모두 요구한다. D3는 SQS에
직접 쓰지 않는다.

job result는 `JobPostingDraftResult | RepositoryAnalysisResult |
NormalizedResumeResult | TargetResumeDraftResult |
PortfolioGenerationResult | ShowcaseGenerationResult |
InterviewReportResult`의 versioned discriminated union이다. 모든 결과는
`sourceRevision`, `warnings`, `partialSections`, `AiInvocationMeta`를
지원한다. URL import는 provenance가 있는 draft만 반환하며
`confirmImportedDraft` 전에는 채용공고를 만들지 않는다. target resume와
portfolio 결과도 사용자 save 전에는 draft다. 단 기존 전체 포트폴리오
생성 UX의 atomic auto-save는 job 시작의 `sourceRevision`과 현재 revision이
같을 때만 허용하고, 다르면 결과를 보존한 채
`CONFLICT_VERSION_MISMATCH`로 끝낸다.

`ConfirmJobPostingDraft`의 값은 `jobId`로 U2에 저장된 terminal result에서
다시 읽는다. client가 보낸 extracted value는 신뢰하지 않는다. U2는
job/draft owner, expiry, immutable `resultHash`, provenance와
`acceptedFields`를 검증하고 create 또는 patch를 한 transaction으로
실행한다. `PATCH`는 현재 값을 기본 보존하며 사용자가 선택한 field만
`baseRevision` compare-and-set으로 바꾼다. stale, replay, cross-owner,
changed-result와 기존 값 덮어쓰기 미선택 fixture를 고정한다.

```typescript
interface JobExecutionPort {
  claim(ctx: WorkerContext, command: JobCommand): Promise<Result<JobLease>>;
  progress(
    ctx: WorkerContext,
    lease: JobLease,
    update: JobProgress,
  ): Promise<Result<JobStatusView>>;
  complete(
    ctx: WorkerContext,
    lease: JobLease,
    result: JobResult,
  ): Promise<Result<JobStatusView>>;
  fail(
    ctx: WorkerContext,
    lease: JobLease,
    error: AppError,
  ): Promise<Result<JobStatusView>>;
}
```

`job-control`이 request, outbox, attempt, status와 result를 단독 소유한다.
U5는 service-authenticated private `JobExecutionPort`로만 상태를 바꾸며
job table을 직접 쓰지 않는다. `claim`·`complete`·`fail`은 모두
idempotent하고 lease·state transition을 검사한다. `cancel`은
`RUNNING → CANCEL_REQUESTED` CAS를 durable하게 기록하고
`CANCEL_ACCEPTED`를 반환하며 worker heartbeat가 이를 관찰한다. 이미
terminal이면 `TOO_LATE_ALREADY_TERMINAL`을 반환한다. `complete`도 유효
lease와 `RUNNING`에서만 시작하는 같은 U2 state CAS를 사용하고
`CANCEL_REQUESTED`에서는 aggregate mutation 0건으로 거부한다. 전체
포트폴리오 complete는 source-revision 확인, portfolio write, result와
terminal state를 같은 DB transaction에 묶는다. callback retry,
cancel/complete 동시 실행과 transaction rollback fixture를 고정한다.

## 5. U3 `workspace-collaboration`

### 5.1 연결과 room authorization

```typescript
interface CollaborationGateway {
  authenticateHandshake(input: HandshakeInput): Promise<Result<RealtimePrincipal>>;
  joinWorkspace(ctx: RealtimeContext, workspaceId: UUID): Promise<Result<RoomSnapshot>>;
  leaveWorkspace(ctx: RealtimeContext, workspaceId: UUID): Promise<Result<void>>;
  reauthorize(ctx: RealtimeContext): Promise<Result<Grant>>;
}

interface WorkspaceMembershipPort {
  check(subject: string, workspaceId: UUID): Promise<Result<MembershipGrant>>;
  observeRevocation(subject: string, workspaceId: UUID): AsyncIterable<Revocation>;
}
```

`WorkspaceMembershipPort`는 U3가 정의·구현·소유하며 workspace
grant·revocation의 유일한 판정자다. D2 composition root는
`PrincipalVerifierPort`의 유일한 D2 runtime 구현인
`D2BootstrapJwtVerifier`와 U3 membership repository를 U3에 주입한다.
U7은 그 port와 `Principal` schema만 제공하고 U2 identity application
service는 이 흐름에 참여하지 않는다. 따라서 U2↔U3 application compile
dependency가 생기지 않는다.

handshake가 성공하기 전 room join·subscription·mutation은 0건이어야 한다.
권한 철회 뒤 다음 보호 event 또는 정해진 reauthorization 시점부터 추가
mutation을 거부한다.

### 5.2 채팅·presence·Yjs

```typescript
interface CollaborationApplication {
  postChat(ctx: RealtimeContext, command: PostChatCommand): Promise<Result<ChatAck>>;
  updatePresence(ctx: RealtimeContext, update: PresenceUpdate): Promise<Result<PresenceAck>>;
  loadDocument(ctx: RealtimeContext, documentId: UUID): Promise<Result<EncodedYDoc>>;
  persistDocumentUpdate(
    ctx: RealtimeContext,
    update: DurableDocumentUpdate,
  ): Promise<Result<PersistedUpdateAck>>;
  resetDocument(
    ctx: OperatorRealtimeContext,
    command: ResetDocumentCommand,
  ): Promise<Result<ResetReceipt>>;
}
```

- `PresenceUpdate`는 ephemeral이며 connection expiry 시 제거한다.
- `PersistedUpdateAck`는 durable write가 성공한 뒤에만 반환한다.
- `resetDocument`는 운영자 권한, 대상 version, audit와 rollback reference를
  요구한다.
- Hocuspocus hook은 위 application interface만 호출하며 DB client를
  직접 만들지 않는다.

## 6. U4 `interview-runtime`

Python interface는 `Protocol`과 Pydantic transport model로 정의한다.

```python
class InterviewApplication(Protocol):
    async def prepare(
        self, ctx: RequestContext, command: PrepareInterview
    ) -> Result[PreparedInterview, AppError]: ...

    async def start(
        self, ctx: RequestContext, command: StartInterview
    ) -> Result[InterviewSession, AppError]: ...

    async def issue_connection_ticket(
        self, ctx: RequestContext, session_id: UUID
    ) -> Result[InterviewConnectionTicket, AppError]: ...

    async def accept_turn(
        self, ctx: RealtimeContext, command: InterviewTurn
    ) -> Result[TurnAccepted, AppError]: ...

    async def complete(
        self, ctx: RequestContext, session_id: UUID
    ) -> Result[CompletionAccepted, AppError]: ...

    async def resume(
        self, ctx: RealtimeContext, command: ResumeInterview
    ) -> Result[ResumeSnapshot, AppError]: ...

class ReportJobSubmissionPort(Protocol):
    async def submit(
        self,
        service: ServicePrincipal,
        actor: Principal,
        request: InterviewReportRequest,
    ) -> Result[JobAccepted, AppError]: ...
```

`InterviewApplication.complete`는 final session checkpoint를 저장한 뒤
`ReportJobSubmissionPort`로 U2 `job-control`에 요청한다. 이 port가 durable
acceptance를 반환해야 `CompletionAccepted.report_job_id`를 노출한다.
S3는 SQS·job/outbox/status/result table에 직접 접근하지 않는다.

```python
class SpeechToTextPort(Protocol):
    async def stream(
        self, audio: AsyncIterator[AudioFrame], options: SttOptions
    ) -> AsyncIterator[TranscriptEvent]: ...

class TextToSpeechPort(Protocol):
    async def synthesize(
        self, text: str, options: TtsOptions
    ) -> AsyncIterator[AudioChunk]: ...

class InterviewModelPort(Protocol):
    async def generate_question(
        self, context: InterviewContext
    ) -> Result[GeneratedQuestion, ProviderError]: ...

    async def generate_follow_up(
        self, context: InterviewContext
    ) -> Result[GeneratedQuestion, ProviderError]: ...

    async def evaluate_answer(
        self, context: EvaluationContext
    ) -> Result[EvaluationSignal, ProviderError]: ...
```

### 6.1 실시간 transport 계약

브라우저는 먼저 인증된 HTTPS로 D3에 connection ticket을 요청한다.
ticket은 짧은 TTL, single-use nonce, actor subject, session ID, audience와
protocol major에 서명되어 있다. 브라우저가 실제 전송 가능한 허용
subprotocol 또는 redacted `wss` query에 ticket을 싣고, D3가 signature,
audience, expiry, nonce replay와 session owner를 **upgrade 단계에서**
검증한 뒤에만 accept한다. 실패는 HTTP 401/403으로 끝나며 application
frame을 보내지 않는다. ticket과 query는 access log에서 redaction한다.

| 방향·메시지 | 필수 필드 | 처리 의미 |
|---|---|---|
| C→S `session.init` | `protocolVersion`, `connectionId`, `lastAckedServerSeq` | upgrade에서 승인된 session에 protocol·resume cursor 결합 |
| S→C `session.ready` | server sequence, resume window, audio limits | 이후 frame만 허용 |
| C→S `audio.chunk` | `turnId`, client sequence, codec, sample rate, channels, bounded payload, checksum | 크기·순서·codec 검증 후 ack |
| C→S `audio.commit` | `turnId`, final client sequence | transcript 확정 시작 |
| S→C `transcript.partial/final` | server sequence, `turnId`, revision, text | partial 교체와 final 불변 의미 |
| S→C `question.planned/committed` | sequence, question ID, source turn, text | committed만 TTS·checkpoint 대상 |
| S→C `tts.chunk/end` | sequence, question ID, audio metadata/payload | playback ack까지 bounded buffer |
| C→S `playback.ack` | last played server sequence | replay buffer 해제 |
| 양방향 `checkpoint/resume` | confirmed turn, last ack sequence, signed resume token | 재인증 후 replay 또는 snapshot |
| S→C `error` | sequence, stable code, retryability, recoverable action | 성공으로 위장하지 않음 |

서버는 connection별 frame/byte queue, 최대 gap, duplicate 흡수, out-of-order
거부, ack timeout, replay window를 계약 값으로 갖는다. gap이 replay
window를 넘으면 snapshot 재동기화를 요구한다. audio 원문은 로그와
checkpoint에 저장하지 않는다.

### 6.2 실시간 상태 머신 명령

| 명령 | 입력 | 출력 | 대표 실패 |
|---|---|---|---|
| `START` | verified principal, owned session | initial checkpoint | session conflict |
| `AUDIO_FRAME` | bounded audio frame | partial/final transcript event | invalid codec, backpressure |
| `TEXT_TURN` | bounded text | accepted turn | validation, wrong state |
| `MODEL_RESULT` | question/evaluation | next state | provider timeout |
| `TTS_CHUNK` | audio chunk | outbound stream | provider disconnect |
| `CHECKPOINT` | confirmed turn | persisted sequence | database failure |
| `DISCONNECT` | connection state | resumable checkpoint | cleanup failure |
| `RESUME` | resume token, last sequence | replay/snapshot | ownership, stale token |

LangGraph는 `generate_plan`, 고수준 재개 흐름과 보고서 graph에서만
사용한다. audio frame·partial transcript·heartbeat·backpressure
handler에는 사용하지 않는다.

## 7. U5 `ai-jobs`

```python
class JobConsumer(Protocol):
    async def receive(self) -> AsyncIterator[JobCommand]: ...
    async def acknowledge(self, receipt: Receipt) -> None: ...
    async def retry(self, receipt: Receipt, delay: timedelta) -> None: ...
    async def dead_letter(self, receipt: Receipt, error: AppError) -> None: ...

class JobExecutionPort(Protocol):
    async def claim(
        self, worker: ServicePrincipal, command: JobCommand
    ) -> Result[JobLease, AppError]: ...

    async def progress(
        self, worker: ServicePrincipal, lease: JobLease, update: JobProgress
    ) -> Result[JobStatus, AppError]: ...

    async def complete(
        self, worker: ServicePrincipal, lease: JobLease, result: JobResult
    ) -> Result[JobStatus, AppError]: ...

    async def fail(
        self, worker: ServicePrincipal, lease: JobLease, error: AppError
    ) -> Result[JobStatus, AppError]: ...

class JobExecutor(Protocol):
    async def execute(
        self, lease: JobLease
    ) -> Result[JobResult, AppError]: ...
```

지원 handler:

```python
class ReportJobHandler(Protocol):
    async def handle(self, job: GenerateReportJob) -> Result[Report, AppError]: ...

class UrlAnalysisJobHandler(Protocol):
    async def handle(self, job: AnalyzeUrlJob) -> Result[StructuredSource, AppError]: ...

class ResumeAnalysisJobHandler(Protocol):
    async def handle(self, job: AnalyzeResumeJob) -> Result[NormalizedResume, AppError]: ...

class TargetResumeGenerationHandler(Protocol):
    async def handle(self, job: GenerateTargetResumeJob) -> Result[TargetResumeDraft, AppError]: ...

class PortfolioGenerationHandler(Protocol):
    async def handle(self, job: GeneratePortfolioJob) -> Result[PortfolioGenerationResult, AppError]: ...
```

U5는 SQS command를 받은 뒤 U2의 private `JobExecutionPort.claim`을
호출하고 handler를 실행한다. 결과·진행·실패는 같은 port로 U2에
반환한다. 중복 message는 U2가 이미 완료된 상태를 반환하여 side effect를
반복하지 않고, 동시 lease를 막는다. U5 DB role에는 job-control table
write 권한이 없다. retry 횟수·backoff·DLQ는 job type별 계약으로
고정한다. daemon thread나 API process 내부 fire-and-forget task를
사용하지 않는다.

retry 분류는 job type별로 versioned policy에 둔다. network reset,
provider 429와 승인된 5xx는 한도 내 retryable이고, 인증·owner·SSRF
차단·입력 schema·output contract 오류는 non-retryable이다. model JSON
repair는 transport retry와 별도 횟수로 계산한다. worker는 lease heartbeat와
visibility timeout을 갱신하며 소진 시 DLQ와 U2 terminal failure를 모두
남긴다. 실패를 all-zero report, 원본 그대로인 showcase 또는 빈 분석으로
바꿔 `COMPLETED` 처리하지 않는다.

## 8. U6 `content-ingestion`

```python
class SafeFetchPort(Protocol):
    async def fetch(
        self, request: SafeFetchRequest
    ) -> Result[FetchedDocument, IngestionError]: ...

class ParserRegistry(Protocol):
    def select(self, document: FetchedDocument) -> Result[SourceParser, IngestionError]: ...

class SourceParser(Protocol):
    async def parse(
        self, document: FetchedDocument
    ) -> Result[list[CanonicalContent], IngestionError]: ...

class ContentIngestionApplication(Protocol):
    async def ingest(
        self, ctx: JobContext, command: IngestSource
    ) -> Result[IngestionRun, IngestionError]: ...

    async def reprocess(
        self, ctx: OperatorContext, run_id: UUID
    ) -> Result[IngestionRun, IngestionError]: ...

class JobPostingUrlImporter(Protocol):
    async def extract_draft(
        self, ctx: JobContext, request: JobPostingUrlRequest
    ) -> Result[JobPostingDraft, IngestionError]: ...

```

`SafeFetchRequest`는 canonical URL, allowlist policy ID, 허용 MIME,
connect/read/total timeout, compressed/decompressed byte limit와 최대
redirect hop을 필수로 가진다. `FetchedDocument.provenance`는 requested
URL, final URL, redirect chain, content hash, byte size, MIME, fetchedAt,
parser ID를 기록한다. `SafeFetchPort.fetch`의 사전·redirect별 검사는
다음을 포함한다.

- 기본 `https:443`, 승인된 scheme·port·domain policy, credential 없는 URL
- DNS 결과와 실제 연결 대상의 public IP 여부
- loopback, private, link-local, multicast, metadata range 차단
- redirect hop 수와 매 hop의 scheme·DNS·IP·port 재검증
- connect/read/total timeout
- compressed/decompressed response byte limit와 허용 content type
- TLS hostname 검증과 provenance 기록

job posting HTML/JSON-LD parser는 별도 source adapter다.
GitHub 공식 API adapter와 공개 저장소 분석은 이 현대화 범위에서 제거 대상이다.

AI enrichment 실패는 원본 정규화 결과를 폐기하지 않고
`ENRICHMENT_PENDING` 또는 명시적 실패로 기록한다.

## 9. U7 `data-contracts`

```typescript
interface ContractToolchain {
  validateOpenApi(): Promise<ValidationReport>;
  validateMessageSchemas(): Promise<ValidationReport>;
  validatePrincipalContract(): Promise<ValidationReport>;
  generateTypeScript(): Promise<GenerationReport>;
  generatePython(): Promise<GenerationReport>;
  detectDrift(target: DatabaseTarget): Promise<DriftReport>;
  planMigration(from: SchemaVersion, to: SchemaVersion): Promise<MigrationPlan>;
}

interface MigrationRunner {
  apply(plan: MigrationPlan): Promise<Result<MigrationReceipt>>;
  verify(plan: MigrationPlan): Promise<Result<MigrationVerification>>;
  rollbackOrCompensate(
    receipt: MigrationReceipt,
  ): Promise<Result<RecoveryReceipt>>;
}
```

- `apply`는 애플리케이션 startup에서 호출하지 않는다.
- 모든 migration은 owner, forward step, rollback 또는 compensation,
  lock/downtime, data invariant와 checksum을 갖는다.
- generated TypeScript/Python model을 수동 follower schema로 수정할 수
  없다.
- U7은 `Principal`과 `PrincipalVerifierPort` schema를 소유하지만 JWT
  검증 runtime, key cache 또는 authorization policy를 실행하지 않는다.
- database product 고유 DDL은 infrastructure 결정 전 portable
  PostgreSQL 범위를 기본으로 한다.

## 10. U8 `delivery-platform`

이 단계는 Git workflow를 결정하지 않고 실행·검증 계약만 정의한다.

```typescript
interface BuildContract {
  build(input: BuildInput): Promise<Result<ImmutableArtifactSet>>;
  attest(artifacts: ImmutableArtifactSet): Promise<Result<AttestationSet>>;
}

interface EnvironmentContract {
  provision(input: EnvironmentInput): Promise<Result<EnvironmentReceipt>>;
  deploy(input: DeploymentInput): Promise<Result<DeploymentReceipt>>;
  verify(input: VerificationInput): Promise<Result<VerificationReport>>;
  rollback(input: RollbackInput): Promise<Result<RecoveryReport>>;
}
```

`EnvironmentInput`은 현재 하나의 AWS 계정·주 리전·VPC·공유 실행 환경만
만든다. 리소스 이름 prefix, tag와 IaC stack 입력은 향후 계정 분리를
가능하게 하지만 이번 intent에서 환경 복제·promotion API를 요구하지
않는다.

## 11. 계약 버전과 호환성 규칙

1. REST는 `/v1`과 OpenAPI semantic version을 사용한다.
2. WebSocket·Socket.IO message는 `protocolVersion`, `type`, `sequence`,
   `correlationId`를 가진다.
3. SQS/EventBridge message는 `schemaVersion`과 idempotency key를
   필수로 한다.
4. additive 필드는 consumer가 무시할 수 있어야 한다. 제거·의미 변경은
   새 major contract와 양쪽 동시 지원 기간을 요구한다.
5. DB migration은 expand → backfill/verify → switch → contract 순서로
   수행한다.
6. compatibility adapter는 소비자·만료 조건·제거 Bolt가 없는 상태로
   영구 유지하지 않는다.
7. contract test는 TypeScript와 Python consumer fixture를 모두
   실행한다.

## 12. 완료 조건

- 모든 public method에 typed input/output, stable failure와 correlation
  contract가 있다.
- 인증이 필요한 method는 `RequestContext` 또는 `RealtimeContext` 없이
  호출할 수 없다.
- 실시간 hot path와 장시간 job path가 method 수준에서도 분리된다.
- 이력서·자소서·포트폴리오·채용공고 URL 기능은 catch-all command가
  아니라 public capability와 owner가 명시되어 있다.
- 경력 AI stream은 versioned event와 token 이후 no-retry 규칙을,
  durable job은 typed command/result·lease·DLQ 규칙을 가진다.
- 실시간 면접은 auth-before-accept, owner 확인, frame ordering,
  acknowledgement와 replay 계약을 가진다.
- `component-inventory.md`의 취약한 `x-user-id`, raw shared secret,
  runtime DDL, daemon thread와 silent success 경로가 목표 interface에
  존재하지 않는다.
- 상세 업무 규칙은 `requirements.md`와 `stories.md`를 유지한 채
  Functional Design에서 채운다.
