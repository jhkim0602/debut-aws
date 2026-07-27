# CI/CD Pipeline — web-shell-core

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/web-shell-core/nfr-requirements/tech-stack-decisions.md` |
| Security Design | `construction/web-shell-core/nfr-design/security-design.md` (section 12) |
| Performance Design | `construction/web-shell-core/nfr-design/performance-design.md` (bundle budget) |
| Deployment Architecture | `construction/web-shell-core/infrastructure-design/deployment-architecture.md` |

---

## 1. Pipeline Trigger Configuration

### 1.1 Workflow Triggers

| Event | Condition | Pipeline |
|---|---|---|
| Pull Request | Targets integration branch; paths include `packages/web-shell/**`, `packages/shared/**`, `pnpm-lock.yaml` | `ci-web-shell.yml` (validate only) |
| Push | To integration branch; same path filter | `deploy-web-shell.yml` (validate + build + deploy) |
| Manual | `workflow_dispatch` with environment input | `deploy-web-shell.yml` (manual deploy/rollback) |

### 1.2 Path Filters

```yaml
paths:
  - 'packages/web-shell/**'
  - 'packages/shared/**'
  - 'packages/design-tokens/**'
  - 'pnpm-lock.yaml'
  - '.github/workflows/ci-web-shell.yml'
  - '.github/workflows/deploy-web-shell.yml'
  - 'infra/lib/web-shell-stack.ts'
```

---

## 2. AWS OIDC Configuration

### 2.1 Identity Provider

| Property | Value |
|---|---|
| Provider URL | `https://token.actions.githubusercontent.com` |
| Audience | `sts.amazonaws.com` |
| Thumbprint | GitHub Actions OIDC thumbprint (auto-managed) |

### 2.2 IAM Role for GitHub Actions

```
Role: github-actions-web-shell-deploy
Trust Policy:
  Principal: arn:aws:iam::{account}:oidc-provider/token.actions.githubusercontent.com
  Condition:
    StringEquals:
      token.actions.githubusercontent.com:aud: "sts.amazonaws.com"
    StringLike:
      token.actions.githubusercontent.com:sub: "repo:{org}/{repo}:ref:refs/heads/{integration-branch}"

Session Duration: 900 seconds (15 min — minimum needed for build+deploy)

Permissions:
  - ecr:GetAuthorizationToken (resource: *)
  - ecr:BatchCheckLayerAvailability, ecr:PutImage, ecr:InitiateLayerUpload,
    ecr:UploadLayerPart, ecr:CompleteLayerUpload, ecr:BatchGetImage,
    ecr:GetDownloadUrlForLayer (resource: aws-debut-web repo ARN)
  - ecs:RegisterTaskDefinition (resource: *)
  - ecs:UpdateService (resource: aws-debut-web service ARN)
  - ecs:DescribeServices, ecs:DescribeTaskDefinition (resource: *)
  - iam:PassRole (resource: ecs-task-execution-web, ecs-task-web role ARNs)
  - cloudfront:CreateInvalidation (resource: distribution ARN)
  - ssm:GetParameters (resource: /web-shell/* — for deploy-time config)
```

### 2.3 Credential Usage in Workflow

```yaml
permissions:
  id-token: write   # Required for OIDC
  contents: read    # Required for checkout

- name: Configure AWS credentials
  uses: aws-actions/configure-aws-credentials@v4
  with:
    role-to-assume: arn:aws:iam::{account}:role/github-actions-web-shell-deploy
    aws-region: us-east-1
    role-session-name: gha-web-shell-${{ github.run_id }}
```

---

## 3. CI Pipeline (Pull Request Validation)

### 3.1 Pipeline Stages

```
+----------+    +----------+    +----------+    +----------+    +----------+
|  Install |    |   Lint   |    |  Build   |    |   Test   |    | Security |
|  & Cache |===>| & Format |===>|  Check   |===>|  Suite   |===>|  Scan    |
+----------+    +----------+    +----------+    +----------+    +----------+
```

### 3.2 Stage Details

#### Stage 1: Install and Cache

```yaml
- name: Setup pnpm
  uses: pnpm/action-setup@v4

- name: Setup Node.js
  uses: actions/setup-node@v4
  with:
    node-version: '22'
    cache: 'pnpm'

- name: Install dependencies
  run: pnpm install --frozen-lockfile
```

#### Stage 2: Lint, Format, and Type Check

```yaml
- name: TypeScript type check
  run: pnpm --filter web-shell typecheck

- name: ESLint
  run: pnpm --filter web-shell lint

- name: Prettier format check
  run: pnpm --filter web-shell format:check
```

#### Stage 3: Build Check

```yaml
- name: Build Next.js
  run: pnpm --filter web-shell build
  env:
    NEXT_TELEMETRY_DISABLED: 1

- name: Bundle size check
  run: |
    TOTAL_SIZE=$(find packages/web-shell/.next/static/chunks -name "*.js" -exec gzip -c {} + | wc -c)
    BUDGET=102400  # 100KB
    if [ "$TOTAL_SIZE" -gt "$BUDGET" ]; then
      echo "::error::Shell bundle ($TOTAL_SIZE bytes gzip) exceeds 100KB budget"
      exit 1
    fi
    echo "Bundle size: $TOTAL_SIZE bytes gzip (budget: $BUDGET)"
```

#### Stage 4: Test Suite

```yaml
- name: Unit tests with coverage
  run: pnpm --filter web-shell test:ci
  # Runs: vitest run --coverage

- name: Coverage threshold check
  run: |
    # Verify 80% line coverage, 75% branch coverage
    pnpm --filter web-shell test:coverage-check
```

#### Stage 5: Security Scan

```yaml
- name: Dependency audit
  run: pnpm audit --production --audit-level=high

- name: Secret detection
  uses: returntocorp/semgrep-action@v1
  with:
    config: p/secrets

- name: SAST scan
  uses: returntocorp/semgrep-action@v1
  with:
    config: >-
      p/javascript
      p/typescript
      p/nextjs

- name: License check
  run: |
    pnpm --filter web-shell exec license-checker --production \
      --failOn "GPL-2.0;GPL-3.0;AGPL-3.0" \
      --summary
```

---

## 4. CD Pipeline (Build and Deploy)

### 4.1 Pipeline Stages

```
+----------+    +----------+    +----------+    +----------+    +----------+
|    CI    |    |  Docker  |    |   Push   |    |  Deploy  |    |  Verify  |
| (all of  |===>|  Build   |===>|  to ECR  |===>|  to ECS  |===>| & Smoke  |
|  above)  |    |          |    |          |    |          |    |          |
+----------+    +----------+    +----------+    +----------+    +----------+
```

### 4.2 Docker Build Stage

```yaml
- name: Set up Docker Buildx
  uses: docker/setup-buildx-action@v3

- name: Login to Amazon ECR
  uses: aws-actions/amazon-ecr-login@v2

- name: Build and push Docker image
  uses: docker/build-push-action@v6
  with:
    context: .
    file: packages/web-shell/Dockerfile
    platforms: linux/arm64
    push: true
    tags: |
      ${{ env.ECR_REGISTRY }}/aws-debut-web:${{ github.sha }}
      ${{ env.ECR_REGISTRY }}/aws-debut-web:latest
    cache-from: type=gha
    cache-to: type=gha,mode=max
    build-args: |
      NEXT_PUBLIC_CDN_URL=${{ vars.CDN_URL }}
      NEXT_PUBLIC_PLATFORM_API_URL=${{ vars.PLATFORM_API_PUBLIC_URL }}
    labels: |
      org.opencontainers.image.source=${{ github.server_url }}/${{ github.repository }}
      org.opencontainers.image.revision=${{ github.sha }}
```

### 4.3 ECR Configuration

| Property | Value |
|---|---|
| Repository Name | `aws-debut-web` |
| Image Tag Mutability | IMMUTABLE |
| Scan on Push | Enabled (Amazon Inspector) |
| Encryption | AES-256 (default) |
| Lifecycle Policy | Keep 20 most recent tagged images; expire untagged after 7 days |

### 4.4 Deploy Stage

```yaml
- name: Render ECS task definition
  id: render-task-def
  uses: aws-actions/amazon-ecs-render-task-definition@v1
  with:
    task-definition: infra/task-definitions/web-shell.json
    container-name: web-shell
    image: ${{ env.ECR_REGISTRY }}/aws-debut-web:${{ github.sha }}

- name: Deploy to ECS
  uses: aws-actions/amazon-ecs-deploy-task-definition@v2
  with:
    task-definition: ${{ steps.render-task-def.outputs.task-definition }}
    service: aws-debut-web
    cluster: aws-debut-shared
    wait-for-service-stability: true
    wait-for-minutes: 10
    codedeploy-appspec: ''  # Not using CodeDeploy; ECS rolling update
```

### 4.5 Post-Deploy Verification

```yaml
- name: Smoke test
  run: |
    # Wait for new tasks to be healthy
    sleep 30
    
    # Health endpoint check
    HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "https://${DOMAIN}/api/health")
    if [ "$HTTP_STATUS" != "200" ]; then
      echo "::error::Health check failed with status $HTTP_STATUS"
      exit 1
    fi
    
    # Verify deployment version
    DEPLOYED_VERSION=$(curl -s "https://${DOMAIN}/api/health" | jq -r '.version')
    if [ "$DEPLOYED_VERSION" != "${{ github.sha }}" ]; then
      echo "::error::Deployed version mismatch: expected ${{ github.sha }}, got $DEPLOYED_VERSION"
      exit 1
    fi

- name: Invalidate CloudFront cache (ISR pages only)
  run: |
    aws cloudfront create-invalidation \
      --distribution-id ${{ vars.CLOUDFRONT_DISTRIBUTION_ID }} \
      --paths "/p/*"
```

---

## 5. Rollback Strategy

### 5.1 Automatic Rollback

| Mechanism | Trigger | Action |
|---|---|---|
| ECS Deployment Circuit Breaker | New tasks fail to stabilize within 10 min | ECS automatically rolls back to previous task definition |
| Container Health Check | 3 consecutive failures | Task killed; new task started with same (new) definition; if all new tasks fail, circuit breaker triggers |

### 5.2 Manual Rollback

```yaml
# workflow_dispatch input for manual rollback
- name: Rollback to previous task definition
  if: inputs.action == 'rollback'
  run: |
    # Get previous task definition revision
    CURRENT=$(aws ecs describe-services \
      --cluster aws-debut-shared \
      --services aws-debut-web \
      --query 'services[0].taskDefinition' --output text)
    
    PREVIOUS_REVISION=$((${CURRENT##*:} - 1))
    PREVIOUS_ARN="${CURRENT%:*}:${PREVIOUS_REVISION}"
    
    aws ecs update-service \
      --cluster aws-debut-shared \
      --service aws-debut-web \
      --task-definition "$PREVIOUS_ARN" \
      --force-new-deployment
    
    aws ecs wait services-stable \
      --cluster aws-debut-shared \
      --services aws-debut-web
```

### 5.3 Rollback Evidence

Each deployment records:
- Image digest (immutable)
- Task definition revision
- Git commit SHA
- Deployment timestamp
- CI run URL
- Health check result
- Bundle size measurement

---

## 6. Environment Configuration

### 6.1 Single Shared Environment

| Aspect | Value |
|---|---|
| Environment name | `shared` (single environment per project constraints) |
| Config source | SSM Parameter Store (`/web-shell/*`) |
| Secrets source | Secrets Manager (`web-shell/*`) |
| Feature flags | SSM Parameter Store (`/web-shell/features/*`) |

### 6.2 Build-Time vs Runtime Config

| Variable | Injection Time | Source |
|---|---|---|
| `NEXT_PUBLIC_CDN_URL` | Build-time (baked into client bundle) | GitHub Actions variable |
| `NEXT_PUBLIC_PLATFORM_API_URL` | Build-time | GitHub Actions variable |
| `AUTH_SECRET` | Runtime (container env from Secrets Manager) | Secrets Manager |
| `COGNITO_CLIENT_SECRET` | Runtime | Secrets Manager |
| `COGNITO_CLIENT_ID` | Runtime | SSM Parameter Store |
| `PLATFORM_API_URL` (internal) | Runtime | SSM Parameter Store |

---

## 7. Security Gates Summary

| Gate | Stage | Blocking? | Tool |
|---|---|---|---|
| Lockfile integrity | Install | Yes | `pnpm install --frozen-lockfile` |
| TypeScript strict | Lint | Yes | `tsc --noEmit` |
| ESLint (security plugin) | Lint | Yes | `eslint` with `eslint-plugin-security` |
| Dependency vulnerabilities | Security | Yes (Critical/High) | `pnpm audit` |
| Secret detection | Security | Yes | Semgrep `p/secrets` |
| SAST | Security | Yes | Semgrep `p/javascript`, `p/typescript` |
| License compliance | Security | Yes (GPL/AGPL) | `license-checker` |
| Unit test coverage (80% line) | Test | Yes | Vitest + v8 coverage |
| Bundle size budget (100KB) | Build | Yes | Custom script |
| Container image scan | Post-push | Advisory (Critical blocks deploy) | Amazon Inspector |
| Smoke test | Post-deploy | Yes (triggers rollback) | curl + jq |

---

## 8. Artifact Traceability

| Artifact | Identifier | Storage | Retention |
|---|---|---|---|
| Source code | Git SHA | GitHub | Permanent |
| Container image | SHA256 digest | ECR | 20 most recent |
| Task definition | Revision number | ECS | 50 revisions (ECS default) |
| Build logs | Run ID | GitHub Actions | 90 days |
| Test coverage report | Run artifact | GitHub Actions | 90 days |
| SBOM | Attached to image | ECR (image manifest) | Matches image lifecycle |
| Deploy record | Deployment ID | ECS deployment history | 100 deployments |

---

## 9. Pipeline Performance Targets

| Metric | Target | Rationale |
|---|---|---|
| CI (PR validation) total | < 5 min | Fast feedback for developers |
| Docker build (cached) | < 2 min | Buildx layer caching via GHA cache |
| Deploy (image push + ECS stable) | < 5 min | Rolling update with 2 tasks |
| Total merge-to-live | < 12 min | CI + build + deploy + smoke |
| Rollback time | < 3 min | Circuit breaker or manual rollback |
