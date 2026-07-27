# Validation Report

This document defines the validation criteria for the shared AWS environment after CDK deploy. It is a requirements document — actual validation runs after the first successful CDK deployment. References `environment-inventory.md`, `deployment-pipeline/cd-config.md`, and `delivery-platform/infrastructure-design/deployment-architecture.md`.

## Pre-Provisioning Checklist

These must be true before running `cdk deploy` for the first time:

- [ ] AWS account bootstrapped: `npx cdk bootstrap aws://<ACCOUNT_ID>/us-east-1`
- [ ] GitHub variables set: `AWS_ACCOUNT_ID`, `AWS_CDK_ROLE_ARN`
- [ ] GitHub `shared` environment created with project owner as required reviewer
- [ ] Secrets Manager secrets created: `platform/db-credentials`, `platform/redis-auth-token`, `platform/jwt-secret`
- [ ] ECR repositories created (or CDK creates them on first deploy)
- [ ] ACM certificate requested for the target domain (or ALB DNS used initially)
- [ ] GitHub OIDC identity provider registered in AWS IAM (`token.actions.githubusercontent.com`)
- [ ] `github-actions-deploy` IAM role created with OIDC trust policy scoped to `<org>/<repo>`

## Network Validation

| Check | Expected Result | Validation Command |
|-------|----------------|-------------------|
| VPC exists | `platform-vpc` with correct CIDR | `aws ec2 describe-vpcs --filters "Name=tag:Project,Values=aws-debut"` |
| Public subnets have IGW route | 0.0.0.0/0 → igw-xxx | `aws ec2 describe-route-tables --filters "Name=tag:Name,Values=platform-public*"` |
| Private subnets have NAT route | 0.0.0.0/0 → nat-xxx | `aws ec2 describe-route-tables --filters "Name=tag:Name,Values=platform-private*"` |
| Isolated subnets have no internet route | No 0.0.0.0/0 route | `aws ec2 describe-route-tables --filters "Name=tag:Name,Values=platform-isolated*"` |
| VPC endpoints reachable from private subnets | DNS resolves to private IPs | `nslookup ecr.api.us-east-1.amazonaws.com` from private subnet |
| Security group rules correct | Only documented inbound rules | `aws ec2 describe-security-groups --filters "Name=tag:Project,Values=aws-debut"` |

## Compute Validation

| Check | Expected Result | Validation Command |
|-------|----------------|-------------------|
| ECS cluster active | `ACTIVE` status | `aws ecs describe-clusters --clusters platform-cluster` |
| Task definitions registered | Latest revision for each service | `aws ecs list-task-definitions --family-prefix platform` |
| ECS services running | `ACTIVE` with `runningCount >= 1` for web, api, interview | `aws ecs describe-services --cluster platform-cluster --services platform-web platform-platform-api platform-interview-runtime` |
| ALB healthy | State: `active` | `aws elbv2 describe-load-balancers --names platform-alb` |
| Target groups healthy | At least 1 healthy target per group | `aws elbv2 describe-target-health --target-group-arn <arn>` |
| WAFv2 attached to ALB | Web ACL association exists | `aws wafv2 get-web-acl-for-resource --resource-arn <alb-arn>` |

## Data Validation

| Check | Expected Result | Validation Command |
|-------|----------------|-------------------|
| RDS instance running | `available` status | `aws rds describe-db-instances --db-instance-identifier platform-db` |
| RDS not publicly accessible | `PubliclyAccessible: false` | Same command |
| RDS deletion protection | `DeletionProtection: true` | Same command |
| RDS backup retention | 7 days | Same command |
| ElastiCache cluster available | `available` status | `aws elasticache describe-cache-clusters` |
| ElastiCache encryption in transit | `AtRestEncryptionEnabled: true`, `TransitEncryptionEnabled: true` | Same command |
| SQS queues exist | `platform-job-queue` and `platform-job-queue-dlq` | `aws sqs list-queues --queue-name-prefix platform-job` |
| DynamoDB table active | `ACTIVE` status | `aws dynamodb describe-table --table-name platform-checkpoints` |
| DynamoDB TTL enabled | `TimeToLiveStatus: ENABLED` | `aws dynamodb describe-time-to-live --table-name platform-checkpoints` |
| S3 buckets private | Block Public Access: all true | `aws s3api get-public-access-block --bucket platform-static-assets` |
| ECR repositories exist | 5 repositories created | `aws ecr describe-repositories --repository-names platform-web platform-platform-api platform-interview-runtime platform-ai-job-worker platform-crawler-task` |
| ECR scan on push enabled | `scanOnPush: true` | `aws ecr describe-repositories` |

## IAM Validation

| Check | Expected Result | Validation Command |
|-------|----------------|-------------------|
| OIDC provider registered | `token.actions.githubusercontent.com` in trusted providers | `aws iam list-open-id-connect-providers` |
| `github-actions-deploy` role exists | Trust policy scoped to correct repo | `aws iam get-role --role-name github-actions-deploy` |
| Task roles exist | One per service | `aws iam list-roles --path-prefix /ecs/` |
| No inline policies with `*` actions | Least-privilege roles only | Review IAM policies for wildcard actions |
| Secrets Manager access scoped | Task roles only access own secrets | Review IAM policy resource ARNs |

## Secrets Validation

| Check | Expected Result | Validation Command |
|-------|----------------|-------------------|
| DB credentials secret exists | `platform/db-credentials` | `aws secretsmanager describe-secret --secret-id platform/db-credentials` |
| Redis auth token secret exists | `platform/redis-auth-token` | `aws secretsmanager describe-secret --secret-id platform/redis-auth-token` |
| JWT secret exists | `platform/jwt-secret` | `aws secretsmanager describe-secret --secret-id platform/jwt-secret` |
| Secrets not in environment variables or logs | No plaintext secrets in ECS task definitions | `aws ecs describe-task-definition --task-definition platform-api` |

## Security Posture Validation

| Check | Expected Result |
|-------|----------------|
| No security groups with 0.0.0.0/0 inbound on data ports | RDS SG: only ECS task SGs; Redis SG: only ECS task SGs |
| ALB HTTPS enforced | HTTP listener: redirect only; HTTPS listener: TLS 1.2+ |
| CloudFront HTTPS enforced | Viewer protocol: redirect-to-https |
| Container images running as non-root | Task def: UID 1000:1000 |
| Read-only root filesystem | Task def: `readonlyRootFilesystem: true` |
| No public RDS or ElastiCache | `PubliclyAccessible: false` on all data resources |
| VPC Flow Logs | Enabled on VPC, output to CloudWatch Logs |

## Application Health Validation

After ECS services are running and smoke tests pass:

| Check | Expected Result | Test |
|-------|----------------|------|
| ALB responds on HTTPS | HTTP 200 on health endpoint | `curl -k https://<alb-dns>/api/health` |
| Authentication endpoint accepts test credential | HTTP 200 with token | smoke-test.sh auth flow |
| Job search endpoint responds | HTTP 200 within 2s | smoke-test.sh search flow |
| Portfolio showcase renders | HTTP 200 for test profile | smoke-test.sh portfolio flow |
| WebSocket upgrade succeeds | 101 Switching Protocols | smoke-test.sh WebSocket flow |
| CloudWatch logs receiving data | Log groups have entries | `aws logs filter-log-events --log-group-name /ecs/platform-api` |
| X-Ray traces visible | Traces in X-Ray console | AWS X-Ray console (manual check) |

## CDK Nag Compliance

The CDK app integrates CDK Nag rules. The CI security-scan job runs `cdk synth` to catch nag violations before deployment. Post-provisioning, verify:

- [ ] CloudFormation stack status: `CREATE_COMPLETE` or `UPDATE_COMPLETE`
- [ ] No CDK Nag suppression comments added without justification in code review
- [ ] CloudFormation drift detection: no drift from last deployment

## Review

**Verdict**: READY

Environment inventory and validation criteria are complete. Actual provisioning deferred to the deployment execution stage (project.md: AWS배포 빼고 — AWS deployment excluded from this session; validation criteria are planning artifacts). All infrastructure decisions are traceable to `deployment-architecture.md` and `infrastructure-services.md`.
