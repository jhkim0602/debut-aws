# AWS Debut Modernization Intent Backlog

## Upstream Basis

이 proto-backlog는 `intent-statement.md`의 세 가치 원칙과 전면 현대화 목표, `feasibility-assessment.md`의 `CONDITIONAL GO` 조건과 고위험 POC, `constraint-register.md`의 Hard·Guardrail·조직 규칙을 우선순위와 수용 증거로 변환한다. 구체적인 요구사항·스토리·Unit of Work·작업 추정은 후속 AI-DLC 단계에서 이 항목을 분해하여 만든다.

## Prioritization Model

모든 현재 기능과 현대화 전 영역은 최종 범위에서 `Must`다. 다만 한 번에 모두 착수하지 않고 다음 규칙을 적용한다.

1. **하드 의존성 우선**: 기준선 없이 제품 코드를 변경하지 않고, 공급자 POC 없이 교체를 확정하지 않는다.
2. **병렬 위험 감소**: 기준선·공통 기반과 고위험 POC는 별도 트랙으로 병렬 실행한다.
3. **수직 가치 합류**: 기반과 POC 결과가 준비되면 사용자 여정 수직 슬라이스로 통합한다.
4. **완료 단위 검증**: 각 단위는 기능·시각·데이터·품질·배포·관측·롤백 증거를 함께 닫는다.

표의 `Risk`는 불확실성·실패 비용 감소 효과(5가 가장 큼), `Size`는 범위 단계의 상대 크기(`S / M / L / XL`)다. 같은 Wave와 의존성 상태에서는 Risk가 높은 항목을 먼저 수행한다. 일정 압박은 Must를 Should로 내리지 않으며 일정 재승인으로 처리한다.

## Proto-Unit Backlog

| ID | Proto-Unit / 의도 | MoSCoW | Wave | Risk | Size | 선행 의존성 | 완료 증거 |
|---|---|---|---:|---:|---|---|---|
| MOD-001 | 네 워크로드의 코드·라우트·기능·데이터·통합·배포 전수 인벤토리와 `유지/리팩터링/교체` 판정 기준 수립 | Must | 0 | 5 | L | Scope 승인 | 추적 가능한 현황 지도, 기술 부채·결합도·소유 경계, 초기 판정 |
| MOD-002 | 모든 현재 라우트·승인 화면 크기의 픽셀 기준선과 시각 회귀 harness | Must | 0 | 5 | L | MOD-001 | 승인되지 않은 차이 0을 자동 판정하는 기준선 |
| MOD-003 | 로그인·면접·협업·콘텐츠 등 핵심 사용자 여정 E2E 기준선 | Must | 0 | 5 | L | MOD-001 | 의도된 흐름 100% 재현, 합성 fixture와 결과 기록 |
| MOD-004 | API·이벤트·외부 공급자·PostgreSQL/Prisma 데이터 계약 회귀 기준선 | Must | 0 | 5 | L | MOD-001 | 계약·스키마·권한·트랜잭션·오류 동작 검증 |
| MOD-005 | 4인 가용성·코드 규모·의존성 기반 일정 재추정과 4–8주 재승인 판정 | Must | 0 | 5 | M | MOD-001~004 | 근거 있는 추정, 병렬 경로, 일정 유지 또는 재승인 |
| MOD-010 | 저장소 구조·품질 규칙·모듈 경계·ADR·추적성 공통 기반 | Must | 1A | 4 | L | MOD-001~004 | 모든 코드 영역의 현대화 판정표와 공통 quality gate |
| MOD-011 | 재현 가능한 패키징·컨테이너 및 로컬 통합 실행 기반 | Must | 1A | 4 | L | MOD-001, MOD-004 | 네 워크로드 build/health/contract 검증과 일관된 artifact |
| MOD-012 | CI merge gate: lint, type, test, 80% line coverage, dependency·secret·IaC·container 검사 | Must | 1A | 4 | L | MOD-010~011 | 실패 시 merge 차단, 반복 가능한 보고서 |
| MOD-013 | 단일 계정 `dev/staging/prod-like` 논리 격리와 IaC·IAM·비밀정보 골격 | Must | 1A | 5 | XL | MOD-011, AWS 접근 | clean provision/destroy, 최소 권한, 환경 경계 증거 |
| MOD-014 | GitHub OIDC와 staging 자동·prod-like 수동 승인 배포 골격 | Must | 1A | 4 | L | MOD-012~013 | 장기 AWS 키 0, 승격·검증·롤백 실행 기록 |
| MOD-015 | 공통 로그·지표·추적·상관관계 ID와 비용·보안 가시성 골격 | Must | 1A | 4 | L | MOD-013 | 기본 대시보드·감사·예산/이상 감지·경보 경로 |
| MOD-020 | 한국어 LLM 면접 품질과 구조화 출력의 AWS 후보 블라인드 POC | Must | 1B | 5 | M | MOD-003~004, 합성 샘플 | 품질·지연·비용 점수와 채택/유지 결정 입력 |
| MOD-021 | 실시간 한국어 STT/TTS 정확도·자연스러움·종단 지연·중단 복구 POC | Must | 1B | 5 | L | MOD-003~004, 합성 음성 | 현재 기준선 대비 하드 게이트 결과 |
| MOD-022 | Yjs·Socket.IO 연결·재연결·동시 편집·문서 일관성 AWS 후보 POC | Must | 1B | 5 | L | MOD-003~004 | 재연결 손실·충돌·세션 복구 시험과 결정 입력 |
| MOD-023 | Supabase Auth 대안의 세션·권한·소셜/GitHub 로그인 동등성 POC | Must | 1B | 5 | M | MOD-003~004 | 권한 상승 0, 세션/로그인 동등성, 롤백 가능성 |
| MOD-024 | PostgreSQL·Prisma 데이터 대안의 관계·트랜잭션·이관·복원 POC | Must | 1B | 5 | L | MOD-004 | 레코드·트랜잭션 불일치 0, 이관/rollback 증거 |
| MOD-025 | 공급자별 build-vs-buy ADR와 최종 AWS 교체·유지 범위 승인 | Must | 1B | 5 | M | MOD-020~024 | 기능·운영·비용 점수, 탈락 이유, 재평가 조건 |
| MOD-030 | 접근·계정 사용자 여정 수직 현대화 | Must | 2 | 5 | XL | MOD-010~015, MOD-023~025 | UI/UX·세션·권한·데이터·배포·관측·롤백 동등성 |
| MOD-031 | AI 면접·음성 사용자 여정 수직 현대화 | Must | 2 | 5 | XL | MOD-010~015, MOD-020~021, MOD-025 | 질문·평가·음성·중단 복구와 UI 동등성 |
| MOD-032 | 실시간 협업 사용자 여정 수직 현대화 | Must | 2 | 5 | XL | MOD-010~015, MOD-022, MOD-025 | 동시 편집·채팅·재연결·일관성 및 UI 동등성 |
| MOD-033 | 콘텐츠 수집·탐색 사용자 여정 수직 현대화 | Must | 2 | 4 | L | MOD-010~015, MOD-025 | 스케줄·재시도·중복 방지·태깅·조회 동등성 |
| MOD-034 | Next.js UI/BFF 공통 경계 현대화와 전체 여정 통합 | Must | 2 | 5 | XL | MOD-030~033 | 모든 route/viewport 픽셀 회귀와 전체 E2E 통과 |
| MOD-040 | NFR 수치화와 동시 사용자 10–500 부하·용량 검증 | Must | 3 | 4 | L | 첫 수직 슬라이스, 기준선 | 승인된 SLO·성능·용량·확장 조건 |
| MOD-041 | 백업·복원, 자동 재시작, 단일 리전 장애 격리와 RTO/RPO 훈련 | Must | 3 | 5 | L | MOD-013, MOD-030~034 | 복구 실행 기록, 데이터·서비스 검증, 잔여 위험 |
| MOD-042 | threat model 기반 최소 권한·암호화·비밀·감사·취약점 최종 검증 | Must | 3 | 5 | L | MOD-013~015, MOD-030~034 | 실제 개인정보 0, 승인 없는 Critical/High 0 |
| MOD-043 | 환경·워크로드별 비용 추정/실측, 태그, budget·이상 감지와 종료 절차 | Must | 3 | 3 | M | MOD-013, 실제 부하 결과 | 월 비용 설명, 이상 경보, 유휴 자원 정리 증거 |
| MOD-044 | 4인 팀 운영 런북, on-call/장애 대응·배포·복구 인수 훈련 | Must | 3 | 4 | L | MOD-040~043 | 팀 교차 수행, 런북대로 복구·rollback 성공 |
| MOD-045 | 단일 계정 한계와 멀티 계정 전환 구조·도입 조건·순서 설계 | Must | 3 | 3 | M | MOD-013, MOD-042~043 | prod-like 표기, 계정 경계·전환 트리거 ADR |
| MOD-050 | 교체 완료 레거시 코드·문서·설정을 활성 트리와 배포물에서 제거 | Must | 4 | 4 | L | 각 수직 슬라이스 동등성·롤백 | 잔여 활성 레거시 0, 참조·build·deploy 검증 |
| MOD-051 | 전환 전 기준 Git 태그/보관 브랜치와 최종 복구 가능성 검증 | Must | 4 | 3 | S | MOD-001~004, MOD-050 | 활성 트리 외 기준선, 복구 절차와 접근 기록 |
| MOD-052 | 아키텍처·품질·IaC/CI/CD·운영/복구·비용/보안 포트폴리오 패키지 | Must | 4 | 4 | L | MOD-001~051 | 필수 증거 A–E와 문제→결정→결과 추적 |

## Parallel Tracks and Convergence

| Track | Proto-Units | 병렬 수행 조건 | 합류 조건 |
|---|---|---|---|
| Baseline | MOD-001~005 | 첫 작업으로 우선 수행 | 제품 코드 변경을 허용하는 기준선 승인 |
| Common Foundation | MOD-010~015 | 기준선이 보호한 범위부터 착수 | 수직 슬라이스가 build·deploy·observe·rollback 가능 |
| Risk POC | MOD-020~025 | 공통 기반과 병렬, 폐기 가능한 실험으로 격리 | 공급자 계약과 채택/유지 ADR 승인 |
| Vertical Slices | MOD-030~034 | 해당 기반·POC 의존성 통과 후 여정별 병렬 가능 | 전체 통합 회귀와 운영 gate |
| Operability | MOD-040~045 | 첫 슬라이스부터 점진 적용 | 전체 여정의 SLO·복구·보안·비용·인수 통과 |
| Closure | MOD-050~052 | 각 교체 단위 검증 후 점진 제거 | 활성 레거시 0과 완전한 포트폴리오 증거 |

## Acceptance Evidence Matrix

| 증거 축 | 필수 산출 증거 | 관련 Proto-Units |
|---|---|---|
| 아키텍처·결정 | 현황 지도, 대안 비교, ADR, 목표/전환 아키텍처, 탈락·재평가 조건 | MOD-001, 010, 025, 045, 052 |
| UI·기능·품질 | 전체 route/viewport 시각 기준선, 핵심 E2E, 계약·데이터 시험, coverage 전후 | MOD-002~004, 030~034, 052 |
| IaC·CI/CD | clean provision, merge gate, OIDC, 환경 승격, 배포·rollback 기록 | MOD-011~015, 052 |
| 관측·신뢰성 | SLI/SLO, dashboard, actionable alarm, 부하 결과, 백업·복구·장애 훈련 | MOD-015, 040~041, 044, 052 |
| 비용·보안·운영 | threat model, 검사 결과, 최소 권한, 비용 추정/실측, runbook, 팀 인수 | MOD-042~045, 052 |

## Explicit Non-Backlog

다음 항목은 이 intent의 작업으로 분해하지 않는다.

- 신규 기능, UI/UX 재설계, 사용자 여정 변경
- EKS·Kubernetes·Helm·클러스터 운영
- 실제 개인정보·실제 면접 음성·녹취를 사용하는 데이터 파이프라인
- 다중 계정과 엔터프라이즈 랜딩존의 실제 구축
- 멀티리전 active-active, 인증 취득, 제품 시장 조사

이 항목이 필요해지면 현재 backlog에 몰래 추가하지 않고 변경 승인과 별도 추정 또는 별도 intent를 연다.

## Release and Schedule Gates

- **첫 독립 가치**: MOD-001~004의 현재 상태·회귀 기준선. 이 기준선 승인 전에는 제품 코드 현대화를 시작하지 않는다.
- **첫 운영 가능한 릴리스**: 공통 기반과 해당 POC 결정을 통과한 핵심 사용자 여정 하나가 AWS staging에서 build·deploy·observe·rollback까지 완료된 상태다.
- **최종 릴리스**: 모든 Must proto-unit과 Program Definition of Done이 통과한 상태다.
- **일정 재승인**: MOD-005의 추정이 4–8주를 초과하거나 핵심 POC 둘 이상이 실패하면 기능·품질을 축소하기 전에 전체 일정을 연장하여 재승인한다.
- **개인정보 게이트**: 실제 데이터가 한 건이라도 유입되면 관련 작업을 멈추고 데이터 분류·동의·보관·삭제·접근·감사 범위를 별도로 승인한다.
- **범위 재개방**: UI/UX·기능 변경, EKS, 멀티리전, 대규모 마이크로서비스, 인증 수준 컴플라이언스 제안은 사용자 승인 없이는 backlog에 편입하지 않는다.
