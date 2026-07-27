# CI/CD Pipeline: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Tech Stack Decisions | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | Python 3.12, ruff, mypy, pytest, bandit, pip-audit, trivy, gitleaks |
| Security Design | `construction/crawler-task/nfr-design/security-design.md` | Container hardening, no secrets in image, ECR scanning |
| Project Rules | `aidlc/spaces/default/memory/project.md` | GitHub Actions OIDC, least-privilege, version-controlled automation |
| Team Rules | `aidlc/spaces/default/memory/team.md` | OIDC credentials, SAST/dependency/SBOM gates, immutable artifacts |

---

## 1. Pipeline Overview

### 1.1 Trigger Configuration

| Trigger | Condition | Pipeline Scope |
|---|---|---|
| Pull Request | `paths: ['packages/crawler-task/**', 'packages/content-ingestion/**']` to protected branch | Lint, type-check, test, security scan (no deploy) |
| Push to protected branch | Merge to main/integration branch (path filter same as PR) | Full pipeline: lint -> test -> build -> scan -> deploy |
| Manual dispatch | `workflow_dispatch` with optional `skip_deploy` input | Full pipeline (for emergency or backfill deploys) |

### 1.2 Pipeline Stages

```
┌─────────────────────────────────────────────────────────────────────┐
│ GitHub Actions Workflow: crawler-task-pipeline.yml                    │
│                                                                     │
│  ┌─────────┐   ┌──────────┐   ┌──────────┐   ┌────────────────┐  │
│  │  Lint   │──>│TypeCheck │──>│  Test    │──>│ Security Scan  │  │
│  │ (ruff)  │   │ (mypy)   │   │ (pytest) │   │ (bandit+audit) │  │
│  └─────────┘   └──────────┘   └──────────┘   └───────┬────────┘  │
│                                                        │           │
│                                              ┌─────────▼────────┐  │
│                                              │  Build & Push    │  │
│                                              │ (Docker + ECR)   │  │
│                                              └─────────┬────────┘  │
│                                                        │           │
│                                              ┌─────────▼────────┐  │
│                                              │  Image Scan      │  │
│                                              │ (Trivy + ECR)    │  │
│                                              └─────────┬────────┘  │
│                                                        │           │
│                                              ┌─────────▼────────┐  │
│                                              │  Deploy          │  │
│                                              │ (Task Def + Sched)│  │
│                                              └──────────────────┘  │
│                                                                     │
│  PR only: stops after Security Scan (no build/deploy)              │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 2. Pipeline Stages Detail

### 2.1 Stage: Lint and Format

| Tool | Version | Configuration | Gate |
|---|---|---|---|
| ruff check | 0.8.x | `ruff.toml` (select: E, F, W, I, S, UP, B, A, C4, SIM) | Exit 1 on any violation |
| ruff format | 0.8.x | `ruff.toml` (line-length: 100) | Exit 1 on format diff |

```yaml
lint:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-python@v5
      with:
        python-version: "3.12"
    - run: pip install ruff==0.8.*
    - run: ruff check packages/crawler-task/ packages/content-ingestion/
    - run: ruff format --check packages/crawler-task/ packages/content-ingestion/
```

### 2.2 Stage: Type Check

| Tool | Version | Configuration | Gate |
|---|---|---|---|
| mypy | 1.13.x | `mypy.ini` (`--strict` mode) | Exit 1 on type error |

```yaml
typecheck:
  runs-on: ubuntu-latest
  needs: [lint]
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-python@v5
      with:
        python-version: "3.12"
    - run: pip install -e packages/crawler-task[dev] -e packages/content-ingestion[dev]
    - run: mypy --strict packages/crawler-task/src packages/content-ingestion/src
```

### 2.3 Stage: Test

| Tool | Version | Configuration | Gate |
|---|---|---|---|
| pytest | 8.3.x | `pytest.ini` (asyncio_mode=auto) | All tests pass |
| pytest-cov | 6.0.x | `--cov-fail-under=80` | 80% line coverage minimum |
| pytest-asyncio | 0.24.x | Async test support | — |
| moto | 5.0.x | AWS service mocking | — |

```yaml
test:
  runs-on: ubuntu-latest
  needs: [typecheck]
  services:
    postgres:
      image: postgres:16
      env:
        POSTGRES_DB: crawler_test
        POSTGRES_USER: test
        POSTGRES_PASSWORD: test
      ports: ["5432:5432"]
      options: --health-cmd pg_isready --health-interval 10s --health-timeout 5s --health-retries 5
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-python@v5
      with:
        python-version: "3.12"
    - run: pip install -e packages/crawler-task[dev] -e packages/content-ingestion[dev]
    - run: |
        pytest packages/crawler-task/tests packages/content-ingestion/tests \
          --cov=packages/crawler-task/src \
          --cov=packages/content-ingestion/src \
          --cov-report=xml \
          --cov-fail-under=80 \
          --junitxml=test-results.xml \
          -v
      env:
        DATABASE_URL: postgresql://test:test@localhost:5432/crawler_test
    - uses: actions/upload-artifact@v4
      with:
        name: coverage-report
        path: coverage.xml
```

### 2.4 Stage: Security Scan

| Tool | Version | Purpose | Gate |
|---|---|---|---|
| bandit | 1.8.x | Python SAST (security-focused) | Critical/High findings block |
| pip-audit | 2.7.x | Dependency vulnerability scan | Critical/High CVEs block |
| gitleaks | 8.21.x | Secret detection in source | Any finding blocks |

```yaml
security-scan:
  runs-on: ubuntu-latest
  needs: [test]
  steps:
    - uses: actions/checkout@v4
      with:
        fetch-depth: 0  # Full history for gitleaks
    - uses: actions/setup-python@v5
      with:
        python-version: "3.12"
    - run: pip install bandit pip-audit
    - name: Bandit SAST
      run: bandit -r packages/crawler-task/src packages/content-ingestion/src -f json -o bandit-results.json --severity-level medium
    - name: Dependency audit
      run: pip-audit --requirement packages/crawler-task/requirements.txt --requirement packages/content-ingestion/requirements.txt --fix --dry-run
    - name: Gitleaks
      uses: gitleaks/gitleaks-action@v2
      env:
        GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

### 2.5 Stage: Build and Push

```yaml
build:
  runs-on: ubuntu-latest
  needs: [security-scan]
  if: github.event_name == 'push' || github.event_name == 'workflow_dispatch'
  permissions:
    id-token: write
    contents: read
  outputs:
    image_tag: ${{ steps.meta.outputs.tags }}
    image_digest: ${{ steps.build.outputs.digest }}
  steps:
    - uses: actions/checkout@v4
    - name: Configure AWS credentials (OIDC)
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/github-actions-crawler-task-deploy
        role-session-name: crawler-task-build-${{ github.run_id }}
        aws-region: us-east-1
        role-duration-seconds: 1800
    - name: Login to ECR
      uses: aws-actions/amazon-ecr-login@v2
    - name: Docker metadata
      id: meta
      uses: docker/metadata-action@v5
      with:
        images: ${{ vars.AWS_ACCOUNT_ID }}.dkr.ecr.us-east-1.amazonaws.com/crawler-task
        tags: |
          type=sha,prefix=v-
          type=raw,value=latest,enable={{is_default_branch}}
    - name: Build and push
      id: build
      uses: docker/build-push-action@v5
      with:
        context: .
        file: packages/crawler-task/Dockerfile
        push: true
        tags: ${{ steps.meta.outputs.tags }}
        labels: ${{ steps.meta.outputs.labels }}
        build-args: |
          GIT_SHA=${{ github.sha }}
          BUILD_DATE=${{ github.event.head_commit.timestamp }}
    - name: Generate SBOM
      run: |
        docker sbom ${{ vars.AWS_ACCOUNT_ID }}.dkr.ecr.us-east-1.amazonaws.com/crawler-task:v-${{ github.sha }} \
          --output sbom.json --format spdx-json
    - uses: actions/upload-artifact@v4
      with:
        name: sbom
        path: sbom.json
```

### 2.6 Stage: Image Scan

```yaml
image-scan:
  runs-on: ubuntu-latest
  needs: [build]
  permissions:
    id-token: write
    contents: read
  steps:
    - name: Configure AWS credentials (OIDC)
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/github-actions-crawler-task-deploy
        role-session-name: crawler-task-scan-${{ github.run_id }}
        aws-region: us-east-1
        role-duration-seconds: 900
    - name: Trivy image scan
      uses: aquasecurity/trivy-action@master
      with:
        image-ref: ${{ vars.AWS_ACCOUNT_ID }}.dkr.ecr.us-east-1.amazonaws.com/crawler-task:v-${{ github.sha }}
        format: sarif
        output: trivy-results.sarif
        severity: CRITICAL,HIGH
        exit-code: 1
    - name: Wait for ECR scan
      run: |
        aws ecr wait image-scan-complete \
          --repository-name crawler-task \
          --image-id imageTag=v-${{ github.sha }}
    - name: Check ECR scan results
      run: |
        FINDINGS=$(aws ecr describe-image-scan-findings \
          --repository-name crawler-task \
          --image-id imageTag=v-${{ github.sha }} \
          --query 'imageScanFindings.findingSeverityCounts.{CRITICAL:CRITICAL,HIGH:HIGH}' \
          --output json)
        CRITICAL=$(echo $FINDINGS | jq -r '.CRITICAL // 0')
        HIGH=$(echo $FINDINGS | jq -r '.HIGH // 0')
        if [ "$CRITICAL" -gt 0 ] || [ "$HIGH" -gt 0 ]; then
          echo "CRITICAL: $CRITICAL, HIGH: $HIGH — blocking deployment"
          exit 1
        fi
```

### 2.7 Stage: Deploy

```yaml
deploy:
  runs-on: ubuntu-latest
  needs: [image-scan]
  if: github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.skip_deploy != 'true')
  permissions:
    id-token: write
    contents: read
  environment: shared
  steps:
    - uses: actions/checkout@v4
    - name: Configure AWS credentials (OIDC)
      uses: aws-actions/configure-aws-credentials@v4
      with:
        role-to-assume: arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/github-actions-crawler-task-deploy
        role-session-name: crawler-task-deploy-${{ github.run_id }}
        aws-region: us-east-1
        role-duration-seconds: 1800
    - name: Register new task definition
      id: task-def
      run: |
        # Update image tag in task definition
        TASK_DEF=$(aws ecs describe-task-definition --task-definition crawler-task --query 'taskDefinition')
        NEW_TASK_DEF=$(echo $TASK_DEF | jq \
          --arg IMAGE "${{ vars.AWS_ACCOUNT_ID }}.dkr.ecr.us-east-1.amazonaws.com/crawler-task:v-${{ github.sha }}" \
          '.containerDefinitions[0].image = $IMAGE | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy)')
        NEW_ARN=$(aws ecs register-task-definition --cli-input-json "$NEW_TASK_DEF" --query 'taskDefinition.taskDefinitionArn' --output text)
        echo "task_definition_arn=$NEW_ARN" >> $GITHUB_OUTPUT
    - name: Update EventBridge Scheduler target
      run: |
        aws scheduler update-schedule \
          --name crawler-task-daily \
          --schedule-expression "cron(0 2 * * ? *)" \
          --flexible-time-window '{"Mode":"OFF"}' \
          --target "{
            \"Arn\": \"arn:aws:ecs:us-east-1:${{ vars.AWS_ACCOUNT_ID }}:cluster/${{ vars.ECS_CLUSTER_NAME }}\",
            \"RoleArn\": \"arn:aws:iam::${{ vars.AWS_ACCOUNT_ID }}:role/crawler-scheduler-role\",
            \"EcsParameters\": {
              \"TaskDefinitionArn\": \"${{ steps.task-def.outputs.task_definition_arn }}\",
              \"TaskCount\": 1,
              \"LaunchType\": \"FARGATE\",
              \"PlatformVersion\": \"LATEST\",
              \"NetworkConfiguration\": {
                \"AwsvpcConfiguration\": {
                  \"Subnets\": ${{ vars.PRIVATE_SUBNET_IDS }},
                  \"SecurityGroups\": [\"${{ vars.CRAWLER_SG_ID }}\"],
                  \"AssignPublicIp\": \"DISABLED\"
                }
              }
            },
            \"RetryPolicy\": {\"MaximumEventAgeInSeconds\": 300, \"MaximumRetryAttempts\": 2}
          }"
    - name: Verify deployment
      run: |
        echo "Task definition registered: ${{ steps.task-def.outputs.task_definition_arn }}"
        echo "Scheduler updated. Next execution at 02:00 UTC."
        echo "Image: crawler-task:v-${{ github.sha }}"
        echo "Digest: ${{ needs.build.outputs.image_digest }}"
```

---

## 3. AWS OIDC Credential Configuration

### 3.1 GitHub OIDC Identity Provider

| Parameter | Value |
|---|---|
| Provider URL | `https://token.actions.githubusercontent.com` |
| Audience | `sts.amazonaws.com` |
| Thumbprint | GitHub Actions OIDC thumbprint (auto-managed) |

### 3.2 Deploy Role: `github-actions-crawler-task-deploy`

Trust policy:
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::${Account}:oidc-provider/token.actions.githubusercontent.com"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
      },
      "StringLike": {
        "token.actions.githubusercontent.com:sub": "repo:${Org}/${Repo}:ref:refs/heads/${ProtectedBranch}"
      }
    }
  }]
}
```

Permissions:
| Statement | Actions | Resource |
|---|---|---|
| ECR | `ecr:GetAuthorizationToken`, `ecr:BatchCheckLayerAvailability`, `ecr:PutImage`, `ecr:InitiateLayerUpload`, `ecr:UploadLayerPart`, `ecr:CompleteLayerUpload`, `ecr:DescribeImageScanFindings`, `ecr:StartImageScan` | `arn:aws:ecr:us-east-1:${Account}:repository/crawler-task` |
| ECS TaskDef | `ecs:RegisterTaskDefinition`, `ecs:DescribeTaskDefinition` | `*` (required by API) |
| Scheduler | `scheduler:UpdateSchedule`, `scheduler:GetSchedule` | `arn:aws:scheduler:us-east-1:${Account}:schedule/default/crawler-task-daily` |
| PassRole | `iam:PassRole` | Task role, execution role, scheduler role ARNs |

### 3.3 Session Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Session duration | 1800s (30 min) | Sufficient for build + push + deploy |
| Session name | `crawler-task-{stage}-{run_id}` | Audit trail in CloudTrail |
| External ID | Not required (OIDC subject condition is sufficient) | — |

---

## 4. Artifact Storage

### 4.1 Container Image (Primary Artifact)

| Parameter | Value |
|---|---|
| Registry | ECR: `${Account}.dkr.ecr.us-east-1.amazonaws.com/crawler-task` |
| Tag format | `v-{git_sha}` (immutable) |
| Additional tags | `latest` (mutable, for default branch only) |
| Retention | Last 10 tagged images; untagged expire after 7 days |
| Scanning | On-push (Basic/Inspector) + Trivy in pipeline |
| SBOM | Generated per build, stored as GitHub Actions artifact |

### 4.2 Build Artifacts (GitHub Actions)

| Artifact | Retention | Purpose |
|---|---|---|
| `coverage-report` (coverage.xml) | 30 days | Coverage tracking and PR reporting |
| `test-results` (junit.xml) | 30 days | Test result visualization |
| `sbom` (sbom.json) | 90 days | Software Bill of Materials |
| `trivy-results` (sarif) | 30 days | Vulnerability scan results |
| `bandit-results` (json) | 30 days | SAST findings |

---

## 5. Rollback Strategy

### 5.1 Rollback Procedure

Since crawler-task is a one-shot task (not a service), rollback is straightforward:

```
┌──────────────────────────────────────────────────────────────────┐
│ Rollback Steps:                                                   │
│                                                                  │
│  1. Identify last-known-good task definition revision            │
│     aws ecs list-task-definitions --family crawler-task          │
│                                                                  │
│  2. Update EventBridge Scheduler target to previous revision     │
│     aws scheduler update-schedule --name crawler-task-daily \    │
│       --target '{"EcsParameters":{"TaskDefinitionArn":"..."}}'   │
│                                                                  │
│  3. (Optional) Trigger manual run to verify                      │
│     aws ecs run-task --task-definition crawler-task:N ...        │
│                                                                  │
│  4. Deregister failed task definition revision                   │
│     aws ecs deregister-task-definition --task-definition ...     │
│                                                                  │
│  Time to rollback: < 5 minutes                                   │
│  No running tasks to drain (one-shot model)                      │
└──────────────────────────────────────────────────────────────────┘
```

### 5.2 Rollback Triggers

| Condition | Detection | Action |
|---|---|---|
| New image crashes on first run | ECS exit code != 0 within first run after deploy | Manual rollback |
| New image performance regression | `RunDuration` > 2x previous P95 | Investigate; rollback if confirmed |
| Security vulnerability in new image | ECR scan or Trivy post-deploy | Immediate rollback; patch forward |
| Enrichment regression | Items failing enrichment at >50% rate | Feature flag: disable enrichment |

### 5.3 Automated Rollback (Future Enhancement)

Not implemented initially. One-shot tasks with daily execution have a natural 24h window to detect and manually rollback before next execution. Automated rollback would require:
- Post-deploy verification run (manual trigger after deploy)
- Success criteria check against previous run metrics
- Automatic scheduler revert on failure

---

## 6. Environment Configuration

### 6.1 Single Shared Environment

| Aspect | Configuration |
|---|---|
| Environment name | `shared` |
| AWS Account | Single account |
| Region | us-east-1 |
| ECS Cluster | Shared cluster (all services) |
| GitHub Environment | `shared` (with protection rules) |

### 6.2 GitHub Environment Protection

| Rule | Value | Purpose |
|---|---|---|
| Required reviewers | 1 (for deploy stage) | Human review gate for production changes |
| Wait timer | 0 min | No artificial delay |
| Deployment branches | Protected branch only | Prevent deploy from feature branches |

### 6.3 GitHub Secrets and Variables

**Secrets** (encrypted):
| Name | Purpose |
|---|---|
| `AWS_ACCOUNT_ID` | (as variable — not truly secret but used in ARNs) |

**Variables** (non-sensitive):
| Name | Value | Purpose |
|---|---|---|
| `AWS_ACCOUNT_ID` | `123456789012` | ARN construction |
| `ECS_CLUSTER_NAME` | `aws-debut-cluster` | ECS cluster reference |
| `PRIVATE_SUBNET_IDS` | `["subnet-xxx","subnet-yyy"]` | Task network config |
| `CRAWLER_SG_ID` | `sg-zzz` | Security group for tasks |

---

## 7. Pipeline Quality Gates Summary

| Gate | Stage | Blocking | Bypass |
|---|---|---|---|
| Lint (ruff) | lint | Yes | None |
| Type check (mypy --strict) | typecheck | Yes | None |
| Unit tests pass | test | Yes | None |
| Coverage >= 80% | test | Yes | None |
| Bandit SAST clean | security-scan | Yes (Critical/High) | None |
| pip-audit clean | security-scan | Yes (Critical/High) | Accepted baseline with owner+expiry |
| Gitleaks clean | security-scan | Yes (any finding) | None |
| Trivy image scan | image-scan | Yes (Critical/High) | Accepted baseline with owner+expiry |
| ECR scan clean | image-scan | Yes (Critical/High) | Accepted baseline with owner+expiry |
| Human review | deploy (environment) | Yes | Emergency bypass (auditable) |

---

## 8. Pipeline Observability

### 8.1 Pipeline Metrics

| Metric | Source | Alert |
|---|---|---|
| Pipeline duration | GitHub Actions | > 15 min (warning) |
| Pipeline failure rate | GitHub Actions | > 2 consecutive failures |
| Deploy frequency | GitHub Actions | Tracking only |
| Lead time for changes | First commit to deploy | Tracking only |

### 8.2 Notifications

| Event | Channel |
|---|---|
| Pipeline failure | Slack #ci-failures |
| Deploy success | Slack #deployments |
| Security finding | Slack #security-alerts |
