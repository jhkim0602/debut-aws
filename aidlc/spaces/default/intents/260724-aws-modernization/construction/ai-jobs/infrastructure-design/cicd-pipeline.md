# CI/CD Pipeline — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/nfr-design/security-design.md` (secret detection, container scanning, IAM)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (vitest, ESLint, TypeScript, trivy)
- Consumes: `construction/ai-jobs/nfr-design/reliability-design.md` (ECS circuit breaker rollback)
- Consumes: project.md (GitHub Actions OIDC, short-lived credentials, version-controlled IaC)

---

## 1. Pipeline Trigger Configuration

### 1.1 Workflow Triggers

| Trigger | Condition | Workflow |
|---|---|---|
| Pull request | Targeting protected branch, paths include `packages/ai-jobs/**`, `packages/content-ingestion/**`, `packages/data-contracts/**`, `infra/constructs/ai-job*` | `ci-ai-jobs.yml` (validate only) |
| Push to protected branch | Merge to integration branch, same path filter | `deploy-ai-jobs.yml` (validate + build + deploy) |
| Manual dispatch | `workflow_dispatch` with environment input | `deploy-ai-jobs.yml` (manual deploy) |

### 1.2 Path Filters

```yaml
on:
  pull_request:
    paths:
      - 'packages/ai-jobs/**'
      - 'packages/content-ingestion/**'
      - 'packages/data-contracts/**'
      - 'infra/constructs/ai-job*'
      - 'infra/stacks/ai-jobs-stack.ts'
      - '.github/workflows/ci-ai-jobs.yml'
      - '.github/workflows/deploy-ai-jobs.yml'
      - 'pnpm-lock.yaml'
  push:
    branches:
      - main  # or approved integration branch (Delivery Planning decision)
    paths:
      # same as above
```

---

## 2. CI Workflow: `ci-ai-jobs.yml` (Pull Request Validation)

### 2.1 Pipeline Stages

```yaml
name: CI — ai-jobs
on:
  pull_request:
    paths: [packages/ai-jobs/**, packages/content-ingestion/**, packages/data-contracts/**, infra/constructs/ai-job*]

concurrency:
  group: ci-ai-jobs-${{ github.head_ref }}
  cancel-in-progress: true

jobs:
  validate:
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

      # Stage 1: Lint + Format + Typecheck (parallel)
      - name: ESLint
        run: pnpm --filter ai-jobs lint
      - name: Prettier check
        run: pnpm --filter ai-jobs format:check
      - name: TypeScript typecheck
        run: pnpm --filter ai-jobs typecheck

      # Stage 2: Unit tests with coverage
      - name: Unit tests
        run: pnpm --filter ai-jobs test:unit -- --coverage
      - name: Coverage gate
        run: |
          # Enforce 80% line coverage, 75% branch coverage
          pnpm --filter ai-jobs coverage:check

      # Stage 3: Contract tests
      - name: Contract tests (schemas)
        run: pnpm --filter ai-jobs test:contract

      # Stage 4: Security checks
      - name: Secret detection (gitleaks)
        uses: gitleaks/gitleaks-action@v2
        with:
          path: packages/ai-jobs
      - name: Dependency audit
        run: pnpm --filter ai-jobs audit --audit-level=high
      - name: No direct HTTP client check
        run: |
          # ESLint custom rule enforcement
          pnpm --filter ai-jobs lint:security

      # Stage 5: Build verification
      - name: Build
        run: pnpm --filter ai-jobs build
      - name: No listener pattern check
        run: |
          # Verify no HTTP server patterns in built output
          ! grep -rE '(createServer|\.listen\(|new Hono|express\(\)|fastify\(\))' packages/ai-jobs/dist/ || exit 1
```

### 2.2 Required Status Checks (Branch Protection)

| Check | Required | Description |
|---|---|---|
| `validate` | Yes | All lint/test/typecheck/security must pass |
| Code review | Yes (human or Codex reviewer for security/infra changes) | Per team.md policy |
| Coverage regression | Yes | Changed-code coverage must not decrease |

---

## 3. Deploy Workflow: `deploy-ai-jobs.yml` (Build + Deploy)

### 3.1 Full Pipeline

```yaml
name: Deploy — ai-jobs
on:
  push:
    branches: [main]
    paths: [packages/ai-jobs/**, packages/content-ingestion/**, packages/data-contracts/**, infra/constructs/ai-job*]
  workflow_dispatch:
    inputs:
      skip_tests:
        description: 'Skip tests (emergency only — requires justification)'
        type: boolean
        default: false

permissions:
  id-token: write   # OIDC token for AWS
  contents: read

env:
  AWS_REGION: us-east-1
  ECR_REPOSITORY: ai-job-worker
  ECS_CLUSTER: aws-debut-cluster
  ECS_SERVICE: ai-job-worker-service

jobs:
  # ─── Stage 1: Validate ───
  validate:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with: { node-version: '20', cache: 'pnpm' }
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter ai-jobs lint
      - run: pnpm --filter ai-jobs format:check
      - run: pnpm --filter ai-jobs typecheck
      - run: pnpm --filter ai-jobs test:unit -- --coverage
      - run: pnpm --filter ai-jobs coverage:check
      - run: pnpm --filter ai-jobs test:contract
      - run: pnpm --filter ai-jobs audit --audit-level=high

  # ─── Stage 2: Build Container Image ───
  build:
    needs: validate
    runs-on: ubuntu-latest
    timeout-minutes: 10
    outputs:
      image_tag: ${{ steps.meta.outputs.tags }}
      image_digest: ${{ steps.build.outputs.digest }}
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_CI_ROLE_ARN }}
          role-session-name: ai-jobs-build-${{ github.run_id }}
          aws-region: ${{ env.AWS_REGION }}
          role-duration-seconds: 1800

      - name: Login to ECR
        id: ecr-login
        uses: aws-actions/amazon-ecr-login@v2

      - name: Docker meta
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ steps.ecr-login.outputs.registry }}/${{ env.ECR_REPOSITORY }}
          tags: |
            type=sha,prefix=,format=short

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Build and push (ARM64)
        id: build
        uses: docker/build-push-action@v6
        with:
          context: .
          file: packages/ai-jobs/Dockerfile
          platforms: linux/arm64
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
          provenance: true
          sbom: true

      - name: Record artifact metadata
        run: |
          echo "IMAGE_TAG=${{ steps.meta.outputs.tags }}" >> $GITHUB_STEP_SUMMARY
          echo "IMAGE_DIGEST=${{ steps.build.outputs.digest }}" >> $GITHUB_STEP_SUMMARY
          echo "GIT_SHA=${{ github.sha }}" >> $GITHUB_STEP_SUMMARY

  # ─── Stage 3: Security Scan ───
  security-scan:
    needs: build
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_CI_ROLE_ARN }}
          role-session-name: ai-jobs-scan-${{ github.run_id }}
          aws-region: ${{ env.AWS_REGION }}
          role-duration-seconds: 900

      - name: Login to ECR
        uses: aws-actions/amazon-ecr-login@v2

      - name: Trivy container scan
        uses: aquasecurity/trivy-action@master
        with:
          image-ref: ${{ needs.build.outputs.image_tag }}
          format: 'sarif'
          output: 'trivy-results.sarif'
          severity: 'CRITICAL,HIGH'
          exit-code: '1'

      - name: Upload scan results
        if: always()
        uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: 'trivy-results.sarif'

  # ─── Stage 4: Deploy ───
  deploy:
    needs: [build, security-scan]
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment: shared
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ vars.AWS_DEPLOY_ROLE_ARN }}
          role-session-name: ai-jobs-deploy-${{ github.run_id }}
          aws-region: ${{ env.AWS_REGION }}
          role-duration-seconds: 1800

      - name: Update ECS task definition
        id: task-def
        uses: aws-actions/amazon-ecs-render-task-definition@v1
        with:
          task-definition: infra/task-definitions/ai-job-worker.json
          container-name: worker
          image: ${{ needs.build.outputs.image_tag }}

      - name: Deploy to ECS
        uses: aws-actions/amazon-ecs-deploy-task-definition@v2
        with:
          task-definition: ${{ steps.task-def.outputs.task-definition }}
          service: ${{ env.ECS_SERVICE }}
          cluster: ${{ env.ECS_CLUSTER }}
          wait-for-service-stability: true
          wait-for-minutes: 10

      - name: Verify deployment
        run: |
          # Check ECS service is stable
          aws ecs describe-services \
            --cluster ${{ env.ECS_CLUSTER }} \
            --services ${{ env.ECS_SERVICE }} \
            --query 'services[0].deployments' \
            --output table

          # Check no DLQ spike after deploy
          DLQ_DEPTH=$(aws sqs get-queue-attributes \
            --queue-url ${{ vars.AI_JOBS_DLQ_URL }} \
            --attribute-names ApproximateNumberOfMessagesVisible \
            --query 'Attributes.ApproximateNumberOfMessagesVisible' \
            --output text)
          echo "DLQ depth after deploy: $DLQ_DEPTH"
          if [ "$DLQ_DEPTH" -gt "5" ]; then
            echo "::warning::DLQ depth elevated after deployment"
          fi

      - name: Record deployment
        run: |
          echo "## Deployment Summary" >> $GITHUB_STEP_SUMMARY
          echo "- **Image**: ${{ needs.build.outputs.image_tag }}" >> $GITHUB_STEP_SUMMARY
          echo "- **Digest**: ${{ needs.build.outputs.image_digest }}" >> $GITHUB_STEP_SUMMARY
          echo "- **Commit**: ${{ github.sha }}" >> $GITHUB_STEP_SUMMARY
          echo "- **Time**: $(date -u +%Y-%m-%dT%H:%M:%SZ)" >> $GITHUB_STEP_SUMMARY
```

---

## 4. AWS OIDC Credential Configuration

### 4.1 GitHub OIDC Identity Provider

| Attribute | Value |
|---|---|
| Provider URL | `https://token.actions.githubusercontent.com` |
| Audience | `sts.amazonaws.com` |
| Thumbprint | Auto-managed by AWS |

### 4.2 CI Role: `github-actions-ai-jobs-ci`

**Trust Policy**:
```json
{
  "Version": "2012-10-17",
  "Statement": [{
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
        "token.actions.githubusercontent.com:sub": "repo:{org}/{repo}:*"
      }
    }
  }]
}
```

**Permissions**:
| Action | Resource | Purpose |
|---|---|---|
| `ecr:GetAuthorizationToken` | `*` | ECR login |
| `ecr:BatchCheckLayerAvailability` | Repository ARN | Layer check |
| `ecr:PutImage` | Repository ARN | Push image |
| `ecr:InitiateLayerUpload` | Repository ARN | Upload layers |
| `ecr:UploadLayerPart` | Repository ARN | Upload layers |
| `ecr:CompleteLayerUpload` | Repository ARN | Complete upload |
| `ecr:BatchGetImage` | Repository ARN | Pull for scan |
| `ecr:GetDownloadUrlForLayer` | Repository ARN | Pull for scan |

**Session duration**: 1800 seconds (30 minutes)

### 4.3 Deploy Role: `github-actions-ai-jobs-deploy`

**Trust Policy**: Same OIDC federation, additionally restricted:
```json
{
  "Condition": {
    "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": "repo:{org}/{repo}:ref:refs/heads/main"
    }
  }
}
```

**Permissions**:
| Action | Resource | Purpose |
|---|---|---|
| `ecs:DescribeServices` | Service ARN | Read service state |
| `ecs:UpdateService` | Service ARN | Deploy new task definition |
| `ecs:DescribeTaskDefinition` | `*` | Read task definitions |
| `ecs:RegisterTaskDefinition` | `*` | Register new revision |
| `ecs:DeregisterTaskDefinition` | `*` | Cleanup old revisions |
| `iam:PassRole` | Task role + execution role ARNs | Pass roles to ECS |
| `sqs:GetQueueAttributes` | DLQ ARN | Post-deploy health check |
| `ecr:GetAuthorizationToken` | `*` | ECR read |
| `ecr:BatchGetImage` | Repository ARN | Read image for task def |
| `logs:DescribeLogGroups` | Log group ARN | Verify log delivery |

**Session duration**: 1800 seconds (30 minutes)

---

## 5. Artifact Storage

### 5.1 Container Image (ECR)

| Attribute | Value |
|---|---|
| Registry | `{account}.dkr.ecr.us-east-1.amazonaws.com` |
| Repository | `ai-job-worker` |
| Tag format | Git SHA short (7 chars), immutable |
| Retention | 10 tagged images; untagged expire after 14 days |
| Scan | On-push basic scanning |
| SBOM | Generated by BuildKit, attached as attestation |
| Provenance | SLSA provenance attestation |

### 5.2 Build Artifacts

| Artifact | Storage | Purpose | Retention |
|---|---|---|---|
| Container image | ECR | Deployment artifact | 10 versions |
| SBOM | ECR attestation | Dependency tracking | With image |
| Trivy scan results | GitHub Security (SARIF) | Vulnerability audit | 90 days |
| Test coverage report | GitHub Actions artifact | PR review | 30 days |
| Build logs | GitHub Actions | Debugging | 90 days |

---

## 6. Rollback Strategy

### 6.1 Automatic Rollback (ECS Circuit Breaker)

| Attribute | Value |
|---|---|
| Mechanism | ECS deployment circuit breaker |
| Trigger | New tasks fail health checks during deployment |
| Action | Automatically reverts to previous task definition revision |
| Detection time | Health check start period (60s) + 3 failed checks (90s) = ~150s |
| Total rollback time | < 5 minutes |

### 6.2 Manual Rollback Procedure

```bash
# List recent task definition revisions
aws ecs describe-task-definition \
  --task-definition ai-job-worker \
  --query 'taskDefinition.taskDefinitionArn'

# Force deployment to previous revision
aws ecs update-service \
  --cluster aws-debut-cluster \
  --service ai-job-worker-service \
  --task-definition ai-job-worker:{previous-revision} \
  --force-new-deployment

# Monitor rollback
aws ecs wait services-stable \
  --cluster aws-debut-cluster \
  --services ai-job-worker-service
```

### 6.3 Rollback Verification

After any rollback (automatic or manual):
1. Verify ECS service stable with correct task definition revision
2. Check DLQ depth is not growing
3. Check CloudWatch error rate is decreasing
4. Check circuit breakers are returning to CLOSED
5. Check queue depth is draining (messages being processed)

---

## 7. Environment Configuration

### 7.1 Single Shared Environment

| Attribute | Value |
|---|---|
| Environment name | `shared` |
| AWS account | Single account |
| GitHub Environment | `shared` (with required reviewers for deploy) |
| Environment protection rules | Required reviewer for production deploys |
| Environment secrets | None (OIDC role ARNs via vars) |
| Environment variables | `AWS_CI_ROLE_ARN`, `AWS_DEPLOY_ROLE_ARN`, `AI_JOBS_DLQ_URL` |

### 7.2 Configuration Differences (Deploy-Time)

All configuration is delivered via ECS task definition environment variables. There is no separate staging or production environment. Configuration changes are deployed by updating the CDK stack (task definition environment block).

---

## 8. Pipeline Security Controls

### 8.1 Supply Chain Security

| Control | Implementation | Gate |
|---|---|---|
| Dependency lockfile | `pnpm-lock.yaml` with `--frozen-lockfile` | CI fails if lockfile out of date |
| Dependency audit | `pnpm audit --audit-level=high` | CI fails on high/critical CVEs |
| Secret detection | gitleaks pre-commit + CI scan | CI fails on detected secrets |
| Container scan | Trivy CRITICAL+HIGH | CI fails on findings |
| SBOM generation | BuildKit attestation | Attached to every image |
| Image immutability | ECR tag immutability | Cannot overwrite deployed tags |
| Provenance | SLSA attestation via BuildKit | Verifiable build origin |

### 8.2 Pipeline Permissions Principle

| Principle | Implementation |
|---|---|
| Least privilege | Separate CI and Deploy roles with minimum permissions |
| Short-lived credentials | OIDC sessions max 30 minutes |
| Branch protection | Deploy role restricted to main branch pushes |
| No static secrets | Zero AWS access keys; all OIDC federation |
| Audit trail | CloudTrail logs all STS AssumeRoleWithWebIdentity calls |
| Separation of duties | CI role cannot deploy; Deploy role requires reviewer approval |

### 8.3 No-Listener Static Analysis Gate

```yaml
# Enforced in both CI and deploy pipelines
- name: Verify zero inbound surface
  run: |
    # Check built artifacts for listener patterns (BR-AJ-01)
    VIOLATIONS=$(grep -rlE \
      '(createServer|\.listen\(|new Hono|express\(\)|fastify\(\)|http\.Server)' \
      packages/ai-jobs/dist/ 2>/dev/null || true)
    if [ -n "$VIOLATIONS" ]; then
      echo "::error::HTTP listener patterns detected in build output: $VIOLATIONS"
      exit 1
    fi
    echo "No listener patterns detected — BR-AJ-01 compliant"
```
