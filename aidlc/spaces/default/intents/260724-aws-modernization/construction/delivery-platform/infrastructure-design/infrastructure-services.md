# Infrastructure Services — delivery-platform

## Upstream Coverage

| Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/delivery-platform/nfr-requirements/tech-stack-decisions.md` |
| Security Design | `construction/delivery-platform/nfr-design/security-design.md` |
| Security Requirements | `construction/delivery-platform/nfr-requirements/security-requirements.md` |
| Services Design | `inception/application-design/services.md` |

---

## 1. Amazon RDS — PostgreSQL

| Property | Value |
|---|---|
| Engine | PostgreSQL 16.x |
| Instance Class | `db.t4g.medium` (2 vCPU, 4 GB RAM) |
| Storage | 50 GB gp3, auto-scaling to 200 GB |
| Multi-AZ | Single instance initially (cost optimization); CDK parameter to enable Multi-AZ |
| Subnet Group | Isolated subnets (2 AZs) |
| Security Group | Inbound TCP 5432 from ECS task security groups only |
| Encryption at Rest | AES-256 (`aws/rds` KMS key) |
| Encryption in Transit | `sslmode=require` enforced; RDS CA bundle |
| Publicly Accessible | `false` |
| Backup Retention | 7 days automated backups |
| Backup Window | 03:00-04:00 UTC |
| Maintenance Window | Sun 04:00-05:00 UTC |
| Performance Insights | Enabled (7-day retention, free tier) |
| Deletion Protection | Enabled |
| Parameter Group | Custom: `log_statement=ddl`, `log_min_duration_statement=1000`, `shared_preload_libraries=pg_stat_statements` |
| Credentials | AWS Secrets Manager with automatic rotation (30-day schedule) |
| Schema Authority | U7 (data-contracts) owns migrations; delivery-platform provisions the instance |

### 1.1 IAM Authentication

ECS task roles for S2, S3, S5 include `rds-db:connect` permission scoped to the specific DB user and resource. IAM DB authentication is available as an option; initial deployment uses Secrets Manager credentials for compatibility with existing application code.

### 1.2 Access Pattern

| Service | Access | User |
|---|---|---|
| S2 platform-api | Read/Write (owned tables) | `platform_api` |
| S3 interview-runtime | Read/Write (interview tables) | `interview_runtime` |
| S5 crawler-task | Read/Write (content tables) | `crawler_task` |
| S4 ai-job-worker | No direct DB access | — |

---

## 2. Amazon ElastiCache — Redis

| Property | Value |
|---|---|
| Engine | Redis OSS 7.2.x |
| Node Type | `cache.t4g.micro` (initial; upgrade path to `cache.t4g.small`) |
| Cluster Mode | Disabled (single shard) |
| Replicas | 0 (single node initially; CDK parameter for read replica) |
| Subnet Group | Isolated subnets (2 AZs) |
| Security Group | Inbound TCP 6379 from ECS task security groups only |
| Encryption at Rest | Enabled |
| Encryption in Transit | Enabled (TLS required; `rediss://` scheme) |
| Auth Token | Secrets Manager (manual secret, referenced by ARN) |
| Backup | Daily snapshot, 3-day retention |
| Maintenance Window | Mon 05:00-06:00 UTC |
| Parameter Group | Custom: `maxmemory-policy=allkeys-lru`, `notify-keyspace-events=""` |
| Eviction Policy | `allkeys-lru` |

### 2.1 Access Pattern

| Service | Usage | Key Prefix |
|---|---|---|
| S2 platform-api | Session cache, rate limiting, pub/sub (Hocuspocus) | `session:`, `ratelimit:`, `ws:` |
| S3 interview-runtime | Session state cache (optional) | `interview:` |

---

## 3. Amazon SQS

### 3.1 Job Queue

| Property | Value |
|---|---|
| Queue Name | `platform-job-queue` |
| Type | Standard (not FIFO; ordering not required) |
| Visibility Timeout | 300s (5 minutes; matches max job checkpoint interval) |
| Message Retention | 14 days |
| Max Message Size | 256 KB |
| Receive Wait Time | 20s (long polling) |
| Encryption | SSE-SQS (server-side) |
| Redrive Policy | maxReceiveCount: 3 |

### 3.2 Dead Letter Queue

| Property | Value |
|---|---|
| Queue Name | `platform-job-queue-dlq` |
| Type | Standard |
| Message Retention | 14 days |
| Alarm | CloudWatch alarm on `ApproximateNumberOfMessagesVisible > 0` |

### 3.3 IAM Access

| Principal | Permissions |
|---|---|
| S2 platform-api task role | `sqs:SendMessage`, `sqs:GetQueueUrl` on job queue ARN |
| S4 ai-job-worker task role | `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility` on job queue ARN |
| S4 ai-job-worker task role | `sqs:SendMessage` on DLQ ARN (for explicit DLQ routing) |

---

## 4. Amazon S3 Buckets

### 4.1 Deployment Audit Bucket

| Property | Value |
|---|---|
| Bucket Name | `{account-id}-platform-deploy-audit` |
| Versioning | Enabled |
| Encryption | SSE-S3 (AES-256) |
| Block Public Access | All blocked |
| Lifecycle Rules | `deploy-artifacts/*` expire after 90 days; `rollback-state/*` expire after 7 days |
| Access | Deploy role (write); operator IAM (read) |

Contents: `last-stable.json` per service, SBOM files, deployment logs, CDK diff outputs.

### 4.2 Static Assets Bucket

| Property | Value |
|---|---|
| Bucket Name | `{account-id}-platform-static-assets` |
| Versioning | Disabled (immutable content by hash naming) |
| Encryption | SSE-S3 |
| Block Public Access | All blocked (CloudFront OAC only) |
| CORS | Allowed origins: domain; Methods: GET, HEAD |
| Access | CloudFront Origin Access Control (read); deploy role (write) |

Contents: Tech logo SVGs (90+), portfolio backgrounds, sample images, Next.js static exports.

### 4.3 ALB Access Logs Bucket

| Property | Value |
|---|---|
| Bucket Name | `{account-id}-platform-alb-logs` |
| Versioning | Disabled |
| Encryption | SSE-S3 |
| Block Public Access | All blocked |
| Lifecycle Rules | Expire after 30 days |
| Access | AWS ALB service principal (write) |

---

## 5. Amazon ECR Repositories

| Repository | Image | Tag Immutability | Scan on Push | Lifecycle Policy |
|---|---|---|---|---|
| `platform/web` | S1 Next.js | IMMUTABLE | Enhanced (Inspector) | Keep last 10 images; expire untagged after 7 days |
| `platform/platform-api` | S2 NestJS/Express | IMMUTABLE | Enhanced | Keep last 10; expire untagged 7 days |
| `platform/interview-runtime` | S3 FastAPI | IMMUTABLE | Enhanced | Keep last 10; expire untagged 7 days |
| `platform/ai-job-worker` | S4 Python worker | IMMUTABLE | Enhanced | Keep last 10; expire untagged 7 days |
| `platform/crawler-task` | S5 Python crawler | IMMUTABLE | Enhanced | Keep last 10; expire untagged 7 days |

### 5.1 Repository Policy

- Push: CI deploy role ARN only
- Pull: ECS task execution roles for the specific service only
- No `*` principal in any repository policy

---

## 6. Amazon Cognito

| Property | Value |
|---|---|
| User Pool Name | `platform-user-pool` |
| Sign-in Attributes | Email (primary), username |
| Password Policy | Min 8 chars, require uppercase/lowercase/number/special |
| MFA | Optional (TOTP) |
| Account Recovery | Email verification |
| Token Validity | Access: 1 hour; ID: 1 hour; Refresh: 30 days |
| Hosted UI | Enabled for OAuth flows |
| App Client | `web-shell-client` (public client, PKCE) |
| Domain | Cognito domain prefix (custom domain via Route 53 later) |
| Provisioned By | delivery-platform CDK |
| Configured By | platform-core application code (OAuth flows, callbacks) |

---

## 7. AWS Bedrock

| Property | Value |
|---|---|
| Service | Amazon Bedrock Runtime |
| Models | Claude (Anthropic) via Bedrock — model IDs in SSM Parameter Store |
| Access | VPC endpoint `com.amazonaws.us-east-1.bedrock-runtime` |
| Throttling | Service quotas per model; application-level bulkhead per capability |
| IAM | Per-service task role with `bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream` scoped to allowed model ARNs |

### 7.1 Per-Service Bedrock Access

| Service | Bedrock Permissions | Use Case |
|---|---|---|
| S2 platform-api | InvokeModel, InvokeModelWithResponseStream | Career AI (coach, draft, patch) — bounded sync/stream |
| S3 interview-runtime | InvokeModelWithResponseStream | Real-time interview questions/evaluation |
| S4 ai-job-worker | InvokeModel, InvokeModelWithResponseStream | Report generation, resume normalization, portfolio generation |
| S5 crawler-task | InvokeModel | Content classification/summarization (optional enrichment) |

---

## 8. Amazon Transcribe Streaming and Amazon Polly

| Service | Access | IAM |
|---|---|---|
| Transcribe Streaming | S3 interview-runtime task role only | `transcribe:StartStreamTranscription` |
| Polly | S3 interview-runtime task role only | `polly:SynthesizeSpeech` |

Both use the standard AWS SDK via NAT Gateway egress (no VPC endpoint available for streaming transcribe).

---

## 9. EventBridge Scheduler

| Property | Value |
|---|---|
| Schedule Name | `crawler-daily-schedule` |
| Expression | `cron(0 2 * * ? *)` (daily 02:00 UTC) |
| Target | ECS RunTask (`platform-cluster`, `crawler-task` task definition) |
| Retry Policy | 2 retries, 60s between attempts |
| Dead Letter Queue | Reuses platform job DLQ for scheduler failures |
| IAM Role | Dedicated scheduler execution role with `ecs:RunTask` permission |

---

## 10. AWS Secrets Manager

| Secret Path | Content | Rotation | Consumer |
|---|---|---|---|
| `/platform/rds/credentials` | PostgreSQL master username/password | 30-day automatic rotation | ECS task execution roles (S2, S3, S5) |
| `/platform/redis/auth-token` | ElastiCache AUTH token | Manual (rotated with cache restart) | ECS task execution roles (S2) |
| `/platform/cognito/client-secret` | Cognito app client secret (if confidential client) | Manual | S2 platform-api |
| `/platform/external/github-token` | GitHub API token (for repository analysis) | Manual with 90-day expiry alert | S4 ai-job-worker |

### 10.1 ECS Secret Injection Pattern

Secrets are injected at container launch via the ECS task definition `secrets` field. The task execution role has `secretsmanager:GetSecretValue` scoped to the specific secret ARNs required by that service. Secret values never appear in CloudFormation templates, CDK output, or CI logs.

---

## 11. AWS Systems Manager Parameter Store

| Path Pattern | Type | Purpose | Consumer |
|---|---|---|---|
| `/platform/shared/db-host` | String | RDS endpoint | S2, S3, S5 |
| `/platform/shared/db-name` | String | Database name | S2, S3, S5 |
| `/platform/shared/redis-host` | String | ElastiCache endpoint | S2 |
| `/platform/shared/cognito-pool-id` | String | Cognito User Pool ID | S1, S2 |
| `/platform/shared/cognito-client-id` | String | Cognito App Client ID | S1, S2 |
| `/platform/shared/cdn-domain` | String | CloudFront distribution domain | S1, S2 |
| `/platform/shared/alb-dns` | String | ALB DNS name | S1, S2, S3 |
| `/platform/{service}/log-level` | String | Per-service log level | Each service |
| `/platform/{service}/feature-flags` | String | JSON feature flags | Each service |
| `/platform/bedrock/model-id` | SecureString | Bedrock model identifier | S2, S3, S4, S5 |
| `/platform/transcribe/language-code` | String | STT language code | S3 |
| `/platform/polly/voice-id` | String | TTS voice identifier | S3 |

---

## 12. IAM Roles and Policies

### 12.1 Role Catalog

| Role Name | Trust Principal | Purpose |
|---|---|---|
| `github-actions-deploy` | GitHub OIDC Provider (specific repo + protected branch) | CI/CD deployment |
| `github-actions-readonly` | GitHub OIDC Provider (specific repo, any ref) | CI lint/test/security scan |
| `cdk-cfn-exec` | CloudFormation service | CDK bootstrap execution |
| `ecs-task-exec-{service}` | ECS service (`ecs-tasks.amazonaws.com`) | Pull ECR images, read secrets |
| `ecs-task-{service}` | ECS service | Application runtime permissions |
| `eventbridge-scheduler-exec` | Scheduler service | RunTask for crawler |

### 12.2 Task Role Permission Matrix

| Role | Actions | Resource Scope |
|---|---|---|
| `ecs-task-web` | `logs:PutLogEvents`, `xray:PutTraceSegments` | Own log group, X-Ray |
| `ecs-task-platform-api` | `bedrock:InvokeModel*`, `sqs:SendMessage`, `rds-db:connect`, `logs:*`, `xray:*` | Bedrock model ARNs, job queue ARN, DB resource, own log group |
| `ecs-task-interview-runtime` | `bedrock:InvokeModel*`, `transcribe:StartStreamTranscription`, `polly:SynthesizeSpeech`, `rds-db:connect`, `logs:*`, `xray:*` | Bedrock model ARNs, Transcribe, Polly, DB resource, own log group |
| `ecs-task-ai-job-worker` | `bedrock:InvokeModel*`, `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility`, `s3:GetObject`, `logs:*`, `xray:*` | Bedrock model ARNs, job queue ARN, assets bucket, own log group |
| `ecs-task-crawler-task` | `bedrock:InvokeModel`, `rds-db:connect`, `logs:*`, `xray:*` | Bedrock model ARNs, DB resource, own log group |

### 12.3 Permission Boundary

All roles created by CDK carry the `deploy-boundary` permission boundary. This boundary denies:
- `iam:CreateRole`, `iam:AttachRolePolicy`, `iam:PutRolePolicy` without matching boundary condition
- `organizations:*`, `account:*`
- `iam:CreateUser`, `iam:CreateAccessKey`

---

## 13. AWS WAFv2

| Property | Value |
|---|---|
| Web ACL Name | `platform-web-acl` |
| Scope | REGIONAL (attached to ALB) |
| Rules | AWSManagedRulesCommonRuleSet (priority 1), AWSManagedRulesKnownBadInputsRuleSet (priority 2), AWSManagedRulesAmazonIpReputationList (priority 3) |
| Rate Limit Rule | 2000 requests per 5 minutes per IP (priority 4) |
| Default Action | Allow |
| Logging | CloudWatch Logs (`aws-waf-logs-platform`) |

---

## 14. AWS Budgets

| Property | Value |
|---|---|
| Budget Name | `platform-monthly-budget` |
| Amount | $500/month (initial estimate; adjusted after first billing cycle) |
| Alert Threshold 1 | 80% actual spend — email notification |
| Alert Threshold 2 | 100% actual spend — email + SNS notification |
| Anomaly Detection | Enabled; 20% above expected triggers alert |
| Cost Allocation Tags | `Project=aws-debut`, `Service=*` |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — infrastructure services cover all dependent AWS services with configuration, IAM, encryption, and access patterns aligned to security design and tech stack decisions.
