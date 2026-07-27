# Project-Level Rules

> Project-specific specialisation and corrections. Loaded after `org.md` and
> `team.md` as strict-additive guidance; contradictions with broader policy
> are rejected. Populated by practices-discovery and the self-learning loop.
>
> Use sparingly: most teams don't need a project layer. Reach for it
> only when this specific project needs stable, durable guidance beyond the
> team practice (for example, package-specific release checks or an additional
> regression suite for a legacy component).

## Way of Working

<!-- Project-specific specialisation. Example: -->
<!-- This monorepo requires package-scoped branch names and a package owner -->
<!-- review in addition to the team's normal merge policy. -->

- 기준선·공통 기반과 고위험 POC를 병렬 수행한 뒤 필요한 의존성을 통과한 사용자 여정별 수직 슬라이스에서 합류한다. (learned 2026-07-24) <!-- cid:scope-definition:c9 -->
- 교체된 레거시는 활성 트리와 배포물에서 제거하고, 전환 기준선은 Git 태그 또는 보관 브랜치에만 유지한다. (learned 2026-07-24) <!-- cid:scope-definition:c10 -->
- 확정된 현재 인력만 capacity에 반영하고, 후발 인력은 실제 합류·skill check·onboarding과 첫 pair Bolt를 통과한 뒤 재계획한다. (learned 2026-07-24) <!-- cid:team-formation:c3 -->
- capacity는 nominal 시간의 70%만 계획하며, 현재 1인당 60h/42h 집중 모델은 격주 재승인하고 품질·피로 신호가 나타나면 40h/28h로 낮춘다. (learned 2026-07-24) <!-- cid:team-formation:c6 -->
- 하나의 stream-aligned team으로 운영하고 고위험 설계·POC·복구·onboarding만 pair/mob으로 수행하며, 나머지는 solo와 인간 교차 리뷰로 진행한다. (learned 2026-07-24) <!-- cid:team-formation:c15 -->
- 비정기 인간 멘토는 일정의 하드 의존성으로 두지 않되 AWS 목표 아키텍처, 인증·데이터 rollback, 보안 위협 모델, 배포·복구의 고위험 검토 창을 관련 gate 전에 요청한다. (learned 2026-07-24) <!-- cid:approval-handoff:c6 -->
- 이미 사용자 스토리 기반 개발이 완료된 Brownfield 현대화에서는 User Stories 단계를 신규 기능 백로그 재작성에 사용하지 않고, 승인된 사용자 가치·동작·UX와 전환·품질 결과를 보호하는 최소 추적 계층으로 운용한다. (learned 2026-07-27) <!-- cid:user-stories:c2 -->
- per-unit stage iteration (gate: false) means write artifacts immediately and re-run next without reporting approved; the gate fires only after all units complete (learned 2026-07-27) <!-- cid:functional-design:c1 -->
- Walking Skeleton data-contracts scope is strictly users + user_profiles tables; all other 13 schema files exist in the codebase but are excluded from Bolt 01 functional design scope per delivery-plan.md §4 (learned 2026-07-27) <!-- cid:functional-design:c2 -->
- when Bolt 01 excludes schema files from scope, document the exclusion explicitly rather than silently omitting them so reviewers and downstream stages can see the boundary (learned 2026-07-27) <!-- cid:functional-design:c4 -->
- JSONB bounds for skills (max 50 items, 64 chars each) and social_links (max 20 pairs) derived from common practice for profile data; requirements.md §FR-IAM does not specify them — confirm with product owner before NFR Requirements stage (learned 2026-07-27) <!-- cid:functional-design:c5 -->
- nfr-requirements per-unit iteration uses gate:false until all units complete; the gate fires once after all units are generated and reviewed. (learned 2026-07-27) (learned 2026-07-27) <!-- cid:nfr-requirements:c1 -->
- nfr-requirements produces_kinds: spec and packaging units produce only security-requirements and tech-stack-decisions; performance, scalability, and reliability artifacts apply only to service and ui kinds. (learned 2026-07-27) (learned 2026-07-27) <!-- cid:nfr-requirements:c2 -->
- JSONB array/object bounds for user_profiles.skills (max 50 elements) and social_links (max 20 pairs) are product-confirmed defaults; carry forward into NFR Design and validation layer. (learned 2026-07-27) (learned 2026-07-27) <!-- cid:nfr-requirements:c3 -->
- 모든 per-unit NFR stages는 병렬 workflow로 동시 생성하고 리뷰 receipts는 artifact 검증 후 일괄 로깅한다. 이 방식이 세션 완료 mandate에 부합한다. (learned 2026-07-27) (learned 2026-07-27) <!-- cid:nfr-requirements:c4 -->
- NFR requirements Q&A 파일(nfr-requirements-questions.md)은 requirements.md §NFR-*와 functional design으로 목표가 모두 도출 가능할 때 생략한다. 자율 실행 세션에서 blocking Q&A 루프 방지를 위한 합리적 판단이다. (learned 2026-07-27) (learned 2026-07-27) <!-- cid:nfr-requirements:c5 -->
- delivery-platform(packaging kind)은 CDK/IaC 레이어이므로 performance/scalability/reliability NFR 아티팩트가 적용되지 않는다. security-requirements와 tech-stack-decisions만 생성한다. (learned 2026-07-27) (learned 2026-07-27) <!-- cid:nfr-requirements:c6 -->
- nfr-design per-unit iteration: all 15 units run in parallel via workflow; gate fires once after all unit artifacts are on disk. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:nfr-design:c1 -->
- nfr-design produces_kinds: security-design → all kinds; performance-design → service+ui; scalability-design → service; reliability-design → service; logical-components → service+ui+library. spec and packaging get security-design only. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:nfr-design:c2 -->
- data-contracts (spec) and delivery-platform (packaging) produce only security-design.md in nfr-design; performance/scalability/reliability/logical-components are N/A for these kinds. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:nfr-design:c3 -->
- nfr-design Q&A 파일을 자율 실행 세션에서 생략하는 경우: 모든 설계 결정이 requirements.md §NFR-*와 per-unit nfr-requirements 아티팩트로부터 완전히 도출 가능할 때. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:nfr-design:c4 -->
- nfr-design은 Opus max 15-unit parallel workflow로 완전 자동 생성한다. 각 unit의 NFR requirements 아티팩트를 input으로 사용하여 concrete AWS-specific 설계를 생성한다. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:nfr-design:c5 -->
- infrastructure-design per-unit iteration uses gate:false until all units complete; the gate fires once after all unit artifacts are on disk. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:infrastructure-design:c1 -->
- infrastructure-design produces_kinds: deployment-architecture → [service, ui, packaging]; infrastructure-services → [service, packaging]; monitoring-design → [service, packaging]; cicd-pipeline → [service, ui, packaging, library]. spec units (data-contracts) get only cicd-pipeline as a stub. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:infrastructure-design:c2 -->
- shared-infrastructure is optional_produces for infrastructure-design, emitted only by delivery-platform (packaging kind) as the unit owning shared IaC CDK stacks. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:infrastructure-design:c3 -->
- infrastructure-design is generated in parallel via Opus max workflow (all 15 units simultaneously) per autonomous execution mandate. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:infrastructure-design:c4 -->
- infrastructure-design Q&A files omitted when all design decisions are fully derivable from unit nfr-design artifacts and requirements.md §NFR-*; avoids blocking Q&A in autonomous sessions. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:infrastructure-design:c5 -->
- code-generation per-unit iteration uses gate:false until all units complete; single gate after all units done. Brownfield: all code modified in-place, never duplicated. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:code-generation:c1 -->
- code-generation produces_kinds: code-generation-plan.md + code-summary.md required for ALL unit kinds (spec, packaging, library, service, ui). Application code lives at workspace root. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:code-generation:c3 -->
- code-generation runs all 15 units in parallel via Opus max workflow per autonomous execution mandate; unit package boundaries prevent merge conflicts. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:code-generation:c4 -->
- code-generation Plan Approval gate (Step 3) is skipped in fully autonomous sessions when pre-authorization mandate is in effect; plan is auto-approved and generation proceeds immediately. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:code-generation:c5 -->
- test instructions favor both workspace-root pnpm -r run (CI-style) and pnpm --filter <package> (targeted iteration); both patterns must be maintained to enable per-package development without building the entire workspace (learned 2026-07-28) (learned 2026-07-27) <!-- cid:build-and-test:c18 -->
- ci-pipeline Q&A file (ci-pipeline-questions.md) is generated as a derivation log rather than a blocking Q&A loop when all answers are inferable from: discovered workflow files, build-and-test-summary.md, and infrastructure-design artifacts. Autonomous execution sessions skip the blocking Q&A loop. (learned 2026-07-28) <!-- cid:ci-pipeline:c4 --> (learned 2026-07-27) <!-- cid:ci-pipeline:c4 -->
## Walking Skeleton

<!-- Project-specific specialisation. Example: -->
<!-- The walking skeleton must exercise the legacy service adapter as well -->
<!-- as the new service boundary. -->

## Testing Posture

<!-- Project-specific specialisation. -->

- 렌더링 UI/UX와 사용자 상호작용은 변경하지 않으며, 내부 UI 코드는 자동 시각 회귀와 E2E 동일성을 통과할 때만 리팩터링한다. (learned 2026-07-24) <!-- cid:scope-definition:c4 -->
- 동일 팀 또는 동일 AI 컨텍스트의 self-review를 독립 리뷰로 기록하지 않으며, 인간 교차 리뷰·별도 Codex reviewer 컨텍스트·자동 검증의 실제 검토 형태를 정확히 표기한다. (learned 2026-07-24) <!-- cid:team-formation:c19 -->
- UI 동등성 기준을 만들 때 라우트 집계나 wildcard로 끝내지 말고 각 source route를 가치 흐름, 화면 계약, 셸, 진입·딥링크, 상태, 판정에 1:1로 연결하고 실제 page 목록과 집합 차이 0을 검증한다. (learned 2026-07-24) <!-- cid:rough-mockups:c2 -->
- 현행 UI·흐름 산출물의 세부 동작은 OBSERVED, UNVERIFIED, ACCESSIBILITY TARGET, CHANGE-APPROVAL REQUIRED로 구분하여 미검증 동작을 기존 보장처럼 고정하지 않는다. (learned 2026-07-24) <!-- cid:rough-mockups:c3 -->
- 데스크톱 기준을 우선 상세화하더라도 실제 CSS breakpoint를 Reverse Engineering에서 조사하고 제품 코드 변경 전에 모바일·태블릿 기준을 추가 승인한다. (learned 2026-07-24) <!-- cid:rough-mockups:c5 -->
- 반응형 기준에서 390×844 대표 캡처만 제외하고 모바일·below-md 보호는 유지하며, 639/640·767/768·1023/1024·1279/1280 경계에서 레이아웃·동작·포커스 유실을 검증한다. (learned 2026-07-27) <!-- cid:refined-mockups:c4 -->
- code-generation test strategy: comprehensive (10-15 tests per component, 80% line coverage floor). BDD/ATDD for critical user behavior, unit+contract tests for domain logic boundaries. (learned 2026-07-28) (learned 2026-07-27) <!-- cid:code-generation:c2 -->
- skipped tests in data-contracts (7) and platform-api (52) are integration tests requiring real DB/services; they are not incomplete implementations and must not be counted as failures in CI when the gate is unit-only (learned 2026-07-28) (learned 2026-07-27) <!-- cid:build-and-test:c2 -->
- --passWithNoTests retained in web-shell vitest config because route page files are coverage-supplementary and some may not have dedicated test files; removing it would require placeholder tests that always pass, violating Testing Standards (learned 2026-07-28) (learned 2026-07-27) <!-- cid:build-and-test:c8 -->
- performance test instructions are written as executable procedures for the isolated validation window; load tests were not executed during construction — NFR validation is deferred to Operations phase (learned 2026-07-28) (learned 2026-07-27) <!-- cid:build-and-test:c10 -->
## Deployment

<!-- Project-specific specialisation. -->

- 하나의 AWS 계정·주 리전·VPC에 하나의 공유 실행 환경만 구성하고 dev/staging/production-like 자원은 복제하지 않는다. 서비스·자원 목적별 IAM, 최소 prefix/tag/IaC stack, 격리된 검증 창 또는 ephemeral test resource, 불변 아티팩트, migration·backup/restore·rollback 증거는 유지하며 IaC 입력은 향후 계정 분리가 가능해야 한다. (corrected 2026-07-27) <!-- cid:application-design:q3 -->
- Reverse Engineering은 코드와 GitHub로 즉시 시작하고, AWS·외부 공급자·DNS 권한은 관련 POC·Infrastructure·Deployment gate 전에 확인하여 미확보 의존성을 해당 시점 blocker로 처리한다. (learned 2026-07-24) <!-- cid:approval-handoff:c5 -->
- deployment-pipeline stage: single shared AWS environment means no dev/staging/prod promotion chain. Deployment path is CI gate → project owner approval (GitHub shared env) → CDK deploy → ECS update-service → smoke → auto-rollback on failure. (learned 2026-07-28) <!-- cid:deployment-pipeline:c3 --> (learned 2026-07-27) <!-- cid:deployment-pipeline:c3 -->
- Feature flag configuration is omitted from deployment-pipeline scope when no NFR or infrastructure-design artifact specifies a feature flag requirement. AWS AppConfig available for future progressive rollouts. (learned 2026-07-28) <!-- cid:deployment-pipeline:c4 --> (learned 2026-07-27) <!-- cid:deployment-pipeline:c4 -->
- S2 platform-api deployment uses stop-before-start (minimumHealthyPercent=0, maximumPercent=100) to prevent dual-write conflicts for in-memory Yjs collaboration state. Scale-out to desiredCount>1 is gated by the collaboration coordination POC. (learned 2026-07-28) <!-- cid:deployment-pipeline:c6 --> (learned 2026-07-27) <!-- cid:deployment-pipeline:c6 -->
- environment-provisioning stage in sessions with AWS deployment excluded (aws배포 빼고): produces environment-inventory.md and validation-report.md as planning artifacts; actual CDK deploy and validation run when project owner triggers deploy.yml with real AWS credentials. (learned 2026-07-28) <!-- cid:environment-provisioning:c1 --> (learned 2026-07-27) <!-- cid:environment-provisioning:c1 -->
- validation-report.md serves as the project owner pre-deployment checklist when the environment has not yet been provisioned. It specifies what to validate post-CDK-deploy before the first deployment is approved. (learned 2026-07-28) <!-- cid:environment-provisioning:c7 --> (learned 2026-07-27) <!-- cid:environment-provisioning:c7 -->
- deployment-execution stage in sessions excluding AWS deployment: produces deployment-log.md as a procedure spec, smoke-test-results.md as test criteria, health-check-report.md as monitoring baseline. Marked 'not yet executed' throughout. (learned 2026-07-28) <!-- cid:deployment-execution:c1 --> (learned 2026-07-27) <!-- cid:deployment-execution:c1 -->
## Code Style

<!-- Project-specific specialisation. -->

- ci.yml coverage artifact upload path should use `packages/**/coverage/` glob to capture all packages, not only the infra package. (learned 2026-07-28) <!-- cid:ci-pipeline:c3 --> (learned 2026-07-27) <!-- cid:ci-pipeline:c3 -->
- pnpm workspace root `pnpm lint` only invokes packages with a `lint` script. Add explicit `pnpm -r run typecheck` step in CI before the build step to ensure all packages are checked. Packages lacking lint/typecheck scripts must add them before first integration merge. (learned 2026-07-28) <!-- cid:ci-pipeline:c7 --> (learned 2026-07-27) <!-- cid:ci-pipeline:c7 -->
- Only platform-api ships a `lint` script; remaining 7 packages need `lint` and `typecheck` scripts added before CI quality gates are fully effective. Tracked in quality-gates.md Action 1. (learned 2026-07-28) <!-- cid:ci-pipeline:c8 --> (learned 2026-07-27) <!-- cid:ci-pipeline:c8 -->
## Tech Stack

<!-- Technology choices locked for this project. -->

- AWS-only를 목표 상태로 유지하되 공급자별 최종 교체는 Application Design의 기능 동등성 POC 근거와 사용자 승인으로 결정한다. (learned 2026-07-24) <!-- cid:scope-definition:c3 -->
## Decided

<!-- Decisions made in earlier stages that should not be re-asked. -->
<!-- Format: DECIDED: [decision] (Stage [slug], [date]) -->

- 현 UI/UX와 의도된 기능을 보존하면서 코드, 아키텍처, CI/CD, AWS 운영 기반 전체를 현대화한다. (learned 2026-07-24) <!-- cid:intent-capture:c1 -->
- 모든 전환 결정은 검증 가능한 엔지니어링, 운영 가능한 AWS 전환, 설명 가능한 포트폴리오 증거의 세 관점으로 평가한다. (learned 2026-07-24) <!-- cid:intent-capture:c2 -->
- 고급 아키텍처 후보는 필요성, 4인 팀 규모, 운영 부담, 비용, 포트폴리오 가치를 점수화해 AI-DLC가 권고하고 사용자가 최종 승인한다. (learned 2026-07-24) <!-- cid:intent-capture:c3 -->
- EKS와 개별 보안 서비스 도입 여부는 선결정하지 않고 Feasibility와 Architecture의 비교 의사결정에서 확정한다. (learned 2026-07-24) <!-- cid:intent-capture:c4 -->
- 전면 현대화는 빅뱅 교체가 아니라 단계적으로 전환하되 최종적으로 전체 영역을 완료한다. (learned 2026-07-24) <!-- cid:intent-capture:c5 -->
- AWS 비용에 고정 상한이 없어도 비용과 운영 부담을 규모 판정 지표에서 제외하지 않는다. (learned 2026-07-24) <!-- cid:intent-capture:c6 -->
- 보안은 공개 웹 서비스 기본 수준에서 시작하고 더 높은 통제는 후속 자산 및 위협 분석에 따라 확장한다. (learned 2026-07-24) <!-- cid:intent-capture:c7 -->
- 생략된 Market Research의 build-vs-buy 및 기술 대안 비교는 Feasibility에서 수행하고, 제품 시장 조사는 이 현대화 인텐트의 범위에서 제외한다. (learned 2026-07-24) <!-- cid:feasibility:c2 -->
- EKS는 현재 프로젝트의 범위와 난이도에 맞지 않아 제외하며, 이 인텐트의 후속 설계 단계에서 다시 선택지로 질문하지 않는다. (learned 2026-07-24) <!-- cid:feasibility:c3 -->
- 코드, 아키텍처, CI/CD, AWS 및 운영을 포함한 전체 프로그램의 4-8주 완료 목표를 일정상 고위험으로 관리하되, 기능 보존과 품질 게이트를 축소하지 않는다. (learned 2026-07-24) <!-- cid:feasibility:c7 -->
- 현재 개발, 검증 및 마이그레이션에는 합성 데이터를 사용한다. 실제 사용자 개인정보, 면접 음성 또는 녹취 데이터를 도입하기 전에는 동의, 보관, 삭제, 암호화 및 접근통제를 검토하는 별도 개인정보 보호 게이트를 통과해야 한다. (learned 2026-07-24) <!-- cid:feasibility:c8 -->
- 다크 테마는 사용자 승인으로 폐기하되, 소비자 추적·빌드·시각 회귀·접근성·롤백 검증을 통과한 뒤 관련 런타임·토큰·스타일·의존성을 제거한다. (learned 2026-07-27) <!-- cid:refined-mockups:c3 -->
- 포트폴리오는 showcase 단일 형식만 유지한다. 슬라이드/canvas/PPTX 포맷과 legacy portfolio 시스템(`user_portfolios`, 7종 site renderer)은 제거 대상이며 현대화에서 구현하지 않는다. (learned 2026-07-27) <!-- cid:units-generation:c1 -->
- GitHub 공개 저장소 분석 및 portfolio defense 면접 기능은 이 현대화에서 제외한다. 관련 코드·라우트·DB 스키마는 레거시 종료 시 정리 대상이다. (learned 2026-07-27) <!-- cid:units-generation:c2 -->
- 포트폴리오 정적 에셋(tech logo SVG 90+, 배경, 샘플 이미지)은 D1 public/ 직접 서빙이 아닌 S3+CloudFront CDN으로 서빙한다. (learned 2026-07-27) <!-- cid:units-generation:c3 -->
## Scope Overrides

<!-- Custom scope rules for this project. -->

- 전체 현대화 영역은 최종 Must로 유지하고, 첫 독립 가치는 범위 축소 MVP가 아니라 현재 동작을 보호하는 회귀 기준선으로 정의한다. (learned 2026-07-24) <!-- cid:scope-definition:c5 -->
## Forbidden

<!-- Populated by practices-discovery affirmation gate. -->
<!-- Format: NEVER [behavior] (affirmed [date]) -->
<!-- Example: NEVER throw exceptions across service layer boundaries (affirmed 2026-05-17) -->

- NEVER treat current code, passing legacy tests, or approved snapshots as proof of correctness, security, intended behavior, or target architecture. (affirmed 2026-07-25)
- NEVER preserve a known defect, incomplete or unsafe implementation, dead legacy surface, or deprecated shim merely because it exists. (affirmed 2026-07-25)
- NEVER introduce EKS, Kubernetes resources, Helm, cluster add-ons, or Kubernetes-specific delivery pipelines in this intent. (affirmed 2026-07-25)
- NEVER use actual personal data, resumes, interview audio, transcripts, email, or chat data in development or verification. (affirmed 2026-07-25)
- NEVER describe same-context self-review as independent review. (affirmed 2026-07-25)
- NEVER change approved UI/UX or intended feature behavior without an explicit change decision and evidence-backed validation. (affirmed 2026-07-25)
- NEVER infer or bypass a Git branch, integration, or merge policy before Delivery Planning and CI Pipeline approve it; any emergency bypass must be auditable and recoverable. (corrected 2026-07-27)
- NEVER allow repository-wide aggregate coverage to mask a workload below the 80% final line-coverage floor. (affirmed 2026-07-25)
- NEVER hide authorization, data-integrity, migration/rollback, or protected critical-journey checks behind flaky-test quarantine. (affirmed 2026-07-25)
- NEVER expose raw exceptions, silently swallow failures, or substitute valid-looking empty state unless the fallback is explicit, observable, tested, and contractually safe. (affirmed 2026-07-25)
- NEVER deploy or release to the shared AWS environment on critical smoke, authorization, migration, or health failure. (corrected 2026-07-27)
- 미확인 레거시 동작을 코드에 존재한다는 이유만으로 제품 의도나 User Story로 승격하지 않는다. 다만 기준선·소비자 추적·처분·컷오버·동등성·이행·롤백·제거 증거에서는 제외하지 않는다. (learned 2026-07-27) <!-- cid:user-stories:c6 -->
- NEVER implement portfolio slide format, canvas layout, PPTX export, or the 7 legacy site renderers in this modernization. Showcase is the sole portfolio format. (affirmed 2026-07-27)
- NEVER implement GitHub public repository analysis or portfolio defense interview in this modernization. (affirmed 2026-07-27)
## Mandated

<!-- Populated by practices-discovery affirmation gate. -->
<!-- Format: ALWAYS [behavior] (affirmed [date]) -->
<!-- Example: ALWAYS use Result<T,E> for fallible operations in service layer (affirmed 2026-05-17) -->

- 필요한 Codex 하위 에이전트는 gpt-5.6-sol, reasoning high로 실행하고 현재 AI-DLC 단계·규칙·산출물 계약을 준수하며 인간의 책임과 최종 승인을 대체하지 않는다. (corrected 2026-07-24) <!-- cid:team-formation:c2 -->
- ALWAYS preserve the approved UI/UX and intended feature behavior while classifying current implementation independently as retain, refactor, replace, or removal candidate. (affirmed 2026-07-25)
- ALWAYS use synthetic data for development, tests, browser and security validation, migration rehearsal, load testing, and demonstrations. (affirmed 2026-07-25)
- ALWAYS plan against the two currently confirmed contributors until a later contributor joins, completes skill validation and onboarding, and passes a first paired Bolt. (affirmed 2026-07-25)
- ALWAYS extend the 4–8 week target when necessary to retain required scope protection and quality gates. (affirmed 2026-07-25)
- ALWAYS require another team member's human review for security, infrastructure, database, shared-contract, and shared-AWS-environment changes. (corrected 2026-07-27)
- ALWAYS require a separate Codex reviewer context and every required CI gate to pass before merging a lower-risk change without an available human reviewer. (affirmed 2026-07-25)
- ALWAYS make the first Walking Skeleton an authentication-and-profile slice that proves UI to API to database to the shared AWS environment to observability to rollback and leaves an outcome-and-evidence report for human approval. (corrected 2026-07-27)
- ALWAYS use a risk-based hybrid test posture, parallelize feature and test work where dependencies allow, start defect fixes with a reproducing test, enforce at least 80% line coverage per workload at the final target, and prevent changed-code coverage regression. (affirmed 2026-07-25)
- ALWAYS start UI regression protection with the complete route inventory and approved responsive states, then expand browser and accessibility coverage in isolated pre-deployment validation. (corrected 2026-07-27)
- ALWAYS give every flaky-test quarantine an owner, linked defect, visible status, and expiry no longer than one sprint. (affirmed 2026-07-25)
- ALWAYS use version-controlled delivery automation with short-lived AWS OIDC credentials and least-privilege service/resource roles; the Git trigger and merge policy remain a Delivery Planning and CI Pipeline decision. (corrected 2026-07-27)
- ALWAYS require the project owner to verify independent review, green CI, isolated validation, security health, migration, backup/restore, and rollback evidence before shared-environment deployment. (corrected 2026-07-27)
- ALWAYS stop deployment or release and execute the tested rollback on critical smoke, authorization, migration, or health failure, and record any emergency bypass with its authority, reason, recovery, and follow-up review. (corrected 2026-07-27)
- ALWAYS validate external input at each boundary and map failures to stable transport-specific error codes and envelopes with correlation identifiers. (affirmed 2026-07-25)
- ALWAYS establish one schema and migration authority in Application Design, move runtime DDL to versioned migrations, and remove replaced legacy from active source and deployment only after consumer, equivalence, migration, and rollback evidence is approved. (affirmed 2026-07-25)
## Corrections

<!-- Project-specific corrections from human feedback. -->
<!-- Format: NEVER/ALWAYS [behavior] (learned [date]) -->
- 서로 관련된 결정은 권장 기본값을 포함한 하나의 묶음으로 질문하고, 이미 확인된 사실을 반복해서 묻지 않는다. (learned 2026-07-24) <!-- cid:team-formation:c14 -->
- 현행 코드는 품질·정확성의 정답으로 간주하지 않는다. UI/UX와 의도된 기능은 보존하되 명백한 결함, 미완성·불안전 구현, 죽은 레거시는 기준선으로 미화하지 않고 유지/리팩터링/교체/제거 후보로 분류해 검증 후 개선한다. (learned 2026-07-24) <!-- cid:reverse-engineering:c3 -->
- 기능 전달 순서와 불확실성 제거 순서를 분리한다. 낮은 위험 수직 슬라이스로 초기 가치를 전달하되, AI·음성·실시간 협업처럼 프로그램을 무효화할 수 있는 고위험 가정은 시간 제한 POC로 초기에 병행한다. (learned 2026-07-27) <!-- cid:requirements-analysis:c5 -->
- Application Design에서는 Git workflow를 확정하지 않는다. Units Generation은 소유·계약 경계, Delivery Planning은 workflow 후보와 통합 순서, CI Pipeline은 branch/ruleset/required checks/merge/CODEOWNERS/queue 적용 여부, Deployment Pipeline은 병합 이후 배포·rollback을 각각 소유한다. (corrected 2026-07-27) <!-- cid:application-design:git-defer -->

## CloudWatch Anomaly Detection requires 2-week training period before activation
- Anomaly Detection alarms must be disabled at initial deployment and activated at week 3 of live operation. Gate the CDK resources behind a CloudFormation parameter `AnomalyDetectionEnabled` (default false). Enable via `cdk deploy --parameters AnomalyDetectionEnabled=true` at week 3 without a code change. (learned 2026-07-27) <!-- cid:observability-setup:c4 -->

## AWS-native observability (CloudWatch + X-Ray + ADOT) chosen over third-party APM for 2-person team
- CloudWatch + X-Ray + ADOT is sufficient for single shared-environment operation. ADOT's vendor-agnostic instrumentation keeps a future migration to Datadog/New Relic possible without re-instrumentation. No additional vendor cost. (learned 2026-07-27) <!-- cid:observability-setup:c6 -->

## 5% base trace sampling in production; 100% for errors and slow requests via SDK-level override
- The probabilistic_sampler block in the ADOT YAML must NOT be wired into the traces pipeline — sampling decisions are owned by the application SDK (ParentBasedSampler + TraceIdRatioBased). The ADOT collector receives the SDK decision via traceparent header. (learned 2026-07-27) <!-- cid:observability-setup:c7 -->

## Two-attribute SNS routing pattern for PagerDuty urgency vs routing
- Use two independent SNS message attributes: `Severity` (CRITICAL/absent) controls whether PagerDuty receives the message; `IncidentSeverity` (P1/P2/P3) controls PagerDuty urgency (HIGH vs MEDIUM). This decouples the `(CRITICAL)` routing flag in alarms.md from urgency level, preventing P2 alarms tagged CRITICAL from triggering P1-level phone calls. (learned 2026-07-27) <!-- cid:incident-response:c5 -->

## S2 platform-api stop-before-start means any rollback causes ~30s planned downtime
- ECS stop-before-start (minimumHealthyPercent=0) for platform-api prevents dual-write Yjs state conflicts but means rollback to previous task definition incurs ~30 seconds of complete service unavailability. Document this in runbooks so on-call engineers set correct user-impact expectations before triggering rollback. (learned 2026-07-27) <!-- cid:incident-response:c3 -->
