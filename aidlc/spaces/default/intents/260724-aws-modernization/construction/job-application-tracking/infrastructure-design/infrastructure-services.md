# Infrastructure Services — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | AWS service selections, cost estimates, instance sizing |
| `construction/job-application-tracking/nfr-design/security-design.md` | Encryption, IAM policies, Secrets Manager paths, S3 bucket policy |
| `construction/job-application-tracking/nfr-design/performance-design.md` | Connection pooling, no ElastiCache, statement timeout |
| `construction/job-application-tracking/nfr-design/scalability-design.md` | SQS queues, EventBridge rules, auto-scaling |
| `construction/job-application-tracking/nfr-design/reliability-design.md` | Multi-AZ, backup/restore, failover |
| `inception/application-design/services.md` | S2 platform-api service architecture |

---

## 1. Amazon RDS PostgreSQL

### 1.1 Instance Configuration

| Property | Value | Rationale |
|---|---|---|
| Engine | PostgreSQL 16.x | JSONB, GIN indexes, CHECK constraints per functional design |
| Instance class | db.t4g.medium (2 vCPU, 4 GB RAM) | Sufficient for < 100K rows; burstable for off-peak cost savings |
| Storage | 20 GB gp3 (3000 IOPS baseline, 125 MB/s throughput) | Projected 326 MB Year 1; 20 GB minimum with auto-expansion |
| Storage autoscaling | Enabled, max 100 GB | Prevents storage exhaustion without pre-provisioning |
| Multi-AZ | Enabled (synchronous standby) | Zero data loss on failover; < 30s RTO |
| Encryption | Enabled (aws/rds managed KMS key) | AES-256 at rest per SEC-JAT-DATA-01 |
| Automated backups | 7-day retention, 03:00-04:00 UTC window | RPO 5 min (PITR) per reliability design |
| Parameter group | Custom: `statement_timeout=5000`, `idle_in_transaction_session_timeout=10000` | Query safety per performance design |
| Subnet group | Isolated subnets (10.0.20.0/24, 10.0.21.0/24) | No internet access; only reachable from private subnets |
| Security group | sg-rds: inbound 5432/tcp from sg-platform-api only | Least-privilege network access |
| SSL | Enforced (`rds.force_ssl=1`) | All connections require TLS per SEC-JAT-DATA |
| Max connections | 200 (default for db.t4g.medium) | 160 used by 8 max tasks (20/task) + 40 reserved |

### 1.2 Connection Configuration

```
Host: platform-db.xxxxxxx.us-east-1.rds.amazonaws.com
Port: 5432
Database: platform_api
Schema: job_tracking (module-owned, exclusive DDL authority)
SSL Mode: verify-full (RDS CA bundle)
Pool per task: max=20, min=5, idle_timeout=10s, acquire_timeout=3s
```

### 1.3 Monitoring

| Metric | Alarm Threshold | Action |
|---|---|---|
| FreeableMemory | < 256 MB for 5 min | Warning: investigate query patterns |
| CPUUtilization | > 80% for 10 min | Warning: consider read replica or instance upgrade |
| DatabaseConnections | > 180 for 5 min | Critical: approaching max_connections |
| FreeStorageSpace | < 5 GB | Warning: check storage growth rate |
| ReadLatency / WriteLatency | > 20ms for 5 min | Warning: investigate IOPS |

---

## 2. Amazon S3 (Attachment Storage)

### 2.1 Bucket Configuration

| Property | Value |
|---|---|
| Bucket name | `platform-api-attachments-${ACCOUNT_ID}-us-east-1` |
| Region | us-east-1 |
| Versioning | Disabled (attachments are immutable PDFs) |
| Encryption | SSE-S3 (AES-256, AWS-managed keys) |
| Public access | All blocked (Block Public Access enabled) |
| Object lock | Disabled |
| Access logging | Enabled to `platform-api-access-logs` bucket |

### 2.2 Object Key Structure

```
attachments/{posting_id}/{snapshot_id}.pdf
```

UUID v4 prefix ensures uniform S3 partition distribution.

### 2.3 Bucket Policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyUnencryptedUploads",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::platform-api-attachments-ACCOUNT-us-east-1/attachments/*",
      "Condition": {
        "StringNotEquals": {
          "s3:x-amz-server-side-encryption": "AES256"
        }
      }
    },
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": [
        "arn:aws:s3:::platform-api-attachments-ACCOUNT-us-east-1",
        "arn:aws:s3:::platform-api-attachments-ACCOUNT-us-east-1/*"
      ],
      "Condition": {
        "Bool": { "aws:SecureTransport": "false" }
      }
    },
    {
      "Sid": "AllowOnlyTaskRole",
      "Effect": "Deny",
      "NotPrincipal": {
        "AWS": "arn:aws:iam::ACCOUNT:role/platform-api-task-role"
      },
      "Action": "s3:*",
      "Resource": "arn:aws:s3:::platform-api-attachments-ACCOUNT-us-east-1/attachments/*",
      "Condition": {
        "StringNotEquals": {
          "aws:PrincipalServiceName": "s3.amazonaws.com"
        }
      }
    }
  ]
}
```

### 2.4 VPC Access

| Endpoint | Type | Cost |
|---|---|---|
| S3 Gateway Endpoint | Gateway (route table) | Free |

---

## 3. Amazon SQS

### 3.1 Queue Definitions

| Queue | Type | Visibility Timeout | Retention | Max Receive | DLQ |
|---|---|---|---|---|---|
| `job-tracking-import-requests` | Standard | 120s | 4 days | 3 | `job-tracking-import-dlq` |
| `job-tracking-import-results` | Standard | 30s | 4 days | 3 | `job-tracking-import-dlq` |
| `job-tracking-import-dlq` | Standard | N/A | 14 days | N/A | None (terminal) |

### 3.2 Queue Configuration Details

```json
{
  "QueueName": "job-tracking-import-requests",
  "Attributes": {
    "VisibilityTimeout": "120",
    "MessageRetentionPeriod": "345600",
    "ReceiveMessageWaitTimeSeconds": "20",
    "SqsManagedSseEnabled": "true",
    "RedrivePolicy": "{\"deadLetterTargetArn\":\"arn:aws:sqs:us-east-1:ACCOUNT:job-tracking-import-dlq\",\"maxReceiveCount\":3}"
  }
}
```

### 3.3 VPC Access

| Endpoint | Type | Cost |
|---|---|---|
| SQS Interface Endpoint | Interface (PrivateLink) | ~$7/month per AZ |

---

## 4. Amazon EventBridge

### 4.1 Scheduled Rules

| Rule Name | Schedule | Target | Input |
|---|---|---|---|
| `job-tracking-draft-expiration` | `rate(1 hour)` | ECS RunTask | `{"command": ["node", "dist/jobs/expire-drafts.js"]}` |
| `job-tracking-rejected-cleanup` | `cron(0 3 * * ? *)` | ECS RunTask | `{"command": ["node", "dist/jobs/cleanup-rejected.js"]}` |
| `job-tracking-folder-reconcile` | `rate(6 hours)` | ECS RunTask | `{"command": ["node", "dist/jobs/reconcile-folders.js"]}` |
| `job-tracking-s3-orphan-cleanup` | `rate(7 days)` | ECS RunTask | `{"command": ["node", "dist/jobs/cleanup-s3-orphans.js"]}` |

### 4.2 EventBridge IAM Role

EventBridge requires a role to invoke ECS RunTask:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "ecs:RunTask",
      "Resource": "arn:aws:ecs:us-east-1:ACCOUNT:task-definition/platform-api:*",
      "Condition": {
        "ArnEquals": {
          "ecs:cluster": "arn:aws:ecs:us-east-1:ACCOUNT:cluster/platform-cluster"
        }
      }
    },
    {
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::ACCOUNT:role/platform-api-task-role",
        "arn:aws:iam::ACCOUNT:role/platform-api-execution-role"
      ]
    }
  ]
}
```

---

## 5. AWS WAF

### 5.1 WebACL Configuration (Attached to ALB)

| Rule | Priority | Action | Configuration |
|---|---|---|---|
| AWSManagedRulesCommonRuleSet | 1 | Block | Default protections (XSS, bad bots, etc.) |
| AWSManagedRulesSQLiRuleSet | 2 | Block | SQL injection detection |
| Rate-based rule | 3 | Block (429) | 100 requests per IP per 5-minute window |
| IP reputation list | 4 | Block | AWS managed malicious IP list |
| Custom body size limit | 5 | Block | Body > 256 KB rejected |

### 5.2 WAF Logging

| Property | Value |
|---|---|
| Log destination | CloudWatch Logs: `aws-waf-logs-platform-api` |
| Retention | 30 days |
| Filtered fields | Block actions only (reduce volume) |

---

## 6. AWS Secrets Manager

### 6.1 Secret Definitions

| Secret Path | Content | Rotation |
|---|---|---|
| `platform-api/db-credentials` | `{"username": "...", "password": "..."}` | 30-day automatic via Lambda |
| `platform-api/db-host` | RDS endpoint (SSM Parameter Store instead) | Manual on failover |

### 6.2 SSM Parameter Store

| Parameter Path | Type | Value Source |
|---|---|---|
| `/platform-api/db-host` | String | RDS endpoint |
| `/platform-api/db-name` | String | `platform_api` |
| `/platform-api/jwks-uri` | String | Cognito JWKS URL |
| `/platform-api/jwt-issuer` | String | Cognito User Pool URL |
| `/platform-api/jwt-audience` | String | `platform-api` |
| `/platform-api/attachment-bucket` | String | S3 bucket name |
| `/platform-api/import-queue-url` | String | SQS queue URL |
| `/platform-api/allowed-origins` | String | Frontend URL (comma-separated) |

### 6.3 Rotation Configuration

```json
{
  "SecretId": "platform-api/db-credentials",
  "RotationLambdaARN": "arn:aws:lambda:us-east-1:ACCOUNT:function:rds-secret-rotation",
  "RotationRules": {
    "AutomaticallyAfterDays": 30
  }
}
```

---

## 7. IAM Roles and Policies

### 7.1 ECS Task Execution Role

**Purpose**: Allows ECS agent to pull images and inject secrets at task launch.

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
      "Sid": "LogCreation",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents",
        "logs:CreateLogGroup"
      ],
      "Resource": "arn:aws:logs:us-east-1:ACCOUNT:log-group:/ecs/platform-api*"
    },
    {
      "Sid": "SecretInjection",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:platform-api/db-credentials-*"
    },
    {
      "Sid": "SSMRead",
      "Effect": "Allow",
      "Action": "ssm:GetParameters",
      "Resource": "arn:aws:ssm:us-east-1:ACCOUNT:parameter/platform-api/*"
    }
  ]
}
```

### 7.2 ECS Task Role

**Purpose**: Runtime permissions for the application container.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "S3AttachmentAccess",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:DeleteObject",
        "s3:HeadObject",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::platform-api-attachments-ACCOUNT-us-east-1",
        "arn:aws:s3:::platform-api-attachments-ACCOUNT-us-east-1/attachments/*"
      ]
    },
    {
      "Sid": "SQSSendReceive",
      "Effect": "Allow",
      "Action": [
        "sqs:SendMessage",
        "sqs:ReceiveMessage",
        "sqs:DeleteMessage",
        "sqs:GetQueueAttributes"
      ],
      "Resource": [
        "arn:aws:sqs:us-east-1:ACCOUNT:job-tracking-import-requests",
        "arn:aws:sqs:us-east-1:ACCOUNT:job-tracking-import-results"
      ]
    },
    {
      "Sid": "XRayTracing",
      "Effect": "Allow",
      "Action": [
        "xray:PutTraceSegments",
        "xray:PutTelemetryRecords",
        "xray:GetSamplingRules",
        "xray:GetSamplingTargets"
      ],
      "Resource": "*"
    },
    {
      "Sid": "CloudWatchMetrics",
      "Effect": "Allow",
      "Action": "cloudwatch:PutMetricData",
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "cloudwatch:namespace": "platform-api/job-tracking"
        }
      }
    },
    {
      "Sid": "SecretsManagerRead",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:platform-api/db-credentials-*"
    }
  ]
}
```

### 7.3 Trust Policies

| Role | Trusted Principal |
|---|---|
| platform-api-execution-role | `ecs-tasks.amazonaws.com` |
| platform-api-task-role | `ecs-tasks.amazonaws.com` |
| eventbridge-scheduler-role | `scheduler.amazonaws.com` |
| github-actions-deploy-role | `sts.amazonaws.com` (OIDC federation with GitHub) |

---

## 8. AWS X-Ray

### 8.1 Configuration

| Property | Value |
|---|---|
| Collection method | ADOT sidecar container in task definition |
| Protocol | OTLP HTTP on localhost:4318 |
| Sampling (normal) | 5% of requests |
| Sampling (errors) | 100% of 4xx/5xx responses |
| Service map | Automatic from instrumented spans |

### 8.2 ADOT Collector Config

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318

processors:
  batch:
    timeout: 5s
    send_batch_size: 256

exporters:
  awsxray:
    region: us-east-1

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [awsxray]
```

---

## 9. Amazon ECR

### 9.1 Repository Configuration

| Property | Value |
|---|---|
| Repository name | `platform-api` |
| Image tag mutability | Immutable |
| Scan on push | Enabled (Basic scanning) |
| Encryption | AES-256 (AWS-managed) |
| Lifecycle policy | Keep last 30 images; expire untagged after 7 days |

### 9.2 Lifecycle Policy

```json
{
  "rules": [
    {
      "rulePriority": 1,
      "description": "Expire untagged images after 7 days",
      "selection": {
        "tagStatus": "untagged",
        "countType": "sinceImagePushed",
        "countUnit": "days",
        "countNumber": 7
      },
      "action": { "type": "expire" }
    },
    {
      "rulePriority": 2,
      "description": "Keep only last 30 tagged images",
      "selection": {
        "tagStatus": "tagged",
        "tagPrefixList": ["v", "sha-"],
        "countType": "imageCountMoreThan",
        "countNumber": 30
      },
      "action": { "type": "expire" }
    }
  ]
}
```

---

## 10. Cost Summary (Monthly Estimate at Steady State)

| Service | Configuration | Estimated Cost |
|---|---|---|
| ECS Fargate (2 tasks baseline) | 0.5 vCPU + 1GB ARM64 x 2 x 730h | ~$30 |
| RDS PostgreSQL (db.t4g.medium Multi-AZ) | On-demand pricing | ~$120 |
| S3 (< 10 GB attachments) | Storage + requests | ~$1 |
| ALB | Fixed + LCU hours | ~$20 |
| NAT Gateway | Fixed + data processing | ~$35 |
| SQS (< 1M requests/month) | Standard queue | ~$1 |
| Secrets Manager (1 secret) | Per secret + API calls | ~$1 |
| CloudWatch + X-Ray | Logs (2 GB/month) + metrics + traces | ~$15 |
| WAF | WebACL + rules + requests | ~$10 |
| VPC Endpoints (3 Interface) | Per AZ per hour | ~$22 |
| ECR | Storage (< 5 GB) | ~$1 |
| EventBridge | Rule invocations | < $1 |
| **Total** | | **~$257/month** |
