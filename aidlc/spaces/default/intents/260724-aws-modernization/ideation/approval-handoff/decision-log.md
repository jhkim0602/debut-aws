# AWS Debut Modernization Ideation Decision Log

## Purpose and Provenance

이 로그는 Ideation의 `intent-statement.md`, `scope-document.md`, `intent-backlog.md`, 선택적으로 생략된 `competitive-analysis.md`, `feasibility-assessment.md`, `constraint-register.md`, `team-assessment.md`, `wireframes.md`와 관련 질문·지원 산출물에서 승인된 결정을 Inception 인수 계약으로 통합한다.

상태는 `Final`, `Conditional`, `Deferred`, `Skipped`를 사용한다. `Deferred`는 미결정이 아니라 지정된 downstream gate에서만 결정한다는 뜻이다.

## Strategic and Product Decisions

| ID | 상태 | 결정 | 근거·영향 |
|---|---|---|---|
| ID-001 | Final | 세 가치 원칙은 검증 가능한 엔지니어링, 운영 가능한 AWS 전환, 설명 가능한 포트폴리오 증거다. | 결과 화면이 아닌 선택·검증·운영 증거로 완료 판단 |
| ID-002 | Final | 현 실행 UI/UX와 의도된 기능을 불변 기준선으로 유지한다. | 문서와 충돌 시 실행 동작을 캡처하고 의도 여부를 사용자 승인 |
| ID-003 | Final | 코드·아키텍처·CI/CD·AWS·운영 전 영역을 최종 Must로 수행한다. | 설계만 남긴 항목은 완료로 계산하지 않음 |
| ID-004 | Final | 승인되지 않은 신규 기능·사용자 여정·시각 재설계는 제외한다. | 현대화와 제품 범위 팽창 분리 |
| ID-005 | Skipped | 제품 Market Research와 `competitive-analysis.md`를 생략한다. | Brownfield 현대화 목적; build-vs-buy는 Feasibility/Application Design으로 이관 |
| ID-006 | Final | 실제 사용자·중요 운영 데이터가 없는 현재 상태에서 합성 데이터만 사용한다. | 실제 개인정보 유입 즉시 privacy gate |

## Scope and Delivery Decisions

| ID | 상태 | 결정 | 근거·영향 |
|---|---|---|---|
| ID-010 | Final | 네 워크로드와 모든 코드 영역을 조사해 유지/리팩터링/교체를 근거로 판정한다. | “모든 파일 재작성”이 아니라 모든 영역의 동일 품질 gate |
| ID-011 | Final | 첫 독립 가치는 현재 상태와 UI·기능·데이터·통합 회귀 기준선이다. | 기준선 승인 전 제품 코드 변경 금지 |
| ID-012 | Final | 기준선·공통 기반과 고위험 POC를 병렬 수행하고 사용자 여정별 수직 슬라이스에서 합류한다. | 의존성과 위험 감소를 동시에 관리 |
| ID-013 | Final | 접근·계정, AI 면접, 협업, 콘텐츠 탐색, 공통 웹 경험을 임시 가치 흐름으로 사용한다. | Reverse Engineering에서 실제 경계를 정교화 |
| ID-014 | Final | 4–8주는 목표이며 기능·품질과 충돌하면 일정을 먼저 재승인한다. | MOD-005와 Critical R-001 |
| ID-015 | Final | 교체 레거시는 동등성·rollback 검증 후 활성 트리·배포물에서 제거한다. | 기준선은 Git 태그 또는 보관 브랜치에만 유지 |
| ID-016 | Final | 아키텍처, 회귀·품질, IaC·CI/CD, 관측·복구, 비용·보안·운영 인수 증거를 모두 포트폴리오에 포함한다. | MOD-052 |

## Architecture, AWS, Security and Operations Decisions

| ID | 상태 | 결정 | 근거·영향 |
|---|---|---|---|
| ID-020 | Final | EKS·Kubernetes·Helm·클러스터 운영은 현재 intent에서 제외한다. | downstream에서 재질문하거나 리소스 생성 금지 |
| ID-021 | Conditional | AWS-only를 목표로 모든 전문 공급자를 비교하되 기능 동등성 POC 실패 시 유지·대체를 승인받는다. | 기능·운영·비용 하드 게이트가 AWS 선호보다 우선 |
| ID-022 | Final | 개인 단일 계정에서 `dev/staging/prod-like`를 논리 분리한다. | 실제 production으로 과장하지 않음 |
| ID-023 | Deferred | 멀티 계정 전환 구조·조건·순서를 설계하되 실제 다중 계정은 구축하지 않는다. | 실제 사용자/데이터·격리 필요·팀/예산 확보 시 후속 intent |
| ID-024 | Final | GitHub OIDC, staging 자동 배포, prod-like 수동 승인·검증·rollback을 기본 전달 모델로 둔다. | 장기 AWS 키 없는 CI/CD |
| ID-025 | Final | trunk-based, 80% line coverage, lint/type/test/dependency/secret/IaC/container merge gate를 적용한다. | 조직 규칙보다 완화 금지 |
| ID-026 | Final | 기본 보안, 최소 권한, 암호화, 중앙 비밀정보, 감사, 취약점 검사를 데모에서도 생략하지 않는다. | 승인 없는 Critical/High 0 |
| ID-027 | Conditional | 동시 사용자 10–500을 설계 가정으로 사용하고 실제 SLO·RTO·RPO는 기준선과 부하 모델로 수치화한다. | 멀티리전 active-active 자동 채택 금지 |

## User Experience and Evidence Decisions

| ID | 상태 | 결정 | 근거·영향 |
|---|---|---|---|
| ID-030 | Final | 62개 비-API `page.tsx`를 route inventory `R001`~`R062`로 1:1 추적한다. | source set difference 0 |
| ID-031 | Conditional | 운영 의도 라우트는 기준선에 포함하고 admin/test/experimental/alias/legacy 후보는 Reverse Engineering에서 판정한다. | 삭제 전 도달성·참조·대체 경로·복구 증명 |
| ID-032 | Final | 1440px desktop을 먼저 상세화한다. | 실제 CSS breakpoint를 조사해 코드 변경 전 responsive 기준 추가 승인 |
| ID-033 | Final | 정상·로딩·빈 데이터·오류·인증/권한·해당 실시간 연결 단절/재연결을 기준선 상태로 둔다. | 합성 fixture 사용 |
| ID-034 | Final | 렌더링과 상호작용은 변경 금지지만 내부 UI 코드는 동일성 시험 통과 시 리팩터링 가능하다. | pixel/visual + E2E gate |
| ID-035 | Final | 시각 결과를 바꾸지 않는 접근성 개선을 WCAG 2.2 AA 방향으로 검증한다. | 의미 구조·키보드·포커스·스크린리더 |
| ID-036 | Deferred | `/auth/login`, `/auth/signup` 참조는 자동 수정하지 않는다. | alias/결함/dead reference를 Reverse Engineering에서 판정 |

## Team and Governance Decisions

| ID | 상태 | 결정 | 근거·영향 |
|---|---|---|---|
| ID-040 | Final | 현재 2인만 확정 capacity로 사용하며 후발 2명은 합류·skill check·onboarding 전까지 0h다. | 허구의 4인 일정을 방지 |
| ID-041 | Conditional | 각 60h nominal 중 42h를 계획해 합계 84h/주로 시작한다. | 격주 지속 가능성 gate; 신호 악화 시 40h/28h 모델 |
| ID-042 | Final | 사용자는 Backend/Data·Cloud/DevOps/Security, 현재 팀원은 Frontend/Product·AI/Realtime의 Primary다. | 서로 Secondary·교차 reviewer |
| ID-043 | Final | 하나의 stream-aligned team을 유지한다. | 고위험만 pair/mob, 나머지는 solo + 교차 리뷰 |
| ID-044 | Final | 필요 시 Codex executor/reviewer를 분리하고 모두 `gpt-5.6-sol`, reasoning `high`, 동일 AI-DLC 계약을 따른다. | 자기 작업 자기 최종 승인 금지 |
| ID-045 | Final | 사용자가 최종 Accountable이며 실제 멘토는 Advisory다. | AI와 비정기 멘토가 인간 최종 승인을 대체하지 않음 |
| ID-046 | Final | AWS 아키텍처, 인증·데이터 rollback, 보안 위협 모델, 배포·복구의 4개 멘토 검토 창을 요청한다. | 미참여 시 인간 독립 리뷰로 과장하지 않음 |
| ID-047 | Final | AI-DLC record와 GitHub issue/PR을 공식 증거 채널로 사용한다. | 구두 결정은 당일 반영 |

## Approval Handoff Decisions

| ID | 상태 | 결정 | 영향 |
|---|---|---|---|
| ID-050 | Final | 코드와 GitHub로 Reverse Engineering을 시작한다. | Inception 착수 blocker 없음 |
| ID-051 | Conditional | AWS·외부 AI/음성/실시간 공급자·DNS/TLS 권한은 관련 POC/Infrastructure/Deployment gate 전에 확인한다. | 필요한 시점에 미확보면 해당 작업만 blocker 처리 |
| ID-052 | Final | 현재 `CONDITIONAL GO`를 기존 중단·재승인 조건과 함께 수용한다. | 위험 은폐나 품질 gate 완화 금지 |

## Deferred Decision Register

| 결정 | 소유 단계 | 결정 증거 |
|---|---|---|
| 실제 모듈·서비스·배포 단위 | Reverse Engineering / Application Design | 결합도, 트래픽, 소유 경계, 운영 부담 |
| AWS 런타임·DB·인증·AI·음성·실시간 서비스 | Application / Infrastructure Design | 동일 계약 POC와 build-vs-buy 점수 |
| IaC 도구와 세부 배포 전략 | Infrastructure / CI Pipeline | 학습·운영, 재현성, rollback 비교 |
| 정확한 SLO·RTO·RPO·보존·성능 목표 | NFR Requirements | 기준선, 부하 모델, 데이터 분류 |
| 실제 일정과 Bolt 병렬 배치 | Reverse Engineering / Delivery Planning | 코드·테스트·의존성·현재 2인 capacity |
| responsive 기준 화면 크기 | Reverse Engineering / Refined Mockups | 실제 CSS breakpoint와 사용자 승인 |

## Reopen and Stop Triggers

- 실제 개인정보 또는 실제 사용자 데이터 유입
- EKS 재도입 제안
- UI/UX 또는 기능 변경 필요
- 기능 보존 기준선 구축 실패
- 핵심 실시간·음성·인증·데이터 POC 실패
- 4–8주 목표와 전체 범위·품질의 불일치
- 승인되지 않은 Critical/High 보안 발견
- 멀티리전, 대규모 마이크로서비스, 인증 수준 컴플라이언스 제안

## Reconciliation Notes

- 초기 intent의 “4인 팀”은 최종 운영·인수 목표다. 실제 일정 capacity는 현재 2명만 사용하므로 모순이 아니다.
- AWS-only는 방향성 목표이고 공급자별 교체는 POC 기반 조건부 결정이므로 기능 동등성 우선 정책과 양립한다.
- `user-flow.md`의 임시 review 표시는 2026-07-24 독립 reviewer READY 영수증으로 정정했으며 제품 계약 내용은 변경하지 않았다.
