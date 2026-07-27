# AWS Debut Modernization Initiative Brief

## Executive Recommendation

**판정: CONDITIONAL GO — Inception의 Reverse Engineering으로 진행**

현재 실행 가능한 UI/UX와 의도된 기능을 보존하면서 코드, 애플리케이션 아키텍처, CI/CD, AWS 인프라와 운영 체계를 전면 현대화한다. 이 이니셔티브는 “기술을 많이 도입한 데모”가 아니라, 문제→대안→결정→구현→검증→운영 결과를 재현 가능한 증거로 연결하는 4–8주 목표의 Brownfield 프로그램이다.

진행 승인은 다음 조건을 전제로 한다.

1. 제품 코드 변경 전에 전체 현재 상태와 UI·기능·데이터·통합 회귀 기준선을 승인한다.
2. 기능 동등성, 실제 개인정보, UI/UX 변경, 핵심 POC 실패, 4–8주 불가능 판정은 즉시 사용자 재승인 gate를 연다.
3. 현재 2인 core team의 주 84시간 planned capacity만 일정에 반영하고 후발 2명은 onboarding 전까지 제외한다.
4. 코드와 GitHub로 Reverse Engineering을 시작하고 AWS·외부 공급자·DNS 권한은 관련 gate 전에 확인한다.

## Problem and Intended Outcomes

바이브 코딩으로 빠르게 구현된 현재 제품은 코드 구조, 변경 영향, 테스트, 배포, 장애 대응과 AWS 운영 판단을 일관되게 설명하거나 재현하기 어렵다. 이 문제를 다음 세 결과로 전환한다.

| 가치 원칙 | 완료 결과 |
|---|---|
| 검증 가능한 엔지니어링 | 요구사항·설계·코드·테스트 추적성, 전체 route 기준선, 반복 가능한 quality gate |
| 운영 가능한 AWS 전환 | IaC, 환경 승격, 관측, 보안, 비용, 백업·복구와 rollback이 있는 prod-like 운영 체계 |
| 설명 가능한 포트폴리오 | 채택·탈락 근거와 전후 지표를 포함한 현대화 사례 및 재현 가능한 데모 |

## Investment and Validation Basis

제품 경쟁·시장 규모를 위한 `competitive-analysis.md`는 사용자 결정으로 생성하지 않았다. 이 Brownfield intent의 투자 근거는 신규 시장 가설이 아니라 누적 기술 부채, AWS 전환 필요, 수동 전달·운영 위험, 기능 보존 증거 부족과 DevOps·AWS 전문성 증명이다.

Market Research 생략으로 빠진 build-vs-buy 판단은 `feasibility-assessment.md`의 가중 평가 모델과 Application Design의 실시간·음성·인증·데이터·AI POC 및 ADR로 승계한다. 따라서 시장 조사 생략은 공급자 비교 생략을 뜻하지 않는다.

## Scope Boundary

| In Scope — 모두 최종 Must | Out of Scope — 별도 승인 없이는 재개방 금지 |
|---|---|
| 네 워크로드와 모든 코드 영역의 전수 조사 및 유지/리팩터링/교체 판정 | 신규 제품 기능, 사용자 여정·카피·브랜딩·레이아웃 재설계 |
| 전체 route·viewport 시각 기준선, 핵심 E2E, API·이벤트·데이터 계약 | EKS, Kubernetes 전용 운영, Helm, 클러스터 애드온 |
| 사용자 여정별 수직 슬라이스와 공통 엔지니어링 기반 | 실제 개인정보·실제 면접 음성·녹취·이력서·채팅 |
| AWS 실행·네트워크·환경·전달·관측·보안·복구·비용 기반 | 다중 계정 랜딩존 실제 구축, 멀티리전 active-active |
| IaC, GitHub OIDC, staging 자동·prod-like 수동 승인 CI/CD | 인증 취득, 제품 시장·경쟁사 조사 |
| 레거시를 활성 트리·배포물에서 제거하고 Git 태그/보관 브랜치만 유지 | 근거 없는 마이크로서비스·고급 플랫폼 선결정 |

개인 단일 AWS 계정 안에서 `dev / staging / prod-like`를 논리적으로 격리하고, 멀티 계정 전환 구조·조건은 설계 증거로 남긴다.

## Concept and User Experience Contract

`wireframes.md`와 `user-flow.md`는 미래 디자인이 아니라 As-Is 동등성 계약이다.

- 비-API `page.tsx` 62개를 `R001`~`R062`로 1:1 추적한다.
- 1440px 데스크톱을 우선 캡처하고 실제 CSS 분기점을 조사해 모바일·태블릿 기준을 제품 코드 변경 전에 추가 승인한다.
- 정상, 로딩, 빈 데이터, 오류, 인증·권한, 해당 실시간 연결 끊김·재연결 상태를 합성 fixture로 검증한다.
- 렌더링·사용자 상호작용은 변경하지 않는다. 내부 UI 코드는 시각·E2E 동일성을 통과할 때만 리팩터링한다.
- `/auth/login`, `/auth/signup` 참조와 admin·test·alias·legacy 후보는 자동 수정하지 않고 Reverse Engineering에서 운영 의도와 도달성을 판정한다.
- 시각 결과를 바꾸지 않는 의미 구조·키보드·포커스·스크린리더 개선은 WCAG 2.2 AA 방향으로 검증한다.

## Feasibility and Risk Position

`feasibility-assessment.md`와 `constraint-register.md`는 기술적 가능성을 인정하되 일정·기준선·고위험 공급자 이전을 조건으로 둔다.

| 최상위 위험 | 심각도 | 필수 완화·중단 조건 |
|---|---:|---|
| 약 16만 줄·4개 워크로드를 4–8주에 전면 현대화 | Critical | Reverse Engineering 재추정; 품질 축소 전 일정 재승인 |
| 테스트 기준선 부족으로 UI·기능 회귀 | Critical | 제품 코드 변경 전 MOD-001~004 승인 |
| 실시간·음성·인증·데이터 기능 동등성 실패 | High | 동일 계약 POC; 실패 시 공급자 유지 또는 별도 승인 |
| 단일 계정 격리·감사 한계 | High | prod-like 표기, 논리 격리, 멀티 계정 전환 조건 |
| bus factor 1과 집중 근무 피로 | Critical/High | 교차 리뷰·pair/mob·격주 capacity gate·40h fallback |
| 실제 개인정보 또는 Critical/High 보안 발견 | High/Blocker | 관련 작업·merge·deploy 중단 후 별도 승인 |

EKS는 현재 intent에서 제외되어 모든 downstream 설계·리소스·파이프라인 후보에서 금지한다.

## Team and Delivery Plan

- **현재 실행팀**: 사용자(Backend/Data + Cloud/DevOps/Security)와 팀원 1명(Frontend/Product + AI/Realtime).
- **용량**: 각 60h nominal 중 42h만 계획하여 합계 84h/주. 2주마다 지속 가능성을 재승인한다.
- **Topology**: 하나의 stream-aligned team. 고위험 POC·아키텍처·복구·onboarding은 pair/mob, 나머지는 solo + 인간 교차 리뷰.
- **후발 2명**: 합류일 미정, 현재 0h. 합류 시 skill check·AI-DLC onboarding·첫 Bolt pair 후 책임을 배정한다.
- **AI 실행**: 필요 시 `gpt-5.6-sol`, reasoning `high`의 분리 executor/reviewer가 동일 AI-DLC 계약을 따른다. 인간 최종 승인을 대체하지 않는다.
- **인간 검토**: AWS 목표 아키텍처, 인증·데이터 rollback, 보안 위협 모델, 배포·복구의 4개 멘토 검토 창을 관련 gate 전에 요청한다. 미참여 시 이를 인간 독립 리뷰로 표기하지 않는다.
- **공식 기록**: AI-DLC record와 GitHub issue/PR. 구두 결정은 같은 날 반영한다.

## Handoff to Inception

Reverse Engineering은 다음 순서로 시작한다.

1. 네 워크로드의 코드·route·API·데이터·통합·배포·비밀정보·테스트·운영 인벤토리와 도달성 지도를 작성한다.
2. 62개 page route의 build·접근·redirect·인증·데이터 의존성과 운영/alias/internal/test/legacy/defect disposition을 판정한다.
3. UI·기능·계약 기준선과 실제 breakpoint 후보를 만든 뒤 제품 코드 변경 전에 승인받는다.
4. 현재 2인 capacity, 결합도, 의존성으로 MOD-001~052를 재추정하고 4–8주 가능 여부를 재승인한다.
5. GitHub 접근은 즉시 사용하고 AWS·외부 공급자·DNS 권한은 관련 POC/Infrastructure/Deployment gate 전에 확인한다.

## Source Traceability

- Intent: `intent-statement.md`, `stakeholder-map.md`
- Feasibility: `feasibility-assessment.md`, `constraint-register.md`, `raid-log.md`
- Scope: `scope-document.md`, `intent-backlog.md`
- Team: `team-assessment.md`, `skill-matrix.md`, `mob-composition.md`
- Concept: `wireframes.md`, `user-flow.md`
- Market decision: `market-research-questions.md`; optional `competitive-analysis.md` was skipped
- Handoff decisions: `approval-handoff-questions.md`
