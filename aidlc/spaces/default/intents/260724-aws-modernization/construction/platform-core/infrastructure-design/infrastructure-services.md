# Infrastructure Services — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §3 (Database and Storage), §4 (AWS Services)
- Consumes: `construction/platform-core/nfr-design/security-design.md` §3 (Encryption), §6 (Secrets Management)
- Consumes: `construction/platform-core/nfr-design/reliability-design.md` §5 (Failover), §6 (Backup/Restore)
- Consumes: `construction/platform-core/nfr-design/performance-design.md` §3 (Connection Pooling)
- Consumes: `construction/platform-core/nfr-design/scalability-design.md` §5 (Queue Decoupling)

---

## 1. Amazon RDS — PostgreSQL 16

### 1.1 Instance Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Engine | PostgreSQL 16.x | Native JSONB, GIN indexes, partial indexes; active upstream support |
| Instance class | `db.t4g.medium` (2 vCPU, 4 GB RAM) | Sufficient for 100 concurrent sessions; Graviton cost-efficiency |
| Storage | 50 GB gp3 (3000 IOPS baseline, 125 MB/s throughput) | Projected 10K users + 5M notifications year 1; gp3 separates IOPS from storage size |
| Multi-AZ | Enabled (synchronous standby) | Zero data loss on AZ failure; RTO < 120s |
| Encryption at rest | AES-256 via KMS (AWS-managed CMK `aws/rds`) | Project constraint |
| Storage autoscaling | Enabled; max 200 GB | Accommodate growth without manual intervention |
| Publicly accessible | No | Private subnet only; sg-rds restricts to sg-ecs |

### 1.2 Backup Configuration

| Parameter | Value |
|---|---|
| Automated snapshots | Daily (AWS-managed window) |
| Snapshot retention | 7 days |
| Point-in-time recovery | Enabled (continuous WAL archiving, 5-min granularity) |
| PITR retention | 7 days |
| Final snapshot on deletion | Required |
| Cross-region backup | Not required (single-region constraint) |

### 1.3 Network and Security

| Parameter | Value |
|---|---|
| Subnet group | `platform-core-db-subnet-group` (private data subnets, 2 AZs) |
| Security group | sg-rds: inbound 5432 from sg-ecs only |
| SSL enforcement | `rds.force_ssl = 1` (parameter group) |
| Certificate | RDS CA bundle (rds-ca-rsa2048-g1) |
| IAM auth | Disabled (Secrets Manager credentials preferred for connection pooling) |

### 1.4 Parameter Group

| Parameter | Value | Rationale |
|---|---|---|
| `shared_preload_libraries` | `pg_stat_statements` | Query performance monitoring |
| `log_min_duration_statement` | 1000 (ms) | Log slow queries > 1s |
| `idle_in_transaction_session_timeout` | 30000 (ms) | Kill idle-in-transaction after 30s |
| `statement_timeout` | 30000 (ms) | Server-side safety net (app uses 5s) |
| `max_connections` | 200 | Support 8 tasks x 20 connections + overhead |
| `random_page_cost` | 1.1 | gp3 SSD-appropriate cost estimate |

---

## 2. Amazon ElastiCache — Redis 7 Serverless

### 2.1 Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Engine | Redis 7.x | Atomic ops for rate limiting; pub/sub for future use |
| Deployment | ElastiCache Serverless | Auto-scales without capacity planning; managed failover |
| Cache usage limit | 1 GB (initial) | Identity cache (~150 bytes x 10K users + rate limit keys) |
| Encryption in transit | TLS enabled | ioredis `tls: { rejectUnauthorized: true }` |
| Encryption at rest | Enabled (AWS-managed CMK) | Project constraint |
| AUTH | Token-based authentication | Stored in Secrets Manager; rotatable |

### 2.2 Access Configuration

| Parameter | Value |
|---|---|
| Subnet group | ElastiCache Serverless uses VPC subnets (private data) |
| Security group | sg-redis: inbound 6379 from sg-ecs only |
| Snapshot | Serverless manages durability; not a source of truth (cache only) |

### 2.3 Key Namespaces

| Prefix | Purpose | TTL | Size Estimate |
|---|---|---|---|
| `identity:{cognito_sub}` | User identity mapping cache | 300s | ~150 bytes per entry |
| `ratelimit:{scope}:{key}` | Rate limiting counters | 60s | ~16 bytes per counter |

---

## 3. Amazon SQS

### 3.1 Primary Queue: `platform-core-events`

| Parameter | Value | Rationale |
|---|---|---|
| Type | Standard | At-least-once delivery; higher throughput than FIFO |
| Visibility timeout | 30s | Processing time for downstream consumer |
| Message retention | 14 days | Safety buffer for consumer outages |
| Max message size | 256 KB | Sufficient for serialized domain events |
| Long poll wait time | 20s | Reduce empty-response API calls |
| Receive message wait time | 20s | Long polling for cost efficiency |
| Delivery delay | 0s | Immediate delivery |

### 3.2 Dead Letter Queue: `platform-core-events-dlq`

| Parameter | Value | Rationale |
|---|---|---|
| Type | Standard | Matches source queue type |
| Max receive count | 3 | After 3 processing failures, move to DLQ |
| Message retention | 14 days | Investigation window |
| Alarm | `ApproximateNumberOfMessagesVisible > 0` | Any DLQ message triggers operator alert |

### 3.3 Queue Policy

```json
{
  "Effect": "Allow",
  "Principal": { "Service": "ecs-tasks.amazonaws.com" },
  "Action": ["sqs:SendMessage", "sqs:SendMessageBatch"],
  "Resource": "arn:aws:sqs:us-east-1:{account}:platform-core-events",
  "Condition": {
    "ArnEquals": {
      "aws:SourceArn": "arn:aws:ecs:us-east-1:{account}:task-definition/platform-core-task"
    }
  }
}
```

---

## 4. Amazon S3

### 4.1 Bucket: `{project}-platform-core-assets-{account}`

| Parameter | Value | Rationale |
|---|---|---|
| Purpose | Avatar uploads, portfolio assets | User-generated content storage |
| Encryption | SSE-S3 (AES-256) | Default encryption; cost-effective |
| Versioning | Enabled | Protect against accidental deletion |
| Public access | Blocked (all four block settings enabled) | CloudFront OAC for delivery |
| Lifecycle | Incomplete multipart uploads: abort after 7 days | Cleanup failed uploads |
| CORS | Restricted to allowed origins | Pre-signed URL uploads from browser |

### 4.2 Bucket: `{project}-platform-core-build-{account}`

| Parameter | Value |
|---|---|
| Purpose | CI/CD build artifacts, CDK assets |
| Encryption | SSE-S3 |
| Versioning | Disabled |
| Lifecycle | Delete objects older than 90 days |
| Public access | Blocked |

---

## 5. Amazon CloudFront

### 5.1 Distribution Configuration

| Parameter | Value |
|---|---|
| Origin | S3 bucket (OAC) for assets; ALB for API (future path-based routing) |
| TLS policy | `TLSv1.2_2021` (minimum TLS 1.2, prefer 1.3) |
| Certificate | ACM certificate (us-east-1) with auto-renewal |
| HTTP/2 | Enabled |
| HTTP/3 | Enabled |
| Default TTL | 86400s (static assets) |
| Price class | PriceClass_100 (North America + Europe) |
| WAF | AWS WAF WebACL (rate limiting, IP reputation, SQL injection rules) |

### 5.2 Cache Behaviors

| Path Pattern | Origin | Cache Policy | TTL |
|---|---|---|---|
| `/assets/*` | S3 bucket | CachingOptimized | 365 days (immutable hashed filenames) |
| `/avatars/*` | S3 bucket | CachingOptimized | 86400s (invalidate on change) |

---

## 6. Amazon Cognito

### 6.1 User Pool Configuration

| Parameter | Value |
|---|---|
| Name | `platform-core-user-pool` |
| Sign-in attributes | email (required, unique) |
| Password policy | Min 8 chars, require uppercase + lowercase + number + symbol |
| MFA | Optional (TOTP) |
| Account recovery | Email verification code |
| Token validity | Access: 1 hour; Refresh: 30 days; ID: 1 hour |
| Token signing | RS256 (managed key rotation) |
| Deletion protection | Enabled |

### 6.2 App Client

| Parameter | Value |
|---|---|
| Name | `platform-core-web-client` |
| Auth flows | ALLOW_USER_SRP_AUTH, ALLOW_REFRESH_TOKEN_AUTH |
| Token revocation | Enabled |
| Generate client secret | No (SPA client) |
| OAuth scopes | openid, email, profile |

---

## 7. IAM Roles and Policies

### 7.1 ECS Task Execution Role: `platform-core-execution-role`

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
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
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:us-east-1:{account}:log-group:/ecs/platform-core:*"
    },
    {
      "Effect": "Allow",
      "Action": ["secretsmanager:GetSecretValue"],
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-core/db-credentials-*",
        "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-core/redis-auth-*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": ["ssm:GetParameters", "ssm:GetParameter"],
      "Resource": "arn:aws:ssm:us-east-1:{account}:parameter/platform-core/*"
    }
  ]
}
```

### 7.2 ECS Task Role: `platform-core-task-role`

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SQSPublish",
      "Effect": "Allow",
      "Action": ["sqs:SendMessage", "sqs:SendMessageBatch", "sqs:GetQueueUrl", "sqs:GetQueueAttributes"],
      "Resource": [
        "arn:aws:sqs:us-east-1:{account}:platform-core-events",
        "arn:aws:sqs:us-east-1:{account}:platform-core-events-dlq"
      ]
    },
    {
      "Sid": "SecretsRead",
      "Effect": "Allow",
      "Action": ["secretsmanager:GetSecretValue"],
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-core/db-credentials-*",
        "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-core/redis-auth-*"
      ]
    },
    {
      "Sid": "SSMRead",
      "Effect": "Allow",
      "Action": ["ssm:GetParameter", "ssm:GetParameters"],
      "Resource": "arn:aws:ssm:us-east-1:{account}:parameter/platform-core/*"
    },
    {
      "Sid": "XRayWrite",
      "Effect": "Allow",
      "Action": ["xray:PutTraceSegments", "xray:PutTelemetryRecords", "xray:GetSamplingRules", "xray:GetSamplingTargets"],
      "Resource": "*"
    },
    {
      "Sid": "CloudWatchMetrics",
      "Effect": "Allow",
      "Action": ["cloudwatch:PutMetricData"],
      "Resource": "*",
      "Condition": {
        "StringEquals": { "cloudwatch:namespace": "platform-core" }
      }
    },
    {
      "Sid": "CloudWatchLogs",
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogGroups"],
      "Resource": "arn:aws:logs:us-east-1:{account}:log-group:/ecs/platform-core*"
    }
  ]
}
```

### 7.3 GitHub Actions OIDC Role: `platform-core-deploy-role`

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ECRPush",
      "Effect": "Allow",
      "Action": [
        "ecr:GetAuthorizationToken",
        "ecr:BatchCheckLayerAvailability",
        "ecr:GetDownloadUrlForLayer",
        "ecr:BatchGetImage",
        "ecr:PutImage",
        "ecr:InitiateLayerUpload",
        "ecr:UploadLayerPart",
        "ecr:CompleteLayerUpload"
      ],
      "Resource": "arn:aws:ecr:us-east-1:{account}:repository/platform-core"
    },
    {
      "Sid": "ECSUpdate",
      "Effect": "Allow",
      "Action": [
        "ecs:UpdateService",
        "ecs:DescribeServices",
        "ecs:DescribeTaskDefinition",
        "ecs:RegisterTaskDefinition",
        "ecs:DeregisterTaskDefinition",
        "ecs:DescribeTasks",
        "ecs:ListTasks"
      ],
      "Resource": "*",
      "Condition": {
        "StringEquals": { "ecs:cluster": "arn:aws:ecs:us-east-1:{account}:cluster/platform-core-cluster" }
      }
    },
    {
      "Sid": "PassRole",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::{account}:role/platform-core-execution-role",
        "arn:aws:iam::{account}:role/platform-core-task-role"
      ]
    },
    {
      "Sid": "CDKDeploy",
      "Effect": "Allow",
      "Action": ["cloudformation:*"],
      "Resource": "arn:aws:cloudformation:us-east-1:{account}:stack/PlatformCore*/*"
    },
    {
      "Sid": "CDKAssets",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:ListBucket"],
      "Resource": [
        "arn:aws:s3:::{project}-platform-core-build-{account}",
        "arn:aws:s3:::{project}-platform-core-build-{account}/*"
      ]
    }
  ]
}
```

Trust policy:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Federated": "arn:aws:iam::{account}:oidc-provider/token.actions.githubusercontent.com" },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:{org}/{repo}:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

---

## 8. Secrets Manager and Parameter Store

### 8.1 Secrets Manager Secrets

| Secret Path | Contents | Rotation |
|---|---|---|
| `platform-core/db-credentials` | `{ "username", "password", "host", "port", "dbname" }` | 90-day automatic rotation via Lambda |
| `platform-core/redis-auth` | `{ "token" }` | 90-day automatic rotation |

### 8.2 SSM Parameter Store Parameters

| Parameter Path | Type | Value Description |
|---|---|---|
| `/platform-core/cognito-pool-id` | String | Cognito User Pool ID |
| `/platform-core/cognito-client-ids` | StringList | Comma-separated app client IDs |
| `/platform-core/sqs-queue-url` | String | SQS queue URL |
| `/platform-core/cors-origins` | StringList | Allowed CORS origins |
| `/platform-core/otel-endpoint` | String | ADOT collector endpoint (localhost:4318) |
| `/platform-core/db-name` | String | PostgreSQL database name |

---

## 9. VPC Endpoints

| Service | Type | Subnet | Rationale |
|---|---|---|---|
| `com.amazonaws.us-east-1.sqs` | Interface | Private Application | Outbox relay; avoid NAT cost |
| `com.amazonaws.us-east-1.secretsmanager` | Interface | Private Application | Secret retrieval at startup/rotation |
| `com.amazonaws.us-east-1.ssm` | Interface | Private Application | Parameter retrieval at startup |
| `com.amazonaws.us-east-1.ecr.api` | Interface | Private Application | ECR API calls for image pull |
| `com.amazonaws.us-east-1.ecr.dkr` | Interface | Private Application | ECR Docker layer download |
| `com.amazonaws.us-east-1.s3` | Gateway | Route table | ECR layer cache; CDK assets; free |
| `com.amazonaws.us-east-1.logs` | Interface | Private Application | CloudWatch log shipping |
| `com.amazonaws.us-east-1.monitoring` | Interface | Private Application | CloudWatch metrics |
| `com.amazonaws.us-east-1.xray` | Interface | Private Application | X-Ray trace export |

All Interface Endpoints:
- Private DNS enabled
- Security group: sg-vpce (inbound 443 from sg-ecs)
- Deployed in both AZs for HA

---

## 10. Amazon ECR

### 10.1 Repository Configuration

| Parameter | Value |
|---|---|
| Repository | `platform-core` |
| Image tag mutability | Immutable (prevent tag overwrite) |
| Scan on push | Enabled (Basic scanning) |
| Encryption | AES-256 (ECR-managed) |
| Lifecycle policy | Keep last 20 images; expire untagged after 7 days |

### 10.2 Lifecycle Policy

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
      "description": "Keep last 20 tagged images",
      "selection": {
        "tagStatus": "tagged",
        "tagPrefixList": ["sha-"],
        "countType": "imageCountMoreThan",
        "countNumber": 20
      },
      "action": { "type": "expire" }
    }
  ]
}
```

---

## 11. AWS KMS

| Key | Purpose | Rotation |
|---|---|---|
| `aws/rds` (AWS-managed) | RDS storage encryption | Annual (automatic) |
| `aws/elasticache` (AWS-managed) | ElastiCache at-rest encryption | AWS-managed |
| `aws/secretsmanager` (AWS-managed) | Secrets Manager envelope encryption | AWS-managed |

No customer-managed CMKs required at this stage. AWS-managed keys provide automatic rotation and reduce operational overhead for a 2-person team.

---

## 12. Resource Tagging Strategy

All resources are tagged consistently for cost allocation and operational identification:

| Tag Key | Value | Purpose |
|---|---|---|
| `Project` | `aws-debut` | Cost allocation |
| `Service` | `platform-core` | Service identification |
| `Environment` | `shared` | Single shared environment (project constraint) |
| `Owner` | `platform-team` | Ownership for alerts |
| `ManagedBy` | `cdk` | IaC tracking |
| `CostCenter` | `engineering` | Budget allocation |
