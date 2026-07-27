# CI/CD Pipeline — data-contracts

## Upstream Coverage

Consumes:
- `construction/data-contracts/nfr-design/security-design.md` (§2 Pipeline Authentication, §3 Authorization, §5.4 Migration Validation, §7 Secrets Management)
- `construction/data-contracts/nfr-requirements/tech-stack-decisions.md` (Node.js 22 LTS for CI, drizzle-kit, Vitest, gitleaks, testing stack)
- `inception/application-design/services.md` (OIDC credentials, version-controlled delivery automation)

---

## 1. Pipeline Overview

The `data-contracts` CI/CD pipeline has two distinct paths:

1. **Validation pipeline** — Runs on every PR affecting `packages/data-contracts/`; validates schema, types, tests, security
2. **Migration pipeline** — Runs on merge to integration branch; applies migrations to the shared RDS instance

```
┌────────────────────────────────────────────────────────────────────────┐
│ PR Pipeline (validate)                                                  │
│                                                                        │
│  push/PR → lint → typecheck → test → security-scan → schema-check     │
│                                                                        │
│  No AWS credentials. No DB connection. Pure validation.                │
└────────────────────────────────────────────────────────────────────────┘

┌────────────────────────────────────────────────────────────────────────┐
│ Migration Pipeline (deploy)                                             │
│                                                                        │
│  merge → validate → OIDC auth → CodeBuild migrate → audit → notify    │
│                                                                        │
│  AWS credentials via OIDC. DB connection via Secrets Manager.          │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. GitHub Actions Workflow: Validation (PR)

### Trigger

```yaml
name: data-contracts-validate
on:
  pull_request:
    paths:
      - 'packages/data-contracts/**'
      - 'pnpm-lock.yaml'
    branches:
      - '<integration-branch>'
  push:
    paths:
      - 'packages/data-contracts/**'
    branches:
      - '<integration-branch>'
```

### Pipeline Stages

| Stage | Job Name | Steps | Timeout | Failure Action |
|-------|----------|-------|---------|----------------|
| 1. Install | install | checkout, setup-node@v4 (22), pnpm install --frozen-lockfile | 5 min | Fail PR |
| 2. Lint | lint | pnpm --filter data-contracts lint (ESLint) | 2 min | Fail PR |
| 3. Typecheck | typecheck | pnpm --filter data-contracts typecheck (tsc --noEmit) | 2 min | Fail PR |
| 4. Unit Test | test | pnpm --filter data-contracts test (Vitest) | 5 min | Fail PR |
| 5. Schema Check | schema-check | drizzle-kit generate --dry-run (verify no unexpected diff) | 2 min | Fail PR |
| 6. Security Scan | security | gitleaks detect, pnpm audit, DDL authority lint, migration immutability check | 3 min | Fail PR |
| 7. Integration Test | integration-test | Docker Compose postgres:16-alpine + drizzle-kit migrate (forward + rollback) | 10 min | Fail PR |

### Workflow YAML Structure

```yaml
name: data-contracts-validate

on:
  pull_request:
    paths: ['packages/data-contracts/**', 'pnpm-lock.yaml']

concurrency:
  group: dc-validate-${{ github.head_ref }}
  cancel-in-progress: true

jobs:
  validate:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_USER: test
          POSTGRES_PASSWORD: test
          POSTGRES_DB: test_aws_debut
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready -U test"
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5

    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - uses: pnpm/action-setup@v4
      - run: pnpm install --frozen-lockfile

      # Stage 2: Lint
      - name: Lint
        run: pnpm --filter data-contracts lint

      # Stage 3: Typecheck
      - name: Typecheck
        run: pnpm --filter data-contracts typecheck

      # Stage 4: Unit Test
      - name: Unit Test
        run: pnpm --filter data-contracts test -- --coverage
        env:
          CI: true

      # Stage 5: Schema Check
      - name: Schema Diff Check
        run: |
          cd packages/data-contracts
          npx drizzle-kit generate --name _check 2>&1 | tee /tmp/schema-check.log
          if grep -q "No schema changes" /tmp/schema-check.log; then
            echo "Schema is in sync"
          else
            echo "::error::Uncommitted schema changes detected. Run drizzle-kit generate locally."
            exit 1
          fi

      # Stage 6: Security Scans
      - name: Secret Scan (gitleaks)
        uses: gitleaks/gitleaks-action@v2
        with:
          args: detect --source packages/data-contracts

      - name: Dependency Audit
        run: pnpm audit --filter data-contracts --audit-level=high

      - name: DDL Authority Lint
        run: |
          # Ensure no raw DDL in consuming packages
          if grep -rn "CREATE TABLE\|ALTER TABLE\|DROP TABLE\|CREATE INDEX" \
            packages/platform-api/src packages/interview-runtime/src \
            packages/ai-job-worker/src packages/crawler-task/src 2>/dev/null; then
            echo "::error::DDL found outside data-contracts package (BR-DC-01 violation)"
            exit 1
          fi

      - name: Migration Immutability Check
        run: |
          cd packages/data-contracts
          # Check if any previously committed migration files were modified
          MODIFIED=$(git diff origin/<integration-branch> --name-only -- src/migrations/ | grep -v "^src/migrations/$" || true)
          for file in $MODIFIED; do
            if git log origin/<integration-branch> -- "$file" | grep -q "commit"; then
              echo "::error::Previously committed migration modified: $file (SEC-DC-TEST-03)"
              exit 1
            fi
          done

      # Stage 7: Integration Test
      - name: Migration Forward Test
        env:
          DATABASE_URL: postgresql://test:test@localhost:5432/test_aws_debut
        run: |
          cd packages/data-contracts
          npx drizzle-kit migrate --config drizzle.config.ts
          echo "Forward migration successful"

      - name: Migration Rollback Test
        env:
          DATABASE_URL: postgresql://test:test@localhost:5432/test_aws_debut
        run: |
          cd packages/data-contracts
          # Test rollback of latest migration (if down script exists)
          npx drizzle-kit migrate --config drizzle.config.ts --down
          echo "Rollback test successful"
```

---

## 3. GitHub Actions Workflow: Migration (Deploy)

### Trigger

```yaml
name: data-contracts-migrate
on:
  push:
    paths:
      - 'packages/data-contracts/src/migrations/**'
    branches:
      - '<integration-branch>'
```

### AWS OIDC Configuration

| Parameter | Value |
|-----------|-------|
| Role ARN | arn:aws:iam::<account>:role/data-contracts-migration-role |
| Session duration | 900 seconds (15 minutes) |
| Audience | sts.amazonaws.com |
| Subject claim | repo:<org>/<repo>:ref:refs/heads/<integration-branch> |
| Region | us-east-1 |

### Pipeline Stages

| Stage | Job | Steps | Timeout | Failure Action |
|-------|-----|-------|---------|----------------|
| 1. Validate | validate | Full validation pipeline (reuse) | 20 min | Block migration |
| 2. OIDC Auth | migrate | aws-actions/configure-aws-credentials@v4 | 1 min | Fail + alert |
| 3. Trigger Migration | migrate | Start CodeBuild project | 1 min | Fail + alert |
| 4. Wait for Migration | migrate | Poll CodeBuild build status | 15 min | Fail + alert |
| 5. Verify | migrate | Check build outcome, emit summary | 2 min | Alert |

### Workflow YAML Structure

```yaml
name: data-contracts-migrate

on:
  push:
    paths: ['packages/data-contracts/src/migrations/**']
    branches: ['<integration-branch>']

concurrency:
  group: data-contracts-migrate
  cancel-in-progress: false  # Never cancel a running migration

permissions:
  id-token: write   # Required for OIDC
  contents: read

jobs:
  validate:
    uses: ./.github/workflows/data-contracts-validate.yml

  migrate:
    needs: validate
    runs-on: ubuntu-latest
    timeout-minutes: 20
    environment: shared  # GitHub environment with protection rules

    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS Credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::<account>:role/data-contracts-migration-role
          role-session-name: gh-migrate-${{ github.run_id }}
          aws-region: us-east-1
          audience: sts.amazonaws.com

      - name: Start Migration Build
        id: start-build
        run: |
          BUILD_ID=$(aws codebuild start-build \
            --project-name data-contracts-migrate \
            --source-version ${{ github.sha }} \
            --environment-variables-override \
              "name=SOURCE_COMMIT,value=${{ github.sha }},type=PLAINTEXT" \
              "name=GITHUB_RUN_ID,value=${{ github.run_id }},type=PLAINTEXT" \
            --query 'build.id' --output text)
          echo "build_id=$BUILD_ID" >> $GITHUB_OUTPUT

      - name: Wait for Migration
        run: |
          aws codebuild batch-get-builds --ids ${{ steps.start-build.outputs.build_id }} \
            --query 'builds[0].buildStatus' --output text
          # Poll until complete
          while true; do
            STATUS=$(aws codebuild batch-get-builds \
              --ids ${{ steps.start-build.outputs.build_id }} \
              --query 'builds[0].buildStatus' --output text)
            case $STATUS in
              SUCCEEDED) echo "Migration succeeded"; break ;;
              FAILED|FAULT|STOPPED|TIMED_OUT)
                echo "::error::Migration failed with status: $STATUS"
                exit 1 ;;
              IN_PROGRESS) sleep 10 ;;
            esac
          done

      - name: Post Migration Summary
        if: always()
        run: |
          echo "## Migration Result" >> $GITHUB_STEP_SUMMARY
          echo "- Commit: ${{ github.sha }}" >> $GITHUB_STEP_SUMMARY
          echo "- Build: ${{ steps.start-build.outputs.build_id }}" >> $GITHUB_STEP_SUMMARY
          echo "- Status: $(aws codebuild batch-get-builds --ids ${{ steps.start-build.outputs.build_id }} --query 'builds[0].buildStatus' --output text)" >> $GITHUB_STEP_SUMMARY
```

---

## 4. Artifact Storage

| Artifact Type | Storage | Retention | Purpose |
|---------------|---------|-----------|---------|
| Migration SQL files | Git repository (source of truth) | Indefinite | Immutable migration history |
| npm package (schema + types) | npm registry (private or GitHub Packages) | All versions | Consumer dependency |
| CodeBuild logs | CloudWatch Logs | 30 days | Build debugging |
| Migration audit records | CloudWatch Logs | 90 days | Compliance audit trail |
| Test coverage reports | GitHub Actions artifacts | 90 days | Coverage trend tracking |

Note: No container images (ECR) for this unit since it has no runtime deployment.

---

## 5. Rollback Strategy

### 5.1 Schema Rollback (Down Migration)

| Trigger | Process | Authorization |
|---------|---------|---------------|
| Failed migration (auto-detected) | CodeBuild buildspec post_build on failure: run `drizzle-kit migrate --down` for the failed file | Automatic (pipeline role) |
| Manual rollback request | Dedicated workflow dispatch: `data-contracts-rollback` | Requires GitHub environment approval |
| Emergency rollback | Direct CodeBuild start with ROLLBACK_TO_VERSION env var | Requires human with migration role access |

### 5.2 Manual Rollback Workflow

```yaml
name: data-contracts-rollback
on:
  workflow_dispatch:
    inputs:
      target_version:
        description: 'Target schema version to rollback to (e.g., 0003)'
        required: true
      reason:
        description: 'Reason for rollback'
        required: true

# Same OIDC + CodeBuild pattern as migration
# Additional: emits ROLLBACK audit event with reason
```

### 5.3 Rollback Constraints

- Rollback is only safe for migrations that have not been consumed by application code already deployed
- Data-destructive rollbacks (DROP COLUMN, DROP TABLE) require explicit confirmation and backup verification
- The pipeline checks if consuming services have been deployed with the schema version being rolled back

---

## 6. Environment Configuration

Single shared environment (no dev/staging/production split):

| Configuration | Source | Scope |
|---------------|--------|-------|
| DATABASE_URL | Secrets Manager (runtime) | Migration execution only |
| RDS_CA_BUNDLE_PATH | CodeBuild environment (built-in path) | TLS verification |
| AWS_REGION | Workflow env: us-east-1 | All AWS SDK calls |
| CODEBUILD_PROJECT | Workflow constant | Migration trigger |
| NODE_ENV | production | Migration execution context |

### GitHub Environment: shared

| Protection Rule | Value |
|-----------------|-------|
| Required reviewers | 0 (automated after PR merge approval) |
| Wait timer | 0 |
| Deployment branches | `<integration-branch>` only |
| Environment secrets | None (all via AWS OIDC at runtime) |

---

## 7. Security Checks Summary

| Check | Stage | Tool | Blocks |
|-------|-------|------|--------|
| Secret scan | PR validation | gitleaks | Merge |
| Dependency vulnerability | PR validation | pnpm audit (Critical/High) | Merge |
| DDL authority enforcement | PR validation | Custom grep lint | Merge |
| Migration immutability | PR validation | git diff analysis | Merge |
| Type safety | PR validation | tsc --noEmit (strict) | Merge |
| Schema drift | PR validation | drizzle-kit generate --dry-run | Merge |
| Forward migration test | PR validation | drizzle-kit migrate (ephemeral DB) | Merge |
| Rollback test | PR validation | drizzle-kit migrate --down (ephemeral DB) | Merge |
| OIDC scope restriction | Deploy | IAM trust policy (repo+branch) | Execution |
| TLS verification | Deploy | sslmode=verify-full in connection string | Execution |

---

## 8. Pipeline Concurrency and Ordering

| Pipeline | Concurrency Group | Cancel In Progress | Rationale |
|----------|-------------------|--------------------|-----------| 
| Validation (PR) | dc-validate-{branch} | true | Latest PR push supersedes previous |
| Migration (deploy) | data-contracts-migrate | false | Never cancel a running migration |

### Ordering Guarantees

- Migrations are applied in sequential file order (0001, 0002, ...)
- Only one migration pipeline can run at a time (concurrency group)
- If multiple commits with migrations merge in quick succession, they queue (cancel-in-progress: false)
- Each migration run applies ALL pending migrations, not just the triggering commit's

---

## 9. Notifications

| Event | Channel | Content |
|-------|---------|---------|
| Migration success | GitHub Actions summary + CloudWatch metric | Commit, files applied, duration |
| Migration failure | SNS → Email + GitHub Actions annotation | Error detail, failing file, build link |
| Security scan failure | PR check annotation | Finding detail, remediation guidance |
| Dependency vulnerability | PR check annotation | CVE ID, severity, affected package |

---

## 10. Pipeline Dependencies

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Required before data-contracts pipeline can run:                         │
│                                                                         │
│ Infrastructure (CDK):                                                   │
│  ✓ IAM OIDC provider created                                            │
│  ✓ data-contracts-migration-role created                                │
│  ✓ data-contracts-codebuild-role created                                │
│  ✓ CodeBuild project created (VPC-connected)                            │
│  ✓ RDS instance provisioned                                             │
│  ✓ Secrets Manager secret created (initial credentials)                 │
│  ✓ CloudWatch log groups created                                        │
│  ✓ SNS topics created                                                   │
│  ✓ VPC endpoints provisioned                                            │
│                                                                         │
│ Repository:                                                             │
│  ✓ GitHub OIDC configured (Settings > Environments)                     │
│  ✓ Branch protection rules applied                                      │
│  ✓ CODEOWNERS file with data-contracts paths                            │
│  ✓ Concurrency groups configured                                        │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Status**: PENDING
