# CI/CD Pipeline -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Deployment Architecture | `construction/portfolio-publishing/infrastructure-design/deployment-architecture.md` |
| Security Design | `construction/portfolio-publishing/nfr-design/security-design.md` |

---

## 1. Pipeline Architecture Overview

```
PR Push/Merge                     GitHub Actions
     |
     v
+----+----+     +----------+     +----------+     +----------+     +----------+
|  Lint   | --> |   Test   | --> |  Build   | --> | Security | --> |  Deploy  |
| Typecheck|    | Coverage |     | Image    |     |  Scan    |     |  ECS     |
+----------+    +----------+     +----------+     +----------+     +----------+
     |               |                |                |                |
     v               v                v                v                v
  ESLint         Vitest           Docker           npm audit        ECS Service
  Prettier       80% gate         ARM64            gitleaks         Update
  tsc            Integration      ECR push         cdk-nag          Health check
                                                   SBOM             Rollback
```

---

## 2. GitHub Actions Workflow Triggers

| Trigger | Branch | Jobs Run | Purpose |
|---|---|---|---|
| Pull Request (opened/synchronize) | Any -> `main` | lint, test, build, security-scan | PR validation gate |
| Push (merge) | `main` | lint, test, build, security-scan, deploy | Production deployment |
| Manual dispatch | `main` | All + optional rollback | Emergency deploy/rollback |

```yaml
name: Platform API - CI/CD

on:
  pull_request:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/shared/**'
      - 'infra/platform-api/**'
      - '.github/workflows/platform-api.yml'
  push:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/shared/**'
      - 'infra/platform-api/**'
  workflow_dispatch:
    inputs:
      action:
        description: 'Deploy action'
        required: true
        default: 'deploy'
        type: choice
        options: [deploy, rollback]
      rollback_version:
        description: 'Image tag to rollback to (only for rollback action)'
        required: false
        type: string
```

---

## 3. AWS OIDC Credential Configuration

### 3.1 Trust Relationship

```yaml
# GitHub Actions OIDC provider in AWS
# IAM Role: github-actions-platform-deploy

env:
  AWS_REGION: us-east-1
  AWS_ROLE_ARN: arn:aws:iam::${{ secrets.AWS_ACCOUNT_ID }}:role/github-actions-platform-deploy
  ROLE_SESSION_DURATION: 1800  # 30 minutes max

jobs:
  deploy:
    permissions:
      id-token: write    # Required for OIDC
      contents: read     # Required for checkout
    steps:
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ env.AWS_ROLE_ARN }}
          aws-region: ${{ env.AWS_REGION }}
          role-session-name: gh-${{ github.run_id }}
          role-duration-seconds: ${{ env.ROLE_SESSION_DURATION }}
```

### 3.2 IAM Role Permissions (Least-Privilege)

```typescript
const deployRole = new iam.Role(this, 'GitHubActionsDeployRole', {
  roleName: 'github-actions-platform-deploy',
  assumedBy: new iam.FederatedPrincipal(
    `arn:aws:iam::${account}:oidc-provider/token.actions.githubusercontent.com`,
    {
      StringEquals: {
        'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
      },
      StringLike: {
        'token.actions.githubusercontent.com:sub': 'repo:org/aws-debut:ref:refs/heads/main',
      },
    },
    'sts:AssumeRoleWithWebIdentity',
  ),
  maxSessionDuration: Duration.hours(1),
});

// ECR: Push images
deployRole.addToPolicy(new iam.PolicyStatement({
  actions: [
    'ecr:GetAuthorizationToken',
    'ecr:BatchCheckLayerAvailability',
    'ecr:InitiateLayerUpload',
    'ecr:UploadLayerPart',
    'ecr:CompleteLayerUpload',
    'ecr:PutImage',
  ],
  resources: [ecrRepo.repositoryArn],
}));

// ECS: Update service
deployRole.addToPolicy(new iam.PolicyStatement({
  actions: [
    'ecs:UpdateService',
    'ecs:DescribeServices',
    'ecs:DescribeTaskDefinition',
    'ecs:RegisterTaskDefinition',
    'ecs:DeregisterTaskDefinition',
  ],
  resources: ['*'], // Scoped by condition below
  conditions: {
    ArnLike: {
      'ecs:cluster': `arn:aws:ecs:us-east-1:${account}:cluster/platform-*`,
    },
  },
}));

// IAM: Pass role to ECS
deployRole.addToPolicy(new iam.PolicyStatement({
  actions: ['iam:PassRole'],
  resources: [taskRole.roleArn, executionRole.roleArn],
}));

// CloudFormation/CDK: Stack operations (if using CDK deploy)
deployRole.addToPolicy(new iam.PolicyStatement({
  actions: ['cloudformation:*'],
  resources: [`arn:aws:cloudformation:us-east-1:${account}:stack/PlatformApi*/*`],
}));
```

---

## 4. Pipeline Stages

### 4.1 Stage 1: Lint and Type Check

```yaml
lint-and-typecheck:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4

    - uses: actions/setup-node@v4
      with:
        node-version: '22'
        cache: 'pnpm'

    - name: Install dependencies
      run: pnpm install --frozen-lockfile

    - name: ESLint
      run: pnpm --filter platform-api lint

    - name: Prettier check
      run: pnpm --filter platform-api format:check

    - name: TypeScript type check
      run: pnpm --filter platform-api typecheck
```

**Failure behavior**: Block PR merge; block deployment.

### 4.2 Stage 2: Test and Coverage

```yaml
test:
  runs-on: ubuntu-latest
  services:
    postgres:
      image: postgres:16
      env:
        POSTGRES_DB: test
        POSTGRES_USER: test
        POSTGRES_PASSWORD: test
      ports: ['5432:5432']
      options: >-
        --health-cmd "pg_isready"
        --health-interval 10s
        --health-timeout 5s
        --health-retries 5

  steps:
    - uses: actions/checkout@v4

    - uses: actions/setup-node@v4
      with:
        node-version: '22'
        cache: 'pnpm'

    - name: Install dependencies
      run: pnpm install --frozen-lockfile

    - name: Run unit tests with coverage
      run: pnpm --filter platform-api test:coverage
      env:
        DATABASE_URL: postgresql://test:test@localhost:5432/test

    - name: Check coverage threshold (80% line)
      run: |
        pnpm --filter platform-api coverage:check --lines 80

    - name: Run integration tests
      run: pnpm --filter platform-api test:integration
      env:
        DATABASE_URL: postgresql://test:test@localhost:5432/test

    - name: Upload coverage report
      uses: actions/upload-artifact@v4
      with:
        name: coverage-report
        path: packages/platform-api/coverage/
```

**Coverage gates**:
- Line coverage >= 80% per module (hard fail)
- Changed-code coverage must not regress (warning, block on > 5% drop)

### 4.3 Stage 3: Build Container Image

```yaml
build:
  needs: [lint-and-typecheck, test]
  runs-on: ubuntu-latest
  outputs:
    image_tag: ${{ steps.meta.outputs.tags }}
    image_digest: ${{ steps.build.outputs.digest }}

  steps:
    - uses: actions/checkout@v4

    - name: Configure AWS credentials (OIDC)
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: ${{ env.AWS_ROLE_ARN }}
        aws-region: ${{ env.AWS_REGION }}

    - name: Login to ECR
      uses: aws-actions/amazon-ecr-login@v2

    - name: Docker meta
      id: meta
      uses: docker/metadata-action@v5
      with:
        images: ${{ secrets.AWS_ACCOUNT_ID }}.dkr.ecr.us-east-1.amazonaws.com/platform-api
        tags: |
          type=sha,prefix=
          type=raw,value=latest,enable=${{ github.ref == 'refs/heads/main' }}

    - name: Set up Docker Buildx
      uses: docker/setup-buildx-action@v3

    - name: Build and push (ARM64)
      id: build
      uses: docker/build-push-action@v5
      with:
        context: .
        file: packages/platform-api/Dockerfile
        platforms: linux/arm64
        push: ${{ github.event_name == 'push' && github.ref == 'refs/heads/main' }}
        tags: ${{ steps.meta.outputs.tags }}
        labels: ${{ steps.meta.outputs.labels }}
        cache-from: type=gha
        cache-to: type=gha,mode=max
        build-args: |
          NODE_VERSION=22
          GIT_SHA=${{ github.sha }}

    - name: Generate SBOM
      run: |
        docker sbom ${{ steps.meta.outputs.tags }} --format spdx-json > sbom.json

    - name: Upload SBOM
      uses: actions/upload-artifact@v4
      with:
        name: sbom
        path: sbom.json
```

**Artifact**: ARM64 container image pushed to ECR with SHA-based tag and SBOM.

### 4.4 Stage 4: Security Scan

```yaml
security-scan:
  needs: [build]
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4

    - name: npm audit (dependency vulnerabilities)
      run: |
        cd packages/platform-api
        npm audit --audit-level=high
      continue-on-error: false

    - name: Gitleaks (secret detection)
      uses: gitleaks/gitleaks-action@v2
      env:
        GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}

    - name: ESLint Security Plugin
      run: pnpm --filter platform-api lint:security

    - name: CDK Nag (IaC security)
      run: |
        cd infra/platform-api
        npx cdk synth --context nag=true
      env:
        CDK_DEFAULT_ACCOUNT: ${{ secrets.AWS_ACCOUNT_ID }}
        CDK_DEFAULT_REGION: us-east-1

    - name: ECR Image Scan
      if: github.event_name == 'push' && github.ref == 'refs/heads/main'
      run: |
        aws ecr start-image-scan \
          --repository-name platform-api \
          --image-id imageTag=${{ needs.build.outputs.image_tag }}
        aws ecr wait image-scan-complete \
          --repository-name platform-api \
          --image-id imageTag=${{ needs.build.outputs.image_tag }}
        FINDINGS=$(aws ecr describe-image-scan-findings \
          --repository-name platform-api \
          --image-id imageTag=${{ needs.build.outputs.image_tag }} \
          --query 'imageScanFindings.findingSeverityCounts')
        echo "Scan findings: $FINDINGS"
        # Fail on CRITICAL or HIGH
        CRITICAL=$(echo $FINDINGS | jq -r '.CRITICAL // 0')
        HIGH=$(echo $FINDINGS | jq -r '.HIGH // 0')
        if [ "$CRITICAL" -gt 0 ] || [ "$HIGH" -gt 0 ]; then
          echo "::error::Critical/High vulnerabilities found"
          exit 1
        fi
```

**Blocking findings**:
- `npm audit` Critical or High -> block
- `gitleaks` any finding -> block
- `cdk-nag` errors -> block
- ECR scan Critical or High -> block

### 4.5 Stage 5: Deploy to Shared Environment

```yaml
deploy:
  needs: [build, security-scan]
  if: github.event_name == 'push' && github.ref == 'refs/heads/main'
  runs-on: ubuntu-latest
  environment:
    name: shared
    url: https://${{ vars.CDN_DOMAIN }}
  concurrency:
    group: deploy-platform-api
    cancel-in-progress: false   # Never cancel an in-progress deploy

  steps:
    - uses: actions/checkout@v4

    - name: Configure AWS credentials (OIDC)
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: ${{ env.AWS_ROLE_ARN }}
        aws-region: ${{ env.AWS_REGION }}

    - name: Deploy ECS service update
      run: |
        # Register new task definition with updated image
        NEW_TASK_DEF=$(aws ecs describe-task-definition \
          --task-definition platform-api \
          --query 'taskDefinition' | \
          jq --arg IMAGE "${{ needs.build.outputs.image_tag }}" \
          '.containerDefinitions[0].image = $IMAGE | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy)')

        TASK_DEF_ARN=$(aws ecs register-task-definition \
          --cli-input-json "$NEW_TASK_DEF" \
          --query 'taskDefinition.taskDefinitionArn' --output text)

        # Update service
        aws ecs update-service \
          --cluster platform-cluster \
          --service platform-api \
          --task-definition "$TASK_DEF_ARN" \
          --force-new-deployment

    - name: Wait for deployment stability
      run: |
        aws ecs wait services-stable \
          --cluster platform-cluster \
          --services platform-api
      timeout-minutes: 10

    - name: Post-deployment health check
      run: |
        # Wait for new tasks to be healthy
        sleep 30
        HEALTH_URL="https://${{ vars.CDN_DOMAIN }}/health/ready"
        for i in {1..5}; do
          STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$HEALTH_URL" -H "X-Origin-Verify: ${{ secrets.ORIGIN_VERIFY }}")
          if [ "$STATUS" = "200" ]; then
            echo "Health check passed"
            exit 0
          fi
          echo "Attempt $i: status=$STATUS, retrying..."
          sleep 10
        done
        echo "::error::Post-deployment health check failed"
        exit 1

    - name: Record deployment
      if: success()
      run: |
        echo "Deployed image: ${{ needs.build.outputs.image_tag }}"
        echo "Image digest: ${{ needs.build.outputs.image_digest }}"
        echo "Commit: ${{ github.sha }}"
        echo "Deployed at: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
```

---

## 5. Rollback Strategy

### 5.1 Automatic Rollback (ECS Circuit Breaker)

ECS deployment circuit breaker is enabled. If new tasks fail health checks during deployment, ECS automatically rolls back to the previous task definition.

```typescript
// CDK configuration (in deployment-architecture.md)
circuitBreaker: { rollback: true }
```

### 5.2 Manual Rollback (Workflow Dispatch)

```yaml
rollback:
  if: github.event.inputs.action == 'rollback'
  runs-on: ubuntu-latest
  steps:
    - name: Configure AWS credentials (OIDC)
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: ${{ env.AWS_ROLE_ARN }}
        aws-region: ${{ env.AWS_REGION }}

    - name: Rollback to previous version
      run: |
        TARGET_TAG="${{ github.event.inputs.rollback_version }}"
        if [ -z "$TARGET_TAG" ]; then
          # Find previous stable task definition
          CURRENT=$(aws ecs describe-services \
            --cluster platform-cluster \
            --services platform-api \
            --query 'services[0].taskDefinition' --output text)
          CURRENT_REV=$(echo $CURRENT | grep -oP ':\K\d+$')
          PREV_REV=$((CURRENT_REV - 1))
          TARGET="platform-api:$PREV_REV"
        else
          TARGET="platform-api:$TARGET_TAG"
        fi

        aws ecs update-service \
          --cluster platform-cluster \
          --service platform-api \
          --task-definition "$TARGET" \
          --force-new-deployment

        aws ecs wait services-stable \
          --cluster platform-cluster \
          --services platform-api
      timeout-minutes: 10
```

### 5.3 Rollback Decision Matrix

| Signal | Threshold | Action |
|---|---|---|
| Health check failure during deploy | ECS circuit breaker threshold | Automatic rollback |
| Post-deploy health check fails | 5 consecutive failures | Automatic rollback (workflow step) |
| Error rate spike after deploy | 5xx > 5% within 5 min of deploy | Manual rollback via workflow dispatch |
| Critical alarm fires | Any P1 alarm within 15 min of deploy | Manual rollback decision by on-call |

---

## 6. Artifact Storage

| Artifact | Storage | Retention | Purpose |
|---|---|---|---|
| Container images | ECR (`platform-api` repository) | 30 days (lifecycle policy, keep last 10 tagged) | Deployment + rollback |
| SBOM | S3 (`${stack}-cicd-artifacts/sbom/`) | 90 days | Compliance and audit |
| Coverage reports | GitHub Actions artifact | 30 days | PR review |
| CDK synth output | GitHub Actions artifact | 7 days | Deploy audit |
| Build logs | GitHub Actions | 90 days | Troubleshooting |

### ECR Lifecycle Policy

```typescript
const ecrRepo = new ecr.Repository(this, 'PlatformApiRepo', {
  repositoryName: 'platform-api',
  imageScanOnPush: true,
  lifecycleRules: [
    {
      description: 'Keep last 10 tagged images',
      tagStatus: ecr.TagStatus.TAGGED,
      tagPrefixList: ['latest'],
      maxImageCount: 10,
    },
    {
      description: 'Remove untagged after 7 days',
      tagStatus: ecr.TagStatus.UNTAGGED,
      maxImageAge: Duration.days(7),
    },
  ],
});
```

---

## 7. Environment Configuration

### 7.1 Single Shared Environment

| Parameter | Value | Source |
|---|---|---|
| Environment name | `shared` | GitHub Environment |
| Required reviewers | None (CI gates sufficient) | GitHub Environment settings |
| Deployment protection | Concurrency lock (no cancel) | Workflow `concurrency` key |
| Secrets | AWS_ACCOUNT_ID, ORIGIN_VERIFY | GitHub Environment secrets |
| Variables | CDN_DOMAIN, CLUSTER_NAME | GitHub Environment variables |

### 7.2 Environment Separation Strategy

Per project constraints, there is one shared execution environment. Isolation is achieved via:
- **IaC parameterization**: CDK constructs accept environment identifier; future account separation requires only changing the deployment target.
- **Resource tagging**: `Environment: shared` on all resources.
- **Namespace isolation**: CloudWatch namespace `PortfolioPublishing`, log group `/ecs/platform-api`.
- **Pre-deployment validation**: Integration tests run in CI against ephemeral resources (Testcontainers) before deploy.

---

## 8. Pipeline Quality Gates Summary

| Gate | Stage | Blocking | Rationale |
|---|---|---|---|
| ESLint clean | Lint | Yes | Code quality baseline |
| Prettier formatted | Lint | Yes | Consistent code style |
| TypeScript no errors | Lint | Yes | Type safety |
| Unit tests pass | Test | Yes | Functional correctness |
| Coverage >= 80% | Test | Yes | Test adequacy |
| Integration tests pass | Test | Yes | Component interaction correctness |
| `npm audit` clean (Critical/High) | Security | Yes | Known vulnerability prevention |
| `gitleaks` clean | Security | Yes | Secret exposure prevention |
| `cdk-nag` clean | Security | Yes | IaC security policy |
| ECR scan clean (Critical/High) | Security | Yes | Container vulnerability prevention |
| Health check post-deploy | Deploy | Yes (triggers rollback) | Service health verification |

---

## 9. Pipeline Notifications

| Event | Channel | Recipients |
|---|---|---|
| PR checks failed | GitHub PR status | PR author |
| Deploy started | Slack (`#deployments`) | Team |
| Deploy succeeded | Slack (`#deployments`) | Team |
| Deploy failed / rollback | Slack (`#deployments`) + PagerDuty | Team + on-call |
| Security scan findings | GitHub PR comment + Slack (`#security`) | PR author + security |
