**Collaborator:** aidlc-quality-agent

## Contribution

### Fixed quality guardrails

- **[FIXED]** This enterprise workflow uses the Comprehensive test strategy. Tests are a first-class deliverable, the test pyramid applies, and testing must cover unit, integration/contract, focused end-to-end, and—where NFRs require them—performance and security validation.
- **[FIXED]** Before modernization changes, capture a reproducible brownfield baseline for all four workloads at a named commit and environment: clean install/build, type/lint results, discovered tests with pass/fail/skip/duration, and measured coverage. Existing failures must be recorded as defects, not accepted as intended behavior.
- **[FIXED]** Maintain at least 80% line coverage and run tests before merge. Coverage is a floor and diagnostic signal, not evidence by itself that behavior, branches, authorization, failure handling, or user journeys are correct.
- **[FIXED]** Protect the approved UI/UX and intended feature contract, including a one-to-one inventory of all 62 source routes with set difference zero. Known defects, unsafe paths, incomplete endpoints, and dead legacy must not be converted into golden expectations.
- **[FIXED]** Use only deterministic synthetic fixtures for development, migration rehearsal, browser tests, service tests, and load tests. EKS/Kubernetes test infrastructure is outside this intent.
- **[FIXED]** The 4–8 week target may be extended; required regression and release gates must not be waived to preserve the date.

### Evidence-backed assessment

- **[EVIDENCE]** `web/package.json` exposes only two narrow test commands. The inventory contains 14 TypeScript test files and 49 `node:test` cases, but no comprehensive runner, browser E2E suite, or committed coverage configuration/report. Passing status, isolation, assertion quality, and flakiness are unverified.
- **[EVIDENCE]** `ai-interview` contains nine `unittest` files and 119 test methods, but has no committed coverage, Ruff, Black, or mypy policy. The large voice-runtime suite is a maintenance-risk signal, not proof of adequate voice/WebSocket coverage.
- **[EVIDENCE]** `workspace-server` and `crawler` have no observed automated suites. High-risk gaps include identity and room isolation, Socket.IO/Yjs ordering/reconnect/persistence, crawler parsing/deduplication/idempotency/partial failure, and provider timeout/quota behavior.
- **[EVIDENCE]** `web/next.config.mjs` allows TypeScript and ESLint failures through production builds. No committed project-owned CI workflow or root command currently provides a reproducible four-workload quality gate.
- **[EVIDENCE]** The shared boundaries—HTTP, voice WebSocket, Socket.IO, Yjs, database schemas/migrations, and external providers—have no demonstrated contract suite. Current test counts therefore cannot support a release-readiness claim.
- **[EVIDENCE]** No build, test, coverage, visual regression, E2E, accessibility, load, resilience, or deployment rollback result has yet been executed and recorded. All current quality statements are baseline requirements or static observations, not achieved status.

### Quality additions and corrections for lead integration

- **[QUALITY RECOMMENDATION]** Use an approximate 75/20/5 unit/integration/E2E pyramid. Map every acceptance criterion to the lowest reliable test layer; do not attempt to encode every interaction as a browser E2E test.
- **[QUALITY RECOMMENDATION]** Protect all 62 routes with a generated route-inventory check and deterministic visual snapshots at approved states/viewports. Keep browser E2E focused on critical cross-workload journeys such as authentication/profile, interview HTTP/voice, collaboration Socket.IO/Yjs, and crawler-to-content visibility.
- **[QUALITY RECOMMENDATION]** Separate CI gates by feedback cost:
  - PR gate: locked installs, format/lint/type/build, fast unit tests, affected contract/integration tests, coverage floor/ratchet, and no newly skipped tests.
  - Main/staging gate: full integration and provider-contract suites with controlled fakes, migration/rollback rehearsal, smoke tests, affected visual checks, and critical-journey E2E.
  - Release gate: full approved visual/browser matrix, accessibility checks, end-to-end journeys, rollback/restore evidence, unresolved-defect review, and NFR validation.
- **[QUALITY RECOMMENDATION]** Do not make every E2E, soak, or full load test block every PR. Keep the PR path fast enough for short-lived branches (target under ten minutes); run expensive full-system suites on staging, nightly, or release triggers while retaining blocking release semantics.
- **[QUALITY RECOMMENDATION]** Require independent, repeatable tests: each test owns and cleans its synthetic data, avoids execution-order dependencies and shared mutable state, pins time/randomness where relevant, and never depends on live paid providers for the normal PR gate. Provider adapters need deterministic error/timeout/quota/fallback contract tests plus separately controlled synthetic smoke probes.
- **[QUALITY RECOMMENDATION]** Add branch and changed-code coverage reporting so repository-wide line coverage cannot hide untested new logic or zero-tested workloads. Give higher assurance to authentication/authorization, room membership, schema migration, retry/idempotency, data-loss, and provider-failure paths; selective mutation/property testing is justified only for these critical modules.
- **[QUALITY RECOMMENDATION]** Adopt a defect policy in which every fixed defect first gets a reproducing regression test. Distinguish pre-existing baseline defects from newly introduced regressions; no change may increase failures, skips, flaky quarantines, or unexplained visual diffs.
- **[QUALITY RECOMMENDATION]** Quarantine is a temporary exception with an owner, linked defect, expiry, and visible CI reporting. Authentication, authorization, data integrity, migration/rollback, and protected critical journeys must never be hidden by quarantine.
- **[QUALITY RECOMMENDATION]** Performance practice should measure percentiles rather than averages and retain target-versus-actual evidence: p50/p95/p99 latency, throughput, error rate, saturation, and cost for HTTP; connection/message/reconnect behavior for WebSocket/Socket.IO/Yjs; and records/sec, completion time, idempotency, and partial-failure recovery for crawler jobs. Validate autoscaling only for the AWS services later selected, using a production-like environment and synthetic data.

### Human decisions still required

- **[HUMAN DECISION]** Define how the fixed 80% line floor is aggregated (repository, per workload, or both), plus branch/changed-code and critical-module thresholds. The recommendation is 80% per workload plus a non-decreasing changed-code gate, so an untested workload cannot be masked by another.
- **[HUMAN DECISION]** Choose the default development cadence: TDD, BDD/ATDD for behavior, tests-alongside, or a documented hybrid. Regardless of cadence, a discovered defect requires a reproducing test before its fix is accepted.
- **[HUMAN DECISION]** Approve the protected critical journeys, browser/viewport/state matrix, accessibility target, and visual-diff approval authority. Golden snapshots must be human-approved and must not silently absorb known defects.
- **[HUMAN DECISION]** Set the maximum PR feedback time, expensive-suite schedule, flaky-test quarantine expiry, and release-blocking defect policy. Recommended defaults are PR feedback under ten minutes, quarantine no longer than one sprint, and zero open P0/P1 defects at release.
- **[HUMAN DECISION]** Define measurable performance/reliability targets and representative load profiles before Performance Validation: latency percentiles, throughput/concurrency, error rate, reconnect/recovery behavior, availability window, RTO/RPO, and allowable regression percentage.
- **[HUMAN DECISION]** Decide whether an external CI system already exists and should be verified/migrated or whether the repository-owned pipeline becomes the sole quality authority. Until verified, external hooks and dashboards cannot count as quality-gate evidence.

## Positions

- **AGREE:** Keep the organization’s 80% line-coverage floor while stating that current coverage is unknown — the repository contains no coverage configuration or executed report.
- **AGREE:** Establish the four-workload baseline before changes and protect every approved route with route inventory, visual regression, and representative E2E coverage — this is necessary for safe modernization.
- **AGREE:** Prioritize identity, authorization, membership, schema migration, retry/idempotency, and provider-failure tests — static evidence identifies these as the highest regression and safety risks.
- **AGREE:** Use synthetic data only and exclude EKS/Kubernetes-specific test infrastructure — both are fixed project constraints.
- **OBJECT:** “Make lint, type checking, tests, coverage, security scans, and artifact creation blocking CI gates” is too coarse if it implies every full E2E/performance suite on every PR — split fast PR, staging integration, and release/NFR gates while keeping the final release gate blocking.
- **OBJECT:** Line coverage alone is insufficient and repository aggregation could mask the completely untested `workspace-server` and `crawler` workloads — add branch/changed-code visibility and decide per-workload enforcement explicitly.
- **OBJECT:** “Add tests first” for selected areas should not silently decide the team’s overall TDD posture — make tests-before-fix mandatory for defects, but leave the general TDD/BDD/tests-alongside cadence to the human interview.
- **OBJECT:** Existing passing tests or approved snapshots must not freeze incorrect, incomplete, unsafe, or dead legacy behavior — only the approved UI/UX and intended feature contract are protected.
