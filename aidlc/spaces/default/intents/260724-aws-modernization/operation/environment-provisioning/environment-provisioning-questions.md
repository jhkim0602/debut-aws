# Environment Provisioning — Clarifying Questions and Answers

All answers derived from infrastructure-design and deployment-pipeline artifacts.

## Q1: Are all environments provisioned per infrastructure design?

**Answer**: AWS environment not yet provisioned. CDK app exists in `packages/infra/`. First provisioning requires CDK bootstrap, secret creation, and GitHub environment configuration (documented in environment-inventory.md §Pre-Provisioning Checklist). The `deploy.yml` workflow triggers on CI success + project owner approval.

## Q2: Are VPCs, subnets, security groups, NACLs correct?

**Answer**: Specified in `delivery-platform/infrastructure-design/deployment-architecture.md` §1-2 and §6. Validation criteria in validation-report.md §Network Validation. Public/private/isolated subnet layout matches security posture requirements (ECS in private, data in isolated, ALB in public).

**Source**: `deployment-architecture.md` §2.

## Q3: Are secrets in Secrets Manager / Parameter Store correctly injected?

**Answer**: Four secrets in Secrets Manager: `platform/db-credentials` (auto-rotation 30d), `platform/redis-auth-token` (manual), `platform/jwt-secret` (manual), `platform/bedrock-config`. ECS task definitions reference secrets by ARN via `secretsOptions` — no plaintext injection into environment variables. Secrets must be pre-created before CDK deploy (see environment-inventory.md §Pre-Provisioning Checklist).

**Source**: `infrastructure-services.md` §Secrets; `deployment-architecture.md` §IAM.

## Q4: Is cross-account / cross-VPC connectivity validated?

**Answer**: Single-account, single-VPC design per team.md decision. No cross-account or cross-VPC connectivity required. Internal service-to-service routing uses ALB internal paths and VPC endpoints (no internet roundtrip). Validated in validation-report.md §Network Validation.

**Source**: team.md Deployment ("one AWS account, one primary Region/VPC").
