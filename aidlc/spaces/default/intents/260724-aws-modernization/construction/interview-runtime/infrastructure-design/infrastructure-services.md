# Infrastructure Services — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |
| Security Design | `construction/interview-runtime/nfr-design/security-design.md` |
| Performance Design | `construction/interview-runtime/nfr-design/performance-design.md` |
| Reliability Design | `construction/interview-runtime/nfr-design/reliability-design.md` |
| Scalability Design | `construction/interview-runtime/nfr-design/scalability-design.md` |

---

## 1. Amazon RDS for PostgreSQL

### 1.1 Instance Configuration

| Parameter | Value |
|---|---|
| Engine | PostgreSQL 16.x |
| Instance class | db.t4g.medium (2 vCPU, 4 GB RAM) |
| Storage type | gp3 |
| Storage size | 50 GB (initial), auto-scaling enabled (max 200 GB) |
| IOPS | 3000 baseline (gp3 default) |
| Multi-AZ | Enabled (synchronous standby in second AZ) |
| Encryption at rest | Enabled (KMS key: aws/rds) |
| Subnet group | debut-db-subnets (private subnets, both AZs) |
| Security group | sg-rds-interview |
| Parameter group | Custom (pg_cron enabled, statement_timeout=5000ms) |
| DB name | interview_runtime |
| Port | 5432 |
| Max connections | 100 (t4g.medium default) |

### 1.2 Backup Configuration

| Parameter | Value |
|---|---|
| Automated backup | Enabled |
| Backup retention | 7 days |
| Backup window | 03:00-04:00 UTC |
| Point-in-time recovery | Enabled (5-minute granularity) |
| Pre-deployment snapshots | Manual snapshot before every schema migration |
| Copy tags to snapshots | Enabled |
| Deletion protection | Enabled |

### 1.3 Extensions

| Extension | Purpose |
|---|---|
| uuid-ossp | gen_random_uuid() for primary keys |
| pg_cron | Scheduled maintenance (nonce cleanup, partition rotation) |
| pgcrypto | HMAC verification at DB level (if needed) |

### 1.4 Maintenance

| Parameter | Value |
|---|---|
| Maintenance window | Sun 05:00-06:00 UTC |
| Auto minor version upgrade | Enabled |
| Performance Insights | Enabled (7-day retention, free tier) |
| Enhanced Monitoring | Enabled (60-second granularity) |

### 1.5 Scale-Out Path

| Sessions | Action |
|---|---|
| 0-50 | db.t4g.medium (current) |
| 50-100 | Monitor connection utilization; evaluate RDS Proxy |
| 100-250 | Upgrade to db.t4g.large + deploy RDS Proxy |
| 250-500 | db.t4g.large + RDS Proxy + provisioned IOPS |

---

## 2. Amazon S3

### 2.1 Bucket Configuration

| Parameter | Value |
|---|---|
| Bucket name | debut-interview-audio-{account_id}-us-east-1 |
| Region | us-east-1 |
| Versioning | Enabled (for object recovery) |
| Encryption | SSE-S3 (AES-256), enforced via bucket policy |
| Public access | All blocked (Block Public Access enabled) |
| Object ownership | Bucket owner enforced (ACLs disabled) |
| Transfer acceleration | Disabled (VPC Gateway Endpoint used) |

### 2.2 Key Structure

```
interviews/{session_id}/turns/{turn_id}/{chunk_id}.webm     # User audio
interviews/{session_id}/turns/{turn_id}/feedback.mp3         # TTS output
interviews/{session_id}/plan.json                            # Interview plan (backup)
```

### 2.3 Lifecycle Rules

| Rule | Prefix | Transition | Expiration |
|---|---|---|---|
| Archive audio | interviews/ | Glacier Instant Retrieval after 30 days | Delete after 90 days |
| Clean incomplete multipart | (all) | Abort incomplete uploads after 7 days | N/A |

### 2.4 Bucket Policy (Key Conditions)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyUnencryptedUploads",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::debut-interview-audio-{account_id}-us-east-1/*",
      "Condition": {
        "StringNotEquals": {
          "s3:x-amz-server-side-encryption": "AES256"
        }
      }
    },
    {
      "Sid": "RestrictToVpcEndpointAndTaskRole",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": [
        "arn:aws:s3:::debut-interview-audio-{account_id}-us-east-1",
        "arn:aws:s3:::debut-interview-audio-{account_id}-us-east-1/*"
      ],
      "Condition": {
        "StringNotEquals": {
          "aws:PrincipalArn": [
            "arn:aws:iam::{account_id}:role/interview-runtime-task-role",
            "arn:aws:iam::{account_id}:role/github-actions-deploy-role"
          ]
        }
      }
    }
  ]
}
```

### 2.5 VPC Gateway Endpoint Policy

```json
{
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": "*",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject", "s3:HeadBucket", "s3:ListBucket"],
      "Resource": [
        "arn:aws:s3:::debut-interview-audio-{account_id}-us-east-1",
        "arn:aws:s3:::debut-interview-audio-{account_id}-us-east-1/*"
      ]
    }
  ]
}
```

---

## 3. Amazon Bedrock

### 3.1 Model Access

| Model | ARN Pattern | Use Case | Throughput |
|---|---|---|---|
| Claude 3.5 Sonnet | arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-5-sonnet-20241022-v2:0 | Plan generation (1/session) | On-demand |
| Claude 3.5 Haiku | arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-5-haiku-20241022-v1:0 | Turn evaluation (1/turn) | On-demand |

### 3.2 Configuration

| Parameter | Value |
|---|---|
| Region | us-east-1 |
| Authentication | ECS Task Role (no API keys) |
| Timeout (plan gen) | 30 seconds |
| Timeout (turn eval) | 15 seconds |
| Retry | 1 retry on 429/5xx; fixed 1-2s backoff |
| Circuit breaker | 3 consecutive failures -> OPEN for 30s |

### 3.3 Provisioned Throughput (Future)

Not enabled initially. If turn evaluation latency P95 > 3s or throttling > 5%, request provisioned throughput for Haiku model.

---

## 4. Amazon Transcribe Streaming

### 4.1 Configuration

| Parameter | Value |
|---|---|
| Region | us-east-1 |
| Language | ko-KR (Korean) |
| Media encoding | ogg-opus |
| Sample rate | 48000 Hz |
| Partial results | Enabled |
| Authentication | ECS Task Role |
| SDK | amazon-transcribe-streaming-sdk >= 0.6.0 |

### 4.2 Quotas

| Quota | Default | Required |
|---|---|---|
| Concurrent streams | 25 | Sufficient for 50 sessions (not all recording simultaneously) |
| Max stream duration | 4 hours | Sufficient (interview max ~60 min) |

### 4.3 Circuit Breaker

| Parameter | Value |
|---|---|
| Failure threshold | 3 consecutive failures |
| Half-open after | 30 seconds |
| Success threshold to close | 2 consecutive |
| Degraded behavior | STT unavailable; user can skip or retry turn |

---

## 5. Amazon Polly

### 5.1 Configuration

| Parameter | Value |
|---|---|
| Region | us-east-1 |
| Voice ID | Seoyeon (Korean, Neural) |
| Engine | Neural |
| Output format | mp3 |
| Sample rate | 24000 Hz |
| Authentication | ECS Task Role |
| Timeout | 5 seconds |

### 5.2 Circuit Breaker

| Parameter | Value |
|---|---|
| Failure threshold | 3 consecutive |
| Half-open after | 20 seconds |
| Degraded behavior | Text feedback delivered via WebSocket instead of audio |

---

## 6. AWS Secrets Manager

### 6.1 Secrets Inventory

| Secret Path | Content | Rotation | Access |
|---|---|---|---|
| /interview-runtime/ticket-signing-key | HMAC signing key (256-bit) | 90-day auto-rotation (Lambda) | ECS Task Role |
| /interview-runtime/db-credentials | PostgreSQL username + password | 30-day auto-rotation (RDS-integrated) | ECS Task Role + Execution Role |
| /interview-runtime/service-config | D2 API base URL, role ARNs | None (static config) | ECS Task Role |

### 6.2 Rotation Configuration

**Ticket Signing Key**:
- Rotation Lambda: Custom (generates new 256-bit key; AWSCURRENT/AWSPREVIOUS staging)
- Grace period: 120s (max ticket TTL) for dual-key verification
- Application handling: CloudWatch Events -> poll every 5 minutes

**Database Credentials**:
- Rotation type: RDS-integrated (AWS managed rotation Lambda)
- Strategy: Single-user rotation
- Application handling: Connection pool recreated on rotation event

### 6.3 IAM Access

```json
{
  "Sid": "SecretsRead",
  "Effect": "Allow",
  "Action": "secretsmanager:GetSecretValue",
  "Resource": [
    "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/ticket-signing-key-*",
    "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/db-credentials-*",
    "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/service-config-*"
  ]
}
```

---

## 7. IAM Roles and Policies

### 7.1 ECS Task Role (interview-runtime-task-role)

Trust policy:
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "ecs-tasks.amazonaws.com" },
    "Action": "sts:AssumeRole",
    "Condition": {
      "ArnLike": {
        "aws:SourceArn": "arn:aws:ecs:us-east-1:{account_id}:*"
      }
    }
  }]
}
```

Permissions (inline policy: interview-runtime-permissions):
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "BedrockInvoke",
      "Effect": "Allow",
      "Action": "bedrock:InvokeModel",
      "Resource": [
        "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-5-sonnet-20241022-v2:0",
        "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-5-haiku-20241022-v1:0"
      ]
    },
    {
      "Sid": "S3AudioBucket",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::debut-interview-audio-{account_id}-us-east-1/interviews/*"
    },
    {
      "Sid": "S3HeadBucket",
      "Effect": "Allow",
      "Action": "s3:HeadBucket",
      "Resource": "arn:aws:s3:::debut-interview-audio-{account_id}-us-east-1"
    },
    {
      "Sid": "TranscribeStreaming",
      "Effect": "Allow",
      "Action": "transcribe:StartStreamTranscription",
      "Resource": "*"
    },
    {
      "Sid": "PollySynthesize",
      "Effect": "Allow",
      "Action": "polly:SynthesizeSpeech",
      "Resource": "*"
    },
    {
      "Sid": "SecretsRead",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/ticket-signing-key-*",
        "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/db-credentials-*",
        "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/service-config-*"
      ]
    },
    {
      "Sid": "STSAssumeD2Role",
      "Effect": "Allow",
      "Action": "sts:AssumeRole",
      "Resource": "arn:aws:iam::{account_id}:role/interview-runtime-to-platform-api"
    },
    {
      "Sid": "CloudWatchMetrics",
      "Effect": "Allow",
      "Action": "cloudwatch:PutMetricData",
      "Resource": "*",
      "Condition": {
        "StringEquals": { "cloudwatch:namespace": "interview-runtime" }
      }
    },
    {
      "Sid": "CloudWatchLogs",
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:us-east-1:{account_id}:log-group:/ecs/interview-runtime:*"
    },
    {
      "Sid": "XRayWrite",
      "Effect": "Allow",
      "Action": ["xray:PutTraceSegments", "xray:PutTelemetryRecords"],
      "Resource": "*"
    },
    {
      "Sid": "ECSExecSSM",
      "Effect": "Allow",
      "Action": [
        "ssmmessages:CreateControlChannel",
        "ssmmessages:CreateDataChannel",
        "ssmmessages:OpenControlChannel",
        "ssmmessages:OpenDataChannel"
      ],
      "Resource": "*"
    }
  ]
}
```

### 7.2 ECS Execution Role (interview-runtime-execution-role)

Trust policy: Same as task role (ecs-tasks.amazonaws.com).

Permissions:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ECRPull",
      "Effect": "Allow",
      "Action": [
        "ecr:GetAuthorizationToken",
        "ecr:BatchCheckLayerAvailability",
        "ecr:GetDownloadUrlForLayer",
        "ecr:BatchGetImage"
      ],
      "Resource": "*"
    },
    {
      "Sid": "LogGroupCreate",
      "Effect": "Allow",
      "Action": ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:us-east-1:{account_id}:log-group:/ecs/interview-runtime:*"
    },
    {
      "Sid": "SecretsForEnvInjection",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/db-credentials-*"
      ]
    }
  ]
}
```

### 7.3 Cross-Service Role (interview-runtime-to-platform-api)

Trust policy:
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "AWS": "arn:aws:iam::{account_id}:role/interview-runtime-task-role"
    },
    "Action": "sts:AssumeRole"
  }]
}
```

Permissions: Scoped to platform-api internal endpoints (report submission, resume lookup).

---

## 8. AWS WAF

### 8.1 WebACL Configuration

| Parameter | Value |
|---|---|
| Name | interview-runtime-waf |
| Scope | Regional (attached to ALB) |
| Default action | Allow |
| CloudWatch metrics | Enabled |
| Sampled requests | Enabled |

### 8.2 Rules

| Priority | Rule | Type | Action |
|---|---|---|---|
| 1 | IPRateLimit | Rate-based (1000 req/5min per IP) | Block |
| 2 | AWSManagedRulesSQLiRuleSet | Managed rule group | Block |
| 3 | AWSManagedRulesCommonRuleSet | Managed rule group (XSS, size constraints) | Block |
| 4 | AWSManagedRulesKnownBadInputsRuleSet | Managed rule group | Block |
| 5 | BodySizeLimit | Size constraint (> 2 MB body) | Block |

---

## 9. Amazon ECR

### 9.1 Repository Configuration

| Parameter | Value |
|---|---|
| Repository name | interview-runtime |
| Image tag mutability | Immutable |
| Scan on push | Enabled (Inspector) |
| Encryption | AES-256 (AWS managed) |
| Lifecycle policy | Keep last 10 tagged images; expire untagged after 7 days |

### 9.2 Image Scanning

| Finding Severity | Gate |
|---|---|
| Critical | Block deployment |
| High | Block deployment |
| Medium | Warning (review required) |
| Low/Informational | Log only |

---

## 10. AWS KMS

interview-runtime uses AWS-managed keys (no CMKs required):

| Service | Key | Key ID |
|---|---|---|
| RDS | aws/rds | AWS managed |
| S3 | SSE-S3 (AES-256) | AWS managed |
| Secrets Manager | aws/secretsmanager | AWS managed |
| CloudWatch Logs | Service-managed | AWS managed |

Custom CMK is not required at current scale. If data classification changes or regulatory requirements mandate customer-managed keys, a dedicated CMK per data class will be created.

---

## 11. Parameter Store Paths

Non-secret configuration stored in SSM Parameter Store:

| Path | Type | Value |
|---|---|---|
| /interview-runtime/config/cognito-user-pool-id | String | Cognito User Pool ID |
| /interview-runtime/config/cognito-app-client-id | String | Cognito App Client ID |
| /interview-runtime/config/audio-bucket-name | String | S3 bucket name |
| /interview-runtime/config/d2-api-base-url | String | platform-api internal URL |
| /interview-runtime/config/max-sessions-per-task | String | 50 |
| /interview-runtime/config/max-turns-per-session | String | 30 |

---

## 12. Resource Tags

All infrastructure resources tagged with:

| Tag Key | Value |
|---|---|
| Project | debut |
| Service | interview-runtime |
| Environment | shared |
| Owner | interview-team |
| ManagedBy | cdk |
| CostCenter | interview |
