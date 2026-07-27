# Infrastructure Services: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Tech Stack Decisions | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | DynamoDB on-demand, SQS Standard/FIFO, ECS Fargate, EventBridge, Bedrock, Secrets Manager |
| Security Design | `construction/crawler-task/nfr-design/security-design.md` | IAM roles, encryption, secrets lifecycle |
| Performance Design | `construction/crawler-task/nfr-design/performance-design.md` | Connection pooling, DynamoDB access patterns |
| Scalability Design | `construction/crawler-task/nfr-design/scalability-design.md` | DynamoDB partitioning, queue architecture |
| Reliability Design | `construction/crawler-task/nfr-design/reliability-design.md` | Backup strategy, failover, circuit breakers |

---

## 1. DynamoDB: CrawlerDeduplication Table

### 1.1 Table Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Table name | `CrawlerDeduplication` | Single table for dedup records and lease management |
| Billing mode | PAY_PER_REQUEST (on-demand) | Zero cost between runs; bursty one-shot workload |
| Partition key | `pk` (String) | Composite: `SRC#{source_id}`, `HASH#{hash}`, `LEASE#active` |
| Sort key | `sk` (String) | Composite: `EXT#{ext_id}`, `META`, `CURRENT` |
| TTL attribute | `expires_at` | Auto-cleanup of dedup records older than 90 days |
| Point-in-time recovery | Enabled | RPO 1 second; 35-day retention |
| Encryption | AWS-managed SSE (`aws/dynamodb` KMS key) | SEC-DAT-001 |
| Deletion protection | Enabled | Prevent accidental deletion |

### 1.2 Global Secondary Index

| Index Name | Partition Key | Sort Key | Projection | Purpose |
|---|---|---|---|---|
| `gsi-next-crawl` | `gsi1pk` (String) | `next_crawl_at` (Number) | KEYS_ONLY | Find sources due for crawling |

### 1.3 Capacity Estimates

| Access Pattern | Estimated RCU/run | Estimated WCU/run | Peak Burst |
|---|---|---|---|
| Dedup GetItem (500 items x 2 checks) | ~500 RCU | — | 50 RCU/s |
| Dedup PutItem (250 new items) | — | ~250 WCU | 25 WCU/s |
| Lease acquire/release | 2 RCU | 2 WCU | Negligible |
| Total per daily run | ~502 RCU | ~252 WCU | Well within on-demand burst (40K) |

---

## 2. PostgreSQL (RDS Aurora Serverless v2 or RDS)

### 2.1 Shared Database Configuration

crawler-task connects to the shared PostgreSQL instance owned by data-contracts (UoW-01).

| Parameter | Value | Rationale |
|---|---|---|
| Engine | PostgreSQL 16.x (Aurora Serverless v2 or RDS db.t4g.medium) | Shared across services; final product decision in shared-infrastructure |
| Multi-AZ | Yes | RTO 60-120s automatic failover |
| Storage encryption | AES-256 via AWS KMS | SEC-DAT-002 |
| Automated backups | Daily snapshot + continuous WAL | RPO 5 min; 7-day retention |
| Connection limit | 100+ (shared instance) | crawler-task uses max 10 connections (pool) |
| SSL enforcement | `rds.force_ssl = 1` | All connections require TLS |

### 2.2 crawler-task Database Role

| Parameter | Value |
|---|---|
| Role name | `crawler_writer` |
| Authentication | Password via Secrets Manager (auto-rotated 30 days) |
| Schema access | `crawler` schema only |
| Privileges | INSERT/UPDATE on content tables; SELECT/UPDATE on crawl_source |
| Denied | ALL on `public`, `auth`, `profile` schemas; DELETE on crawl_source; CREATE on any schema |

### 2.3 Connection Parameters (from crawler-task)

| Parameter | Value |
|---|---|
| SSL mode | `verify-full` |
| CA bundle | `/app/certs/rds-combined-ca-bundle.pem` (baked into image) |
| Pool min | 2 connections |
| Pool max | 10 connections |
| Connection timeout | 10s |
| Statement timeout | 30s |
| Max idle | 300s |
| Max lifetime | 900s (task lifetime) |

---

## 3. SQS: content-ingestion-queue.fifo

### 3.1 Queue Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Queue name | `content-ingestion-queue.fifo` | FIFO for per-source message ordering |
| Queue type | FIFO | Ordered processing per source_id (MessageGroupId) |
| Visibility timeout | 300s | Consumer processing time |
| Message retention | 14 days | Sufficient for delayed processing recovery |
| Max message size | 256 KB | SQS maximum; content items validated to 64KB payload |
| Deduplication | Content-based (MessageDeduplicationId = item_id) | 5-min dedup window |
| Encryption | SSE-SQS (AES-256, AWS-managed) | SEC-DAT-003 |
| Receive wait time | 20s (long polling, consumer-side) | N/A for crawler-task (producer only) |
| Content-based deduplication | Disabled (explicit MessageDeduplicationId used) | Precise control |

### 3.2 Dead Letter Queue

| Parameter | Value |
|---|---|
| Queue name | `content-ingestion-dlq` |
| Queue type | Standard (DLQ for FIFO source) |
| Max receive count | 3 (from source queue) |
| Message retention | 14 days |
| Encryption | SSE-SQS |
| Alarm | Depth > 0 triggers P3 SNS notification |

### 3.3 Redrive Policy

```json
{
  "deadLetterTargetArn": "arn:aws:sqs:us-east-1:${Account}:content-ingestion-dlq",
  "maxReceiveCount": 3
}
```

---

## 4. EventBridge Scheduler

### 4.1 Schedule Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Schedule name | `crawler-task-daily` | Single daily execution |
| Expression | `cron(0 2 * * ? *)` | 02:00 UTC daily (low-traffic window) |
| Timezone | UTC | Consistent regardless of DST |
| Flexible window | OFF | Exact timing for predictable run windows |
| State | ENABLED | Active by default |

### 4.2 Retry Policy

| Parameter | Value |
|---|---|
| Max retry attempts | 2 |
| Max event age | 300s (5 min) |
| Failure notification | CloudWatch metric + SNS alert |

---

## 5. Bedrock (Optional Enrichment)

### 5.1 Model Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Model ID | `anthropic.claude-3-5-haiku-20241022-v1:0` | Cost-optimized for classification/tagging |
| Region | us-east-1 | Same region as task execution |
| Max tokens per request | 1024 | Sufficient for tag + summary output |
| Temperature | 0.1 | Deterministic classification |
| Budget per run | 500 calls, 500K tokens | Circuit breaker ceiling |
| Timeout per call | 15s | Prevent slow responses from blocking pipeline |
| Concurrent invocations | 3 (semaphore-bounded) | Avoid throttling; respect account limits |

### 5.2 Failure Mode

| Scenario | Behavior |
|---|---|
| Throttling (429) | Count toward circuit breaker window |
| Timeout | Count as failure; skip item enrichment |
| Budget exhausted | Skip remaining enrichments; items stored as-is |
| Model unavailable | All enrichments skipped; core pipeline unaffected |

---

## 6. Secrets Manager

### 6.1 Secret Inventory

| Secret Path | Content | Rotation | Consumer |
|---|---|---|---|
| `crawler/db-credentials` | `{"username":"crawler_writer","password":"...","host":"...","port":5432,"dbname":"..."}` | 30-day auto-rotation (Lambda rotator) | crawler-task at startup |
| `crawler/github-token` | `{"token":"ghp_..."}` (read-only scope) | Manual rotation | crawler-task (optional source fetching) |

### 6.2 Access Pattern

| Aspect | Detail |
|---|---|
| Retrieval timing | Once at task startup |
| Caching | In-memory for task lifetime (max 900s) |
| Disk persistence | Never |
| Rotation handling | Old version valid during rotation window; new task gets new version |

---

## 7. IAM Roles and Policies

### 7.1 Task Role: `crawler-task-role`

Trust policy:
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "ecs-tasks.amazonaws.com" },
    "Action": "sts:AssumeRole"
  }]
}
```

Permissions (least-privilege):

| Statement ID | Actions | Resource | Conditions |
|---|---|---|---|
| SQSAccess | `sqs:SendMessage`, `sqs:SendMessageBatch` | `arn:aws:sqs:us-east-1:${Account}:content-ingestion-queue.fifo` | — |
| DynamoDBAccess | `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:DeleteItem`, `dynamodb:Query` | `arn:aws:dynamodb:us-east-1:${Account}:table/CrawlerDeduplication`, `...table/CrawlerDeduplication/index/*` | — |
| SecretsManagerRead | `secretsmanager:GetSecretValue` | `arn:aws:secretsmanager:us-east-1:${Account}:secret:crawler/*` | — |
| BedrockInvoke | `bedrock:InvokeModel` | `arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-5-haiku-*` | — |
| CloudWatchObservability | `logs:CreateLogStream`, `logs:PutLogEvents`, `cloudwatch:PutMetricData`, `xray:PutTraceSegments`, `xray:PutTelemetryRecords` | `*` | `aws:RequestedRegion = us-east-1` |
| DenyEscalation | DENY `iam:*`, `sts:AssumeRole`, `sts:AssumeRoleWithWebIdentity` | `*` | — |

### 7.2 Task Execution Role: `crawler-task-execution-role`

Trust policy: same as task role (ecs-tasks.amazonaws.com).

| Statement ID | Actions | Resource |
|---|---|---|
| ECRPull | `ecr:GetDownloadUrlForLayer`, `ecr:BatchGetImage`, `ecr:GetAuthorizationToken` | `arn:aws:ecr:us-east-1:${Account}:repository/crawler-task` |
| LogsCreate | `logs:CreateLogGroup`, `logs:CreateLogStream`, `logs:PutLogEvents` | `arn:aws:logs:us-east-1:${Account}:log-group:/ecs/crawler-task:*` |

### 7.3 Scheduler Execution Role: `crawler-scheduler-role`

Trust policy: `scheduler.amazonaws.com`

| Statement ID | Actions | Resource | Conditions |
|---|---|---|---|
| ECSRunTask | `ecs:RunTask` | `arn:aws:ecs:us-east-1:${Account}:task-definition/crawler-task:*` | `ecs:cluster = arn:aws:ecs:us-east-1:${Account}:cluster/${ClusterName}` |
| PassRole | `iam:PassRole` | Task role ARN, Execution role ARN | — |

---

## 8. VPC Endpoints

### 8.1 Gateway Endpoints (Free)

| Endpoint | Service | Route Table |
|---|---|---|
| `vpce-dynamodb` | `com.amazonaws.us-east-1.dynamodb` | Private subnet route tables |
| `vpce-s3` | `com.amazonaws.us-east-1.s3` | Private subnet route tables |

### 8.2 Interface Endpoints (Cost-Optimized)

| Endpoint | Service | Private DNS | Rationale |
|---|---|---|---|
| `vpce-ecr-api` | `com.amazonaws.us-east-1.ecr.api` | Enabled | Image pull without NAT |
| `vpce-ecr-dkr` | `com.amazonaws.us-east-1.ecr.dkr` | Enabled | Docker layer pull |
| `vpce-secretsmanager` | `com.amazonaws.us-east-1.secretsmanager` | Enabled | Startup credential retrieval |
| `vpce-logs` | `com.amazonaws.us-east-1.logs` | Enabled | High-volume log delivery |
| `vpce-monitoring` | `com.amazonaws.us-east-1.monitoring` | Enabled | Metric publication |

**Note:** SQS and Bedrock use NAT Gateway path. SQS VPC endpoint does not support FIFO queues in all configurations. Bedrock VPC endpoint is region-dependent and evaluated separately.

---

## 9. ECR Repository

### 9.1 Configuration

| Parameter | Value |
|---|---|
| Repository name | `crawler-task` |
| Image tag mutability | IMMUTABLE |
| Image scanning | Scan on push (Basic or Enhanced via Inspector) |
| Encryption | AES-256 (AWS-managed) |
| Lifecycle policy | Keep last 10 tagged images; expire untagged after 7 days |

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
      "description": "Keep only last 10 tagged images",
      "selection": {
        "tagStatus": "tagged",
        "tagPrefixList": ["v"],
        "countType": "imageCountMoreThan",
        "countNumber": 10
      },
      "action": { "type": "expire" }
    }
  ]
}
```

---

## 10. Parameter Store Paths

| Path | Value Type | Purpose |
|---|---|---|
| `/crawler-task/sqs-queue-url` | String | Content ingestion queue URL |
| `/crawler-task/dynamodb-table` | String | Deduplication table name |
| `/crawler-task/db-host` | String | RDS endpoint (non-secret) |
| `/crawler-task/db-name` | String | Database name |
| `/crawler-task/schedule-expression` | String | Cron expression for schedule changes |
| `/crawler-task/max-concurrent-tasks` | String | Burst ceiling (default: 5) |
| `/crawler-task/enrichment-enabled` | String | Feature flag for Bedrock enrichment |

**Note:** Sensitive values (passwords, tokens) are in Secrets Manager, not Parameter Store.
