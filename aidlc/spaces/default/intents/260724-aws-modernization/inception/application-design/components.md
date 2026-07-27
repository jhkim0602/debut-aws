# AWS Debut 목표 컴포넌트 설계

## 1. 목적과 설계 상태

이 문서는 승인된 UI/UX와 의도된 사용자 기능을 유지하면서 현재의
`web`, `ai-interview`, `workspace-server`, `crawler`를 대규모로
리팩터링하고 AWS로 이전하기 위한 목표 컴포넌트 경계를 정의한다. 현재
코드는 동작 증거이지 목표 설계가 아니며, 결함·미완성·안전하지 않은
구현은 보호 대상이 아니다.

- **배포 단위**: 5개
- **개발·소유 유닛**: 8개
- **아키텍처 스타일**: 경계가 명확한 모듈형 시스템과 필요한 독립
  런타임을 결합한 hybrid distributed architecture
- **AWS 실행 원칙**: EKS 없이 ECS Fargate 중심
- **환경 원칙**: 단일 AWS 계정, 단일 주 리전·VPC, 하나의 공유 실행 환경
- **전환 원칙**: Strangler 방식의 작은 수직 슬라이스, 동등성·이행·롤백
  증거 후 레거시 제거

## 2. 입력과 추적성

이 설계는 다음 상위 산출물을 직접 소비한다.

| 입력 | 설계에 반영한 내용 |
|---|---|
| `requirements.md` | FR-BAS, FR-IAM, FR-CAR, FR-COM, FR-INT, FR-COL, FR-CRW, FR-LEG, FR-DAT, FR-OPS와 모든 NFR |
| `stories.md` | US-01~11, EN-01~07의 보호·전환 capability envelope와 전달 순서 |
| `aidlc/spaces/default/codekb/aws-debut/architecture.md` | Next.js BFF 비대화, FastAPI 신원 취약점, Socket.IO/Yjs 경계, 공유 DB와 공급자 결합의 현재 상태 |
| `aidlc/spaces/default/codekb/aws-debut/component-inventory.md` | W-01~05, UI-01~10, WEB-01~14, AI-01~12, RT-01~10, CR-01~09의 실제 소비자·위험 |
| `team-practices.md` | 기준선 우선, 수직 슬라이스, 단일 스키마 권한, 명시적 오류, 합성 데이터, 검증 후 레거시 제거 |
| `application-design-questions.md` | Q1~Q14의 확정 답변과 Q3의 최신 단일 환경 결정, Q14 경력 준비 전 기능 보강 |

Q3는 기존 `dev / staging / production-like` 복제·승격 계약을 최신
사용자 결정으로 대체한다. 2026-07-27 변경 제어로 `requirements.md`,
`stories.md`, `team-practices.md`와 active org/team/project memory를
하나의 공유 AWS 실행 환경, 격리된 검증과 rollback 계약으로 동기화했다.
보안·시험·관측·rollback 품질 게이트 자체는 축소하지 않는다.

## 3. 목표 시스템 컨텍스트

```mermaid
flowchart LR
    User["사용자 브라우저"]
    Operator["운영자"]
    Edge["CloudFront와 ALB"]
    Web["D1 web<br/>Next.js 16"]
    Api["D2 platform-api<br/>NestJS와 협업"]
    Interview["D3 interview-runtime<br/>FastAPI"]
    Worker["D4 ai-job-worker<br/>Python"]
    Crawler["D5 crawler-task<br/>Python"]
    Queue["Amazon SQS"]
    Schedule["EventBridge Scheduler"]
    DB[("관리형 PostgreSQL")]
    Cognito["Amazon Cognito"]
    AI["Amazon Bedrock"]
    STT["Amazon Transcribe Streaming"]
    TTS["Amazon Polly"]
    Sources["승인된 공개 소스와 GitHub API"]
    Observe["CloudWatch와 OpenTelemetry"]

    User --> Edge
    Edge --> Web
    Edge --> Api
    Edge --> Interview
    Web --> Api
    Interview --> Api
    Api --> Cognito
    Interview --> Cognito
    Api --> Queue
    Queue --> Worker
    Worker --> Api
    Schedule --> Crawler
    Api --> DB
    Interview --> DB
    Crawler --> DB
    Api --> AI
    Interview --> AI
    Interview --> STT
    Interview --> TTS
    Worker --> AI
    Worker --> Sources
    Crawler --> AI
    Crawler --> Sources
    Operator --> Api
    Web --> Observe
    Api --> Observe
    Interview --> Observe
    Worker --> Observe
    Crawler --> Observe
```

텍스트 대체 설명: 브라우저는 CloudFront와 ALB를 통해 Next.js,
NestJS 일반 업무·협업 API, FastAPI 실시간 면접 런타임에 접근한다.
장시간 AI·파싱 작업은 SQS 뒤 Python worker가 처리하고, 콘텐츠 수집은
EventBridge Scheduler가 별도 Fargate Task로 실행한다. D2, D3, D5는
소유 데이터에 따라 하나의 관리형 PostgreSQL을 사용하고, D4는 job 상태를
U2 private execution port로만 갱신한다. 데이터 소유권과 마이그레이션
권한은 분리한다. D2는 자소서·이력서 coach와 작은 포트폴리오 편집처럼
짧고 사용자 주도적인 Bedrock 요청만 처리하고, D3는 실시간 면접, D4는
장시간·재시도 가능한 AI 작업을 처리한다. AI는 Bedrock-first이며 한국어
음성은 Transcribe Streaming과 Polly의 POC를 통과해야 한다.

## 4. 배포 단위

| ID | 배포 단위 | 런타임 | 소유 책임 | 제외 책임 |
|---|---|---|---|---|
| D1 | `web` | Next.js 16 / Node.js | 승인된 62개 경로의 웹 셸, App Router, SSR/RSC, metadata, UI 상태, 얇은 호환 adapter | 핵심 업무 규칙, 직접 DB 접근의 신규 확산, 장시간 AI 작업 |
| D2 | `platform-api` | NestJS + Fastify + Socket.IO + Hocuspocus/Yjs | 프로필·이력서·자소서·포트폴리오·채용공고의 일반 업무 API, 짧은 경력 AI sync/stream, 권한, workspace collaboration, job 접수·조회 | 음성 frame 처리, 장시간 LLM·URL fetch, 예약 크롤링 |
| D3 | `interview-runtime` | FastAPI / Python async | AI 면접 HTTP·WebSocket, 세션·턴 상태, 실시간 STT/LLM/TTS, 재연결 checkpoint | 보고서·URL·저장소 장시간 처리, 런타임 DDL |
| D4 | `ai-job-worker` | Python SQS consumer | 보고서, 채용공고 URL, 공개 저장소, 이력서 정규화·맞춤 생성, 전체 포트폴리오/showcase 생성과 재처리 | 브라우저 공개 API, 실시간 음성 연결, 무제한 임의 URL fetch |
| D5 | `crawler-task` | Python one-shot Fargate Task | 승인된 기술 블로그·행사 수집, 정규화, 중복 제거, 선택적 AI 보강 | 상시 HTTP 서버, 사용자 요청의 동기 처리 |

배포 단위는 독립 장애·확장·릴리스 경계다. 개발 유닛은 그보다 더 작으며,
배포 단위 수를 늘리지 않고도 여러 작업자가 병렬로 구현할 수 있다.

## 5. 개발·소유 유닛

### U1. `web-shell`

- **목적**: 승인된 화면과 상호작용 계약을 보존하고 Next.js 결합을
  웹 프레임워크 adapter에 한정한다.
- **소유**: App Router, layouts, SSR/RSC 조립, route metadata, UI
  상태, browser API client adapter, visual/accessibility fixtures.
- **Public interface**: 기능 UI가 받는 `RouterPort`, `AuthSessionPort`,
  `PlatformApiPort`, `InterviewPort`, `RealtimePort`.
- **경계**: 기능 컴포넌트는 `next/navigation`, Vercel API, Cognito SDK,
  raw fetch를 직접 import하지 않는다. 허용된 adapter만 의존한다.
- **추적**: WEB-01~12, UI-01~10, US-01~11, EN-01.

### U2. `platform-domains`

- **목적**: 현재 124개 Next.js route handler에 흩어진 일반 업무 규칙,
  인증·권한, transaction과 persistence를 NestJS modular monolith로
  수렴한다.
- **모듈**: identity, career-profile, resume-document,
  cover-letter-authoring, portfolio-publishing, job-application-tracking,
  community, squad, notification, content-catalog, `job-control`, operations.
- **소유**: HTTP DTO, use case, domain policy, repository port, job 접수와
  outbox·상태·result 저장, 감사 이벤트. `job-control`이 모든 사용자
  요청·면접 보고서 job의 단일 업무 소유자다. 경력 하위 모듈은
  이력서·자소서·포트폴리오·채용공고 aggregate와 그 관계를 각각
  소유하고, D2의 짧은 대화형 AI streaming adapter를 application port로
  사용한다.
- **Public interface**: 버전 고정 사용자 REST/OpenAPI, D3 report-job port,
  D4 claim/progress/complete/fail execution port, career capability
  REST/SSE contract, published-only 익명 포트폴리오 query와 내부
  application ports.
- **경계**: 다른 모듈의 table을 직접 수정하지 않는다. 모듈 간 호출은
  application interface 또는 명시적 같은-트랜잭션 policy로만 한다.
  U2 authorization은 U2-owned resource/role에 한정하며 workspace
  membership을 조회하거나 판정하지 않는다. D2 `career-ai` adapter는
  짧은 sync/stream만 호출하고 첫 token 이후 재시도하거나 AI draft를
  사용자 승인 없이 저장하지 않는다.
- **추적**: WEB-02~13, US-01~07, EN-03~06.

### U3. `workspace-collaboration`

- **목적**: 채팅·presence·문서·화이트보드의 실시간 연결과 복구 의미를
  한 principal·membership 계약으로 보호한다.
- **소유**: Socket.IO gateway, Hocuspocus/Yjs adapter, workspace membership
  repository와 room authorization, ephemeral presence, durable update
  persistence, reconnect protocol.
- **Public interface**: Socket.IO event schema, Yjs connection contract,
  collaboration application port.
- **경계**: 초기에는 D2 안에서 실행하며 별도 마이크로서비스가 아니다.
  U3는 U2 application module을 import하지 않고 D2 composition root가
  U7의 `Principal`·`PrincipalVerifierPort` schema를 따르는
  `D2BootstrapJwtVerifier`와 U3 membership repository를 주입한다.
  U7은 runtime verifier를 실행하지 않고 U3가 workspace grant·revocation을
  단독 판정한다. 초기 Redis도 없다. 수평 확장은 POC에서 다중 task
  coordination 필요성이 입증된 뒤 재결정한다.
- **추적**: RT-01~10, US-08~09, EN-02~04.

### U4. `interview-runtime`

- **목적**: 한국어 실시간 AI 면접의 latency-sensitive hot path를
  장시간 batch 작업과 분리한다.
- **소유**: WebSocket handshake, JWT·세션 소유권, session/turn state,
  audio backpressure, transcript, 질문·꼬리질문·평가 호출, TTS stream,
  checkpoint와 resume. 완료 시 D3가 직접 SQS에 쓰지 않고 actor·session
  context를 포함한 versioned 내부 port로 U2 `job-control`에 보고서 job을
  요청한다.
- **Public interface**: 버전 고정 HTTP/OpenAPI, WebSocket message schema,
  provider ports.
- **경계**: 음성 frame, partial transcript, heartbeat는 LangGraph와 SQS를
  통과하지 않는다. 클라이언트가 보낸 `x-user-id`나 session ID만 믿지
  않는다.
- **추적**: AI-01~10, US-10~11, EN-02~04.

### U5. `ai-jobs`

- **목적**: 실패·재시도·멱등성이 필요한 장시간 AI 작업을 실시간 요청과
  분리한다.
- **소유**: SQS command consumer, execution lease, idempotent handler,
  report graph, 채용공고 URL draft, 이력서 import·정규화, 공개 저장소
  분석, 포트폴리오 장시간 생성 handlers와 retry/DLQ.
- **Public interface**: versioned command schema와 U2가 소유한
  `JobExecutionPort`의 claim/progress/complete/fail callback.
- **경계**: 공개 HTTP server와 job-control 또는 career aggregate
  table/result 저장을 소유하지 않는다. U5는 계산 executor이며 U2
  private application port를 통해서만 상태를 전이한다. 계산 결과를
  사용자 확인 없이 이력서·자소서·채용공고에 자동 적용하지 않는다.
  전체 포트폴리오의 기존 auto-save 결과도 시작 revision이 같을 때만
  U2가 atomic commit하며 충돌 시 결과를 보관한다. 알 수 없는 임의 URL은
  fetch하지 않고 승인 도메인·redirect·DNS/IP·size·content-type 정책을
  모두 통과해야 한다.
- **추적**: AI-05·08·10~11, US-03·11, FR-INT-003~008.

### U6. `content-ingestion`

- **목적**: 사용자 요청 URL 분석과 예약 crawler가 안전한 fetch,
  정규화, provenance, deduplication, enrichment adapter를 재사용하게 한다.
- **소유**: source allowlist, safe fetch, HTML/JSON-LD/document parser
  registry, GitHub official API adapter, canonical model, content hash,
  provenance, enrichment port, partial-result policy.
- **Public interface**: library ports와 language-local model; 외부에 직접
  네트워크 API를 노출하지 않는다.
- **경계**: D4와 D5가 같은 코어를 사용하지만 서로 다른 실행 명령,
  IAM role, queue/schedule, scaling/failure 경계를 유지한다.
- **추적**: CR-01~09, US-06~07, FR-CRW-001~006.

### U7. `data-contracts`

- **목적**: 언어와 런타임에 흩어진 계약·DDL 권한을 하나로 수렴한다.
- **소유**: canonical DDL과 versioned migrations, table ownership catalog,
  OpenAPI, JSON Schema, WebSocket/Socket.IO/SQS/EventBridge schema,
  `Principal`·`PrincipalVerifierPort` schema, error catalog, generated
  TypeScript/Python models, drift checks.
- **Public interface**: generated clients/types와 schema validation CLI.
- **경계**: 이 유닛만 DDL을 변경한다. 데이터 자체의 업무 소유권은
  각 도메인 유닛에 남고, U7이 중앙 데이터 서비스나 JWT 검증 runtime이
  되지는 않는다.
- **추적**: WEB-13, AI-11, RT-09, CR-05, EN-04.

### U8. `delivery-platform`

- **목적**: 다섯 배포 단위를 재현 가능한 로컬·AWS 실행과 검증 경로에
  연결한다.
- **소유**: Docker Compose/testcontainers fixture, container build
  contract, IaC module, OIDC·IAM boundary, observability bootstrap,
  cost/resource tags, smoke·rollback harness.
- **Public interface**: 환경 독립 build/deploy/verify 입력과 출력 계약.
- **경계**: Application Design은 브랜치·PR·merge 방식을 고정하지 않는다.
  Git workflow는 Delivery Planning과 CI Pipeline에서 결정한다.
- **추적**: W-05, EN-05~07, FR-OPS, NFR-OPS.

### 5.1 Brownfield 경력 준비 capability 보존

| 기존 사용자 capability | 대표 소스 근거 | 목표 owner와 실행 경계 | 반드시 보존할 결과 |
|---|---|---|---|
| 이력서 문서 관리 | `web/app/career/resumes`, `/api/my/resume*`, `user_resumes` | U2 `resume-document`; AI coach는 D2 bounded stream, import·전체 맞춤 생성은 U5 job | 복수 문서 CRUD, active 선택, import/정규화, PDF, target posting, 명시적 AI/저장 오류 |
| 자소서 작성 | `web/app/career/cover-letters`, `cover-letter-wizard`, `user_cover_letters` | U2 `cover-letter-authoring`; 문항별 direction/draft/refine/confirm은 D2 bounded stream | 문항·태그·source resume·target posting·active 상태, 사용자 확정 전 자동 저장 금지 |
| 포트폴리오 제작·게시 (showcase only) | `web/app/career/portfolios`, `career-portfolios.ts`, `showcase_portfolios` | U2 `portfolio-publishing`; 긴 생성·재처리는 U5, 짧은 AI edit는 D2 | source 선택, 생성 상태·취소·복구, 편집·asset·publish와 공개 범위. 슬라이드/canvas/PPTX 포맷과 `user_portfolios` legacy 시스템은 제거 대상. 정적 에셋(tech logo SVG 90+, 배경, 샘플)은 S3+CloudFront CDN 서빙 |
| 채용공고 관리 | `web/app/career/job-postings`, `/api/my/job-postings*`, `user_job_postings` | U2 `job-application-tracking` | CRUD, 검색·필터·정렬·즐겨찾기·상태·색상·폴더·일정/달력·자료 snapshot·면접 prefill |
| 채용공고 URL 가져오기 | `job-posting-form-dialog`, `/api/interview/parse-job`, FastAPI `parse_job` | U2가 authenticated import job을 접수하고 U5가 U6 `SafeFetchPort`·extractor를 실행 | provenance·warning을 가진 draft를 반환하고 사용자가 검토한 빈 필드만 적용; 실패를 성공으로 위장 금지 |
| ~~공개 저장소 분석·포트폴리오 면접~~ | ~~`/api/interview/portfolio/*`, FastAPI portfolio-defense~~ | **제거 대상** — 사용자 결정으로 GitHub 링크 분석 및 portfolio defense 기능을 이 현대화에서 제외함 | 해당 기능의 코드·라우트·DB 스키마·에셋은 레거시 종료 시 정리 대상 |

기존 경로와 시각 흐름은 U1 보호 기준선으로 유지한다. 현재 source가
기능 의도를 보여 주더라도 구현 결함은 보존 대상이 아니다. 특히
자소서의 JSON/정규화 table 다중 쓰기, 이력서 profile/document 중복,
legacy 슬라이드 포트폴리오 시스템(`user_portfolios`, canvas renderer,
PPTX export, 7종 site renderer), in-memory generation registry,
관계 없는 attachment scalar, 인증 없는 임의 URL fetch, GitHub 저장소
분석·portfolio defense 기능은 migration 대상(제거)이며 새 계약의 정상
동작으로 복제하지 않는다. 포트폴리오는 showcase 단일 형식만 유지한다.

### 5.2 Q14 source evidence부터 전환까지의 추적

| capability | CodeKB evidence ID | 목표 owner | public method/contract | migration·compatibility |
|---|---|---|---|---|
| 이력서 | W-01, UI-06, WEB-02·10·11·13, AI-05 | U2 `resume-document` | `list/get/create/update/remove/setActive/linkTarget/startImport/startTargetGeneration/applyGeneratedDraft/export` | profile/document owner 분리, 기존 네 UI route는 공통 port adapter 뒤로 전환 |
| 자소서 | W-01, UI-01, WEB-02·10·11·13 | U2 `cover-letter-authoring` | CRUD, active/target, question progress/complete, `streamCoverLetterCoach`, `applyGeneratedDraft` | `user_cover_letters`만 canonical write, 기존 JSON은 만료 가능한 read projection |
| 포트폴리오 (showcase only) | W-01·02, UI-01, WEB-02·10·13, AI-02·08·10·11 | U2 `portfolio-publishing`; U5 durable executor | CRUD, asset, generation/status/cancel, draft/patch, publish/unpublish, `PublicPortfolioQuery` | legacy 슬라이드 시스템 제거, showcase 단일 형식으로 단순화. `/p/[handle]/[slug]` 공개 URL 유지. 정적 에셋은 S3+CloudFront CDN. export(PPTX) 제거 |
| 채용공고 | W-01, UI-04, WEB-02·07·13 | U2 `job-application-tracking` | CRUD/search/calendar/folder lifecycle/status/favorite/schedule/attachment/interview prefill | scalar attachment를 owner-checked relation/snapshot으로 backfill |
| 채용 URL 분석 | W-01·02, UI-04, WEB-02·06·10, AI-02·10 | U2 job/draft owner, U5 executor, U6 safe source adapter | `startUrlImport/getUrlImportStatus/confirmImportedDraft`, `SafeFetchPort` | 인증 없는 parse route와 unrestricted fetch를 draft-confirm pipeline으로 strangler 전환. GitHub 저장소 분석은 제거 대상 |
| 실시간 면접·보고서 | W-02, UI-03, WEB-06·14, AI-02·03·07~11 | U4 realtime/session, U2 job-control, U5 report executor | connection ticket, versioned WS, report-job submission/execution ports | client session 신뢰·runtime DDL·daemon report와 admin direct DB read 제거 |

근거 파일은 CodeKB의 canonical
`aidlc/spaces/default/codekb/aws-debut/component-inventory.md`이며, 이 표의
method 이름은 `component-methods.md`와 contract test fixture가 함께
검증한다. source가 존재한다는 사실만으로 미승인 동작을 추가하지 않으며
기준선에서 의도된 결과만 보존한다.

## 6. UI 컴포넌트 구조

UI는 기존 디자인을 다시 만들지 않고 내부 결합만 정리한다.

```text
apps/web
├── app/                       # Next.js route, layout, RSC 조립
├── adapters/                  # Next router/auth/API/realtime 구현
└── bootstrap/                 # providers, metadata, error boundary
packages/features
├── career/
│   ├── resume/
│   ├── cover-letter/
│   ├── portfolio/
│   └── job-posting/
├── community/
├── interview/
├── workspace/
└── content/
packages/ui
├── primitives/               # 디자인 토큰·기본 접근성
├── patterns/                 # loading/empty/error/permission/retry
└── test-fixtures/             # visual, keyboard, axe
```

- 기능 UI는 framework-neutral React 컴포넌트와 hook으로 유지한다.
- 서버 전용 코드와 browser bundle은 package export 조건으로 분리한다.
- 정상·로딩·빈 상태·오류·권한 거부·연결 끊김·재시도 상태를 공통
  state pattern으로 표현하되 기존 시각 결과를 승인 없이 바꾸지 않는다.
- 제거된 `390×844` 고정 viewport 하나만 기준선에서 제외한다. 실제 CSS
  breakpoint가 대표하는 모바일·태블릿·데스크톱 보호는 계속 유지한다.
- 접근성은 `axe-core` critical/serious 0, 키보드 함정 0, 가시적 포커스를
  기본 계약으로 유지한다.

## 7. 데이터 소유권

| 데이터 영역 | 업무 소유 유닛 | 쓰기 권한 | 읽기 공유 방식 |
|---|---|---|---|
| 사용자 매핑·경력 profile | U2 `career-profile` | identity/career-profile repository | U2 API 또는 승인된 read model |
| 이력서 문서·active·target posting | U2 `resume-document` | resume repository | Resume application port |
| 자소서 문항·source resume·target posting | U2 `cover-letter-authoring` | cover-letter repository | CoverLetter application port |
| 포트폴리오 document·generation·asset·publication·public projection | U2 `portfolio-publishing` | portfolio repository; U5 직접 쓰기 금지 | 인증 Portfolio application port 또는 field allowlist된 익명 PublicPortfolio query |
| 채용공고·folder·schedule·attachment snapshot | U2 `job-application-tracking` | job-posting repository | JobPosting application port |
| 커뮤니티·스쿼드·알림 | U2 | 해당 domain repository | U2 API |
| workspace membership·durable state | U3 | membership/collaboration repository | U3 application port |
| 면접 session·turn·evaluation | U4 | interview repository | D3 API 또는 승인 read model |
| 모든 async job request·outbox·attempt·status·result | U2 `job-control` | U2 repository와 state machine; U5는 private execution port만 호출 | U2 Job API |
| 콘텐츠 source·run·item·provenance | U6 | ingestion repository | U2 content catalog API |
| schema·migration metadata | U7 | migration tool만 | drift report |

하나의 관리형 PostgreSQL을 사용하지만 “누구나 모든 table을 직접 수정”하는
공유 DB 방식은 허용하지 않는다. table owner, transaction boundary,
read-only 소비자와 migration order를 계약으로 기록한다. RDS PostgreSQL과
Aurora PostgreSQL 중 구체 제품은 Infrastructure Design의 비용·복구
분석에서 확정한다.

## 8. 신뢰 경계와 보안 책임

1. 브라우저·HTTP·WebSocket·Socket.IO·Yjs는 Cognito OIDC JWT를 검증한
   동일 `Principal`로 정규화한다.
2. D2 bootstrap adapter가 HTTP/realtime JWT를 검증한다. 이후 U2는
   U2-owned resource/role만, U3는 workspace membership grant·revocation만
   서버에서 판정한다.
3. 면접 WebSocket은 인증된 HTTPS가 발급한 짧은 TTL·single-use·
   session-bound ticket을 upgrade에서 검증한 뒤에만 accept한다.
   `x-user-id`, client-asserted room/session ID, 공유 static secret은
   독립 인증 수단으로 인정하지 않는다.
4. ECS task는 최소 권한 IAM role을 사용한다. D2의 career capability,
   D3의 interview capability, D4의 durable capability와 D5 enrichment에
   대해 SQS, Bedrock, Transcribe, Polly, Secrets Manager 접근을 배포
   단위별로 분리한다.
5. D3→D2 보고서 요청과 D4→D2 job 실행 callback은 user actor context와
   별도 service principal/scope를 모두 검증하고 idempotency key를
   요구한다.
6. URL fetch는 승인 도메인, `https` 기본, DNS와 모든 redirect의
   private·loopback·link-local 차단, 크기·시간·content-type 제한을
   모두 통과한다. import는 인증·rate limit 뒤 draft만 만들고 사용자의
   명시적 confirm 전에는 업무 aggregate를 쓰지 않는다.
7. 원본 면접 음성은 처리 후 저장하지 않는다. 로그·trace에는 원문
   개인정보와 토큰을 남기지 않는다.
8. 외부 입력은 transport 경계에서 한 번 검증해 typed internal model로
   변환한다.
9. 익명 포트폴리오는 U2가 publication revision으로 생성한 public
   projection만 조회한다. private/unlisted/removed와 존재하지 않는 slug는
   동일 404이며 draft·source·owner-only field와 비공개 asset은 노출하지
   않는다. publish/unpublish와 cache invalidation을 원자적으로 추적한다.

## 9. 레거시 전환 매핑

| 현재 컴포넌트 | 목표 | 처분 조건 |
|---|---|---|
| Next.js 124 API route | U2 REST API 또는 D1 thin adapter | route별 소비자·동등성·rollback 후 직접 업무 로직 제거 |
| Supabase Auth 경로 | Cognito adapter | 로그인·OAuth·session·ownership 회귀와 단계적 cutover |
| FastAPI `x-user-id`·client session 신뢰와 auth-before-accept 없는 WebSocket | U4 one-time connection ticket + exact WS protocol | ticket replay·타 session·만료·HTTP/WS 위조·IDOR·frame 순서·ack·replay·재연결·소유권 시험 통과 |
| FastAPI runtime DDL | U7 migrations | 빈 DB·기존 DB migration/rollback 후 삭제 |
| FastAPI daemon report thread | U5 SQS worker | 멱등성·재시도·DLQ·상태 회귀 후 제거 |
| Next 면접 결과 route의 admin Supabase 직접 조회 | D3 owned session API + U2 job/result API를 소비하는 D1 thin adapter | session owner·report 상태·목록/상세 동등성 후 service-role direct read 제거 |
| report/portfolio AI의 all-zero·입력 그대로 silent completion | typed partial/failed result와 provider trace | missing provider·parse·quota·timeout fixture가 `COMPLETED` 0건임을 증명 |
| 자소서 JSON + `user_cover_letters` 다중 쓰기와 중복 CRUD | U2 `cover-letter-authoring` 단일 aggregate + compatibility projection | 원자 저장·ID/target 보존·중복 0·역호환 read 검증 |
| `user_resume_profiles`/`user_resumes` 혼재와 복수 편집 표면 | U2 `career-profile`/`resume-document` 명시적 owner와 공통 port | active 단일성·source metadata·모든 기존 경로 동등성 |
| `user_portfolios`/`showcase_portfolios` 이원화와 in-memory generation registry | U2 공통 `PortfolioRef` facade + U5 durable job | 두 UI/공개 URL·asset·취소·새로고침 복구 후 subtype 통합 여부 결정 |
| job posting의 무관계 attachment scalar·부분 성공 | U2 attachment aggregate/snapshot과 명시적 transaction 결과 | orphan·중복 0, 자료별 owner 검증, 부분 성공 표시 |
| 인증 없는 FastAPI `parse-job`과 unrestricted redirect fetch | U2 authenticated import + U5/U6 safe draft pipeline | SSRF·무인증 비용 호출·silent success 0 |
| raw workspace-server | U3 NestJS/Hocuspocus | auth·membership·reconnect·restart·merge POC 후 제거 |
| follower Prisma schema | U7 generated contract 또는 제거 | drift 0·소비자 전환 |
| crawler CLI·분산 SQL | U6 + D5 | schedule·dedup·retry·quarantine·freshness 시험 |
| Gemini/OpenAI/Google Speech 직접 호출과 silent fallback | D2/D3/D4/D5 capability별 Bedrock adapter + Transcribe/Polly | 한국어 품질·지연·비용 POC, provider trace, 명시적 실패와 임시 fallback 만료를 capability별 승인 |
| `behavior-data` ack-only, LiveKit 501, 410 chat/analyze, parser-test, dead STT/TTS adapter | 구현 또는 제거 후보 | 기준선에서 의도된 기능이면 contract+검증을 구현하고, 아니면 runtime 소비자·배포물 포함 0 확인 뒤 적극 삭제 |

각 수직 슬라이스는 최종 일괄 정리를 기다리지 않고 교체한 레거시를 활성
소스·문서·설정·배포물에서 제거한다. 역사는 Git 태그 또는 보관 브랜치로만
남긴다.

## 10. 완료 조건과 열린 검증

- 5개 배포 단위와 8개 개발 유닛의 public entrypoint·owner·금지 의존성이
  코드와 일치한다.
- `requirements.md`의 보호 기능과 `stories.md`의 18개 envelope가 최소
  한 유닛과 검증 증거에 연결된다.
- US-03의 이력서·자소서·포트폴리오·채용공고 capability가 각각 public
  port, table owner, 동기/비동기 AI 경계와 brownfield 소비자 회귀에
  연결되고 단순 `career` catch-all로 남지 않는다.
- 단일 schema authority 외의 runtime DDL·follower schema가 0건이다.
- HTTP·WebSocket·Socket.IO·Yjs·SQS contract가 versioned schema와
  stable error를 가진다.
- D2의 경력 AI sync/stream, D3의 면접 hot path, D4의 durable job이
  겹치지 않고 모든 현재 AI capability가 한 실행 주체에 연결된다.
- 면접 WebSocket은 application frame 전에 one-time ticket과 owner를
  검증하고, 익명 포트폴리오는 published-only projection만 반환한다.
- D3→D2→SQS→D4→D2가 유일한 면접 보고서 경로이고, U2 `job-control`만
  job/outbox/status/result를 소유한다.
- workspace membership은 U3만 소유하며 U2↔U3 compile dependency는
  0건이다.
- Hocuspocus의 저장·재연결·재시작·동시 편집 POC가 통과하지 않으면
  U3 구현 선택을 재개방한다.
- coordination 없는 S2는 stop-before-start 배포로 active task 1개를
  보장하고 zero-downtime 또는 scale-out 전에 coordination POC를 통과한다.
- Bedrock·Transcribe Streaming·Polly는 동일 한국어 합성 시나리오의
  품질·지연·비용 hard gate를 통과한 capability만 채택한다.
- Q3 단일 공유 환경의 상위 요구사항·스토리·practice 변경 제어가
  2026-07-27 동기화되어 있다.
- Git 전략은 아직 열린 결정이며 Delivery Planning과 CI Pipeline이
  소유한다.

## Review

**Reviewer:** aidlc-architecture-reviewer-agent (Codex gpt-5.6-sol fallback)  
**Iteration:** 1  
**Verdict:** NOT-READY  
**Date:** 2026-07-27T04:54:27Z

**Rationale:** 5개 deployable과 8개 unit의 큰 경계, Bedrock-first
capability gate, Cognito principal, SSRF 방어, runtime DDL 제거, SQS
worker와 명시적 오류 원칙은 타당하다. 그러나 보고서 job의 생산·데이터
소유권, U2/U3 의존 방향, Q3가 뒤집은 상위 환경 계약, 실제로 철회되지 않은
Git 규칙이 서로 모순된다. 또한 Redis 없는 S2 단일 task 설계는 ECS 교체
중 다중 task가 겹치는 경우를 닫지 못한다. 이 상태에서는 개발자가 서로
다른 구현을 선택해도 각기 문서 근거를 댈 수 있으므로 구현 가능한 단일
설계로 볼 수 없다.

### Findings

| # | Severity | Location | Finding | Recommendation |
|---|---|---|---|---|
| 1 | Critical | `component-methods.md` §4.3·§6; `services.md` §6, §9, §10.4; `component-dependency.md` §§4~6.3; `components.md` §7 | 면접 보고서 job의 명령 생산자와 상태 소유자가 일치하지 않는다. U2 `JobApplication`은 `GenerateInterviewReportRequest`를 접수하고 `services.md` §9·§10.4는 S2만 S4에 보낸다고 하지만, S3 책임과 dependency graph/matrix/sequence는 D3가 SQS에 직접 보낸다. 동시에 job row는 S2가 만들고, session/turn/evaluation/report는 “U4/U5 interview domain”이라는 복수 업무 소유자로 묶여 있다. 따라서 owner 검증, idempotency key, job row/SQS 원자성·reconciliation, status/result write 권한을 어느 서비스가 구현할지 결정할 수 없으며 “table마다 정확히 하나의 업무 owner” 완료 조건도 충족하지 못한다. | 보고서 경로를 하나로 확정한다. 권장안은 D3가 완료된 session을 S2의 versioned report-job port로 넘기고 S2가 owner 검증·job/outbox·상태를 단독 소유하며 D3→SQS edge를 제거하는 것이다. D3 직접 발행을 택한다면 U4가 report-job row/outbox를 단독 소유하도록 U2 계약을 축소한다. 어느 안이든 session/turn/evaluation, job-control, report/result를 table·repository·state transition별 단일 owner로 분해하고 모든 method/flow/matrix를 같은 방향으로 수정한다. |
| 2 | Major | `component-dependency.md` §2 graph, §3 matrix, §6.2, §9; `components.md` U2·U3 및 §7; `services.md` §5 | U2↔U3의 compile/application 의존 방향과 workspace membership 소유권이 모순된다. graph와 설명은 U3→U2 identity/membership port만 보이지만 matrix는 U2→U3와 U3→U2를 모두 `App port`로 기록한다. `components.md`는 workspace membership을 U3가 소유한다고 하면서 dependency sequence는 U2 policy가 identity와 membership을 함께 판정한다. 이대로면 두 package가 서로의 application layer를 import하거나 membership repository가 중복된다. | D2 composition root와 domain dependency를 분리해 한 방향을 고정한다. 예를 들어 edge가 JWT를 `Principal`로 정규화하고 U3가 workspace membership repository·authorization을 단독 소유하게 하며, U2 domain은 U3를 import하지 않도록 한다. 반대 선택이면 membership을 U2에 명시적으로 이전한다. graph, matrix, data-owner 표, `WorkspaceMembershipPort` provider와 revocation 흐름을 동일하게 갱신하고 순환 import 정적 검사를 계약화한다. |
| 3 | Critical | `requirements.md` FR-OPS-001·003·004·006, NFR-PERF-003, NFR-REL-001·004, NFR-OPS-002·003, §7 제약 5; `stories.md` US-01, EN-05·EN-06; `team-practices.md` Walking Skeleton·Deployment; `components.md` §2·§10; `decisions.md` ADR-009 | Q3의 단일 공유 환경은 설계 안에서만 우선한다고 선언됐고 상위 필수 계약은 실제로 바뀌지 않았다. ADR-009의 impact 목록도 FR-OPS-004/006, NFR-PERF-003, NFR-REL-001/004, US-01, EN-06처럼 staging·production-like 검증을 직접 요구하는 항목을 빠뜨린다. 따라서 후속 Units/Delivery/NFR/Infrastructure 단계는 “하나의 공유 환경”과 “staging 자동 배포·production-like 승격”이라는 동시에 만족할 수 없는 Must/AC를 소비하게 된다. | 다음 단계 전에 정식 변경 제어로 요구사항·스토리·team practice를 동기화하고, 수정·대체·삭제된 모든 ID/AC의 양방향 추적표를 남긴다. 단일 환경에서도 유지할 대체 계약(합성 데이터, 불변 artifact, 격리된 검증 window 또는 ephemeral test resource, migration rehearsal, smoke, backup/restore, rollback, 인간 승인)을 ID별 pass/fail로 정의한다. “Infrastructure Design 전”이라는 미래 메모만으로는 차단이 해소되지 않는다. |
| 4 | Major | `application-design-questions.md` §4; `decisions.md` ADR-012; `components.md` U8·§10; `component-dependency.md` §10; `team-practices.md` Way of Working·Deployment | Git workflow를 후속 단계에 위임했다고 하지만 현재 소비되는 `team-practices.md`는 여전히 `main` 기반 short-lived branch와 squash merge, 긴급 direct-main을 확정 규칙으로 쓴다. ADR-012가 이를 “입력 후보”라고 부르는 것만으로 상위 practice가 철회되지는 않아 Delivery Planning과 CI Pipeline이 실제 선택권을 갖지 못한다. | 승인된 변경 제어로 active team practice의 고정 Git 문구를 중립화하거나 명시적 supersession을 기록한다. Units Generation에는 unit/contract owner만, Delivery Planning에는 workflow 후보 비교와 선택 gate를, CI Pipeline에는 선택 결과에 따른 branch/ruleset/required checks/merge/CODEOWNERS/queue 구현 완료 조건을 각각 추적 가능한 open decision으로 전달한다. |
| 5 | Major | `services.md` §5 lifecycle·scaling 및 §12; `decisions.md` ADR-004와 POC scorecard | Redis 없는 collaboration을 위해 “S2 초기 1 task”라고 했지만 ECS rolling replacement는 desired count가 1이어도 old/new task가 겹칠 수 있고 ALB가 같은 room의 연결을 양쪽 task로 나눌 수 있다. 그때 chat/presence broadcast와 Yjs in-memory state가 분할된다. 현재 POC는 restart/reconnect/merge를 언급할 뿐 deployment overlap, task placement, split-brain 방지와 fail-closed 배포 설정을 확정하지 않으며, collaboration 때문에 일반 platform API 전체의 확장·가용성도 묶인다. | 무조정 상태에서 동시에 active인 S2 task가 정확히 1개임을 보장하는 ECS deployment 설정과 허용 downtime/rollback 계약을 정하거나, 무중단·수평 실행 전에 room affinity 또는 Redis coordination을 필수 gate로 승격한다. POC에 rolling deploy 중 동시 연결, old/new task 분산, drain, durable ack, presence/chat/Yjs 수렴, rollback을 포함하고 실패 시 U3 별도 deployable/coordination 선택을 자동 재개방하도록 한다. |

### Summary

현재 설계는 목표 기술 선택과 brownfield 위험 제거 방향은 충분히 설명하지만,
핵심 write path와 dependency가 하나로 수렴하지 않았고 최신 사용자 결정이
권위 있는 상위 계약에 반영되지 않았다. 위 다섯 항목을 교차 문서 전체에서
일관되게 해결한 뒤 재검토해야 한다.

## Review

**Reviewer:** aidlc-architecture-reviewer-agent (Codex gpt-5.6-sol fallback)  
**Iteration:** 2  
**Verdict:** NOT-READY  
**Date:** 2026-07-27T05:14:08Z

**Rationale:** Iteration 1의 Finding 1, 3, 4, 5는 닫혔다. 면접 보고서는
D3→D2 report-job port→U2 job/outbox→SQS→D4→D2 execution port로
단일화됐고 U2만 job 상태를 쓴다. Q3는 요구사항·스토리·practice와 active
memory에 실제 반영됐으며, Git workflow도 후속 단계의 열린 결정으로
중립화됐다. Redis 없는 S2는 stop-before-start와 active task 1개를
명시하고 zero-downtime/scale-out을 coordination POC 전 fail-closed한다.
그러나 Finding 2의 workspace membership 단독 소유와 authorization 경계는
`component-methods.md` 안에 반대 계약이 남아 있어 완전히 닫히지 않았다.

### Findings

| # | Severity | Location | Finding | Recommendation |
|---|---|---|---|---|
| 1 | Major | Iteration 1 Finding 2; `components.md` U2·U3와 §7; `component-methods.md` §4.1 lines 181~191 및 §5.1 lines 292~301; `component-dependency.md` §§2~3, §6.2, §9 | 수정된 설계는 U3를 workspace membership의 단독 owner로 두고 U2↔U3 application dependency를 0으로 만든다. 그런데 U2의 `IdentityService.authorize` 설명은 여전히 “workspace membership을 확인한다”고 명시한다. U2가 U3 port를 호출하면 제거한 U2→U3 dependency가 다시 생기고, U3 table을 직접 읽으면 단일 owner/write-read boundary를 우회하며, 별도 membership 판정을 구현하면 정책이 중복된다. JWT verifier도 일부 문서에서는 U2 `IdentityService.resolvePrincipal`, 다른 곳에서는 “U7 Principal verifier/common JWT verifier”로 표현되어 U7이 schema만 소유하는지 runtime verifier까지 제공하는지 구현자가 추측해야 한다. | U2 `IdentityService.authorize`의 책임에서 workspace membership을 제거하고 U2-owned resource/role authorization으로 한정한다. U3 `WorkspaceMembershipPort`만 workspace grant·revocation을 판정하도록 한다. U7은 `Principal` schema/contract만 소유하고, runtime JWT verifier의 정확한 owner(예: D2 bootstrap auth adapter)를 하나로 지정해 composition root가 그 port와 U3 membership repository를 U3에 주입한다고 모든 문서에 동일하게 기록한다. |

### Summary

1차 차단 다섯 건 중 네 건은 구현 가능한 단일 방향으로 해결됐다. 남은
U2/U3 authorization 소유권 문장과 JWT verifier owner를 정리하면
Iteration 1의 마지막 차단도 닫을 수 있다.

## Review

**Reviewer:** aidlc-architecture-reviewer-agent (Codex gpt-5.6-sol fallback)
**Iteration:** 1 (post-Q14 revision)
**Verdict:** NOT-READY
**Date:** 2026-07-27T05:49:28Z

### Findings

| # | Severity | Location | Finding | Recommendation |
|---|---|---|---|---|
| 1 | Critical | `component-methods.md` §6.1 실시간 transport 표와 그 직전 auth-before-accept 문단; `decisions.md` ADR-005 | 설계는 WebSocket upgrade에서 JWT와 session owner를 확인한 뒤에만 `accept`한다고 하지만 첫 client frame인 `session.init`에 access token을 싣고 실패 시 `session.rejected`를 보내도록 동시에 정의한다. 서버는 upgrade를 accept하기 전에는 application frame을 받을 수 없으므로 두 계약을 함께 구현할 수 없다. 구현자가 표를 따르면 인증되지 않은 socket을 먼저 accept하고, 문단을 따르면 브라우저가 어떤 upgrade credential로 인증하는지 추측해야 한다. | 브라우저가 실제로 보낼 수 있는 upgrade credential을 하나로 확정한다. 권장안은 authenticated REST가 발급한 짧은 TTL·single-use·session-bound connect ticket을 `wss` query 또는 허용된 subprotocol/cookie에 싣고 D3가 signature·audience·expiry·nonce·session owner를 검증한 뒤 accept하는 것이다. 실패는 upgrade 단계의 401/403으로 끝내고 `session.init`에서는 token을 제거해 protocol version, connection ID, resume cursor만 받는다. ticket replay·타 session 사용·만료·owner 위조 시험도 계약에 추가한다. |
| 2 | Critical | `requirements.md` FR-IAM-001·FR-CAR-003; `stories.md` US-03 AC2; `component-methods.md` §4.2 `PortfolioApplication`; `components.md` §§5.1·7 | 상위 계약은 명시적으로 게시된 포트폴리오만 익명 조회시키고 private draft·source·asset은 숨기라고 요구하지만 유일한 `get`은 인증된 `RequestContext`와 전체 `PortfolioDocument`를 반환한다. `publish`는 존재해도 public slug 조회 owner, 공개 projection, publication revision, asset allowlist와 unpublish/cache invalidation method가 없다. 이대로는 공개 URL을 구현할 수 없거나 owner 문서를 그대로 익명 노출하는 보안 결함 중 하나를 선택하게 된다. | U2 `portfolio-publishing`이 소유하는 별도 `PublicPortfolioQuery.getPublished(slug, publicationRevision?) -> PublishedPortfolioView`를 정의한다. 인증 없이 허용되는 field·asset projection, unlisted/private/removed의 404 의미, publish/unpublish의 원자적 publication revision, CDN/cache invalidation, enumeration 방지와 source/draft 비노출 계약을 `components.md`, `component-methods.md`, `services.md`, dependency flow에 함께 추가한다. |
| 3 | Major | `component-methods.md` §4.3 `CareerAiStreamEvent.final`·`GeneratedDraft`와 §4.2 save/apply methods; `services.md` §§5 경력 AI 경계·10.4 | 포트폴리오 patch만 `baseRevision`을 명시하고 resume/cover-letter coach와 portfolio draft의 `GeneratedDraft`에는 대상 aggregate ref, base revision, operation/input hash와 만료가 보장되지 않는다. 서비스 흐름은 save 시 optimistic lock을 확인한다고 하지만 어떤 save command가 어떤 draft revision을 소비하는지 public contract가 없어, AI 응답 뒤 사용자가 다른 탭에서 편집한 경우 stale draft가 최신 문서를 덮을 수 있다. | 모든 AI draft에 `draftId`, owner-bound `resourceRef`, `baseRevision`, `operationId`, `inputHash`, `expiresAt`을 필수화하고 resume·cover-letter·portfolio의 apply/save command가 이를 그대로 받아 U2 owner repository에서 compare-and-set하도록 한다. conflict에서는 canonical write 0건과 비교 가능한 draft 보존을 보장하고 stream 중 edit, 중복 final, 만료 draft, 두 탭 save fixture를 명시한다. |
| 4 | Major | `component-methods.md` §4.4 `cancel`·`JobExecutionPort.complete`; `services.md` §§7 delivery semantics·10.5; `decisions.md` ADR-014 | durable generation의 cancel race는 `CANCELLED` 이후 늦은 callback만 거부한다. `CANCEL_REQUESTED`와 worker `complete`가 경쟁할 때 어느 전이가 이기는지, 전체 포트폴리오 auto-save와 job terminal transition이 같은 transaction인지 정의되지 않았다. worker heartbeat 전 complete가 포트폴리오를 쓰고 취소 요청은 성공처럼 보이거나, aggregate는 저장됐지만 job은 취소되는 분할 결과가 가능하다. | U2가 단일 선형화 지점을 소유하도록 `cancel`과 `complete`를 lease/state CAS로 정의한다. `complete`는 `RUNNING`에서만 가능하고 `CANCEL_REQUESTED`면 aggregate mutation 0건으로 거부하며, source-revision 검사·portfolio write·result/terminal state를 같은 transaction에 묶는다. `cancel`은 `CANCEL_ACCEPTED`와 `TOO_LATE_ALREADY_TERMINAL`을 구분한다. cancel/complete 동시성, callback retry와 transaction rollback 시험을 계약화한다. |
| 5 | Major | `components.md` §5.1 채용공고 URL 가져오기; `component-methods.md` §4.2 `confirmImportedDraft`와 §4.4 result union; `services.md` §10.6 | SafeFetch 자체는 DNS·실제 연결 IP·redirect·size·MIME·timeout을 충분히 닫았지만 draft-confirm 경계는 `ConfirmJobPostingDraft`라는 이름만 있고 job/draft owner, immutable result hash, base posting revision, 선택 field set, idempotency와 원자성 계약이 없다. client가 오래되거나 변조한 draft를 보내거나 기존 입력을 덮어써도 문서의 “검토한 빈 필드만 적용”을 강제할 수 없다. | confirm command를 `jobId`, server-held `draftId/resultHash`, target posting ref와 `baseRevision`, 명시적 `acceptedFields`, idempotency key로 구체화한다. U2가 job owner·terminal result·provenance를 다시 읽고 client-supplied extracted value는 신뢰하지 않으며, create 또는 patch를 한 transaction으로 실행하게 한다. stale/replayed/cross-owner/changed-result와 “기존 값 덮어쓰기 미선택” 시험을 추가한다. |
| 6 | Major | `requirements.md` FR-CAR-002·004; `components.md` §5.1 capability 표; `component-methods.md` §4.2 `ResumeDocumentApplication`, `JobPostingApplication` | 최신 보강으로 resume import/target generation, portfolio asset/generation/status/cancel/repository analysis, cover-letter active와 URL-import start/status는 public surface에 도달했다. 그러나 FR-CAR-002의 이력서 PDF 출력 method가 여전히 없고, 채용공고는 `moveFolder`만 있어 §5.1이 보존한다고 한 folder 생성·조회·이름 변경·삭제 owner/contract를 구현할 수 없다. 보강된 start/status wrapper도 같은 U2 `JobApplication`에 위임한다고 명시해 job owner 중복은 피했지만 이 두 capability 공백은 남는다. | 기준선에서 승인된 동작만을 대상으로 resume export와 job-posting folder lifecycle의 typed methods 및 owner·auth·revision·stable errors를 추가한다. 승인되지 않은 folder 동작이라면 method를 발명하지 말고 정확한 기준선 N/A/처분 참조로 FR-CAR-004 범위를 좁힌다. FR-CAR-002~004와 US-03 consumer fixture가 각 method를 양방향 추적하게 한다. |
| 7 | Major | `components.md` §2; `component-methods.md` §1; `services.md` §1; `component-dependency.md` §1; `decisions.md` §1; 기대 경로 `inception/reverse-engineering/architecture.md`, `component-inventory.md` | 다섯 설계 문서는 brownfield `architecture.md`와 `component-inventory.md`를 직접 소비했다고 주장하지만 intent의 reverse-engineering 디렉터리에 두 파일이 존재하지 않는다. Q14의 대표 소스 근거와 W/UI/WEB/AI/RT/CR ID는 따라서 독립 검증할 수 없고, 후속 Units/Functional Design도 canonical brownfield inventory를 소비할 수 없다. | 삭제·이동된 파일이라면 canonical 경로에 복구하거나 모든 소비자와 stage registry를 실제 새 경로로 원자적으로 갱신한다. 각 Q14 capability의 source evidence ID→owner→public method→migration/compatibility projection 추적표를 남기고 upstream-coverage 검사를 통과시킨다. 근거를 복구할 수 없다면 “직접 소비했다”는 주장을 제거하고 baseline 재검증을 차단 조건으로 명시한다. |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Stage-declared validation tools | N/A — application-design stage가 별도 validation tool을 선언하지 않음 | 수동 교차 산출물·상위 계약 심사를 수행했다. |
| Required upstream presence check | FAIL — `reverse-engineering/architecture.md`, `reverse-engineering/component-inventory.md` 없음 | Finding #7을 확인한다. |
| Deployable/unit cross-document check | PASS — D1~D5와 U1~U8의 수·기본 배치가 5개 산출물에서 일치 | 수 자체의 모순은 없으며, 발견사항은 public contract와 runtime 경계에 있다. |

### Summary

Q14 개정과 최신 public-interface 보강은 D2 bounded AI, D3 realtime,
D4 durable job, D5 enrichment의 호출 주체와 IAM·명시적 실패, SafeFetch,
U2 canonical job owner, start/status/cancel 위임, 5개 deployable/8개 unit을
대체로 일관되게 정리했다. 그러나 WebSocket auth-before-accept 계약과
공개 포트폴리오 경계는 현재 형태로 구현할 수 없고, AI draft·cancel·URL
confirm의 동시성/무결성, 남은 resume export/folder public method와
brownfield 근거가 빠져 있으므로 post-Q14 개정본은 구현 준비 상태가 아니다.

## Review

**Reviewer:** aidlc-architecture-reviewer-agent (Codex gpt-5.6-sol fallback)
**Iteration:** 2 (post-Q14 revision)
**Verdict:** READY
**Date:** 2026-07-27T06:01:52Z

### Iteration 1 Finding Resolution

| Previous finding | Status | Evidence |
|---|---|---|
| Critical 1 — WebSocket auth-before-accept 모순 | Resolved | `component-methods.md` §§3·6.1, `services.md` §§6·9·10.3, `component-dependency.md` §§6.3·8·12, `decisions.md` ADR-005가 인증된 HTTPS ticket 발급 → 브라우저가 전송 가능한 subprotocol 또는 redacted `wss` query → upgrade 단계의 signature/audience/expiry/nonce/owner 검증 → 401/403 또는 accept 한 흐름으로 수렴했다. `session.init`에서 access token도 제거됐다. |
| Critical 2 — 익명 공개 포트폴리오 projection 부재 | Resolved | `component-methods.md` §4.2에 인증 owner query와 분리된 `PublicPortfolioQuery`·`PublishedPortfolioView`, public field/asset allowlist, generic 404와 publication revision이 생겼고 `services.md` §10.7, `component-dependency.md` §6.6, `decisions.md` ADR-013이 같은 owner·비노출 흐름을 사용한다. |
| Major 3 — AI draft revision binding 부재 | Resolved | `GeneratedDraft`와 patch는 draft/resource/base revision/operation/input hash/expiry에 결합되고, resume·cover-letter·portfolio typed apply command가 accepted section과 idempotency를 받아 U2 owner repository에서 compare-and-set한다. conflict write 0건과 draft 보존 fixture도 명시됐다. |
| Major 4 — cancel/complete·auto-save 선형화 부재 | Resolved | 실행 중 job은 동일 U2 state CAS로 `cancel`과 `complete`를 직렬화하고, cancel이 먼저면 mutation 0건이다. portfolio write·result·`COMPLETED`는 source revision 검사와 같은 DB transaction에 들어가며 `CANCEL_ACCEPTED`/`TOO_LATE_ALREADY_TERMINAL` 결과가 분리됐다. |
| Major 5 — URL draft-confirm 무결성 부재 | Resolved | `ConfirmJobPostingDraft`가 job/draft/result hash, target/base revision, accepted fields와 idempotency를 갖고 U2의 server-held terminal result를 다시 읽는다. client extracted value를 신뢰하지 않으며 create/patch transaction과 stale/replay/cross-owner fixture가 정의됐다. |
| Major 6 — resume export/folder lifecycle public method 부재 | Resolved | `ResumeDocumentApplication.export`와 job-posting `list/create/rename/deleteFolder`가 추가됐고 Q14 추적표의 public methods와 일치한다. |
| Major 7 — brownfield upstream·Q14 추적 부재 | Resolved | 실제 canonical CodeKB `aidlc/spaces/default/codekb/aws-debut/architecture.md`와 `component-inventory.md`가 존재하고 5개 설계 산출물과 upstream requirements/stories가 같은 경로를 가리킨다. `components.md` §5.2는 Q14 capability별 evidence ID→owner→public method→migration/compatibility를 연결하며 참조 ID가 inventory에 존재한다. |

### Findings

| # | Severity | Location | Finding | Recommendation |
|---|---|---|---|---|
| 1 | Major | `component-methods.md` §4.4 `JobApplication.cancel`·`CancelJobResult` 및 lines 643~707의 queue/state 설명; `services.md` §§5·7 delivery semantics; `decisions.md` ADR-014 | 수정된 CAS는 `RUNNING → CANCEL_REQUESTED`와 terminal-too-late만 정의한다. 그러나 submit 직후 상태는 `QUEUE_PENDING/QUEUE_RETRYING/QUEUED`다. 이때 사용자가 generation을 취소하면 job은 terminal도 RUNNING도 아니어서 `CancelJobResult`의 어느 outcome으로도 구현할 수 없다. outbox relay 또는 이미 전달된 SQS message와 취소가 경쟁하면 취소 후 worker가 claim·실행할 수도 있다. | 상태 머신을 실행 전과 실행 중으로 분리한다. `QUEUE_PENDING/QUEUE_RETRYING` 취소는 같은 transaction에서 outbox를 억제하고 `CANCELLED`, `QUEUED` 취소는 `CANCELLED` tombstone을 기록해 이후 `claim`이 non-executable 결과로 message를 ack하도록 한다. `RUNNING`만 `CANCEL_REQUESTED`, terminal은 too-late로 둔다. cancel↔outbox relay, cancel↔SQS delivery, cancel↔claim 동시성 fixture와 `QUEUE_FAILED`의 terminal mapping도 추가한다. |
| 2 | Major | `component-methods.md` §4.2 `PublicPortfolioQuery`·publish/unpublish 문단; `services.md` §§4·10.7; `component-dependency.md` §6.6; `decisions.md` ADR-013 | DB publication 폐기와 CloudFront/application cache invalidation은 하나의 원자 transaction이 될 수 없는데, 현재는 unpublish 뒤 invalidation을 “요청/기록”한다고만 한다. invalidation timeout·실패·지연 중 이미 cache된 `PublishedPortfolioView`를 edge가 origin 확인 없이 계속 반환하면 unpublish된 source가 공개되어 FR-IAM-001·FR-CAR-003의 published-only 경계를 위반한다. `unpublish(): Result<void>`도 사용자가 즉시 비공개 완료로 이해해도 되는지 표현하지 못한다. | 초기 안전 기본은 public response를 `no-store`로 두거나, active publication을 확인하지 않은 cache hit가 절대 응답되지 않는 fail-closed indirection을 설계한다. caching을 허용하면 DB tombstone과 durable invalidation outbox, retry/관측, 최대 revocation latency, `PENDING_INVALIDATION/PRIVATE_CONFIRMED` receipt를 정의한다. invalidation failure·stale edge·old revision URL·재게시 race fixture를 추가하고 허용 latency를 넘으면 운영 경보와 공개 차단이 먼저 일어나게 한다. |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Stage-declared validation tools | N/A — application-design stage가 별도 validation tool을 선언하지 않음 | 독립 교차 산출물·상위 계약 심사를 수행했다. |
| Canonical CodeKB presence and reference check | PASS — `aidlc/spaces/default/codekb/aws-debut/architecture.md`와 `component-inventory.md` 존재, 5개 설계 산출물·requirements·stories가 canonical 경로를 사용 | Iteration 1 Finding 7이 해소됐다. |
| Q14 evidence trace check | PASS — §5.2의 W/UI/WEB/AI evidence ID가 component inventory에 존재하고 owner·method·migration 열을 모두 가짐 | source→owner→public contract→전환 추적이 후속 단계에서 소비 가능하다. |
| Iteration 1 closure review | PASS — Critical 2건과 Major 5건 모두 현재 5개 산출물에서 교차 해소 | 기존 blocking contradiction은 남지 않았다. |
| Deployable/unit consistency check | PASS — D1~D5와 U1~U8의 수, 실행 배치와 AI owner가 5개 산출물에서 일치 | 새 서비스나 중복 canonical owner가 생기지 않았다. |

### Summary

Iteration 1의 두 Critical과 다섯 Major는 모두 구현 가능한 단일 계약으로
수렴했다. 특히 WebSocket ticket, published-only portfolio, AI draft CAS,
running cancel/complete, server-held URL confirm, 보존 public methods와
canonical CodeKB 추적은 서로 일치한다. 새로 확인한 두 Major는 실행 전
queue 취소와 cache invalidation 실패 의미를 구체화해야 하지만 Critical이
없고 Major가 두 건이므로 reviewer 판정 규칙에 따라 현재 산출물은
`READY`다.
