# CD Configuration

This document defines the continuous delivery pipeline configuration for the AWS modernization project. It references `construction/ci-pipeline/ci-config.md`, `construction/ci-pipeline/quality-gates.md`, and the deployment-architecture and cicd-pipeline artifacts from the unit infrastructure-design stages.

## Deployment Environment

The project uses a single shared AWS environment per the team.md mandate ("one AWS account, one primary Region/VPC, and one shared execution environment"). There is no dev/staging/production promotion chain.

| Property | Value |
|----------|-------|
| AWS Account | Single shared account (`vars.AWS_ACCOUNT_ID`) |
| Region | `us-east-1` |
| VPC | Single VPC, 2 AZs (`us-east-1a`, `us-east-1b`) |
| Environment tag | `shared` |
| ECS Cluster | `platform-cluster` |

## Deployment Pipeline — Overview

```
CI Pipeline (ci.yml)
  ↓ on push to main + all gates pass
  ↓
build-push-images job
  → ECR: platform-{service}:sha-<sha> + :latest
  ↓
deploy.yml triggered via workflow_run
  ↓ project owner approval (GitHub "shared" environment)
  ↓
deploy-shared job:
  1. Configure AWS OIDC credentials
  2. pnpm install
  3. CDK deploy --all (IaC changes only; no-op if no changes)
  4. ECS update-service for each service → ECS replaces tasks
  5. ECS wait services-stable (10 min timeout)
  ↓
post-deploy-smoke job:
  6. smoke-test.sh --env SHARED_AWS
  ↓ on smoke failure
  → rollback.sh (automatic)
  ↓
record-stable job:
  7. Write last-stable.json to S3 audit bucket
```

Text description of the deployment pipeline (diagram above):
1. CI pipeline runs on every push to `main`. If all gates pass, `build-push-images` pushes Docker images to ECR tagged with the git SHA.
2. `deploy.yml` fires via `workflow_run` when `ci.yml` completes successfully on `main`.
3. The `shared` GitHub environment requires project owner approval before deployment proceeds.
4. CDK deploy applies infrastructure changes (idempotent; no-op if no CDK changes in this push).
5. ECS `update-service --force-new-deployment` replaces running tasks with the new image.
6. `wait services-stable` blocks until ECS confirms all tasks are healthy (10-minute timeout).
7. Smoke tests verify the deployment. Failure triggers automatic rollback via `rollback.sh`.
8. On success, `last-stable.json` is written to S3 recording the stable SHA for future rollbacks.

## Workflow File: deploy.yml

The CD pipeline is implemented in `.github/workflows/deploy.yml`. Key properties:

| Property | Value |
|----------|-------|
| Trigger | `workflow_run` on "CI Pipeline" success, branch `main` |
| Concurrency group | `deploy-shared-env` (no cancel-in-progress — serialised) |
| Environment | `shared` (GitHub environment with project owner required reviewer) |
| AWS auth | OIDC via `aws-actions/configure-aws-credentials@v4` (short-lived credentials) |
| Role | `arn:aws:iam::<account>:role/github-actions-deploy` |
| CDK command | `npx cdk deploy --all --require-approval never --context environment=shared` |
| ECS services updated | `web`, `platform-api`, `interview-runtime`, `ai-job-worker` |
| Wait timeout | 10 minutes (`services-stable` waiter) |
| Rollback trigger | `post-deploy-smoke` failure |
| Rollback script | `scripts/rollback.sh` |
| Stable record | `s3://<account>-platform-deploy-audit/rollback/last-stable.json` |

## Service Deployment Strategies

Derived from `delivery-platform/infrastructure-design/deployment-architecture.md` §3:

| Service | ECS Service Name | Strategy | Rationale |
|---------|-----------------|----------|-----------|
| S1 web (Next.js) | `platform-web` | Rolling update (default ECS) | Stateless; multiple tasks; no collaboration state |
| S2 platform-api | `platform-platform-api` | Stop-before-start (`minHealthy=0`, `maxPercent=100`) | Single task; Yjs collaboration state; no dual-write risk |
| S3 interview-runtime | `platform-interview-runtime` | Rolling update | WebSocket connections gracefully drained; multiple tasks |
| S4 ai-job-worker | `platform-ai-job-worker` | Task definition update | SQS consumer; picks up new task definition at next poll |
| S5 crawler-task | `platform-crawler-task` | Task definition update | EventBridge schedule; new definition used at next invocation |

### S2 Stop-Before-Start Detail

```
minimumHealthyPercent: 0
maximumPercent: 100
```

ECS stops the running task completely before launching the new one. Brief unavailability (~30 seconds) is acceptable at this scale. Zero dual-write risk for Hocuspocus/Yjs state. Monitored via CloudWatch health metric; ALB returns 502 during the transition window, which is observable but tolerable for the single shared environment.

Scale-out to `desiredCount > 1` is gated by the collaboration coordination POC (recorded as a future architecture decision in infrastructure-design artifacts).

## CDK Deployment Scope

CDK deploys the following stacks (from `packages/infra/` CDK app):

| Stack | Contents | Deploy condition |
|-------|----------|-----------------|
| `NetworkStack` | VPC, subnets, IGW, NAT Gateway, security groups | On IaC changes |
| `DataStack` | RDS Aurora PostgreSQL, ElastiCache Redis, S3 buckets | On IaC changes |
| `ComputeStack` | ECS Cluster, Task Definitions, ALB, Target Groups | Always (task def updates) |
| `ObservabilityStack` | CloudWatch dashboards, alarms, SNS topics | On IaC changes |
| `SecurityStack` | WAF rules, KMS keys, Secrets Manager secrets | On IaC changes |

CDK deploy with `--all --require-approval never` runs all stacks. Non-CDK ECS image updates are handled by the `aws ecs update-service` step, not CDK itself.

## Database Migration in Deployment

Drizzle ORM migrations are applied by the `data-contracts` package migration script before ECS services start processing requests.

**Migration step** (added to deploy.yml after CDK deploy, before ECS update-service):
```yaml
- name: Apply database migrations
  run: |
    pnpm --filter @aws-debut/data-contracts migrate
  env:
    DATABASE_URL: ${{ secrets.DATABASE_URL }}
```

Migrations are forward-only and backward-compatible by design (no column drops in the same migration as the data move). Rollback of a failed migration is handled by the schema rollback path in rollback-runbook.md.

## Artifact Traceability

| Artifact | Tag pattern | Registry |
|----------|-------------|----------|
| Docker images | `platform-<service>:sha-<12-char-sha>` | Amazon ECR |
| CDK asset bundle | Embedded in CFN template; `cdk.out/` | S3 CDK staging bucket |
| Stable SHA record | `last-stable.json` | S3 audit bucket |

Every deployed image is traceable to its source commit via the `sha-<sha>` tag. The stable SHA record enables deterministic rollback to the last known-good state.

## Feature Flag Configuration

No feature flag service is currently specified in the NFR or infrastructure design artifacts. AWS AppConfig is available for future use when dark launches or progressive rollouts are required. This section is intentionally omitted from the current scope.

## Pre-deployment Checklist

Before the project owner approves deployment in the `shared` environment:

- [ ] CI pipeline green (all gates in quality-gates.md candidate window pass)
- [ ] Docker images pushed to ECR with correct SHA tag
- [ ] Database migrations tested in isolated validation window (Docker Compose)
- [ ] k6 load tests run in isolated validation window (threshold: p95 < 500ms for core endpoints)
- [ ] Playwright critical-path E2E pass in isolated validation window
- [ ] DAST scan shows no new HIGH/CRITICAL findings against ephemeral test resource
- [ ] Rollback procedure rehearsed in last quarter (or this is first deployment)

## Review

**Verdict**: READY

The deployment pipeline is documented and implemented. The `deploy.yml` workflow covers CDK deploy, ECS update, health verification, automatic rollback, and stable SHA recording. Service deployment strategies are specified per unit per infrastructure-design. Database migration is integrated. Pre-deployment checklist enforces project owner evidence review before shared-environment deployment.
