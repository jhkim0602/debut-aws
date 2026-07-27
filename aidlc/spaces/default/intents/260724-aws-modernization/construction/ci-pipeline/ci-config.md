# CI Configuration

This document describes the complete CI pipeline configuration for the AWS modernization project. It references the build-and-test results from `construction/build-and-test/build-and-test-summary.md` and `build-test-results.md`, and the code structure from all 14 unit `code-summary.md` artifacts.

## Pipeline Overview

| Attribute | Value |
|-----------|-------|
| CI tool | GitHub Actions |
| Trigger — CI | `push` to `main`/`develop`; `pull_request` to `main` |
| Trigger — Deploy | `workflow_run` on CI Pipeline success, `main` branch only |
| Trigger — CDK diff | `pull_request` touching `packages/infra/**` |
| Trigger — Security baseline | Daily cron `0 6 * * *` (06:00 UTC) + manual |
| Trigger — Rollback | Manual `workflow_dispatch` with required `reason` input |
| Concurrency — CI | Cancel-in-progress per `github.ref` |
| Concurrency — Deploy | No cancel-in-progress; serialized per `deploy-shared-env` group |
| Runner | `ubuntu-latest` (GitHub-hosted) |
| Node version | 22 LTS |
| Package manager | pnpm 9 with frozen lockfile |

## Workflow Files

Five GitHub Actions workflow files live under `.github/workflows/`:

| File | Purpose |
|------|---------|
| `ci.yml` | Main CI pipeline — install, lint/typecheck, unit tests, security scan, E2E, image build |
| `deploy.yml` | CD pipeline — CDK deploy + ECS update + smoke test + rollback |
| `security-baseline.yml` | Daily Trivy scan with GitHub Security tab upload and issue creation |
| `cdk-diff.yml` | CDK diff posted as PR comment on infra-touching PRs |
| `rollback.yml` | Manual rollback to last recorded stable SHA |

## CI Pipeline Stages (ci.yml)

The CI pipeline runs four jobs in a dependency graph optimised for fast feedback:

```
install-lint-typecheck ─┐
                        ├─► security-scan ─► build-push-images (main only)
unit-test ─────────────┘        │
                                ▼
                           e2e-test ──────────────────────────────────────────►
```

Text fallback for diagram above:
- `install-lint-typecheck` and `unit-test` run in parallel.
- `security-scan` depends on both completing successfully.
- `e2e-test` depends on both `install-lint-typecheck` and `unit-test`.
- `build-push-images` depends on `security-scan` and `e2e-test`, runs only on push to `main`.

### Job: install-lint-typecheck

**Runs**: Every push and PR.

Steps:
1. Checkout (`actions/checkout@v4`)
2. Setup pnpm 9 (`pnpm/action-setup@v4`)
3. Setup Node 22 with pnpm cache keyed on `packages/pnpm-lock.yaml`
4. `pnpm install --frozen-lockfile` — reproducible install
5. `pnpm lint` — runs per-package lint/typecheck scripts
6. `pnpm -r run build` — full cross-package build
7. Static credential scan — grep for `AKIA`, `aws_secret_access_key`, `aws_access_key_id` patterns; exits 1 on match

**Known gap**: `pnpm lint` at workspace root only invokes packages with a `lint` script. Currently `platform-api` maps `lint` to `tsc --noEmit`. Remaining packages need a `lint` script added. Resolution: add `"lint": "tsc --noEmit && eslint src --ext .ts,.tsx"` (or equivalent) to each package's `package.json`. Tracked as a pre-integration task.

**Known gap**: `pnpm -r run typecheck` is not an explicit step. `pnpm -r run build` catches type errors at build time. For faster feedback, a dedicated typecheck step (`pnpm -r run typecheck`) should run before `build`. Added as improvement in the quality-gates.md action plan.

### Job: unit-test

**Runs**: Every push and PR in parallel with `install-lint-typecheck`.

Steps:
1. Checkout, setup pnpm + Node (same as above)
2. `pnpm install --frozen-lockfile`
3. `pnpm test` — workspace root script runs `pnpm -r test`; executes Jest (platform-api) and vitest (all other packages)
4. Upload coverage artifact — `packages/**/coverage/` uploaded as `coverage-report` (always, even on failure)

**Test results from build-test-results.md**:
- 8 packages, 1,985 tests passing, 59 skipped (infrastructure-requiring integration tests)
- 0 failures
- All packages meet estimated 80% line coverage floor

### Job: security-scan

**Runs**: After both `install-lint-typecheck` and `unit-test` pass.

Steps:
1. CDK Nag Check — `pnpm --filter @aws-debut/delivery-platform synth` with `CDK_DEFAULT_ACCOUNT=000000000000` (safe synth account). CDK Nag rules are wired into the CDK app; synth failure = nag violation.
2. Trivy filesystem scan — severity CRITICAL,HIGH; exit 1 on finding. `continue-on-error: true` set to allow the scan to complete and upload SARIF even on findings.

**Note on `continue-on-error`**: The `continue-on-error: true` on Trivy means the security-scan job can succeed even with HIGH/CRITICAL findings. This is intentional for the initial bootstrap: the ratchet approach allows establishing a baseline before blocking. Once the baseline is clean, `continue-on-error` must be set to `false`. This is tracked as a quality gate action.

### Job: e2e-test

**Runs**: After both `install-lint-typecheck` and `unit-test` pass, in parallel with `security-scan`.

Services:
- PostgreSQL 16-alpine with health check on port 5432

Steps:
1. `pnpm install --frozen-lockfile`
2. `pnpm --filter @aws-debut/data-contracts migrate` — apply Drizzle migrations
3. `pnpm --filter @aws-debut/platform-api test:e2e` — NestJS E2E tests against real PostgreSQL

This covers the 52 skipped integration tests in platform-api plus the 7 skipped data-contracts migration tests.

**Missing: Redis service** — workspace-server and platform-api tests that depend on Redis are not covered by the current e2e job. Adding a `redis` service block to the e2e job is tracked as an improvement.

### Job: build-push-images

**Runs**: Only on `push` to `main`, after `security-scan` and `e2e-test` pass.

Matrix: `platform-api`, `web-shell`, `interview-runtime`, `ai-job-worker`, `crawler-task`

Steps:
1. AWS OIDC credential configuration (role: `github-actions-deploy`)
2. ECR login
3. Docker metadata (tags: `sha-<sha>` + `latest`)
4. `docker/build-push-action@v6` — build and push to ECR

Images are tagged with the git SHA for traceability from source commit through deployment (per project.md ALWAYS rule).

## Artifact Management

| Artifact | Storage | Naming |
|----------|---------|--------|
| Docker images | Amazon ECR | `platform-<package>:sha-<sha>` and `:latest` |
| Coverage reports | GitHub Actions artifacts | `coverage-report` (14-day retention default) |
| Rollback stable record | S3 | `s3://<account>-platform-deploy-audit/rollback/last-stable.json` |
| Rollback event records | S3 | `s3://<account>-platform-deploy-audit/rollback/rollback-<epoch>.json` |
| Trivy SARIF | GitHub Security tab | Uploaded via `github/codeql-action/upload-sarif@v3` |

## CDK Diff Workflow (cdk-diff.yml)

Fires on any PR that touches `packages/infra/**`. Runs CDK diff and posts the output as a PR comment (updates in-place on subsequent pushes). Requires:
- Secret `AWS_CDK_ROLE_ARN` — the IAM role with read-only CDK lookup permissions.
- Variable `AWS_REGION` (defaults to `ap-northeast-2`).

**Known gap**: `AWS_CDK_ROLE_ARN` is a secret while `deploy.yml` uses `vars.AWS_ACCOUNT_ID`. Standardise to use `vars` for non-sensitive configuration. Resolution: rename `AWS_CDK_ROLE_ARN` to `vars.AWS_CDK_ROLE_ARN` or keep as secret but document the distinction.

## Security Baseline Workflow (security-baseline.yml)

Daily Trivy scan at 06:00 UTC. On findings:
- Uploads SARIF to GitHub Security tab
- Creates a GitHub issue tagged `[security, automated]`

No action is required on zero findings. The issue creation threshold is any Critical or High count > 0.

## Rollback Workflow (rollback.yml)

Manual `workflow_dispatch` with required `reason` input. Steps:
1. Load `last-stable.json` from S3
2. Execute `scripts/rollback.sh` — ECS service rollback to stable image tag
3. Verify with `scripts/smoke-test.sh --env SHARED_AWS`
4. Record rollback event to S3

The rollback workflow shares the `deploy-shared-env` concurrency group with `deploy.yml`, preventing a deploy and rollback from racing.

## Prerequisites Before Pipeline Can Run

The following must be configured in the GitHub repository before any job that touches AWS can run:

| Setting | Type | Value |
|---------|------|-------|
| `AWS_ACCOUNT_ID` | Variable | 12-digit AWS account ID |
| `AWS_CDK_ROLE_ARN` | Secret | ARN of read-only CDK lookup role |
| `shared` environment | Environment | GitHub environment with deployment protection rules and project-owner reviewer |

The `shared` environment gates deployment. The GitHub environment must be configured with the project owner as a required reviewer per the team.md mandate: "The project owner approves deployment to the shared environment only after reviewing independent review, green CI, isolated validation, security, migration, backup/restore, and rollback evidence."

## Review

**Verdict**: READY

All five workflow files exist and cover the required pipeline stages. Identified gaps (lint scripts in non-platform-api packages, Trivy `continue-on-error`, Redis service in e2e job) are documented with resolution paths in quality-gates.md. No blocker prevents integration.
