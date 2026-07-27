# Infrastructure Services — data-contracts

## Upstream Coverage

Consumes:
- `construction/data-contracts/nfr-design/security-design.md` (IAM roles, encryption, secrets, VPC)
- `construction/data-contracts/nfr-requirements/tech-stack-decisions.md` (RDS PostgreSQL 16, Secrets Manager, OIDC, KMS)
- `inception/application-design/services.md` (overall AWS service catalog)

---

## 1. Service Inventory

| # | AWS Service | Purpose for data-contracts | Shared/Dedicated |
|---|-------------|---------------------------|------------------|
| 1 | Amazon RDS (PostgreSQL 16) | Schema storage, migration target | Shared (S2, S3, S5 consume) |
| 2 | AWS Secrets Manager | Database credentials storage and rotation | Dedicated secret path |
| 3 | AWS IAM (OIDC Provider) | Pipeline authentication via GitHub Actions | Shared OIDC provider |
| 4 | AWS IAM (Migration Role) | Least-privilege role for migration execution | Dedicated role |
| 5 | AWS KMS | Encryption at rest for RDS, Secrets Manager, Logs | Shared AWS-managed keys |
| 6 | Amazon CloudWatch Logs | Migration audit trail | Dedicated log group |
| 7 | Amazon CloudWatch Alarms | Migration failure alerting | Dedicated alarms |
| 8 | Amazon SNS | Alert notification routing | Shared topic per team |
| 9 | AWS CodeBuild | VPC-connected migration execution | Dedicated project |
| 10 | Amazon VPC (subnets, SGs, endpoints) | Network isolation | Shared VPC infrastructure |
| 11 | AWS Lambda | Secrets Manager rotation function | Dedicated rotation Lambda |

---

## 2. Amazon RDS for PostgreSQL 16

### Configuration

| Parameter | Value |
|-----------|-------|
| Engine version | 16.x (latest minor) |
| Instance class | db.t4g.medium (2 vCPU, 4 GB RAM) |
| Storage | gp3, 20 GB allocated, auto-scaling max 1 TB |
| IOPS | 3000 baseline (gp3 default) |
| Throughput | 125 MB/s baseline (gp3 default) |
| Multi-AZ | Disabled (Bolt 01); future enablement planned |
| DB name | aws_debut |
| Master username | Managed via Secrets Manager (not hardcoded) |
| Port | 5432 |
| Public access | Disabled |
| VPC | Project VPC (10.0.0.0/16) |
| Subnet group | private-db-subnets (10.0.10.0/24 AZ-a, 10.0.11.0/24 AZ-b) |
| Security group | sg-rds-data-contracts |
| Parameter group | custom-pg16-data-contracts |
| Encryption | Enabled (aws/rds managed KMS key) |
| Backup | Automated, 7-day retention, 03:00–04:00 UTC window |
| Maintenance window | Sun 04:00–05:00 UTC |
| Deletion protection | Enabled |
| Performance Insights | Enabled, 7-day retention (free tier) |
| Enhanced Monitoring | Enabled, 60s interval |
| CA certificate | rds-ca-rsa2048-g1 |
| CloudWatch Logs exports | postgresql (error log) |

### Custom Parameter Group: custom-pg16-data-contracts

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| log_statement | ddl | Audit all DDL operations |
| log_connections | on | Track connection attempts |
| log_disconnections | on | Track connection lifecycle |
| log_lock_waits | on | Detect migration lock contention |
| lock_timeout | 30000 (30s) | Prevent indefinite migration lock waits |
| statement_timeout | 300000 (5min) | Prevent runaway migration queries |
| idle_in_transaction_session_timeout | 60000 (60s) | Release idle transaction locks |
| shared_preload_libraries | pg_stat_statements | Query performance analysis |
| pg_stat_statements.track | all | Track all statement types |

### Tags

| Key | Value |
|-----|-------|
| Project | aws-debut |
| Service | data-contracts |
| Owner | platform-team |
| Purpose | schema-authority |
| Environment | shared |
| CostCenter | engineering |
| ManagedBy | cdk |

---

## 3. AWS Secrets Manager

### Secret: data-contracts/database-url

| Parameter | Value |
|-----------|-------|
| Secret name | data-contracts/database-url |
| Description | RDS PostgreSQL credentials for migration pipeline |
| Encryption | aws/secretsmanager managed KMS key |
| Rotation | Enabled |
| Rotation interval | 30 days |
| Rotation Lambda | rds-password-rotator-data-contracts |
| Rotation strategy | Single-user rotation |

### Secret Value Structure

```json
{
  "engine": "postgres",
  "host": "<rds-endpoint>.us-east-1.rds.amazonaws.com",
  "port": 5432,
  "username": "migration_runner",
  "password": "<auto-rotated-32-char>",
  "dbname": "aws_debut"
}
```

### Resource Policy

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowMigrationRoleOnly",
      "Effect": "Allow",
      "Principal": {
        "AWS": "arn:aws:iam::<account>:role/data-contracts-migration-role"
      },
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "*"
    },
    {
      "Sid": "DenyAllOthers",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:PrincipalArn": [
            "arn:aws:iam::<account>:role/data-contracts-migration-role",
            "arn:aws:iam::<account>:role/rds-password-rotator-role"
          ]
        }
      }
    }
  ]
}
```

---

## 4. AWS IAM

### 4.1 OIDC Provider (Shared)

| Parameter | Value |
|-----------|-------|
| Provider URL | https://token.actions.githubusercontent.com |
| Audience | sts.amazonaws.com |
| Thumbprints | GitHub OIDC thumbprints (auto-managed) |

### 4.2 Migration Role: data-contracts-migration-role

**Trust Policy:**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<account>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        },
        "StringLike": {
          "token.actions.githubusercontent.com:sub": "repo:<org>/<repo>:ref:refs/heads/<integration-branch>"
        }
      }
    }
  ]
}
```

**Permissions Policy:**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SecretsManagerRead",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:<account>:secret:data-contracts/database-url-*"
    },
    {
      "Sid": "CloudWatchLogsWrite",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:us-east-1:<account>:log-group:/aws/migration/data-contracts:*"
    },
    {
      "Sid": "CodeBuildStartMigration",
      "Effect": "Allow",
      "Action": [
        "codebuild:StartBuild",
        "codebuild:BatchGetBuilds"
      ],
      "Resource": "arn:aws:codebuild:us-east-1:<account>:project/data-contracts-migrate"
    }
  ]
}
```

**Session duration:** 1 hour maximum

### 4.3 CodeBuild Service Role: data-contracts-codebuild-role

**Permissions Policy:**

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SecretsManagerRead",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:<account>:secret:data-contracts/database-url-*"
    },
    {
      "Sid": "CloudWatchLogsWrite",
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": [
        "arn:aws:logs:us-east-1:<account>:log-group:/aws/migration/data-contracts:*",
        "arn:aws:logs:us-east-1:<account>:log-group:/aws/codebuild/data-contracts-migrate:*"
      ]
    },
    {
      "Sid": "VPCNetworkInterface",
      "Effect": "Allow",
      "Action": [
        "ec2:CreateNetworkInterface",
        "ec2:DescribeNetworkInterfaces",
        "ec2:DeleteNetworkInterface",
        "ec2:DescribeSubnets",
        "ec2:DescribeSecurityGroups",
        "ec2:DescribeVpcs"
      ],
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "ec2:Vpc": "arn:aws:ec2:us-east-1:<account>:vpc/<vpc-id>"
        }
      }
    },
    {
      "Sid": "ECRPull",
      "Effect": "Allow",
      "Action": [
        "ecr:GetDownloadUrlForLayer",
        "ecr:BatchGetImage",
        "ecr:GetAuthorizationToken"
      ],
      "Resource": "*"
    }
  ]
}
```

### 4.4 Rotation Lambda Role: rds-password-rotator-role

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SecretsManagerRotation",
      "Effect": "Allow",
      "Action": [
        "secretsmanager:GetSecretValue",
        "secretsmanager:PutSecretValue",
        "secretsmanager:UpdateSecretVersionStage",
        "secretsmanager:DescribeSecret"
      ],
      "Resource": "arn:aws:secretsmanager:us-east-1:<account>:secret:data-contracts/database-url-*"
    },
    {
      "Sid": "GetRandomPassword",
      "Effect": "Allow",
      "Action": "secretsmanager:GetRandomPassword",
      "Resource": "*"
    },
    {
      "Sid": "VPCNetworkInterface",
      "Effect": "Allow",
      "Action": [
        "ec2:CreateNetworkInterface",
        "ec2:DescribeNetworkInterfaces",
        "ec2:DeleteNetworkInterface"
      ],
      "Resource": "*"
    }
  ]
}
```

---

## 5. AWS KMS

All encryption uses AWS-managed keys (no customer-managed CMK at current scale):

| Key Alias | Service | Purpose |
|-----------|---------|---------|
| aws/rds | RDS | Storage volume, snapshot, and backup encryption |
| aws/secretsmanager | Secrets Manager | Secret value encryption |
| aws/logs | CloudWatch Logs | Log data encryption |

**Decision rationale**: Single team, single environment. Customer-managed CMK adds operational overhead (rotation management, cross-account sharing) without proportional security benefit. Revisit if multi-account or regulatory compliance requires it.

---

## 6. Amazon CloudWatch Logs

### Log Group: /aws/migration/data-contracts

| Parameter | Value |
|-----------|-------|
| Log group name | /aws/migration/data-contracts |
| Retention | 90 days |
| Encryption | aws/logs managed KMS key |
| Subscription | None (Bolt 01); future S3 export for cold storage |

### Log Group: /aws/codebuild/data-contracts-migrate

| Parameter | Value |
|-----------|-------|
| Log group name | /aws/codebuild/data-contracts-migrate |
| Retention | 30 days |
| Encryption | aws/logs managed KMS key |

---

## 7. Amazon SNS

### Topic: data-contracts-migration-alerts

| Parameter | Value |
|-----------|-------|
| Topic name | data-contracts-migration-alerts |
| Display name | DC Migration Alerts |
| Encryption | aws/sns managed KMS key |
| Access policy | Allow CloudWatch Alarms publish only |
| Subscriptions | Email (on-call team); Slack webhook (future) |

---

## 8. AWS CodeBuild

### Project: data-contracts-migrate

| Parameter | Value |
|-----------|-------|
| Project name | data-contracts-migrate |
| Source | CODEPIPELINE (triggered by GitHub Actions) |
| Environment | ARM_CONTAINER, aws/codebuild/amazonlinux-aarch64-standard:3.0 |
| Compute | BUILD_GENERAL1_SMALL (3 GB, 2 vCPU) |
| Timeout | 15 minutes |
| VPC | Project VPC |
| Subnets | Private subnet C (10.0.20.0/24, us-east-1a) |
| Security groups | sg-pipeline-runner |
| Service role | data-contracts-codebuild-role |
| Privileged mode | Disabled |
| Build badge | Enabled |
| CloudWatch logs | /aws/codebuild/data-contracts-migrate |

### Buildspec (inline)

```yaml
version: 0.2
phases:
  install:
    runtime-versions:
      nodejs: 22
    commands:
      - npm install -g pnpm@9
      - pnpm install --frozen-lockfile --filter data-contracts
  pre_build:
    commands:
      - export SECRET_JSON=$(aws secretsmanager get-secret-value --secret-id data-contracts/database-url --query SecretString --output text)
      - export DATABASE_URL="postgresql://$(echo $SECRET_JSON | jq -r '.username'):$(echo $SECRET_JSON | jq -r '.password')@$(echo $SECRET_JSON | jq -r '.host'):$(echo $SECRET_JSON | jq -r '.port')/$(echo $SECRET_JSON | jq -r '.dbname')?sslmode=verify-full&sslrootcert=/etc/pki/tls/certs/rds-combined-ca-bundle.pem"
      - echo "::add-mask::$DATABASE_URL"
  build:
    commands:
      - cd packages/data-contracts
      - npx drizzle-kit migrate --config drizzle.config.ts
  post_build:
    commands:
      - |
        aws logs put-log-events \
          --log-group-name /aws/migration/data-contracts \
          --log-stream-name "$(date +%Y/%m/%d)/build-$CODEBUILD_BUILD_NUMBER" \
          --log-events "[{\"timestamp\":$(date +%s000),\"message\":\"$(echo '{\"event\":\"migration.executed\",\"buildId\":\"'$CODEBUILD_BUILD_ID'\",\"outcome\":\"'$CODEBUILD_BUILD_SUCCEEDING'\"}' | base64 -w0 | base64 -d)\"}]"
```

---

## 9. AWS Lambda (Rotation)

### Function: rds-password-rotator-data-contracts

| Parameter | Value |
|-----------|-------|
| Function name | rds-password-rotator-data-contracts |
| Runtime | python3.12 |
| Architecture | arm64 |
| Memory | 128 MB |
| Timeout | 60 seconds |
| VPC | Project VPC (same subnet as RDS) |
| Security group | sg-rotation-lambda (outbound 5432 to sg-rds-data-contracts) |
| Role | rds-password-rotator-role |
| Layers | AWS SDK (built-in), psycopg2 |
| Environment | RDS_HOST, RDS_PORT, RDS_DBNAME (non-sensitive config only) |
| Trigger | Secrets Manager automatic rotation (30-day interval) |

---

## 10. VPC Endpoints

| Endpoint | Type | Subnet | Security Group | Purpose |
|----------|------|--------|----------------|---------|
| com.amazonaws.us-east-1.secretsmanager | Interface | Private C (pipeline) | sg-vpce-secretsmanager | Pipeline fetches DB credentials without NAT |
| com.amazonaws.us-east-1.logs | Interface | Private C (pipeline) | sg-vpce-logs | Audit log emission without NAT |
| com.amazonaws.us-east-1.sts | Interface | Private C (pipeline) | sg-vpce-sts | OIDC token validation without NAT |
| com.amazonaws.us-east-1.s3 | Gateway | All route tables | N/A (gateway) | CodeBuild source download, future log archival |

Each interface endpoint has private DNS enabled so AWS SDK calls resolve to the VPC endpoint automatically.

---

## 11. Secrets Manager / Parameter Store Paths

| Path | Type | Content | Rotation |
|------|------|---------|----------|
| data-contracts/database-url | Secrets Manager | JSON: host, port, username, password, dbname | 30-day Lambda rotation |
| /data-contracts/rds-endpoint | SSM Parameter Store (String) | RDS writer endpoint hostname | Manual (changes only on instance replacement) |
| /data-contracts/rds-ca-bundle-url | SSM Parameter Store (String) | S3 URL for RDS CA bundle | Manual (annual AWS CA rotation) |

---

## 12. Cost Estimate (Monthly, us-east-1)

| Service | Configuration | Estimated Cost |
|---------|---------------|----------------|
| RDS db.t4g.medium | Single-AZ, 20 GB gp3 | ~$55 |
| Secrets Manager | 1 secret, ~30 API calls/month | ~$0.40 |
| CloudWatch Logs | ~100 MB/month ingestion + 90-day retention | ~$1 |
| CodeBuild | ~20 builds/month, 5 min avg, arm1.small | ~$0.50 |
| VPC Endpoints | 3 interface endpoints | ~$22 |
| Lambda (rotation) | 12 invocations/year | ~$0.01 |
| SNS | Minimal alerts | ~$0.01 |
| **Total** | | **~$79/month** |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Status**: PENDING
