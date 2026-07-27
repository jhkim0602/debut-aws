# Practices Discovery Questions

이미 확정된 조건(승인된 UI/UX와 의도 기능 보존, 잘못된 코드·레거시 개선/제거, 합성 데이터 전용, EKS 제외, 단일 AWS 계정 논리 분리, 80% line coverage 하한, staging 자동 배포와 production-like 수동 승인)은 다시 묻지 않는다. 아래 질문은 저장소 증거와 세 전문 검토만으로 확정할 수 없는 팀의 선택이다.

## Q1. 두 명이 일할 때 코드 리뷰와 병합을 어떻게 운영할까요?

A. 위험도 기반 리뷰 (Recommended) — 보안·인프라·DB·공용 계약·production-like 변경은 다른 팀원의 인간 리뷰가 필수다. 그 외 변경은 팀원이 부재할 때 별도 Codex 리뷰 컨텍스트와 모든 CI 통과를 증거로 병합할 수 있다. `main` 직접 반영은 감사 가능한 긴급 복구만 허용한다.

B. 모든 변경 인간 리뷰 — 예외 없이 다른 팀원의 승인 후 병합한다. 안전하지만 한 명이 부재하면 작업이 멈출 수 있다.

C. 자동 검증 중심 — 모든 변경에 별도 Codex 리뷰와 CI를 필수로 하고, 인간 리뷰는 릴리스 및 고위험 변경에만 사용한다.

X. Other (please specify)

**Previous answer:** A

[Answer]: A — 위험도 기반 리뷰

## Q2. 첫 Walking Skeleton은 어떤 사용자 여정으로 잡을까요?

A. 인증·프로필 수직 슬라이스 (Recommended) — 로그인/인증 경계 → 대표 Web API → DB → AWS staging 배포 → 관측 → 롤백까지 가장 작은 안전한 경로를 먼저 증명한다. 이후 인터뷰·협업은 별도 Bolt로 확장한다.

B. AI 인터뷰 수직 슬라이스 — 로그인 → 인터뷰 세션 → AI 서비스 → 결과 저장/조회까지 먼저 증명한다. 포트폴리오 임팩트는 크지만 외부 제공자와 실시간 경계 때문에 첫 슬라이스가 무거워진다.

C. 실시간 협업 수직 슬라이스 — 로그인 → workspace → Socket.IO/Yjs → 저장/복구까지 먼저 증명한다. 가장 위험한 경계를 일찍 검증하지만 초기 난이도가 가장 높다.

X. Other (please specify)

**User note:** Walking Skeleton이 무엇인지 설명하고 어떻게 할것인가를 보고할것

[Answer]: A — 인증·프로필 수직 슬라이스

## Q3. 테스트 작성 방식과 80% coverage 적용 단위를 어떻게 할까요?

A. 위험 기반 하이브리드 (Recommended) — 핵심 사용자 여정은 BDD/ATDD, 도메인·경계는 unit/contract test-alongside, 버그는 재현 테스트를 먼저 작성한다. 최종 80%는 workload별로 적용하고 변경 코드 coverage가 후퇴하지 않게 한다.

B. TDD 중심 — 대부분의 새 코드와 리팩터링에 테스트를 먼저 작성하고 workload별 80%를 적용한다. 규율은 강하지만 초기 기준선 복구 속도는 느릴 수 있다.

C. 테스트 병행 — 구현과 테스트를 함께 작성하고 저장소 전체 합산 80%만 적용한다. 단순하지만 테스트가 없는 workload가 다른 workload 수치에 가려질 수 있다.

X. Other (please specify)

**Discussion:** 전체적으로 개발 속도를 병렬? 과 속도를 높히면 좋겠어

[Answer]: A — 위험 기반 하이브리드, 기능·테스트 작업 병렬화, 빠른 PR 게이트와 무거운 staging 게이트 분리

## Q4. UI 회귀·브라우저·불안정 테스트 정책은 어느 수준으로 할까요?

A. 핵심 매트릭스부터 확대 (Recommended) — 62개 route inventory와 승인 상태의 desktop/mobile 시각 기준선을 만들고, PR은 Chromium 핵심 여정, staging/release는 추가 브라우저·접근성 검사를 수행한다. flaky 격리는 담당자·결함·만료일(최대 1 sprint)이 있어야 한다.

B. 광범위한 브라우저 매트릭스 즉시 — 처음부터 Chromium/Firefox/WebKit과 여러 viewport를 모든 핵심 경로에 적용한다. 보장은 크지만 초기 비용이 높다.

C. Chromium 단일 기준 — 전 단계에서 Chromium desktop/mobile만 차단 검사하고 다른 브라우저는 수동 확인한다.

X. Other (please specify)

**Previous answer:** A

[Answer]: A — 핵심 매트릭스부터 시작해 staging/release에서 브라우저·접근성 범위를 확대

## Q5. CI와 보안 품질 도구의 기본 조합은 무엇으로 할까요?

A. GitHub Actions + AWS OIDC (Recommended) — TypeScript는 Prettier/ESLint/tsc, Python은 Ruff/mypy, 보안은 secret·SAST·dependency/license scan과 SBOM을 한 세트로 운영한다. 새 Critical/High는 즉시 차단하고 기존 부채는 담당자·사유·만료일을 둔 ratchet으로 해소한다. IaC/image scan은 해당 산출물이 생길 때만 켠다.

B. AWS CodePipeline/CodeBuild 중심 — CI/CD와 보안 검사를 AWS 안에 집중한다. AWS 포트폴리오 표현은 강하지만 개발 피드백과 운영 복잡도가 커질 수 있다.

C. 혼합형 — GitHub Actions는 PR 품질, AWS CodePipeline/CodeBuild는 staging 및 production-like 배포를 담당한다. 역할은 선명하지만 두 파이프라인을 관리해야 한다.

X. Other (please specify)

**Previous answer:** A

[Answer]: A — GitHub Actions 품질 게이트와 AWS OIDC 임시 권한 배포

## Q6. Production-like 승인과 롤백 운영은 어떻게 할까요?

A. 소유자 승인 + 독립 검토 증거 (Recommended) — 프로젝트 소유자가 green CI, 별도 리뷰, staging smoke/security health, migration/rollback 증거를 확인하고 승인한다. 치명적 smoke·권한·health 실패는 즉시 중단/롤백하며 긴급 우회는 사유와 사후 검토를 남긴다.

B. 변경 작성자 외 팀원 승인 — 변경을 만들지 않은 팀원 한 명이 승인하고, 객관적 실패 기준에 따라 롤백한다.

C. 두 명 모두 승인 — 모든 production-like 배포에 두 명 전원의 승인을 요구한다. 통제는 강하지만 가용성이 낮다.

X. Other (please specify)

**Previous answer:** A

[Answer]: A — 프로젝트 소유자가 독립 검토·CI·staging·rollback 증거를 확인하고 최종 승인

## Q7. 오류 처리와 코드 구조의 공통 원칙은 무엇으로 할까요?

A. 명시적 경계 계약 (Recommended) — 외부 입력은 각 경계에서 검증하고 transport별 안정된 오류 code/envelope로 변환한다. silent catch·raw exception 노출을 금지하고 관측 가능한 명시적 fallback만 허용한다. 폴더는 언어별 관례를 따르되 feature/domain 책임과 변경 이유로 분리한다.

B. 언어별 자율 — TypeScript와 Python 각 팀 관례에 맡기고 공통 오류 envelope나 경계 규칙은 최소화한다.

C. 강한 공통 프레임워크 — 모든 workload에 동일한 Result 패턴, 계층, 폴더 구조와 오류 taxonomy를 적용한다.

X. Other (please specify)

[Answer]: A — 경계 입력 검증, 안정된 오류 code/envelope, 추적 ID, 관측 가능한 fallback을 적용하되 언어별 구조는 유지

## Q8. DB schema와 레거시 제거의 기준은 어떻게 정할까요?

A. 단일 migration 권위 + 증거 기반 제거 (Recommended) — Application Design에서 하나의 schema/migration 권위를 확정하고 follower schema는 생성·검증하거나 제거한다. runtime DDL은 versioned migration으로 옮긴다. 레거시는 consumer 추적, 동등성, migration, rollback 증거가 승인된 뒤 active source/deployment에서 제거하고 Git tag/archive branch로만 보존한다.

B. 현재 분산 권위 유지 — 각 workload가 schema를 계속 소유하되 계약 검사로 drift를 막는다. 초기 변경은 작지만 장기 복잡도가 남는다.

C. Web에 즉시 통합 — 모든 DB 접근과 migration을 `web` 중심으로 빠르게 통합한 뒤 다른 workload는 API만 사용한다. 단순해질 수 있으나 아직 Application Design 근거가 부족하다.

X. Other (please specify)

[Answer]: A — Application Design에서 단일 migration 권위를 확정하고 대체·migration·rollback 증거 승인 후 레거시를 active source/deployment에서 제거

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

A. Looks correct — Generate the artifact from these answers.

B. Request changes — Revise one or more answers before generation.

X. Other (please specify)

[Answer]: Looks correct
