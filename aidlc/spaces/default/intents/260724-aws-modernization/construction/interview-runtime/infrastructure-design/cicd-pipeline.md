# CI/CD Pipeline — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |
| Security Design | `construction/interview-runtime/nfr-design/security-design.md` |
| Deployment Architecture | `construction/interview-runtime/infrastructure-design/deployment-architecture.md` |

---

## 1. Pipeline Overview

```
[Push/PR to protected branch]
    |
    v
[Lint + Type Check + Unit Tests]  -- Fast feedback (< 3 min)
    |
    v
[Security Scan (SAST + deps)]    -- Blocking on Critical/High
    |
    v
[Build Container Image]           -- Multi-stage Docker build
    |
    v
[Push to ECR + Image Scan]        -- Inspector scan on push
    |
    v
[Deploy to Shared Environment]    -- ECS rolling update
    |
    v
[Smoke Test + Health Verification] -- Post-deploy validation
    |
    v
[Notify]                           -- Slack notification
```

---

## 2. GitHub Actions Workflow Trigger

### 2.1 Integration Pipeline (PR)

```yaml
name: interview-runtime-ci
on:
  pull_request:
    branches: [main]
    paths:
      - 'packages/interview-runtime/**'
      - '.github/workflows/interview-runtime-*.yml'

concurrency:
  group: interview-runtime-ci-${{ github.ref }}
  cancel-in-progress: true
```

### 2.2 Deployment Pipeline (Push to Main)

```yaml
name: interview-runtime-deploy
on:
  push:
    branches: [main]
    paths:
      - 'packages/interview-runtime/**'

concurrency:
  group: interview-runtime-deploy
  cancel-in-progress: false  # Never cancel active deployments
```

---

## 3. AWS OIDC Credential Configuration

### 3.1 GitHub OIDC Provider (Created Once)

| Parameter | Value |
|---|---|
| Provider URL | https://token.actions.githubusercontent.com |
| Audience | sts.amazonaws.com |
| Thumbprint | Auto-configured by CDK |

### 3.2 Deploy Role

| Parameter | Value |
|---|---|
| Role name | github-actions-interview-runtime-deploy |
| Trust policy | OIDC with repo and branch conditions |
| Session duration | 1 hour (maximum needed for build + deploy) |

Trust policy:
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::{account_id}:oidc-provider/token.actions.githubusercontent.com"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
      },
      "StringLike": {
        "token.actions.githubusercontent.com:sub": "repo:{org}/{repo}:ref:refs/heads/main"
      }
    }
  }]
}
```

Permissions:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ECRPush",
      "Effect": "Allow",
      "Action": [
        "ecr:GetAuthorizationToken",
        "ecr:BatchCheckLayerAvailability",
        "ecr:InitiateLayerUpload",
        "ecr:UploadLayerPart",
        "ecr:CompleteLayerUpload",
        "ecr:PutImage"
      ],
      "Resource": "arn:aws:ecr:us-east-1:{account_id}:repository/interview-runtime"
    },
    {
      "Sid": "ECRAuth",
      "Effect": "Allow",
      "Action": "ecr:GetAuthorizationToken",
      "Resource": "*"
    },
    {
      "Sid": "ECSUpdateService",
      "Effect": "Allow",
      "Action": [
        "ecs:UpdateService",
        "ecs:DescribeServices",
        "ecs:DescribeTaskDefinition",
        "ecs:RegisterTaskDefinition",
        "ecs:DeregisterTaskDefinition",
        "ecs:ListTasks",
        "ecs:DescribeTasks"
      ],
      "Resource": [
        "arn:aws:ecs:us-east-1:{account_id}:service/debut-shared/interview-runtime",
        "arn:aws:ecs:us-east-1:{account_id}:task-definition/interview-runtime:*",
        "arn:aws:ecs:us-east-1:{account_id}:task/debut-shared/*"
      ]
    },
    {
      "Sid": "PassRoles",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::{account_id}:role/interview-runtime-task-role",
        "arn:aws:iam::{account_id}:role/interview-runtime-execution-role"
      ]
    },
    {
      "Sid": "CloudWatchDescribe",
      "Effect": "Allow",
      "Action": [
        "cloudwatch:DescribeAlarms",
        "logs:DescribeLogGroups"
      ],
      "Resource": "*"
    }
  ]
}
```

### 3.3 CI-Only Role (PR Checks)

| Parameter | Value |
|---|---|
| Role name | github-actions-interview-runtime-ci |
| Trust condition | repo:{org}/{repo}:pull_request |
| Permissions | ECR read-only (for image scan results), no deploy |

---

## 4. Pipeline Stages

### 4.1 Stage 1: Lint, Type Check, Unit Tests

```yaml
jobs:
  quality:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12.4'
          cache: 'pip'

      - name: Install dependencies
        run: |
          cd packages/interview-runtime
          pip install -e ".[dev]"

      - name: Lint (Ruff)
        run: |
          cd packages/interview-runtime
          ruff check src/ tests/
          ruff format --check src/ tests/

      - name: Type check (mypy strict)
        run: |
          cd packages/interview-runtime
          mypy --strict src/

      - name: Unit tests with coverage
        run: |
          cd packages/interview-runtime
          pytest tests/unit/ \
            --cov=src \
            --cov-report=xml \
            --cov-fail-under=80 \
            -x --timeout=30

      - name: Upload coverage
        uses: actions/upload-artifact@v4
        with:
          name: coverage-report
          path: packages/interview-runtime/coverage.xml
```

### 4.2 Stage 2: Security Scan

```yaml
  security:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    needs: quality
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12.4'

      - name: Install dependencies
        run: |
          cd packages/interview-runtime
          pip install -e ".[dev]"

      - name: SAST scan (Bandit)
        run: |
          cd packages/interview-runtime
          bandit -r src/ -f json -o bandit-report.json --severity-level high
          # Fail on High or Critical findings
          bandit -r src/ --severity-level high --exit-zero || exit 1

      - name: Dependency vulnerability scan (pip-audit)
        run: |
          cd packages/interview-runtime
          pip-audit --strict --desc on

      - name: Secret detection (detect-secrets)
        run: |
          cd packages/interview-runtime
          detect-secrets scan --baseline .secrets.baseline
          detect-secrets audit --report .secrets.baseline

      - name: License check (safety)
        run: |
          cd packages/interview-runtime
          safety check --full-report || true  # Informational only
```

### 4.3 Stage 3: Build Container Image

```yaml
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    needs: [quality, security]
    permissions:
      id-token: write
      contents: read
    outputs:
      image-tag: ${{ steps.meta.outputs.tags }}
      image-digest: ${{ steps.build.outputs.digest }}
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::{account_id}:role/github-actions-interview-runtime-deploy
          role-session-name: interview-runtime-build
          aws-region: us-east-1

      - name: Login to ECR
        id: ecr-login
        uses: aws-actions/amazon-ecr-login@v2

      - name: Docker metadata
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ steps.ecr-login.outputs.registry }}/interview-runtime
          tags: |
            type=sha,prefix=
            type=ref,event=branch

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Build and push image
        id: build
        uses: docker/build-push-action@v5
        with:
          context: packages/interview-runtime
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          platforms: linux/arm64
          cache-from: type=gha
          cache-to: type=gha,mode=max
          build-args: |
            APP_VERSION=${{ github.sha }}
          provenance: true
          sbom: true
```

### 4.4 Dockerfile (Multi-Stage)

```dockerfile
# Stage 1: Build dependencies
FROM python:3.12.4-slim-bookworm AS builder
WORKDIR /app
COPY pyproject.toml ./
RUN pip install --no-cache-dir --prefix=/install .

# Stage 2: Production image
FROM python:3.12.4-slim-bookworm AS production
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --shell /bin/bash appuser
USER appuser
WORKDIR /app

COPY --from=builder /install /usr/local
COPY src/ ./src/

ARG APP_VERSION=unknown
ENV APP_VERSION=${APP_VERSION}
ENV PYTHONUNBUFFERED=1
ENV PYTHONDONTWRITEBYTECODE=1

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD curl -f http://localhost:8000/health || exit 1

CMD ["uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
```

### 4.5 Stage 4: Image Scan (ECR Inspector)

```yaml
  image-scan:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    needs: build
    steps:
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::{account_id}:role/github-actions-interview-runtime-deploy
          aws-region: us-east-1

      - name: Wait for ECR scan
        run: |
          aws ecr wait image-scan-complete \
            --repository-name interview-runtime \
            --image-id imageDigest=${{ needs.build.outputs.image-digest }}

      - name: Check scan findings
        run: |
          FINDINGS=$(aws ecr describe-image-scan-findings \
            --repository-name interview-runtime \
            --image-id imageDigest=${{ needs.build.outputs.image-digest }} \
            --query 'imageScanFindings.findingSeverityCounts')
          
          CRITICAL=$(echo $FINDINGS | jq -r '.CRITICAL // 0')
          HIGH=$(echo $FINDINGS | jq -r '.HIGH // 0')
          
          if [ "$CRITICAL" -gt 0 ] || [ "$HIGH" -gt 0 ]; then
            echo "BLOCKING: Found $CRITICAL critical and $HIGH high vulnerabilities"
            exit 1
          fi
```

### 4.6 Stage 5: Deploy to Shared Environment

```yaml
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    needs: [build, image-scan]
    if: github.ref == 'refs/heads/main'
    environment: shared
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::{account_id}:role/github-actions-interview-runtime-deploy
          role-session-name: interview-runtime-deploy
          aws-region: us-east-1

      - name: Register new task definition
        id: task-def
        run: |
          # Render task definition with new image
          NEW_IMAGE="${{ needs.build.outputs.image-tag }}"
          
          TASK_DEF=$(aws ecs describe-task-definition \
            --task-definition interview-runtime \
            --query 'taskDefinition' \
            | jq --arg IMAGE "$NEW_IMAGE" \
              '.containerDefinitions[0].image = $IMAGE | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy)')
          
          NEW_TASK_DEF_ARN=$(echo $TASK_DEF | \
            aws ecs register-task-definition --cli-input-json file:///dev/stdin \
            --query 'taskDefinition.taskDefinitionArn' --output text)
          
          echo "task-definition-arn=$NEW_TASK_DEF_ARN" >> $GITHUB_OUTPUT

      - name: Update ECS service
        run: |
          aws ecs update-service \
            --cluster debut-shared \
            --service interview-runtime \
            --task-definition ${{ steps.task-def.outputs.task-definition-arn }} \
            --force-new-deployment

      - name: Wait for deployment stability
        run: |
          aws ecs wait services-stable \
            --cluster debut-shared \
            --services interview-runtime
        timeout-minutes: 10
```

### 4.7 Stage 6: Post-Deploy Smoke Test

```yaml
  smoke-test:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    needs: deploy
    steps:
      - uses: actions/checkout@v4

      - name: Health check
        run: |
          HEALTH_URL="https://interview.debut.example.com/health"
          for i in {1..10}; do
            STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$HEALTH_URL")
            if [ "$STATUS" = "200" ]; then
              echo "Health check passed"
              exit 0
            fi
            echo "Attempt $i: status $STATUS, retrying in 10s..."
            sleep 10
          done
          echo "FAILED: Health check did not pass after 10 attempts"
          exit 1

      - name: Readiness check
        run: |
          READY_URL="https://interview.debut.example.com/ready"
          STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$READY_URL")
          if [ "$STATUS" != "200" ]; then
            echo "FAILED: Readiness check returned $STATUS"
            exit 1
          fi
          echo "Readiness check passed"

      - name: Verify no alarm state
        run: |
          aws cloudwatch describe-alarms \
            --alarm-name-prefix "interview-runtime" \
            --state-value ALARM \
            --query 'MetricAlarms[].AlarmName' \
            --output text | while read alarm; do
              if [ -n "$alarm" ]; then
                echo "WARNING: Alarm in ALARM state: $alarm"
              fi
            done
```

---

## 5. Rollback Strategy

### 5.1 Automatic Rollback (ECS Circuit Breaker)

| Parameter | Value |
|---|---|
| Mechanism | ECS Deployment Circuit Breaker |
| Trigger | New tasks fail health checks repeatedly |
| Action | Automatic rollback to previous stable task definition |
| No manual intervention | ECS handles full rollback automatically |

### 5.2 Manual Rollback

```bash
# Get previous task definition revision
PREV_REVISION=$(aws ecs describe-services \
  --cluster debut-shared \
  --services interview-runtime \
  --query 'services[0].deployments[?status==`PRIMARY`].taskDefinition' \
  --output text | sed 's/:.*/:/' )

# Force deployment of previous revision
aws ecs update-service \
  --cluster debut-shared \
  --service interview-runtime \
  --task-definition interview-runtime:{previous_revision} \
  --force-new-deployment
```

### 5.3 Rollback Decision Matrix

| Condition | Rollback Type | Trigger |
|---|---|---|
| New tasks fail health check | Automatic (circuit breaker) | ECS detects unhealthy |
| Error rate > 5% post-deploy | Manual | CloudWatch alarm + human decision |
| P95 latency > 2x baseline | Manual | CloudWatch alarm + human decision |
| Critical security finding in image | Manual | ECR scan result |
| Data corruption detected | Manual + DB restore | Incident response |

---

## 6. Integration Test Pipeline (Pre-Deployment Validation Window)

Runs on-demand or before major releases:

```yaml
  integration-tests:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    services:
      postgres:
        image: postgres:16
        env:
          POSTGRES_DB: interview_runtime_test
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
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12.4'

      - name: Install dependencies
        run: |
          cd packages/interview-runtime
          pip install -e ".[dev]"

      - name: Run integration tests
        env:
          DATABASE_URL: postgresql+asyncpg://test:test@localhost:5432/interview_runtime_test
        run: |
          cd packages/interview-runtime
          pytest tests/integration/ \
            --timeout=60 \
            -v

      - name: Run WebSocket tests
        env:
          DATABASE_URL: postgresql+asyncpg://test:test@localhost:5432/interview_runtime_test
        run: |
          cd packages/interview-runtime
          pytest tests/websocket/ \
            --timeout=120 \
            -v
```

---

## 7. Environment Configuration

### Single Shared Environment

| Parameter | Source | Notes |
|---|---|---|
| AWS_REGION | Hardcoded in workflow | us-east-1 |
| ECR_REPOSITORY | Workflow variable | interview-runtime |
| ECS_CLUSTER | Workflow variable | debut-shared |
| ECS_SERVICE | Workflow variable | interview-runtime |
| DEPLOY_ROLE_ARN | GitHub secret | OIDC role ARN |
| HEALTH_CHECK_URL | Workflow variable | Public ALB endpoint |

### Branch Protection Rules

| Rule | Value |
|---|---|
| Required status checks | quality, security (from CI workflow) |
| Require PR before merge | Yes (1 reviewer minimum) |
| Dismiss stale reviews | Yes |
| Require signed commits | No (OIDC handles identity) |
| Require linear history | Yes (squash merge) |

---

## 8. Artifact Storage

| Artifact | Storage | Retention |
|---|---|---|
| Container image | ECR (interview-runtime) | 10 most recent tagged images |
| SBOM | Attached to ECR image (BuildKit provenance) | Same as image |
| Coverage report | GitHub Actions artifact | 30 days |
| Bandit report | GitHub Actions artifact | 30 days |
| Build logs | GitHub Actions | 90 days |
| Deploy audit | CloudTrail | 90 days |

---

## 9. Pipeline Security Controls

| Control | Implementation | Gate |
|---|---|---|
| No static AWS credentials | OIDC federation only | Role trust policy |
| Image immutability | ECR tag immutability enabled | Cannot overwrite tags |
| SBOM generation | BuildKit --sbom flag | Attached to every image |
| Dependency pinning | pip-compile with hashes | Reproducible builds |
| Secret scanning | detect-secrets in CI | Blocks on unignored findings |
| SAST | Bandit with high severity filter | Blocks on Critical/High |
| Container vulnerabilities | ECR Inspector scan-on-push | Blocks on Critical/High |
| Deploy approval | GitHub environment protection | Required for shared env |
| Audit trail | CloudTrail + GitHub audit log | Immutable record |

---

## 10. Pipeline Metrics

| Metric | Target | Alert |
|---|---|---|
| CI pipeline duration | < 5 minutes | > 10 minutes |
| Deploy pipeline duration | < 15 minutes | > 25 minutes |
| Deployment success rate | > 95% | < 90% over rolling 7 days |
| Rollback frequency | < 1 per week | > 2 per week |
| Time to rollback | < 5 minutes | > 10 minutes |
