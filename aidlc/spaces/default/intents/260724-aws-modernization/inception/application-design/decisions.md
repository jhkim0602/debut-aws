# AWS Debut Application Design 의사결정 기록

## 1. 상태와 상위 추적

이 문서는 `requirements.md`, `stories.md`, brownfield CodeKB
`aidlc/spaces/default/codekb/aws-debut/architecture.md`,
`aidlc/spaces/default/codekb/aws-debut/component-inventory.md`,
`team-practices.md`,
`application-design-questions.md`를 근거로 한다. 현재 구현을 자동 보존하지
않으며 승인된 UI/UX와 의도된 동작만 보호한다.

| ADR | 결정 | 상태 |
|---|---|---|
| ADR-001 | 5개 배포 단위와 hybrid distributed architecture | Accepted |
| ADR-002 | polyglot monorepo와 8개 개발·소유 유닛 | Accepted |
| ADR-003 | Next.js 16 웹 셸 + NestJS modular platform API | Accepted |
| ADR-004 | platform-api 안의 NestJS/Hocuspocus collaboration | Accepted with POC gate |
| ADR-005 | FastAPI 실시간 면접 + 제한적 LangGraph | Accepted with POC gate |
| ADR-006 | SQS AI worker + 재사용 가능한 ingestion core | Accepted |
| ADR-007 | 독립 data-contracts와 단일 migration authority | Accepted |
| ADR-008 | REST/OpenAPI + 필요한 SQS/EventBridge | Accepted |
| ADR-009 | 단일 AWS 계정·하나의 공유 실행 환경과 ECS Fargate | Accepted; upstream change control required |
| ADR-010 | Cognito 목표 신원 권한과 단계적 전환 | Accepted |
| ADR-011 | Bedrock-first, Transcribe Streaming·Polly POC | Accepted with capability gates |
| ADR-012 | Git workflow 결정을 후속 단계에 위임 | Accepted |
| ADR-013 | 경력 준비 capability 분해와 canonical data ownership | Accepted |
| ADR-014 | D2 bounded career AI와 D4 durable AI job 분리 | Accepted |

## ADR-001. 5개 배포 단위의 hybrid distributed architecture

### Context

`architecture.md`와 `component-inventory.md`는 Next.js, FastAPI,
raw Node collaboration, crawler가 별도 process이면서 shared DB와
불명확한 contract로 결합되어 있음을 보여준다. 실시간 음성·협업은
long-lived connection이 필요하지만 모든 도메인을 microservice로 분리할
근거는 없다. `requirements.md`는 EKS를 제외하고 결함을 보존하지 않는
단계적 전환을 요구한다.

### Options and trade-offs

- **Option A — 5개 배포 단위**: web, platform-api, interview-runtime,
  ai-job-worker, crawler-task. 장애·확장 hot spot을 분리하면서 운영 모델을
  ECS로 통일할 수 있다. 데이터·계약 discipline이 없으면 distributed
  monolith가 될 수 있다. 경계 안의 모듈 이동은 비교적 쉽다.
- **Option B — 4개 단위**: worker를 interview runtime에 합친다. 초기
  배포물은 적지만 장시간 report/URL job이 실시간 지연과 장애를 공유한다.
  나중 분리는 중간 난이도다.
- **Option C — 6개 이상 microservice**: 독립 배포는 늘지만 네트워크,
  IAM, 관측, data consistency와 운영 부담이 현재 증거보다 앞서간다.
  되돌리기 어렵다.

### Decision

Option A를 채택한다. D1 `web`, D2 `platform-api`, D3
`interview-runtime`, D4 `ai-job-worker`, D5 `crawler-task`로 실행한다.
각 배포 단위 안은 domain module로 나누고 독립 서비스 수를 추가하지
않는다.

### Consequences

- **Positive**: 실시간, request/response, queue worker, schedule batch가
  서로의 latency·failure·scaling budget을 침범하지 않는다.
- **Negative**: 다섯 artifact, health contract, IAM role, telemetry와
  integration test를 관리해야 한다.
- **Security/operations**: 각 process를 trust boundary로 취급하고
  user JWT, task IAM, versioned contract를 적용한다.
- **Portfolio value**: 분리 근거와 비용을 설명할 수 있으며 과시용
  microservice를 피한다.

### Alternatives Rejected

4개 단위는 현재 daemon report thread와 동기 URL 분석 문제를 다시
실시간 service에 남기므로 거부한다. 6개 이상은 측정된 isolation 요구가
없고 운영 표면을 과도하게 늘리므로 거부한다.

### Reversibility

**중간**. D4/D5는 명확한 command/library 경계여서 합치거나 더 분리하기
쉽다. D2/D3를 합치는 것은 protocol/runtime 차이 때문에 비용이 크다.

## ADR-002. Polyglot monorepo와 8개 개발·소유 유닛

### Context

현재는 네 top-level workload가 있으나 root orchestration과 canonical
contract가 없다. 사용자는 인원수에 맞춘 작은 구조가 아니라 여러 유닛의
병렬 개발이 가능한 경계를 요구했다. 동시에 multi-repo의 version matrix와
cross-repo migration 부담은 현재 전환을 방해한다.

### Options and trade-offs

- **Option A — polyglot monorepo + 8 units**: 원자적 contract/migration,
  통합 fixture와 AI-DLC 추적이 쉽다. package boundary enforcement가
  필요하다. 경계 유지 시 multi-repo 전환은 가능하다.
- **Option B — multi-repo**: 배포 독립성은 높지만 cross-contract 변경,
  full E2E, dependency version과 기록 동기화가 복잡하다.
- **Option C — 현재 folder 유지**: 이동은 적지만 소유권이 다시 관례에
  의존한다.

### Decision

Option A를 채택하고 U1 `web-shell`, U2 `platform-domains`, U3
`workspace-collaboration`, U4 `interview-runtime`, U5 `ai-jobs`, U6
`content-ingestion`, U7 `data-contracts`, U8 `delivery-platform`으로
나눈다. TypeScript와 Python은 각자의 dependency authority와 lockfile을
유지한다.

### Consequences

- public entrypoint, dependency rule, independent fixture가 필수다.
- 여러 unit의 contract 변경을 한 change set으로 검증할 수 있다.
- 배포 단위와 개발 단위를 혼동하지 않아 병렬 개발을 위해 service를
  추가하지 않는다.

### Alternatives Rejected

multi-repo는 전환 중 schema/API 원자성 손실과 version 조합 부담 때문에,
현재 folder 관례만 유지하는 방법은 기존 결합을 반복할 위험 때문에
거부한다.

### Reversibility

**쉬움~중간**. language-neutral contract와 owner boundary를 지키면
필요한 unit만 별도 repo로 추출할 수 있다.

## ADR-003. Next.js 16 웹 셸과 NestJS modular platform API

### Context

`component-inventory.md`는 62개 page와 309개 UI component의 승인된
표면, 동시에 124개 API route와 분산 auth/data/provider 책임을 보여준다.
UI를 전면 재작성하면 제품 회귀 위험이 크고, Next.js에 모든 업무 규칙을
남기면 Vercel/Next-specific 결합과 server boundary 비대화가 계속된다.

### Options and trade-offs

- **Option A — Next.js shell + neutral React feature + NestJS API**:
  UI/SSR 자산을 유지하면서 업무 규칙을 typed modular API로 옮긴다.
  전환 중 thin adapter와 두 Node runtime을 관리한다.
- **Option B — workspace만 Vite SPA**: 일부 독립성은 얻지만 shell,
  auth, design system과 route 경험이 분리된다.
- **Option C — 전체 Vite/React Router**: framework independence는
  높아지지만 62 route baseline의 재작성 위험과 비용이 가장 크다.

### Decision

Option A를 채택한다. Next.js는 UI shell·SSR/RSC·metadata·adapter만
소유하고, 일반 업무 규칙·권한·persistence는 NestJS/Fastify modular
monolith로 이동한다. feature React는 router/auth/API port를 주입받는다.

### Consequences

- UI/UX 동등성을 보호하면서 web vendor coupling을 adapter에 제한한다.
- 이전 기간 동안 기존 route와 새 API 사이 compatibility adapter가
  필요하다.
- adapter는 owner·만료·consumer·제거 조건을 가져야 한다.
- `390×844` 한 고정 viewport 제거와 실제 breakpoint 보호를 구분한다.

### Alternatives Rejected

별도 workspace SPA와 전체 web rewrite는 사용자 가치 없이 UI baseline
위험과 delivery surface를 늘리므로 거부한다.

### Reversibility

**쉬움~중간**. neutral feature package는 다른 shell로 이동 가능하다.
Next App Router server composition은 Next-specific이므로 deliberate
adapter boundary를 유지한다.

## ADR-004. Platform API 안의 NestJS/Hocuspocus collaboration

### Context

현재 `workspace-server`는 client-asserted identity, permissive origin,
shared-secret Next persistence와 follower schema 문제를 가진다.
Socket.IO 채팅·presence와 Yjs durability는 필요하지만 별도
microservice로 유지해야 할 규모·운영 근거는 아직 없다.

### Options and trade-offs

- **Option A — D2 내 NestJS gateway + Hocuspocus/Yjs**: identity,
  membership와 repository를 일반 업무 API와 공유하고 자체 Yjs protocol
  구현을 줄인다. Redis 없는 초기 single task와 POC gate가 필요하다.
- **Option B — NestJS + 자체 Yjs adapter**: 세밀한 제어는 가능하지만
  protocol·persistence·reconnect를 다시 구현한다.
- **Option C — raw Node service 강화**: 이동은 적지만 follower schema,
  auth와 persistence bridge의 구조적 부채가 남는다.

### Decision

Option A를 채택한다. collaboration은 독립 개발 유닛 U3이지만 초기 배포는
D2에 포함한다. Socket.IO는 chat/presence, Hocuspocus/Yjs는 document와
whiteboard를 담당한다. U3가 workspace membership을 단독 소유하고
grant·revocation을 판정하며 U2 application module과 서로 import하지
않는다. D2 composition root는 U7의 `PrincipalVerifierPort` contract를
구현한 유일한 D2 runtime adapter `D2BootstrapJwtVerifier`와 U3
membership repository를 U3에 주입한다. U7은 runtime verifier를
소유하지 않는다. Redis는 POC 없이 추가하지 않는다.

### Consequences

- principal·membership·audit와 DB access policy가 하나로 수렴한다.
- coordination 없는 initial S2는 ECS rolling
  `desiredCount=1/minimumHealthyPercent=0/maximumPercent=100`과
  stop-before-start drain/rollback으로 동시에 active인 task를 정확히
  하나만 허용한다. 짧은 계획 중단은 99.5% SLI에 포함한다.
- storage ack, concurrent merge, restart recovery와 20 connection POC가
  채택 gate다.
- zero-downtime, `desiredCount>1` 또는 일반 API 독립 수평 확장 전에
  rolling overlap/split-brain POC를 수행하고 Redis adapter, room affinity
  또는 별도 deployable을 재평가한다.

### Alternatives Rejected

자체 Yjs 구현은 검증 비용이 높고, raw service 유지보수는 현재 unsafe
boundary를 구조적으로 정리하지 못하므로 거부한다.

### Reversibility

**중간**. U3 public port와 realtime schema를 지키면 D2 밖 별도 service로
추출할 수 있다. Hocuspocus adapter 자체는 교체 가능해야 한다.

## ADR-005. FastAPI 실시간 면접과 제한적 LangGraph

### Context

AI 면접은 STT, 질문 생성, 꼬리질문, 평가, TTS와 WebSocket state를
포함한다. 현재 browser→FastAPI 직접 연결은 신원·session ownership이
취약하고 report/background 작업도 같은 process에 결합되어 있다.
NestJS edge를 추가하면 hot path network hop과 backpressure가 늘어난다.

### Options and trade-offs

- **Option A — FastAPI dedicated realtime**: Python AI/speech 생태계를
  유지하고 한 hop으로 async streaming한다. JWT, state machine,
  checkpoint와 drain을 직접 책임진다.
- **Option B — LiveKit media plane**: media reconnect 전문성을 얻지만
  추가 외부 dependency, 비용, token authorization과 전환 POC가 필요하다.
- **Option C — NestJS WS edge + Python internal AI**: 단일 edge지만
  audio hop, 이중 queue/backpressure와 failure surface가 늘어난다.

### Decision

Option A를 채택한다. 브라우저는 인증된 D3 HTTPS endpoint에서 짧은
TTL·single-use·actor/session/protocol-bound connection ticket을 발급받는다.
ticket은 브라우저가 보낼 수 있는 허용 subprotocol 또는 redacted `wss`
query로 전달하며 D3가 signature, audience, expiry, nonce replay와
session owner를 WebSocket upgrade 전에 검증한 뒤에만 accept한다.
`session.init`은 인증 수단이 아니며 protocol version과 resume cursor만
결합한다. frame/partial/TTS/heartbeat는 explicit async state machine,
계획·고수준 resume와 report처럼 checkpoint graph 가치가 있는 흐름만
LangGraph를 사용한다. 장시간 report는 D4로 보낸다.

### Consequences

- realtime latency와 Python provider integration이 단순해진다.
- resume, connection drain, bounded queue와 duplicate session control을
  애플리케이션이 증명해야 한다.
- ticket replay, 타 session 사용, 만료, owner 위조와 access-log redaction
  fixture가 필요하다.
- 모든 confirmed turn을 PostgreSQL checkpoint로 복구한다.
- Redis와 LiveKit은 측정된 POC 실패 없이 기본 도입하지 않는다.

### Alternatives Rejected

LiveKit은 현재 한국어 AI 전환과 별개 media plane 비용을 추가하고,
NestJS edge는 실시간 path에 불필요한 hop을 추가하므로 기본안에서
거부한다. POC가 Option A의 hard gate를 실패하면 재개방한다.

### Reversibility

**중간**. WebSocket message, session repository와 speech/model port를
중립화하면 media plane이나 edge를 교체할 수 있다.

## ADR-006. SQS AI worker와 공통 content-ingestion core

### Context

report, URL parsing, repository/resume analysis와 crawler는 지연·재시도,
외부 실패와 idempotency를 다뤄야 한다. 현재 일부는 FastAPI request나
daemon thread 안에서 실행되고 URL 실패를 성공처럼 반환할 위험이 있다.

### Options and trade-offs

- **Option A — SQS worker + scheduled task + shared library**: user job과
  crawler 실행·IAM·failure budget을 분리하면서 safe fetch/parser를
  재사용한다. queue state와 worker 운영이 추가된다.
- **Option B — 동기 FastAPI**: UI는 단순하지만 timeout과 실시간 자원
  경합이 남는다.
- **Option C — 독립 ingestion HTTP service**: 별도 scaling은 가능하지만
  현재는 queue consumer보다 네트워크 boundary 하나를 더 만든다.

### Decision

Option A를 채택한다. D4는 SQS worker, D5는 EventBridge Scheduler의
one-shot task다. 모든 사용자·면접 report job은 U2 `job-control`이
request/outbox/attempt/status/result를 단독 소유한다. D3는 완료된
session을 U2 report-job port로 제출하고 SQS에 직접 쓰지 않는다.
U5는 SQS를 소비한 뒤 U2 private execution port로 claim/progress/
complete/fail을 수행하며 job table을 직접 쓰지 않는다. U6
content-ingestion의 safe fetch, parser, canonical model, provenance와
enrichment port를 재사용한다.

### Consequences

- U2는 같은 transaction에서 job+outbox를 기록하고 relay가 SQS로
  전달한다. `QUEUE_PENDING/QUEUED/QUEUE_RETRYING/QUEUE_FAILED`가
  실제 상태를 표시한다.
- at-least-once, idempotency, lease, retry와 DLQ를 명시해야 한다.
- UI는 polling/SSE로 status를 표시하며 failure를 성공으로 위장하지
  않는다.
- URL은 allowlist·redirect·DNS/IP·size·MIME·timeout policy를 통과한다.
- crawler failure가 user job queue와 resource를 공유하지 않는다.

### Alternatives Rejected

동기 API는 external latency와 retry를 request lifetime에 결합하고,
독립 HTTP ingestion service는 지금 필요한 isolation보다 운영 비용이
크므로 거부한다.

### Reversibility

**쉬움**. message schema와 handler port를 지키면 worker runtime을
분리·통합하거나 Step Functions를 일부 workflow에 추가할 수 있다.

## ADR-007. 독립 data-contracts와 단일 migration authority

### Context

현재 web Prisma, workspace follower Prisma, FastAPI startup DDL과 crawler
SQL이 schema를 나누어 소유한다. FR-DAT-001은 Application Design에서
하나의 schema/migration authority를 지정하도록 요구한다.

### Options and trade-offs

- **Option A — 독립 U7 data-contracts**: DDL/migration, OpenAPI,
  message/error schema와 generated model을 한 권한에서 관리한다. 중앙
  bottleneck을 피하려면 domain owner가 proposal과 검증을 소유해야 한다.
- **Option B — web Prisma 유지**: 이동은 적지만 Python과 realtime
  contract가 web framework 아래 종속된다.
- **Option C — service별 DB 즉시 분리**: ownership은 강하지만 distributed
  transaction, migration과 비용이 현재 규모를 앞선다.

### Decision

Option A를 채택한다. U7만 canonical DDL과 versioned migration을
변경한다. 각 table과 data invariant는 domain owner가 소유한다. TS/Python
model은 생성하거나 drift 검사하고 runtime DDL/follower schema를
제거한다.

table owner는 최소 다음처럼 단일화한다: U3는 workspace membership과
durable collaboration, U4는 interview session/turn/evaluation, U2
`job-control`은 모든 async job request/outbox/attempt/status/result, U6는
content source/run/item/provenance를 소유한다. U5는 job table DB role을
받지 않는다.

### Consequences

- schema change에 owner, migration, rollback/compensation, consumer
  compatibility와 synthetic rehearsal이 필요하다.
- shared PostgreSQL에서도 direct cross-domain write를 금지한다.
- U7은 업무 data를 중앙 서비스로 소유하지 않는다.
- RDS/Aurora 제품 선택은 infrastructure 단계에 남긴다.

### Alternatives Rejected

web Prisma 권한은 Vercel/Next 결합과 follower drift를 유지하고, service별
DB는 근거 없는 분산 일관성 비용을 만들므로 거부한다.

### Reversibility

**중간~어려움**. migration history는 장기 lock-in이지만 domain ownership
과 contract가 명확하면 향후 DB 분리가 가능하다.

## ADR-008. REST/OpenAPI와 필요한 SQS/EventBridge

### Context

사용자 즉시 응답, realtime protocol, 장시간 job, 일정 실행은 서로 다른
통신 특성을 가진다. 현재 contract는 HTTP, WS, Socket.IO, Yjs, CLI에
분산되어 있고 versioning·error policy가 일관되지 않다.

### Options and trade-offs

- **Option A — REST/OpenAPI + 선택적 SQS/EventBridge**: 익숙하고
  검증 가능한 sync contract와 명시적 async boundary를 쓴다. 여러
  protocol schema 관리가 필요하다.
- **Option B — 대부분 sync REST**: 단순하지만 장시간 job의 timeout,
  retry와 resource contention을 해결하지 못한다.
- **Option C — event-first**: decoupling은 높지만 eventual consistency,
  ordering, schema governance와 debugging 부담이 크게 늘어난다.

### Decision

Option A를 채택한다. 즉시 query/command는 REST/OpenAPI, report·URL·retry
job은 SQS, schedule과 비핵심 느슨한 통지는 EventBridge를 사용한다.
WebSocket/Socket.IO/Yjs는 해당 realtime purpose에만 쓴다.

면접 report의 유일한 경로는 D3→D2 private REST report-job port→U2
outbox→SQS→D4→D2 private execution port다. D3→SQS와 D4→job DB direct
경로는 금지한다.

### Consequences

- 모든 contract는 U7에서 versioning하고 generated consumer test를
  가진다.
- timeout, retry, idempotency, ordering과 stable error를 protocol별로
  정의한다.
- Step Functions, gRPC와 event-first는 기본 도입하지 않는다.

### Alternatives Rejected

sync-only는 이미 확인한 background/resource 결합을 남기고, event-first는
이 시스템의 대부분 query/command에 불필요한 eventual consistency를
강제하므로 거부한다.

### Reversibility

**쉬움~중간**. application port를 지키면 특정 high-throughput boundary를
gRPC/event로 교체할 수 있다.

## ADR-009. 단일 AWS 계정·공유 실행 환경과 ECS Fargate

### Context

이전 `requirements.md`, `stories.md`, `team-practices.md`에는 단일
계정 안에서 dev/staging/production-like를 복제하고 승격하는 계약이
있었다. 최신 Q3에서 사용자는 이를 철회하고 “모든 기능을 한 계정에서
실행할 수 있는 정도”로 단순화하도록 명시했으며, 2026-07-27 변경 제어로
권위 있는 상위 문서와 active memory를 동기화했다. EKS는 이미 제외됐다.

### Options and trade-offs

- **Option A — 단일 계정·하나의 공유 환경 + ECS Fargate**: 비용·학습·운영
  표면을 줄이고 다섯 container workload의 lifecycle을 통일한다. 환경별
  blast radius와 promotion 증거는 얻지 못한다. IaC input은 향후 분리가
  가능하다.
- **Option B — 단일 계정 내 환경 복제**: integration/promotion rehearsal은
  좋지만 자원·비용·configuration matrix가 늘어난다.
- **Option C — multi-account landing zone**: 강한 blast-radius 경계를
  얻지만 Organizations/Control Tower/IAM 운영이 현재 목표보다 크다.

### Decision

최신 사용자 선택인 Option A를 채택한다. 하나의 AWS 계정, 주 리전, VPC,
공유 실행 환경에 ECS Fargate Service/Task를 둔다. Organizations,
Control Tower, 별도 dev/staging/production-like 계정·자원 복제와
production형 promotion 체계를 이번 intent에서 만들지 않는다.

최소 resource prefix, `environment=shared` tag, IaC stack boundary,
service별 IAM role, network/security group과 backup/rollback은 유지한다.

### Consequences

- **Positive**: 모든 workload를 한 계정에서 재현하고 비용·운영 복잡도를
  제한한다.
- **Negative**: 환경 승격과 격리 포트폴리오 증거가 축소되고 shared
  environment 변경 충돌 위험이 있다.
- **Risk control**: 합성 데이터 전용, immutable artifact, smoke,
  migration rehearsal, backup/restore, least privilege와 observability는
  그대로 유지한다.
- **Upstream change control**: 2026-07-27에 FR-OPS-001~004·006,
  NFR-PERF-003, NFR-REL-001·004, NFR-OPS-001~006, US-01,
  EN-05·06, `team-practices.md`와 active org/team/project memory를
  공유 환경·격리 검증·rollback 계약으로 동기화했다.

### Alternatives Rejected

Option B와 C는 사용자의 최신 범위 축소 결정을 위반하므로 이번 intent에서
거부한다. 실제 사용자·민감 데이터·독립 release 운영이 생기면 재평가한다.

### Reversibility

**중간**. IaC module parameter, naming, role과 service boundary를 계정에
hard-code하지 않으면 환경·계정 분리로 확장할 수 있다. 실제 데이터
분리는 별도 migration이 필요하다.

## ADR-010. Cognito 목표 신원 권한과 단계적 전환

### Context

현재 Supabase session, `x-user-id`, Socket.IO client ID, Yjs HMAC,
internal shared secret이 하나의 검증된 principal chain을 이루지 못한다.
모든 HTTP/realtime/resource 경계에서 같은 subject와 authorization
의미가 필요하다.

### Options and trade-offs

- **Option A — Cognito target + staged migration**: AWS identity와 OIDC
  표준을 사용하고 service별 JWT validation을 통일한다. user mapping,
  OAuth callback과 transition adapter가 필요하다.
- **Option B — Supabase Auth 유지**: migration은 적지만 AWS target
  운영과 auth/data coupling이 남는다.
- **Option C — Auth.js/custom**: 제어권은 높지만 credential/session
  security 책임이 늘어난다.

### Decision

Option A를 채택한다. Cognito User Pool을 목표 권한으로 두고 검증된
OIDC claim을 internal `Principal`로 변환한다. resource ownership과
workspace membership은 application DB에서 다시 검증한다. U7은
`Principal`·`PrincipalVerifierPort` contract만 소유하고 각 deployable의
bootstrap adapter가 runtime JWT 검증을 소유한다. D2에서는
`D2BootstrapJwtVerifier`만 이 port를 구현한다. U2는 U2-owned
resource/role, U3는 workspace grant·revocation만 판정한다. 전환은 로그인
방식별 동등성·rollback을 통과한 slice부터 진행한다.

### Consequences

- 모든 transport가 issuer, audience, signature, expiry와 token use를
  검증한다.
- `x-user-id`와 shared secret은 독립 신원이 아니다.
- MFA와 Cedar/OPA는 요구 근거 없이 기본 도입하지 않는다.
- account link·user mapping·token revocation의 migration test가 필요하다.

### Alternatives Rejected

Supabase 유지안은 AWS 중심 목표와 identity fragmentation 개선 폭이
작고, custom auth는 보안 책임이 과도해 거부한다.

### Reversibility

**중간**. domain이 neutral Principal과 IdentityPort만 사용하면 다른
OIDC provider로 교체할 수 있다. 사용자 identity migration은 비용이 크다.

## ADR-011. Bedrock-first와 한국어 speech capability POC

### Context

사용자는 질문 생성·꼬리질문·평가·보고서뿐 아니라 자소서·이력서 coach,
맞춤 이력서, 포트폴리오 draft/patch/전체 생성, URL/resume/repository
분석과 crawler enrichment를 AWS화하려 한다. 현재
Gemini/OpenAI/Google Speech 호출은 Next.js, FastAPI와 crawler에
분산되어 있다.
Bedrock은 foundation model 접근 계층이지만 한국어 실시간 STT/TTS 지원과
품질은 별도 capability다.

### Options and trade-offs

- **Option A — Bedrock-first + Transcribe Streaming/Polly POC**:
  AWS IAM·관측·비용 경계를 통일한다. 구체 model/voice의 한국어
  품질·latency를 검증해야 한다.
- **Option B — Bedrock text + 기존 speech 유지**: speech 전환 위험은
  낮지만 provider·credential·운영이 계속 분산된다.
- **Option C — provider-neutral만 정리**: lock-in은 낮지만 AWS 전환
  결과와 POC decision을 미룬다.

### Decision

Option A를 채택한다. Bedrock Converse/streaming adapter는 질문,
follow-up, 평가, report, 자소서·이력서 coach, 맞춤 이력서,
포트폴리오 draft/patch/전체 생성, URL·resume·repository structuring과
content enrichment의 목표다. capability별 실행 주체는 ADR-014를 따른다.
한국어 STT는 Transcribe Streaming, TTS는 Polly를 동일 합성 scenario와
scorecard로 검증한다. 정확한 model ID와 voice는 adapter config에만 둔다.

### Consequences

- IAM role, regional availability, quota, cost와 provider telemetry를
  표준화할 수 있다.
- capability별 quality/latency/cost hard gate를 통과하지 못하면 기존
  adapter를 임시 유지한다.
- 기존 provider 제거는 기능별 동등성·failure·rollback 승인 뒤 수행한다.
- AWS service라는 이유만으로 한국어 speech support를 가정하지 않는다.

### Alternatives Rejected

Hybrid와 provider-neutral은 POC fallback으로는 유지하지만 목표 상태로
채택하지 않는다. 기존 provider를 영구 병렬 운영하면 운영·비용·secret
표면이 줄지 않는다.

### Reversibility

**쉬움**. `CareerAiApplication`, `InterviewModelPort`,
`JobExecutor`, `SpeechToTextPort`, `TextToSpeechPort`와 capability
config를 지키면 공급자를 기능별로 교체할 수 있다.

## ADR-012. Git workflow 결정을 후속 단계에 위임

### Context

사용자는 Application Design에서 trunk-based, PR, squash,
CODEOWNERS, merge queue 등 고정 결정을 철회했다. 이 단계의 책임은
병렬 개발 가능한 application/data/contract boundary를 만드는 것이며
branch·merge 운영은 아니다.

### Decision

Application Design은 8개 소유 유닛, public contract, independent fixture,
의존성과 integration order만 확정한다.

- Units Generation은 실제 유닛·소유·contract를 확정한다.
- Delivery Planning은 dependency, 병렬 작업, change size, integration
  order와 Git workflow 후보를 비교한다.
- CI Pipeline은 승인된 workflow에 맞춰 branch/ruleset, required check,
  merge 방식, CODEOWNERS와 merge queue 여부를 확정한다.
- Deployment Pipeline은 merge 이후 deploy/rollback 방식을 확정한다.

### Consequences

- 현재 문서의 monorepo·unit 선택이 특정 branch/merge 방식을 자동
  강제하지 않는다.
- `team-practices.md`, active org/team/project memory, `requirements.md`,
  `stories.md`의 고정 Git 표현은 2026-07-27 변경 제어로 중립화했다.
- unit boundary와 contract test가 어떤 workflow를 선택해도 병렬 개발
  기반을 제공해야 한다.

### Alternatives Rejected

이 단계에서 특정 Git workflow를 재확정하는 것은 사용자의 명시적 철회와
단계 책임 분리를 위반하므로 거부한다.

### Reversibility

**쉬움**. 아직 구현 결정을 내리지 않았으므로 후속 gate에서 후보를
비교·변경할 수 있다.

## ADR-013. 경력 준비 capability 분해와 canonical data ownership

### Context

기존 UI에는 이력서, 자소서, 포트폴리오, 채용공고 관리와 URL 가져오기가
이미 구현되어 있지만 저장 경계는 일관되지 않다. 자소서는 profile JSON,
resume JSON과 `user_cover_letters`에 중복 기록되고, 이력서는
`user_resume_profiles`와 `user_resumes`의 책임이 겹친다. 포트폴리오는
legacy와 showcase model·생성 경로가 나뉘고, 채용공고 attachment와 target
문서 관계는 일부 scalar 또는 부분 성공으로 남는다. 이 구현을 그대로
보존하면 리팩터링 후에도 쓰기 충돌과 기능 누락을 피할 수 없다.

### Options and trade-offs

- **Option A — capability별 module과 canonical owner**: resume document,
  cover-letter authoring, portfolio publishing, job-application tracking을
  분리하고 compatibility projection으로 점진 이전한다. 경계는 늘지만
  병렬 개발·데이터 정합성·회귀 검증이 명확하다.
- **Option B — 하나의 career aggregate/table로 즉시 통합**: 모델은 단순해
  보이지만 범위와 migration blast radius가 크고 legacy/showcase 동등성을
  한 번에 증명해야 한다.
- **Option C — 현재 table·route 유지**: 초기 작업은 작지만 중복 쓰기,
  경로별 drift와 Next.js 결합이 목표 상태에 남는다.

### Decision

Option A를 채택한다. U2 안에 `career-profile`, `resume-document`,
`cover-letter-authoring`, `portfolio-publishing`,
`job-application-tracking` module을 둔다.

- 자소서는 `user_cover_letters`의 후속 canonical aggregate 하나만 쓰고
  기존 JSON은 만료 가능한 read projection으로 전환한다.
- profile은 사용자 경력 사실, resume document는 제출 가능한 문서와
  active/target 관계를 각각 소유한다.
- legacy/showcase 포트폴리오는 즉시 물리 merge하지 않고 공통
  `PortfolioRef`·application facade 뒤에서 동등성 검증 후 통합 여부를
  결정한다.
- 익명 공개 URL은 owner용 document query가 아니라
  `PublicPortfolioQuery`의 publication revision별 allowlisted projection만
  사용한다. publish/unpublish는 projection revision과 cache invalidation을
  추적한다.
- job posting의 schedule·folder·attachment snapshot·target resume/
  cover-letter 관계는 `job-application-tracking`이 원자적으로 소유한다.

### Consequences

- 기존 모든 route와 UI 흐름을 capability별 contract fixture로 묶어야 한다.
- compatibility projection에는 소비자, 제거 Bolt, 만료와 역방향 쓰기
  금지가 필요하다.
- active resume 단일성, source/target ID, portfolio publication URL,
  attachment orphan·duplicate 0을 migration invariant로 검증한다.
- private/unlisted/removed와 없는 public slug의 동일 404, source/draft
  비노출, public asset allowlist와 unpublish cache eviction을 검증한다.
- 단순 `CareerApplication` catch-all과 server action/REST 이중 업무 로직은
  목표 public interface에서 제거된다.

### Alternatives Rejected

즉시 단일 table 통합은 사용자가 요구한 전 기능 보존을 한 migration에
집중시켜 위험이 과도하고, 현행 유지는 대규모 리팩터링의 데이터 경계
개선 목적을 충족하지 못해 거부한다.

### Reversibility

**중간**. application facade와 expand/backfill/switch/contract migration을
지키면 subtype의 물리 schema는 재조정할 수 있다. canonical write owner를
되돌리는 것은 data reconciliation이 필요하다.

## ADR-014. D2 bounded career AI와 D4 durable AI job 분리

### Context

현재 자소서·이력서 coach는 Next.js가 Gemini stream을 요청 동안 유지하고,
포트폴리오 전체 생성은 request-held SSE와 process-memory registry를
사용한다. FastAPI URL/repository/resume parsing과 report daemon은
실패를 HTTP 200·placeholder·all-zero 결과로 성공 처리하는 경로가 있다.
기존 5개 deployable 설계에서 D3는 interview 전용이고 D4는 queue worker라
짧은 경력 token stream의 실행 주체가 비어 있었다.

### Options and trade-offs

- **Option A — D2 bounded sync/stream + D4 durable job**: 기존 대화형
  UX를 유지하고 장시간 작업의 재시도·복구를 분리한다. D2에 제한된
  Bedrock IAM·bulkhead가 추가된다.
- **Option B — 모든 AI를 D4 queue로 실행**: 운영 의미는 통일되지만
  자소서·coach의 token streaming UX와 first-token latency를 잃는다.
- **Option C — 경력 AI를 D3에 추가**: deployable은 늘지 않지만 면접의
  latency·scaling·speech 장애 경계와 일반 경력 기능이 결합된다.
- **Option D — 여섯 번째 career-ai service**: 경계는 가장 독립적이나
  현재 규모에서 배포·IAM·관측·비용 부담이 실익보다 크다.

### Decision

Option A를 채택한다.

- D2는 자소서 direction/draft/refine, resume coach, 작은 portfolio
  draft/patch를 Bedrock Converse/ConverseStream으로 bounded 실행한다.
- D3는 STT·질문·꼬리질문·평가·TTS의 실시간 면접 hot path만 소유한다.
- D4는 interview report, URL import, repository 분석, resume normalize와
  맞춤 전체 생성, portfolio/showcase 전체 생성을 durable job으로 실행한다.
- D2 `job-control`이 request/outbox/lease/status/result를 단독 소유하고
  D4는 career aggregate를 직접 쓰지 않는다.
- AI 출력은 owner resource와 base revision, operation/input hash, expiry에
  결합된 generated draft다. apply command가 compare-and-set하기 전 자동
  덮어쓰지 않는다. 전체 portfolio 기존 auto-save만 source revision과
  `RUNNING` job state가 일치할 때 U2가 portfolio write·result·terminal
  state를 같은 transaction으로 commit한다.
- cancel과 complete는 같은 U2 lease/state CAS로 직렬화한다. 취소가 먼저면
  aggregate mutation 0건이고, 이미 terminal이면 사용자는
  `TOO_LATE_ALREADY_TERMINAL`을 받는다.
- URL confirm은 server-held draft/result hash, job owner, target/base
  revision, accepted fields와 idempotency를 검증하며 client-supplied
  extracted value를 신뢰하지 않는다.

### Consequences

- D2→Bedrock IAM edge, stream event schema, first-token SLI, concurrency와
  token budget bulkhead가 필요하다.
- stream은 첫 token 뒤 자동 retry하지 않는다. durable job만 lease,
  heartbeat, job-type retry budget과 DLQ를 사용한다.
- 모든 capability가 provider/model/prompt/schema/input hash/latency/usage/
  fallback reason을 기록한다.
- URL import는 safe fetch provenance가 있는 draft를 반환하고 사용자
  confirm 전 채용공고를 만들지 않는다. stale/replay/cross-owner/
  changed-result confirm을 거부한다.
- 현재 in-memory portfolio registry, report daemon과 silent-success
  fallback은 동등성·실패 회귀 후 제거 대상이다.

### Alternatives Rejected

모든 queue 방식은 기존 상호작용 품질을 저하시킨다. D3 재사용은 실시간
면접 장애·확장 경계를 오염시키고, 새 service는 현 단계에서 독립 운영
가치보다 비용이 커서 거부한다.

### Reversibility

**쉬움~중간**. 공통 capability/result contract를 유지하면 측정된
first-token·duration·queue delay에 따라 개별 기능을 D2↔D4로 옮길 수
있다. D3에는 경력 기능을 이동하지 않는다.

## 2. 공통 trade-off와 후속 검증

### 의도적으로 도입하지 않는 것

- EKS, Kubernetes, Helm과 cluster add-on
- AWS Organizations, Control Tower와 multi-account landing zone
- 복제된 dev/staging/production-like 환경
- 근거 없는 service별 database
- Redis, Step Functions, gRPC와 event-first architecture의 선제 도입
- MFA, Cedar/OPA의 선제 도입
- UI 재설계와 `390×844` 한 fixed viewport의 재도입

### POC scorecard 필수 항목

| POC | 기능 | 품질·성능 | 실패·복구 | 보안·운영 | 비용 |
|---|---|---|---|---|---|
| Hocuspocus/Yjs | chat/doc/whiteboard contract | 20 connections, ack/reconnect | restart/merge/data loss, stop-before-start deploy·rollback, old/new overlap 0 | U3 membership/audit, split-brain 차단 | task·저장 비용 |
| FastAPI realtime | Korean interview turn | STT/LLM/TTS latency | provider failure/resume | one-time ticket replay/expiry/owner·backpressure | session당 비용 |
| Bedrock models | question/follow-up/evaluation/report | Korean rubric score | timeout/throttle/fallback | IAM/region/quota | request/token |
| D2 bounded career AI | cover-letter/resume coach와 portfolio patch | first-token·stream 완결·patch 정확성 | token 이후 error·두 탭 revision conflict | draft owner/expiry·budget·fallback expiry | operation/token |
| D4 durable career job | URL/resume/repository/portfolio generation | duration·progress·result schema | lease/retry/cancel-complete CAS/DLQ·restart | SSRF·owner·server-held draft confirm | job/token |
| Public portfolio | published-only anonymous view | projection/asset parity·cache | unpublish/cache eviction | generic 404·draft/source 비노출·rate limit | request/egress |
| Transcribe/Polly | Korean STT/TTS | accuracy/naturalness/latency | disconnect/degraded text | audio retention 0 | minute/character |
| PostgreSQL target | schema/migration/query | p95/load | backup/restore/RTO/RPO | encryption/role | monthly estimate |

하드 게이트, 측정 도구, 합성 dataset version, 결정자와 재검토 시점은 POC
실행 전에 고정한다.

## 3. 결정 완료 조건

- 각 ADR이 `requirements.md`의 보호 결과와 `stories.md`의 envelope에
  반하지 않으며, 최신 Q3 예외는 명시적 변경 영향으로 기록된다.
- `architecture.md`와 `component-inventory.md`의 unsafe current-state
  behavior를 목표 결정의 근거로 미화하지 않는다.
- `team-practices.md`의 합성 데이터, 단일 migration, stable error,
  검증 후 레거시 제거를 유지한다.
- POC-gated ADR은 hard gate 전 production-ready로 표현하지 않는다.
- Git workflow와 구체 PostgreSQL product는 해당 후속 단계 전까지
  확정하지 않는다.
