# AWS Debut 서비스 설계

## 1. 목적과 설계 근거

이 문서는 다섯 배포 단위의 실행 책임, 동기·비동기 통신, lifecycle,
scaling, 장애 격리와 AWS service mapping을 정의한다.

입력은 `requirements.md`, `stories.md`, brownfield CodeKB
`aidlc/spaces/default/codekb/aws-debut/architecture.md`,
`aidlc/spaces/default/codekb/aws-debut/component-inventory.md`,
`team-practices.md`,
`application-design-questions.md`다. `requirements.md`의 측정 가능한
성능·복구·보안 목표와 `stories.md`의 US-01~11/EN-01~07을 유지하면서,
현재 `architecture.md`와 `component-inventory.md`에서 확인한 신원
분절, FastAPI 장시간 작업, workspace shared secret, schema drift와
crawler 운영 공백을 제거한다.

## 2. 서비스 카탈로그

| ID | 서비스 | 실행 형태 | 주 책임 | 상태·확장 단위 |
|---|---|---|---|---|
| S1 | `web` | ECS Fargate Service | Next.js UI/SSR/RSC와 thin adapter | stateless task, HTTP 부하 |
| S2 | `platform-api` | ECS Fargate Service | 일반 업무 REST, 권한, workspace realtime | HTTP + 장기 연결, 초기 1 task |
| S3 | `interview-runtime` | ECS Fargate Service | 면접 HTTP/WebSocket, STT/LLM/TTS | 연결·turn latency, task |
| S4 | `ai-job-worker` | ECS Fargate Service | SQS 장시간 AI·파싱 job | queue depth/age, task |
| S5 | `crawler-task` | ECS one-shot Task | 예약 콘텐츠 수집 batch | schedule/run 단위 |

공통 관리형 의존성은 PostgreSQL, SQS/DLQ, EventBridge Scheduler,
Cognito, Bedrock, Transcribe Streaming, Polly, ECR, CloudWatch,
Secrets Manager와 KMS다. 구체적인 PostgreSQL 제품과 subnet·NAT·ALB
세부 구성은 Infrastructure Design에서 비용·복구 증거로 확정한다.

## 3. 단일 계정 AWS 배치

```mermaid
flowchart TB
    Internet["Internet"]
    CloudFront["CloudFront"]
    ALB["Application Load Balancer"]

    subgraph Account["단일 AWS 계정 · 주 리전 · 하나의 공유 실행 환경"]
        subgraph VPC["VPC"]
            Web["ECS S1 web"]
            Api["ECS S2 platform-api"]
            Interview["ECS S3 interview-runtime"]
            Worker["ECS S4 ai-job-worker"]
            Crawler["ECS S5 crawler-task"]
            DB[("관리형 PostgreSQL")]
        end
        SQS["SQS와 DLQ"]
        Scheduler["EventBridge Scheduler"]
        Cognito["Cognito"]
        Bedrock["Bedrock"]
        Transcribe["Transcribe Streaming"]
        Polly["Polly"]
        ECR["ECR"]
        Observe["CloudWatch와 OTel"]
        Secrets["Secrets Manager와 KMS"]
    end

    Internet --> CloudFront
    CloudFront --> ALB
    ALB --> Web
    ALB --> Api
    ALB --> Interview
    Interview --> Api
    Api --> SQS
    SQS --> Worker
    Worker --> Api
    Scheduler --> Crawler
    Web --> Cognito
    Api --> Cognito
    Interview --> Cognito
    Api --> DB
    Interview --> DB
    Crawler --> DB
    Api --> Bedrock
    Interview --> Bedrock
    Interview --> Transcribe
    Interview --> Polly
    Worker --> Bedrock
    Crawler --> Bedrock
    ECR --> Web
    ECR --> Api
    ECR --> Interview
    ECR --> Worker
    ECR --> Crawler
    Secrets --> Api
    Secrets --> Interview
    Secrets --> Worker
    Secrets --> Crawler
    Web --> Observe
    Api --> Observe
    Interview --> Observe
    Worker --> Observe
    Crawler --> Observe
```

텍스트 대체 설명: 하나의 AWS 계정·주 리전·VPC에 다섯 ECS 실행 단위를
두고 CloudFront/ALB가 세 사용자-facing service를 노출한다. SQS는
worker, EventBridge Scheduler는 crawler task를 실행한다. D3는 D2에
report job을 접수하고 D4는 D2 execution port로 결과를 반환한다. D2, D3, D5는
소유 데이터에 따라 관리형 PostgreSQL을 사용하고 D4는 job 상태를 U2의
private execution port로만 갱신한다. 모든 서비스는 공통 observability를
사용하며 IAM role은 서비스별로 분리한다. S2는 짧은 경력 AI
sync/stream capability에만 Bedrock을 호출한다.

이 설계는 AWS Organizations, Control Tower, 별도 환경 계정과
`dev/staging/production-like` 자원 복제를 만들지 않는다. 최소 prefix,
tag, IaC stack과 서비스 IAM role은 유지한다. 같은 계정 안에서도
공개 edge, application task, database, queue와 secret의 네트워크·권한
경계는 생략하지 않는다.

## 4. S1 `web`

### 책임

- 승인된 62개 route의 Next.js 16 App Router shell과 SSR/RSC
- framework-neutral React feature UI 조립
- Cognito 로그인 시작·callback·session UI adapter
- 기존 browser contract를 목표 REST/realtime contract로 옮기는
  만료 가능한 thin adapter
- loading, empty, error, permission, disconnected, retry 상태 표현

### 비책임

- 신규 업무 규칙과 table 직접 쓰기
- 보고서·URL parsing·AI model 호출
- workspace·interview WebSocket state 소유

### lifecycle·scaling

- stateless container로 시작하고 graceful shutdown 동안 새 HTTP 요청을
  받지 않는다.
- 목표 NFR의 web 100 concurrent session과 p95를 기준으로 CPU,
  memory와 ALB request count에 따라 확장한다.
- server-side cache는 source of truth가 아니며 invalidation 계약 없는
  데이터 cache를 추가하지 않는다.

### failure contract

- S2/S3 timeout은 성공 또는 빈 결과로 바꾸지 않는다.
- route error boundary가 stable code와 correlation ID를 사용자 행동과
  함께 표시한다.
- 브라우저 bundle에 secret, provider credential, database URL을 넣지
  않는다.

## 5. S2 `platform-api`

### 책임

- identity mapping과 resource authorization
- career profile, resume document, cover-letter authoring,
  portfolio publishing, job-application tracking, community, squad,
  notification, content catalog의 modular application service
- 자소서·이력서 coach와 작은 포트폴리오 draft/patch의 bounded
  Bedrock sync/stream adapter
- published-only 포트폴리오의 field-allowlisted 익명 query와
  publish/unpublish cache invalidation
- workspace Socket.IO와 Hocuspocus/Yjs connection
- 비동기 job 접수·outbox·attempt·상태·result·허가된 retry의 단일 소유
- 감사 이벤트와 domain telemetry

### 내부 모듈 경계

```mermaid
flowchart LR
    Edge["HTTP와 realtime adapters"]
    Verifier["D2 bootstrap JWT verifier"]
    Identity["U2 identity mapping"]
    Profile["career-profile"]
    Resume["resume-document"]
    Cover["cover-letter-authoring"]
    Portfolio["portfolio-publishing"]
    JobPosting["job-application-tracking"]
    CareerAI["bounded career-ai adapter"]
    Community["community"]
    Content["content-catalog"]
    Jobs["job-control과 outbox"]
    Collaboration["workspace-collaboration"]
    Repos["owned repositories"]
    DB[("PostgreSQL")]
    Queue["SQS"]
    Bedrock["Bedrock"]

    Edge --> Verifier
    Verifier --> Identity
    Verifier --> Profile
    Verifier --> Resume
    Verifier --> Cover
    Verifier --> Portfolio
    Verifier --> JobPosting
    Verifier --> Community
    Verifier --> Content
    Verifier --> Jobs
    Verifier --> Collaboration
    Profile --> Repos
    Resume --> Repos
    Cover --> Repos
    Portfolio --> Repos
    JobPosting --> Repos
    Resume --> CareerAI
    Cover --> CareerAI
    Portfolio --> CareerAI
    CareerAI --> Bedrock
    Community --> Repos
    Content --> Repos
    Jobs --> Repos
    Collaboration --> Repos
    Repos --> DB
    Jobs --> Queue
```

텍스트 대체 설명: D2 composition root는 U7의
`PrincipalVerifierPort` schema를 구현한 단 하나의
`D2BootstrapJwtVerifier`로 principal을 정규화한 뒤 HTTP 요청은 각 U2
module, realtime 요청은 U3 collaboration에 전달한다. U7은 runtime
verifier를 실행하지 않는다. U2는 자기 resource/role만 판정하고 U3는
workspace membership grant·revocation을 직접 판정하며 U2 module을
import하지 않는다. 모듈은 owner repository만 사용하며 job-control은
job·outbox·상태·result를 기록하고 outbox relay가 SQS command를 보낸다.
`career-ai`는 D2 안의 application adapter지만 owner table을 쓰지 않으며
짧은 sync/stream capability에만 Bedrock을 호출한다.

### 경력 AI 실행 경계

| capability | S2 실행 방식 | persistence |
|---|---|---|
| 자소서 문항 direction/draft/refine | versioned SSE/NDJSON stream | 사용자 confirm/save 전 없음 |
| 이력서 coach | versioned text stream | 사용자 save 전 없음 |
| 포트폴리오 section/caption draft | bounded sync | draft만 반환 |
| 포트폴리오 AI edit | bounded sync patch | base revision 확인 뒤 별도 command로 적용 |

- 첫 byte 전 network/429/승인된 5xx만 제한 retry한다. 첫 token 이후에는
  투명 재시도하지 않고 typed `error` event로 종료한다.
- `provider`, `model`, `promptVersion`, `schemaVersion`, `inputHash`,
  latency, usage와 fallback reason을 correlation trace에 남긴다.
- timeout·동시성·token budget은 일반 API와 별도 bulkhead로 제한한다.
- URL fetch, 전체 포트폴리오/showcase, resume import·맞춤 전체 생성,
  repository 분석과 interview report는 이 경계에서 실행하지 않는다.

### lifecycle·scaling

- HTTP server가 readiness를 통과한 뒤 traffic을 받는다.
- 종료 시 HTTP drain, 신규 realtime handshake 차단, connection에
  reconnect 안내, durable update flush 순으로 처리한다.
- Redis 없는 초기 Hocuspocus POC 기간에는 S2를 1 task로 실행한다.
  ECS rolling controller는 `desiredCount=1`,
  `minimumHealthyPercent=0`, `maximumPercent=100`으로 old task를 완전히
  drain·deregister·stop한 뒤 new task를 시작한다. blue/green·canary와
  old/new overlap은 금지하며 짧은 계획 중단과 client reconnect를
  명시적으로 수용한다.
- pre-deployment drain은 신규 handshake 차단 → reconnect 안내 →
  durable update flush → ALB deregistration → old task 종료 순서다.
  rollback도 new task를 먼저 완전히 종료한 뒤 이전 digest를 시작해
  active S2 task가 동시에 둘이 되지 않게 한다.
- `desiredCount>1`, 무중단 rolling update 또는 일반 API 독립 수평 확장은
  room affinity/Redis coordination 또는 U3 별도 deployable POC를 먼저
  통과해야 한다. coordination 없이 scale-out하는 구성은 fail-closed한다.
- 다음 중 하나가 측정되면 multi-task coordination 설계를 재개방한다:
  20개 연결 목표 초과 추세, 단일 task CPU/memory 임계 지속,
  계획 중단을 포함한 deploy drain이 99.5% SLI를 위반,
  single-task 장애가 복구 목표를 위반.
- 재개방 시 ElastiCache/Redis adapter, room affinity 또는 collaboration
  별도 deployable을 동일 POC로 비교한다. 이를 미리 기본 도입하지 않는다.

### 데이터와 consistency

- module별 table ownership을 지킨다.
- 동기 요청 안에서 필요한 동일 DB transaction만 strong consistency를
  사용한다.
- job 접수는 같은 DB transaction에서 job row와 outbox를 기록한다.
  durable commit 뒤 `JobAccepted`를 반환하되 `QUEUE_PENDING`을 명시하고,
  outbox relay가 SQS 전송 뒤 `QUEUED`로 전이한다.
- relay 실패는 `QUEUE_RETRYING`, 한도 소진은 `QUEUE_FAILED`로 남긴다.
  reconciliation은 같은 message/idempotency key로 안전하게 재전송한다.
- D4는 U2 private `JobExecutionPort`를 통해서만 claim/progress/complete/
  fail을 수행하며 job table 직접 write 권한이 없다.
- 이력서·자소서·포트폴리오 AI 출력은 사용자 명시 save 전 generated
  draft다. 모든 draft는 owner-bound resource, base revision, input hash,
  expiry를 가지며 apply command가 compare-and-set한다. 전체 포트폴리오
  생성의 기존 auto-save UX만 source revision이 일치할 때 U2가 portfolio
  write·job result·terminal state를 같은 transaction으로 commit하고,
  충돌·취소 경쟁 시 aggregate write 없이 결과를 보관한다.

## 6. S3 `interview-runtime`

### 책임

- 면접 준비·시작·종료의 제한된 HTTP API
- 인증된 HTTPS에서 짧은 TTL·single-use·session-bound connection ticket
  발급
- WebSocket upgrade 시 ticket signature·audience·expiry·nonce replay와
  session ownership 검증 후 accept
- audio frame validation, backpressure, STT partial/final 처리
- Bedrock 질문·꼬리질문·실시간 평가 adapter
- Polly TTS streaming adapter
- confirmed turn checkpoint, disconnect cleanup와 resume
- 완료된 면접의 actor·session·sequence를 U2 `job-control`의 versioned
  report-job port로 전달

### 실시간 orchestration

```mermaid
stateDiagram-v2
    [*] --> Authenticating
    Authenticating --> Ready: token과 ownership 승인
    Authenticating --> Rejected: 검증 실패
    Ready --> Listening: 면접 시작
    Listening --> Transcribing: audio frame
    Transcribing --> Thinking: final transcript
    Thinking --> Speaking: model result
    Speaking --> Listening: TTS 완료와 checkpoint
    Listening --> Degraded: provider 실패
    Transcribing --> Degraded: STT 실패
    Thinking --> Degraded: Bedrock 실패
    Speaking --> Degraded: TTS 실패
    Degraded --> Listening: 안전한 text/retry
    Degraded --> Suspended: 나중에 이어하기
    Listening --> Suspended: disconnect
    Suspended --> Listening: 재인증과 resume
    Listening --> Completed: 종료
    Completed --> [*]
    Rejected --> [*]
```

텍스트 대체 설명: 인증과 소유권 확인 후 listening, transcribing,
thinking, speaking 상태를 반복한다. 공급자 실패는 명시적 degraded
상태로 가며 안전한 text/retry/resume만 허용한다. disconnect checkpoint는
재인증 후 복구한다.

audio frame·STT partial·TTS chunk·heartbeat는 명시적 async state machine이
처리한다. LangGraph는 interview plan과 중단·재개 가능한 고수준 단계에만
사용하며 Postgres checkpoint를 사용한다.

### lifecycle·scaling

- ALB WebSocket 지원과 충분한 idle timeout을 사용하되 application
  heartbeat와 최대 session 시간을 별도로 제한한다.
- 연결별 bounded queue와 byte/frame limit로 한 사용자의 memory 고갈을
  막는다.
- task 종료 전 신규 connection을 거부하고 active connection에 resume
  token·last confirmed sequence를 전달한 뒤 drain한다.
- confirmed turn은 PostgreSQL에 저장하여 재연결이 다른 task에 도착해도
  복구한다.
- 초기 Redis는 없다. 동시에 두 연결이 같은 session을 수정하는 문제가
  POC에서 입증되면 lease/coordination 저장소를 추가한다.

### provider 선택

- 텍스트 AI는 Bedrock Converse/streaming adapter를 목표로 한다.
- 한국어 STT는 Transcribe Streaming, TTS는 Polly를 같은 합성 scenario로
  POC한다.
- model ID, voice ID, region과 timeout은 adapter config에만 둔다.
- 한국어 품질·지연·비용 hard gate에 실패한 capability는 기존 provider
  adapter를 임시 유지하고 실패 근거와 재검토 시점을 기록한다.
- Nova Sonic처럼 한국어 지원이 확인되지 않은 speech-to-speech 후보를
  한국어 primary path로 가정하지 않는다.

## 7. S4 `ai-job-worker`

### 책임

- interview report 생성과 재처리
- job posting URL 구조화
- public repository 분석
- resume 정규화·분석
- target posting 기반 맞춤 이력서 전체 생성
- 포트폴리오·showcase 전체 생성, 진행·취소·새로고침 복구
- LangGraph가 이점을 주는 checkpointed high-level workflow
- U2 소유 상태 계약을 따르는 execution idempotency, retry, DLQ와
  partial result 계산

### lifecycle·scaling

- SQS long polling을 사용하고 task마다 제한된 동시 job 수를 둔다.
- queue depth, oldest-message age, job duration과 provider throttling을
  함께 사용해 확장한다.
- SIGTERM 시 새 message 수신을 멈추고 visibility timeout 안에서 현재
  checkpoint를 완료하거나 message를 다시 보이게 한다.
- API process의 daemon thread나 fire-and-forget background task는
  사용하지 않는다.
- process-local generation registry를 상태 권한으로 사용하지 않는다.
- job-control table과 result는 U2가 소유한다. S4는 service-authenticated
  private `JobExecutionPort`로 lease와 상태를 전이하고 직접 DB write를
  하지 않는다.

### delivery semantics

1. 일반 job은 S2가 owner·input·idempotency를 검증한다. 면접 보고서는
   S3가 actor·session owner·completion sequence를 검증한 뒤
   service+actor context로 S2 report-job port를 호출한다.
2. S2가 같은 transaction에 job과 outbox를 기록하고 `QUEUE_PENDING`을
   반환한다.
3. S2 outbox relay가 versioned command를 SQS에 보내고 `QUEUED`로
   전이한다.
4. S4가 U2 private execution port에서 job lease를 원자적으로 획득한다.
5. 이미 완료된 idempotency key면 U2가 저장 결과를 반환하고 side effect를
   반복하지 않는다.
6. S4가 progress/result/error를 U2 execution port에 반환한다.
7. network reset, provider 429와 승인된 5xx만 job type별 제한 backoff로
   재시도한다. auth·owner·SSRF·schema/contract 오류는 재시도하지 않고,
   한도 초과나 non-retryable failure는 DLQ와 U2 terminal failure로
   보낸다.
8. 운영자 retry는 S2 authorization, 새 감사 이벤트와 causation ID를
   사용한다.
9. 사용자 취소는 S2가 `CANCEL_REQUESTED`로 기록하고 S4가 heartbeat에서
   중단한다. terminal `CANCELLED` 뒤 늦은 complete callback은 거부한다.

### safe fetch

- job posting은 승인된 채용 도메인 allowlist만 직접 fetch한다.
- public repository는 가능한 한 GitHub 공식 API adapter를 사용한다.
- 모든 redirect와 실제 연결 IP를 검증하고 private, loopback, link-local,
  metadata endpoint를 차단한다.
- response size, MIME, timeout과 parser budget을 제한한다.
- 차단·timeout·parse failure를 정상 빈 결과로 저장하지 않는다.
- 요청 URL, 최종 URL, redirect chain, content hash, byte size, MIME,
  fetch 시각과 parser ID를 provenance로 반환한다.

## 8. S5 `crawler-task`

### 책임

- EventBridge Scheduler의 기본 일일 실행
- 승인된 RSS·공개 웹 source 수집
- canonical normalization, content hash deduplication, provenance
- 선택적 Bedrock 분류·요약
- source별 성공·중복·실패·격리·freshness 결과

### lifecycle·scaling

- invocation마다 종료되는 one-shot Fargate Task다.
- 동일 schedule window와 source의 중복 실행을 run lease로 막는다.
- source adapter별 제한 병렬성을 사용해 quota와 robots/terms를 지킨다.
- 부분 source 실패가 전체 batch 성공을 위장하지 않도록 per-source
  상태와 overall `PARTIAL_FAILED`를 기록한다.
- backfill은 운영자 권한, 날짜 범위, dry-run/estimate와 감사 이벤트를
  요구한다.

S4와 Python library를 재사용하지만 별도 IAM role과 command, schedule,
run table, resource limit을 가진다. crawler 장애가 사용자 job queue나
실시간 면접 자원을 소진하지 않는다.

## 9. 통신 계약

| 발신 | 수신 | 방식 | 용도 | timeout·재시도 |
|---|---|---|---|---|
| Browser | S1 | HTTPS | page/RSC/static asset | browser 정책, UI 명시 오류 |
| S1/Browser | S2 | REST/OpenAPI | 일반 업무 query/command | bounded timeout, 안전한 query만 제한 retry |
| Browser | S2 | SSE/NDJSON | 자소서·이력서 coach stream과 job progress adapter | ordered event, reconnect cursor, token 뒤 no-retry |
| Browser | S2 | Socket.IO/Yjs | workspace realtime | heartbeat, reconnect, sequence |
| S1/Browser | S3 | REST/OpenAPI | 면접 준비·session 상태 | bounded timeout, idempotent query만 retry |
| Browser | S3 | HTTPS | 면접 one-time connection ticket 발급 | user JWT·session owner·rate limit |
| Browser | S3 | WebSocket | ticket-authenticated audio/text turn | upgrade 401/403, app heartbeat, backpressure, resume |
| S2 | Bedrock | AWS API | 자소서/이력서 coach, 작은 portfolio draft/patch | first-byte 전만 제한 retry, token 이후 typed error |
| S3 | S2 | private REST/OpenAPI | 완료 session의 report job 접수 | service+actor auth, idempotency, bounded retry |
| S2 | S4 | SQS command | report/URL/repository/resume normalize·target generate/portfolio·showcase job | at-least-once, lease, DLQ |
| S4 | S2 | private REST/OpenAPI | job claim/progress/complete/fail | worker auth, lease, idempotent retry |
| Scheduler | S5 | ECS RunTask | daily/backfill crawler | invocation retry와 run lease |
| S2/S3/S4/S5 | Bedrock | AWS API | bounded career AI/realtime interview/durable job/enrichment | capability별 IAM·timeout·budget·fallback gate |
| S3 | Transcribe/Polly | streaming API | Korean STT/TTS | realtime deadline, degraded state |
| S2/S3/S5 | PostgreSQL | TLS DB protocol | owned durable state | transaction retry는 명시 정책만 |

gRPC, event-first 전면 전환, Step Functions와 Redis는 기본값이 아니다.
Step Functions는 여러 AWS service 사이의 장시간 보상·human wait가 실제
요구로 입증될 때만 재평가한다. EventBridge는 schedule과 느슨한 통지에
제한하고 critical command는 SQS를 사용한다.

## 10. 주요 서비스 흐름

### 10.1 로그인·프로필 walking skeleton

```mermaid
sequenceDiagram
    actor User
    participant Web as S1 web
    participant Cognito
    participant API as S2 platform-api
    participant DB as PostgreSQL
    participant O11y as Observability

    User->>Web: 로그인 시작
    Web->>Cognito: OIDC authorization
    Cognito-->>Web: authorization code
    Web->>Cognito: code exchange
    User->>API: profile 요청과 access token
    API->>API: JWT와 owner 검증
    API->>DB: owned repository query
    DB-->>API: profile
    API-->>User: versioned response
    API->>O11y: correlation trace와 metric
```

텍스트 대체 설명: Next.js가 Cognito 로그인을 시작하고, 사용자는 access
token으로 platform API 프로필을 요청한다. API가 JWT·owner를 검증한 뒤
owned repository를 조회하고 correlation telemetry를 남긴다.

### 10.2 workspace 변경

1. D2 composition root의 유일한 runtime verifier인
   `D2BootstrapJwtVerifier`가 JWT를 검증하고 U7 schema의 `Principal`로
   변환한다.
2. U3가 단독 소유한 workspace membership repository를 확인한 뒤에만
   room에 참가시킨다. U2 domain module을 호출하거나 import하지 않는다.
3. presence는 memory의 TTL state, document update는 durable repository로
   분리한다.
4. durable write가 완료된 sequence만 client에 confirmed ack한다.
5. disconnect/restart 후 마지막 confirmed sequence와 Yjs state vector로
   재동기화한다.

### 10.3 AI 면접 turn

1. S3가 authenticated HTTPS에서 session owner를 검증하고 짧은 TTL의
   single-use connection ticket을 발급한다.
2. S3가 WebSocket upgrade에서 ticket signature·audience·expiry·nonce와
   owner를 검증한 뒤에만 accept한다.
3. bounded audio frame을 Transcribe Streaming으로 보낸다.
4. final transcript만 confirmed turn candidate가 된다.
5. Bedrock adapter가 질문·꼬리질문·평가를 생성한다.
6. Polly adapter가 승인된 text를 음성으로 streaming한다.
7. turn과 sequence를 DB에 checkpoint한 뒤 confirmed event를 보낸다.
8. 공급자 실패 시 현재 checkpoint를 보존하고 text/retry/resume 중
   검증된 행동만 노출한다.

### 10.4 자소서·이력서 coach와 포트폴리오 작은 편집

1. S2가 사용자와 대상 resume·cover-letter·portfolio의 owner와 revision을
   확인한다.
2. S2 `career-ai` adapter가 capability별 Bedrock model·prompt·budget으로
   bounded sync 또는 versioned stream을 실행한다.
3. stream은 `started → state/delta → final|error`의 sequence를 지키고 첫
   token 이후 자동 재시도하지 않는다.
4. 결과는 draft ID, resource ref, base revision, input hash, expiry와
   provider metadata가 있는 generated draft/patch다.
5. 사용자가 별도 save/apply command를 실행할 때만 U2 owner repository가
   draft owner·expiry·input hash와 optimistic revision을 확인하고
   compare-and-set으로 canonical document를 바꾼다. conflict에서는
   canonical write 없이 draft를 보존한다.

### 10.5 보고서·경력 장시간 생성

1. URL·repository·resume normalize·target resume·portfolio/showcase
   generation은 S2가 사용자·source owner와 input snapshot을 검증한다.
   면접 report는 S3가 session owner와 completion sequence를 검증하고
   S2 private port로 요청한다.
2. S2가 job+outbox를 같은 transaction에 기록하고 outbox relay가 SQS
   command를 보낸다.
3. S4가 S2 execution port에서 lease를 얻고 report graph, safe ingestion
   또는 generation workflow를 실행하며 heartbeat와 progress를 갱신한다.
4. S4가 progress·partial·failure·complete를 S2 execution port에 보내고
   S2가 단독 저장한다.
5. UI는 S2에서 bounded polling 또는 SSE adapter로 상태·result를 조회한다.
6. 실패 retry는 S2가 사용자 권한·retryable 상태·한도를 확인한다.

전체 포트폴리오의 결과 commit은 job 시작 시 source revision이 현재와
같고 job state가 `RUNNING`일 때만 S2가 수행한다. source revision 확인,
portfolio write, job result와 terminal `COMPLETED`를 같은 DB transaction에
묶는다. `CANCEL_REQUESTED`와 complete는 동일 job state CAS로 직렬화하고
취소가 먼저면 aggregate mutation 0건이다. 사용자가 생성 중 편집했다면
결과를 잃지 않고 `CONFLICT_VERSION_MISMATCH`로 끝나며 UI가 비교·재적용
행동을 제공한다.

### 10.6 채용공고 URL 가져오기

1. 로그인한 사용자가 URL을 제출하면 S2가 rate limit, scheme과 입력을
   검증하고 durable import job을 만든다.
2. S4/U6가 allowlist policy, DNS/IP·redirect·MIME·크기·timeout을 검사하고
   HTML/JSON-LD를 구조화한다.
3. 실패는 `INGESTION_*` 또는 `DEPENDENCY_*` terminal/retry 상태로
   노출하며 placeholder 공고를 성공으로 반환하지 않는다.
4. 결과는 server-held draft ID, immutable result hash, provenance·warning·
   빈 필드가 있는 `JobPostingDraft`다.
5. UI는 `jobId`, draft/result hash, target/base revision과 accepted field만
   confirm한다. S2가 terminal result와 owner를 다시 읽고 client가 보낸
   extracted value는 신뢰하지 않는다.
6. S2는 create 또는 patch를 한 transaction으로 실행하며 기존 값은
   명시적으로 선택된 field가 아니면 덮지 않는다. stale/replay/cross-owner/
   changed-result는 stable conflict/access error로 거부한다.

### 10.7 공개 포트폴리오 조회

1. 공개 URL은 slug와 optional publication revision만 S2
   `PublicPortfolioQuery`에 보낸다.
2. U2 `portfolio-publishing`이 현재 published revision과 field/asset
   allowlist로 만들어진 `PublishedPortfolioView`만 반환한다.
3. draft, private, unlisted, removed와 없는 slug는 같은 404를 반환하고
   source snapshot·owner-only field·비공개 asset URL을 노출하지 않는다.
4. publish는 public projection을 document revision에 원자적으로 고정하고,
   unpublish는 publication 폐기 뒤 CloudFront/application cache tag
   invalidation을 기록한다.

### 10.8 예약 crawler

1. Scheduler가 source set과 run window로 S5 task를 시작한다.
2. S5가 run lease를 얻고 source별 fetch·normalize·dedup을 실행한다.
3. optional Bedrock enrichment가 실패해도 canonical source를 보존한다.
4. source별 freshness·count·failure·quarantine을 기록하고 종료한다.

## 11. 관측·복구·비용 책임

모든 서비스는 OpenTelemetry trace context, structured log, metric과
correlation ID를 사용한다.

| 서비스 | 핵심 SLI·지표 | 경보 예 |
|---|---|---|
| S1 | route latency, render error, Core Web Vitals | 보호 route 오류율 |
| S2 | API p95/5xx, auth deny, career AI first-token/stream error·cost, active workspace connection, durable ack latency | 5xx·DB pool·career AI throttle·realtime reconnect 급증 |
| S3 | active session, STT/LLM/TTS latency, frame drop, resume success | provider timeout·backpressure·resume 실패 |
| S4 | queue depth/age, job duration, retry/DLQ, provider cost | oldest age·DLQ 증가 |
| S5 | last success, source freshness, item/dedup/failure/quarantine | 일정 미실행·source stale |

- 배포물은 commit, image digest, SBOM과 연결한다.
- DB backup/restore, migration compensation, service rollback을 합성 데이터로
  연습한다.
- RTO 4시간, RPO 24시간과 보호 여정 99.5% 목표는 공유 환경에서도
  측정한다.
- resource tag는 project, service, owner, purpose와 cost-center를 최소로
  사용한다. 환경 tag는 `shared` 한 값만 가진다.
- service별 task right-sizing, noncritical schedule과 budget alert를
  Infrastructure/NFR Design에서 수치화한다.

## 12. 서비스 채택·재개방 게이트

| 결정 | 채택 조건 | 재개방 조건 |
|---|---|---|
| ECS Fargate | 5개 실행 단위의 health/drain/rollback과 비용 검증 | 제약·비용이 측정 목표를 위반 |
| S2 내 협업 | auth·durability·reconnect·restart·20 connections와 stop-before-start deploy POC | zero-downtime·desiredCount>1·multi-task coordination 또는 isolation 필요 |
| S3 FastAPI | Korean realtime latency·backpressure·resume 통과 | LiveKit/media plane이 명확히 우수 |
| Bedrock-first | 한국어 text 품질·latency·cost hard gate 통과 | capability별 gate 실패 |
| Transcribe/Polly | 한국어 STT/TTS scorecard 통과 | 기존 adapter가 승인 기준에서 우수 |
| 관리형 PostgreSQL | migration·backup·restore·비용 통과 | product 선택 비교에서 다른 PostgreSQL variant 우수 |
| 단일 공유 환경 | 사용자 최신 Q3와 비용·단순성 목적 | 실제 사용자·운영 위험이 환경 분리를 요구 |

## 13. 완료 조건

- 다섯 서비스의 책임·비책임·확장·종료·복구가 구분된다.
- 모든 sync/async 경계에 version, auth, timeout, retry, idempotency와
  stable error가 있다.
- 자소서·이력서·포트폴리오·채용공고 URL의 기존 UI 결과가 S2 bounded
  AI 또는 S4 durable job 중 하나에 명시적으로 연결되고 draft/save 경계가
  정의된다.
- 면접 connection ticket, published-only portfolio projection, draft
  compare-and-set, job cancel/complete CAS와 URL confirm integrity가
  구현 가능한 transaction/transport 계약으로 정의된다.
- 면접 report는 D3→D2 report-job port→U2 outbox→SQS→D4→D2 execution
  port 한 경로만 사용하고 U2만 job/outbox/status/result를 저장한다.
- coordination 없는 S2는 stop-before-start로 active task 1개를
  보장하고, zero-downtime/scale-out은 coordination POC 전 fail-closed한다.
- `architecture.md`의 직접 client ID 신뢰와 shared-secret persistence가
  목표 서비스 흐름에 남지 않는다.
- `component-inventory.md`의 missing scheduler/test/runtime DDL과 daemon
  job이 target service로 대체되거나 제거 조건을 가진다.
- `team-practices.md`의 품질·보안 증거는 공유 환경 결정과 별개로 유지한다.
- Git branch, PR, merge와 promotion 방식은 이 문서가 확정하지 않는다.
