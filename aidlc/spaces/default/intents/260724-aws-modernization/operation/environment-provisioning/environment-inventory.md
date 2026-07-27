# Environment Inventory

This document inventories all AWS resources that will be provisioned for the shared environment. It is derived from `delivery-platform/infrastructure-design/deployment-architecture.md`, `delivery-platform/infrastructure-design/infrastructure-services.md`, and the `operation/deployment-pipeline/cd-config.md`.

## Environment Summary

| Property | Value |
|----------|-------|
| Environment name | `shared` |
| AWS Account | Single shared account (see `vars.AWS_ACCOUNT_ID`) |
| Region | `us-east-1` |
| Availability Zones | `us-east-1a`, `us-east-1b` |
| IaC tool | AWS CDK (TypeScript) — `packages/infra/` |
| CDK stacks | NetworkStack, DataStack, ComputeStack, ObservabilityStack, SecurityStack |
| Deployment trigger | `deploy.yml` via `workflow_run` on CI Pipeline success |

## Network Resources

| Resource | Name/ID | Configuration |
|----------|---------|---------------|
| VPC | `platform-vpc` | CIDR: `/20`; DNS enabled |
| Public subnets | `platform-public-1a`, `platform-public-1b` | `/24` per AZ; Internet Gateway route |
| Private subnets | `platform-private-1a`, `platform-private-1b` | `/22` per AZ; NAT Gateway route |
| Isolated subnets | `platform-isolated-1a`, `platform-isolated-1b` | `/24` per AZ; no internet route |
| Internet Gateway | `platform-igw` | Attached to VPC |
| NAT Gateway | `platform-nat-1a` | Single NAT in us-east-1a (cost: one EIP + hourly) |
| Route Tables | Public, Private, Isolated | Standard subnet associations |

### VPC Endpoints

| Endpoint | Type | Purpose |
|----------|------|---------|
| `ecr.api` | Interface | ECR API calls from ECS tasks |
| `ecr.dkr` | Interface | Docker image pulls from ECR |
| `secretsmanager` | Interface | Secrets Manager access from ECS tasks |
| `logs` | Interface | CloudWatch Logs from ECS tasks |
| `s3` | Gateway | S3 access (ECR layers, application assets) |
| `sqs` | Interface | SQS access from ai-job-worker |
| `dynamodb` | Gateway | DynamoDB access for checkpoint storage |
| `bedrock-runtime` | Interface | AWS Bedrock inference from ai-job-worker |

### Security Groups

| Security Group | Inbound Rules | Purpose |
|----------------|--------------|---------|
| `alb-sg` | 443 from `0.0.0.0/0`; 80 from `0.0.0.0/0` (redirect) | Application Load Balancer |
| `ecs-web-sg` | Port 3000 from `alb-sg` | S1 web tasks |
| `ecs-api-sg` | Port 4000 from `alb-sg`; Port 4000 from `ecs-worker-sg` | S2 platform-api tasks |
| `ecs-interview-sg` | Port 8000 from `alb-sg` | S3 interview-runtime tasks |
| `ecs-worker-sg` | No inbound (outbound only) | S4 ai-job-worker tasks |
| `ecs-crawler-sg` | No inbound (outbound only) | S5 crawler-task tasks |
| `rds-sg` | Port 5432 from `ecs-api-sg`, `ecs-interview-sg`, `ecs-crawler-sg` | RDS PostgreSQL |
| `redis-sg` | Port 6379 from `ecs-api-sg`, `ecs-interview-sg` | ElastiCache Redis |

## Compute Resources

| Resource | Configuration |
|----------|---------------|
| ECS Cluster | `platform-cluster`; Container Insights enabled; Fargate only |
| Task Def: web | 512 CPU / 1024 MB; Node 22 Alpine; port 3000; ADOT sidecar |
| Task Def: platform-api | 1024 CPU / 2048 MB; Node 22 Alpine; port 4000; ADOT sidecar |
| Task Def: interview-runtime | 1024 CPU / 2048 MB; Node 22 Alpine; port 8000; ADOT sidecar |
| Task Def: ai-job-worker | 512 CPU / 1024 MB; Node 22 Alpine; SQS consumer; ADOT sidecar |
| Task Def: crawler-task | 512 CPU / 1024 MB; Node 22 Alpine; EventBridge scheduled |
| ECS Service: web | desired=1, min=1, max=4; ALB target group |
| ECS Service: platform-api | desired=1 (fixed); ALB target group; stop-before-start |
| ECS Service: interview-runtime | desired=1, min=1, max=3; ALB target group |
| ECS Service: ai-job-worker | desired=0–3; SQS-based auto-scaling |

## Load Balancer and DNS

| Resource | Configuration |
|----------|---------------|
| ALB | `platform-alb`; internet-facing; public subnets; HTTP→HTTPS redirect; idle timeout 300s |
| ALB: Listener 443 | ACM certificate (domain TBD); HTTP/2 enabled |
| ALB: Listener 80 | Redirect to HTTPS 443 |
| ALB: Listener rules | Priority 1: `/api/interview/*` → S3; Priority 2: `/ws/interview/*` → S3; Priority 3: `/api/*` → S2; Priority 4: `/socket.io/*` → S2; Default: S1 |
| ALB: Access logs | S3 bucket `platform-alb-logs` |
| WAFv2 | Attached to ALB; AWSManagedRulesCommonRuleSet + KnownBadInputsRuleSet + AmazonIpReputationList; rate limit 2000 req/5min/IP |
| CloudFront | Distribution with S3 origin (static assets) + ALB origin; PriceClass_100; TLS 1.2+; HTTP/2 |
| ACM Certificate | us-east-1 (CloudFront) + region (ALB); domain TBD — wildcard or specific FQDN |

## Data Resources

| Resource | Configuration |
|----------|---------------|
| RDS PostgreSQL | `db.t4g.medium`; PostgreSQL 16; 50 GB gp3; isolated subnets; encryption at rest (aws/rds KMS); sslmode=require; 7-day backup retention; deletion protection enabled |
| ElastiCache Redis | `cache.t4g.micro`; Redis 7.2; single node; isolated subnets; TLS enabled; auth token from Secrets Manager; allkeys-lru eviction |
| SQS Job Queue | `platform-job-queue`; Standard; visibility 300s; 14-day retention; SSE-SQS; DLQ: `platform-job-queue-dlq` maxReceiveCount=3 |
| DynamoDB | `platform-checkpoints`; on-demand; PAY_PER_REQUEST; TTL enabled; encryption at rest |
| S3: static assets | `platform-static-assets`; private; CloudFront OAC; versioning enabled |
| S3: ALB logs | `platform-alb-logs`; private; lifecycle: 90-day transition to IA, 365-day expiry |
| S3: deploy audit | `<account>-platform-deploy-audit`; private; versioning; lifecycle 1-year |
| ECR repositories | `platform-web`, `platform-platform-api`, `platform-interview-runtime`, `platform-ai-job-worker`, `platform-crawler-task`; scan on push; lifecycle: keep 10 tagged + untagged expire 14d |

## IAM Resources

| Resource | Permissions |
|----------|-------------|
| `github-actions-deploy` | IAM role; OIDC trust for github.com/`<org>/<repo>`; ECR push, ECS update, CDK deploy, S3 audit write |
| Task Role: web | S3 read (static assets), CloudWatch Logs, X-Ray |
| Task Role: platform-api | Secrets Manager read (DB creds, JWT secret), ElastiCache, SQS send, RDS connect, CloudWatch Logs, X-Ray |
| Task Role: interview-runtime | Secrets Manager read, Bedrock runtime invoke, S3 read/write (interview assets), CloudWatch Logs, X-Ray |
| Task Role: ai-job-worker | SQS receive/delete/change visibility, Bedrock runtime invoke, DynamoDB read/write (checkpoints), Secrets Manager read, CloudWatch Logs, X-Ray |
| Task Role: crawler-task | S3 write (crawled content), SQS send, RDS connect, CloudWatch Logs, X-Ray |
| ECS Execution Role | ECR pull, Secrets Manager read (task secrets injection), CloudWatch Logs create |

## Secrets Manager Secrets

| Secret Name | Contents | Rotation |
|-------------|----------|---------|
| `platform/db-credentials` | host, port, dbname, username, password | 30-day automatic rotation |
| `platform/redis-auth-token` | Redis AUTH token | Manual; documented rotation procedure |
| `platform/jwt-secret` | JWT signing secret (256-bit random) | Manual; key rotation procedure in runbook |
| `platform/bedrock-config` | Bedrock endpoint overrides (if any) | N/A (AWS service) |

Secrets must be created before `cdk deploy` is run. The CDK app references secrets by ARN (not value), so secrets must exist at deploy time.

## Observability Resources

| Resource | Configuration |
|----------|---------------|
| CloudWatch Log Groups | `/ecs/platform-{service}` per service; 30-day retention |
| ADOT Collector | Sidecar in each task; exports traces to X-Ray, metrics to CloudWatch |
| X-Ray | Tracing enabled for all services; sampling rate: 5% (production) |
| CloudWatch Alarms | Per service: CPU, memory, ALB 5xx count, SQS DLQ depth, RDS connections, Redis evictions |
| SNS Topic | `platform-alerts`; subscribed by oncall email (configured post-provisioning) |
| CloudWatch Dashboard | `platform-overview`; all service health metrics |

## CDK Bootstrap Requirement

Before `cdk deploy` can run, the target account must be bootstrapped:

```bash
npx cdk bootstrap \
  aws://<ACCOUNT_ID>/us-east-1 \
  --trust <github-actions-role-arn> \
  --cloudformation-execution-policies arn:aws:iam::aws:policy/AdministratorAccess
```

Bootstrap creates the CDK staging bucket, ECR asset repository, and IAM execution role. This is a one-time operation.

## Resource Tagging

All provisioned resources will be tagged:

| Tag Key | Value |
|---------|-------|
| `Project` | `aws-debut` |
| `Environment` | `shared` |
| `ManagedBy` | `cdk` |
| `Bolt` | `01` |
