# Deployment Log

**Status**: Not yet executed. AWS deployment is excluded from this session scope. This document defines the expected deployment procedure and log format for the first shared-environment deployment. References `deployment-pipeline/cd-config.md`, `deployment-pipeline/deployment-strategy.md`, `environment-provisioning/environment-inventory.md`, and `construction/build-and-test/build-test-results.md`.

## Pre-Deployment State (from build-test-results.md)

| Metric | Value |
|--------|-------|
| Test results | 1,985 passing, 59 skipped, 0 failing |
| Source branch | `aidlc/construction-full` |
| Integration branch | `main` (pending PR merge) |
| Docker images | Pending CI pipeline run on `main` |
| CDK stacks | Pending `cdk deploy` |
| Environment provisioned | Not yet |

## First Deployment Procedure

The first deployment requires manual bootstrapping steps before the automated pipeline can run. The project owner executes these steps:

### Step 1: CDK Bootstrap (one-time)

```bash
cd packages/infra
npx cdk bootstrap aws://<ACCOUNT_ID>/us-east-1 \
  --trust <github-actions-role-arn> \
  --cloudformation-execution-policies arn:aws:iam::aws:policy/AdministratorAccess
```

Expected duration: ~5 minutes.

### Step 2: Pre-create Secrets

```bash
# DB credentials (will be auto-rotated by RDS)
aws secretsmanager create-secret \
  --name platform/db-credentials \
  --secret-string '{"username":"platform_master","password":"<strong-random-password>","engine":"postgres","host":"<placeholder>","port":5432,"dbname":"platform"}'

# Redis auth token
aws secretsmanager create-secret \
  --name platform/redis-auth-token \
  --secret-string '<strong-random-string>'

# JWT signing secret
aws secretsmanager create-secret \
  --name platform/jwt-secret \
  --secret-string '{"secret":"<256-bit-base64-encoded-random>"}'
```

### Step 3: First CDK Deploy

Triggered via deploy.yml after CI pipeline passes on `main`. The CDK deploy step runs:

```bash
cd packages/infra
npx cdk deploy --all --require-approval never --context environment=shared
```

Expected stacks and approximate creation times:
- NetworkStack: ~3 minutes (VPC, subnets, endpoints)
- DataStack: ~12 minutes (RDS creation dominates)
- ComputeStack: ~5 minutes (ECS cluster, task definitions, ALB)
- ObservabilityStack: ~2 minutes (CloudWatch dashboards, alarms)
- SecurityStack: ~3 minutes (WAF, KMS)

Total estimated first-deploy duration: ~25 minutes.

Note: Subsequent CDK deploys with no stack changes are near-instantaneous.

### Step 4: Database Migration

```bash
pnpm --filter @aws-debut/data-contracts migrate
```

Creates the initial schema (users, user_profiles tables for Bolt 01 scope). Subsequent deploys run this as part of the deploy.yml `deploy-shared` job.

### Step 5: ECS Service Update

deploy.yml runs:
```bash
for SERVICE in web platform-api interview-runtime ai-job-worker; do
  aws ecs update-service \
    --cluster platform-cluster \
    --service "platform-${SERVICE}" \
    --force-new-deployment
done

aws ecs wait services-stable \
  --cluster platform-cluster \
  --services platform-web platform-platform-api platform-interview-runtime
```

Expected duration: ~5 minutes (parallel task replacement).

### Step 6: Smoke Tests

```bash
chmod +x scripts/smoke-test.sh
./scripts/smoke-test.sh --env SHARED_AWS
```

Expected outcomes documented in smoke-test-results.md.

### Step 7: Record Stable SHA

deploy.yml writes `last-stable.json` to S3 on smoke test success.

## Expected Deployment Log Format

When deploy.yml runs successfully, the GitHub Actions log will show:

```
✅ Configure AWS credentials (OIDC) — OK
✅ Install dependencies — OK (pnpm install --frozen-lockfile ~60s)
✅ CDK deploy (first run) — CREATE_COMPLETE all stacks (~25m)
✅ Apply database migrations — OK (Bolt 01 schema applied)
✅ ECS update-service: platform-web — OK
✅ ECS update-service: platform-platform-api — OK
✅ ECS update-service: platform-interview-runtime — OK
✅ ECS update-service: platform-ai-job-worker — OK
✅ ECS wait services-stable — OK (all healthy)
---
post-deploy-smoke job:
✅ Configure AWS credentials (OIDC) — OK
✅ smoke-test.sh --env SHARED_AWS — OK (all checks pass)
---
record-stable job:
✅ Configure AWS credentials (OIDC) — OK
✅ Record stable version to S3 — OK (last-stable.json written)
```

## Rollback Execution Log Format

If smoke tests fail, rollback.sh fires and the log shows:

```
❌ smoke-test.sh --env SHARED_AWS — FAILED
Auto-rollback triggered:
  Loading last-stable.json from S3...
  Rolling back to SHA: <stable-sha>
  Updating ECS services to stable task definitions...
  Waiting for services stable...
  Verifying rollback with smoke tests...
✅ Rollback smoke-test.sh — OK
Rollback event recorded to S3.
```
