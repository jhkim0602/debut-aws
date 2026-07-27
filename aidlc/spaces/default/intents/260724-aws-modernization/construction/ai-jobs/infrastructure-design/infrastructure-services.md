# Infrastructure Services — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (AWS services selection)
- Consumes: `construction/ai-jobs/nfr-design/security-design.md` (IAM policies, encryption, VPC endpoints)
- Consumes: `construction/ai-jobs/nfr-design/scalability-design.md` (DynamoDB, SQS, S3 configuration)
- Consumes: `construction/ai-jobs/nfr-design/reliability-design.md` (backup, PITR, multi-AZ)

---

## 1. Amazon SQS — Job Command Queue

### 1.1 Queue Configuration

| Attribute | ai-jobs-queue | ai-jobs-dlq |
|---|---|---|
| Queue type | Standard | Standard |
| Visibility timeout | 300 seconds (5 min) | N/A |
| Message retention | 14 days | 14 days |
| Receive wait time (long poll) | 20 seconds | N/A (polled by operator tooling) |
| Max message size | 256 KB | 256 KB |
| Encryption | SSE-SQS (AWS-managed) | SSE-SQS (AWS-managed) |
| Max receive count | 3 | N/A (terminal) |
| Dead-letter queue | ai-jobs-dlq | None |
| Redrive allow policy | Allow U2 task role only | N/A |

### 1.2 Queue Policy (Resource-Based)

```typescript
// infra/constructs/ai-jobs-queue.ts
queue.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'AllowU2Send',
  effect: iam.Effect.ALLOW,
  principals: [new iam.ArnPrincipal(u2TaskRoleArn)],
  actions: ['sqs:SendMessage'],
  resources: [queue.queueArn],
}));

queue.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'DenyUnauthorizedSend',
  effect: iam.Effect.DENY,
  principals: [new iam.AnyPrincipal()],
  actions: ['sqs:SendMessage'],
  resources: [queue.queueArn],
  conditions: {
    ArnNotEquals: { 'aws:PrincipalArn': u2TaskRoleArn },
  },
}));

queue.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'EnforceSSL',
  effect: iam.Effect.DENY,
  principals: [new iam.AnyPrincipal()],
  actions: ['sqs:*'],
  resources: [queue.queueArn],
  conditions: { Bool: { 'aws:SecureTransport': 'false' } },
}));
```

### 1.3 VPC Endpoint

| Attribute | Value |
|---|---|
| Endpoint type | Interface |
| Service | `com.amazonaws.us-east-1.sqs` |
| Private DNS | Enabled |
| Subnets | All private subnets (multi-AZ) |
| Security group | VPC endpoint SG (allows 443 from worker SG) |

---

## 2. Amazon DynamoDB — LangGraph Checkpoints

### 2.1 Table: `ai_jobs_langgraph_checkpoints`

| Attribute | Value |
|---|---|
| Partition key | `thread_id` (String) — format: `{graph_name}:{job_id}` |
| Sort key | `checkpoint_ns` (String) |
| Billing mode | On-demand (PAY_PER_REQUEST) |
| TTL attribute | `ttl` (7-day expiry, epoch seconds) |
| Encryption | AWS-managed key (`aws/dynamodb`) |
| Point-in-time recovery | Enabled (35-day window) |
| Removal policy | RETAIN (prevent accidental deletion) |
| Deletion protection | Enabled |

### 2.2 Table: `ai_jobs_langgraph_writes`

| Attribute | Value |
|---|---|
| Partition key | `thread_id` (String) |
| Sort key | `write_ns` (String) |
| Billing mode | On-demand (PAY_PER_REQUEST) |
| TTL attribute | `ttl` (7-day expiry) |
| Encryption | AWS-managed key (`aws/dynamodb`) |
| Point-in-time recovery | Enabled |
| Removal policy | RETAIN |
| Deletion protection | Enabled |

### 2.3 Capacity Estimates

| Metric | Expected Value | DynamoDB Limit |
|---|---|---|
| Write throughput | ~3.3 WCU sustained (200 writes/min) | 4,000 WCU burst; auto-adapts |
| Read throughput | ~1 RCU sustained (checkpoint lookups) | 12,000 RCU burst |
| Item size | 1-10 KB typical | 400 KB max |
| Total storage | < 1 GB (TTL garbage collects) | Unlimited |

### 2.4 VPC Endpoint

| Attribute | Value |
|---|---|
| Endpoint type | Gateway |
| Service | `com.amazonaws.us-east-1.dynamodb` |
| Route tables | All private subnet route tables |
| Policy | Allow `ai-job-worker-task-role` only |

---

## 3. Amazon S3 — Object Storage

### 3.1 Snapshot Bucket

| Attribute | Value |
|---|---|
| Bucket name | `{project-prefix}-ai-jobs-snapshots` |
| Versioning | Enabled |
| Encryption | SSE-S3 (AES-256, AWS-managed) |
| Block public access | All four settings ENABLED |
| Lifecycle: current objects | Expire after 30 days |
| Lifecycle: noncurrent versions | Expire after 7 days |
| Access pattern | Read-only by ai-jobs worker (GetObject with version_id) |
| Written by | U2 (platform-api) when creating job snapshots |
| Object lock | Not enabled (lifecycle manages cleanup) |

### 3.2 Report Bucket

| Attribute | Value |
|---|---|
| Bucket name | `{project-prefix}-ai-jobs-reports` |
| Versioning | Enabled |
| Encryption | SSE-KMS (customer-managed CMK: `ai-jobs-reports-key`) |
| Block public access | All four settings ENABLED |
| Lifecycle | No auto-expiry (managed by U2 policy) |
| Access pattern | Write-only by ai-jobs worker (PutObject) |
| Read by | U2 (platform-api) for result retrieval |
| Object lock | Not enabled |

### 3.3 Bucket Policies

```typescript
// Enforce TLS on both buckets
const enforceTlsStatement = new iam.PolicyStatement({
  sid: 'EnforceTLS',
  effect: iam.Effect.DENY,
  principals: [new iam.AnyPrincipal()],
  actions: ['s3:*'],
  resources: [bucket.bucketArn, `${bucket.bucketArn}/*`],
  conditions: { Bool: { 'aws:SecureTransport': 'false' } },
});

// Snapshot bucket: deny write from ai-jobs (read-only)
snapshotBucket.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'DenyWorkerWrite',
  effect: iam.Effect.DENY,
  principals: [new iam.ArnPrincipal(aiJobWorkerTaskRoleArn)],
  actions: ['s3:PutObject', 's3:DeleteObject'],
  resources: [`${snapshotBucket.bucketArn}/*`],
}));

// Report bucket: deny delete from ai-jobs (write-only, no delete)
reportBucket.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'DenyWorkerDelete',
  effect: iam.Effect.DENY,
  principals: [new iam.ArnPrincipal(aiJobWorkerTaskRoleArn)],
  actions: ['s3:DeleteObject', 's3:DeleteObjectVersion'],
  resources: [`${reportBucket.bucketArn}/*`],
}));
```

### 3.4 VPC Endpoint

| Attribute | Value |
|---|---|
| Endpoint type | Gateway |
| Service | `com.amazonaws.us-east-1.s3` |
| Route tables | All private subnet route tables |
| Policy | Allow specific bucket ARNs for worker role |

---

## 4. Amazon Bedrock — AI Model Invocation

### 4.1 Model Configuration

| Attribute | Sonnet (Primary) | Haiku (Secondary) |
|---|---|---|
| Model ID | `anthropic.claude-sonnet-4-20250514` | `anthropic.claude-haiku-4-20250514` |
| API | Converse API | Converse API |
| Region | us-east-1 (same as deployment) | us-east-1 |
| Throughput mode | On-demand | On-demand |
| Max tokens output | 8192 (report/portfolio) | 4096 (normalization) |
| Temperature | 0.0 (deterministic) | 0.0 (deterministic) |
| Use cases | Report generation, portfolio generation, target resume | Resume normalization, job posting extraction |

### 4.2 Bedrock Access and IAM

```typescript
taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'BedrockInvoke',
  effect: iam.Effect.ALLOW,
  actions: ['bedrock:InvokeModel'],
  resources: [
    `arn:aws:bedrock:${region}::foundation-model/anthropic.claude-sonnet-4-20250514`,
    `arn:aws:bedrock:${region}::foundation-model/anthropic.claude-haiku-4-20250514`,
  ],
}));

// Explicit deny streaming (not needed; prevents misuse)
taskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'DenyBedrockStream',
  effect: iam.Effect.DENY,
  actions: ['bedrock:InvokeModelWithResponseStream'],
  resources: ['*'],
}));
```

### 4.3 VPC Endpoint

| Attribute | Value |
|---|---|
| Endpoint type | Interface |
| Service | `com.amazonaws.us-east-1.bedrock-runtime` |
| Private DNS | Enabled |
| Subnets | All private subnets (multi-AZ) |
| Security group | VPC endpoint SG (allows 443 from worker SG) |

### 4.4 Capacity and Throttling

| Metric | Expected | On-Demand Limit |
|---|---|---|
| Concurrent invocations | ~5 per task, 10-50 total | Regional limit varies |
| Requests/second | ~2 TPS sustained | Well within default quota |
| Throttle handling | SDK 3 retries with exponential backoff | Circuit breaker at 30% failure rate |
| Cost estimate | Variable per token usage | No provisioned commitment |

---

## 5. Amazon ECR — Container Registry

### 5.1 Repository Configuration

| Attribute | Value |
|---|---|
| Repository name | `ai-job-worker` |
| Tag immutability | IMMUTABLE |
| Image scan on push | Enabled (basic scanning) |
| Encryption | AES-256 (AWS-managed) |
| Lifecycle: tagged images | Keep last 10 |
| Lifecycle: untagged images | Expire after 14 days |

### 5.2 Repository Policy

```typescript
repository.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'AllowECSPull',
  effect: iam.Effect.ALLOW,
  principals: [new iam.ArnPrincipal(ecsExecutionRoleArn)],
  actions: [
    'ecr:GetDownloadUrlForLayer',
    'ecr:BatchGetImage',
    'ecr:BatchCheckLayerAvailability',
  ],
}));

repository.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'AllowCIPush',
  effect: iam.Effect.ALLOW,
  principals: [new iam.ArnPrincipal(githubActionsRoleArn)],
  actions: [
    'ecr:PutImage',
    'ecr:InitiateLayerUpload',
    'ecr:UploadLayerPart',
    'ecr:CompleteLayerUpload',
    'ecr:BatchCheckLayerAvailability',
  ],
}));
```

---

## 6. IAM Roles and Policies

### 6.1 Task Role: `ai-job-worker-task-role`

**Trust Policy**:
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

**Permissions Summary** (detailed in security-design.md):

| SID | Actions | Resources |
|---|---|---|
| SQSConsume | ReceiveMessage, DeleteMessage, ChangeMessageVisibility | `ai-jobs-queue` ARN |
| SQSDlqSend | SendMessage | `ai-jobs-dlq` ARN |
| BedrockInvoke | InvokeModel | Specific foundation-model ARNs |
| DynamoDBCheckpoints | PutItem, GetItem, UpdateItem, Query | Checkpoint table + indexes |
| S3SnapshotRead | GetObject | `snapshots/*` in snapshot bucket |
| S3ReportWrite | PutObject | `reports/*` in report bucket |
| Observability | logs:CreateLogStream, logs:PutLogEvents, xray:PutTraceSegments, xray:PutTelemetryRecords | Region-scoped |
| DenyDangerous | Explicit DENY on rds:*, iam:*, ec2:*, queue creation/deletion, s3:DeleteObject, streaming Bedrock | `*` |

### 6.2 Execution Role: `ai-job-worker-execution-role`

| Action | Resource | Purpose |
|---|---|---|
| `ecr:GetAuthorizationToken` | `*` | ECR login |
| `ecr:GetDownloadUrlForLayer` | Repository ARN | Image pull |
| `ecr:BatchGetImage` | Repository ARN | Image pull |
| `ecr:BatchCheckLayerAvailability` | Repository ARN | Image pull |
| `logs:CreateLogGroup` | Log group ARN | Create log group if missing |
| `logs:CreateLogStream` | Log group ARN | Create log stream |
| `logs:PutLogEvents` | Log group ARN | Write logs |
| `ssm:GetParameters` | ADOT config parameter ARN | Sidecar config |

---

## 7. AWS KMS — Encryption Keys

### 7.1 Customer-Managed Key: `ai-jobs-reports-key`

| Attribute | Value |
|---|---|
| Key type | Symmetric (ENCRYPT_DECRYPT) |
| Key spec | SYMMETRIC_DEFAULT |
| Key rotation | Annual (automatic) |
| Alias | `alias/ai-jobs-reports` |
| Purpose | SSE-KMS encryption for report S3 bucket |
| Key policy | Allow ai-jobs task role Encrypt, U2 task role Decrypt |

```typescript
const reportKey = new kms.Key(this, 'AiJobsReportsKey', {
  alias: 'alias/ai-jobs-reports',
  enableKeyRotation: true,
  description: 'Encrypts ai-jobs report output in S3',
  removalPolicy: RemovalPolicy.RETAIN,
});

reportKey.grantEncrypt(aiJobWorkerTaskRole);
reportKey.grantDecrypt(u2TaskRole);
```

---

## 8. Secrets Manager / Parameter Store

### 8.1 Zero-Secrets Architecture

ai-jobs uses **no secrets from Secrets Manager**. All credentials are IAM-based (ECS task role with auto-rotated STS sessions). All configuration is non-sensitive and delivered via ECS task definition environment variables.

### 8.2 SSM Parameter Store (Configuration Only)

| Parameter Path | Type | Purpose |
|---|---|---|
| `/ai-jobs/adot-config` | String | ADOT collector YAML configuration |
| `/ai-jobs/log-level` | String | Runtime log level override (optional) |

These are non-sensitive configuration values. No SecureString parameters are needed.

---

## 9. CloudWatch Logs

### 9.1 Log Group Configuration

| Attribute | Value |
|---|---|
| Log group name | `/ecs/ai-job-worker` |
| Retention | 90 days |
| Encryption | AWS-managed key |
| Stream prefix | `ai-job-worker/{container-name}/{task-id}` |

### 9.2 ADOT Sidecar Log Group

| Attribute | Value |
|---|---|
| Log group name | `/ecs/ai-job-worker/adot` |
| Retention | 14 days |
| Purpose | ADOT collector operational logs only |

---

## 10. VPC Endpoints Summary

| Service | Endpoint Type | Private DNS | Policy Scope |
|---|---|---|---|
| SQS | Interface | Enabled | ai-jobs-queue, ai-jobs-dlq ARNs |
| Bedrock Runtime | Interface | Enabled | InvokeModel on specific models |
| DynamoDB | Gateway | N/A (route table) | Checkpoint table ARNs |
| S3 | Gateway | N/A (route table) | Specific bucket ARNs |
| CloudWatch Logs | Interface | Enabled | Log group ARN |
| X-Ray | Interface | Enabled | PutTraceSegments, PutTelemetryRecords |
| ECR API | Interface | Enabled | Repository ARN |
| ECR Docker | Interface | Enabled | Layer pull |
| STS | Interface | Enabled | AssumeRole (task role credential refresh) |

**Note**: VPC endpoints are shared infrastructure provisioned at the VPC level. ai-jobs consumes existing endpoints; it does not create its own unless none exist.

---

## 11. NAT Gateway

| Attribute | Value |
|---|---|
| Purpose | External URL fetch via SafeFetchPort (job posting URLs, public resources) |
| Placement | Public subnet(s) |
| Multi-AZ | Depends on shared infrastructure decision (single NAT = AZ-dependent risk) |
| Used by ai-jobs for | Content ingestion of job posting URLs from allowlisted domains |
| Cost consideration | Shared with other services; traffic is low (~100 external fetches/min max) |

---

## 12. Resource Tagging Strategy

All ai-jobs infrastructure resources carry these tags:

| Tag Key | Value | Purpose |
|---|---|---|
| `Project` | `aws-debut` | Cost allocation |
| `Service` | `ai-job-worker` | Resource identification |
| `Unit` | `U5` | Traceability to design unit |
| `Environment` | `shared` | Single shared environment |
| `Owner` | `team` | Ownership |
| `ManagedBy` | `cdk` | IaC provenance |
| `CostCenter` | `compute` or `storage` | Cost categorization |
