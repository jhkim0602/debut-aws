# Deployment Pipeline Stage Diary

## Interpretations

- 2026-07-28T01:00:00Z — Deployment strategy derived from infrastructure-design artifacts. delivery-platform deployment-architecture.md §3.3 specifies S2 platform-api uses stop-before-start (desiredCount=1, minimumHealthyPercent=0). S1/S3 use rolling update. No blue-green or canary required at this team size and risk level.
- 2026-07-28T01:01:00Z — Existing deploy.yml in .github/workflows/ already implements ECS update-service + wait-services-stable + smoke test + rollback. CD config documents and extends that existing implementation.
- 2026-07-28T01:02:00Z — Deployment environment topology: one shared AWS environment per team.md correction. No dev/staging/prod promotion chain. Single environment means the deployment strategy is: CI gate passes → image built → project owner approves in GitHub `shared` environment → CDK deploy + ECS update → smoke → rollback on failure.

## Deviations

- 2026-07-28T01:03:00Z — Stage Step 3 asks feature flag strategy question. Answered from project.md scope: no feature flag service specified in any NFR or infrastructure design artifact. Omitting feature flag configuration section from cd-config.md; not a current requirement. Documenting omission.
- 2026-07-28T01:04:00Z — Clarifying questions auto-derived from infrastructure-design artifacts; Q&A file generated as derivation log (same pattern as ci-pipeline per cid:ci-pipeline:c4 learning).

## Tradeoffs

- 2026-07-28T01:05:00Z — Rolling vs stop-before-start vs blue-green for platform-api: chose stop-before-start (minimumHealthyPercent=0) per infrastructure-design §3.3 rationale — prevents dual-write conflicts for Yjs collaboration state. Blue-green would require two active targets and double the task count during transition, adding cost. Rolling with zero-downtime would require Yjs coordination across instances (not yet built). Stop-before-start is the only safe option at single-instance scale.
- 2026-07-28T01:06:00Z — Rollback mechanism: ECS rollback via stable image SHA tag vs CDK rollback vs blue-green swap. Chose SHA-based ECS update (load last-stable.json from S3, update-service with stable image tag) as it is already implemented in rollback.yml and rollback.sh. CDK rollback is not needed unless IaC changed; tracked separately in rollback-runbook.md.

## Open Questions

- 2026-07-28T01:07:00Z — SQS-based ai-job-worker and crawler-task (S4, S5) are not ECS long-running services. Their deployment is a task-definition update; the image is used on next SQS invocation / EventBridge schedule. The rollback mechanism for these is the same SHA-based approach but the rollback takes effect at next invocation, not immediately. Documented in rollback-runbook.md.
