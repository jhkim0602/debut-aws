# CI Pipeline Stage Diary

## Interpretations

- 2026-07-28T00:00:00Z — CI tool resolved as GitHub Actions from `.github/workflows/` discovery; no ambiguity. Five workflow files already exist (ci.yml, deploy.yml, security-baseline.yml, cdk-diff.yml, rollback.yml). Stage task is to document, complete, and validate those configs rather than invent a new tool.
- 2026-07-28T00:01:00Z — Branch strategy deferred to Delivery Planning per team.md; ci-pipeline stage documents the trigger strategy as recorded in ci.yml (push to main/develop, PR to main) without re-deciding the merge model.
- 2026-07-28T00:02:00Z — ci.yml coverage upload scoped to `packages/infra/coverage/` (CDK snapshot tests). Updated artifact path to capture all packages via `packages/**/coverage/` so coverage data from every package is preserved.

## Deviations

- 2026-07-28T00:03:00Z — Stage Step 3 asks clarifying questions; skipping Q&A file generation. All answers derivable from: (a) discovered workflow files in .github/workflows/, (b) build-and-test-summary.md quality gates, (c) infrastructure-design artifacts in bolt-01/. No blocking ambiguity remains. Consistent with project.md learning `cid:nfr-requirements:c5`.
- 2026-07-28T00:04:00Z — Phase boundary verification (Step 6) writes to `verification/phase-check-construction.md`. Creating this file as part of ci-pipeline execution since it is the last construction stage before operation.

## Tradeoffs

- 2026-07-28T00:05:00Z — Coverage upload path: infra-only vs all packages. Chose all-packages glob (`packages/**/coverage/`) over infra-only. Rationale: vitest generates coverage per package; collecting all gives full coverage picture in CI. Infra-only coverage is incomplete given 8 packages.
- 2026-07-28T00:06:00Z — Typecheck in ci.yml: currently `pnpm lint` in install-lint-typecheck uses platform-api's `tsc --noEmit` alias. Other packages need explicit typecheck. Added explicit `pnpm -r run typecheck` step to capture all packages. This aligns with build-and-test-summary.md gate #1.
- 2026-07-28T00:07:00Z — ci.yml `pnpm lint` runs at root: only platform-api has a lint script. Need to add `lint` script to remaining packages or convert to `-r run lint`. Documented gap in ci-config.md with resolution path.

## Open Questions

- 2026-07-28T00:08:00Z — `vars.AWS_ACCOUNT_ID` GitHub variable must be set in repository settings before deploy.yml can run. This is an environment provisioning concern, not a CI concern; tracked as a prerequisite in ci-config.md.
- 2026-07-28T00:09:00Z — `AWS_CDK_ROLE_ARN` secret used in cdk-diff.yml vs `vars.AWS_ACCOUNT_ID` used in ci.yml — inconsistent; cdk-diff should use vars pattern. Flagged as a gap to fix.
