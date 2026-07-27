# CI/CD Pipeline -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Security Design | `construction/job-control/nfr-design/security-design.md` |
| Reliability Design | `construction/job-control/nfr-design/reliability-design.md` |
| Deployment Architecture | `construction/job-control/infrastructure-design/deployment-architecture.md` |

---

## 1. GitHub Actions Workflow Triggers

```yaml
# .github/workflows/job-control-ci.yml
name: job-control CI/CD

on:
  push:
    branches:
      - main
    paths:
      - 'packages/job-control/**'
      - 'packages/shared/**'
      - '.github/workflows/job-control-ci.yml'
  pull_request:
    branches:
      - main
    paths:
      - 'packages/job-control/**'
      - 'packages/shared/**'
      - '.github/workflows/job-control-ci.yml'

permissions:
  id-token: write    # OIDC token for AWS
  contents: read     # Checkout code
  pull-requests: write  # PR status checks
  security-events: write  # Security scan results

concurrency:
  group: job-control-${{ github.ref }}
  cancel-in-progress: true
```

### Trigger Rules

| Event | Condition | Pipeline Stages | Deploy |
|---|---|---|---|
| Pull Request | Path matches job-control or shared | Lint + Test + Typecheck + Build + Security Scan | No |
| Push to main | Path matches (after PR merge) | Full pipeline including deploy | Yes (shared environment) |

---

## 2. Pipeline Stages

### 2.1 Stage Overview

```
[PR Pipeline]
  lint-and-format --> typecheck --> unit-test --> build --> security-scan --> integration-test

[Deploy Pipeline (main only)]
  lint-and-format --> typecheck --> unit-test --> build --> security-scan --> integration-test --> deploy --> smoke-test
```

### 2.2 Stage 1: Lint, Format, and Type Check

```yaml
jobs:
  lint-typecheck:
    name: Lint and Typecheck
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: pnpm/action-setup@v4
        with:
          version: 9

      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'pnpm'

      - name: Install dependencies (locked)
        run: pnpm install --frozen-lockfile

      - name: Lint (ESLint)
        run: pnpm --filter job-control lint

      - name: Format check (Prettier)
        run: pnpm --filter job-control format:check

      - name: Type check (tsc --noEmit)
        run: pnpm --filter job-control typecheck
```

### 2.3 Stage 2: Unit Tests

```yaml
  unit-test:
    name: Unit Tests
    runs-on: ubuntu-latest
    needs: [lint-typecheck]
    steps:
      - uses: actions/checkout@v4

      - uses: pnpm/action-setup@v4
        with:
          version: 9

      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'pnpm'

      - name: Install dependencies
        run: pnpm install --frozen-lockfile

      - name: Run unit tests with coverage
        run: pnpm --filter job-control test:unit -- --coverage --coverageReporters=lcov --coverageReporters=text

      - name: Check coverage threshold
        run: |
          pnpm --filter job-control test:unit -- --coverage --coverageThreshold='{"global":{"lines":80,"branches":75,"functions":80,"statements":80}}'

      - name: Upload coverage report
        uses: actions/upload-artifact@v4
        with:
          name: coverage-report
          path: packages/job-control/coverage/lcov.info
```

### 2.4 Stage 3: Build

```yaml
  build:
    name: Build Container Image
    runs-on: ubuntu-latest
    needs: [unit-test]
    outputs:
      image-tag: ${{ steps.meta.outputs.version }}
      image-digest: ${{ steps.build-push.outputs.digest }}
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_OIDC_ROLE_ARN }}
          role-session-name: job-control-build-${{ github.run_id }}
          aws-region: us-east-1
          role-duration-seconds: 1800

      - name: Login to Amazon ECR
        id: ecr-login
        uses: aws-actions/amazon-ecr-login@v2

      - name: Docker meta
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ steps.ecr-login.outputs.registry }}/job-control
          tags: |
            type=sha,prefix=,format=short
            type=ref,event=branch
            type=semver,pattern=v{{version}}

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Build and push
        id: build-push
        uses: docker/build-push-action@v6
        with:
          context: .
          file: packages/job-control/Dockerfile
          push: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          platforms: linux/arm64
          cache-from: type=gha
          cache-to: type=gha,mode=max
          build-args: |
            APP_VERSION=${{ github.sha }}
            NODE_ENV=production

      - name: Generate SBOM
        if: github.event_name == 'push' && github.ref == 'refs/heads/main'
        run: |
          docker sbom ${{ steps.ecr-login.outputs.registry }}/job-control:${{ steps.meta.outputs.version }} \
            --format spdx-json > sbom.json

      - name: Upload SBOM
        if: github.event_name == 'push' && github.ref == 'refs/heads/main'
        uses: actions/upload-artifact@v4
        with:
          name: sbom
          path: sbom.json
```

### 2.5 Stage 4: Security Scan

```yaml
  security-scan:
    name: Security Scanning
    runs-on: ubuntu-latest
    needs: [build]
    steps:
      - uses: actions/checkout@v4

      - uses: pnpm/action-setup@v4
        with:
          version: 9

      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'pnpm'

      - name: Install dependencies
        run: pnpm install --frozen-lockfile

      # Secret detection
      - name: Run gitleaks
        uses: gitleaks/gitleaks-action@v2
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}

      # Dependency vulnerability scan
      - name: npm audit (Critical/High blocking)
        run: |
          cd packages/job-control
          pnpm audit --audit-level=high

      # Static security analysis
      - name: ESLint security rules
        run: pnpm --filter job-control lint:security

      # Container image scan (on main only, after push)
      - name: Configure AWS credentials
        if: github.event_name == 'push' && github.ref == 'refs/heads/main'
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_OIDC_ROLE_ARN }}
          role-session-name: job-control-scan-${{ github.run_id }}
          aws-region: us-east-1
          role-duration-seconds: 900

      - name: Check ECR scan results
        if: github.event_name == 'push' && github.ref == 'refs/heads/main'
        run: |
          aws ecr wait image-scan-complete \
            --repository-name job-control \
            --image-id imageTag=${{ needs.build.outputs.image-tag }}
          
          FINDINGS=$(aws ecr describe-image-scan-findings \
            --repository-name job-control \
            --image-id imageTag=${{ needs.build.outputs.image-tag }} \
            --query 'imageScanFindings.findingSeverityCounts' \
            --output json)
          
          CRITICAL=$(echo $FINDINGS | jq -r '.CRITICAL // 0')
          HIGH=$(echo $FINDINGS | jq -r '.HIGH // 0')
          
          if [ "$CRITICAL" -gt 0 ] || [ "$HIGH" -gt 0 ]; then
            echo "BLOCKING: Found $CRITICAL critical and $HIGH high vulnerabilities"
            exit 1
          fi
```

### 2.6 Stage 5: Integration Tests

```yaml
  integration-test:
    name: Integration Tests
    runs-on: ubuntu-latest
    needs: [security-scan]
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_DB: job_control_test
          POSTGRES_USER: test_user
          POSTGRES_PASSWORD: test_password
        ports:
          - 5432:5432
        options: >-
          --health-cmd pg_isready
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5
    steps:
      - uses: actions/checkout@v4

      - uses: pnpm/action-setup@v4
        with:
          version: 9

      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'pnpm'

      - name: Install dependencies
        run: pnpm install --frozen-lockfile

      - name: Run migrations
        run: pnpm --filter job-control db:migrate
        env:
          DATABASE_URL: postgresql://test_user:test_password@localhost:5432/job_control_test

      - name: Run integration tests
        run: pnpm --filter job-control test:integration
        env:
          DATABASE_URL: postgresql://test_user:test_password@localhost:5432/job_control_test
          NODE_ENV: test

      - name: Run contract tests
        run: pnpm --filter job-control test:contract
        env:
          DATABASE_URL: postgresql://test_user:test_password@localhost:5432/job_control_test
```

### 2.7 Stage 6: Deploy (Main Branch Only)

```yaml
  deploy:
    name: Deploy to Shared Environment
    runs-on: ubuntu-latest
    needs: [integration-test]
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    environment:
      name: shared
      url: https://api.example.com/health/readiness
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_DEPLOY_ROLE_ARN }}
          role-session-name: job-control-deploy-${{ github.run_id }}
          aws-region: us-east-1
          role-duration-seconds: 1800

      - name: Run database migrations
        run: |
          # Fetch DB credentials from Secrets Manager
          DB_CREDS=$(aws secretsmanager get-secret-value \
            --secret-id /job-control/db-credentials \
            --query SecretString --output text)
          
          export DATABASE_URL="postgresql://$(echo $DB_CREDS | jq -r '.username'):$(echo $DB_CREDS | jq -r '.password')@$(echo $DB_CREDS | jq -r '.host'):$(echo $DB_CREDS | jq -r '.port')/$(echo $DB_CREDS | jq -r '.database')?sslmode=verify-full"
          
          pnpm --filter job-control db:migrate

      - name: Update ECS service
        run: |
          aws ecs update-service \
            --cluster platform-cluster \
            --service job-control \
            --task-definition job-control \
            --force-new-deployment \
            --desired-count 2

      - name: Wait for deployment stability
        run: |
          aws ecs wait services-stable \
            --cluster platform-cluster \
            --services job-control
        timeout-minutes: 10

      - name: Record deployment
        run: |
          echo "Deployed job-control"
          echo "  Image: ${{ needs.build.outputs.image-tag }}"
          echo "  Digest: ${{ needs.build.outputs.image-digest }}"
          echo "  Commit: ${{ github.sha }}"
          echo "  Time: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
```

### 2.8 Stage 7: Smoke Test (Post-Deploy)

```yaml
  smoke-test:
    name: Post-Deploy Smoke Test
    runs-on: ubuntu-latest
    needs: [deploy]
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_OIDC_ROLE_ARN }}
          role-session-name: job-control-smoke-${{ github.run_id }}
          aws-region: us-east-1
          role-duration-seconds: 900

      - name: Health check
        run: |
          for i in {1..5}; do
            STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
              https://api.example.com/health/readiness)
            if [ "$STATUS" = "200" ]; then
              echo "Health check passed"
              exit 0
            fi
            echo "Attempt $i: status $STATUS, retrying..."
            sleep 10
          done
          echo "SMOKE TEST FAILED: Health check not passing"
          exit 1

      - name: Functional smoke test
        run: |
          # Submit a synthetic test job
          RESPONSE=$(curl -s -X POST https://api.example.com/api/jobs \
            -H "Authorization: Bearer ${{ secrets.SMOKE_TEST_TOKEN }}" \
            -H "Content-Type: application/json" \
            -d '{"jobId":"'$(uuidgen)'","jobType":"IMPORT_JOB_POSTING_URL","idempotencyKey":"smoke-'${{ github.run_id }}'","payload":{"url":"https://example.com/test"}}')
          
          STATUS_CODE=$(echo $RESPONSE | jq -r '.statusCode // empty')
          if [ "$STATUS_CODE" != "" ] && [ "$STATUS_CODE" != "202" ]; then
            echo "SMOKE TEST FAILED: Unexpected response: $RESPONSE"
            exit 1
          fi
          echo "Smoke test passed: job accepted"

      - name: Trigger rollback on failure
        if: failure()
        run: |
          echo "SMOKE TEST FAILED - Triggering rollback"
          # ECS circuit breaker handles automatic rollback
          # Manual notification for investigation
          aws sns publish \
            --topic-arn ${{ vars.ONCALL_TOPIC_ARN }} \
            --subject "job-control deployment smoke test FAILED" \
            --message "Run: ${{ github.run_id }}, Commit: ${{ github.sha }}. Automatic rollback via ECS circuit breaker expected."
```

---

## 3. AWS OIDC Credential Configuration

### 3.1 Identity Provider Setup

```typescript
// infra/lib/constructs/github-oidc.ts
const oidcProvider = new iam.OpenIdConnectProvider(this, 'GitHubOidc', {
  url: 'https://token.actions.githubusercontent.com',
  clientIds: ['sts.amazonaws.com'],
  thumbprints: ['6938fd4d98bab03faadb97b34396831e3780aea1'],
});
```

### 3.2 CI/CD Role

```typescript
const cicdRole = new iam.Role(this, 'JobControlCicdRole', {
  roleName: 'job-control-cicd-role',
  assumedBy: new iam.WebIdentityPrincipal(
    oidcProvider.openIdConnectProviderArn,
    {
      StringEquals: {
        'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
      },
      StringLike: {
        'token.actions.githubusercontent.com:sub': 'repo:ORG/REPO:ref:refs/heads/main',
      },
    },
  ),
  maxSessionDuration: Duration.hours(1),
  description: 'GitHub Actions OIDC role for job-control CI/CD',
});

// ECR push permissions
cicdRole.addToPolicy(new iam.PolicyStatement({
  actions: [
    'ecr:GetAuthorizationToken',
    'ecr:BatchCheckLayerAvailability',
    'ecr:GetDownloadUrlForLayer',
    'ecr:BatchGetImage',
    'ecr:PutImage',
    'ecr:InitiateLayerUpload',
    'ecr:UploadLayerPart',
    'ecr:CompleteLayerUpload',
    'ecr:DescribeImageScanFindings',
  ],
  resources: [ecrRepo.repositoryArn],
}));

cicdRole.addToPolicy(new iam.PolicyStatement({
  actions: ['ecr:GetAuthorizationToken'],
  resources: ['*'],
}));

// ECS deploy permissions
cicdRole.addToPolicy(new iam.PolicyStatement({
  actions: [
    'ecs:UpdateService',
    'ecs:DescribeServices',
    'ecs:RegisterTaskDefinition',
    'ecs:DescribeTaskDefinition',
  ],
  resources: [
    `arn:aws:ecs:us-east-1:${account}:service/platform-cluster/job-control`,
    `arn:aws:ecs:us-east-1:${account}:task-definition/job-control:*`,
  ],
}));

// Secrets Manager (for migration runner)
cicdRole.addToPolicy(new iam.PolicyStatement({
  actions: ['secretsmanager:GetSecretValue'],
  resources: [dbSecret.secretArn],
}));

// SNS (for failure notifications)
cicdRole.addToPolicy(new iam.PolicyStatement({
  actions: ['sns:Publish'],
  resources: [onCallTopic.topicArn],
}));
```

### 3.3 OIDC Configuration Summary

| Attribute | Value |
|---|---|
| Provider | GitHub Actions OIDC |
| Trust Condition | repo:ORG/REPO:ref:refs/heads/main |
| Session Duration | 1800 seconds (30 minutes) |
| Credential Type | Short-lived STS AssumeRoleWithWebIdentity |
| Static Keys | None (project Forbidden rule) |

---

## 4. Artifact Storage

### 4.1 Container Images

| Attribute | Value |
|---|---|
| Registry | Amazon ECR (same account, us-east-1) |
| Repository | `job-control` |
| Tag Format | Git SHA short (e.g., `abc1234`) |
| Tag Mutability | Immutable |
| Image Scan | On push (Critical/High block deployment) |
| Lifecycle | 10 tagged images retained; untagged expire after 7 days |
| Platform | linux/arm64 (Graviton) |
| SBOM | Generated per build, stored as workflow artifact |

### 4.2 Build Artifacts

| Artifact | Storage | Retention | Purpose |
|---|---|---|---|
| Coverage report (lcov) | GitHub Actions artifact | 30 days | Coverage trend tracking |
| SBOM (spdx-json) | GitHub Actions artifact + S3 | 90 days | Supply chain audit |
| Container image | ECR | 10 versions | Deployable artifact |
| Migration files | Git (source control) | Permanent | Database schema versioning |

---

## 5. Rollback Strategy

### 5.1 Automatic Rollback (ECS Circuit Breaker)

```typescript
// ECS Service configuration
{
  deploymentCircuitBreaker: {
    enable: true,
    rollback: true,  // Auto-rollback when new tasks fail health checks
  },
}
```

**Trigger**: New task definition fails to pass health checks within the health check grace period (60s). ECS automatically reverts to the previous stable task definition.

### 5.2 Manual Rollback Procedure

```bash
# 1. Identify last stable task definition
STABLE_TD=$(aws ecs describe-services \
  --cluster platform-cluster \
  --services job-control \
  --query 'services[0].deployments[?status==`ACTIVE`].taskDefinition' \
  --output text)

# 2. Force deployment to previous task definition
aws ecs update-service \
  --cluster platform-cluster \
  --service job-control \
  --task-definition $STABLE_TD \
  --force-new-deployment

# 3. Wait for stability
aws ecs wait services-stable \
  --cluster platform-cluster \
  --services job-control

# 4. Verify health
curl -s https://api.example.com/health/readiness
```

### 5.3 Database Migration Rollback

| Scenario | Action | Automation |
|---|---|---|
| Migration script fails | Abort deployment; no service update | Pipeline exits before ECS update |
| Bad migration detected post-deploy | Execute reverse migration script | Manual; pre-written reverse script required per migration |
| Reverse migration fails | PITR restore to pre-migration timestamp | Manual; documented in runbook |

### 5.4 Rollback Decision Matrix

| Condition | Detection | Action | Owner |
|---|---|---|---|
| New tasks fail health checks | ECS circuit breaker (automatic) | Auto-rollback to previous task definition | ECS (automated) |
| Error rate > 5% post-deploy | CloudWatch alarm (5 min) | Manual rollback decision | On-call engineer |
| Latency P95 > 2x baseline | CloudWatch alarm (5 min) | Investigation; rollback if confirmed | On-call engineer |
| Smoke test failure | GitHub Actions workflow | Notification; ECS circuit breaker expected | Pipeline + on-call |
| Data corruption detected | Manual investigation | PITR restore + service rollback | On-call + DB admin |

---

## 6. Environment Configuration

### 6.1 Single Shared Environment

| Aspect | Configuration |
|---|---|
| Environment Name | `shared` |
| AWS Account | Single account |
| Region | us-east-1 |
| ECS Cluster | `platform-cluster` |
| Service Name | `job-control` |
| ALB | Shared platform ALB |
| VPC | Shared platform VPC |

### 6.2 Environment Variables (Non-Secret)

| Variable | Source | Value |
|---|---|---|
| NODE_ENV | Task definition | `production` |
| LOG_LEVEL | Task definition | `info` |
| PORT | Task definition | `3000` |
| OTEL_SERVICE_NAME | Task definition | `job-control` |
| APP_VERSION | Build arg (git SHA) | Dynamic per deploy |

### 6.3 Secrets (Injected at Container Start)

| Secret | Source | Injection Method |
|---|---|---|
| DB_CREDENTIALS | Secrets Manager `/job-control/db-credentials` | ECS task definition `secrets` block |

### 6.4 Runtime Configuration (Read at Startup)

| Parameter | Source | Read Method |
|---|---|---|
| Queue URLs | SSM `/job-control/config/queue-*` | Application startup via AWS SDK |
| Cognito config | SSM `/job-control/config/cognito-*` | Application startup via AWS SDK |
| S3 bucket name | SSM `/job-control/config/s3-payload-bucket` | Application startup via AWS SDK |

---

## 7. Pipeline Quality Gates

### 7.1 PR Merge Requirements (Blocking)

| Gate | Tool | Threshold |
|---|---|---|
| Lint | ESLint | Zero errors |
| Format | Prettier | Zero differences |
| Type Check | tsc --noEmit | Zero errors |
| Unit Tests | Jest | All pass |
| Coverage | Jest --coverage | 80% lines, 75% branches |
| Secret Detection | gitleaks | Zero findings |
| Dependency Audit | pnpm audit | Zero Critical/High |
| Security Lint | eslint-plugin-security | Zero errors |
| Integration Tests | Jest + testcontainers | All pass |
| Contract Tests | Schema validation | All pass |

### 7.2 Deploy Requirements (Blocking, Main Only)

| Gate | Tool | Threshold |
|---|---|---|
| All PR gates | (above) | Pass |
| Container Build | Docker | Success |
| Image Scan (ECR) | ECR native scan | Zero Critical/High |
| Migration | drizzle-kit | Success (reversible) |
| Smoke Test | curl + synthetic job | HTTP 200/202 |

### 7.3 Pipeline Timing Budget

| Stage | Target Duration | Timeout |
|---|---|---|
| Lint + Typecheck | < 2 min | 5 min |
| Unit Tests | < 3 min | 10 min |
| Build (Docker) | < 5 min (cached) | 15 min |
| Security Scan | < 3 min | 10 min |
| Integration Tests | < 5 min | 15 min |
| Deploy (ECS update + stable) | < 5 min | 10 min |
| Smoke Test | < 2 min | 5 min |
| **Total (deploy pipeline)** | **< 25 min** | **60 min** |
