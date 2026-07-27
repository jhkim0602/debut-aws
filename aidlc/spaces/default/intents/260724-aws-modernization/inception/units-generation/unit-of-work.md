# AWS Debut Unit of Work 정의

## 1. 목적과 입력

이 문서는 Application Design의 8개 개발 유닛(U1~U8)을 Construction에서
병렬 구현 가능한 15개 Unit of Work으로 분해한다. 각 Unit은 독립 검증
가능한 public contract와 test fixture를 가지며 1~5일 안에 검증 가능하다.

입력은 `components.md`, `component-methods.md`, `services.md`,
`component-dependency.md`, `decisions.md`, `requirements.md`,
`stories.md`다.

의존성 전략은 자유 병렬 개발 + 주기적 통합이며, 각 Unit이 임시 local
type으로 시작하고 통합 sprint에서 `data-contracts` canonical로 수렴한다.

## 2. Unit of Work 목록

### UoW-01. `data-contracts`

- **Parent unit**: U7
- **Kind**: `spec`
- **Description**: 전체 시스템의 canonical DDL, versioned migration,
  OpenAPI, JSON Schema, WebSocket/Socket.IO/SQS/EventBridge message
  contract, `Principal`·`PrincipalVerifierPort` schema, error catalog,
  generated TypeScript/Python models, drift check CLI.
- **Responsibilities**: DDL 변경의 단일 권한, table ownership catalog,
  contract 생성·검증 도구, schema drift 방지.
- **Deployment model**: standalone CLI + generated artifacts (런타임 없음)
- **Complexity**: M
- **Constraints**: 다른 Unit이 DDL을 변경하면 안 됨. 통합 sprint에서
  각 Unit의 local type을 이 contract로 수렴. migration은 순서 보장.

### UoW-02. `content-ingestion`

- **Parent unit**: U6
- **Kind**: `library`
- **Description**: safe fetch, HTML/JSON-LD/document parser registry,
  GitHub API adapter, canonical model, content hash, provenance,
  enrichment port, partial-result policy.
- **Responsibilities**: 승인된 source allowlist, DNS/IP/redirect/size
  검증, parser adapter registry, deduplication, provenance 추적.
- **Deployment model**: library (D4, D5에서 import)
- **Complexity**: M
- **Constraints**: 외부 HTTP API를 직접 노출하지 않음. SSRF 방어 필수.
  승인 도메인 외 fetch 금지.

### UoW-03. `platform-core`

- **Parent unit**: U2
- **Kind**: `service`
- **Description**: identity mapping, career-profile, community, squad,
  notification, content-catalog, operations 모듈의 통합 Unit.
  NestJS modular monolith의 기본 인프라(auth adapter, module 등록,
  health check, telemetry bootstrap).
- **Responsibilities**: Cognito JWT 검증 adapter, user identity mapping,
  profile CRUD, community/squad/notification domain, 공통 NestJS 인프라.
- **Deployment model**: D2 ECS Fargate Service의 일부
- **Complexity**: L
- **Constraints**: 다른 U2 domain module의 table을 직접 수정하지 않음.
  module 간 호출은 application interface로만.

### UoW-04. `resume-document`

- **Parent unit**: U2
- **Kind**: `service`
- **Description**: 이력서 문서 관리 도메인 — 복수 문서 CRUD, active 선택,
  target posting 연결, PDF export, AI coach(bounded stream), import·맞춤
  생성 job 접수.
- **Responsibilities**: resume aggregate, active 단일성, owner 검증,
  source metadata, export, career-ai bounded stream adapter 연동.
- **Deployment model**: D2 내 NestJS module
- **Complexity**: M
- **Constraints**: AI coach는 D2 bounded stream만. 전체 맞춤 생성은
  job-control → ai-jobs 위임. base revision 확인 후 compare-and-set.

### UoW-05. `cover-letter-authoring`

- **Parent unit**: U2
- **Kind**: `service`
- **Description**: 자소서 작성 도메인 — 문항·태그·source resume·target
  posting·active 상태, 문항별 direction/draft/refine/confirm bounded
  stream.
- **Responsibilities**: cover-letter aggregate, 문항 progress/complete,
  career-ai stream adapter, 사용자 확정 전 자동 저장 금지.
- **Deployment model**: D2 내 NestJS module
- **Complexity**: M
- **Constraints**: `user_cover_letters` 단일 canonical write.
  JSON 호환 read projection은 만료 가능.

### UoW-06. `portfolio-publishing`

- **Parent unit**: U2
- **Kind**: `service`
- **Description**: 포트폴리오 제작·게시 도메인 (showcase 단일 형식) —
  content-driven 구조화 schema(hero, about, KPIs, projects, experience,
  education, contact), CRUD, asset, generation 상태·취소·복구,
  draft/patch, publish/unpublish, PublicPortfolioQuery(익명 조회).
  슬라이드/canvas/PPTX legacy 시스템은 제거 대상이며 구현하지 않는다.
  정적 에셋(tech logo SVG 90+, 배경, 샘플 이미지)은 S3+CloudFront CDN
  서빙. 공개 URL은 `/p/[handle]/[slug]` (ISR 또는 정적 빌드).
- **Responsibilities**: portfolio aggregate, publication revision,
  field/asset allowlist, cache invalidation, public projection,
  AI content fill(D2 bounded stream), 전체 생성(job-control → ai-jobs 위임),
  S3 asset upload·CDN invalidation.
- **Deployment model**: D2 내 NestJS module
- **Complexity**: M
- **Constraints**: private/unlisted/removed는 동일 404. draft·source·
  owner-only field 비노출. source revision 일치 시만 auto-save commit.
  legacy `user_portfolios` 테이블·canvas renderer·PPTX export·7종
  site renderer는 migration 대상(데이터 이행 후 제거).
  GitHub 저장소 분석 기능은 이 현대화에서 제외.

### UoW-07. `job-application-tracking`

- **Parent unit**: U2
- **Kind**: `service`
- **Description**: 채용공고 관리 도메인 — CRUD, 검색·필터·정렬·즐겨찾기·
  상태·색상·폴더·일정/달력·자료 snapshot·면접 prefill, URL import
  접수·draft confirm.
- **Responsibilities**: job-posting aggregate, folder lifecycle,
  attachment snapshot, authenticated URL import job 접수, server-held
  draft confirm(hash/revision/accepted fields).
- **Deployment model**: D2 내 NestJS module
- **Complexity**: M
- **Constraints**: client extracted value 불신. import는 draft만
  반환하고 사용자 confirm 전 aggregate 미변경.

### UoW-08. `job-control`

- **Parent unit**: U2
- **Kind**: `service`
- **Description**: 모든 비동기 job의 단일 접수·outbox·attempt·상태·
  result 소유자. SQS command relay, D4 execution port, 사용자 cancel,
  운영자 retry.
- **Responsibilities**: job state machine(QUEUE_PENDING → QUEUED →
  RUNNING → COMPLETED/FAILED/CANCELLED), outbox relay, idempotency,
  DLQ reconciliation, lease CAS, cancel/complete 직렬화.
- **Deployment model**: D2 내 NestJS module
- **Complexity**: M
- **Constraints**: D4는 private execution port로만 상태 전이.
  job table 직접 write 권한은 이 Unit만 소유.

### UoW-09. `workspace-collaboration`

- **Parent unit**: U3
- **Kind**: `service`
- **Description**: 실시간 워크스페이스 — Socket.IO gateway,
  Hocuspocus/Yjs adapter, workspace membership, presence, durable
  update, reconnect protocol.
- **Responsibilities**: membership 단독 소유·grant·revocation,
  D2BootstrapJwtVerifier에서 Principal 주입, durable ack, reconnect.
- **Deployment model**: D2 ECS Fargate 내 (초기 같은 process)
- **Complexity**: L
- **Constraints**: U2 application module import 금지.
  초기 Redis 없음. stop-before-start 배포로 active task 1개 보장.
  POC: 저장·재연결·재시작·동시 편집 통과 필수.

### UoW-10. `interview-runtime`

- **Parent unit**: U4
- **Kind**: `service`
- **Description**: 실시간 AI 면접 — HTTP API, connection ticket 발급,
  WebSocket auth-before-accept, audio frame/STT/LLM/TTS state machine,
  session·turn checkpoint, resume, report-job 접수 위임.
- **Responsibilities**: ticket signature/audience/expiry/nonce 검증,
  backpressure, LangGraph(고수준 plan/재개만), Bedrock/Transcribe/Polly
  adapter, confirmed turn DB checkpoint.
- **Deployment model**: D3 ECS Fargate Service (FastAPI)
- **Complexity**: XL
- **Constraints**: LangGraph는 음성 hot path 금지. `x-user-id` 불신.
  report-job은 D2 port로 위임(SQS 직접 발행 금지).

### UoW-11. `ai-jobs`

- **Parent unit**: U5
- **Kind**: `service`
- **Description**: 장시간 AI 작업 worker — report 생성, URL 구조화,
  repository 분석, resume normalize·맞춤 생성, portfolio/showcase 전체
  생성, LangGraph checkpointed workflow.
- **Responsibilities**: SQS consumer, execution lease, idempotent
  handler, content-ingestion library 사용, D2 execution port callback.
- **Deployment model**: D4 ECS Fargate Service (Python SQS consumer)
- **Complexity**: L
- **Constraints**: public HTTP server 없음. job-control table 직접
  write 금지. 승인 도메인 외 fetch 금지.

### UoW-12. `web-shell-core`

- **Parent unit**: U1
- **Kind**: `ui`
- **Description**: Next.js 16 App Router shell — layouts, SSR/RSC 조립,
  route metadata, Cognito auth adapter, PlatformApiPort, error boundary,
  loading/empty/error/permission 공통 pattern.
- **Responsibilities**: 62개 route의 shell 구조, framework adapter,
  design token, UI primitives, 공통 상태 패턴.
- **Deployment model**: D1 ECS Fargate (Next.js)
- **Complexity**: M
- **Constraints**: 기능 UI는 framework-neutral React. next/navigation,
  Cognito SDK, raw fetch 직접 import 금지(adapter만 의존).

### UoW-13. `web-features`

- **Parent unit**: U1
- **Kind**: `ui`
- **Description**: 프레임워크 중립 React 기능 UI — career(resume,
  cover-letter, portfolio, job-posting), community, interview,
  workspace, content feature packages.
- **Responsibilities**: feature domain별 컴포넌트·hook, port 의존,
  visual/accessibility fixture, 기존 화면 기준선 보존.
- **Deployment model**: D1 내 packages/features
- **Complexity**: L
- **Constraints**: RouterPort, AuthSessionPort, PlatformApiPort만 의존.
  axe-core critical/serious 0, 키보드 함정 0, 가시적 포커스.

### UoW-14. `delivery-platform`

- **Parent unit**: U8
- **Kind**: `packaging`
- **Description**: Docker Compose/testcontainers fixture, container
  build contract, IaC module, OIDC·IAM boundary, observability
  bootstrap, cost/resource tags, smoke·rollback harness.
- **Responsibilities**: 로컬 개발 환경, CI pipeline, AWS IaC,
  배포·검증·rollback 자동화.
- **Deployment model**: 빌드/배포 도구 (런타임 서비스 아님)
- **Complexity**: L
- **Constraints**: Git workflow는 Delivery Planning에서 결정.
  업무 코드의 compile dependency가 되지 않음.

### UoW-15. `crawler-task`

- **Parent unit**: U5/U6 (D5)
- **Kind**: `service`
- **Description**: 예약 콘텐츠 수집 — EventBridge Scheduler 실행,
  승인된 RSS/공개 소스 수집, content-ingestion 코어 사용, per-source
  상태와 deduplication.
- **Responsibilities**: run lease, source adapter별 병렬성,
  partial failure 추적, optional Bedrock enrichment.
- **Deployment model**: D5 ECS one-shot Fargate Task
- **Complexity**: S
- **Constraints**: 상시 HTTP server 없음. content-ingestion library
  재사용하되 별도 IAM role·schedule·실행 경계.

## 3. 분해 근거 요약

| Application Design 유닛 | Unit of Work 수 | 분해 이유 |
|---|---|---|
| U1 web-shell | 2 (core + features) | shell infra와 feature UI는 관심사·변경 빈도가 다름 |
| U2 platform-domains | 6 (core + 5 domains) | 핵심 도메인은 독립 aggregate, 나머지는 공통 인프라 |
| U3 workspace-collaboration | 1 | 단일 책임의 독립 모듈, 추가 분해 불필요 |
| U4 interview-runtime | 1 | 복잡하지만 단일 실행 단위·상태 머신 |
| U5 ai-jobs | 1 + crawler 분리 | worker와 scheduler는 실행 형태가 다름 |
| U6 content-ingestion | 1 | library로서 단일 책임 |
| U7 data-contracts | 1 | spec 권한의 단일 소유자 |
| U8 delivery-platform | 1 | packaging 단일 책임 |

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Iteration**: 1
**Verdict**: READY

### Findings

- [severity: Minor] UoW-15 `crawler-task`의 Parent unit 표기 "U5/U6 (D5)"가 Application Design과 정확히 일치하지 않는다. AD에는 D5를 소유하는 독립 개발 유닛이 명시적으로 없다. U5(`ai-jobs`)의 추적은 AI-05/08/10~11과 US-03/11로 크롤러 ID(CR-*)가 포함되지 않고, U6(`content-ingestion`)는 library이며 D5의 실행 경계를 소유하지 않는다고 AD가 명시한다. 분해 근거 표에서 "U5 ai-jobs | 1 + crawler 분리"라고 설명하지만 AD 기준으로 crawler-task는 U5에서 분리된 것이 아니라 U6 라이브러리를 실행 형태로 패키징한 D5 그 자체다. 정확한 표기는 "Parent unit: U6/D5 (U5·U6 공통 library 재사용, 독립 D5 실행 경계)"에 가깝다. 구현에 영향 없는 문서 불일치이므로 Minor로 분류한다.

- [severity: Minor] Q3에서 선택한 의존성 전략 "자유 병렬 + 주기적 통합"은 `unit-of-work-dependency.md` §4 서두에서 정확히 반영됐으나, 이 전략이 Q3의 권장안(A, strict topological + 계약 선행)이 아닌 C(자유 병렬)임이 양 문서에 명시되어 있다. 전략 자체는 유효하지만, 통합 sprint 중 `data-contracts` canonical로 수렴하는 drift 검사 체계의 책임자와 빈도가 unit-of-work.md의 Unit 정의에 기록되지 않았다. 이 정보는 `unit-of-work-dependency.md` §4에만 있어 UoW 정의 문서에서 읽는 개발자가 제약을 놓칠 수 있다. UoW-01(`data-contracts`)의 Constraints에 "통합 sprint 주기와 drift 검사 책임은 delivery-platform UoW와 협력하여 unit-of-work-dependency.md §4를 참조"라는 단방향 참조를 추가하면 충분하다.

### Summary

15개 UoW 정의는 Application Design의 8개 유닛과 5개 배포 단위를 일관되게 반영하며, YAML edge block은 Mermaid prose DAG와 에지 수·방향 모두 완벽히 일치하고 사이클이 없다. 18개 스토리(US-01~11, EN-01~07) 모두 최소 하나의 UoW에 매핑됐고 15개 UoW 모두 최소 하나의 스토리를 보유한다. kind 분류(spec/library/service/ui/packaging)는 배포 모델과 부합하고, DDL 단일 소유 원칙과 금지 의존성(U2↔U3 compile 0, ai-jobs → job table 직접 write 금지, interview-runtime → SQS 직접 발행 금지 등)이 모두 명시됐다. 경제적 순서 결정(critical path, 구현 우선순위)은 이 문서에 포함되지 않아 stage 2.8 위임 원칙을 준수한다. 발견된 두 건은 모두 Minor 수준의 문서 표기 불일치이며 구현 가능성을 막는 Critical 또는 Major 결함은 없다.
