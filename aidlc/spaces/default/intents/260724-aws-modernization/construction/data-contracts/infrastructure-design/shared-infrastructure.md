# Shared Infrastructure — data-contracts

## Upstream Coverage

Consumes:
- `inception/application-design/services.md` (VPC, subnets, managed services shared across S1–S5)
- `construction/data-contracts/nfr-design/security-design.md` (§10 Network Security Design)

---

## 1. Shared vs Dedicated Resources

The `data-contracts` unit consumes shared infrastructure owned by a base VPC/network CDK stack. This section documents what is shared and what is dedicated to this unit.

### Shared (owned by base infrastructure stack)

| Resource | Owner Stack | Consumers |
|----------|-------------|-----------|
| VPC (10.0.0.0/16) | infra-vpc | All services + data-contracts pipeline |
| Internet Gateway | infra-vpc | Public subnets (ALB) |
| NAT Gateway (if needed) | infra-vpc | Private subnets outbound |
| Private subnets (DB tier) | infra-vpc | RDS, future ElastiCache |
| Private subnets (app tier) | infra-vpc | ECS tasks (S1–S5) |
| Private subnets (pipeline tier) | infra-vpc | CodeBuild, future runners |
| IAM OIDC Provider (GitHub) | infra-iam | All pipeline roles |
| CloudWatch Log encryption (aws/logs) | AWS-managed | All log groups |
| S3 Gateway endpoint | infra-vpc | All services needing S3 |
| GitHub OIDC provider | infra-iam | All service deployment roles |

### Dedicated (owned by data-contracts CDK stack)

| Resource | Owner Stack | Purpose |
|----------|-------------|---------|
| RDS PostgreSQL instance | data-contracts-db | Schema authority database |
| sg-rds-data-contracts | data-contracts-db | DB network access control |
| sg-pipeline-runner | data-contracts-pipeline | Pipeline network access |
| Secrets Manager secret | data-contracts-secrets | DB credentials |
| Rotation Lambda | data-contracts-secrets | Password rotation |
| data-contracts-migration-role | data-contracts-iam | Pipeline IAM |
| data-contracts-codebuild-role | data-contracts-iam | CodeBuild IAM |
| CodeBuild project | data-contracts-pipeline | Migration execution |
| CloudWatch log groups (/aws/migration/...) | data-contracts-monitoring | Audit trail |
| CloudWatch alarms (dc-*) | data-contracts-monitoring | Alerting |
| SNS topics (data-contracts-*) | data-contracts-monitoring | Notifications |
| VPC endpoints (secretsmanager, logs, sts) | infra-vpc-endpoints | Pipeline connectivity (may be shared) |

---

## 2. CDK Stack Dependency Order

```
infra-vpc (VPC, subnets, route tables, gateways)
  └── infra-vpc-endpoints (Interface + Gateway endpoints)
  └── infra-iam (OIDC provider, shared policies)
        └── data-contracts-db (RDS instance, subnet group, parameter group, SGs)
              └── data-contracts-secrets (Secrets Manager, rotation Lambda)
                    └── data-contracts-pipeline (CodeBuild, migration role)
                          └── data-contracts-monitoring (Log groups, alarms, SNS, dashboard)
```

---

## 3. Cross-Unit RDS Consumers

The RDS instance provisioned by `data-contracts` is consumed by other units at runtime:

| Consumer | Access Type | Security Group | IAM/Auth |
|----------|-------------|----------------|----------|
| S2 platform-api | Read/Write (application queries) | sg-ecs-platform-api → sg-rds-data-contracts:5432 | Application credentials via Secrets Manager |
| S3 interview-runtime | Read/Write (session checkpoints) | sg-ecs-interview-runtime → sg-rds-data-contracts:5432 | Application credentials via Secrets Manager |
| S5 crawler-task | Read/Write (content storage) | sg-ecs-crawler-task → sg-rds-data-contracts:5432 | Application credentials via Secrets Manager |
| Migration pipeline | DDL execution | sg-pipeline-runner → sg-rds-data-contracts:5432 | migration_runner via Secrets Manager |

Each consumer has a separate database user with least-privilege grants:
- `migration_runner`: Full DDL + DML (pipeline only)
- `platform_api_user`: DML on owned tables (no DDL)
- `interview_runtime_user`: DML on session/interview tables (no DDL)
- `crawler_task_user`: DML on content tables (no DDL)

---

## 4. Tag Strategy

All resources created by data-contracts stacks use consistent tags:

| Tag Key | Value | Purpose |
|---------|-------|---------|
| Project | aws-debut | Cost allocation, resource grouping |
| Service | data-contracts | Service ownership |
| Environment | shared | Single environment (per project constraint) |
| ManagedBy | cdk | IaC provenance |
| Owner | platform-team | Responsibility |
| CostCenter | engineering | Billing allocation |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Status**: PENDING
