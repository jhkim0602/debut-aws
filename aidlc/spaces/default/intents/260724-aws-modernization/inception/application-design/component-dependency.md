# AWS Debut 컴포넌트 의존성 설계

## 1. 목적과 입력

이 문서는 `components.md`의 개발 유닛과 `services.md`의 배포 단위 사이
의존 방향, 통신 방식, 데이터 흐름, 공유 자원과 금지 의존성을 정의한다.

근거는 `requirements.md`, `stories.md`, brownfield CodeKB
`aidlc/spaces/default/codekb/aws-debut/architecture.md`,
`aidlc/spaces/default/codekb/aws-debut/component-inventory.md`,
`team-practices.md`,
`application-design-questions.md`다. 현재 `architecture.md`와
`component-inventory.md`의 순환 호출·공유 DB·follower schema·공급자
직접 결합은 목표 의존성으로 승격하지 않는다.

## 2. 개발 유닛 의존성 그래프

```mermaid
flowchart LR
    U1["U1 web-shell"]
    U2["U2 platform-domains"]
    U3["U3 workspace-collaboration"]
    U4["U4 interview-runtime"]
    U5["U5 ai-jobs"]
    U6["U6 content-ingestion"]
    U7["U7 data-contracts"]
    U8["U8 delivery-platform"]

    U1 -->|generated client와 port| U7
    U2 -->|schema와 generated type| U7
    U3 -->|realtime와 DB contract| U7
    U4 -->|HTTP/WS/DB/message contract| U7
    U5 -->|message와 execution port contract| U7
    U6 -->|canonical content contract| U7
    U8 -->|artifact와 environment contract| U7

    U1 -.->|REST 소비| U2
    U1 -.->|realtime contract 소비| U3
    U1 -.->|REST와 WebSocket 소비| U4
    U4 -.->|report-job port| U2
    U2 -.->|SQS command| U5
    U5 -.->|execution port| U2
    U5 -->|library| U6
    U8 -.->|build와 deploy| U1
    U8 -.->|build와 deploy| U2
    U8 -.->|build와 deploy| U4
    U8 -.->|build와 deploy| U5
    U8 -.->|build와 deploy| U6
```

텍스트 대체 설명: U7 data-contracts는 실행 runtime이 아니라 모든 유닛이
소비하는 canonical 계약 권한이다. U1은 U2와 U4의 네트워크 계약만
소비한다. U3는 D2 안에서 실행하지만 U2 application module을 import하지
않고 U7의 `Principal`·`PrincipalVerifierPort` schema, D2 bootstrap의
runtime verifier와 자기 membership repository를 사용한다. U7은 runtime
verifier가 아니다. U4는 report-job port로 U2에 제출하고, U2는 SQS로
U5에 command를 보내며 U5는 execution port로 U2에 결과를 반환하고 U6
library를 재사용한다. 이 세 edge는 generated network client이며 compile
cycle이 아니다. U8은 각 유닛을 build/deploy하지만 업무 코드의 dependency가
되지 않는다.

실선은 compile/library dependency, 점선은 runtime/network 또는
delivery dependency다.

## 3. 개발 유닛 의존성 행렬

행은 소비자, 열은 provider다.

| Consumer \ Provider | U1 | U2 | U3 | U4 | U5 | U6 | U7 | U8 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| U1 `web-shell` | — | REST | RT port | REST/WS | — | — | Generated | Build input |
| U2 `platform-domains` | — | module port | — | Contract only | SQS | — | Schema/types | Build input |
| U3 `workspace-collaboration` | — | — | — | — | — | — | Schema/types | Build input |
| U4 `interview-runtime` | — | report-job port | — | — | — | — | Schema/types | Build input |
| U5 `ai-jobs` | — | execution port | — | Contract only | — | Library | Schema/types | Build input |
| U6 `content-ingestion` | — | — | — | — | — | — | Schema/types | Build input |
| U7 `data-contracts` | — | — | — | — | — | — | — | Validation tool |
| U8 `delivery-platform` | Artifact | Artifact | Artifact | Artifact | Artifact | Artifact | Artifact | — |

`Contract only`, `report-job port`, `execution port`는 상대 유닛의
구현을 import한다는 뜻이 아니다. U7이 소유한 language-neutral schema와
generated client를 사용한다. D2 composition root는 U2와 U3를 조립하지만
두 application package 사이 compile edge를 만들지 않는다.

## 4. 배포 단위 의존성

```mermaid
flowchart TB
    Browser["Browser"]
    D1["D1 web"]
    D2["D2 platform-api"]
    D3["D3 interview-runtime"]
    D4["D4 ai-job-worker"]
    D5["D5 crawler-task"]
    Cognito["Cognito"]
    Queue["SQS와 DLQ"]
    Scheduler["EventBridge Scheduler"]
    DB[("PostgreSQL")]
    Bedrock["Bedrock"]
    Speech["Transcribe와 Polly"]
    Sources["승인 source와 GitHub API"]
    O11y["CloudWatch와 OTel"]

    Browser --> D1
    Browser --> D2
    Browser --> D3
    D1 --> D2
    D1 --> D3
    D1 --> Cognito
    D2 --> Cognito
    D3 --> Cognito
    D3 --> D2
    D2 --> Queue
    Queue --> D4
    D4 --> D2
    Scheduler --> D5
    D2 --> DB
    D3 --> DB
    D5 --> DB
    D2 --> Bedrock
    D3 --> Bedrock
    D3 --> Speech
    D4 --> Bedrock
    D4 --> Sources
    D5 --> Bedrock
    D5 --> Sources
    D1 --> O11y
    D2 --> O11y
    D3 --> O11y
    D4 --> O11y
    D5 --> O11y
```

텍스트 대체 설명: 브라우저는 D1, D2, D3에 접근한다. D1은 D2/D3의
versioned API를 소비한다. D3는 완료된 면접 보고서를 D2 report-job
port에 요청하고 D2만 outbox를 통해 SQS command를 만든다. D4는 command를
소비한 뒤 D2 private execution port로 상태·result를 반환한다. D5는
Scheduler가 직접 시작한다. D2, D3, D5는 owner repository로 같은
PostgreSQL cluster를 사용한다. D2는 bounded career AI, D3는 실시간
면접, D4는 durable AI job, D5는 crawler enrichment로 Bedrock을 호출하고
D4/D5만 승인된 외부 source adapter를 사용한다.

## 5. 배포 통신 행렬

| From | To | Pattern | Contract owner | 신원 | 전달 의미 |
|---|---|---|---|---|---|
| Browser | D1 | HTTPS | U1/U7 | Cognito session | request/response |
| Browser/D1 | D2 | REST/OpenAPI + SSE/NDJSON | U2/U7 | user JWT | bounded sync·career stream·job progress |
| Browser | D2 | Socket.IO/Yjs | U3/U7 | user JWT + membership | ordered per connection, reconnect |
| Browser/D1 | D3 | REST/OpenAPI | U4/U7 | user JWT + owner | bounded sync |
| Browser | D3 | WebSocket | U4/U7 | user JWT + session owner | sequenced, resumable |
| D3 | D2 | private REST/OpenAPI | U2/U7 | service principal + actor | report job durable acceptance |
| D2 | D4 | SQS command | U2/U7 | task IAM + actor subject | at-least-once, idempotent |
| D4 | D2 | private REST/OpenAPI | U2/U7 | worker service principal | lease/state/result idempotent callback |
| Scheduler | D5 | `RunTask` | U8/U7 | scheduler IAM | scheduled invocation |
| D2/D3/D5 | DB | TLS DB protocol | U7 + domain owner | task DB identity | transaction/owned write |
| D2~D5 | AWS AI | AWS SDK/API | capability별 provider adapter | task IAM | D2 bounded stream/sync, D3 realtime, D4 durable, D5 enrichment |
| D4/D5 | external source | HTTPS/API | U6 | least-privilege token if needed | safe fetch, provenance |

## 6. 데이터 흐름

### 6.1 일반 업무

```mermaid
sequenceDiagram
    participant UI as U1 web-shell
    participant API as U2 platform-domains
    participant Auth as identity policy
    participant Repo as owner repository
    participant DB as PostgreSQL

    UI->>API: versioned query 또는 command
    API->>Auth: principal과 resource authorization
    Auth-->>API: grant 또는 stable deny
    API->>Repo: typed application request
    Repo->>DB: owner table transaction
    DB-->>Repo: persisted result
    Repo-->>API: domain result
    API-->>UI: typed response 또는 error envelope
```

텍스트 대체 설명: UI는 versioned API만 사용한다. API는 신원과 자원을
검증한 뒤 owner repository의 transaction을 실행하고 typed response 또는
stable error를 반환한다.

### 6.2 workspace durable update

```mermaid
sequenceDiagram
    participant Client
    participant Auth as D2 bootstrap JWT verifier
    participant Collab as U3 collaboration
    participant Membership as U3 membership repository
    participant Repo as collaboration repository
    participant DB as PostgreSQL

    Client->>Collab: JWT와 room join
    Collab->>Auth: token을 U7 Principal로 검증
    Auth-->>Collab: verified principal
    Collab->>Membership: workspace membership 확인
    Membership-->>Collab: grant
    Client->>Collab: Yjs update와 sequence
    Collab->>Repo: persist validated update
    Repo->>DB: append snapshot/update
    DB-->>Repo: durable commit
    Repo-->>Collab: confirmed sequence
    Collab-->>Client: durable acknowledgement
```

텍스트 대체 설명: D2 bootstrap의 유일한 runtime JWT verifier가 U7
schema의 Principal을 만들고 U3가 단독 소유한 membership grant·revocation을
판정한 뒤 Yjs update를 저장한다. U7은 contract만 제공한다. DB commit
이후에만 confirmed sequence를 보낸다. U2 application module 의존과
현재 workspace-server가 Next.js 내부 endpoint/shared secret으로
왕복하던 경로는 제거한다.

### 6.3 면접과 보고서

```mermaid
sequenceDiagram
    participant Client
    participant RT as U4 interview-runtime
    participant STT as Transcribe
    participant FM as Bedrock
    participant TTS as Polly
    participant DB as PostgreSQL
    participant Control as U2 job-control
    participant Q as SQS
    participant Job as U5 ai-jobs

    Client->>RT: authenticated HTTPS connection ticket
    RT-->>Client: short-lived single-use session ticket
    Client->>RT: ticket-bearing WebSocket upgrade
    RT->>RT: signature/expiry/nonce/owner 검증 후 accept
    Client->>RT: sequenced audio/text turn
    RT->>STT: bounded audio stream
    STT-->>RT: final transcript
    RT->>FM: question/follow-up/evaluation
    FM-->>RT: model result
    RT->>TTS: approved response text
    RT->>DB: confirmed turn checkpoint
    RT-->>Client: sequenced response
    Client->>RT: complete
    RT->>Control: service+actor report job 요청
    Control->>DB: job과 outbox transaction
    Control-->>RT: durable JobAccepted
    Control->>Q: outbox relay report command
    Q->>Job: at-least-once delivery
    Job->>Control: claim/progress/complete와 result
    Control->>DB: idempotent state/result
```

텍스트 대체 설명: 브라우저가 인증된 HTTPS로 one-time connection ticket을
받고 D3가 upgrade에서 ticket과 session owner를 검증한 뒤에만 WebSocket을
accept한다. 실시간 음성·모델 결과는 U4에서 처리하고 confirmed turn을
저장한다. 완료 보고서는 D3가 U2 report-job port에 요청하고 U2가
job/outbox/status/result를 단독 소유한다. U5는 SQS command를 실행하고
U2 execution port로 결과를 반환한다.

### 6.4 경력 문서 AI

```mermaid
sequenceDiagram
    participant UI as U1 career feature
    participant Career as U2 career module
    participant AI as D2 career-ai adapter
    participant FM as Bedrock
    participant Repo as U2 owner repository

    UI->>Career: owned source와 operation
    Career->>Career: owner·revision·budget 검증
    Career->>AI: typed bounded sync 또는 stream
    AI->>FM: capability·prompt version
    FM-->>AI: draft/patch 또는 delta
    AI-->>UI: owner와 base revision에 결합된 draft
    UI->>Career: draft reference를 포함한 save/apply
    Career->>Repo: draft 검증과 revision compare-and-set
    Repo-->>UI: canonical document 또는 conflict
```

텍스트 대체 설명: 자소서·이력서 coach와 작은 포트폴리오 편집은 D2의
bounded adapter가 실행한다. AI 결과는 draft/patch이며 사용자 command와
revision 검증 전에는 owner repository에 쓰지 않는다. D3 interview-runtime
또는 D4 queue를 이 짧은 token stream에 끼우지 않는다.

### 6.5 채용공고 URL

사용자 URL 흐름은 `U1 → U2 authenticated job 접수 → SQS → U5 →
U6 SafeFetch/Parser → U2 draft result → U1 review → U2 confirm write`다.
draft는 server-held draft ID/result hash, requested/final URL, redirect
chain, content hash, MIME, size, parser ID provenance와 warning을 가진다.
confirm은 job owner와 terminal result를 다시 읽고 target/base revision,
accepted field와 idempotency를 검사한다. client-supplied extracted value를
신뢰하지 않고 확인 전 채용공고 aggregate를 쓰거나 실패를 placeholder
성공으로 바꾸지 않는다.

### 6.6 공개 포트폴리오

```mermaid
sequenceDiagram
    participant Visitor as 익명 방문자
    participant Web as U1 public route
    participant Portfolio as U2 portfolio-publishing
    participant Repo as publication repository
    participant Cache as cache/CDN invalidation

    Visitor->>Web: public slug
    Web->>Portfolio: getPublished(slug, revision?)
    Portfolio->>Repo: published revision projection
    Repo-->>Portfolio: allowlisted fields/assets 또는 generic not-found
    Portfolio-->>Web: PublishedPortfolioView 또는 404
    Web-->>Visitor: 공개 화면 또는 동일 404
    Note over Portfolio,Cache: publish/unpublish 뒤 revision cache tag invalidation
```

텍스트 대체 설명: 익명 사용자는 인증된 owner용 `PortfolioApplication.get`을
호출하지 않는다. U2가 published revision에서 만든 field/asset allowlist
projection만 반환하며 draft, private, source snapshot과 비공개 asset은
노출하지 않는다.

### 6.7 crawler

Scheduler가 시작한 D5 crawler도 U6의 safe fetch와 parser core를
재사용하지만 사용자 job과 실행 role, allowlist, run state, queue,
failure budget을 공유하지 않는다.

## 7. 공유 자원과 소유 규칙

| 공유 자원 | 사용 유닛 | 중앙 권한 | 오용 방지 |
|---|---|---|---|
| PostgreSQL cluster | U2/U3/U4와 D5의 U6 adapter | U7 migration, domain table owner | DB role·schema grant·drift test; U5 job write 금지 |
| OpenAPI/message schema | U1~U6 | U7 | generated type·compatibility test |
| Cognito User Pool | U1~U4 | identity module/IaC | issuer/audience/scope validation |
| SQS/DLQ | U2/U5 | U2 job-control contract + U8 IaC | U2 producer, U5 consumer, queue별 task role·idempotency |
| Bedrock | U2/U4/U5/U6 | capability별 provider adapter config | service IAM, model allowlist·budget·timeout·fallback expiry |
| Transcribe/Polly | U4 | U4 adapter | interview-runtime role만 허용 |
| ECR artifact | U8와 D1~D5 | U8 build contract | digest/SBOM/attestation |
| Observability | 전 유닛 | U8 bootstrap + service semantic owner | PII filter·correlation schema |
| design system | U1 기능 UI | U1 | package public export·visual baseline |

공유 자원은 shared utility folder를 뜻하지 않는다. 모든 사용은 owner,
public interface와 access policy를 가진다.

## 8. 금지 의존성

1. U1 feature UI에서 Next.js/Vercel/Cognito SDK/raw DB client 직접 import.
2. D1 `web` 또는 Next route에서 경력 업무 table·provider를 직접 호출하거나
   신규 업무 table을 직접 쓰기.
3. U2 domain module이 다른 module의 repository/table을 직접 수정.
4. U2와 U3 application package가 서로를 import하거나 workspace membership
   repository를 중복 소유.
5. U3가 Next.js internal persistence endpoint 또는 static shared secret을
   사용.
6. U4 실시간 frame path가 U5, SQS, LangGraph checkpoint round trip에 의존.
7. D3가 SQS 또는 job-control table에 직접 접근하거나 API process 안에서
   report daemon thread·fire-and-forget job 실행.
8. U5가 job-control table을 직접 쓰거나 U5/U6가 `x-user-id`,
   client-supplied owner 또는 검증되지 않은 URL을
   신뢰.
9. U5가 이력서·자소서·포트폴리오·채용공고 aggregate를 직접 쓰거나,
   D2가 AI draft/patch를 사용자 confirm 없이 적용.
10. U2~U6가 startup DDL이나 개별 schema file을 실행.
11. domain code가 Bedrock model ID, Polly voice ID, provider API shape를
   직접 import.
12. D3 interview-runtime이 자소서·이력서 coach나 포트폴리오 편집을
    수행하거나 D4 durable worker가 browser token stream을 소유.
13. 면접 WebSocket이 one-time ticket의 signature·expiry·nonce·session
    owner를 upgrade에서 검증하기 전에 accept하거나 raw access token을
    application frame에서 최초 인증 수단으로 사용.
14. 익명 portfolio route가 owner용 document query를 호출하거나 draft,
    source snapshot, 비공개 asset과 owner-only field를 반환.
15. D4와 D5가 queue, IAM role, run state 또는 failure budget을 공유.
16. U8 delivery code가 application domain logic에 compile dependency로
   들어감.
17. Git branch·PR·merge 선택을 application package boundary로 강제.

의존성 정적 검사와 package export rule은 Construction에서 실행 가능하게
구현한다. 금지 의존성 예외는 owner, 근거, 만료와 제거 Bolt가 없으면
허용하지 않는다.

## 9. 순환 의존 방지

- compile dependency는 `domain → application → port ← adapter` 방향을
  지킨다.
- U7 generated type은 domain을 import하지 않으며 U7은 Principal verifier
  runtime을 소유하지 않는다.
- U3는 U2 module을 소비하지 않는다. D2 composition root가 U7
  `PrincipalVerifierPort`를 구현한 단 하나의 `D2BootstrapJwtVerifier`와
  U3 membership repository를 U3 adapter에 주입한다.
- U2와 U5는 서로의 구현을 import하지 않고 SQS schema와 private
  JobExecutionPort client/server contract만 공유한다.
- U4는 interview session/turn/evaluation, U2는 job/outbox/status/result를
  단독 소유한다. U4는 report-job port, U5는 execution port만 소비한다.
- content-catalog(U2)는 U6 parser를 호출하지 않고 완성된 read model만
  읽는다.

## 10. 병렬 개발 경계

이 표는 Git workflow가 아니라 계약 선행 조건과 병렬 가능성을 나타낸다.

| 작업 흐름 | 주 유닛 | 선행 계약 | 병렬 가능 대상 |
|---|---|---|---|
| UI 기준선·adapter | U1 | EN-01 state catalog | U7, U8 |
| 일반 업무 API | U2 | principal/error/OpenAPI | U1 feature별 |
| 이력서·자소서 | U2 | career owner/revision/stream event | U1 resume/cover-letter, U5 normalize |
| 포트폴리오 | U2/U5 | PortfolioRef/patch/job result | U1 editor/publish, U5 generation |
| 채용공고·URL import | U2/U5/U6 | posting/draft/provenance/job schema | U1 posting/calendar, safe fetch |
| workspace POC | U3 | principal/realtime/DB contract | U2 다른 domain, U4 |
| interview POC | U4 | principal/WS/provider ports | U3, U5 scaffolding |
| report·URL jobs | U5 | SQS/job/error schema | U4 realtime, U6 |
| ingestion core | U6 | canonical content/schema | U5, U2 catalog |
| migration·contracts | U7 | table owner catalog | 모든 consumer fixture |
| local/AWS execution | U8 | artifact/health contract | 모든 service |

한 유닛의 public contract 변경은 provider와 affected consumer fixture를
같이 갱신해야 한다. 실제 branch, PR, worktree, merge queue와 CODEOWNERS는
Delivery Planning·CI Pipeline에서 별도 결정한다.

## 11. 전환 의존 순서

```mermaid
flowchart LR
    B["EN-01 기준선"]
    C["U7 계약·schema authority"]
    I["통합 principal"]
    W["US-01 walking skeleton"]
    P1["U3 collaboration POC"]
    P2["U4 AWS AI·speech POC"]
    V["업무 수직 슬라이스"]
    J["U5/U6 async ingestion"]
    X["레거시 종료와 운영 인수"]

    B --> C
    B --> W
    C --> I
    I --> W
    I --> P1
    I --> P2
    W --> V
    C --> J
    P1 --> V
    P2 --> V
    J --> V
    V --> X
```

텍스트 대체 설명: 기준선 뒤 canonical 계약과 principal을 만들고
walking skeleton, collaboration POC, AWS AI·speech POC를 진행한다.
계약이 준비되면 async ingestion을 병행하고, 승인된 수직 슬라이스가
레거시 종료와 운영 인수로 합류한다.

이 순서는 `stories.md`의 가치 전달 우선순위를 대체하지 않는다. 실제
Delivery Planning은 각 envelope를 1~3일 Bolt로 분해하면서 기술 선행
조건과 가치 순서를 함께 보존한다.

## 12. 의존성 검증 기준

- U1~U8 import graph의 순환이 0건이다.
- 금지 의존성 정적 규칙과 예외 대장이 실행 가능하다.
- 모든 network/message 경계에 producer·consumer contract test가 있다.
- PostgreSQL table마다 정확히 하나의 업무 owner와 하나의 migration
  authority가 있다.
- report는 D3→D2 report-job port→U2 outbox→SQS→D4→D2 execution port의
  한 방향만 사용하며 U2만 job/outbox/status/result를 소유한다.
- bounded career AI는 U1→D2→Bedrock→U1 draft→U2 confirm 한 방향이고,
  durable generation/import는 U2→SQS→D4→U2 result 경로만 사용한다.
- URL import는 인증·safe fetch·provenance·draft review·confirm을 모두
  통과하기 전 채용공고 aggregate를 쓰지 않는다.
- 면접 WebSocket은 upgrade 전 ticket 검증을 통과하고, 익명 portfolio는
  published-only projection 경로만 사용한다.
- U2↔U3 compile edge는 0이고 workspace membership repository owner는
  U3 하나다.
- SQS duplicate, out-of-order, timeout, retry, DLQ가 합성 fixture로
  검증된다.
- WebSocket/Socket.IO reconnect가 다른 task 또는 process restart에서도
  마지막 confirmed state를 복구한다.
- coordination 없는 S2는 stop-before-start 배포로 동시에 active인 task가
  정확히 1개임을 증명하며, zero-downtime 또는 desiredCount>1 전에
  coordination POC를 통과한다.
- `team-practices.md`의 합성 데이터·명시적 오류·검증 후 삭제 원칙을
  의존성 변경이 우회하지 않는다.
- Q3의 공유 실행 환경은 service identity와 resource access 분리를
  없애는 근거로 사용하지 않는다.
