# Discovered Hard Constraints

## Mandated

- ALWAYS preserve the approved UI/UX and intended feature behavior while classifying current implementation independently as retain, refactor, replace, or removal candidate.
- ALWAYS use synthetic data for development, tests, browser and security validation, migration rehearsal, load testing, and demonstrations.
- ALWAYS plan against the two currently confirmed contributors until a later contributor joins, completes skill validation and onboarding, and passes a first paired Bolt.
- ALWAYS extend the 4–8 week target when necessary to retain required scope protection and quality gates.
- ALWAYS require another team member's human review for security, infrastructure, database, shared-contract, and production-like changes.
- ALWAYS require a separate Codex reviewer context and every required CI gate to pass before merging a lower-risk change without an available human reviewer.
- ALWAYS make the first Walking Skeleton an authentication-and-profile slice that proves UI to API to database to AWS staging to observability to rollback and leaves an outcome-and-evidence report for human approval.
- ALWAYS use a risk-based hybrid test posture, parallelize feature and test work where dependencies allow, start defect fixes with a reproducing test, enforce at least 80% line coverage per workload at the final target, and prevent changed-code coverage regression.
- ALWAYS start UI regression protection with the complete route inventory and approved desktop/mobile states, then expand browser and accessibility coverage at staging and release.
- ALWAYS give every flaky-test quarantine an owner, linked defect, visible status, and expiry no longer than one sprint.
- ALWAYS use GitHub Actions with short-lived AWS OIDC credentials and least-privilege environment roles for CI and AWS deployment.
- ALWAYS require the project owner to verify independent review, green CI, staging smoke and security health, and migration/rollback evidence before production-like promotion.
- ALWAYS stop promotion and execute the tested rollback on critical smoke, authorization, or health failure, and record any emergency bypass with its authority, reason, and follow-up review.
- ALWAYS validate external input at each boundary and map failures to stable transport-specific error codes and envelopes with correlation identifiers.
- ALWAYS establish one schema and migration authority in Application Design, move runtime DDL to versioned migrations, and remove replaced legacy from active source and deployment only after consumer, equivalence, migration, and rollback evidence is approved.

## Forbidden

- NEVER treat current code, passing legacy tests, or approved snapshots as proof of correctness, security, intended behavior, or target architecture.
- NEVER preserve a known defect, incomplete or unsafe implementation, dead legacy surface, or deprecated shim merely because it exists.
- NEVER introduce EKS, Kubernetes resources, Helm, cluster add-ons, or Kubernetes-specific delivery pipelines in this intent.
- NEVER use actual personal data, resumes, interview audio, transcripts, email, or chat data in development or verification.
- NEVER describe same-context self-review as independent review.
- NEVER change approved UI/UX or intended feature behavior without an explicit change decision and evidence-backed validation.
- NEVER apply a direct change to `main` except for auditable emergency recovery.
- NEVER allow repository-wide aggregate coverage to mask a workload below the 80% final line-coverage floor.
- NEVER hide authorization, data-integrity, migration/rollback, or protected critical-journey checks behind flaky-test quarantine.
- NEVER expose raw exceptions, silently swallow failures, or substitute valid-looking empty state unless the fallback is explicit, observable, tested, and contractually safe.
- NEVER promote to production-like on critical smoke, authorization, or health failure.
