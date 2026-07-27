# Deployment Pipeline — Clarifying Questions and Answers

All answers were auto-derived from workspace artifacts. No blocking ambiguities remain.

## Q1: What deployment strategy (blue/green, canary, rolling)?

**Answer**: Rolling update for stateless services (S1 web, S3 interview-runtime); stop-before-start for S2 platform-api (single-instance Yjs collaboration state constraint); task definition update for S4 ai-job-worker and S5 crawler-task.

**Source**: `delivery-platform/infrastructure-design/deployment-architecture.md` §3.3 (S2 deployment constraint with explicit rationale).

## Q2: What environment promotion gates (dev → staging → prod)?

**Answer**: No promotion chain. Single shared AWS environment. Gates: CI pipeline all-green + project owner approval via GitHub `shared` environment protection.

**Source**: `team.md` Deployment section ("one AWS account, one primary Region/VPC, and one shared execution environment"). `team.md` corrections (cid:application-design:q3).

## Q3: What approval workflows for production?

**Answer**: Project owner approval via GitHub environment protection on the `shared` environment. Required reviewer: project owner. Evidence checklist in cd-config.md §Pre-deployment Checklist. Per team.md ALWAYS mandate: "require the project owner to verify independent review, green CI, isolated validation, security, migration, backup/restore, and rollback evidence before shared-environment deployment."

**Source**: `team.md` ALWAYS mandates; ci-config.md.

## Q4: What rollback procedure?

**Answer**: (1) Automatic rollback on smoke test failure via `rollback.sh` in the `post-deploy-smoke` job. (2) Manual rollback via `rollback.yml` workflow dispatch with required `reason` input. Both load `last-stable.json` from S3 and restore the stable image SHA via ECS `update-service`. Database schema rollback requires pre-prepared reverse migration SQL.

**Source**: `deploy.yml`, `rollback.yml` in `.github/workflows/`; `rollback-runbook.md`.

## Q5: What feature flag strategy?

**Answer**: No feature flag service is currently specified. AWS AppConfig is available if dark launches or progressive rollouts become necessary. Omitted from current scope.

**Source**: No NFR or infrastructure-design artifact specifies a feature flag requirement for the Walking Skeleton Bolt 01 scope.
