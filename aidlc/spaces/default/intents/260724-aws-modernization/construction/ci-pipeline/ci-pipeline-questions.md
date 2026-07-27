# CI Pipeline — Clarifying Questions and Answers

All answers were auto-derived from the discovered workspace artifacts. No blocking ambiguities remain. This file documents the derivation for traceability.

## Q1: What CI tool is in use?

**Answer**: GitHub Actions. Five workflow files discovered in `.github/workflows/`: `ci.yml`, `deploy.yml`, `security-baseline.yml`, `cdk-diff.yml`, `rollback.yml`.

**Source**: Filesystem discovery of `.github/workflows/` directory.

## Q2: What is the branch strategy?

**Answer**: Branch strategy is deferred to Delivery Planning and the CI Pipeline gate per team.md corrections (`cid:application-design:git-defer`). Current trigger configuration (`push` to `main`/`develop`, `pull_request` to `main`) was found in `ci.yml` and is documented as-is. The merge model (squash/merge/rebase) and protected-branch ruleset are recorded in the quality-gates.md branch protection section but the strategy decision belongs to Delivery Planning.

**Source**: `ci.yml` triggers block; team.md `## Corrections` section.

## Q3: What quality gates are required before merge?

**Answer**: Gates 1–10 documented in `quality-gates.md`. Source of truth: `construction/build-and-test/build-and-test-summary.md` §Quality Gates Required Before Merge. Translated directly into CI job configuration.

**Source**: `build-and-test-summary.md` §Quality Gates.

## Q4: What artifact repositories are used?

**Answer**:
- **Container images**: Amazon ECR (login via `aws-actions/amazon-ecr-login@v2`; tagged with git SHA)
- **Coverage reports**: GitHub Actions artifacts (14-day retention)
- **Rollback records**: S3 bucket `<account>-platform-deploy-audit/rollback/`
- **Security scan results**: GitHub Security tab (SARIF upload)

**Source**: `ci.yml` `build-push-images` job; `deploy.yml` `record-stable` step; `security-baseline.yml` upload step.
