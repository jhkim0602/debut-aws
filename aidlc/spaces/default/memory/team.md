# Team-Level Rules

> This team's affirmed practices and corrections. Loaded after `org.md` as
> strict-additive guidance; contradictions with broader policy are rejected.
> Populated by the practices-discovery affirmation gate. Edit at the gate,
> not directly.

## Way of Working

We defer the Git branch, integration, and merge strategy to Delivery Planning and the CI Pipeline gate. Units Generation defines only owner and contract boundaries; it does not imply a branch model. We plan delivery capacity against the contributors who are actually available, but application boundaries are chosen for parallel development rather than constrained to two-person operation. We establish the regression baseline and high-risk POCs first, then deliver small user-journey vertical slices. We pair or mob for high-risk design, POCs, recovery, and onboarding, and use solo implementation with truthful cross-review elsewhere.

Review is risk-based. Security, infrastructure, database, shared-contract, and shared-AWS-environment changes require another team member's human review. When that reviewer is unavailable, a lower-risk change may integrate only with a separate Codex reviewer context and every required CI gate green. Emergency bypass of the approved integration policy must be named, justified, auditable, recoverable, and followed by review. We record whether evidence came from human cross-review, an independent Codex reviewer context, or automation; same-context self-review is not independent review.

The 4–8 week target is a planning risk, not permission to weaken scope protection or quality. We extend the schedule when required gates cannot be completed safely. Existing implementation is evidence, not the target: we preserve only the approved UI/UX and intended behavior, classify code as retain, refactor, replace, or removal candidate, and improve or remove defective, incomplete, unsafe, or dead legacy when verification supports the disposition.

## Walking Skeleton

Our first Construction Bolt is a solo, gated authentication-and-profile vertical slice. It proves the smallest protected path from UI through the representative API and database to the single shared AWS execution environment, then demonstrates smoke verification, observability, and rollback. It uses synthetic data, excludes EKS and Kubernetes-specific machinery, and protects approved UI/UX and intended behavior without freezing known defects.

The Bolt is complete only when its result report records the exercised UI, API, database, shared-environment deployment, telemetry, failure/rollback rehearsal, actual outcomes, unresolved defects, and evidence links. Human approval of that report unlocks the remaining Bolts.

## Testing Posture

We use a risk-based hybrid and parallelize feature and test work where dependencies allow. Critical user behavior is specified with BDD/ATDD; domain logic and boundaries use unit and contract tests alongside implementation; every defect fix begins with a reproducing regression test. The final line-coverage floor is 80% for each workload, with changed-code coverage prevented from regressing. A high aggregate cannot hide an untested workload.

We split feedback by cost. Candidate changes run locked installs, format/lint/type/build checks, fast unit tests, affected contract/integration tests, coverage gates, and applicable security checks before integration. Heavier cross-workload, migration/rollback, smoke, visual, critical-journey, browser, accessibility, restore, and applicable NFR suites run in an isolated validation window or ephemeral test resource before an approved shared-environment deployment. Expensive full-system tests need not block every local iteration, but their assigned integration or deployment gate remains blocking.

UI protection starts with the complete route inventory and approved responsive states. Candidate integration blocks on Chromium critical journeys; the pre-deployment validation window progressively adds Firefox/WebKit, viewport, accessibility, and state coverage. A flaky-test quarantine requires an owner, linked defect, visible reporting, and an expiry of no more than one sprint; authorization, data-integrity, migration/rollback, and protected critical-journey checks are never hidden by quarantine.

All fixtures, browser flows, migration rehearsals, security probes, and load tests use deterministic synthetic data. Passing legacy tests or snapshots do not make defective, incomplete, unsafe, or dead behavior correct.

## Deployment

We use version-controlled delivery automation with short-lived AWS OIDC credentials and least-privilege roles separated by service and resource purpose. The current target is one AWS account, one primary Region/VPC, and one shared execution environment; it does not replicate dev, staging, or production-like resources. The exact Git event that triggers integration or deployment remains open until Delivery Planning and CI Pipeline approval. EKS, Kubernetes resources, Helm, cluster add-ons, and Kubernetes-specific pipelines remain excluded.

We build once and attach the source revision, artifact digest, and SBOM. The project owner approves deployment to the shared environment only after reviewing independent review, green CI, isolated validation, security, migration, backup/restore, and rollback evidence. Critical smoke, authorization, migration, or health failure stops deployment or release and triggers the tested rollback. Emergency bypass is named, justified, auditable, recoverable, and followed by review.

Delivery gates include secret, SAST, dependency/license, and SBOM checks. New Critical or High findings block; accepted baseline debt requires an owner, justification, and expiry and is reduced by ratchet. IaC scanning becomes required when IaC exists, and image scanning when container images exist. DAST runs only in an isolated validation window or ephemeral test resource against affected exposed boundaries, never against real data.

## Code Style

Each workload has one explicit dependency authority and an executable toolchain. TypeScript uses Prettier, ESLint, and `tsc`; Python uses Ruff and mypy. We ratchet from a measured baseline rather than performing an unprotected repository-wide style rewrite. Naming and physical layout remain language-idiomatic, while new or materially changed code is separated by feature/domain responsibility and reason to change.

Every external input is validated once at its HTTP, WebSocket, Socket.IO/Yjs, CLI, or persistence boundary and converted to typed internal data. Expected and unexpected failures map to stable transport-specific error codes and envelopes with correlation identifiers. Silent catches, raw exception leakage, and valid-looking empty-state substitution are not accepted; a fallback must be explicit, observable, tested, and contractually safe.

Application Design establishes a single schema and migration authority. Follower schemas are generated and validated from it or removed, and runtime DDL moves to versioned, rehearsed migrations. Replaced legacy leaves the active source and deployment tree only after consumer tracing, behavioral equivalence, migration, and rollback evidence are approved; history remains in a Git tag or archive branch rather than in live compatibility debris.
## Forbidden

<!-- Team-specific forbidden patterns -->

## Mandated

<!-- Team-specific mandates -->

## Corrections

<!-- Self-learning loop appends here. -->

- 2026-07-27 — The user withdrew any fixed Git strategy from Application Design and delegated its selection to Delivery Planning and CI Pipeline.
- 2026-07-27 — The user replaced replicated logical environments with one shared AWS execution environment; quality, security, migration, backup/restore, and rollback gates remain mandatory.
