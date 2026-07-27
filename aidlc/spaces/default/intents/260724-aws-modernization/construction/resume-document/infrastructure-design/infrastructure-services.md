# Infrastructure Services — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Security Design | `construction/resume-document/nfr-design/security-design.md` |
| Performance Design | `construction/resume-document/nfr-design/performance-design.md` |
| Scalability Design | `construction/resume-document/nfr-design/scalability-design.md` |
| Reliability Design | `construction/resume-document/nfr-design/reliability-design.md` |
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |

---

## 1. Amazon RDS PostgreSQL

### 1.1 Instance Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Engine | PostgreSQL 16.x (latest RDS minor) | Tech stack decision; JSONB perf, logical replication |
| Instance class | db.t4g.medium (2 vCPU, 4 GB RAM) | Burstable; sufficient for 100 concurrent at 100 RPS |
| Storage type | gp3 | Predictable IOPS independent of volume size |
| Storage size | 50 GB initial | Year-1 projection < 5 GB data; headroom for PITR |
| Storage auto-scaling | Max 200 GB | Growth safety net |
| IOPS | 3000 (gp3 baseline) | Covers 500-session expansion path |
| Throughput | 125 MB/s (gp3 baseline) | Sufficient for current scale |
| Multi-AZ | Yes (synchronous standby) | 99.9% availability; automatic failover |
| Encryption | AWS-managed KMS key (`aws/rds`) | Storage, backups, and replicas encrypted |
| Parameter group | Custom `platform-api-pg16` | Tuned for workload |
| Subnet group | Private subnets (1a, 1b) | No public access |
| Security group | `sg-rds` (inbound 5432 from sg-platform-api only) | Least-privilege network |
| CA certificate | `rds-ca-rsa2048-g1` | TLS verify-full from application |
| Maintenance window | Sun 04:00-05:00 UTC | Low-traffic window |
| Performance Insights | Enabled (7-day retention, free tier) | Query performance analysis |
| Enhanced Monitoring | 60s granularity | OS-level metrics |

### 1.2 Backup Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Automated backups | Enabled | NFR-REL-003 (RPO 24h) |
| Backup window | 03:00-04:00 UTC | Non-overlapping with maintenance |
| Retention period | 7 days | 7 recovery points |
| PITR | Enabled (continuous WAL archival) | 5-min RPO best-effort |
| Pre-migration snapshot | Manual, before every schema change | Instant rollback point |
| Cross-region backup | Not enabled | Single-region constraint |

### 1.3 PostgreSQL Parameter Tuning

| Parameter | Value | Default | Rationale |
|---|---|---|---|
| `max_connections` | 87 | 83 | 8 tasks x 10 pool + 7 admin reserve |
| `shared_buffers` | 1 GB (25% RAM) | 128 MB | Standard PostgreSQL tuning |
| `effective_cache_size` | 3 GB (75% RAM) | 4 GB | Planner hint |
| `work_mem` | 16 MB | 4 MB | JSONB sort/aggregation |
| `maintenance_work_mem` | 256 MB | 64 MB | Faster vacuum, index builds |
| `random_page_cost` | 1.1 | 4 | gp3 SSD; helps planner prefer indexes |
| `log_min_duration_statement` | 500 (ms) | -1 | Log slow queries for analysis |
| `idle_in_transaction_session_timeout` | 60000 (ms) | 0 | Prevent connection leaks |
| `statement_timeout` | 0 (app controls) | 0 | App sets 5s per-session |
| `log_connections` | on | off | Security audit trail |
| `log_disconnections` | on | off | Connection lifecycle visibility |

---

## 2. Amazon S3 (PDF Exports)

### 2.1 Bucket Configuration

| Parameter | Value |
|---|---|
| Bucket name | `{account-id}-resume-exports-us-east-1` |
| Region | us-east-1 |
| Versioning | Disabled (exports immutable; re-export creates new key) |
| Public access | All blocked (Block Public Access enabled) |
| Encryption | SSE-S3 (AES-256) default bucket encryption |
| Object ownership | BucketOwnerEnforced (ACLs disabled) |
| Transfer acceleration | Disabled (not needed; internal only) |

### 2.2 Lifecycle Rules

| Rule | Scope | Action | Rationale |
|---|---|---|---|
| Export cleanup | Prefix: `exports/` | Delete after 30 days | Prevent unbounded cost; NFR design spec |
| Incomplete multipart | All | Abort after 7 days | Cleanup failed uploads |

### 2.3 Bucket Policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyNonVPCAccess",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": [
        "arn:aws:s3:::{account}-resume-exports-us-east-1",
        "arn:aws:s3:::{account}-resume-exports-us-east-1/*"
      ],
      "Condition": {
        "StringNotEquals": {
          "aws:sourceVpce": "vpce-s3-gateway-id"
        },
        "Bool": { "aws:ViaAWSService": "false" }
      }
    },
    {
      "Sid": "DenyNonTLS",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": "arn:aws:s3:::{account}-resume-exports-us-east-1/*",
      "Condition": {
        "Bool": { "aws:SecureTransport": "false" }
      }
    }
  ]
}
```

### 2.4 Key Structure

```
{account}-resume-exports-us-east-1/
  exports/
    {userId}/
      {exportId}/
        {filename}.pdf
```

---

## 3. AWS Secrets Manager

### 3.1 Secrets Inventory

| Secret Path | Content | Rotation | Consumer |
|---|---|---|---|
| `platform-api/database` | PostgreSQL connection URL (host, port, user, password, dbname, sslmode) | 90 days (Lambda rotator) | ECS task (container secret) |
| `platform-api/internal-service` | HMAC-SHA256 signing key for service-to-service auth | 30 days (Lambda rotator) | ECS task (container secret) |

### 3.2 Rotation Configuration

| Secret | Rotation Lambda | Dual-version window | Application handling |
|---|---|---|---|
| `platform-api/database` | `SecretsManagerRDSPostgreSQLRotationSingleUser` | AWSCURRENT + AWSPREVIOUS valid during rotation | Connection pool detects auth failure, destroys pool, re-reads secret, recreates pool (max 3s interruption) |
| `platform-api/internal-service` | Custom Lambda (generate new HMAC key) | Both versions accepted for 24h | Verifier accepts AWSCURRENT or AWSPREVIOUS |

### 3.3 Secret Resource Policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Deny",
      "Principal": "*",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:PrincipalArn": [
            "arn:aws:iam::{account}:role/platform-api-task-role",
            "arn:aws:iam::{account}:role/platform-api-secret-rotation-role"
          ]
        }
      }
    }
  ]
}
```

---

## 4. AWS Systems Manager Parameter Store

### 4.1 Parameters Inventory

| Path | Type | Value Source | Consumer |
|---|---|---|---|
| `/platform-api/cognito/user-pool-id` | SecureString | Cognito stack output | ECS task environment |
| `/platform-api/cognito/client-id` | SecureString | Cognito stack output | ECS task environment |
| `/platform-api/cognito/region` | String | `us-east-1` | ECS task environment |
| `/platform-api/resume-export-bucket` | String | S3 bucket name | ECS task environment |
| `/platform-api/otel/collector-endpoint` | String | `http://localhost:4318` | ECS task environment |
| `/platform-api/log-level` | String | `info` | Runtime log level (changeable without redeploy) |

---

## 5. IAM Roles and Policies

### 5.1 ECS Task Execution Role

| Role | Purpose | Trust |
|---|---|---|
| `platform-api-execution-role` | Pull images from ECR, read secrets for container injection | `ecs-tasks.amazonaws.com` |

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ecr:GetDownloadUrlForLayer",
        "ecr:BatchGetImage",
        "ecr:GetAuthorizationToken"
      ],
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-api/database-*",
        "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-api/internal-service-*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "ssm:GetParameters",
      "Resource": "arn:aws:ssm:us-east-1:{account}:parameter/platform-api/*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:us-east-1:{account}:log-group:/ecs/platform-api:*"
    }
  ]
}
```

### 5.2 ECS Task Role (Runtime)

| Role | Purpose | Trust |
|---|---|---|
| `platform-api-task-role` | Runtime access to S3, X-Ray, CloudWatch, Secrets Manager (refresh) | `ecs-tasks.amazonaws.com` |

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "S3ResumeExports",
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::{account}-resume-exports-us-east-1/exports/*"
    },
    {
      "Sid": "S3PresignedURL",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::{account}-resume-exports-us-east-1/exports/*",
      "Condition": {
        "NumericLessThanEquals": { "s3:signatureAge": "3600000" }
      }
    },
    {
      "Sid": "SecretsRefresh",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": [
        "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-api/database-*",
        "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-api/internal-service-*"
      ]
    },
    {
      "Sid": "SSMParameters",
      "Effect": "Allow",
      "Action": "ssm:GetParameter",
      "Resource": "arn:aws:ssm:us-east-1:{account}:parameter/platform-api/*"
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
        "StringEquals": { "cloudwatch:namespace": "AWSDebut/ResumeDocument" }
      }
    },
    {
      "Sid": "CloudWatchLogs",
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:us-east-1:{account}:log-group:/ecs/platform-api:*"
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

### 5.3 GitHub Actions OIDC Role

| Role | Purpose | Trust |
|---|---|---|
| `github-actions-deploy-role` | CI/CD deployment via OIDC | GitHub OIDC provider |

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::{account}:oidc-provider/token.actions.githubusercontent.com"
      },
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

## 6. VPC Endpoints

| Service | Endpoint Type | Subnet Placement | Security Group | Purpose |
|---|---|---|---|---|
| S3 | Gateway | Route table attached | N/A (route-based) | Free; no NAT for S3 |
| ECR API | Interface | Private subnets | `sg-vpc-endpoints` | Image metadata |
| ECR Docker | Interface | Private subnets | `sg-vpc-endpoints` | Image layer pull |
| CloudWatch Logs | Interface | Private subnets | `sg-vpc-endpoints` | Log shipping |
| Secrets Manager | Interface | Private subnets | `sg-vpc-endpoints` | Secret retrieval |
| SSM | Interface | Private subnets | `sg-vpc-endpoints` | Parameter Store |
| X-Ray | Interface | Private subnets | `sg-vpc-endpoints` | Trace submission |
| STS | Interface | Private subnets | `sg-vpc-endpoints` | OIDC token exchange |

### VPC Endpoint Security Group (`sg-vpc-endpoints`)

| Direction | Port | Source/Dest | Purpose |
|---|---|---|---|
| Inbound | 443 | `sg-platform-api` | HTTPS from ECS tasks |
| Outbound | None | — | Interface endpoints are targets only |

---

## 7. Amazon Cognito (Consumed, Not Owned)

| Parameter | Value | Notes |
|---|---|---|
| User Pool | Shared (owned by auth module) | resume-document only validates JWTs |
| Integration | JWKS endpoint validation only | No Admin API calls from this module |
| JWKS URL | `https://cognito-idp.us-east-1.amazonaws.com/{poolId}/.well-known/jwks.json` | Cached 10 min; rate-limited 10 req/min |
| IAM dependency | None | No Cognito IAM permissions needed for JWKS fetch (public endpoint) |

---

## 8. Amazon CloudWatch (Detailed in monitoring-design.md)

| Resource | Configuration |
|---|---|
| Log group | `/ecs/platform-api` (30-day retention) |
| Log group (OTel) | `/ecs/platform-api/otel` (7-day retention) |
| Custom metric namespace | `AWSDebut/ResumeDocument` |
| Alarms | See monitoring-design.md |
| Dashboard | See monitoring-design.md |

---

## 9. AWS X-Ray

| Parameter | Value |
|---|---|
| Sampling rule | 5% of requests (first 1 req/s always sampled) |
| Service map | Auto-generated from trace segments |
| Groups | `platform-api-errors` (filter: `fault = true`) |
| Encryption | Default (AWS-managed key) |

---

## 10. Resource Tagging Strategy

| Tag Key | Value | Purpose |
|---|---|---|
| `Project` | `aws-debut` | Cost allocation |
| `Service` | `platform-api` | Service identification |
| `Module` | `resume-document` | Module-level tracking |
| `Environment` | `shared` | Single shared environment |
| `Owner` | `platform-team` | Ownership |
| `ManagedBy` | `cdk` | IaC identification |
| `CostCenter` | `engineering` | Billing |

---

## 11. Cost Estimation (Monthly, us-east-1)

| Service | Configuration | Estimated Cost |
|---|---|---|
| ECS Fargate (2 tasks baseline) | 0.5 vCPU + 1 GB x 2 x 730h | ~$30 |
| RDS db.t4g.medium Multi-AZ | On-demand | ~$100 |
| RDS storage (gp3, 50 GB) | Multi-AZ | ~$12 |
| S3 (exports, < 10 GB) | Standard | < $1 |
| VPC endpoints (7 interface) | $0.01/hr each + data | ~$55 |
| NAT Gateway | 1 AZ (shared) | ~$35 |
| ALB | Shared across services | ~$20 (proportional) |
| Secrets Manager (2 secrets) | $0.40/secret + API calls | < $2 |
| CloudWatch (logs + metrics) | 30-day retention | ~$15 |
| **Total estimate** | | **~$270/month** |
