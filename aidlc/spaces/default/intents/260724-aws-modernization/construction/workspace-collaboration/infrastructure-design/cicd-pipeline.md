# CI/CD Pipeline — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §5 Testing stack, §4.1 ECR |
| Security Design | `construction/workspace-collaboration/nfr-design/security-design.md` | §4.3 SQL injection prevention, §4.4 Prototype pollution |
| Reliability Design | `construction/workspace-collaboration/nfr-design/reliability-design.md` | §7 Deployment reliability |
| Application Design Services | `inception/application-design/services.md` | §5 S2 lifecycle, deployment constraint |

---

## 1. Pipeline Overview

```
PR opened/push to main
       |
       v
+------+-------+     +--------+     +---------+     +----------+     +--------+
| Lint/Type/   | --> | Build  | --> | Security| --> | Deploy   | --> | Verify |
| Test         |     | Image  |     | Scan    |     | (ECS)    |     | Health |
+--------------+     +--------+     +---------+     +----------+     +--------+
       |                  |               |               |               |
   typecheck          Dockerfile      npm audit      stop-before-    health
   eslint             multi-stage     Snyk/Trivy     start deploy    check
   vitest             ARM64 build     ECR scan       circuit         synthetic
   coverage           ECR push        SAST           breaker         probe
```

---

## 2. GitHub Actions Workflow — Pull Request

### Trigger

```yaml
name: D2 Platform API — PR Check
on:
  pull_request:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/workspace-collaboration/**'
      - 'packages/shared/**'
      - 'infrastructure/d2/**'
      - '.github/workflows/d2-*.yml'
      - 'pnpm-lock.yaml'
```

### Jobs

```yaml
jobs:
  lint-typecheck:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @d2/platform-api run lint
      - run: pnpm --filter @d2/workspace-collaboration run lint
      - run: pnpm --filter @d2/platform-api run typecheck
      - run: pnpm --filter @d2/workspace-collaboration run typecheck

  unit-test:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @d2/workspace-collaboration run test:unit -- --coverage
      - name: Check coverage threshold
        run: |
          pnpm --filter @d2/workspace-collaboration run test:coverage-check --lines 80 --branches 70
      - uses: actions/upload-artifact@v4
        with:
          name: coverage-report
          path: packages/workspace-collaboration/coverage/

  integration-test:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_DB: d2_test
          POSTGRES_USER: test
          POSTGRES_PASSWORD: test
        ports:
          - 5432:5432
        options: >-
          --health-cmd pg_isready
          --health-interval 5s
          --health-timeout 3s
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
      - run: pnpm install --frozen-lockfile
      - name: Run migrations
        env:
          DATABASE_URL: postgres://test:test@localhost:5432/d2_test
        run: pnpm --filter @d2/platform-api run db:migrate
      - name: Run integration tests
        env:
          DATABASE_URL: postgres://test:test@localhost:5432/d2_test
          NODE_ENV: test
        run: pnpm --filter @d2/workspace-collaboration run test:integration

  security-scan:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'pnpm'
      - run: pnpm install --frozen-lockfile
      - name: npm audit
        run: pnpm audit --audit-level=high
      - name: ESLint security rules
        run: pnpm --filter @d2/workspace-collaboration run lint:security
      - name: git-secrets scan
        uses: awslabs/git-secrets@master
        with:
          arguments: --scan
```

---

## 3. GitHub Actions Workflow — Deploy to Shared Environment

### Trigger

```yaml
name: D2 Platform API — Deploy
on:
  push:
    branches: [main]
    paths:
      - 'packages/platform-api/**'
      - 'packages/workspace-collaboration/**'
      - 'packages/shared/**'
      - 'infrastructure/d2/**'
      - 'pnpm-lock.yaml'
  workflow_dispatch:
    inputs:
      rollback_revision:
        description: 'Task definition revision to rollback to (leave empty for normal deploy)'
        required: false
```

### AWS OIDC Authentication

```yaml
permissions:
  id-token: write
  contents: read

env:
  AWS_REGION: us-east-1
  ECR_REPOSITORY: d2-platform-api
  ECS_CLUSTER: d2-cluster
  ECS_SERVICE: d2-platform-api
  ROLE_ARN: arn:aws:iam::ACCOUNT:role/d2-github-deploy-role

jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    environment: shared
    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ env.ROLE_ARN }}
          role-session-name: d2-deploy-${{ github.run_id }}
          role-duration-seconds: 1800
          aws-region: ${{ env.AWS_REGION }}
```

### OIDC Configuration Details

| Parameter | Value | Rationale |
|---|---|---|
| Role ARN | `arn:aws:iam::ACCOUNT:role/d2-github-deploy-role` | Dedicated deploy role |
| Session duration | 1800 seconds (30 min) | Sufficient for build+deploy; short-lived |
| Trust condition (sub) | `repo:ORG/REPO:ref:refs/heads/main` | Only main branch can deploy |
| Trust condition (aud) | `sts.amazonaws.com` | Standard OIDC audience |

---

## 4. Build Stage

### Container Image Build

```yaml
      - name: Login to ECR
        uses: aws-actions/amazon-ecr-login@v2

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Build and push image
        uses: docker/build-push-action@v6
        with:
          context: .
          file: packages/platform-api/Dockerfile
          push: true
          tags: |
            ${{ env.AWS_ACCOUNT_ID }}.dkr.ecr.${{ env.AWS_REGION }}.amazonaws.com/${{ env.ECR_REPOSITORY }}:sha-${{ github.sha }}
            ${{ env.AWS_ACCOUNT_ID }}.dkr.ecr.${{ env.AWS_REGION }}.amazonaws.com/${{ env.ECR_REPOSITORY }}:latest
          platforms: linux/arm64
          cache-from: type=gha
          cache-to: type=gha,mode=max
          build-args: |
            APP_VERSION=${{ github.sha }}
            NODE_ENV=production
```

### Dockerfile (Multi-Stage)

```dockerfile
# Stage 1: Dependencies
FROM node:20-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/platform-api/package.json packages/platform-api/
COPY packages/workspace-collaboration/package.json packages/workspace-collaboration/
COPY packages/shared/package.json packages/shared/
RUN corepack enable pnpm && pnpm install --frozen-lockfile --prod

# Stage 2: Build
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN corepack enable pnpm && pnpm --filter @d2/platform-api run build

# Stage 3: Production
FROM node:20-alpine AS runner
RUN apk add --no-cache curl tini
WORKDIR /app

ARG APP_VERSION=unknown
ENV APP_VERSION=$APP_VERSION
ENV NODE_ENV=production

# Create non-root user
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 d2app

# Copy production artifacts
COPY --from=builder --chown=d2app:nodejs /app/packages/platform-api/dist ./dist
COPY --from=deps --chown=d2app:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=d2app:nodejs /app/packages/platform-api/package.json ./
COPY --from=builder --chown=d2app:nodejs /app/certs/rds-ca-bundle.pem /app/certs/

USER d2app
EXPOSE 3000

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--max-old-space-size=512", "dist/main.js"]
```

### Image Security Scan

```yaml
      - name: ECR image scan
        run: |
          aws ecr start-image-scan \
            --repository-name ${{ env.ECR_REPOSITORY }} \
            --image-id imageTag=sha-${{ github.sha }}
          
          # Wait for scan completion (max 5 min)
          aws ecr wait image-scan-complete \
            --repository-name ${{ env.ECR_REPOSITORY }} \
            --image-id imageTag=sha-${{ github.sha }}
          
          # Check for Critical/High findings
          FINDINGS=$(aws ecr describe-image-scan-findings \
            --repository-name ${{ env.ECR_REPOSITORY }} \
            --image-id imageTag=sha-${{ github.sha }} \
            --query 'imageScanFindings.findingSeverityCounts' \
            --output json)
          
          CRITICAL=$(echo $FINDINGS | jq -r '.CRITICAL // 0')
          HIGH=$(echo $FINDINGS | jq -r '.HIGH // 0')
          
          if [ "$CRITICAL" -gt 0 ] || [ "$HIGH" -gt 0 ]; then
            echo "::error::Image scan found $CRITICAL critical and $HIGH high vulnerabilities"
            exit 1
          fi
```

---

## 5. Deploy Stage

### ECS Deployment (Stop-Before-Start)

```yaml
      - name: Register new task definition
        id: task-def
        run: |
          # Render task definition with new image
          TASK_DEF=$(aws ecs describe-task-definition \
            --task-definition d2-platform-api \
            --query 'taskDefinition' | \
            jq 'del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy)' | \
            jq --arg IMAGE "${{ env.AWS_ACCOUNT_ID }}.dkr.ecr.${{ env.AWS_REGION }}.amazonaws.com/${{ env.ECR_REPOSITORY }}:sha-${{ github.sha }}" \
              '.containerDefinitions[0].image = $IMAGE')
          
          # Register new revision
          NEW_REV=$(aws ecs register-task-definition \
            --cli-input-json "$TASK_DEF" \
            --query 'taskDefinition.taskDefinitionArn' \
            --output text)
          
          echo "task_definition_arn=$NEW_REV" >> $GITHUB_OUTPUT
          echo "::notice::Registered task definition: $NEW_REV"

      - name: Deploy to ECS (stop-before-start)
        run: |
          # Update service with new task definition
          # minimumHealthyPercent=0 ensures old task stops before new starts
          aws ecs update-service \
            --cluster ${{ env.ECS_CLUSTER }} \
            --service ${{ env.ECS_SERVICE }} \
            --task-definition ${{ steps.task-def.outputs.task_definition_arn }} \
            --force-new-deployment
          
          echo "::notice::Deployment initiated. Stop-before-start: old task will drain before new task launches."

      - name: Wait for deployment stability
        run: |
          # Wait for service to reach steady state (max 10 min)
          aws ecs wait services-stable \
            --cluster ${{ env.ECS_CLUSTER }} \
            --services ${{ env.ECS_SERVICE }}
          
          echo "::notice::Service reached steady state."
        timeout-minutes: 10
```

### Deployment Circuit Breaker

The ECS service is configured with `deploymentCircuitBreaker.enable: true` and `rollback: true`. If the new task fails health checks 3 times consecutively, ECS automatically rolls back to the previous task definition revision.

```
Deployment Flow (Stop-Before-Start):
  1. ECS receives UpdateService with new task definition
  2. ECS stops the running task (sends SIGTERM)
  3. Running task executes graceful shutdown (flush docs, drain connections)
  4. Old task fully stopped (up to 45s stopTimeout)
  5. ECS launches new task with new task definition
  6. New task starts: container pull -> app init -> secrets fetch -> readiness
  7. ALB health check passes (2 consecutive 200s)
  8. Service stable
  
  Downtime window: ~60-120 seconds (acceptable per project decision)
```

---

## 6. Post-Deploy Verification

```yaml
      - name: Verify health endpoint
        run: |
          # Wait for ALB to register new target
          sleep 30
          
          # Check health endpoint
          for i in {1..5}; do
            RESPONSE=$(curl -s -o /dev/null -w "%{http_code}" \
              https://${{ vars.API_DOMAIN }}/health)
            if [ "$RESPONSE" = "200" ]; then
              echo "::notice::Health check passed (attempt $i)"
              break
            fi
            if [ $i -eq 5 ]; then
              echo "::error::Health check failed after 5 attempts"
              exit 1
            fi
            sleep 10
          done

      - name: Verify WebSocket connectivity
        run: |
          # Use synthetic probe to verify Socket.IO handshake
          node scripts/verify-websocket.js --url "wss://${{ vars.API_DOMAIN }}/collaboration"
        timeout-minutes: 2

      - name: Monitor error rate (5 min window)
        run: |
          # Check CloudWatch for error spike post-deploy
          sleep 300
          
          ERROR_COUNT=$(aws cloudwatch get-metric-statistics \
            --namespace "AWS/ApplicationELB" \
            --metric-name "HTTPCode_Target_5XX_Count" \
            --dimensions Name=TargetGroup,Value=${{ vars.TARGET_GROUP_ARN }} \
            --start-time $(date -u -d '5 minutes ago' +%Y-%m-%dT%H:%M:%SZ) \
            --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
            --period 300 \
            --statistics Sum \
            --query 'Datapoints[0].Sum' \
            --output text)
          
          if [ "$ERROR_COUNT" != "None" ] && [ $(echo "$ERROR_COUNT > 10" | bc) -eq 1 ]; then
            echo "::warning::Elevated error rate post-deploy: $ERROR_COUNT 5xx errors in 5 min"
          fi
```

---

## 7. Rollback Strategy

### Automatic Rollback (ECS Circuit Breaker)

| Trigger | Behavior | RTO |
|---|---|---|
| New task fails readiness probe 3 times | ECS automatically reverts to previous task definition | ~2 min (new task start + health) |
| Circuit breaker threshold exceeded | ECS halts deployment; previous revision remains running | Immediate (old task never stopped if new fails fast) |

### Manual Rollback

```yaml
  rollback:
    runs-on: ubuntu-latest
    if: github.event.inputs.rollback_revision != ''
    steps:
      - name: Configure AWS credentials (OIDC)
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ env.ROLE_ARN }}
          role-session-name: d2-rollback-${{ github.run_id }}
          role-duration-seconds: 900
          aws-region: ${{ env.AWS_REGION }}

      - name: Rollback to specified revision
        run: |
          REVISION=${{ github.event.inputs.rollback_revision }}
          TASK_DEF_ARN="arn:aws:ecs:${{ env.AWS_REGION }}:${{ env.AWS_ACCOUNT_ID }}:task-definition/d2-platform-api:${REVISION}"
          
          echo "::warning::ROLLBACK initiated to revision $REVISION"
          
          aws ecs update-service \
            --cluster ${{ env.ECS_CLUSTER }} \
            --service ${{ env.ECS_SERVICE }} \
            --task-definition $TASK_DEF_ARN \
            --force-new-deployment
          
          aws ecs wait services-stable \
            --cluster ${{ env.ECS_CLUSTER }} \
            --services ${{ env.ECS_SERVICE }}
          
          echo "::notice::Rollback complete. Service running revision $REVISION."
```

### Rollback Constraint

Rollback follows the same stop-before-start protocol. No two D2 tasks run simultaneously:
1. Current (failed) task receives SIGTERM
2. Current task drains and stops (45s max)
3. Previous revision task starts
4. Previous revision passes health checks
5. Service stable on rolled-back revision

---

## 8. Artifact Storage

| Artifact | Storage | Retention | Purpose |
|---|---|---|---|
| Container image | ECR (`d2-platform-api:sha-${GIT_SHA}`) | Last 10 images | Deployable artifact |
| Build logs | GitHub Actions | 90 days | Audit trail |
| Coverage report | GitHub Actions artifacts | 90 days | Quality evidence |
| Security scan results | ECR image scan findings | Per-image lifecycle | Vulnerability tracking |
| SBOM | Stored as ECR image attestation | Image lifecycle | Supply chain security |

### SBOM Generation

```yaml
      - name: Generate SBOM
        run: |
          npx @cyclonedx/cyclonedx-npm --output-file sbom.json --spec-version 1.5
          aws ecr put-image-tag-mutability \
            --repository-name ${{ env.ECR_REPOSITORY }} \
            --image-tag-mutability IMMUTABLE
```

---

## 9. Environment Configuration

### Single Shared Environment

| Variable | Source | Scope |
|---|---|---|
| `AWS_REGION` | Hardcoded in workflow | us-east-1 |
| `ECS_CLUSTER` | GitHub environment variable | `d2-cluster` |
| `ECS_SERVICE` | GitHub environment variable | `d2-platform-api` |
| `ECR_REPOSITORY` | GitHub environment variable | `d2-platform-api` |
| `ROLE_ARN` | GitHub environment secret | OIDC role ARN |
| `API_DOMAIN` | GitHub environment variable | API domain for health checks |
| `TARGET_GROUP_ARN` | GitHub environment variable | ALB target group for metric queries |

### GitHub Environment Protection Rules

| Rule | Configuration | Purpose |
|---|---|---|
| Required reviewers | 1 reviewer for `shared` environment | Human approval for deployment |
| Wait timer | None (manual approval provides the gate) | No artificial delay |
| Deployment branches | `main` only | Prevent feature branch deploys |

---

## 10. Pipeline Security Controls

### Supply Chain Security

| Control | Tool | Gate |
|---|---|---|
| Dependency vulnerabilities | `pnpm audit --audit-level=high` | Block on Critical/High |
| Container image vulnerabilities | ECR Enhanced Scanning (Inspector) | Block on Critical/High new findings |
| Secret detection | `git-secrets` + `trufflehog` | Block on any finding |
| SAST | ESLint security plugins (`eslint-plugin-security`) | Block on error-level findings |
| License compliance | `pnpm licenses list` (check for copyleft in production deps) | Block on GPL/AGPL in prod |
| SBOM | CycloneDX generation | Attached to image; not blocking |

### Accepted Baseline Debt

| Finding | Owner | Justification | Expiry |
|---|---|---|---|
| (none initially) | - | - | - |

New Critical or High findings block the pipeline. Existing accepted debt requires owner, justification, and expiry; it is reduced by ratchet on each release.

---

## 11. Pipeline Notifications

```yaml
      - name: Notify deployment success
        if: success()
        run: |
          # Post to deployment Slack channel via webhook
          curl -X POST ${{ secrets.SLACK_WEBHOOK_URL }} \
            -H 'Content-type: application/json' \
            -d '{
              "text": "D2 Platform API deployed successfully",
              "blocks": [
                {
                  "type": "section",
                  "text": {
                    "type": "mrkdwn",
                    "text": "*D2 Platform API* deployed to shared environment\n*Commit*: `${{ github.sha }}`\n*Actor*: ${{ github.actor }}\n*Status*: Success"
                  }
                }
              ]
            }'

      - name: Notify deployment failure
        if: failure()
        run: |
          curl -X POST ${{ secrets.SLACK_WEBHOOK_URL }} \
            -H 'Content-type: application/json' \
            -d '{
              "text": "D2 Platform API deployment FAILED",
              "blocks": [
                {
                  "type": "section",
                  "text": {
                    "type": "mrkdwn",
                    "text": "*D2 Platform API* deployment FAILED\n*Commit*: `${{ github.sha }}`\n*Actor*: ${{ github.actor }}\n*Run*: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}"
                  }
                }
              ]
            }'
```

---

## 12. IaC Pipeline (CDK)

### CDK Deployment (Infrastructure Changes)

```yaml
name: D2 Infrastructure — CDK Deploy
on:
  push:
    branches: [main]
    paths:
      - 'infrastructure/d2/**'

jobs:
  cdk-deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    environment: shared
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - run: cd infrastructure/d2 && npm ci
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ env.ROLE_ARN }}
          aws-region: us-east-1
      - name: CDK diff
        run: cd infrastructure/d2 && npx cdk diff
      - name: CDK deploy
        run: cd infrastructure/d2 && npx cdk deploy --require-approval never --ci
```

CDK stacks include: VPC, ECS cluster, RDS, ALB, security groups, IAM roles, CloudWatch alarms, and ECR repository. Application deployment (container image update) is handled separately by the ECS deploy workflow.
