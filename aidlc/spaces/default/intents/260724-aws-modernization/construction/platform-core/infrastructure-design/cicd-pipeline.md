# CI/CD Pipeline — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §5 (Testing Stack)
- Consumes: `construction/platform-core/nfr-design/security-design.md` §10 (Compliance Controls)
- Consumes: `construction/platform-core/nfr-design/reliability-design.md` §5.1 (ECS Task Failover), §6.4 (Rollback Decision Matrix)
- Consumes: `inception/application-design/services.md` §11 (Observability/Recovery)
- Project constraint: GitHub Actions with OIDC credentials; AWS CDK TypeScript IaC

---

## 1. Pipeline Trigger Configuration

### 1.1 Trigger Events

| Event | Branch/Pattern | Pipeline | Purpose |
|---|---|---|---|
| Push | `main` | Full deploy pipeline | Production deployment |
| Pull Request | `main` (target) | Validation pipeline (no deploy) | Pre-merge quality gate |
| Manual dispatch | Any branch | Full deploy pipeline (with approval) | Hotfix or manual deploy |

### 1.2 Path Filters

```yaml
paths:
  # Only trigger when platform-core code changes
  - 'packages/platform-core/**'
  - 'packages/shared/**'
  - 'infrastructure/platform-core/**'
  - '.github/workflows/platform-core-*.yml'
paths-ignore:
  - '**/*.md'
  - 'docs/**'
  - 'aidlc-docs/**'
```

---

## 2. Pipeline Stages

### 2.1 Validation Pipeline (PR)

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    PR Validation Pipeline                                 │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  Stage 1: Install & Cache                                                │
│    ├─ pnpm install --frozen-lockfile                                     │
│    └─ Cache node_modules (pnpm store)                                    │
│                                                                          │
│  Stage 2: Quality Gates (parallel)                                       │
│    ├─ [Job: lint]     eslint --max-warnings 0                            │
│    ├─ [Job: format]   prettier --check                                   │
│    ├─ [Job: typecheck] tsc --noEmit (strict mode)                        │
│    └─ [Job: audit]    npm audit --audit-level=high                       │
│                                                                          │
│  Stage 3: Test (parallel with Stage 2)                                   │
│    ├─ [Job: unit-test] jest --coverage (PostgreSQL + Redis testcontainers)│
│    └─ [Job: contract-test] supertest against TestingModule               │
│                                                                          │
│  Stage 4: Build Verification                                             │
│    ├─ docker build (verify Dockerfile compiles)                          │
│    └─ CDK synth (verify IaC generates valid CloudFormation)              │
│                                                                          │
│  Stage 5: Security Scan                                                  │
│    ├─ Trivy container scan (CRITICAL/HIGH = fail)                        │
│    └─ SAST: CodeQL or semgrep (security rules)                           │
│                                                                          │
│  Stage 6: Coverage Gate                                                  │
│    ├─ Line coverage >= 80% per module                                    │
│    ├─ Branch coverage >= 70% per module                                  │
│    └─ Changed-file coverage: no regression                               │
│                                                                          │
└─────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Deploy Pipeline (Push to main)

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    Deploy Pipeline (main branch)                          │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  Stage 1: Install & Quality Gates                                        │
│    (Same as PR validation stages 1-6)                                    │
│                                                                          │
│  Stage 2: Build & Push Image                                             │
│    ├─ Configure AWS credentials (OIDC)                                   │
│    ├─ Login to ECR                                                       │
│    ├─ docker build --tag {ecr-repo}:sha-{git-sha}                       │
│    ├─ docker push {ecr-repo}:sha-{git-sha}                              │
│    └─ Record image digest for deployment                                 │
│                                                                          │
│  Stage 3: Infrastructure Deploy                                          │
│    ├─ CDK diff (show changes)                                            │
│    ├─ CDK deploy --require-approval never (CI role)                      │
│    └─ Verify CloudFormation stack status = UPDATE_COMPLETE                │
│                                                                          │
│  Stage 4: Service Deploy                                                 │
│    ├─ Register new ECS task definition (with image digest)               │
│    ├─ Update ECS service (force-new-deployment)                          │
│    ├─ Wait for service stability (rolling update)                        │
│    └─ Verify: HealthyHostCount >= desired count                          │
│                                                                          │
│  Stage 5: Smoke Test                                                     │
│    ├─ GET /health → 200 with all checks "up"                            │
│    ├─ GET /health/live → 200                                             │
│    └─ Verify response contains expected version                          │
│                                                                          │
│  Stage 6: Post-Deploy Verification                                       │
│    ├─ Monitor error rate for 5 minutes                                   │
│    ├─ Monitor p99 latency for 5 minutes                                  │
│    └─ If thresholds breached → alert (auto-rollback via circuit breaker) │
│                                                                          │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 3. AWS OIDC Credential Configuration

### 3.1 Identity Provider

```yaml
# GitHub Actions OIDC Provider (created once per account)
Provider URL: https://token.actions.githubusercontent.com
Audience: sts.amazonaws.com
Thumbprint: (auto-managed by AWS)
```

### 3.2 Role Assumption

```yaml
# In workflow
- name: Configure AWS credentials
  uses: aws-actions/configure-aws-credentials@v4
  with:
    role-to-assume: arn:aws:iam::{account}:role/platform-core-deploy-role
    role-session-name: github-actions-platform-core-${{ github.run_id }}
    aws-region: us-east-1
    role-duration-seconds: 3600  # 1 hour max
```

### 3.3 Session Security

| Parameter | Value | Rationale |
|---|---|---|
| Session duration | 3600s (1 hour) | Sufficient for full pipeline; minimizes exposure |
| Trust condition: audience | `sts.amazonaws.com` | Standard GitHub Actions audience |
| Trust condition: subject | `repo:{org}/{repo}:ref:refs/heads/main` | Only main branch can deploy |
| Trust condition: subject (PR) | `repo:{org}/{repo}:pull_request` | PR validation (read-only) |
| External ID | Not required (OIDC replaces) | |

### 3.4 PR Role (Read-Only)

For PR validation (no deploy permissions):

```json
{
  "Sid": "PRValidationOnly",
  "Effect": "Allow",
  "Action": [
    "ecr:GetAuthorizationToken",
    "ecr:BatchCheckLayerAvailability",
    "ecr:GetDownloadUrlForLayer",
    "ecr:BatchGetImage"
  ],
  "Resource": "arn:aws:ecr:us-east-1:{account}:repository/platform-core"
}
```

---

## 4. Artifact Storage

### 4.1 Container Images (ECR)

| Parameter | Value |
|---|---|
| Repository | `platform-core` |
| Tag format | `sha-{first-12-chars-of-git-sha}` |
| Additional tag | `build-{github-run-number}` (for traceability) |
| Image scanning | Enabled on push (Basic) |
| Immutable tags | Enabled |
| Retention | Last 20 images (lifecycle policy) |

### 4.2 Build Artifacts (S3)

| Artifact | Bucket | Path | Retention |
|---|---|---|---|
| CDK cloud assembly | `{project}-platform-core-build-{account}` | `cdk-out/{git-sha}/` | 90 days |
| Test coverage report | GitHub Actions artifacts | `coverage/` | 30 days (GitHub default) |
| SBOM | `{project}-platform-core-build-{account}` | `sbom/{git-sha}.json` | 1 year |
| Trivy scan results | GitHub Actions artifacts | `security/trivy-report.json` | 30 days |

### 4.3 SBOM Generation

```yaml
- name: Generate SBOM
  run: |
    npx @cyclonedx/cyclonedx-npm --output-file sbom.json --spec-version 1.5
    aws s3 cp sbom.json s3://{bucket}/sbom/sha-${GITHUB_SHA::12}.json
```

---

## 5. Rollback Strategy

### 5.1 Automatic Rollback (ECS Deployment Circuit Breaker)

| Parameter | Value | Behavior |
|---|---|---|
| Circuit breaker | Enabled | Monitors task health during deployment |
| Rollback on failure | Enabled | Reverts to previous task definition revision |
| Detection | Failed tasks during deployment window | Tasks failing health checks or crashing |
| Recovery | Automatic; no manual intervention | Previous known-good image restored |

### 5.2 Manual Rollback Procedure

```bash
# 1. Identify last known-good task definition revision
aws ecs describe-services --cluster platform-core-cluster \
  --services platform-core-service \
  --query 'services[0].deployments'

# 2. Update service to previous revision
aws ecs update-service --cluster platform-core-cluster \
  --service platform-core-service \
  --task-definition platform-core-task:{previous-revision} \
  --force-new-deployment

# 3. Wait for stability
aws ecs wait services-stable --cluster platform-core-cluster \
  --services platform-core-service

# 4. Verify health
curl -s https://{domain}/health | jq .status
```

### 5.3 Rollback Decision Criteria

| Trigger | Detection | Action | Approval |
|---|---|---|---|
| Health check failures during deploy | ECS circuit breaker | Automatic rollback | None (automated) |
| p99 > 1000ms for 5 minutes post-deploy | CloudWatch alarm | Manual rollback | Operator |
| 5xx rate > 5% for 2 minutes post-deploy | CloudWatch alarm | Manual rollback | Operator |
| Security vulnerability discovered | SAST/container scan | Revert + patch | Security reviewer |
| Data integrity issue | Smoke test or user report | Revert + investigate | Project owner |

### 5.4 Rollback Verification

After any rollback (automatic or manual):
1. Verify `HealthyHostCount >= desiredCount`
2. Verify `HTTPCode_Target_5XX_Count = 0` for 2 minutes
3. Verify `/health` returns expected version (previous)
4. Create incident ticket for investigation

---

## 6. Environment Configuration

### 6.1 Single Shared Environment

| Aspect | Configuration | Rationale |
|---|---|---|
| Environment count | 1 (shared) | Project constraint: no dev/staging/production replication |
| Environment tag | `shared` | Consistent tagging |
| Deployment branch | `main` | Single source of truth for deployed state |
| Feature flags | Environment variables or SSM parameters | Toggle features without redeployment |
| Configuration source | SSM Parameter Store (non-secrets) + Secrets Manager (credentials) | Centralized, auditable config |

### 6.2 Environment Variables by Source

| Variable | Source | Changeable Without Deploy |
|---|---|---|
| `NODE_ENV` | Task definition (hardcoded `production`) | No |
| `PORT` | Task definition (hardcoded `3001`) | No |
| `DB_*` | Secrets Manager (injected at task start) | Yes (rotation) |
| `REDIS_AUTH_TOKEN` | Secrets Manager (injected at task start) | Yes (rotation) |
| `COGNITO_*` | SSM Parameter Store (injected at task start) | Yes (update parameter) |
| `CORS_ALLOWED_ORIGINS` | SSM Parameter Store | Yes (update parameter; restart tasks) |
| `OTEL_*` | Task definition | No |
| `SQS_QUEUE_URL` | SSM Parameter Store | Yes (update parameter; restart tasks) |

---

## 7. GitHub Actions Workflow Definition

### 7.1 PR Validation Workflow

```yaml
name: platform-core-validate
on:
  pull_request:
    branches: [main]
    paths:
      - 'packages/platform-core/**'
      - 'packages/shared/**'
      - 'infrastructure/platform-core/**'
      - '.github/workflows/platform-core-*.yml'

concurrency:
  group: platform-core-validate-${{ github.head_ref }}
  cancel-in-progress: true

jobs:
  install:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile

  lint:
    needs: install
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-core lint
      - run: pnpm --filter platform-core format:check

  typecheck:
    needs: install
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-core typecheck

  test:
    needs: install
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
        env:
          POSTGRES_DB: test
          POSTGRES_USER: test
          POSTGRES_PASSWORD: test
        ports: ['5432:5432']
        options: --health-cmd pg_isready --health-interval 10s --health-timeout 5s --health-retries 5
      redis:
        image: redis:7
        ports: ['6379:6379']
        options: --health-cmd "redis-cli ping" --health-interval 10s --health-timeout 5s --health-retries 5
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-core test:ci
        env:
          DATABASE_URL: postgresql://test:test@localhost:5432/test
          REDIS_URL: redis://localhost:6379
      - uses: actions/upload-artifact@v4
        with:
          name: coverage-report
          path: packages/platform-core/coverage/

  security:
    needs: install
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm audit --audit-level=high
      - name: Build image for scanning
        run: docker build -t platform-core:scan packages/platform-core/
      - name: Trivy scan
        uses: aquasecurity/trivy-action@master
        with:
          image-ref: platform-core:scan
          severity: CRITICAL,HIGH
          exit-code: 1

  build-verify:
    needs: [lint, typecheck, test, security]
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-core build
      - run: cd infrastructure/platform-core && npx cdk synth --quiet
```

### 7.2 Deploy Workflow

```yaml
name: platform-core-deploy
on:
  push:
    branches: [main]
    paths:
      - 'packages/platform-core/**'
      - 'packages/shared/**'
      - 'infrastructure/platform-core/**'
  workflow_dispatch:

concurrency:
  group: platform-core-deploy
  cancel-in-progress: false  # Never cancel a deploy in progress

permissions:
  id-token: write
  contents: read

env:
  AWS_REGION: us-east-1
  ECR_REPOSITORY: platform-core
  ECS_CLUSTER: platform-core-cluster
  ECS_SERVICE: platform-core-service
  IMAGE_TAG: sha-${{ github.sha }}

jobs:
  validate:
    # (Same jobs as PR validation: lint, typecheck, test, security, build-verify)
    uses: ./.github/workflows/platform-core-validate.yml

  build-and-push:
    needs: validate
    runs-on: ubuntu-latest
    outputs:
      image-digest: ${{ steps.build.outputs.digest }}
    steps:
      - uses: actions/checkout@v4
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ secrets.AWS_ACCOUNT_ID }}:role/platform-core-deploy-role
          aws-region: ${{ env.AWS_REGION }}
          role-duration-seconds: 3600
      - name: Login to ECR
        uses: aws-actions/amazon-ecr-login@v2
      - name: Build and push
        id: build
        run: |
          IMAGE_URI=${{ secrets.AWS_ACCOUNT_ID }}.dkr.ecr.${{ env.AWS_REGION }}.amazonaws.com/${{ env.ECR_REPOSITORY }}
          docker build \
            --build-arg GIT_SHA=${{ github.sha }} \
            --build-arg BUILD_NUMBER=${{ github.run_number }} \
            --tag ${IMAGE_URI}:${{ env.IMAGE_TAG }} \
            --tag ${IMAGE_URI}:build-${{ github.run_number }} \
            packages/platform-core/
          docker push ${IMAGE_URI}:${{ env.IMAGE_TAG }}
          docker push ${IMAGE_URI}:build-${{ github.run_number }}
          DIGEST=$(docker inspect --format='{{index .RepoDigests 0}}' ${IMAGE_URI}:${{ env.IMAGE_TAG }} | cut -d@ -f2)
          echo "digest=${DIGEST}" >> $GITHUB_OUTPUT
      - name: Generate SBOM
        run: |
          npx @cyclonedx/cyclonedx-npm --output-file sbom.json --spec-version 1.5
          aws s3 cp sbom.json s3://${{ secrets.BUILD_BUCKET }}/sbom/${{ env.IMAGE_TAG }}.json

  deploy-infrastructure:
    needs: build-and-push
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ secrets.AWS_ACCOUNT_ID }}:role/platform-core-deploy-role
          aws-region: ${{ env.AWS_REGION }}
      - name: CDK diff
        run: cd infrastructure/platform-core && npx cdk diff
      - name: CDK deploy
        run: cd infrastructure/platform-core && npx cdk deploy --require-approval never --all

  deploy-service:
    needs: [build-and-push, deploy-infrastructure]
    runs-on: ubuntu-latest
    steps:
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ secrets.AWS_ACCOUNT_ID }}:role/platform-core-deploy-role
          aws-region: ${{ env.AWS_REGION }}
      - name: Register task definition
        id: task-def
        run: |
          # Get current task def, update image
          TASK_DEF=$(aws ecs describe-task-definition --task-definition platform-core-task --query taskDefinition)
          NEW_TASK_DEF=$(echo $TASK_DEF | jq --arg IMAGE "${{ secrets.AWS_ACCOUNT_ID }}.dkr.ecr.${{ env.AWS_REGION }}.amazonaws.com/${{ env.ECR_REPOSITORY }}@${{ needs.build-and-push.outputs.image-digest }}" \
            '.containerDefinitions[0].image = $IMAGE | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy)')
          REVISION=$(aws ecs register-task-definition --cli-input-json "$NEW_TASK_DEF" --query 'taskDefinition.revision' --output text)
          echo "revision=${REVISION}" >> $GITHUB_OUTPUT
      - name: Update ECS service
        run: |
          aws ecs update-service \
            --cluster ${{ env.ECS_CLUSTER }} \
            --service ${{ env.ECS_SERVICE }} \
            --task-definition platform-core-task:${{ steps.task-def.outputs.revision }} \
            --force-new-deployment
      - name: Wait for service stability
        run: |
          aws ecs wait services-stable \
            --cluster ${{ env.ECS_CLUSTER }} \
            --services ${{ env.ECS_SERVICE }}
        timeout-minutes: 10

  smoke-test:
    needs: deploy-service
    runs-on: ubuntu-latest
    steps:
      - name: Health check
        run: |
          HEALTH_URL="${{ secrets.SERVICE_URL }}/health"
          for i in {1..5}; do
            RESPONSE=$(curl -s -o /dev/null -w "%{http_code}" "$HEALTH_URL")
            if [ "$RESPONSE" = "200" ]; then
              echo "Health check passed"
              curl -s "$HEALTH_URL" | jq .
              exit 0
            fi
            echo "Attempt $i: got $RESPONSE, retrying..."
            sleep 10
          done
          echo "Health check failed after 5 attempts"
          exit 1
      - name: Liveness check
        run: |
          curl -sf "${{ secrets.SERVICE_URL }}/health/live" | jq .

  post-deploy-monitor:
    needs: smoke-test
    runs-on: ubuntu-latest
    steps:
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ secrets.AWS_ACCOUNT_ID }}:role/platform-core-deploy-role
          aws-region: ${{ env.AWS_REGION }}
      - name: Monitor for 5 minutes
        run: |
          echo "Monitoring error rate and latency for 5 minutes..."
          sleep 300
          # Check 5xx alarm state
          ALARM_STATE=$(aws cloudwatch describe-alarms \
            --alarm-names platform-core-5xx-rate-critical \
            --query 'MetricAlarms[0].StateValue' --output text)
          if [ "$ALARM_STATE" = "ALARM" ]; then
            echo "ERROR: 5xx rate alarm triggered post-deploy"
            exit 1
          fi
          echo "Post-deploy monitoring passed"
```

---

## 8. Quality Gates Summary

| Gate | Tool | Threshold | Blocking |
|---|---|---|---|
| Lint | ESLint | Zero errors, zero warnings | Yes (PR + Deploy) |
| Format | Prettier | All files formatted | Yes (PR + Deploy) |
| Type check | tsc --noEmit (strict) | Zero errors | Yes (PR + Deploy) |
| Unit test | Jest | All pass | Yes (PR + Deploy) |
| Line coverage | Jest | >= 80% per module | Yes (PR + Deploy) |
| Branch coverage | Jest | >= 70% per module | Yes (PR + Deploy) |
| Changed coverage | Jest + coverage diff | No regression | Yes (PR + Deploy) |
| Dependency audit | npm audit | Zero Critical/High | Yes (PR + Deploy) |
| Container scan | Trivy | Zero Critical/High | Yes (PR + Deploy) |
| Build | docker build | Success | Yes (PR + Deploy) |
| IaC validation | CDK synth | Valid CloudFormation | Yes (PR + Deploy) |
| Smoke test | curl health endpoint | 200 OK | Yes (Deploy only) |
| Post-deploy | CloudWatch alarms | No ALARM state for 5 min | Yes (Deploy only) |

---

## 9. Pipeline Security Controls

### 9.1 Supply Chain Security

| Control | Implementation |
|---|---|
| Dependency lockfile | `pnpm-lock.yaml` committed; `--frozen-lockfile` in CI |
| SBOM generation | CycloneDX on every build; stored in S3 |
| Image provenance | Git SHA tag + image digest recorded |
| Immutable artifacts | ECR immutable tags; S3 versioning on build bucket |
| Secret scanning | GitHub secret scanning enabled; push protection |
| CODEOWNERS | Required reviewers for workflow files and IaC |

### 9.2 Pipeline Access Control

| Resource | Access | Rationale |
|---|---|---|
| OIDC deploy role | Only `main` branch push | Prevent unauthorized deployments |
| OIDC PR role | PR events (read-only) | Validation without deploy capability |
| Secrets (GitHub) | Repository-level; environment protection rules | Limit exposure |
| Workflow files | CODEOWNERS approval required | Prevent pipeline tampering |
| Manual dispatch | Restricted to maintainers | Emergency deploy control |

### 9.3 Audit Trail

Every deployment records:
- Git commit SHA
- Image digest (immutable reference)
- SBOM snapshot
- Trivy scan results
- CloudFormation changeset
- ECS task definition revision
- Deployer identity (GitHub actor)
- Pipeline run URL
- Deployment timestamp
