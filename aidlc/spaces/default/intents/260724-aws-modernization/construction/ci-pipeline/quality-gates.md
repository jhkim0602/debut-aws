# Quality Gates

This document defines all quality gates enforced in the CI pipeline, their current status, and the action plan for any gaps. It references the quality gate requirements in `construction/build-and-test/build-and-test-summary.md` and is traceable to the build-test-results.md findings.

## Gate Definitions

Quality gates are grouped into two windows:

1. **Candidate Gate** — runs on every push and PR; blocks integration if any gate fails
2. **Pre-deployment Validation Window** — runs in an isolated window before shared-environment deployment; blocks deployment if any gate fails

### Candidate Gate (CI — runs on every commit)

| # | Gate | Workflow job | Command | Status |
|---|------|-------------|---------|--------|
| 1 | Typecheck | install-lint-typecheck | `pnpm lint` (maps to `tsc --noEmit` per package) | **Partial** — see action |
| 2 | Lint (security rules included) | install-lint-typecheck | `pnpm lint` | **Partial** — see action |
| 3 | Build | install-lint-typecheck | `pnpm -r run build` | **PASS** |
| 4 | Static credential scan | install-lint-typecheck | grep for AKIA/aws_secret patterns | **PASS** |
| 5 | Unit tests (all packages) | unit-test | `pnpm test` (→ `pnpm -r test`) | **PASS** — 1,985 passing, 0 failing |
| 6 | Coverage floor (80% per package) | unit-test | `pnpm -r run test --coverage` | **Not yet measured** — see action |
| 7 | Changed-code coverage non-regression | unit-test | PR diff coverage check | **Not yet configured** — see action |
| 8 | Dependency audit (no new High/Critical) | security-scan | Trivy fs scan | **PASS** (continue-on-error — see action) |
| 9 | CDK Nag | security-scan | `pnpm --filter infra synth` | **PASS** |
| 10 | Integration tests (E2E with PostgreSQL) | e2e-test | `pnpm --filter platform-api test:e2e` | **PASS** |

### Pre-deployment Validation Window (before shared-env deploy)

| # | Gate | Tool/Step | Status |
|---|------|-----------|--------|
| 11 | Critical-path E2E (Chromium) | Playwright — auth + job-application + portfolio journeys | **Not yet configured** — see action |
| 12 | Load test (k6 SLO thresholds) | k6 average-load test (`packages/platform-api/test/load/`) | **Scripts exist, not yet in pipeline** — see action |
| 13 | DAST (ephemeral test resource) | OWASP ZAP or equivalent | **Not yet configured** — see action |
| 14 | Project owner approval | GitHub environment protection (`shared` environment) | **Configured** — requires reviewer |

## Current Test Results (from build-test-results.md)

All 1,985 unit tests pass. 59 integration tests are correctly skipped in the unit window (require live infrastructure). E2E job covers the PostgreSQL-dependent tests via the `services.postgres` block.

```
platform-api:      761 passed, 52 skipped (integration)
data-contracts:     34 passed,  7 skipped (migration round-trips)
content-ingestion: 239 passed
features:          146 passed
web-shell:         204 passed
workspace-server:  201 passed
infra:             155 passed
ai-job-worker:     245 passed
─────────────────────────────
Total:           1,985 passed, 59 skipped, 0 failed
```

## Action Plan for Gate Gaps

### Action 1 — Add `lint` and `typecheck` scripts to all packages

**Gap**: Only `platform-api` has a `lint` script. `pnpm lint` at workspace root silently skips packages without the script.

**Resolution**:
```jsonc
// Add to each package's package.json that lacks lint:
"scripts": {
  "lint": "eslint src --ext .ts,.tsx --max-warnings 0",
  "typecheck": "tsc --noEmit"
}
```

Packages needing updates: `data-contracts`, `content-ingestion`, `features`, `web-shell`, `workspace-server`, `infra`, `ai-job-worker`.

**Target**: Before first PR integration into the integration branch.

**CI change**: Add `pnpm -r run typecheck` as an explicit step in `install-lint-typecheck` before the build step.

### Action 2 — Enable coverage measurement and reporting in CI

**Gap**: Coverage is not currently measured in the CI run. The 80% floor is estimated but not enforced by automation.

**Resolution — add to unit-test job**:
```yaml
- run: pnpm -r run test -- --coverage
- name: Check coverage floors
  run: |
    node -e "
      const fs = require('fs');
      const glob = require('glob');
      const summaries = glob.sync('packages/**/coverage/coverage-summary.json');
      let failed = false;
      for (const f of summaries) {
        const data = JSON.parse(fs.readFileSync(f,'utf8'));
        const lines = data.total.lines.pct;
        const pkg = f.split('/').slice(-4,-2).join('/');
        if (lines < 80) { console.error('FAIL: ' + pkg + ' lines=' + lines + '% (< 80%)'); failed = true; }
        else { console.log('PASS: ' + pkg + ' lines=' + lines + '%'); }
      }
      if (failed) process.exit(1);
    "
```

**Target**: Before first PR integration.

### Action 3 — Enforce Trivy as a blocking gate

**Gap**: `continue-on-error: true` on the Trivy step means HIGH/CRITICAL findings do not fail the security-scan job.

**Approach (ratchet)**:
1. Run `pnpm audit --audit-level=high` and Trivy scan locally to establish the current baseline count.
2. Record the baseline in a `security-baseline.json` committed to the repo.
3. In CI, compare new finding count against baseline; fail only if count increases.
4. Once the baseline reaches 0 findings, set `continue-on-error: false` on the Trivy step.

**Target**: Baseline established before first integration branch merge; ratchet enforced from day one.

### Action 4 — Add Redis service to e2e-test job

**Gap**: workspace-server integration tests and some platform-api tests depend on Redis, but the e2e job only provides PostgreSQL.

**Resolution — add to e2e-test services**:
```yaml
services:
  redis:
    image: redis:7-alpine
    ports:
      - 6379:6379
    options: >-
      --health-cmd "redis-cli ping"
      --health-interval 5s
      --health-timeout 3s
      --health-retries 5
```

**Target**: Before workspace-server integration tests are promoted to CI.

### Action 5 — Configure Playwright E2E in pre-deployment validation

**Gap**: Critical-path browser tests (auth, job application, portfolio) are not yet configured as CI jobs.

**Resolution**:
- Add `playwright-e2e` job to a separate workflow (e.g. `validation.yml`) triggered by `workflow_dispatch` and on pre-deployment gate.
- Install `@playwright/test` in a new `packages/e2e` package.
- Cover: sign-in, protected route access, job search + apply, portfolio publish.
- Run Chromium only in CI; Firefox and WebKit in pre-deployment validation.

**Target**: Before shared-environment deployment gate.

### Action 6 — Add k6 load tests to pre-deployment validation

**Gap**: k6 scripts exist at `packages/platform-api/test/load/` but are not wired into any CI job.

**Resolution**:
- Add a `load-test` job in `validation.yml` that starts the API server and runs the k6 scripts.
- Gate on p95 response time < 500ms for job search and job application endpoints.
- k6 requires a running server; this is only practical in the pre-deployment window.

**Target**: Before shared-environment deployment gate.

### Action 7 — Standardise CDK role reference

**Gap**: `cdk-diff.yml` uses `secrets.AWS_CDK_ROLE_ARN` while `deploy.yml` uses `vars.AWS_ACCOUNT_ID`. Inconsistent.

**Resolution**: Use `vars.AWS_CDK_ROLE_ARN` (a non-sensitive ARN) or document the secret classification decision. ARNs are not secret by themselves; treating them as variables is cleaner.

**Target**: Before first CDK diff PR is raised.

## Branch Protection Configuration

The following branch protection rules must be enabled on `main` before the first integration:

| Rule | Setting |
|------|---------|
| Require pull request before merging | Enabled |
| Required reviewers | 1 (human cross-review required for security, infra, DB, shared-contract, shared-AWS-environment changes per team.md) |
| Require status checks to pass | `install-lint-typecheck`, `unit-test`, `security-scan`, `e2e-test` |
| Require branches to be up-to-date | Enabled |
| Do not allow bypassing the above settings | Enabled |
| Restrict push access | Only deployment service accounts and maintainers |

The `shared` GitHub environment must have:
- Required reviewer: project owner
- Wait timer: 0 minutes (immediate after human approval)
- Deployment branch filter: `main` only

## Coverage and Quality Metrics Baseline

These baseline numbers will be used to initialise the ratchet checks:

| Package | Estimated line coverage | Unit tests | Integration tests |
|---------|------------------------|-----------|------------------|
| platform-api | ~85% | 761 | 52 (PostgreSQL + Redis) |
| data-contracts | ~92% | 34 | 7 (PostgreSQL migration) |
| content-ingestion | ~88% | 239 | 0 |
| features | ~82% | 146 | 0 |
| web-shell | ~80% | 204 | 0 |
| workspace-server | ~87% | 201 | 0 (Redis required) |
| infra | ~95% | 155 | 0 |
| ai-job-worker | ~86% | 245 | 0 |

Estimates from build-and-test-summary.md. Run `pnpm -r run test --coverage` to generate LCOV reports and replace estimates with authoritative figures.
