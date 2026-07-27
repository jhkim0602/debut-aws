# CI/CD Pipeline — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | Jest, ts-jest, coverage thresholds, TypeScript strict |
| `construction/job-application-tracking/nfr-design/security-design.md` | No hardcoded secrets, gitleaks in CI |
| `inception/application-design/services.md` | S2 platform-api deployment as ECS Fargate service |
| Project constraints | GitHub Actions, OIDC credentials, single shared environment |

---

## 1. Pipeline Overview

```
PR opened/updated          Push to protected branch
       |                            |
       v                            v
[Validate Pipeline]          [Deploy Pipeline]
  - lint                       - build
  - typecheck                  - security scan
  - unit tests                 - push image to ECR
  - integration tests          - deploy to ECS
  - security scan              - smoke test
  - coverage gate              - rollback on failure
```

---

## 2. GitHub Actions Workflow: Validate (PR)

**Trigger**: Pull request to `main` branch (opened, synchronize, reopened)

```yaml
name: validate

on:
  pull_request:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/shared/**'
      - '.github/workflows/validate-platform-api.yml'

concurrency:
  group: validate-${{ github.head_ref }}
  cancel-in-progress: true

permissions:
  contents: read
  id-token: write
  checks: write
  pull-requests: write

jobs:
  lint-typecheck:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-api lint
      - run: pnpm --filter platform-api typecheck

  unit-tests:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-api test:unit --coverage
      - name: Coverage gate
        run: |
          pnpm --filter platform-api jest --coverage \
            --coverageThreshold='{"global":{"lines":80,"branches":75}}'
      - uses: actions/upload-artifact@v4
        with:
          name: coverage-report
          path: packages/platform-api/coverage/

  integration-tests:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    services:
      postgres:
        image: postgres:16
        env:
          POSTGRES_DB: platform_api_test
          POSTGRES_USER: test
          POSTGRES_PASSWORD: test
        ports:
          - 5432:5432
        options: >-
          --health-cmd pg_isready
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile
      - name: Run migrations
        env:
          DATABASE_URL: postgres://test:test@localhost:5432/platform_api_test
        run: pnpm --filter platform-api db:migrate
      - name: Run integration tests
        env:
          DATABASE_URL: postgres://test:test@localhost:5432/platform_api_test
          NODE_ENV: test
        run: pnpm --filter platform-api test:integration

  security-scan:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: Secret detection (gitleaks)
        uses: gitleaks/gitleaks-action@v2
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile
      - name: Dependency audit
        run: pnpm audit --audit-level=high
      - name: License check
        run: pnpm --filter platform-api license-check
```

---

## 3. GitHub Actions Workflow: Deploy

**Trigger**: Push to `main` branch (after PR merge)

```yaml
name: deploy-platform-api

on:
  push:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/shared/**'
      - 'infra/platform-api/**'

permissions:
  contents: read
  id-token: write
  packages: write

env:
  AWS_REGION: us-east-1
  ECR_REPOSITORY: platform-api
  ECS_CLUSTER: platform-cluster
  ECS_SERVICE: platform-api
  TASK_DEFINITION_FAMILY: platform-api

jobs:
  build-and-push:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    outputs:
      image-tag: ${{ steps.meta.outputs.tags }}
      image-digest: ${{ steps.build.outputs.digest }}
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/github-actions-deploy-role
          role-session-name: deploy-platform-api-${{ github.run_id }}
          role-duration-seconds: 1800
          aws-region: ${{ env.AWS_REGION }}

      - name: Login to Amazon ECR
        id: ecr-login
        uses: aws-actions/amazon-ecr-login@v2

      - name: Docker meta
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ steps.ecr-login.outputs.registry }}/${{ env.ECR_REPOSITORY }}
          tags: |
            type=sha,prefix=sha-
            type=raw,value=latest

      - name: Build and push image
        id: build
        uses: docker/build-push-action@v5
        with:
          context: .
          file: packages/platform-api/Dockerfile
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          platforms: linux/arm64
          cache-from: type=gha
          cache-to: type=gha,mode=max
          provenance: true
          sbom: true

      - name: Scan image for vulnerabilities
        uses: aquasecurity/trivy-action@master
        with:
          image-ref: ${{ steps.ecr-login.outputs.registry }}/${{ env.ECR_REPOSITORY }}:sha-${{ github.sha }}
          format: 'sarif'
          output: 'trivy-results.sarif'
          severity: 'CRITICAL,HIGH'
          exit-code: '1'

  deploy:
    needs: build-and-push
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/github-actions-deploy-role
          role-session-name: deploy-platform-api-${{ github.run_id }}
          role-duration-seconds: 1800
          aws-region: ${{ env.AWS_REGION }}

      - name: Get current task definition
        id: current-td
        run: |
          CURRENT_TD=$(aws ecs describe-services \
            --cluster ${{ env.ECS_CLUSTER }} \
            --services ${{ env.ECS_SERVICE }} \
            --query 'services[0].taskDefinition' \
            --output text)
          echo "revision=$CURRENT_TD" >> $GITHUB_OUTPUT

      - name: Download task definition
        run: |
          aws ecs describe-task-definition \
            --task-definition ${{ env.TASK_DEFINITION_FAMILY }} \
            --query taskDefinition > task-definition.json

      - name: Update task definition with new image
        id: render-td
        uses: aws-actions/amazon-ecs-render-task-definition@v1
        with:
          task-definition: task-definition.json
          container-name: platform-api
          image: ${{ vars.AWS_ACCOUNT_ID }}.dkr.ecr.${{ env.AWS_REGION }}.amazonaws.com/${{ env.ECR_REPOSITORY }}:sha-${{ github.sha }}

      - name: Deploy to ECS
        uses: aws-actions/amazon-ecs-deploy-task-definition@v1
        with:
          task-definition: ${{ steps.render-td.outputs.task-definition }}
          service: ${{ env.ECS_SERVICE }}
          cluster: ${{ env.ECS_CLUSTER }}
          wait-for-service-stability: true
          wait-for-minutes: 10

      - name: Smoke test
        run: |
          API_URL=$(aws elbv2 describe-load-balancers \
            --names platform-api-alb \
            --query 'LoadBalancers[0].DNSName' --output text)
          
          # Health check
          HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "https://${API_URL}/health/ready")
          if [ "$HTTP_STATUS" != "200" ]; then
            echo "Smoke test failed: health check returned $HTTP_STATUS"
            exit 1
          fi
          
          echo "Smoke test passed: health check returned 200"

      - name: Rollback on failure
        if: failure()
        run: |
          echo "Deployment failed. Rolling back to previous task definition."
          aws ecs update-service \
            --cluster ${{ env.ECS_CLUSTER }} \
            --service ${{ env.ECS_SERVICE }} \
            --task-definition ${{ steps.current-td.outputs.revision }} \
            --force-new-deployment
          
          aws ecs wait services-stable \
            --cluster ${{ env.ECS_CLUSTER }} \
            --services ${{ env.ECS_SERVICE }}
          
          echo "Rollback complete."

      - name: Notify deployment success
        if: success()
        run: |
          echo "::notice::Deployment successful. Image: sha-${{ github.sha }}"
```

---

## 4. AWS OIDC Configuration

### 4.1 Identity Provider

| Property | Value |
|---|---|
| Provider URL | `https://token.actions.githubusercontent.com` |
| Audience | `sts.amazonaws.com` |
| Thumbprint | GitHub OIDC thumbprint (auto-managed) |

### 4.2 IAM Role: github-actions-deploy-role

**Trust Policy**:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::ACCOUNT:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:ORG/REPO:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

**Permissions Policy**:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ECRPushPull",
      "Effect": "Allow",
      "Action": [
        "ecr:GetAuthorizationToken",
        "ecr:BatchCheckLayerAvailability",
        "ecr:GetDownloadUrlForLayer",
        "ecr:BatchGetImage",
        "ecr:PutImage",
        "ecr:InitiateLayerUpload",
        "ecr:UploadLayerPart",
        "ecr:CompleteLayerUpload"
      ],
      "Resource": "arn:aws:ecr:us-east-1:ACCOUNT:repository/platform-api"
    },
    {
      "Sid": "ECRToken",
      "Effect": "Allow",
      "Action": "ecr:GetAuthorizationToken",
      "Resource": "*"
    },
    {
      "Sid": "ECSDeployment",
      "Effect": "Allow",
      "Action": [
        "ecs:DescribeServices",
        "ecs:DescribeTaskDefinition",
        "ecs:RegisterTaskDefinition",
        "ecs:UpdateService",
        "ecs:DescribeTasks",
        "ecs:ListTasks"
      ],
      "Resource": "*",
      "Condition": {
        "ArnLike": {
          "ecs:cluster": "arn:aws:ecs:us-east-1:ACCOUNT:cluster/platform-cluster"
        }
      }
    },
    {
      "Sid": "PassRoleForECS",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::ACCOUNT:role/platform-api-task-role",
        "arn:aws:iam::ACCOUNT:role/platform-api-execution-role"
      ]
    },
    {
      "Sid": "ELBDescribe",
      "Effect": "Allow",
      "Action": "elasticloadbalancing:DescribeLoadBalancers",
      "Resource": "*"
    }
  ]
}
```

### 4.3 Session Configuration

| Property | Value | Rationale |
|---|---|---|
| Session duration | 1800s (30 minutes) | Sufficient for build + deploy; minimizes exposure window |
| Session name | `deploy-platform-api-{run_id}` | Audit trail in CloudTrail |
| Condition (sub) | `repo:ORG/REPO:ref:refs/heads/main` | Only main branch can deploy |

---

## 5. Artifact Storage

### 5.1 Container Images (ECR)

| Property | Value |
|---|---|
| Repository | `platform-api` |
| Tag strategy | `sha-{git-sha}` (immutable) + `latest` (mutable) |
| Platform | linux/arm64 |
| Scan on push | Enabled (ECR Basic scanning) |
| Lifecycle | Keep 30 tagged images; expire untagged after 7 days |

### 5.2 Build Artifacts

| Artifact | Storage | Retention |
|---|---|---|
| Container image | ECR | 30 versions |
| SBOM | Attached to image (BuildKit provenance) | Same as image |
| Coverage report | GitHub Actions artifact | 30 days |
| Security scan results | GitHub Actions artifact (SARIF) | 30 days |
| Trivy scan report | GitHub Security tab (SARIF upload) | Indefinite |

---

## 6. Rollback Strategy

### 6.1 ECS Deployment Circuit Breaker

| Property | Value | Behavior |
|---|---|---|
| Enabled | true | Monitors deployment health |
| Rollback | true | Automatically rolls back on failure |
| Failure threshold | 50% of tasks fail to reach RUNNING | Triggers automatic rollback |

### 6.2 Rollback Procedures

| Scenario | Method | RTO |
|---|---|---|
| Failed health check during deploy | ECS circuit breaker auto-rollback | < 2 min |
| Smoke test failure post-deploy | GitHub Actions step: `aws ecs update-service --task-definition $PREV` | < 5 min |
| Runtime bug discovered post-deploy | Manual: revert to previous task definition | < 5 min |
| Schema migration failure | Execute down migration + app rollback | < 30 min |

### 6.3 Manual Rollback Command

```bash
# Get previous task definition revision
PREV_TD=$(aws ecs describe-services \
  --cluster platform-cluster \
  --services platform-api \
  --query 'services[0].deployments[?status==`ACTIVE`].taskDefinition' \
  --output text)

# Rollback
aws ecs update-service \
  --cluster platform-cluster \
  --service platform-api \
  --task-definition $PREV_TD \
  --force-new-deployment

# Wait for stability
aws ecs wait services-stable \
  --cluster platform-cluster \
  --services platform-api
```

---

## 7. Database Migration Pipeline

### 7.1 Migration Execution (Pre-Deploy Step)

```yaml
  migrate:
    needs: build-and-push
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/github-actions-deploy-role
          role-session-name: migrate-${{ github.run_id }}
          aws-region: us-east-1

      - name: Create pre-migration snapshot
        run: |
          aws rds create-db-snapshot \
            --db-instance-identifier platform-db \
            --db-snapshot-identifier pre-migration-$(date +%Y%m%d)-${{ github.sha }}

      - name: Wait for snapshot
        run: |
          aws rds wait db-snapshot-available \
            --db-snapshot-identifier pre-migration-$(date +%Y%m%d)-${{ github.sha }}

      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile

      - name: Run migrations
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}
        run: pnpm --filter platform-api db:migrate

      - name: Verify migration
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}
        run: pnpm --filter platform-api db:check
```

### 7.2 Migration Safety Rules

| Rule | Enforcement |
|---|---|
| Every up migration has a corresponding down migration | CI check: `drizzle-kit check` |
| Pre-migration snapshot created | Deploy workflow step (blocks deploy) |
| Backward-compatible schema changes only | Code review requirement |
| No destructive changes without approval | Branch protection rule |

---

## 8. Security Gates

### 8.1 Pipeline Security Checks

| Check | Tool | Stage | Blocking |
|---|---|---|---|
| Secret detection | gitleaks | PR validate | Yes (Critical/High) |
| Dependency vulnerabilities | pnpm audit | PR validate | Yes (High+) |
| License compliance | license-checker | PR validate | Yes (copyleft) |
| Container image vulnerabilities | Trivy | Deploy (post-build) | Yes (Critical/High) |
| SAST (TypeScript) | ESLint security plugin | PR validate (lint) | Yes |

### 8.2 Branch Protection Rules

| Rule | Configuration |
|---|---|
| Required checks | lint-typecheck, unit-tests, integration-tests, security-scan |
| Required approvals | 1 (human or Codex reviewer for low-risk) |
| Dismiss stale reviews | Enabled |
| Require up-to-date branch | Enabled |
| Force push | Disabled |
| Delete branch on merge | Enabled |

---

## 9. Environment Configuration

### 9.1 Single Shared Environment

| Property | Value |
|---|---|
| Environment name | `shared` |
| AWS Account | Single account |
| ECS Cluster | `platform-cluster` |
| Deploy trigger | Push to `main` (after PR merge) |
| Approval required | None (CI gates are the approval) |

### 9.2 Environment Variables (GitHub)

| Variable | Scope | Value |
|---|---|---|
| `AWS_ACCOUNT_ID` | Repository | AWS account ID |
| `AWS_REGION` | Repository | `us-east-1` |

### 9.3 Secrets (GitHub)

| Secret | Scope | Purpose |
|---|---|---|
| `DATABASE_URL` | Environment: shared | Migration execution only |

Note: Application secrets are managed via AWS Secrets Manager and SSM Parameter Store, not GitHub Secrets. The `DATABASE_URL` secret is only used for the migration step in the deploy pipeline.
