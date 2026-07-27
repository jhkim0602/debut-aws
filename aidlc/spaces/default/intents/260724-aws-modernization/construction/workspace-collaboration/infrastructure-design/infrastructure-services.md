# Infrastructure Services — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Security Design | `construction/workspace-collaboration/nfr-design/security-design.md` | §3 Encryption, §5 Secrets Management, §5.3 IAM |
| Performance Design | `construction/workspace-collaboration/nfr-design/performance-design.md` | §3 Connection pooling |
| Scalability Design | `construction/workspace-collaboration/nfr-design/scalability-design.md` | §1 ECS config, §4 Partitioning |
| Reliability Design | `construction/workspace-collaboration/nfr-design/reliability-design.md` | §5 Failover, §6 Backup |
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §4 AWS Services |

---

## 1. Amazon RDS for PostgreSQL

### Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Engine | PostgreSQL 16.x | Project standard; shared with D2 platform-api |
| Instance class | db.t4g.medium (2 vCPU, 4 GiB) | ARM64 Graviton; sufficient for initial load; right-sized for 20 connections |
| Storage | gp3, 50 GiB initial, auto-scaling to 200 GiB | gp3 baseline IOPS (3000) covers workload; auto-scaling for growth |
| Multi-AZ | Disabled initially (single-AZ) | Cost optimization for shared environment; enable when RTO requires <60s failover |
| VPC subnets | Isolated subnets (10.0.20.0/24, 10.0.21.0/24) | No internet access; accessible only from application security group |
| Security group | sg-rds-postgres | Inbound TCP 5432 from sg-d2-platform-api only |
| Parameter group | Custom: `d2-pg16-params` | `max_connections=200`, `shared_buffers=1GB`, `work_mem=16MB`, `log_min_duration_statement=1000` |
| Encryption | AES-256 via KMS (aws/rds managed CMK) | SEC-DAT-02: data at rest encryption |
| Backup retention | 7 days | NFR-OPS-005: point-in-time recovery |
| Backup window | 03:00-04:00 UTC | Low traffic period |
| Maintenance window | Sun 04:00-05:00 UTC | After backup window |
| Performance Insights | Enabled (7-day retention) | Query performance monitoring |
| Enhanced Monitoring | 60-second interval | OS-level metrics |
| Deletion protection | Enabled | Prevent accidental deletion |
| CA certificate | rds-ca-rsa2048-g1 | For `sslmode=verify-full` |

### Connection Configuration

```
Application -> RDS:
  sslmode: verify-full
  sslrootcert: /app/certs/rds-ca-bundle.pem
  Pool: min=2, max=10
  connectionTimeoutMillis: 5000
  idleTimeoutMillis: 30000
  maxUses: 7500
```

### Tables Owned by workspace-collaboration

| Table | Purpose | Partitioning |
|---|---|---|
| `workspaces` | Workspace metadata and settings | None (low volume) |
| `workspace_memberships` | Member role grants and invitations | None (low volume) |
| `workspace_documents` | Yjs document state (bytea) with CAS versioning | None (low volume) |
| `workspace_document_persist_log` | Durable write audit trail | Range by `persisted_at` (monthly) |
| `workspace_chat_messages` | Workspace chat history | Range by `created_at` (monthly) |

---

## 2. Amazon ElastiCache for Redis (Future — Post-Coordination POC)

### Configuration (Deferred)

| Parameter | Value | Rationale |
|---|---|---|
| Engine | Redis 7.2.x | Socket.IO Redis adapter compatibility |
| Node type | cache.t4g.micro (initially) or Serverless | Cost-optimized for low connection count |
| Cluster mode | Disabled (single-node or Serverless) | Room broadcast does not need sharding |
| Encryption at rest | Enabled (KMS) | SEC-DAT compliance |
| Encryption in transit | Enabled (TLS) | SEC-DAT-03 |
| Auth | AUTH token via Secrets Manager | SEC-SECRET-03 |
| VPC subnets | Isolated subnets | Same as RDS isolation |
| Security group | sg-elasticache | Inbound TCP 6379 from sg-d2-platform-api |
| Backup | None (ephemeral pub-sub data) | Redis is not source of truth |

**Activation gate**: Deploy only after coordination POC validates multi-task Socket.IO broadcast via Redis adapter.

---

## 3. Amazon S3

### Persist Log Archive Bucket

| Parameter | Value | Rationale |
|---|---|---|
| Bucket name | `d2-persist-log-archive-${ACCOUNT_ID}` | Unique per account |
| Encryption | SSE-S3 (AES-256) | Cost-effective; no CMK needed for archived logs |
| Versioning | Disabled | Append-only archive; no need for object versions |
| Public access | All blocked | No public access |
| Lifecycle rules | - | See below |
| Object Lock | Disabled | Not a compliance archive |

**Lifecycle Policy**:

| Rule | Transition/Expiration | Purpose |
|---|---|---|
| Archive to Glacier | After 90 days | Cost reduction for old audit data |
| Delete | After 365 days | Retention limit |

### RDS CA Certificate Bucket

| Parameter | Value | Rationale |
|---|---|---|
| Bucket name | `d2-deployment-assets-${ACCOUNT_ID}` | Shared deployment assets |
| Purpose | Store `rds-ca-bundle.pem` for container builds | Avoid baking certs into image layers |
| Access | Read-only from ECS execution role during image build | Least privilege |

---

## 4. Amazon Cognito (Shared — Read-Only Dependency)

| Parameter | Value | Rationale |
|---|---|---|
| User Pool | Shared D2 User Pool (owned by identity module) | workspace-collaboration does not manage users |
| Usage | JWKS endpoint for JWT verification only | No direct Cognito API calls from U3 |
| JWKS URL | `https://cognito-idp.us-east-1.amazonaws.com/${POOL_ID}/.well-known/jwks.json` | RS256 key fetching |
| Token claims consumed | `sub`, `exp`, `iss`, `aud`, `kid` | Authentication verification |

workspace-collaboration has no write access to Cognito. The `PrincipalVerifierPort` adapter resolves tokens using cached JWKS.

---

## 5. AWS Secrets Manager

### Secrets Inventory

| Secret Path | Content | Rotation | Consumer |
|---|---|---|---|
| `/d2/db-credentials` | `{"username":"d2_app","password":"...","host":"...","port":5432,"dbname":"d2"}` | 90 days (Lambda rotator) | ECS Task Role |
| `/d2/redis-auth-token` | `{"token":"..."}` | 90 days (Lambda rotator) | ECS Task Role (future) |

### Rotation Configuration

```json
{
  "SecretId": "/d2/db-credentials",
  "RotationRules": {
    "AutomaticallyAfterDays": 90,
    "Duration": "2h",
    "ScheduleExpression": "rate(90 days)"
  },
  "RotationLambdaARN": "arn:aws:lambda:us-east-1:ACCOUNT:function:d2-secret-rotator"
}
```

**Application behavior on rotation**: pg-pool circuit breaker detects AUTH failure on next connection attempt, triggers reconnect with fresh credentials fetched from Secrets Manager.

---

## 6. AWS Systems Manager Parameter Store

### Parameters

| Path | Type | Value | Consumer |
|---|---|---|---|
| `/d2/cognito-pool-id` | String | Cognito User Pool ID | ECS Task (env injection) |
| `/d2/cognito-client-id` | String | Cognito App Client ID | ECS Task (env injection) |
| `/d2/cors-allowed-origins` | StringList | Comma-separated approved origins | Application CORS config |
| `/d2/feature-flags/redis-adapter` | String | `disabled` (future: `enabled`) | Feature flag for Phase 2 |

---

## 7. AWS KMS

| Key | Alias | Purpose | Key Policy |
|---|---|---|---|
| AWS-managed RDS key | `aws/rds` | RDS storage and backup encryption | RDS service access |
| AWS-managed Secrets Manager key | `aws/secretsmanager` | Secret value encryption | Secrets Manager service + task role decrypt |
| AWS-managed S3 key | `aws/s3` | S3 SSE-S3 (internal) | S3 service managed |

No customer-managed CMKs required. AWS-managed keys provide sufficient control for the single-account model.

---

## 8. IAM Roles and Policies

### ECS Task Role (`d2-platform-api-task-role`)

The task role grants runtime permissions to the running container.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SecretsAccess",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:/d2/db-credentials-*",
        "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:/d2/redis-auth-token-*"
      ]
    },
    {
      "Sid": "ParameterStoreAccess",
      "Effect": "Allow",
      "Action": "ssm:GetParameter",
      "Resource": [
        "arn:aws:ssm:us-east-1:ACCOUNT:parameter/d2/cognito-*",
        "arn:aws:ssm:us-east-1:ACCOUNT:parameter/d2/cors-*",
        "arn:aws:ssm:us-east-1:ACCOUNT:parameter/d2/feature-flags/*"
      ]
    },
    {
      "Sid": "CloudWatchMetrics",
      "Effect": "Allow",
      "Action": [
        "cloudwatch:PutMetricData"
      ],
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "cloudwatch:namespace": "D2/WorkspaceCollaboration"
        }
      }
    },
    {
      "Sid": "CloudWatchLogs",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:us-east-1:ACCOUNT:log-group:/ecs/d2-platform-api:*"
    },
    {
      "Sid": "XRayTracing",
      "Effect": "Allow",
      "Action": [
        "xray:PutTraceSegments",
        "xray:PutTelemetryRecords"
      ],
      "Resource": "*"
    },
    {
      "Sid": "S3ArchiveWrite",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject"
      ],
      "Resource": "arn:aws:s3:::d2-persist-log-archive-ACCOUNT/workspace-collaboration/*"
    }
  ]
}
```

### ECS Task Execution Role (`d2-platform-api-execution-role`)

The execution role grants ECS agent permissions for task lifecycle.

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
      "Sid": "ECRSpecificRepo",
      "Effect": "Allow",
      "Action": [
        "ecr:BatchCheckLayerAvailability",
        "ecr:GetDownloadUrlForLayer",
        "ecr:BatchGetImage"
      ],
      "Resource": "arn:aws:ecr:us-east-1:ACCOUNT:repository/d2-platform-api"
    },
    {
      "Sid": "LogsCreation",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:us-east-1:ACCOUNT:log-group:/ecs/d2-platform-api:*"
    },
    {
      "Sid": "SecretInjection",
      "Effect": "Allow",
      "Action": [
        "secretsmanager:GetSecretValue"
      ],
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:/d2/db-credentials-*"
      ]
    },
    {
      "Sid": "SSMInjection",
      "Effect": "Allow",
      "Action": [
        "ssm:GetParameters"
      ],
      "Resource": [
        "arn:aws:ssm:us-east-1:ACCOUNT:parameter/d2/cognito-*"
      ]
    }
  ]
}
```

### GitHub Actions OIDC Role (`d2-github-deploy-role`)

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
        "ecr:InitiateLayerUpload",
        "ecr:UploadLayerPart",
        "ecr:CompleteLayerUpload",
        "ecr:PutImage"
      ],
      "Resource": "arn:aws:ecr:us-east-1:ACCOUNT:repository/d2-platform-api"
    },
    {
      "Sid": "ECSDeployment",
      "Effect": "Allow",
      "Action": [
        "ecs:UpdateService",
        "ecs:DescribeServices",
        "ecs:DescribeTaskDefinition",
        "ecs:RegisterTaskDefinition",
        "ecs:DeregisterTaskDefinition",
        "ecs:ListTasks",
        "ecs:DescribeTasks"
      ],
      "Resource": [
        "arn:aws:ecs:us-east-1:ACCOUNT:service/d2-cluster/d2-platform-api",
        "arn:aws:ecs:us-east-1:ACCOUNT:task-definition/d2-platform-api:*"
      ]
    },
    {
      "Sid": "PassRoles",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::ACCOUNT:role/d2-platform-api-task-role",
        "arn:aws:iam::ACCOUNT:role/d2-platform-api-execution-role"
      ]
    },
    {
      "Sid": "ECRAuth",
      "Effect": "Allow",
      "Action": "ecr:GetAuthorizationToken",
      "Resource": "*"
    }
  ]
}
```

**Trust policy** (OIDC federation):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::ACCOUNT:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:ORG/REPO:ref:refs/heads/main"
        }
      }
    }
  ]
}
```

---

## 9. Amazon ECR

| Parameter | Value | Rationale |
|---|---|---|
| Repository name | `d2-platform-api` | One repo per deployable |
| Image scanning | On push (Enhanced scanning) | Vulnerability detection |
| Encryption | AES-256 (ECR-managed) | Default encryption |
| Image tag mutability | Immutable | Prevent tag overwrite; each deploy uses `git-sha` tag |
| Lifecycle policy | Keep last 10 tagged images; delete untagged after 1 day | Cost control |

### Lifecycle Policy

```json
{
  "rules": [
    {
      "rulePriority": 1,
      "description": "Remove untagged images after 1 day",
      "selection": {
        "tagStatus": "untagged",
        "countType": "sinceImagePushed",
        "countUnit": "days",
        "countNumber": 1
      },
      "action": { "type": "expire" }
    },
    {
      "rulePriority": 2,
      "description": "Keep only last 10 tagged images",
      "selection": {
        "tagStatus": "tagged",
        "tagPrefixList": ["sha-"],
        "countType": "imageCountMoreThan",
        "countNumber": 10
      },
      "action": { "type": "expire" }
    }
  ]
}
```

---

## 10. NAT Gateway

| Parameter | Value | Rationale |
|---|---|---|
| Count | 1 (single AZ, us-east-1a) | Cost optimization for Phase 1 |
| Elastic IP | Allocated | Stable outbound IP |
| Route table | Private subnet route table: 0.0.0.0/0 -> NAT | Outbound internet for ECS tasks |
| Usage | JWKS fetch (Cognito), AWS API calls not covered by VPC endpoints | Minimal outbound traffic |

**Phase 2**: Add second NAT Gateway in us-east-1b for multi-AZ resilience.

---

## 11. VPC Endpoints Summary

| Endpoint | Type | Subnet | Security Group | Monthly Cost Estimate |
|---|---|---|---|---|
| ecr.api | Interface | Private | sg-vpce | ~$7 |
| ecr.dkr | Interface | Private | sg-vpce | ~$7 |
| s3 | Gateway | N/A (route table) | N/A | Free |
| logs | Interface | Private | sg-vpce | ~$7 |
| secretsmanager | Interface | Private | sg-vpce | ~$7 |
| ssm | Interface | Private | sg-vpce | ~$7 |
| monitoring | Interface | Private | sg-vpce | ~$7 |

**sg-vpce** allows inbound TCP 443 from sg-d2-platform-api only.

---

## 12. Resource Tagging Strategy

| Tag Key | Value | Purpose |
|---|---|---|
| `project` | `aws-debut` | Cost allocation |
| `service` | `d2-platform-api` | Service identification |
| `unit` | `workspace-collaboration` | Unit traceability |
| `environment` | `shared` | Single environment (per project constraint) |
| `owner` | `platform-team` | Ownership |
| `managed-by` | `cdk` | IaC tool identification |
| `cost-center` | `engineering` | Cost attribution |
