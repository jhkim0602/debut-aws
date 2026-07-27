# AWS Debut Unit of Work 의존성 DAG

## 1. 목적과 입력

이 문서는 15개 Unit of Work 사이의 의존 방향(DAG), 통합 지점,
병렬 개발 기회를 정의한다.

입력은 `components.md`, `component-methods.md`, `services.md`,
`component-dependency.md`, `decisions.md`, `requirements.md`,
`stories.md`다.

## 2. 의존성 DAG

```mermaid
flowchart TD
    DC["data-contracts (spec)"]
    CI["content-ingestion (library)"]
    PC["platform-core (service)"]
    RD["resume-document (service)"]
    CL["cover-letter-authoring (service)"]
    PP["portfolio-publishing (service)"]
    JA["job-application-tracking (service)"]
    JC["job-control (service)"]
    WC["workspace-collaboration (service)"]
    IR["interview-runtime (service)"]
    AJ["ai-jobs (service)"]
    WSC["web-shell-core (ui)"]
    WF["web-features (ui)"]
    DP["delivery-platform (packaging)"]
    CT["crawler-task (service)"]

    RD --> PC
    CL --> PC
    PP --> PC
    JA --> PC
    JC --> PC
    RD --> DC
    CL --> DC
    PP --> DC
    JA --> DC
    JC --> DC
    PC --> DC
    WC --> DC
    IR --> DC
    AJ --> DC
    CI --> DC
    WSC --> DC
    CT --> DC
    AJ --> CI
    CT --> CI
    WF --> WSC
    PP --> JC
    JA --> JC
    IR --> JC
```

텍스트 대체 설명: `data-contracts`는 모든 유닛의 schema 계약 의존 대상.
`platform-core`는 U2 domain modules의 NestJS 인프라 선행 조건.
`content-ingestion`은 `ai-jobs`와 `crawler-task`의 library 의존.
`web-features`는 `web-shell-core`의 adapter port에 의존.
`portfolio-publishing`, `job-application-tracking`, `interview-runtime`은
비동기 job을 `job-control`을 통해 위임.

## 3. 의존 edge 목록 (Directed: A depends on B)

| Consumer (A) | Provider (B) | Type | 이유 |
|---|---|---|---|
| platform-core | data-contracts | compile | schema/type import |
| resume-document | data-contracts | compile | schema/type |
| resume-document | platform-core | compile | NestJS module infra, identity |
| cover-letter-authoring | data-contracts | compile | schema/type |
| cover-letter-authoring | platform-core | compile | NestJS module infra |
| portfolio-publishing | data-contracts | compile | schema/type |
| portfolio-publishing | platform-core | compile | NestJS module infra |
| portfolio-publishing | job-control | application | job 위임 |
| job-application-tracking | data-contracts | compile | schema/type |
| job-application-tracking | platform-core | compile | NestJS module infra |
| job-application-tracking | job-control | application | URL import job 위임 |
| job-control | data-contracts | compile | schema/type |
| job-control | platform-core | compile | NestJS module infra |
| workspace-collaboration | data-contracts | compile | Principal schema |
| interview-runtime | data-contracts | compile | message/WS contract |
| interview-runtime | job-control | runtime | report-job port (network) |
| ai-jobs | data-contracts | compile | command/execution schema |
| ai-jobs | content-ingestion | compile | library import |
| content-ingestion | data-contracts | compile | canonical model schema |
| web-shell-core | data-contracts | compile | generated API client |
| web-features | web-shell-core | compile | adapter port 의존 |
| crawler-task | data-contracts | compile | schema |
| crawler-task | content-ingestion | compile | library import |
| delivery-platform | (none) | — | 독립 |

## 4. 병렬 개발 기회

의존성 전략은 **자유 병렬 + 주기적 통합**이다. 각 Unit이 임시 local
type으로 시작하고 통합 sprint에서 `data-contracts` canonical로 수렴한다.

### 완전 독립 Unit (상호 의존 없음)
- `delivery-platform` ↔ 모든 다른 Unit
- `workspace-collaboration` ↔ U2 domain modules
- `interview-runtime` ↔ U2 domain modules (runtime만 job-control port)
- `web-shell-core` ↔ backend Units

### 자유 병렬 가능한 그룹
1. **U2 domains**: resume-document, cover-letter-authoring,
   portfolio-publishing, job-application-tracking은 서로 의존 없음 →
   동시 개발 가능
2. **Workers**: ai-jobs, crawler-task는 서로 독립
3. **Frontend**: web-shell-core와 backend는 독립 (API contract mock)
4. **Infra**: delivery-platform은 언제든 병렬

### 통합 sprint 체크포인트
- 주기적으로 local type → U7 canonical drift를 검사
- contract 충돌은 통합 시 `data-contracts` Unit이 해결 (단일 DDL 권한)
- generated client/type 재생성으로 소비자 sync

## 5. 통합 지점과 계약

| 통합 지점 | Provider | Consumer(s) | 방식 |
|---|---|---|---|
| OpenAPI REST contract | data-contracts | web-*, platform-core, interview-runtime | generated client |
| PostgreSQL DDL | data-contracts | 모든 service Unit | versioned migration |
| SQS command schema | data-contracts | job-control → ai-jobs | JSON Schema |
| WebSocket message schema | data-contracts | interview-runtime ↔ web-features | versioned protocol |
| Socket.IO event schema | data-contracts | workspace-collaboration ↔ web-features | typed event |
| Principal/JWT schema | data-contracts | platform-core, workspace-collaboration, interview-runtime | shared type |
| content-ingestion API | content-ingestion | ai-jobs, crawler-task | library import |
| NestJS module registration | platform-core | U2 domain modules | DI container |
| job-control execution port | job-control | ai-jobs | private REST/OpenAPI |
| report-job port | job-control | interview-runtime | private REST/OpenAPI |

## 6. 금지 의존성

| 금지 edge | 이유 |
|---|---|
| U2 domain ↔ workspace-collaboration | §2에서 확정: U2↔U3 compile 0 |
| ai-jobs → job table 직접 write | job-control이 단일 소유자 |
| interview-runtime → SQS 직접 발행 | D3→D2 report-job port로만 위임 |
| web-features → next/navigation 직접 | adapter port만 의존 |
| 모든 Unit → DDL 직접 변경 | data-contracts만 DDL 권한 |

## 7. Machine-readable Edge Block

```yaml
units:
  - name: data-contracts
    kind: spec
    depends_on: []
  - name: content-ingestion
    kind: library
    depends_on: [data-contracts]
  - name: platform-core
    kind: service
    depends_on: [data-contracts]
  - name: resume-document
    kind: service
    depends_on: [data-contracts, platform-core]
  - name: cover-letter-authoring
    kind: service
    depends_on: [data-contracts, platform-core]
  - name: portfolio-publishing
    kind: service
    depends_on: [data-contracts, platform-core, job-control]
  - name: job-application-tracking
    kind: service
    depends_on: [data-contracts, platform-core, job-control]
  - name: job-control
    kind: service
    depends_on: [data-contracts, platform-core]
  - name: workspace-collaboration
    kind: service
    depends_on: [data-contracts]
  - name: interview-runtime
    kind: service
    depends_on: [data-contracts, job-control]
  - name: ai-jobs
    kind: service
    depends_on: [data-contracts, content-ingestion]
  - name: web-shell-core
    kind: ui
    depends_on: [data-contracts]
  - name: web-features
    kind: ui
    depends_on: [web-shell-core]
  - name: delivery-platform
    kind: packaging
    depends_on: []
  - name: crawler-task
    kind: service
    depends_on: [data-contracts, content-ingestion]
```
