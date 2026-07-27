# Deployment Strategy

This document defines the deployment strategy for each service in the AWS modernization project. It is derived from `delivery-platform/infrastructure-design/deployment-architecture.md`, `construction/ci-pipeline/ci-config.md`, and `construction/ci-pipeline/quality-gates.md`.

## Strategy Selection Rationale

The team operates a single shared AWS environment with 2 confirmed contributors. The deployment strategy prioritises:

1. **Correctness over availability** — brief downtime during platform-api deployment is acceptable; incorrect state is not.
2. **Simplicity over sophistication** — rolling updates over blue-green for stateless services; no canary at this team size.
3. **Auditable rollback** — every deployment records a stable SHA and every rollback is logged to S3.
4. **Evidence-gated deployment** — no deployment without project owner review of CI evidence.

## Per-Service Deployment Strategy

### S1 — web (Next.js 15, packages/web-shell)

| Property | Value |
|----------|-------|
| ECS Service | `platform-web` |
| Deployment type | Rolling update |
| minimumHealthyPercent | 50 |
| maximumPercent | 200 |
| Desired count | 1–4 (auto-scaling) |
| Health check | `/health` HTTP 200, 2s timeout, 10s interval, 3 retries |
| Drain timeout | 30 seconds (ALB deregistration) |
| Deployment trigger | ECS `update-service --force-new-deployment` |

**Rationale**: Stateless Next.js SSR. Multiple tasks allow rolling replacement without downtime. 50% minimum healthy means at least one task serves traffic while the replacement starts.

### S2 — platform-api (NestJS 11, packages/platform-api)

| Property | Value |
|----------|-------|
| ECS Service | `platform-platform-api` |
| Deployment type | Stop-before-start |
| minimumHealthyPercent | 0 |
| maximumPercent | 100 |
| Desired count | 1 (fixed) |
| Health check | `/health` HTTP 200, 2s timeout, 10s interval, 3 retries |
| Drain timeout | 60 seconds (active WebSocket connections drain) |
| Deployment trigger | ECS `update-service --force-new-deployment` |

**Rationale**: Single task with Hocuspocus/Yjs collaboration state. Two concurrent tasks would create dual-write conflicts on in-memory Yjs documents. Stop-before-start ensures atomic replacement. The ~30-second downtime window is tolerable for the current scale.

**Downtime mitigation**: ALB returns 502 during the transition. The Next.js web frontend shows a transient error state; browser retry recovers automatically when the new task becomes healthy.

**Scale-out path**: When collaboration coordination is implemented (Redis adapter, room affinity routing, or a separate workspace-server deployable), `minimumHealthyPercent` can be raised to 100 and `desiredCount` increased.

### S3 — interview-runtime (packages/workspace-server, WebSocket/Socket.IO)

| Property | Value |
|----------|-------|
| ECS Service | `platform-interview-runtime` |
| Deployment type | Rolling update |
| minimumHealthyPercent | 50 |
| maximumPercent | 200 |
| Desired count | 1–3 (auto-scaling on active connections) |
| Health check | `/health` HTTP 200, 2s timeout, 10s interval, 3 retries |
| Drain timeout | 120 seconds (long-running interview sessions) |
| Deployment trigger | ECS `update-service --force-new-deployment` |

**Rationale**: WebSocket server for live interview sessions. The longer drain timeout (120s) allows in-progress interview sessions to complete before the task stops. New sessions are routed to the new task; existing sessions continue until drain completes.

### S4 — ai-job-worker (packages/ai-job-worker, SQS consumer)

| Property | Value |
|----------|-------|
| ECS Service | `platform-ai-job-worker` |
| Deployment type | Task definition update (no long-running service) |
| minimumHealthyPercent | 0 |
| maximumPercent | 100 |
| Desired count | 0–3 (scales from SQS queue depth) |
| Health check | N/A (no HTTP endpoint) |
| Rollback effect | Immediate for new polls; in-flight jobs complete on old task definition |
| Deployment trigger | ECS `update-service` (new task def registered) |

**Rationale**: SQS consumer launched per message batch. The new task definition takes effect when ECS schedules the next task. In-flight processing continues on the old definition until completion. Rollback targets the task definition revision, not a running instance.

### S5 — crawler-task (packages/crawler-task, EventBridge scheduled task)

| Property | Value |
|----------|-------|
| ECS Task | Standalone task (not a service) |
| Deployment type | Task definition update |
| Trigger | EventBridge Scheduler |
| Desired count | 0 (one-shot per invocation) |
| Rollback effect | Immediate for next invocation |
| Deployment trigger | CDK updates EventBridge Scheduler target to new task def revision |

**Rationale**: Ephemeral crawl task. The EventBridge Scheduler always launches the current registered task definition. A task definition rollback takes effect at the next scheduled crawl.

## Deployment Approval Gate

Every deployment to the shared environment must pass the GitHub `shared` environment protection. The environment is configured with:

- **Required reviewer**: Project owner
- **Required CI evidence**: CI Pipeline workflow succeeded on the same SHA
- **Branch filter**: `main` only

The project owner verifies before approving:

1. CI pipeline green (all candidate gates)
2. Docker images pushed to ECR for this SHA
3. Pre-deployment validation window evidence (load tests, Playwright E2E, DAST) — when available
4. No open HIGH/CRITICAL security findings without an accepted baseline justification
5. Database migration tested in isolation
6. Rollback procedure rehearsed

## Post-deployment Verification

Implemented in the `post-deploy-smoke` job in `deploy.yml`:

```bash
scripts/smoke-test.sh --env SHARED_AWS
```

Smoke tests verify:
- ALB health check returns HTTP 200 for each service
- Authentication endpoint accepts a synthetic test credential
- Job search endpoint returns a response within 2 seconds
- Portfolio showcase endpoint renders for a test profile

On smoke failure, `rollback.sh` fires automatically.

## Stable Version Management

The `record-stable` job in `deploy.yml` writes `last-stable.json` to S3 after every successful deployment:

```json
{
  "sha": "<12-char-git-sha>",
  "timestamp": "2026-07-28T00:00:00Z",
  "deployer": "<github-actor>"
}
```

This record is the authoritative stable version for manual rollback. The `rollback.yml` workflow reads it to determine the rollback target.

## Environment Promotion

There is no multi-environment promotion chain. The single shared environment receives all deployments directly from `main` after the CI gate and project owner approval. This matches the team.md deployment decision ("one AWS account, one primary Region/VPC, and one shared execution environment").

Future multi-environment promotion (if adopted) would follow: `main` → automated deploy to shared → tagged release → manual approval → production. The CDK IaC parameterizes environment context (`--context environment=<value>`) to support this transition without construct rewrites.
