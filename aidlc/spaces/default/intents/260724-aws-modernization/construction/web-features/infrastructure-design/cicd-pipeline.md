# CI/CD Pipeline -- web-features

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Application Design Services | `inception/application-design/services.md` | S1 web lifecycle, §3 AWS placement |
| Tech Stack Decisions | `construction/web-features/nfr-requirements/tech-stack-decisions.md` | §5 Testing Stack, §5.4 Linting, §5.5 Coverage |
| Security Design | `construction/web-features/nfr-design/security-design.md` | §6 Secrets Management, §9 Security Testing Gates |
| Performance Design | `construction/web-features/nfr-design/performance-design.md` | §7 Performance Testing Gates |
| Deployment Architecture | `construction/web-features/infrastructure-design/deployment-architecture.md` | §10 Deployment Strategy |

---

## 1. Pipeline Triggers

### 1.1 Pull Request Pipeline (Validation)

| Trigger | Condition | Pipeline |
|---|---|---|
| Pull request opened | Target: integration branch; paths include `packages/features/**`, `packages/ui/**`, `packages/web-shell/**`, `packages/data-contracts/**` | `web-validate.yml` |
| Pull request synchronize | Same path filter | `web-validate.yml` |
| Pull request reopened | Same path filter | `web-validate.yml` |

### 1.2 Integration Pipeline (Build and Deploy)

| Trigger | Condition | Pipeline |
|---|---|---|
| Push to integration branch | Paths include `packages/features/**`, `packages/ui/**`, `packages/web-shell/**`, `packages/data-contracts/**` | `web-deploy.yml` |
| Manual dispatch | workflow_dispatch with image_tag input | `web-deploy.yml` |

### 1.3 Path Filtering

```yaml
paths:
  - 'packages/features/**'
  - 'packages/ui/**'
  - 'packages/web-shell/**'
  - 'packages/data-contracts/**'
  - 'pnpm-lock.yaml'
  - 'turbo.json'
  - '.github/workflows/web-*.yml'
```

---

## 2. AWS OIDC Configuration

### 2.1 Identity Provider

| Parameter | Value |
|---|---|
| Provider URL | `https://token.actions.githubusercontent.com` |
| Audience | `sts.amazonaws.com` |
| Thumbprint | GitHub Actions OIDC thumbprint (auto-managed by AWS) |

### 2.2 IAM Role for CI/CD

```text
Role: aws-debut-github-actions-web
Trust policy:
  Principal: arn:aws:iam::{account-id}:oidc-provider/token.actions.githubusercontent.com
  Condition:
    StringEquals:
      token.actions.githubusercontent.com:aud: sts.amazonaws.com
    StringLike:
      token.actions.githubusercontent.com:sub: repo:{org}/{repo}:ref:refs/heads/{integration-branch}

Permissions (least-privilege):
  - ecr:GetAuthorizationToken (global)
  - ecr:BatchCheckLayerAvailability, ecr:PutImage, ecr:InitiateLayerUpload,
    ecr:UploadLayerPart, ecr:CompleteLayerUpload, ecr:BatchGetImage
    (resource: arn:aws:ecr:us-east-1:{account-id}:repository/aws-debut/web)
  - ecs:UpdateService, ecs:DescribeServices, ecs:RegisterTaskDefinition,
    ecs:DescribeTaskDefinition
    (resource: arn:aws:ecs:us-east-1:{account-id}:service/aws-debut/web)
  - s3:PutObject, s3:DeleteObject, s3:ListBucket
    (resource: arn:aws:s3:::aws-debut-web-static-{account-id}/*)
  - cloudfront:CreateInvalidation
    (resource: arn:aws:cloudfront::{account-id}:distribution/{dist-id})
  - iam:PassRole
    (resource: task execution role and task role ARNs only)

Session duration: 900 seconds (15 minutes; sufficient for build+deploy)
```

### 2.3 PR Validation Role (Read-Only)

```text
Role: aws-debut-github-actions-web-readonly
Trust policy:
  Same OIDC provider
  Condition sub: repo:{org}/{repo}:pull_request

Permissions:
  - NONE (PR validation does not require AWS access)
  - All validation runs in GitHub Actions runners only

Note: PR pipeline uses no AWS credentials. Security scans, tests,
      and builds run entirely in the CI runner environment.
```

---

## 3. Pipeline Stages -- Pull Request Validation

### 3.1 Stage Overview

```text
PR Validation Pipeline (web-validate.yml)
  |
  +-- [1] Install & Cache
  |     - pnpm install --frozen-lockfile
  |     - Cache: node_modules, .turbo, .next/cache
  |
  +-- [2] Parallel Quality Gates (all must pass)
  |     +-- [2a] Lint (ESLint + Stylelint)
  |     +-- [2b] Type Check (tsc --noEmit)
  |     +-- [2c] Format Check (prettier --check)
  |     +-- [2d] Unit Tests + Coverage
  |     +-- [2e] Security Scan (npm audit + secret detection)
  |     +-- [2f] Bundle Size Check (size-limit)
  |
  +-- [3] Build Verification
  |     - next build (standalone mode)
  |     - Verify build succeeds without errors
  |
  +-- [4] Integration Tests (post-build)
  |     +-- [4a] Accessibility (axe-core via Playwright)
  |     +-- [4b] CWV Regression (Playwright + web-vitals)
  |     +-- [4c] XSS Regression (Playwright injection payloads)
  |
  +-- [5] Report
        - Coverage report comment on PR
        - Bundle size diff comment on PR
        - Failing gate summary
```

### 3.2 Stage Details

#### [2a] Lint

```yaml
- name: ESLint
  run: pnpm turbo lint --filter=web-shell-core...
  # Includes: no-restricted-imports (auth SDK prohibition)
  #           jsx-a11y rules
  #           import restrictions (no cross-feature imports)

- name: Stylelint
  run: pnpm turbo lint:css --filter=web-shell-core...
  # Includes: color-no-hex, no-hardcoded-values
```

#### [2b] Type Check

```yaml
- name: TypeScript
  run: pnpm turbo typecheck --filter=web-shell-core...
  # strict: true, noUncheckedIndexedAccess: true
  # Catches port contract violations at compile time
```

#### [2c] Format Check

```yaml
- name: Prettier
  run: pnpm prettier --check "packages/{features,ui,web-shell}/**/*.{ts,tsx,css}"
```

#### [2d] Unit Tests + Coverage

```yaml
- name: Vitest
  run: pnpm turbo test --filter=web-shell-core...
  env:
    CI: true
  # Coverage thresholds (per-package):
  #   lines: 80%
  #   branches: 75%
  #   functions: 80%

- name: Upload Coverage
  uses: actions/upload-artifact@v4
  with:
    name: coverage-report
    path: coverage/
```

#### [2e] Security Scan

```yaml
- name: Dependency Audit
  run: pnpm audit --production --audit-level=high
  # Blocks on Critical or High vulnerabilities

- name: Secret Detection
  uses: gitleaks/gitleaks-action@v2
  with:
    config-path: .gitleaks.toml
  # Zero findings required in packages/features/

- name: License Check
  run: pnpm license-checker --production --failOn "GPL-3.0;AGPL-3.0"
  # Block copyleft licenses in production dependencies
```

#### [2f] Bundle Size Check

```yaml
- name: Size Limit
  run: pnpm size-limit
  # Thresholds per performance-design.md §6.4:
  #   career chunk: 80 KB gzip max
  #   community chunk: 40 KB gzip max
  #   interview chunk: 50 KB gzip max
  #   workspace chunk: 55 KB gzip max
  #   content chunk: 25 KB gzip max
  #   shared chunk: 15 KB gzip max
  #   shell framework: 120 KB gzip max
```

#### [4a-4c] Integration Tests

```yaml
- name: Install Playwright
  run: pnpm exec playwright install --with-deps chromium

- name: Accessibility Scan
  run: pnpm turbo test:a11y --filter=web-shell-core
  # axe-core on all routes; zero critical/serious violations

- name: CWV Regression
  run: pnpm turbo test:perf --filter=web-shell-core
  # 5 critical routes; LCP, INP, CLS within 10% of baseline

- name: XSS Regression
  run: pnpm turbo test:security --filter=web-shell-core
  # 12 injection payload vectors per security-design.md §9.1
```

---

## 4. Pipeline Stages -- Build and Deploy

### 4.1 Stage Overview

```text
Deploy Pipeline (web-deploy.yml)
  |
  +-- [1] Validate (same as PR pipeline stages 1-4)
  |     - All quality gates must pass before proceeding
  |
  +-- [2] Build Docker Image
  |     - Multi-stage build (deps -> build -> runtime)
  |     - Tag with git SHA and "latest"
  |
  +-- [3] Push Artifacts
  |     +-- [3a] Push image to ECR
  |     +-- [3b] Sync static assets to S3
  |
  +-- [4] Deploy to ECS
  |     - Register new task definition
  |     - Update ECS service
  |     - Wait for deployment stability
  |
  +-- [5] Post-Deploy Verification
  |     - Smoke test (health endpoint)
  |     - Critical route accessibility check
  |
  +-- [6] Rollback (on failure)
        - ECS circuit breaker auto-rollback
        - Alert via SNS
```

### 4.2 Build Stage

```yaml
- name: Configure AWS Credentials
  uses: aws-actions/configure-aws-credentials@v4
  with:
    role-to-assume: arn:aws:iam::{account-id}:role/aws-debut-github-actions-web
    aws-region: us-east-1
    role-session-name: github-actions-web-deploy

- name: Login to ECR
  uses: aws-actions/amazon-ecr-login@v2

- name: Build Image
  run: |
    docker build \
      --file packages/web-shell/Dockerfile \
      --build-arg NEXT_PUBLIC_CDN_DOMAIN=${{ secrets.CDN_DOMAIN }} \
      --tag $ECR_REGISTRY/aws-debut/web:${{ github.sha }} \
      --tag $ECR_REGISTRY/aws-debut/web:latest \
      .

- name: Push Image
  run: |
    docker push $ECR_REGISTRY/aws-debut/web:${{ github.sha }}
    docker push $ECR_REGISTRY/aws-debut/web:latest
```

### 4.3 Static Asset Upload

```yaml
- name: Extract Static Assets
  run: |
    # Build produces .next/static/ with content-hashed filenames
    docker create --name extract $ECR_REGISTRY/aws-debut/web:${{ github.sha }}
    docker cp extract:/app/.next/static ./static-assets
    docker rm extract

- name: Sync to S3
  run: |
    aws s3 sync ./static-assets s3://aws-debut-web-static-{account-id}/_next/static/ \
      --cache-control "public, max-age=31536000, immutable" \
      --content-encoding "" \
      --delete=false
    # Note: --delete=false preserves previous version assets
    # (old tasks may still reference them during rolling update)
```

### 4.4 ECS Deployment

```yaml
- name: Register Task Definition
  id: task-def
  run: |
    NEW_TASK_DEF=$(aws ecs register-task-definition \
      --cli-input-json file://task-definition.json \
      --container-definitions "[{
        \"name\": \"web-shell\",
        \"image\": \"$ECR_REGISTRY/aws-debut/web:${{ github.sha }}\",
        ...
      }]" \
      --query 'taskDefinition.taskDefinitionArn' \
      --output text)
    echo "task_def_arn=$NEW_TASK_DEF" >> $GITHUB_OUTPUT

- name: Update ECS Service
  run: |
    aws ecs update-service \
      --cluster aws-debut \
      --service web \
      --task-definition ${{ steps.task-def.outputs.task_def_arn }} \
      --force-new-deployment

- name: Wait for Stability
  run: |
    aws ecs wait services-stable \
      --cluster aws-debut \
      --services web
  timeout-minutes: 10
```

### 4.5 Post-Deploy Verification

```yaml
- name: Smoke Test
  run: |
    # Health endpoint via CloudFront
    HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
      https://${{ secrets.CDN_DOMAIN }}/api/health)
    if [ "$HTTP_STATUS" != "200" ]; then
      echo "Health check failed: $HTTP_STATUS"
      exit 1
    fi

- name: Critical Route Check
  run: |
    # Verify SSR is working for key routes
    for route in "/" "/career" "/community" "/content"; do
      HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
        "https://${{ secrets.CDN_DOMAIN }}$route")
      if [ "$HTTP_STATUS" != "200" ]; then
        echo "Route $route failed: $HTTP_STATUS"
        exit 1
      fi
    done
```

---

## 5. Rollback Strategy

### 5.1 Automatic Rollback (ECS Circuit Breaker)

| Condition | Action | Recovery Time |
|---|---|---|
| New tasks fail health checks | ECS stops new tasks; reverts to previous task definition | < 5 minutes |
| Deployment timeout (10 min) | Pipeline fails; ECS circuit breaker activates | < 5 minutes |
| Post-deploy smoke test fails | Pipeline triggers manual rollback step | < 3 minutes |

### 5.2 Manual Rollback

```yaml
- name: Manual Rollback
  if: failure()
  run: |
    # Get previous task definition
    PREV_TASK_DEF=$(aws ecs describe-services \
      --cluster aws-debut \
      --services web \
      --query 'services[0].deployments[?status==`ACTIVE`].taskDefinition' \
      --output text)

    # Force rollback to previous version
    aws ecs update-service \
      --cluster aws-debut \
      --service web \
      --task-definition $PREV_TASK_DEF \
      --force-new-deployment

    # Notify
    echo "::error::Deployment failed. Rolled back to $PREV_TASK_DEF"
```

### 5.3 Static Asset Rollback

Static assets do NOT require rollback because:
- Content-hash filenames mean old and new assets coexist in S3
- Rolling back the ECS task means the server references old asset hashes
- CloudFront cache serves the correct version based on the HTML references
- S3 lifecycle (30-day) provides cleanup window

---

## 6. Artifact Storage

| Artifact | Storage | Retention | Purpose |
|---|---|---|---|
| Docker image | ECR (`aws-debut/web`) | 10 most recent tagged images; untagged expired after 7 days | ECS deployment source |
| Static assets | S3 (`aws-debut-web-static-*`) | 30 days (lifecycle rule) | CloudFront origin for JS/CSS/fonts |
| Build logs | GitHub Actions | 90 days (GitHub default) | Audit trail |
| Test coverage reports | GitHub Actions artifacts | 30 days | PR review context |
| SBOM | Attached to ECR image (image manifest) | Same as image | Supply chain security |

### 6.1 ECR Lifecycle Policy

```json
{
  "rules": [
    {
      "rulePriority": 1,
      "description": "Keep 10 most recent tagged images",
      "selection": {
        "tagStatus": "tagged",
        "tagPrefixList": ["latest"],
        "countType": "imageCountMoreThan",
        "countNumber": 10
      },
      "action": { "type": "expire" }
    },
    {
      "rulePriority": 2,
      "description": "Expire untagged after 7 days",
      "selection": {
        "tagStatus": "untagged",
        "countType": "sinceImagePushed",
        "countUnit": "days",
        "countNumber": 7
      },
      "action": { "type": "expire" }
    }
  ]
}
```

---

## 7. Environment Configuration

### 7.1 Single Shared Environment

| Parameter | Source | Injection Method |
|---|---|---|
| `PLATFORM_API_INTERNAL_URL` | ECS task definition environment | Container env var |
| `CDN_DOMAIN` | ECS task definition environment | Container env var |
| `COGNITO_USER_POOL_ID` | AWS Secrets Manager | ECS secrets reference |
| `COGNITO_CLIENT_ID` | AWS Secrets Manager | ECS secrets reference |
| `COGNITO_CLIENT_SECRET` | AWS Secrets Manager | ECS secrets reference |
| `NODE_ENV` | ECS task definition | Container env var (always `production`) |

### 7.2 Build-Time vs Runtime Configuration

| Config Type | Example | Injection Point |
|---|---|---|
| Build-time (baked into bundle) | CDN domain for asset URLs | Docker build arg -> NEXT_PUBLIC_* |
| Runtime (per-request) | API internal URL, secrets | Container environment variables |

Note: Minimizing build-time config reduces the need to rebuild for config changes. Only the CDN domain (which changes extremely rarely) is baked into the client bundle.

---

## 8. Security Gates Summary

| Gate | Stage | Tool | Blocking |
|---|---|---|---|
| Dependency vulnerabilities | PR + Deploy | `pnpm audit` | Critical/High = block |
| Secret detection | PR + Deploy | gitleaks | Any finding = block |
| License compliance | PR + Deploy | license-checker | Copyleft = block |
| Import restrictions | PR + Deploy | ESLint no-restricted-imports | Any violation = block |
| Bundle size limits | PR + Deploy | size-limit | Exceeds threshold = block |
| Type safety | PR + Deploy | tsc --noEmit | Any error = block |
| Coverage threshold | PR + Deploy | Vitest coverage | Below 80% lines / 75% branches = block |
| Accessibility | PR + Deploy | axe-core (Playwright) | Critical/Serious = block |
| XSS regression | PR + Deploy | Playwright injection suite | Any execution = block |
| CWV regression | PR + Deploy | Playwright + web-vitals | Exceeds target by >10% = block |
| Image vulnerability scan | Deploy | ECR native scanning | Critical = block |
| SBOM generation | Deploy | syft (anchore) | Informational (attached to image) |

---

## 9. Pipeline Execution Time Targets

| Stage | Target Duration | Justification |
|---|---|---|
| Install + Cache (warm) | < 30s | pnpm frozen lockfile + turbo cache |
| Lint + Type + Format | < 60s (parallel) | Incremental where possible |
| Unit Tests + Coverage | < 120s | Vitest parallel execution |
| Security Scans | < 30s (parallel) | Lightweight CLI tools |
| Bundle Size Check | < 60s | Requires build; cached where possible |
| Full Build (Docker) | < 180s | Multi-stage with layer caching |
| Integration Tests | < 180s | Playwright with single browser (Chromium) |
| Deploy (push + ECS update) | < 120s | Image push + service update |
| Stability wait | < 300s | ECS rolling update completion |
| **Total PR pipeline** | **< 8 minutes** | Developer feedback loop |
| **Total deploy pipeline** | **< 15 minutes** | End-to-end including deploy verification |

---

## 10. GitHub Actions Runner Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Runner | `ubuntu-latest` (GitHub-hosted) | No self-hosted infrastructure to manage |
| Node.js | 20.x (via setup-node) | Matches ECS runtime |
| pnpm | Latest stable (via corepack) | Package manager |
| Docker | BuildKit (default on ubuntu-latest) | Layer caching for multi-stage builds |
| Concurrency | `group: web-deploy-${{ github.ref }}`, cancel-in-progress: true | Prevent parallel deploys to same target |
