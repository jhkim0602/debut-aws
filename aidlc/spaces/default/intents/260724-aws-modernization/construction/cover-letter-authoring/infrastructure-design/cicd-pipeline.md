# CI/CD Pipeline — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` (Vitest, TypeScript, pnpm, ESLint, Node.js 22)
- Consumes: `construction/cover-letter-authoring/nfr-design/security-design.md` (SAST, dependency scanning, secret detection)
- Consumes: `construction/cover-letter-authoring/nfr-design/scalability-design.md` (ECS deployment strategy, rolling update)
- Consumes: `inception/application-design/services.md` (S2 platform-api as deployment unit)

---

## 1. Pipeline Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    GitHub Actions CI/CD Pipeline                          │
│                                                                          │
│  Trigger: push to main OR pull_request to main                          │
│                                                                          │
│  ┌──────────────────────────────────────────────────────────────────┐   │
│  │ STAGE 1: Quality Gate (parallel jobs)                             │   │
│  │                                                                    │   │
│  │  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────────────┐ │   │
│  │  │  Lint    │  │Typecheck │  │  Test    │  │ Security Scan    │ │   │
│  │  │ (ESLint) │  │  (tsc)   │  │ (Vitest) │  │(audit+SAST+scan)│ │   │
│  │  └──────────┘  └──────────┘  └──────────┘  └──────────────────┘ │   │
│  └──────────────────────────────────────────────────────────────────┘   │
│                              │ all pass                                   │
│                              ▼                                            │
│  ┌──────────────────────────────────────────────────────────────────┐   │
│  │ STAGE 2: Build (sequential)                                       │   │
│  │                                                                    │   │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐   │   │
│  │  │ Docker Build  │  │ ECR Push     │  │ Image Vulnerability  │   │   │
│  │  │ (multi-stage) │→│ (immutable)  │→│ Scan (ECR native)    │   │   │
│  │  └──────────────┘  └──────────────┘  └──────────────────────┘   │   │
│  └──────────────────────────────────────────────────────────────────┘   │
│                              │ push to main only                          │
│                              ▼                                            │
│  ┌──────────────────────────────────────────────────────────────────┐   │
│  │ STAGE 3: Deploy (sequential)                                      │   │
│  │                                                                    │   │
│  │  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐   │   │
│  │  │ Register     │  │ Update ECS   │  │ Wait Stable +        │   │   │
│  │  │ Task Def     │→│ Service      │→│ Smoke Test           │   │   │
│  │  └──────────────┘  └──────────────┘  └──────────────────────┘   │   │
│  └──────────────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Pipeline Triggers

```yaml
on:
  push:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/shared/**'
      - '.github/workflows/platform-api-*.yml'
      - 'pnpm-lock.yaml'
  pull_request:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/shared/**'
      - '.github/workflows/platform-api-*.yml'
      - 'pnpm-lock.yaml'
```

**Path filtering**: Only trigger pipeline when platform-api or shared code changes. Reduces unnecessary builds.

---

## 3. Stage 1: Quality Gate

### 3.1 Lint Job

```yaml
jobs:
  lint:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-api lint
        # Runs: eslint with eslint-plugin-security
```

**ESLint configuration includes**:
- `@typescript-eslint/recommended`
- `eslint-plugin-security` (SAST: detects eval, regex DoS, prototype pollution)
- `eslint-plugin-import` (import order, no unresolved)
- Project-specific rules for NestJS patterns

### 3.2 Typecheck Job

```yaml
  typecheck:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-api typecheck
        # Runs: tsc --noEmit with strict: true
```

**TypeScript strict settings**:
- `strict: true`
- `noUncheckedIndexedAccess: true`
- `exactOptionalPropertyTypes: true`
- Target: `ES2022`, Module: `NodeNext`

### 3.3 Test Job

```yaml
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_USER: test
          POSTGRES_PASSWORD: test
          POSTGRES_DB: platform_api_test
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
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter platform-api test:ci
        env:
          DATABASE_URL: postgresql://test:test@localhost:5432/platform_api_test
        # Runs: vitest run --coverage --reporter=junit
      - name: Upload coverage
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: coverage-report
          path: packages/platform-api/coverage/
      - name: Coverage gate
        run: |
          COVERAGE=$(cat packages/platform-api/coverage/coverage-summary.json | jq '.total.lines.pct')
          if (( $(echo "$COVERAGE < 80" | bc -l) )); then
            echo "Coverage $COVERAGE% is below 80% threshold"
            exit 1
          fi
```

**Test execution includes**:
- Unit tests (mocked dependencies)
- Integration tests (real PostgreSQL via service container)
- Contract tests (API schema validation)
- Security tests (auth bypass, ownership violation, rate limiting)
- Coverage enforcement: 80% line coverage minimum

### 3.4 Security Scan Job

```yaml
  security:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile

      # Dependency vulnerability scan
      - name: Audit dependencies
        run: pnpm audit --audit-level=high
        # Fails on HIGH or CRITICAL vulnerabilities

      # Secret detection
      - name: Scan for secrets
        uses: trufflesecurity/trufflehog@main
        with:
          path: ./packages/platform-api
          extra_args: --only-verified

      # License compliance
      - name: Check licenses
        run: npx license-checker --production --failOn "GPL-3.0;AGPL-3.0"
```

---

## 4. Stage 2: Build

### 4.1 Docker Build and Push

```yaml
  build:
    needs: [lint, typecheck, test, security]
    runs-on: ubuntu-latest
    timeout-minutes: 15
    permissions:
      id-token: write    # OIDC token for AWS
      contents: read
    outputs:
      image-tag: ${{ steps.meta.outputs.tags }}
      image-digest: ${{ steps.build.outputs.digest }}
    steps:
      - uses: actions/checkout@v4

      # AWS OIDC Authentication
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::{account}:role/github-actions-deploy-role
          role-session-name: github-actions-build
          role-duration-seconds: 3600    # 1 hour session
          aws-region: us-east-1

      # ECR Login
      - name: Login to ECR
        id: ecr-login
        uses: aws-actions/amazon-ecr-login@v2

      # Image metadata
      - name: Docker meta
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ steps.ecr-login.outputs.registry }}/platform-api
          tags: |
            type=sha,prefix=sha-
            type=semver,pattern=v{{version}}
            type=raw,value=latest,enable=${{ github.ref == 'refs/heads/main' }}

      # Build with layer caching
      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Build and push
        id: build
        uses: docker/build-push-action@v6
        with:
          context: ./packages/platform-api
          file: ./packages/platform-api/Dockerfile
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          platforms: linux/arm64
          cache-from: type=gha
          cache-to: type=gha,mode=max
          build-args: |
            APP_VERSION=${{ github.sha }}

      # Vulnerability scan of built image
      - name: Wait for ECR scan
        run: |
          aws ecr wait image-scan-complete \
            --repository-name platform-api \
            --image-id imageDigest=${{ steps.build.outputs.digest }}

      - name: Check scan findings
        run: |
          CRITICAL=$(aws ecr describe-image-scan-findings \
            --repository-name platform-api \
            --image-id imageDigest=${{ steps.build.outputs.digest }} \
            --query 'imageScanFindings.findingSeverityCounts.CRITICAL' \
            --output text)
          HIGH=$(aws ecr describe-image-scan-findings \
            --repository-name platform-api \
            --image-id imageDigest=${{ steps.build.outputs.digest }} \
            --query 'imageScanFindings.findingSeverityCounts.HIGH' \
            --output text)
          if [ "$CRITICAL" != "None" ] && [ "$CRITICAL" != "0" ]; then
            echo "CRITICAL vulnerabilities found: $CRITICAL"
            exit 1
          fi
          if [ "$HIGH" != "None" ] && [ "$HIGH" != "0" ]; then
            echo "HIGH vulnerabilities found: $HIGH — review required"
            # Warning only for HIGH; block on CRITICAL
          fi
```

### 4.2 Build Artifacts

| Artifact | Storage | Retention | Traceability |
|----------|---------|-----------|-------------|
| Docker image | ECR (immutable tag) | 20 tagged images | `sha-{git-sha-short}` tag |
| Coverage report | GitHub Actions artifact | 30 days | Linked to workflow run |
| Test results (JUnit) | GitHub Actions artifact | 30 days | PR check annotations |
| SBOM | Image label + S3 | Indefinite | `org.opencontainers.image.revision` |

---

## 5. Stage 3: Deploy

### 5.1 Deployment Job (main branch only)

```yaml
  deploy:
    needs: [build]
    if: github.ref == 'refs/heads/main' && github.event_name == 'push'
    runs-on: ubuntu-latest
    timeout-minutes: 20
    environment:
      name: shared
      url: https://api.aws-debut.example.com/health/ready
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v4

      # AWS OIDC Authentication
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::{account}:role/github-actions-deploy-role
          role-session-name: github-actions-deploy
          role-duration-seconds: 3600
          aws-region: us-east-1

      # Register new task definition
      - name: Register task definition
        id: task-def
        run: |
          # Render task definition with new image tag
          IMAGE="${{ needs.build.outputs.image-tag }}"
          TASK_DEF=$(cat .aws/task-definitions/platform-api.json | \
            jq --arg IMAGE "$IMAGE" --arg VERSION "${GITHUB_SHA::7}" \
            '.containerDefinitions[0].image = $IMAGE |
             .containerDefinitions[0].environment |= map(
               if .name == "APP_VERSION" then .value = $VERSION else . end
             )')
          
          REVISION=$(aws ecs register-task-definition \
            --cli-input-json "$TASK_DEF" \
            --query 'taskDefinition.taskDefinitionArn' \
            --output text)
          echo "revision=$REVISION" >> $GITHUB_OUTPUT

      # Update ECS service
      - name: Deploy to ECS
        run: |
          aws ecs update-service \
            --cluster aws-debut-cluster \
            --service platform-api \
            --task-definition ${{ steps.task-def.outputs.revision }} \
            --force-new-deployment

      # Wait for service stability
      - name: Wait for deployment
        run: |
          echo "Waiting for ECS service to stabilize..."
          aws ecs wait services-stable \
            --cluster aws-debut-cluster \
            --services platform-api
          echo "Service stable."

      # Post-deployment smoke test
      - name: Smoke test
        run: |
          ENDPOINT="https://api.aws-debut.example.com"
          
          # Health check
          HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" "$ENDPOINT/health/ready")
          if [ "$HTTP_CODE" != "200" ]; then
            echo "Health check failed with HTTP $HTTP_CODE"
            exit 1
          fi
          
          # Verify version
          VERSION=$(curl -s "$ENDPOINT/health/ready" | jq -r '.version')
          EXPECTED="${GITHUB_SHA::7}"
          if [ "$VERSION" != "$EXPECTED" ]; then
            echo "Version mismatch: got $VERSION, expected $EXPECTED"
            exit 1
          fi
          
          echo "Smoke test passed. Version: $VERSION"

      # Notify on success
      - name: Notify deployment
        if: success()
        run: |
          echo "Deployment successful: ${{ needs.build.outputs.image-tag }}"
          # Integration point for Slack/Teams notification

      # Rollback on failure
      - name: Rollback on failure
        if: failure()
        run: |
          echo "Deployment failed. Circuit breaker will auto-rollback."
          echo "Verifying rollback status..."
          sleep 30
          aws ecs describe-services \
            --cluster aws-debut-cluster \
            --services platform-api \
            --query 'services[0].deployments'
```

---

## 6. AWS OIDC Configuration

### 6.1 Identity Provider

```yaml
# CDK configuration
OIDCProvider:
  Url: https://token.actions.githubusercontent.com
  ClientIdList: [sts.amazonaws.com]
  ThumbprintList: [{github-actions-thumbprint}]
```

### 6.2 Trust Policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::{account}:oidc-provider/token.actions.githubusercontent.com"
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
    }
  ]
}
```

### 6.3 Session Configuration

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Session duration | 3600s (1 hour) | Sufficient for build + deploy; short-lived |
| Session name | `github-actions-{build|deploy}` | Audit trail in CloudTrail |
| External ID | Not required | OIDC provides identity verification |

---

## 7. Rollback Strategy

### 7.1 Automated Rollback (ECS Deployment Circuit Breaker)

```yaml
DeploymentConfiguration:
  DeploymentCircuitBreaker:
    Enable: true
    Rollback: true
```

**Behavior**: If new tasks consistently fail health checks during deployment, ECS automatically:
1. Stops launching new tasks
2. Marks deployment as FAILED
3. Starts new deployment with previous stable task definition
4. Reports deployment failure in ECS events

### 7.2 Manual Rollback Procedure

```yaml
  # Manual rollback job (workflow_dispatch trigger)
  rollback:
    runs-on: ubuntu-latest
    if: github.event_name == 'workflow_dispatch'
    steps:
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::{account}:role/github-actions-deploy-role
          aws-region: us-east-1

      - name: Get previous task definition
        id: previous
        run: |
          PREVIOUS=$(aws ecs describe-services \
            --cluster aws-debut-cluster \
            --services platform-api \
            --query 'services[0].deployments[?status==`PRIMARY`].taskDefinition' \
            --output text)
          echo "current=$PREVIOUS" >> $GITHUB_OUTPUT
          
          # Get the one before current
          REVISION_NUM=$(echo $PREVIOUS | grep -oP '\d+$')
          TARGET_REV=$((REVISION_NUM - 1))
          echo "target=platform-api:$TARGET_REV" >> $GITHUB_OUTPUT

      - name: Execute rollback
        run: |
          aws ecs update-service \
            --cluster aws-debut-cluster \
            --service platform-api \
            --task-definition ${{ steps.previous.outputs.target }} \
            --force-new-deployment

      - name: Wait for rollback stability
        run: |
          aws ecs wait services-stable \
            --cluster aws-debut-cluster \
            --services platform-api
```

### 7.3 Rollback Decision Matrix

| Signal | Detection Time | Response | Automation |
|--------|---------------|----------|-----------|
| Health check failure during deploy | < 3 min | ECS circuit breaker auto-rollback | Fully automated |
| 5xx spike post-deploy | 5-10 min | Manual rollback via workflow_dispatch | Human decision + automated execution |
| Latency degradation | 10-15 min | Investigate first; rollback if confirmed | Human decision |
| Data integrity issue | Variable | Immediate rollback + DB PITR if needed | Human decision; DB restore manual |

---

## 8. Environment Configuration

### 8.1 Single Shared Environment

| Aspect | Configuration | Notes |
|--------|--------------|-------|
| Environment name | `shared` | Single environment per project constraint |
| GitHub Environment | `shared` (with protection rules) | Required reviewers for production deploys |
| Protection rules | Required reviewer (1 approval) | Before deployment job executes |
| Environment secrets | None (all via AWS OIDC) | No static secrets in GitHub |
| Deployment branches | `main` only | Feature branches run quality gate only |

### 8.2 Configuration Injection

```
Source of truth: AWS (SSM Parameter Store + Secrets Manager)
NOT stored in: GitHub Secrets, environment variables in workflow, .env files

Flow:
  GitHub Actions → OIDC → AWS STS → IAM Role → Access AWS services
  ECS Task → Task Role → Secrets Manager (credentials) + SSM (config)
```

---

## 9. Pipeline Security Controls

### 9.1 Supply Chain Security

| Control | Implementation | Enforcement |
|---------|---------------|-------------|
| Lockfile integrity | `pnpm install --frozen-lockfile` | Fails if lock differs from manifest |
| Dependency audit | `pnpm audit --audit-level=high` | Blocks on HIGH/CRITICAL CVEs |
| Image immutability | ECR tag immutability enabled | Cannot overwrite published images |
| Image scanning | ECR native scanning on push | Blocks on CRITICAL; warns on HIGH |
| Secret detection | TruffleHog verified secrets scan | Blocks if verified secrets found |
| License compliance | license-checker against blocklist | Blocks GPL-3.0, AGPL-3.0 |
| Build reproducibility | Multi-stage Dockerfile, frozen deps | Same source = same image |

### 9.2 Access Controls

| Resource | Access | Principle |
|----------|--------|-----------|
| GitHub Actions OIDC role | Deploy only from `main` branch | Condition in trust policy |
| ECR push | Only build job after quality gate passes | Job dependency chain |
| ECS update | Only deploy job after build succeeds | Job dependency chain |
| Environment approval | Required 1 reviewer before deploy | GitHub Environment protection |

### 9.3 Audit Trail

| Event | Evidence | Storage |
|-------|----------|---------|
| Code change | Git commit SHA, PR review approval | GitHub |
| Quality gate | Lint/test/typecheck/security results | GitHub Actions logs (90 days) |
| Image build | Digest, SBOM, scan results | ECR, GitHub Actions artifacts |
| Deployment | Task definition revision, ECS events | CloudTrail, ECS event log |
| Rollback | Trigger reason, previous revision, result | CloudTrail, GitHub Actions logs |

---

## 10. Pipeline Performance Targets

| Metric | Target | Current Estimate |
|--------|--------|-----------------|
| Quality gate (parallel) | < 8 min | ~6 min (lint 2m, typecheck 3m, test 6m, security 3m) |
| Build + push | < 5 min | ~4 min (Docker build with layer cache + ECR push) |
| Deploy + stabilize | < 10 min | ~7 min (task def + rolling update + health check grace) |
| Total (push to stable) | < 20 min | ~17 min |
| Rollback time | < 5 min | ~3 min (circuit breaker detection + previous revision deploy) |
