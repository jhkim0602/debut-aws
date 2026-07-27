# Application Design 질문지 — 전체 워크로드·병렬 개발 개정본

## 1. 목적

이 질문지는 기존 제품의 승인된 UI/UX와 의도된 기능을 유지하면서
`web`, 일반 업무 API, 실시간 워크스페이스, 실시간 AI 면접, 보고서 생성,
채용공고 URL 파싱, 공개 저장소·이력서 분석, 예약 크롤러, 데이터 계약,
CI/CD와 AWS 실행 경계를 함께 확정한다.

현재 코드의 디렉터리 수를 그대로 서비스 수로 옮기지 않는다. 배포 단위와
개발 단위를 구분하여, 불필요한 마이크로서비스 운영은 만들지 않으면서도
각 유닛을 독립적인 변경 흐름에서 병렬 개발할 수 있게 설계한다.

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
2026-07-27 확정 답변 뒤 Requirements, Stories, Team Practices와 상위
AI-DLC 메모리에 변경 제어로 동기화했다.

- ~~한 AWS 계정 안에서 `dev / staging / production-like`를 논리 격리한다.~~
- ~~현재 확정 인력 2명이 운영 가능한 규모를 최우선으로 한다.~~

대신 로컬 개발은 빠른 피드백과 쉬운 재현을 우선하고, AWS 운영 환경은
Q3에서 별도 결정한다. 설계 규모는 현재 인원수에 맞춰 결합시키지 않고,
현재·추후 팀원과 AI 작업자가 경계가 분명한 유닛을 동시에 구현할 수 있는
구조를 우선한다. 다만 병렬 개발을 이유로 서비스별 DB나 네트워크 경계를
무조건 추가하지는 않는다.

## 4. Git 전략 고정 결정 철회와 후속 단계 위임

Application Design에서는 Git 전략을 확정하지 않는다. 앞서 제안한
trunk-based flow, 브랜치·worktree 단위, PR 강제, squash merge,
`CODEOWNERS`, merge queue와 path 기반 CI는 모두 **고정 결정에서
철회**한다.

이 단계는 병렬 구현이 가능한 애플리케이션·데이터·계약 경계와 독립 시험
가능성까지만 정한다. Git 전략은 다음 단계에 위임한다.

- **Units Generation**: 실제 개발 유닛과 소유 경계를 확정한다.
- **Delivery Planning**: 유닛 의존성, 병렬 작업 묶음, 변경 크기와 통합
  순서를 설계하고 Git workflow 후보를 비교한다.
- **CI Pipeline**: 승인된 workflow에 맞춰 PR 규칙, branch/ruleset,
  필수 검사, merge 방식, `CODEOWNERS`와 merge queue 적용 여부를
  최종 확정하고 구현한다.
- **Deployment Pipeline**: 병합 이후 환경 승격과 rollback 규칙을
  확정한다.

따라서 이 질문지의 승인만으로 특정 Git flow나 PR merge 방식이 자동
채택되지 않는다.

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

[Answer]: A. 권장안 채택 — 5개 배포 단위

## Q2. 병렬 개발을 위한 저장소·개발 유닛 경계

배포 단위와 별개로 여러 개발 유닛을 동시에 구현할 수 있는 코드 경계를
어떻게 구성할까요?

- A. **권장 — 하나의 polyglot monorepo + 8개 소유 유닛**:
  `web-shell`, `platform-domains`, `workspace-collaboration`,
  `interview-runtime`, `ai-jobs`, `content-ingestion`,
  `data-contracts`, `delivery-platform`으로 나눈다. 각 유닛은 public
  entrypoint, 소유 경계와 독립 테스트 fixture를 갖고, 통신은 버전이
  지정된 OpenAPI·JSON Schema·event·DB 계약만 사용한다.
  TypeScript와 Python은 각자의 workspace와 lockfile 권한을 유지한다.
- B. **multi-repo**: 배포 단위별 저장소와 파이프라인을 완전히 분리한다.
  독립성은 가장 크지만 이번 전환 중 원자적 계약 변경, 전체 E2E,
  AI-DLC 기록과 버전 조합 관리가 어려워진다.
- C. **단일 소스 트리만 정리**: 현재 최상위 폴더는 유지하고 공유 계약과
  소유권 메타데이터만 추가한다. 이동 비용은 적지만 도메인 경계가
  다시 디렉터리 관례에만 의존할 수 있다.
- X. Other (please specify)

[Answer]: A. 권장안 채택 — polyglot monorepo와 8개 소유 유닛

## Q3. 개발 편의와 AWS 환경·계정 경계

로컬 개발은 Docker Compose·testcontainers·stub/fixture로 단순하게
유지한다. AWS에는 기업형 landing zone을 만들지 않고 전체 워크로드를
실행할 수 있는 최소 계정 구조만 선택한다.

- A. **사용자 선택 — 단일 AWS 계정의 하나의 공유 실행 환경**:
  AWS Organizations, Control Tower, 별도 dev/staging/production-like
  계정을 만들지 않는다. 하나의 계정·주 리전·VPC 안에서 `web`,
  `platform-api`, `interview-runtime`, worker, crawler, database와
  공통 운영 자원을 모두 실행한다. 리소스 충돌과 비용 추적을 위한 최소
  이름 prefix·tag·IaC stack 경계만 두며, production 수준의 환경 복제와
  승격 체계는 이번 범위에서 강제하지 않는다. IaC 입력과 컴포넌트 경계는
  필요할 때 다중 계정으로 옮길 수 있게 유지한다.
- B. **단일 계정 내 여러 환경 복제**:
  한 계정 안에 dev·staging·production-like 자원을 각각 복제하고 논리
  격리한다. 검증 경로는 늘지만 비용과 환경 관리가 복잡해진다.
- C. **다중 계정**:
  AWS Organizations 아래 staging과 production-like 또는
  dev·staging·production-like 계정을 분리한다.
- X. Other (please specify)

[Answer]: A. 단일 AWS 계정·하나의 공유 실행 환경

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

[Answer]: A. 권장안 채택 — ECS Fargate 중심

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

[Answer]: A. 권장안 채택 — FastAPI 전용 realtime runtime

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

[Answer]: A. 권장안 채택 — 비동기 content-ingestion pipeline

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

[Answer]: A. 권장안 채택 — REST/OpenAPI와 필요한 곳만 SQS/EventBridge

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

[Answer]: A. 권장안 채택 — 독립 계약 유닛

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

[Answer]: A. 권장안 채택 — Amazon Cognito 목표와 단계적 전환

## Q13. AI 모델·음성 공급자의 AWS 목표

Bedrock은 질문 생성·꼬리질문·평가·보고서·콘텐츠 구조화에 사용하는
foundation model 접근 계층으로 사용한다. 한국어 실시간 음성은 현재
지원 범위와 품질이 별개이므로 STT·TTS를 구분해 결정한다.

- A. **권장 — Bedrock-first AWS AI**:
  질문 생성, 꼬리질문, 답변 평가, 보고서와 채용공고·이력서·저장소
  구조화는 Amazon Bedrock의 Converse/streaming adapter로 수렴한다.
  한국어 STT는 Amazon Transcribe Streaming, TTS는 Amazon Polly를
  동일 합성 시나리오에서 품질·지연 POC한 뒤 채택한다. 기존
  Gemini·OpenAI·Google Speech는 동등성 전환 adapter로만 유지하고,
  승인된 POC를 통과한 기능부터 활성 트리와 배포 구성에서 제거한다.
  Bedrock의 구체 모델은 한국어 품질·지연·비용·리전 가용성 scorecard로
  결정하고 도메인 코드에 model ID를 확산하지 않는다.
- B. **Hybrid**:
  텍스트 LLM 작업만 Bedrock으로 이전하고 현재 STT/TTS 공급자는 유지한다.
- C. **Provider-neutral 유지**:
  공급자 adapter만 정리하고 AWS 목표 공급자는 후속 POC까지 확정하지 않는다.
- X. Other (please specify)

[Answer]: A. 권장안 채택 — Bedrock-first, Transcribe Streaming과 Polly POC.
Q14 보강에 따라 동일 원칙을 자소서·이력서 coach, 포트폴리오
draft/patch/전체 생성과 URL·resume·repository 분석에도 capability별로
적용한다.

## Q14. Brownfield 경력 준비 기능의 명시적 보존 경계

소스 재추적 결과, 기존 `career` 영역은 단순 CRUD가 아니다. 자소서
문항별 AI 코칭·스트리밍, 복수 이력서와 active 이력서, 포트폴리오
생성·AI 편집·공개·내보내기·쇼케이스, 채용공고 URL 가져오기와
폴더·즐겨찾기·일정·첨부·면접 사전입력이 서로 연결되어 있다. 이 기능을
후속 단계에서 추측하지 않도록 어느 시점에 명시할까요?

- A. **권장 — 현재 Application Design에서 보강**:
  기존 사용자 흐름을 feature capability로 분해하고 U2의 업무·데이터
  소유권, D2의 짧은 대화형 AI streaming, U5의 장시간 durable AI job,
  U6의 안전한 URL·문서 ingestion 경계를 지금 확정한다. 상세 field
  validation과 business rule은 Functional Design에서 이어서 정의한다.
- B. **Functional Design으로 전부 위임**:
  현재는 `career` 한 모듈로만 남기고 이후 유닛별 상세 설계에서 소스를
  다시 읽는다. 현재 Units Generation에서 기능이 빠질 위험이 있다.
- C. **현재 명시된 일부만 유지**:
  이력서 정규화·포트폴리오 표시·채용공고 URL 파싱만 보호하고 나머지
  brownfield 흐름은 처분 후보로 보낸다.
- X. Other (please specify)

[Answer]: A. 사용자 지시 “보강진행” — 현재 Application Design에서 기존 경력 준비 기능 전체를 명시적으로 보강

## Consolidated Summary Confirmation

모든 빈 답변과 후속 모호성 해소가 끝난 뒤, 변경된 상위 요구사항과 메모리를
동기화하고 Application Design 산출물을 생성한다.

- A. Looks correct — Generate the artifacts from these answers
- B. Request changes — Revise one or more answers before generation
- X. Other (please specify)

[Answer]: A. 사용자 승인 — 확정 답변으로 Application Design 산출물을 생성하고 다음 단계로 진행
