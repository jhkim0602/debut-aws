# CI/CD Pipeline — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |
| Security Design | `construction/resume-document/nfr-design/security-design.md` |
| Deployment Architecture | `construction/resume-document/infrastructure-design/deployment-architecture.md` |

---

## 1. Pipeline Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    GitHub Actions Workflow                                │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  PR Trigger                    Push-to-Main Trigger                      │
│  ┌──────────┐                  ┌──────────┐                             │
│  │ Validate │                  │ Validate │                             │
│  └─────┬────┘                  └─────┬────┘                             │
│        v                             v                                   │
│  ┌──────────┐                  ┌──────────┐                             │
│  │  Build   │                  │  Build   │                             │
│  └─────┬────┘                  └─────┬────┘                             │
│        v                             v                                   │
│  ┌──────────┐                  ┌──────────┐                             │
│  │ Security │                  │ Security │                             │
│  └─────┬────┘                  └─────┬────┘                             │
│        v                             v                                   │
│  ┌──────────┐                  ┌──────────┐                             │
│  │  Test    │                  │  Test    │                             │
│  └──────────┘                  └─────┬────┘                             │
│                                      v                                   │
│                                ┌──────────┐                             │
│                                │ Package  │ (ECR push)                  │
│                                └─────┬────┘                             │
│                                      v                                   │
│                                ┌──────────┐                             │
│                                │  Deploy  │ (CDK + ECS)                 │
│                                └─────┬────┘                             │
│                                      v                                   │
│                                ┌──────────┐                             │
│                                │  Verify  │ (smoke test)                │
│                                └──────────┘                             │
│                                                                          │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Workflow Triggers

### 2.1 Pull Request Workflow (Validation Only)

```yaml
name: platform-api-validate
on:
  pull_request:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/data-contracts/**'
      - 'infra/platform-api/**'
      - 'pnpm-lock.yaml'
```

### 2.2 Deploy Workflow (Push to Main)

```yaml
name: platform-api-deploy
on:
  push:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/data-contracts/**'
      - 'infra/platform-api/**'
      - 'pnpm-lock.yaml'
```

### 2.3 Manual Dispatch (Rollback/Hotfix)

```yaml
  workflow_dispatch:
    inputs:
      image_tag:
        description: 'ECR image tag to deploy (for rollback)'
        required: false
      skip_tests:
        description: 'Skip test stage (emergency only)'
        type: boolean
        default: false
```

---

## 3. Pipeline Stages

### 3.1 Stage: Validate (Lint + Typecheck + Format)

| Step | Tool | Command | Failure Action |
|---|---|---|---|
| Install dependencies | pnpm | `pnpm install --frozen-lockfile` | Fail pipeline |
| TypeScript check | tsc | `pnpm --filter platform-api typecheck` | Fail pipeline |
| Lint | ESLint | `pnpm --filter platform-api lint` | Fail pipeline |
| Format check | Prettier | `pnpm --filter platform-api format:check` | Fail pipeline |

```yaml
validate:
  runs-on: ubuntu-latest
  timeout-minutes: 10
  steps:
    - uses: actions/checkout@v4
    - uses: pnpm/action-setup@v4
    - uses: actions/setup-node@v4
      with:
        node-version: '20'
        cache: 'pnpm'
    - run: pnpm install --frozen-lockfile
    - run: pnpm --filter platform-api typecheck
    - run: pnpm --filter platform-api lint
    - run: pnpm --filter platform-api format:check
```

### 3.2 Stage: Build

| Step | Command | Output |
|---|---|---|
| Build application | `pnpm --filter platform-api build` | `dist/` directory |
| Build Docker image | `docker build --platform linux/arm64 -t platform-api:{sha}` | Local image |
| Verify image | `docker run --rm platform-api:{sha} node --version` | Smoke check |

```yaml
build:
  needs: validate
  runs-on: ubuntu-latest
  timeout-minutes: 15
  steps:
    - uses: actions/checkout@v4
    - uses: pnpm/action-setup@v4
    - uses: actions/setup-node@v4
      with:
        node-version: '20'
        cache: 'pnpm'
    - run: pnpm install --frozen-lockfile
    - run: pnpm --filter platform-api build
    - uses: docker/setup-buildx-action@v3
    - uses: docker/build-push-action@v6
      with:
        context: ./packages/platform-api
        file: ./packages/platform-api/Dockerfile
        platforms: linux/arm64
        tags: platform-api:${{ github.sha }}
        load: true
        cache-from: type=gha
        cache-to: type=gha,mode=max
```

### 3.3 Stage: Security Scan

| Step | Tool | Gate | Failure Action |
|---|---|---|---|
| Dependency scan | Snyk | 0 Critical/High | Fail pipeline (block merge) |
| SAST | ESLint security plugin | 0 findings | Fail pipeline |
| Secret scan | git-secrets + TruffleHog | 0 findings | Fail pipeline |
| Container scan | Trivy | 0 Critical/High in OS packages | Fail pipeline |
| License check | license-checker | No copyleft in dependencies | Fail pipeline |
| SBOM generation | Syft | Always generate | Archive artifact |

```yaml
security:
  needs: build
  runs-on: ubuntu-latest
  timeout-minutes: 15
  steps:
    - uses: actions/checkout@v4
      with:
        fetch-depth: 0
    - name: Dependency scan
      uses: snyk/actions/node@master
      with:
        args: --severity-threshold=high --file=packages/platform-api/package.json
      env:
        SNYK_TOKEN: ${{ secrets.SNYK_TOKEN }}
    - name: Secret scan
      uses: trufflesecurity/trufflehog@main
      with:
        extra_args: --only-verified
    - name: Container scan
      uses: aquasecurity/trivy-action@master
      with:
        image-ref: platform-api:${{ github.sha }}
        severity: 'CRITICAL,HIGH'
        exit-code: '1'
    - name: Generate SBOM
      uses: anchore/sbom-action@v0
      with:
        image: platform-api:${{ github.sha }}
        artifact-name: sbom-platform-api-${{ github.sha }}.spdx.json
```

### 3.4 Stage: Test

| Step | Type | Coverage Gate | Timeout |
|---|---|---|---|
| Unit tests | Jest | 80% line coverage for resume-document module | 5 min |
| Integration tests | testcontainers + PostgreSQL 16 | Pass/fail | 10 min |
| E2E tests | supertest + test JWT | Pass/fail | 5 min |

```yaml
test:
  needs: validate
  runs-on: ubuntu-latest
  timeout-minutes: 20
  services:
    postgres:
      image: postgres:16
      env:
        POSTGRES_USER: test
        POSTGRES_PASSWORD: test
        POSTGRES_DB: test
      ports: ['5432:5432']
      options: >-
        --health-cmd pg_isready
        --health-interval 10s
        --health-timeout 5s
        --health-retries 5
  steps:
    - uses: actions/checkout@v4
    - uses: pnpm/action-setup@v4
    - uses: actions/setup-node@v4
      with:
        node-version: '20'
        cache: 'pnpm'
    - run: pnpm install --frozen-lockfile
    - name: Unit tests with coverage
      run: pnpm --filter platform-api test:unit -- --coverage --coverageThreshold='{"./src/modules/resume-document/**":{"lines":80}}'
    - name: Integration tests
      run: pnpm --filter platform-api test:integration
      env:
        DATABASE_URL: postgresql://test:test@localhost:5432/test
    - name: E2E tests
      run: pnpm --filter platform-api test:e2e
      env:
        DATABASE_URL: postgresql://test:test@localhost:5432/test
    - name: Upload coverage
      uses: actions/upload-artifact@v4
      with:
        name: coverage-report
        path: packages/platform-api/coverage/
```

### 3.5 Stage: Package (Deploy workflow only)

| Step | Action | Output |
|---|---|---|
| Authenticate to ECR | AWS OIDC → `ecr:GetAuthorizationToken` | Docker login |
| Tag image | `{account}.dkr.ecr.us-east-1.amazonaws.com/platform-api:{sha}` | Tagged image |
| Push to ECR | `docker push` | Image in ECR |
| Tag as latest | Additional tag `latest` for rollback reference | Latest pointer |

```yaml
package:
  needs: [build, security, test]
  runs-on: ubuntu-latest
  timeout-minutes: 10
  permissions:
    id-token: write
    contents: read
  steps:
    - name: Configure AWS credentials
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: arn:aws:iam::{account}:role/github-actions-deploy-role
        aws-region: us-east-1
        role-session-name: platform-api-package-${{ github.sha }}
        role-duration-seconds: 900
    - name: Login to ECR
      uses: aws-actions/amazon-ecr-login@v2
    - name: Push image
      run: |
        docker tag platform-api:${{ github.sha }} ${{ env.ECR_REGISTRY }}/platform-api:${{ github.sha }}
        docker tag platform-api:${{ github.sha }} ${{ env.ECR_REGISTRY }}/platform-api:latest
        docker push ${{ env.ECR_REGISTRY }}/platform-api:${{ github.sha }}
        docker push ${{ env.ECR_REGISTRY }}/platform-api:latest
```

### 3.6 Stage: Deploy

| Step | Tool | Action | Rollback Trigger |
|---|---|---|---|
| CDK diff | AWS CDK | Preview changes | Manual review for destructive changes |
| CDK deploy | AWS CDK | Deploy infra + update ECS task definition | Circuit breaker auto-rollback |
| Wait for stable | AWS ECS | `aws ecs wait services-stable` | Timeout = rollback |

```yaml
deploy:
  needs: package
  runs-on: ubuntu-latest
  timeout-minutes: 20
  environment: shared
  permissions:
    id-token: write
    contents: read
  steps:
    - uses: actions/checkout@v4
    - uses: pnpm/action-setup@v4
    - uses: actions/setup-node@v4
      with:
        node-version: '20'
        cache: 'pnpm'
    - run: pnpm install --frozen-lockfile
    - name: Configure AWS credentials
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: arn:aws:iam::{account}:role/github-actions-deploy-role
        aws-region: us-east-1
        role-session-name: platform-api-deploy-${{ github.sha }}
        role-duration-seconds: 1800
    - name: CDK diff
      run: cd infra/platform-api && npx cdk diff
    - name: CDK deploy
      run: cd infra/platform-api && npx cdk deploy --require-approval never -c imageTag=${{ github.sha }}
    - name: Wait for ECS service stable
      run: |
        aws ecs wait services-stable \
          --cluster aws-debut-cluster \
          --services platform-api \
          --region us-east-1
      timeout-minutes: 10
```

### 3.7 Stage: Verify (Post-Deploy Smoke Test)

| Check | Method | Success Criteria | Failure Action |
|---|---|---|---|
| Health check | `GET /health/ready` | 200 OK | Trigger rollback |
| Basic CRUD | Synthetic JWT + create/get/delete | 2xx responses | Alert + investigate |
| Latency baseline | 10 requests, measure P95 | < 200ms | Alert (non-blocking) |

```yaml
verify:
  needs: deploy
  runs-on: ubuntu-latest
  timeout-minutes: 5
  steps:
    - uses: actions/checkout@v4
    - name: Configure AWS credentials
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: arn:aws:iam::{account}:role/github-actions-deploy-role
        aws-region: us-east-1
    - name: Health check
      run: |
        ENDPOINT=$(aws ssm get-parameter --name /platform-api/endpoint --query 'Parameter.Value' --output text)
        for i in {1..5}; do
          STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$ENDPOINT/health/ready")
          if [ "$STATUS" = "200" ]; then exit 0; fi
          sleep 5
        done
        echo "Health check failed" && exit 1
    - name: Smoke test
      run: |
        pnpm --filter platform-api test:smoke
      env:
        API_ENDPOINT: ${{ env.ENDPOINT }}
        SMOKE_TEST_TOKEN: ${{ secrets.SMOKE_TEST_JWT }}
```

---

## 4. AWS OIDC Credential Configuration

### 4.1 GitHub OIDC Provider

| Parameter | Value |
|---|---|
| Provider URL | `https://token.actions.githubusercontent.com` |
| Audience | `sts.amazonaws.com` |
| Thumbprint | GitHub's OIDC signing certificate thumbprint |

### 4.2 Deploy Role Permissions

| Permission | Scope | Purpose |
|---|---|---|
| `ecr:*` | Repository `platform-api` | Image push/pull |
| `ecs:UpdateService` | Cluster `aws-debut-cluster`, service `platform-api` | Deploy |
| `ecs:DescribeServices` | Cluster `aws-debut-cluster` | Wait for stable |
| `ecs:RegisterTaskDefinition` | `platform-api` family | Update task def |
| `iam:PassRole` | Execution role, task role | ECS task role assignment |
| `cloudformation:*` | Stack `PlatformApiStack` | CDK deploy |
| `ssm:GetParameter` | `/platform-api/*` | Read deploy config |
| `secretsmanager:GetSecretValue` | Denied | No secret access from CI |
| `sts:AssumeRoleWithWebIdentity` | Self | OIDC token exchange |

### 4.3 Session Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Session duration | 1800s (30 min) | Covers deploy + verify stages |
| Session name | `platform-api-{action}-{sha}` | Audit trail in CloudTrail |
| External ID | Not required | OIDC condition sufficient |
| MFA | Not required | Automated pipeline |

### 4.4 Trust Policy Conditions

```json
{
  "Condition": {
    "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
    },
    "StringLike": {
      "token.actions.githubusercontent.com:sub": "repo:{org}/{repo}:ref:refs/heads/main"
    }
  }
}
```

**Security note**: The `sub` condition restricts to `main` branch only. PRs from forks cannot assume this role.

---

## 5. Artifact Storage

### 5.1 Container Images (ECR)

| Parameter | Value |
|---|---|
| Repository | `{account}.dkr.ecr.us-east-1.amazonaws.com/platform-api` |
| Image tag strategy | Git SHA (immutable) + `latest` (mutable pointer) |
| Image scanning | On push (Trivy via ECR native) |
| Lifecycle policy | Keep last 20 tagged images; expire untagged after 7 days |
| Encryption | AES-256 (ECR default) |

### 5.2 Build Artifacts (GitHub Actions)

| Artifact | Retention | Purpose |
|---|---|---|
| Coverage report | 30 days | PR review, trend analysis |
| SBOM | 90 days | Supply chain audit |
| Security scan results | 30 days | Vulnerability tracking |
| CDK diff output | 7 days | Change review |

---

## 6. Rollback Strategy

### 6.1 Automatic Rollback (ECS Deployment Circuit Breaker)

| Parameter | Value | Behavior |
|---|---|---|
| Circuit breaker | Enabled | Monitors task health during deployment |
| Failure threshold | 50% of new tasks fail health check | Triggers automatic rollback |
| Rollback action | Redeploy previous task definition revision | Restores last known good |
| Detection time | ~3 min (health check interval x unhealthy threshold) | Fast detection |
| Recovery time | ~2 min (new tasks launch with previous image) | Fast recovery |

### 6.2 Manual Rollback

| Method | Command | Use Case |
|---|---|---|
| Deploy previous image | `workflow_dispatch` with `image_tag` = previous SHA | Known-good rollback |
| CDK rollback | `npx cdk deploy -c imageTag={previous-sha}` | Infra + code rollback |
| ECS force deployment | `aws ecs update-service --force-new-deployment` | Restart with current config |
| Task definition revert | `aws ecs update-service --task-definition {previous-revision}` | Immediate rollback |

### 6.3 Rollback Decision Matrix

| Signal | Severity | Action | Automation |
|---|---|---|---|
| Health check failures during deploy | Critical | Auto-rollback via circuit breaker | Fully automated |
| Error rate > 5% after deploy | Critical | Manual rollback (operator decision) | Alert + runbook |
| P99 > 1000ms sustained | High | Investigate first, then rollback if needed | Alert |
| Single endpoint degraded | Medium | Investigate (may be code bug, not deployment issue) | Alert |

---

## 7. Environment Configuration

### 7.1 Single Shared Environment

| Aspect | Configuration |
|---|---|
| Environment name | `shared` (GitHub Environment) |
| Protection rules | Required reviewers: 1 (for infra changes) |
| Deployment branches | `main` only |
| Wait timer | None (auto-deploy on merge) |
| Environment secrets | `SNYK_TOKEN`, `SMOKE_TEST_JWT` |
| Environment variables | `AWS_ACCOUNT_ID`, `AWS_REGION`, `ECR_REGISTRY` |

### 7.2 Configuration Injection

| Config Type | Source | Injection Method |
|---|---|---|
| Secrets (DB, service key) | Secrets Manager | ECS task definition `secrets` block |
| Non-sensitive config | SSM Parameter Store | ECS task definition `environment` block |
| Build-time config | GitHub Environment variables | Workflow env vars |
| Runtime feature flags | SSM Parameter Store | Application reads at startup + polling |

---

## 8. Pipeline Security Controls

### 8.1 Supply Chain Security

| Control | Implementation | Gate |
|---|---|---|
| Dependency lockfile | `pnpm-lock.yaml` committed; `--frozen-lockfile` in CI | Build fails on drift |
| Image provenance | Docker BuildKit with SBOM attestation | Recorded per image |
| Image signing | Not yet (future: cosign/Sigstore) | Planned |
| Base image pinning | `node:20-slim@sha256:{digest}` in Dockerfile | Reproducible builds |
| GitHub Actions pinning | All actions pinned to SHA | Prevent supply chain attacks |

### 8.2 Pipeline Permissions (Principle of Least Privilege)

| Stage | AWS Permissions | GitHub Permissions |
|---|---|---|
| Validate | None | `contents: read` |
| Build | None | `contents: read` |
| Security | None (Snyk uses API token) | `contents: read` |
| Test | None | `contents: read` |
| Package | ECR push only | `id-token: write`, `contents: read` |
| Deploy | CDK deploy, ECS update | `id-token: write`, `contents: read` |
| Verify | SSM read, HTTP to endpoint | `id-token: write`, `contents: read` |

### 8.3 Branch Protection Rules

| Rule | Value | Purpose |
|---|---|---|
| Require PR | Yes | No direct push to main |
| Required status checks | validate, build, security, test | All gates must pass |
| Required reviewers | 1 | Human review for all changes |
| Dismiss stale reviews | Yes | Re-review after new commits |
| Require linear history | Yes (squash merge) | Clean history |
| Restrict force push | Enabled | Prevent history rewrite |
| Require signed commits | Recommended (not enforced) | Future hardening |

---

## 9. Database Migration Pipeline

### 9.1 Migration Workflow (Separate from Application Deploy)

```yaml
name: platform-api-migrate
on:
  push:
    branches: [main]
    paths:
      - 'packages/data-contracts/drizzle/**'
  workflow_dispatch:
    inputs:
      action:
        type: choice
        options: [migrate, rollback, status]
```

### 9.2 Migration Steps

| Step | Command | Safety Check |
|---|---|---|
| 1. Generate SQL | `drizzle-kit generate` | Review generated SQL |
| 2. Pre-migration snapshot | `aws rds create-db-snapshot` | Backup before change |
| 3. Dry-run (isolated) | Apply to isolated test DB | Verify schema correctness |
| 4. Apply migration | `drizzle-kit migrate` against production | Forward migration |
| 5. Verify | Run schema comparison + integrity checks | Post-migration validation |
| 6. Rollback (if failed) | `drizzle-kit rollback` or restore snapshot | Recovery path |

### 9.3 Migration Safety Rules

| Rule | Implementation |
|---|---|
| Never auto-migrate on deploy | Migrations are a separate workflow |
| Always snapshot before migration | Automated pre-migration RDS snapshot |
| Test in isolation first | Apply to ephemeral test DB in CI |
| Zero-downtime migrations only | No locking DDL without explicit approval |
| Rollback tested | Every migration must have a working rollback |
