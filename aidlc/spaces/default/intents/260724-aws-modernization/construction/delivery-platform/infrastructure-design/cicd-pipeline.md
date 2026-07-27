# CI/CD Pipeline — delivery-platform

## Upstream Coverage

| Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/delivery-platform/nfr-requirements/tech-stack-decisions.md` §2.3, §2.5 |
| Security Design | `construction/delivery-platform/nfr-design/security-design.md` §2, §4, §5 |
| Security Requirements | `construction/delivery-platform/nfr-requirements/security-requirements.md` |
| Container Build Contract | `construction/delivery-platform/functional-design/domain-entities.md` E-DP-03 |

---

## 1. Pipeline Overview

```
Trigger (push/PR) ─► Stage 1: Install, Lint, Typecheck, Unit Tests
                          │
                          ▼
                     Stage 2: Security Scan
                          │
                          ▼
                     Stage 3: Build and Push (deploy branch only)
                          │
                          ▼
                     Stage 4: Deploy to Shared Environment (requires approval)
                          │
                          ▼
                     Stage 5: Post-Deploy Verification
                          │
                          ▼
                     Stage 6: Record Stable State
```

---

## 2. GitHub Actions Workflow Triggers

### 2.1 CI Workflow (`ci.yml`)

```yaml
name: CI Pipeline
on:
  push:
    branches: [main]  # Protected branch (placeholder until Delivery Planning confirms)
  pull_request:
    branches: [main]
    types: [opened, synchronize, reopened]

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true  # Cancel superseded PR runs
```

### 2.2 Deploy Workflow (`deploy.yml`)

```yaml
name: Deploy to Shared Environment
on:
  workflow_run:
    workflows: [CI Pipeline]
    types: [completed]
    branches: [main]

concurrency:
  group: deploy-shared-env
  cancel-in-progress: false  # Queue deployments, never cancel in-progress
```

### 2.3 Scheduled Security Baseline (`security-baseline.yml`)

```yaml
name: Security Baseline Refresh
on:
  schedule:
    - cron: '0 6 * * *'  # Daily at 06:00 UTC
  workflow_dispatch: {}
```

---

## 3. AWS OIDC Credential Configuration

### 3.1 OIDC Provider (CDK-provisioned)

| Property | Value |
|---|---|
| Provider URL | `https://token.actions.githubusercontent.com` |
| Audience | `sts.amazonaws.com` |
| Thumbprint | GitHub Actions OIDC thumbprint (auto-managed) |

### 3.2 Deploy Role

| Property | Value |
|---|---|
| Role Name | `github-actions-deploy` |
| Trust Condition (sub) | `repo:{org}/{repo}:ref:refs/heads/{protected-branch}` (StringLike) |
| Trust Condition (aud) | `sts.amazonaws.com` (StringEquals) |
| Session Duration | 3600s (1 hour max) |
| Permission Boundary | `deploy-boundary` |

### 3.3 Read-Only Role

| Property | Value |
|---|---|
| Role Name | `github-actions-readonly` |
| Trust Condition (sub) | `repo:{org}/{repo}:*` (StringLike — permits PR workflows) |
| Trust Condition (aud) | `sts.amazonaws.com` (StringEquals) |
| Session Duration | 900s (15 minutes) |
| Permissions | Read-only: `ecr:Describe*`, `ecs:Describe*`, `ssm:GetParameter`, `cloudformation:Describe*` |

### 3.4 GitHub Repository Secrets (Identifiers Only)

| Secret Name | Content | Note |
|---|---|---|
| `AWS_DEPLOY_ROLE_ARN` | IAM role ARN for deploy | Not a cryptographic secret |
| `AWS_READONLY_ROLE_ARN` | IAM role ARN for readonly | Not a cryptographic secret |
| `AWS_ACCOUNT_ID` | AWS account number | Not a cryptographic secret |

No `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` stored anywhere.

---

## 4. Pipeline Stages

### Stage 1: Install, Lint, Typecheck, Unit Tests

**Role**: `github-actions-readonly` (900s session)
**Runner**: `ubuntu-latest`
**Matrix**: Not applicable (monorepo single workspace)

| Step | Command | Gate |
|---|---|---|
| Checkout | `actions/checkout@v4` | — |
| Setup Node | `actions/setup-node@v4` (Node 22) | — |
| Setup pnpm | `pnpm/action-setup@v4` | — |
| Install dependencies | `pnpm install --frozen-lockfile` | Exit 0 (lockfile integrity) |
| Static credential check | `grep -rn 'AWS_ACCESS_KEY_ID\|AWS_SECRET_ACCESS_KEY' .github/` | 0 matches |
| Lint | `pnpm lint` (ESLint across workspace) | Exit 0 |
| Typecheck | `pnpm typecheck` (tsc --noEmit across workspace) | Exit 0 |
| Unit tests | `pnpm test --coverage` | Exit 0; coverage >= 80% per package |
| CDK synth validation | `cd packages/delivery-platform && pnpm cdk synth --quiet` | Exit 0; validates template generation |
| Upload coverage | `actions/upload-artifact@v4` | — |

### Stage 2: Security Scan

**Role**: `github-actions-readonly`
**Depends on**: Stage 1 success

| Step | Command | Gate |
|---|---|---|
| CDK Nag scan | `pnpm cdk synth` (cdk-nag Aspect fires during synth) | 0 Error findings |
| Snyk dependency scan | `snyk test --all-projects --severity-threshold=high` | 0 Critical/High without exemption |
| Trivy filesystem scan | `trivy fs --severity HIGH,CRITICAL --exit-code 1 .` | Exit 0 |
| Hadolint | `hadolint Dockerfile` (for each of 5 Dockerfiles) | 0 DL3*/SC* errors |
| License check | `license-checker --failOn 'GPL;AGPL'` | Exit 0 |
| trufflehog | `trufflehog git file://. --since-commit HEAD~1 --fail` | 0 findings |
| Upload CDK Nag report | `actions/upload-artifact@v4` | — |

### Stage 3: Build and Push

**Role**: `github-actions-deploy` (3600s session)
**Depends on**: Stage 2 success
**Condition**: Only on push to protected branch (not PRs)

| Step | Command | Gate |
|---|---|---|
| Configure AWS credentials | `aws-actions/configure-aws-credentials@v4` with OIDC | Credentials obtained |
| ECR login | `aws ecr get-login-password \| docker login` | Login success |
| Build images (matrix) | `docker build --target production --build-arg VERSION=${{ github.sha }}` | Exit 0 per image |
| Trivy image scan | `trivy image --severity HIGH,CRITICAL --exit-code 1 {image}` | Exit 0 per image |
| SBOM generation | `syft {image} -o cyclonedx-json > sbom-{service}-{sha}.json` | SBOM file exists |
| Tag and push | `docker tag {image}:{sha12} {ecr-uri}:{sha12} && docker push` | Push success |
| Record digests | Capture `imageDigest` output per image | Digest populated |
| Upload SBOMs | `actions/upload-artifact@v4` | — |
| Upload SBOMs to S3 | `aws s3 cp sbom-*.json s3://{audit-bucket}/sbom/` | — |

### Stage 4: Deploy to Shared Environment

**Role**: `github-actions-deploy`
**Depends on**: Stage 3 success
**Environment**: `shared` (requires manual approval via GitHub Environment protection rule)

| Step | Command | Gate |
|---|---|---|
| CDK diff | `pnpm cdk diff --require-approval never` | Outputs changeset for review |
| CDK deploy | `pnpm cdk deploy --all --require-approval never` | CloudFormation stack update success |
| Update ECS services | Force new deployment with new task definition (image digest from Stage 3) | Service stable |
| Wait for stable | `aws ecs wait services-stable --cluster platform-cluster --services ...` | All services reach STEADY_STATE |
| Record deployment event | Write timestamp, SHA, digests to `/platform/deploy-audit` log group | — |

### Stage 5: Post-Deploy Verification

**Role**: `github-actions-deploy`
**Depends on**: Stage 4 success

| Step | Command | Gate |
|---|---|---|
| Health check | `scripts/smoke-test.sh --env shared` | All `/health` endpoints return 200 |
| API smoke | `curl -f https://{alb-dns}/api/health` | HTTP 200 with valid JSON |
| TLS validation | `sslyze --targets {alb-dns}:443 --tlsv1 --tlsv1_1` | No TLS 1.0/1.1 |
| Critical path smoke | Synthetic login flow (Cognito test user) | Token obtained; profile endpoint responds |
| Upload smoke results | `actions/upload-artifact@v4` | — |

**On failure**: Trigger rollback (Stage 6 skipped; rollback script executes instead).

### Stage 6: Record Stable State

**Role**: `github-actions-deploy`
**Depends on**: Stage 5 success

| Step | Command | Gate |
|---|---|---|
| Record stable | Write `last-stable.json` per service to S3 audit bucket | — |
| Notify success | Publish to SNS `platform-deploy-notifications` | — |

`last-stable.json` schema:
```json
{
  "service": "platform-api",
  "taskDefinitionArn": "arn:aws:ecs:...:task-definition/platform-api:42",
  "imageDigest": "sha256:abc123...",
  "gitSha": "a1b2c3d4e5f6",
  "deployTimestamp": "2026-07-28T12:00:00Z",
  "smokeTestResult": "PASS",
  "sbomPath": "s3://audit-bucket/sbom/sbom-platform-api-a1b2c3d4e5f6.json"
}
```

---

## 5. Rollback Strategy

### 5.1 Automatic Rollback (ECS Circuit Breaker)

| Trigger | Action |
|---|---|
| 3 consecutive task start failures during deployment | ECS automatically rolls back to previous task definition |
| Deployment does not reach steady state within 10 minutes | ECS circuit breaker triggers rollback |

### 5.2 Smoke Test Failure Rollback

```bash
#!/bin/bash
# scripts/rollback.sh
# Reads last-stable.json from S3 and updates ECS service to previous task definition

for service in web platform-api interview-runtime ai-job-worker; do
  STABLE=$(aws s3 cp s3://${AUDIT_BUCKET}/stable/last-stable-${service}.json -)
  TASK_DEF=$(echo $STABLE | jq -r '.taskDefinitionArn')
  aws ecs update-service \
    --cluster platform-cluster \
    --service ${service} \
    --task-definition ${TASK_DEF} \
    --force-new-deployment
done

aws ecs wait services-stable --cluster platform-cluster --services web platform-api interview-runtime ai-job-worker
```

### 5.3 Rollback Verification

After rollback completes:
1. Re-run `scripts/smoke-test.sh --env shared`
2. Publish rollback event to SNS critical topic
3. Write rollback record to deploy audit log

---

## 6. Artifact Storage

| Artifact | Storage | Retention | Purpose |
|---|---|---|---|
| Container images | ECR (5 repositories) | Last 10 tagged images; untagged expire 7 days | Deployment, rollback |
| SBOM files | S3 deploy audit bucket + GitHub Actions artifacts | 90 days | Supply chain audit |
| CDK Nag reports | GitHub Actions artifacts | 90 days (GitHub default) | Compliance evidence |
| Coverage reports | GitHub Actions artifacts | 90 days | Quality evidence |
| Smoke test results | GitHub Actions artifacts + deploy audit log | 90 days / 30 days | Deployment verification |
| `last-stable.json` | S3 deploy audit bucket (versioned) | 90 days (lifecycle) | Rollback reference |

---

## 7. Branch and Environment Strategy

The specific Git branch, merge strategy, and PR rules are deferred to Delivery Planning and CI Pipeline approval stages. This pipeline design is parameterized to support:

- The protected branch name is a repository variable (`PROTECTED_BRANCH`), not hardcoded
- Environment protection rules are configured via GitHub Environment settings
- CODEOWNERS file defines review requirements for infrastructure files
- Workflow files themselves are protected by CODEOWNERS

The pipeline structure (stages, gates, rollback) is independent of whether the team adopts trunk-based development, feature branches, or another strategy.

---

## 8. Pipeline Security Controls

| Control | Implementation | Enforcement Point |
|---|---|---|
| No static credentials | `grep` check in Stage 1; OIDC-only credential exchange | Pre-merge + runtime |
| Lockfile integrity | `--frozen-lockfile` in Stage 1 | Pre-merge |
| Dependency vulnerabilities | Snyk + Trivy in Stage 2 | Pre-merge |
| Container vulnerabilities | Trivy image scan in Stage 3 | Pre-push |
| Secret detection | trufflehog in Stage 2 | Pre-merge |
| License compliance | license-checker in Stage 2 | Pre-merge |
| IaC compliance | CDK Nag in Stage 2 | Pre-merge |
| Dockerfile security | Hadolint in Stage 2 | Pre-merge |
| Immutable image tags | ECR tag immutability (Git SHA tags) | Registry-level |
| Deployment approval | GitHub Environment protection rule | Pre-deploy |
| Concurrency safety | `concurrency` group with `cancel-in-progress: false` | Deploy job |
| CODEOWNERS | Infrastructure files require designated reviewer | Pre-merge |
| CI log masking | `::add-mask::` for any secret values read during deploy | Runtime |
| Deploy role boundary | Permission boundary prevents privilege escalation | IAM-level |

---

## 9. Pipeline Performance Targets

| Metric | Target | Measurement |
|---|---|---|
| PR feedback (Stage 1 + 2) | < 8 minutes | GitHub Actions job duration |
| Full pipeline (Stage 1-6) | < 20 minutes | Total workflow duration |
| Image build (per service) | < 3 minutes | Docker build step duration |
| Deploy (CDK + ECS stable) | < 10 minutes | Stage 4 duration |
| Rollback execution | < 5 minutes | Rollback script duration |

---

## 10. Scheduled Workflows

| Workflow | Schedule | Purpose |
|---|---|---|
| `security-baseline.yml` | Daily 06:00 UTC | Refresh vulnerability scan against pinned deps; create GitHub Issue for new findings |
| `stale-image-cleanup.yml` | Weekly Sun 00:00 UTC | Verify ECR lifecycle policy execution; alert on orphaned images |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — CI/CD pipeline covers GitHub Actions with OIDC, 6-stage gated deployment, security scanning, artifact management, and rollback strategy aligned to security design and project constraints.
