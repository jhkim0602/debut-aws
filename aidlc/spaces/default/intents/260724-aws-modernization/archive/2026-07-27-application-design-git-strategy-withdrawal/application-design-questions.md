# Application Design 질문지 — 전체 워크로드·병렬 개발 개정본

## 1. 목적

이 질문지는 기존 제품의 승인된 UI/UX와 의도된 기능을 유지하면서
`web`, 일반 업무 API, 실시간 워크스페이스, 실시간 AI 면접, 보고서 생성,
채용공고 URL 파싱, 공개 저장소·이력서 분석, 예약 크롤러, 데이터 계약,
CI/CD와 AWS 실행 경계를 함께 확정한다.

현재 코드의 디렉터리 수를 그대로 서비스 수로 옮기지 않는다. 배포 단위와
개발 단위를 구분하여, 불필요한 마이크로서비스 운영은 만들지 않으면서도
각 유닛을 독립 브랜치·worktree·PR에서 병렬 개발할 수 있게 설계한다.

## 2. 계속 유지하는 고정 조건

- 승인된 UI/UX와 의도된 사용자 기능은 보호하되 현재 코드는 정답으로
  취급하지 않는다.
- 틀렸거나 불완전하거나 안전하지 않은 코드, 죽은 기능, 중복 구현과
  레거시는 소비자 추적·동등성·회귀 시험 근거에 따라 고치거나 제거한다.
- EKS, Kubernetes, Helm과 Kubernetes 전용 운영 체계는 도입하지 않는다.
- 개발·시험·마이그레이션 리허설에는 결정적 합성 데이터만 사용한다.
- 전환은 Strangler 방식의 작은 수직 단위로 수행하고, 하나의 스키마·
  마이그레이션 권한을 둔다.
- 웹 UI는 승인 없이 제품 재설계하지 않으며, 제거하기로 승인한
  `390×844` 전용 모바일 뷰는 보호 기준선에서 제외한다.

## 3. 이번 개정으로 폐기하는 기존 가정

아래 두 문장은 더 이상 Application Design의 고정 조건이 아니다.
확정 답변 뒤 Requirements와 상위 AI-DLC 메모리에도 변경 제어로
동기화한다.

- ~~한 AWS 계정 안에서 `dev / staging / production-like`를 논리 격리한다.~~
- ~~현재 확정 인력 2명이 운영 가능한 규모를 최우선으로 한다.~~

대신 로컬·PR 개발은 빠른 피드백과 쉬운 재현을 우선하고, AWS 운영 환경은
Q3에서 별도 결정한다. 설계 규모는 현재 인원수에 맞춰 결합시키지 않고,
현재·추후 팀원과 AI 작업자가 경계가 분명한 유닛을 동시에 구현할 수 있는
구조를 우선한다. 다만 병렬 개발을 이유로 서비스별 DB나 네트워크 경계를
무조건 추가하지는 않는다.

## 4. 이미 채택한 개발·통합 방식

다음 Git 전략은 선택 질문이 아니라 이번 설계의 고정 실행 규칙이다.

1. `main` 하나를 통합 기준으로 사용하는 trunk-based GitHub Flow를 쓴다.
2. AI-DLC 유닛/Bolt마다 최신 `main`에서 짧은 브랜치와 Git worktree를
   만들고, 하나의 독립적으로 검토 가능한 변경만 담는다.
3. 모든 변경은 PR로만 `main`에 합친다. 일반 작업의 직접 push와
   장기 `develop`·기능 통합 브랜치는 사용하지 않는다.
4. 공유 API·이벤트·DB 계약이 바뀌면 호환 가능한 계약 PR을 먼저 합치고,
   생산자와 소비자 PR을 병렬 진행한다. 다른 유닛의 내부 소스코드를
   직접 import하지 않는다.
5. PR은 영향 유닛의 format·lint·type·unit·contract·build·보안 검사와
   필요한 마이그레이션 검사를 통과해야 한다. 공유 계약, IaC, 인증,
   마이그레이션에는 `CODEOWNERS` 검토를 요구한다.
6. 승인된 PR은 squash merge한다. 동시 PR이 늘어 stale-base 재실행이
   반복되면 GitHub merge queue를 켜고 `pull_request`와 `merge_group`
   모두에서 같은 필수 CI를 실행한다.
7. 병렬 개발 가능성은 “서비스 수”가 아니라 유닛별 소유 경계, 버전 계약,
   독립 테스트 fixture, path 기반 CI와 merge 순서로 확보한다.

## Q1. 전체 시스템의 목표 배포 단위

실시간 연결과 장시간 작업을 FastAPI 한 프로세스에 다시 몰아넣지 않으면서,
몇 개의 독립 실행 단위로 가져갈까요?

- A. **권장 — 5개 배포 단위**:
  1) `web`은 Next.js 웹 셸,
  2) `platform-api`는 NestJS 일반 업무 API와 워크스페이스 협업,
  3) `interview-runtime`은 FastAPI 실시간 면접 HTTP/WebSocket,
  4) `ai-job-worker`는 보고서·채용공고 URL·공개 저장소·이력서 분석,
  5) `crawler-task`는 예약 실행 콘텐츠 수집으로 둔다.
  worker와 crawler는 공통 `content-ingestion` 코어를 재사용하되 서로 다른
  실행 명령과 확장·실패 경계를 가진다. 하나의 배포 단위 안에서도 도메인
  모듈은 독립 개발 유닛으로 유지한다.
- B. **4개 배포 단위**: `ai-job-worker`를 `interview-runtime`에 다시
  포함하고 보고서·URL 파싱을 같은 FastAPI 이미지와 프로세스 계열에서
  실행한다. 배포물은 줄지만 실시간 지연과 비동기 작업 장애가 결합된다.
- C. **6개 이상 세분화**: workspace realtime, URL ingestion, report,
  crawler 등을 각각 장기 실행 서비스로 분리한다. 독립 배포는 늘지만
  네트워크·관측·데이터 일관성 비용도 즉시 증가한다.
- X. Other (please specify)

[Answer]:

## Q2. 병렬 개발을 위한 저장소·개발 유닛 경계

배포 단위와 별개로 어떤 구조에서 여러 PR을 동시에 진행할까요?

- A. **권장 — 하나의 polyglot monorepo + 8개 소유 유닛**:
  `web-shell`, `platform-domains`, `workspace-collaboration`,
  `interview-runtime`, `ai-jobs`, `content-ingestion`,
  `data-contracts`, `delivery-platform`으로 나눈다. 각 유닛은 public
  entrypoint, 테스트 fixture, CODEOWNERS와 affected-CI를 갖고, 통신은
  버전이 지정된 OpenAPI·JSON Schema·event·DB 계약만 사용한다.
  TypeScript와 Python은 각자의 workspace와 lockfile 권한을 유지한다.
- B. **multi-repo**: 배포 단위별 저장소와 파이프라인을 완전히 분리한다.
  독립성은 가장 크지만 이번 전환 중 원자적 계약 변경, 전체 E2E,
  AI-DLC 기록과 버전 조합 관리가 어려워진다.
- C. **단일 소스 트리만 정리**: 현재 최상위 폴더는 유지하고 공유 계약,
  소유권, path 기반 CI만 추가한다. 이동 비용은 적지만 도메인 경계가
  다시 디렉터리 관례에만 의존할 수 있다.
- X. Other (please specify)

[Answer]:

## Q3. 개발 편의와 AWS 환경·계정 경계

로컬·PR 단계에는 production 수준의 고가용성, WAF, 백업, 수동 승인과
환경 복제를 강제하지 않는다. 개발자는 Docker Compose·testcontainers·
stub/fixture로 빠르게 검증하고, AWS 통합은 공유 환경부터 적용한다.
한 계정 안에 이름만 다른 세 환경을 만들지 않는 대신 AWS 경계를 어디까지
실제로 구축할까요?

- A. **권장 — 로컬/CI 개발 + 별도 staging·production-like 계정**:
  AWS Organizations 관리 계정에는 업무 워크로드를 두지 않고,
  `staging`과 `production-like`를 각각 member account로 둔다.
  전용 AWS dev 계정은 만들지 않으며 필요할 때만 sandbox를 추가한다.
  실무적인 계정 격리와 승격 증거를 가지면서 일상 개발은 단순하게 유지한다.
- B. **dev·staging·production-like 계정을 처음부터 분리**:
  Organizations 아래 세 workload account를 모두 만들고 dev도 AWS에서
  상시 운영한다. 환경 동등성은 높지만 초기 계정·IAM·비용·파이프라인
  작업이 커진다.
- C. **현재는 staging 전용 단일 계정만 사용**:
  한 계정에는 하나의 공유 staging 환경만 두고 production-like를 주장하지
  않는다. 아키텍처와 IaC는 별도 production-like 계정을 추가할 수 있게
  만들되 실제 계정 분리는 후속 마일스톤으로 둔다.
- X. Other (please specify)

[Answer]:

## Q4. EKS 없는 AWS 실행 환경

Q1의 장기 실행 서비스, 비동기 worker와 예약 task를 어떤 중심 런타임으로
운영할까요?

- A. **권장 — ECS Fargate 중심**: CloudFront/ALB 뒤에 `web`,
  `platform-api`, `interview-runtime` ECS Service를 두고,
  SQS가 `ai-job-worker`를 구동하며 EventBridge Scheduler가
  `crawler-task` Fargate Task를 실행한다. 같은 커밋의 불변 이미지,
  digest, SBOM, health check, 로그·지표·추적, 승격·롤백 모델을 공유한다.
- B. **관리형·서버리스 혼합**: web/API는 App Runner나 Lambda 계열,
  WebSocket·worker·crawler만 ECS에 둔다. 서비스별 운영 모델은
  달라지지만 일부 초기 인프라 작업을 줄일 수 있다.
- C. **EC2 중심**: Auto Scaling Group과 직접 관리하는 인스턴스에서
  컨테이너를 운영한다. 런타임 제어권은 높지만 패치·용량·장애 운영 책임도
  늘어난다.
- X. Other (please specify)

[Answer]:

## Q5. 웹 셸·워크스페이스 UI·일반 업무 API

이 선택은 이미 승인되었으며 전체 구조 안에서 그대로 유지한다.

- A. **채택 — Next.js 16 웹 셸 + 프레임워크 중립 React 기능 UI +
  NestJS modular monolith API**: Next.js는 승인된 UI, App Router,
  SSR/RSC, metadata와 얇은 web adapter를 소유한다. 경력·프로필·커뮤니티·
  콘텐츠·워크스페이스의 업무 규칙, 권한과 영속성은 Fastify adapter,
  DTO validation, OpenAPI, service/repository를 사용하는 NestJS
  `platform-api`로 이전한다. React 기능 코드는 router·auth·API client를
  port로 받아 Vercel/Next.js 직접 결합을 최소화한다.
- B. 워크스페이스만 별도 React Router/Vite SPA로 배포한다.
- C. 전체 웹을 React Router/Vite 계열로 전환한다.
- X. Other (please specify)

[Answer]: A. 기존 승인 유지 — Next.js 16 웹 셸 + 프레임워크 중립 React 기능 UI + NestJS API

## Q6. 워크스페이스 실시간 협업

이 선택도 이미 승인되었다. 독립 개발 유닛이지만 초기에는 별도
마이크로서비스로 만들지 않는다.

- A. **채택 — NestJS Socket.IO + Hocuspocus v4/Yjs POC**:
  채팅·presence는 NestJS gateway, 문서·화이트보드는 같은
  `platform-api`의 collaboration module에 연결한 Hocuspocus/Yjs engine이
  담당한다. 모든 연결은 검증된 principal·room membership을 사용한다.
  저장 확인, 재시작 복구, 동시 편집 POC를 통과해야 하며 초기에는 Redis를
  넣지 않는다.
- B. NestJS Socket.IO + 자체 Yjs adapter를 재구현한다.
- C. 현재 raw Node workspace server를 강화해 별도 유지한다.
- X. Other (please specify)

[Answer]: A. 기존 승인 유지 — Hocuspocus POC

## Q7. 실시간 AI 면접 서버

현재 브라우저는 FastAPI WebSocket에 직접 연결하고 세션 ID를 보낸다.
목표 구조는 WebSocket upgrade 시 검증된 JWT를 확인하고, 면접 세션
소유권을 다시 확인해야 한다. 실시간 음성 hot path와 보고서·URL 작업을
같은 실행 흐름에 두지 않는다.

- A. **권장 — FastAPI 전용 realtime runtime**:
  ALB/ECS Fargate의 `interview-runtime`이 HTTP/WebSocket, STT/TTS와
  실시간 턴 처리를 담당한다. 프레임 단위 음성 경로는 명시적 비동기
  상태 머신으로 처리하고 LangGraph·SQS 왕복을 넣지 않는다. 재연결 가능한
  세션 상태는 PostgreSQL에 명시적으로 저장하고, task 수평 확장에 실제
  필요성이 입증될 때만 Redis를 추가한다. 보고서와 장시간 분석은
  `ai-job-worker`로 넘긴다.
- B. **LiveKit media plane + Python agent runtime**:
  오디오 연결·재연결은 LiveKit에 맡기고 Python service는 AI agent와
  세션 도메인을 담당한다. 미디어 운영은 전문화되지만 외부 서비스 의존,
  비용과 전환 POC가 추가된다.
- C. **NestJS WebSocket edge + Python AI 내부 서비스**:
  브라우저 연결은 `platform-api`가 받고 음성·모델 호출을 Python으로
  전달한다. 단일 인증 edge는 얻지만 실시간 경로에 네트워크 hop과
  이중 backpressure가 생긴다.
- X. Other (please specify)

[Answer]:

## Q8. 채용공고 URL 파싱·공개 저장소·이력서 분석·크롤러

현재 임의 URL fetch와 LLM 추출이 실시간 AI 서비스 요청 안에서 실행된다.
목표 구현은 `http/https`만 허용하고, DNS와 모든 redirect 목적지의
public IP 여부, timeout, 응답 크기·content type, 허용 도메인 정책을
검사해야 한다. 실패를 `success: true` 빈 결과로 숨기지 않는다.

- A. **권장 — 비동기 content-ingestion pipeline**:
  `platform-api`가 요청과 권한을 검증하고 job을 만든 뒤 SQS에 보낸다.
  `ai-job-worker`가 안전한 fetch, parser adapter, LLM 구조화 추출,
  provenance·quality·명시적 오류 결과를 저장한다. UI는 job 상태를
  polling/SSE로 받는다. 예약 crawler는 EventBridge Scheduler가 실행하는
  `crawler-task`이며 같은 `content-ingestion` 코어와 공급자 adapter를
  재사용한다.
- B. **동기 API 유지**: FastAPI가 URL fetch·파싱·LLM 결과가 끝날 때까지
  HTTP 요청을 유지한다. UI 흐름은 단순하지만 외부 지연, timeout,
  retry와 실시간 면접 자원 경합이 남는다.
- C. **독립 ingestion service**: URL 파싱과 crawler를 별도 장기 실행
  서비스로 분리하고 API를 노출한다. 독립 확장은 가능하지만 현재 규모에서
  queue consumer보다 운영 경계가 하나 더 생긴다.
- X. Other (please specify)

[Answer]:

## Q9. AI 오케스트레이션에서 LangGraph의 정확한 범위

기존 “제한적 LangGraph” 승인을 유지하되 실시간 음성 hot path에는
적용하지 않는 것으로 범위를 명확히 한다.

- A. **채택 — 제한적 LangGraph + 명시적 realtime 상태 머신 + SQS**:
  LangGraph는 면접 계획 생성, 중단·재개가 필요한 고수준 세션 단계,
  보고서 생성·재처리처럼 그래프 checkpoint의 이점이 있는 흐름에만 쓴다.
  음성 frame, STT partial, TTS streaming, WebSocket heartbeat와 즉시
  backpressure는 명시적 Python 상태 머신이 처리한다.
- B. LangGraph를 제거하고 모든 흐름을 명시적 Python 상태 머신과
  SQS worker로 구현한다.
- C. AWS Step Functions를 주요 AI 오케스트레이터로 사용한다.
- X. Other (please specify)

[Answer]: A. 기존 승인 범위 구체화 — 제한적 LangGraph는 고수준·재개 가능 흐름에만 사용

## Q10. 서비스 간 동기·비동기 통신

- A. **권장 — REST/OpenAPI + 필요한 곳만 SQS/EventBridge**:
  즉시 사용자 응답은 버전 고정 REST/OpenAPI, 보고서·URL 분석·재처리는
  SQS command, 일정과 느슨한 도메인 통지는 EventBridge를 사용한다.
  Step Functions는 보상·다단계 재시도가 실제로 입증된 흐름에만 추가하고
  gRPC와 이벤트 우선 전면 전환은 하지 않는다.
- B. 대부분을 동기 REST로 유지하고 각 서비스 내부 job runner를 사용한다.
- C. 도메인 변경을 기본적으로 이벤트로 발행하는 event-first 구조로 간다.
- X. Other (please specify)

[Answer]:

## Q11. 데이터·API·이벤트 계약의 권한

- A. **권장 — 독립 계약 유닛**:
  `database-contracts`만 DDL과 migration을 변경하고, 도메인별 소유
  table/repository를 명시한다. OpenAPI, WebSocket/Socket.IO message,
  SQS/EventBridge event와 안정된 error envelope는 language-neutral
  schema로 버전 관리한다. TypeScript/Python 모델은 생성 또는 drift
  검사하며 follower schema와 runtime DDL을 제거한다.
- B. 현재 `web` Prisma를 계속 DB 권한으로 두고 다른 계약만 분리한다.
- C. 서비스별 데이터베이스와 migration 권한으로 즉시 분리한다.
- X. Other (please specify)

[Answer]:

## Q12. 사용자·서비스 인증 권한

- A. **권장 — Amazon Cognito 목표 + 단계적 전환**:
  Cognito User Pool을 사용자 신원 권한으로 두고, HTTP·WebSocket·Socket.IO·
  Yjs가 같은 검증된 principal 계약을 사용한다. 각 서비스는 신뢰되지 않은
  `x-user-id`가 아니라 OIDC JWT와 resource ownership/membership을
  검증한다. 서비스 간 호출은 환경별 IAM role 또는 서명된 내부 주체를
  사용하고, 이번 범위에는 MFA·Cedar/OPA 같은 추가 체계를 기본 도입하지
  않는다.
- B. Supabase Auth를 유지하고 애플리케이션·인프라만 AWS로 이전한다.
- C. Auth.js/자체 세션 또는 다른 관리형 인증 공급자를 권한으로 둔다.
- X. Other (please specify)

[Answer]:

## Consolidated Summary Confirmation

모든 빈 답변과 후속 모호성 해소가 끝난 뒤, 변경된 상위 요구사항과 메모리를
동기화하고 Application Design 산출물을 생성한다.

- A. Looks correct — Generate the artifacts from these answers
- B. Request changes — Revise one or more answers before generation
- X. Other (please specify)

[Answer]:
