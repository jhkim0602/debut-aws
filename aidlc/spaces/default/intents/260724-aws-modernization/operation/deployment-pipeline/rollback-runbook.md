# Rollback Runbook

This document defines the rollback procedures for the AWS modernization project. It covers automated rollback triggered by smoke test failure, manual rollback for post-deployment issues, and database rollback. References `deployment-strategy.md` for per-service rollback semantics and `cd-config.md` for the deployment pipeline configuration.

## Rollback Triggers

| Trigger | Automation | RTO Target |
|---------|-----------|-----------|
| Smoke test failure post-deployment | Automatic (`rollback.sh` in post-deploy-smoke job) | < 5 minutes |
| P1 production issue detected by oncall | Manual (`rollback.yml` workflow dispatch) | < 15 minutes |
| ECS health check failure during deployment | ECS circuit breaker (if enabled) | < 5 minutes |
| Data integrity or migration failure | Manual — database-specific procedure | < 30 minutes |

## Automated Rollback (Smoke Test Failure)

The `post-deploy-smoke` job in `deploy.yml` runs `scripts/smoke-test.sh --env SHARED_AWS` after every deployment. On failure:

1. `rollback.sh` executes automatically (triggered by `if: failure()` condition).
2. Rollback script loads `last-stable.json` from S3.
3. ECS services are updated to the stable image SHA.
4. Rollback verification runs smoke tests again.
5. Failure of rollback verification pages oncall.

The `record-stable.json` is written **after** a successful smoke pass, so the stable SHA always points to the last known-good deployment.

## Manual Rollback Procedure

### Trigger

Navigate to the GitHub repository → Actions → Rollback workflow → Run workflow.

Required input: `reason` — a one-sentence description of why rollback is being triggered (e.g., "p95 latency spike on job search endpoint post-deploy").

### Steps (automated via rollback.yml)

1. **Load stable SHA** — S3 fetch of `last-stable.json`:
   ```bash
   aws s3 cp "s3://<account>-platform-deploy-audit/rollback/last-stable.json" last-stable.json
   STABLE_SHA=$(jq -r .sha last-stable.json)
   ```

2. **Execute rollback** — `scripts/rollback.sh`:
   ```bash
   # For each ECS service:
   aws ecs update-service \
     --cluster platform-cluster \
     --service "platform-${SERVICE}" \
     --task-definition "${SERVICE}-task-def:STABLE_REVISION" \
     --force-new-deployment
   
   aws ecs wait services-stable \
     --cluster platform-cluster \
     --services platform-web platform-platform-api platform-interview-runtime
   ```

3. **Verify rollback** — smoke tests run against the shared environment.

4. **Record rollback event** — written to S3 audit bucket:
   ```json
   {
     "rolled_back_at": "<iso-timestamp>",
     "rolled_back_to": "<stable-sha>",
     "reason": "<input.reason>",
     "triggered_by": "<github-actor>"
   }
   ```

### S2 platform-api Rollback Special Case

S2 uses stop-before-start. Rollback follows the same pattern (update-service with stable task definition revision) but involves a brief downtime window (~30 seconds) while the stable task starts. This is identical to a forward deployment. ALB temporarily returns 502; clients retry automatically.

### S4 ai-job-worker Rollback

The ai-job-worker is not a long-running ECS service. Rollback registers the stable task definition revision as the active revision. In-flight SQS messages currently being processed by the new task definition will complete on the new revision (they cannot be interrupted). The next polled batch will use the stable revision.

If the new task definition causes message processing errors that push messages to the dead-letter queue, those messages can be redriven after rollback using the SQS DLQ redrive feature.

### S5 crawler-task Rollback

Update the EventBridge Scheduler target to the stable task definition revision via CDK deploy or direct AWS console update. The next scheduled crawl will use the stable revision.

## Database Migration Rollback

### Design Constraint

Drizzle ORM migrations are forward-only. Migrations that add columns or tables are always backward-compatible (old code runs fine against a schema with new columns it ignores). Rollback of the application code is possible without rolling back the schema in these cases.

### Schema Rollback Triggers

Schema rollback is required only when:
- A migration removed or renamed a column that the rolled-back code still reads.
- A migration changed a constraint that makes existing data invalid under the rolled-back code.

### Schema Rollback Procedure

1. **Stop all ECS services** to prevent writes during schema rollback:
   ```bash
   for SERVICE in web platform-api interview-runtime ai-job-worker; do
     aws ecs update-service --cluster platform-cluster \
       --service "platform-${SERVICE}" --desired-count 0
   done
   ```

2. **Apply reverse migration** — Drizzle does not generate down migrations automatically. The down migration SQL must be prepared manually before the migration is merged (per the team ALWAYS mandate: "move runtime DDL to versioned migrations; remove replaced legacy from active source only after evidence is approved"). Reverse migration script location: `packages/data-contracts/migrations/reverse/<migration-name>.sql`.

3. **Execute reverse migration**:
   ```bash
   psql "$DATABASE_URL" -f migrations/reverse/<migration-name>.sql
   ```

4. **Restart services** at the stable image revision:
   ```bash
   for SERVICE in web platform-api interview-runtime ai-job-worker; do
     aws ecs update-service --cluster platform-cluster \
       --service "platform-${SERVICE}" --desired-count 1 \
       --force-new-deployment
   done
   ```

5. **Verify** with smoke tests.

### Prevention

Every migration must include a reverse migration script in `packages/data-contracts/migrations/reverse/` before being merged. The CI e2e job can optionally run `migrate` + `migrate:down` to verify the reverse script applies cleanly.

## Escalation Path

| Scenario | Owner | Action |
|----------|-------|--------|
| Automated rollback fails smoke tests | Oncall (rotation TBD in observability-setup) | Page → manual investigation → schema rollback if needed |
| Manual rollback fails | Project owner + team | War room session; restore from backup if data is corrupt |
| Backup restore required | Project owner | AWS RDS point-in-time recovery or S3 backup restore |

## Post-Rollback Review

After any rollback:
1. Create a post-incident GitHub issue tagged `[rollback]`.
2. Record: timeline, root cause (if known), what the rollback resolved, and what forward fix is required.
3. The forward fix must include a test that would have caught the regression.
4. Forward fix is required before the next deployment to shared environment.

This satisfies the team.md mandate: "Emergency bypass must be named, justified, auditable, recoverable, and followed by review."
