# Application Design 질문지

## 목적과 이미 고정된 조건

이 질문지는 `requirements.md`, `stories.md`, `architecture.md`,
`component-inventory.md`, `team-practices.md`를 바탕으로 목표 애플리케이션
경계를 확정한다. 다음 사항은 이미 승인되었으므로 다시 묻지 않는다.

- 승인된 UI/UX와 의도된 기능은 보호하되 현재 코드는 정답으로 취급하지 않는다.
- 결함·미완성·불안전·죽은 레거시는 증거에 따라 개선하거나 제거한다.
- EKS·Kubernetes·Helm은 제외한다.
- 합성 데이터만 사용한다.
- 한 AWS 계정 안에서 `dev / staging / production-like`를 논리 격리한다.
- 단계적으로 전환하고, 하나의 스키마·마이그레이션 권한을 둔다.
- 현재 확정 인력 2명이 운영 가능한 규모를 우선한다.

## Q1. 목표 애플리케이션과 배포 경계

현재 네 워크로드를 어떤 목표 구조로 가져갈까요?

- A. **권장 — 4개 배포 단위의 하이브리드 모듈 구조**:
  `web`은 Next.js UI/SSR과 얇은 web adapter, `platform-api`는 일반 업무
  REST와 실시간 협업을 가진 NestJS modular monolith, `ai-interview`는
  Python AI·음성 서비스, `crawler`는 예약 배치로 둔다. 현재
  `workspace-server`는 `platform-api`의 collaboration module로 흡수한다.
  내부 경계는 강하게 정리하되 POC나 측정으로 필요성이 입증되기 전에는
  더 쪼개지 않는다.
- B. **더 크게 통합**: 가능한 기능을 `web`에 합쳐 2개 안팎의 배포 단위로
  줄이고 AI·실시간의 일부만 별도 프로세스로 둔다.
- C. **더 잘게 분리**: 경력·커뮤니티·면접·협업·콘텐츠 등을 독립
  마이크로서비스 또는 서버리스 서비스로 나눈다.
- X. Other (please specify)

[Answer]:

## Q2. AWS 실행 환경의 중심

EKS 없이 네 런타임을 AWS에서 어떤 방식으로 운영할까요?

- A. **권장 — ECS Fargate 중심**: CloudFront/ALB 뒤에서 `web`, AI,
  실시간 서비스를 컨테이너로 실행하고, 크롤러는 EventBridge Scheduler가
  일회성 Fargate Task를 실행한다. 하나의 이미지 빌드·승격·롤백 모델을
  공유한다.
- B. **관리형·서버리스 혼합**: 웹/API는 App Runner 또는 Lambda 계열을
  우선하고, 장기 연결이나 배치만 별도 관리형 런타임에 둔다. 서비스별
  운영 방식이 달라지는 대신 초기 인프라 부담을 줄인다.
- C. **EC2 중심**: Auto Scaling Group과 직접 관리하는 인스턴스에서
  컨테이너 또는 프로세스를 운영해 제어권을 높인다.
- X. Other (please specify)

[Answer]:

## Q3. 사용자 인증 권한의 목표

Supabase Auth를 포함한 현재 분산 신원을 어떤 목표로 수렴할까요?

- A. **권장 — Amazon Cognito 목표 + 단계적 전환**: Cognito User Pool을
  목표 사용자 권한으로 두고, HTTP·WebSocket·Socket.IO·Yjs가 같은 검증된
  principal 계약을 사용한다. 현재 로그인 방식은 합성 동등성 POC 동안
  어댑터로 보호하며 GitHub 로그인 등 동등성이 확인된 항목만 전환한다.
- B. **Supabase Auth 유지**: 애플리케이션과 인프라만 AWS로 옮기고
  인증은 계속 Supabase를 권한으로 사용한다.
- C. **별도 인증 계층**: Auth.js/자체 세션 또는 다른 관리형 인증
  공급자를 권한으로 선택한다.
- X. Other (please specify)

[Answer]:

## Q4. 단일 스키마·마이그레이션 권한의 구현 위치

하나의 권한을 실제 저장소 구조에서 어디에 둘까요?

- A. **권장 — 독립 `database-contract` 패키지**: 현재 Prisma 모델과
  마이그레이션을 검증된 출발점으로 옮기고 이 패키지만 DDL을 변경한다.
  각 도메인은 소유 테이블과 repository를 가지며 TypeScript/Python
  follower 모델은 생성 또는 drift 검사한다.
- B. **`web`의 Prisma를 계속 권한으로 유지**: 다른 워크로드는
  `web`에서 생성한 계약을 따르되 스키마 소유 위치는 현재와 같이 둔다.
- C. **서비스별 데이터베이스로 즉시 분리**: AI·협업·콘텐츠가 각자
  데이터베이스와 마이그레이션을 소유하고 API/event로만 통합한다.
- X. Other (please specify)

[Answer]:

## Q5. 서비스 간 통신과 비동기 처리

사용자 요청과 장시간 작업을 어떤 기본 패턴으로 나눌까요?

- A. **권장 — 필요한 곳만 비동기화**: 즉시 결과가 필요한 경계는
  버전 고정 REST/OpenAPI, 보고서·알림·크롤러·재처리는 SQS, 도메인 통지와
  일정은 EventBridge를 사용한다. Step Functions는 보상·재시도가 필요한
  다단계 흐름에서만 채택하고 gRPC는 도입하지 않는다.
- B. **REST 중심**: 대부분 동기 REST 호출로 단순화하고 장시간 작업도
  애플리케이션 내부 job 처리로 해결한다.
- C. **이벤트 우선**: 도메인 간 변경을 기본적으로 이벤트로 발행하고
  각 서비스가 비동기 구독하도록 설계한다.
- X. Other (please specify)

[Answer]:

## Q6. 웹 셸·워크스페이스 UI·일반 업무 API의 프레임워크 경계

현재 `web`은 Next.js 14.2.14이며 62개 `page.tsx`, 117개 Route Handler,
Next.js API를 참조하는 약 290개 파일을 가진다. Route Handler는 약
17,198줄이고 103개가 인증 또는 DB에 직접 결합되어 있으나 명시적 입력
검증이 확인된 파일은 약 11개다. 워크스페이스만 보아도 70개 UI 파일 중
57개가 Client Component이고, 19개만 Next.js API를 직접 참조한다. 반면
워크스페이스 HTTP API는 38개·6,281줄이며 별도 raw Node 실시간 서버도
1,483줄이다. **따라서 워크스페이스 화면이 넓다는 이유로 Next.js
full-stack을 유지하지 않는다. 화면 호스트와 업무 백엔드를 실제로
분리하는 대규모 리팩터링을 채택한다.**

- A. **권장 — Next.js 16 웹 셸 + 프레임워크 중립 React 워크스페이스 UI
  + NestJS modular monolith API**: Next.js는 승인된 UI, App Router,
  SSR/RSC, metadata와 얇은 web adapter만 소유한다. 워크스페이스 React
  기능은 `features/workspace` 경계에서 라우터·인증·API client를 port로
  받아 Next.js 직접 결합을 최소화하되, 동일 제품의 한 웹 셸에서
  렌더링한다. 워크스페이스 38개 API를 포함한 117개 Route Handler의
  업무 규칙·권한·영속성은 경력·커뮤니티·워크스페이스·콘텐츠 module을
  가진 하나의 NestJS API로 이전한다. NestJS는 Fastify adapter, DTO
  validation, OpenAPI, service/repository와 동일 오류 계약을 사용한다.
  Next.js와 NestJS는 각각 ECS Fargate에 자체 호스팅한다.
- B. **워크스페이스만 React Router/Vite SPA로 분리 + NestJS API**:
  워크스페이스 UI도 Next.js에서 떼어 별도 배포한다. 프런트 경계는 더
  선명하지만 로그인·라우팅·디자인 시스템·관측·릴리스가 중복되는
  microfrontend 운영 비용이 생기며, 현재 두 명의 팀에는 독립 배포
  필요성이 입증되지 않았다.
- C. **전체 웹을 React Router 8/Vite + NestJS API로 전환**:
  Next.js를 완전히 제거해 가장 호스팅 중립적인 SPA/SSR 구조를 만든다.
  대신 워크스페이스뿐 아니라 62개 route, metadata, SSR, 인증,
  navigation을 모두 다시 설계해야 하므로 제품 전체 프런트 전환을
  의도할 때 선택한다.
- X. Other (please specify)

TanStack Start는 full-stack SSR·server function을 제공하지만 현재 RC이고,
Astro는 content-driven island 구조라 상호작용 중심 워크스페이스의 전체
프레임워크 후보에서는 제외한다.

[Answer]: A. 권장안 채택 — Next.js 16 웹 셸 + 프레임워크 중립 React 워크스페이스 UI + NestJS API

## Q7. 워크스페이스 실시간 협업 엔진

워크스페이스 UI는 Q6의 웹 앱에 두고, 일반 workspace API와 Socket.IO는
Q6의 NestJS `WorkspaceModule`에 둔다. 현재 client-asserted ID, 전체 허용
CORS, mock auth, 공유-secret callback과 follower Prisma drift를 제거하면서
Yjs 문서·화이트보드 동기화 엔진을 무엇으로 가져갈까요?

- A. **권장 — NestJS Socket.IO + Hocuspocus v4/Yjs POC**:
  채팅·presence는 NestJS gateway와 같은 인증·멤버십·오류 계약을 사용하고,
  문서·화이트보드는 Yjs 전용 Hocuspocus engine을 같은 Node 서비스의
  collaboration module에 연결한다. Hocuspocus의 auth hook, generic DB
  persistence와 향후 Redis extension을 활용하되 BlockNote·Excalidraw,
  room-scoped token, 저장 확인·재시작 복구·동시 편집 동등성 POC를 통과할
  때만 채택한다. 초기 20개 연결에는 Redis를 넣지 않는다.
- B. **NestJS Socket.IO + 자체 Yjs adapter 재구현**:
  현재 `y-websocket` wire contract를 보존하면서 인증, incremental update
  저장, snapshot compaction, reconnect와 room lifecycle을 직접 설계한다.
  제어권은 가장 크지만 현재 448줄 custom Yjs 코드보다 더 많은 정확성·
  장애·부하 시험과 유지보수가 필요하다.
- C. **현재 raw Node 실시간 서버 강화**:
  일반 API와 분리된 `http + Socket.IO + ws/Yjs` 프로세스를 유지하고
  middleware·schema·repository를 직접 분리한다. 전환량은 가장 작지만
  일반 업무 API와 인증·관측·배포 규칙이 다시 갈라진다.
- X. Other (please specify)

[Answer]: A. Hocuspocus POC (Recommended)

## Q8. AI 면접 오케스트레이션

FastAPI 안에 AI 흐름을 모두 직접 구현하는 대신 어떤 오케스트레이션 구조를
사용할까요?

- A. **권장 — FastAPI + 제한적 LangGraph + SQS Worker**: FastAPI는
  HTTP/WebSocket 경계만 담당하고, LangGraph는 면접 턴의 분기·상태·재시도·
  중단·재개에만 사용한다. 오래 걸리는 보고서 생성과 재처리는 SQS 기반
  worker로 분리한다. Step Functions는 후속 POC에서 다단계 AWS 보상 흐름이
  실제로 필요할 때만 추가한다.
- B. **명시적 Python 상태 머신 + SQS Worker**: LangGraph 없이 현재 도메인
  상태 머신을 정리해 직접 구현한다. 프레임워크 종속성과 추상화는 줄지만
  checkpoint·재개·그래프 관측 기능을 직접 만들어야 한다.
- C. **AWS Step Functions 중심**: 면접·보고서의 주요 단계를 Step Functions로
  오케스트레이션하고 FastAPI는 시작·조회 경계로 축소한다. AWS 운영 증거는
  강하지만 실시간 음성·대화 턴에는 지연과 상태 연동 복잡도가 커질 수 있다.
- X. Other (please specify)

[Answer]: A. LangGraph 제한 도입 (Recommended)

## Consolidated Summary Confirmation

모든 답변과 후속 모호성 해소가 끝난 뒤 아래 확인을 진행한다.

- A. Looks correct — Generate the artifacts from these answers
- B. Request changes — Revise one or more answers before generation
- X. Other (please specify)

[Answer]:
