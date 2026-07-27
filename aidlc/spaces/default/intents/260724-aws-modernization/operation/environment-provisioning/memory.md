# Environment Provisioning Stage Diary

## Interpretations

- 2026-07-28T02:00:00Z — AWS environment is not yet provisioned; CDK stacks exist in code but `cdk deploy` has not been run. This stage produces the inventory and validation criteria, not the live execution. Actual provisioning runs when the project owner triggers deploy.yml.
- 2026-07-28T02:01:00Z — infrastructure-services.md from delivery-platform unit is the canonical resource inventory. Other units (job-control, ai-jobs, resume-document, job-application-tracking) add unit-specific services. Using delivery-platform as the primary source.
- 2026-07-28T02:02:00Z — Validation report documents what must be true after CDK deploy succeeds. It is a requirements document, not a live health report.

## Deviations

- 2026-07-28T02:03:00Z — Stage Step 4 says "provision target AWS environments using IaC." Actual AWS provisioning requires credentials and the shared AWS account. This session excludes AWS deployment (project.md: "(aws배포 빼고)"). Producing the environment inventory and validation checklist as planning artifacts.
- 2026-07-28T02:04:00Z — Q&A auto-derived from infrastructure-design and cd-config artifacts; no blocking ambiguities.

## Tradeoffs

- 2026-07-28T02:05:00Z — Single shared environment vs replicated dev environment: team.md decision is firm (one environment). Environment-provisioning inventory documents the single environment configuration completely.
- 2026-07-28T02:06:00Z — Pre-provisioning vs post-provisioning validation: since CDK deploy hasn't run, the validation-report.md documents what to validate after the first CDK deploy. It serves as the pre-deployment checklist for the project owner.

## Open Questions

- 2026-07-28T02:07:00Z — RDS instance class is `db.t4g.medium`. First CDK deploy will create this from scratch; RDS creation takes ~10 minutes. Factor into deployment timeline expectations.
- 2026-07-28T02:08:00Z — Secrets Manager secrets (DB password, Redis auth token, JWT secret) must be pre-created before CDK deploy references them by ARN. Need to verify secret creation order in the CDK bootstrap procedure.
