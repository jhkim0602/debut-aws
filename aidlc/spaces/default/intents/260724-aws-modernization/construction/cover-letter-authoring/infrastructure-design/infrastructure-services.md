# Infrastructure Services — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` (RDS, Bedrock, Secrets Manager, KMS decisions)
- Consumes: `construction/cover-letter-authoring/nfr-design/security-design.md` (encryption, secrets architecture, IAM)
- Consumes: `construction/cover-letter-authoring/nfr-design/reliability-design.md` (backup, failover, circuit breakers)
- Consumes: `construction/cover-letter-authoring/nfr-design/performance-design.md` (connection pooling, query optimization)
- Consumes: `inception/application-design/services.md` (shared services, S2 platform-api context)

---

## 1. Amazon RDS PostgreSQL

### 1.1 Instance Configuration

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Engine | PostgreSQL 16.4 | Latest LTS; gen_random_uuid(), JSONB, partial unique indexes |
| Instance Class | db.t4g.medium | 2 vCPU, 4 GB RAM; ARM64 cost efficiency; supports 83 connections |
| Storage Type | gp3 | Baseline 3000 IOPS, 125 MB/s throughput; no provisioned IOPS needed |
| Allocated Storage | 50 GB | Initial size for all platform-api modules |
| Max Allocated Storage | 200 GB | Auto-scaling ceiling |
| Multi-AZ | Yes | Synchronous replication; automatic failover (< 120s) |
| Encryption | AWS KMS (aws/rds managed key) | AES-256; covers data, snapshots, replicas, automated backups |
| Deletion Protection | Enabled | Prevent accidental removal |
| Performance Insights | Enabled (7-day retention) | Query performance analysis at no additional cost |

### 1.2 Network Configuration

```yaml
DBSubnetGroup:
  Name: platform-api-db-subnet
  Subnets: [db-a (10.0.20.0/24), db-b (10.0.21.0/24)]

SecurityGroup: database-sg
  Ingress:
    - Protocol: tcp
      Port: 5432
      Source: platform-api-sg   # Only from application tasks
  Egress: []
```

### 1.3 Parameter Group

```yaml
ParameterGroup: platform-api-pg16
  Family: postgres16
  Parameters:
    shared_preload_libraries: pg_stat_statements
    log_min_duration_statement: 1000        # Log queries > 1s
    log_statement: none                      # Don't log all statements (PII risk)
    idle_in_transaction_session_timeout: 30000  # Kill idle-in-transaction after 30s
    statement_timeout: 60000                 # 60s max (jobs); app overrides to 10s
    max_connections: 83                      # Default for db.t4g.medium
    ssl: 1                                   # Require TLS
    ssl_min_protocol_version: TLSv1.2
    random_page_cost: 1.1                    # gp3 SSD; encourage index use
    effective_cache_size: 3GB                # 75% of 4 GB RAM
    work_mem: 16MB                           # Per-sort memory
    maintenance_work_mem: 256MB              # For VACUUM, CREATE INDEX
```

### 1.4 Backup Configuration

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Backup Window | 03:00-04:00 UTC | Lowest traffic period |
| Backup Retention | 7 days | Multiple restore points; exceeds 24h RPO requirement |
| PITR | Enabled (5-min WAL archiving) | Supports point-in-time recovery to any second |
| Copy Tags to Snapshots | Yes | Maintain resource tracking on backups |
| Maintenance Window | Sun 04:00-05:00 UTC | After backup window; low traffic |

### 1.5 Connection Configuration (Application Side)

```typescript
// Pool settings consumed by cover-letter-authoring module
{
  min: 5,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  maxLifetimeMillis: 1_800_000,    // 30 min; aligns with credential rotation
  statement_timeout: '10s',         // Per-request; jobs override to 60s
  ssl: { rejectUnauthorized: true, ca: '/app/certs/rds-ca-bundle.pem' }
}
```

---

## 2. Amazon Bedrock

### 2.1 Service Configuration

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Region | us-east-1 | Same region as application; lowest latency |
| API | ConverseStream | Native streaming for SSE coaching |
| Models | `anthropic.claude-3-haiku-20240307`, `anthropic.claude-sonnet-4-20250514` | Haiku for fast coaching (DIRECTION/DRAFT); Sonnet for quality (REFINE) |
| Access Method | IAM task role | No API keys; standard credential chain |
| VPC Access | VPC Endpoint (PrivateLink) | Avoid NAT; lower latency; private network path |

### 2.2 Model Access Configuration

```yaml
# Bedrock model access must be enabled in the account
Models:
  - ModelId: anthropic.claude-3-haiku-20240307
    Usage: DIRECTION and DRAFT coaching modes
    MaxTokens: 2048
    Temperature: 0.7
    Timeout: 30s

  - ModelId: anthropic.claude-sonnet-4-20250514
    Usage: REFINE coaching mode
    MaxTokens: 4096
    Temperature: 0.5
    Timeout: 30s
```

### 2.3 Throughput and Quotas

| Quota | Default | Required | Action if Insufficient |
|-------|---------|----------|----------------------|
| Haiku RPM (requests/min) | 50 | Sufficient for 10 streams/min | Monitor; request increase at 70% |
| Sonnet RPM | 50 | Sufficient for 5 streams/min | Monitor; request increase at 70% |
| Haiku TPM (tokens/min) | 100K | Sufficient | Monitor |
| Sonnet TPM | 100K | Sufficient | Monitor |

---

## 3. AWS Secrets Manager

### 3.1 Secret Configuration

| Secret Path | Content | Rotation | Access |
|-------------|---------|----------|--------|
| `platform-api/rds/master` | `{username, password, host, port, dbname, engine}` | 30-day automatic rotation | platform-api-task-role |

### 3.2 Rotation Configuration

```yaml
Secret:
  Name: platform-api/rds/master
  Description: RDS PostgreSQL master credentials for platform-api
  GenerateSecretString:
    SecretStringTemplate: '{"username": "platform_api"}'
    GenerateStringKey: password
    PasswordLength: 32
    ExcludeCharacters: '"@/\\'
  RotationRules:
    AutomaticallyAfterDays: 30
    Duration: 2h
  RotationLambdaArn: arn:aws:lambda:us-east-1:{account}:function:rds-secret-rotation
```

### 3.3 Application Access Pattern

```
Startup:
  1. GetSecretValue(SecretId: platform-api/rds/master)
  2. Parse JSON → build connection string
  3. Cache credentials in memory (TTL: 25 minutes)
  4. Establish connection pool

Runtime:
  - On authentication failure (28P01):
    1. Force GetSecretValue (ignore cache)
    2. If new credentials work: update cache
    3. If still fails: circuit breaker trips; alert
```

---

## 4. AWS KMS

### 4.1 Key Configuration

| Key | Type | Usage | Cost |
|-----|------|-------|------|
| `aws/rds` | AWS Managed | RDS storage encryption, snapshot encryption | Free |
| `aws/secretsmanager` | AWS Managed | Secrets Manager envelope encryption | Free |

No customer-managed CMKs are needed at current scale. AWS managed keys provide transparent encryption with no per-key monthly cost.

---

## 5. Amazon ECR

### 5.1 Repository Configuration

```yaml
Repository:
  Name: platform-api
  ImageTagMutability: IMMUTABLE       # Prevent tag overwriting
  ImageScanningConfiguration:
    ScanOnPush: true                   # Vulnerability scanning on every push
  EncryptionConfiguration:
    EncryptionType: AES256             # Server-side encryption
  LifecyclePolicy:
    Rules:
      - RulePriority: 1
        Description: Keep last 20 tagged images
        Selection:
          TagStatus: tagged
          TagPrefixList: ["v", "sha-"]
          CountType: imageCountMoreThan
          CountNumber: 20
        Action:
          Type: expire
      - RulePriority: 2
        Description: Remove untagged after 7 days
        Selection:
          TagStatus: untagged
          CountType: sinceImagePushed
          CountUnit: days
          CountNumber: 7
        Action:
          Type: expire
```

### 5.2 Image Tagging Strategy

```
{account}.dkr.ecr.us-east-1.amazonaws.com/platform-api:sha-{git-sha-short}
{account}.dkr.ecr.us-east-1.amazonaws.com/platform-api:v{semver}
```

---

## 6. IAM Roles and Policies

### 6.1 ECS Task Execution Role

```yaml
Role: platform-api-execution-role
  AssumeRolePolicy:
    Principal: ecs-tasks.amazonaws.com
    Action: sts:AssumeRole
  ManagedPolicies:
    - arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy
  InlinePolicies:
    - PolicyName: ecr-pull
      Statement:
        - Effect: Allow
          Action:
            - ecr:GetDownloadUrlForLayer
            - ecr:BatchGetImage
            - ecr:GetAuthorizationToken
          Resource: "arn:aws:ecr:us-east-1:{account}:repository/platform-api"
    - PolicyName: logs-create
      Statement:
        - Effect: Allow
          Action:
            - logs:CreateLogStream
            - logs:PutLogEvents
          Resource: "arn:aws:logs:us-east-1:{account}:log-group:/ecs/platform-api:*"
```

### 6.2 ECS Task Role (Application Permissions)

```yaml
Role: platform-api-task-role
  AssumeRolePolicy:
    Principal: ecs-tasks.amazonaws.com
    Action: sts:AssumeRole
    Condition:
      StringEquals:
        aws:SourceAccount: "{account}"
      ArnLike:
        aws:SourceArn: "arn:aws:ecs:us-east-1:{account}:*"

  InlinePolicies:
    # Bedrock — cover-letter-authoring AI coaching
    - PolicyName: bedrock-invoke
      Statement:
        - Effect: Allow
          Action:
            - bedrock:InvokeModelWithResponseStream
            - bedrock:InvokeModel
          Resource:
            - "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-haiku-20240307"
            - "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-sonnet-4-20250514"

    # Secrets Manager — database credentials
    - PolicyName: secrets-read
      Statement:
        - Effect: Allow
          Action:
            - secretsmanager:GetSecretValue
          Resource:
            - "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-api/rds/master*"

    # CloudWatch — metrics and logs
    - PolicyName: observability
      Statement:
        - Effect: Allow
          Action:
            - cloudwatch:PutMetricData
          Resource: "*"
          Condition:
            StringEquals:
              cloudwatch:namespace: "PlatformApi/Custom"
        - Effect: Allow
          Action:
            - xray:PutTraceSegments
            - xray:PutTelemetryRecords
            - xray:GetSamplingRules
            - xray:GetSamplingTargets
          Resource: "*"
        - Effect: Allow
          Action:
            - logs:CreateLogGroup
            - logs:CreateLogStream
            - logs:PutLogEvents
            - logs:DescribeLogGroups
          Resource: "arn:aws:logs:us-east-1:{account}:log-group:/ecs/platform-api*"

    # SSM — for ECS Exec debugging
    - PolicyName: ssm-exec
      Statement:
        - Effect: Allow
          Action:
            - ssmmessages:CreateControlChannel
            - ssmmessages:CreateDataChannel
            - ssmmessages:OpenControlChannel
            - ssmmessages:OpenDataChannel
          Resource: "*"
```

### 6.3 GitHub Actions OIDC Role

```yaml
Role: github-actions-deploy-role
  AssumeRolePolicy:
    Principal:
      Federated: "arn:aws:iam::{account}:oidc-provider/token.actions.githubusercontent.com"
    Action: sts:AssumeRoleWithWebIdentity
    Condition:
      StringEquals:
        token.actions.githubusercontent.com:aud: "sts.amazonaws.com"
      StringLike:
        token.actions.githubusercontent.com:sub: "repo:{org}/{repo}:ref:refs/heads/main"
  InlinePolicies:
    - PolicyName: deploy
      Statement:
        - Effect: Allow
          Action:
            - ecr:GetAuthorizationToken
          Resource: "*"
        - Effect: Allow
          Action:
            - ecr:BatchCheckLayerAvailability
            - ecr:InitiateLayerUpload
            - ecr:UploadLayerPart
            - ecr:CompleteLayerUpload
            - ecr:PutImage
          Resource: "arn:aws:ecr:us-east-1:{account}:repository/platform-api"
        - Effect: Allow
          Action:
            - ecs:UpdateService
            - ecs:DescribeServices
            - ecs:RegisterTaskDefinition
            - ecs:DescribeTaskDefinition
          Resource: "*"
          Condition:
            StringEquals:
              ecs:cluster: "arn:aws:ecs:us-east-1:{account}:cluster/aws-debut-cluster"
        - Effect: Allow
          Action:
            - iam:PassRole
          Resource:
            - "arn:aws:iam::{account}:role/platform-api-execution-role"
            - "arn:aws:iam::{account}:role/platform-api-task-role"
```

---

## 7. AWS Parameter Store (Non-Secret Configuration)

| Path | Value | Description |
|------|-------|-------------|
| `/platform-api/auth/jwks-uri` | `https://cognito-idp.us-east-1.amazonaws.com/{pool-id}/.well-known/jwks.json` | JWKS endpoint |
| `/platform-api/bedrock/region` | `us-east-1` | Bedrock region |
| `/platform-api/cors/allowed-origins` | `https://app.example.com` | CORS whitelist |
| `/platform-api/db/secret-arn` | `arn:aws:secretsmanager:...` | Secret ARN reference |

These are stored as standard SSM parameters (not SecureString) since they contain no secrets. They enable configuration changes without redeployment.

---

## 8. VPC Endpoints

### 8.1 Interface Endpoints

```yaml
VPCEndpoints:
  - ServiceName: com.amazonaws.us-east-1.ecr.dkr
    Type: Interface
    Subnets: [app-a, app-b]
    SecurityGroups: [vpce-sg]
    PrivateDnsEnabled: true

  - ServiceName: com.amazonaws.us-east-1.ecr.api
    Type: Interface
    Subnets: [app-a, app-b]
    SecurityGroups: [vpce-sg]
    PrivateDnsEnabled: true

  - ServiceName: com.amazonaws.us-east-1.secretsmanager
    Type: Interface
    Subnets: [app-a, app-b]
    SecurityGroups: [vpce-sg]
    PrivateDnsEnabled: true

  - ServiceName: com.amazonaws.us-east-1.bedrock-runtime
    Type: Interface
    Subnets: [app-a, app-b]
    SecurityGroups: [vpce-sg]
    PrivateDnsEnabled: true

  - ServiceName: com.amazonaws.us-east-1.monitoring
    Type: Interface
    Subnets: [app-a, app-b]
    SecurityGroups: [vpce-sg]
    PrivateDnsEnabled: true

  - ServiceName: com.amazonaws.us-east-1.logs
    Type: Interface
    Subnets: [app-a, app-b]
    SecurityGroups: [vpce-sg]
    PrivateDnsEnabled: true

  - ServiceName: com.amazonaws.us-east-1.xray
    Type: Interface
    Subnets: [app-a, app-b]
    SecurityGroups: [vpce-sg]
    PrivateDnsEnabled: true

  - ServiceName: com.amazonaws.us-east-1.ssmmessages
    Type: Interface
    Subnets: [app-a, app-b]
    SecurityGroups: [vpce-sg]
    PrivateDnsEnabled: true

# Gateway Endpoint (free)
  - ServiceName: com.amazonaws.us-east-1.s3
    Type: Gateway
    RouteTables: [app-route-table-a, app-route-table-b]
```

### 8.2 VPC Endpoint Security Group

```yaml
SecurityGroup: vpce-sg
  Ingress:
    - Protocol: tcp
      Port: 443
      Source: platform-api-sg    # Only from application tasks
  Egress: []
```

---

## 9. NAT Gateway

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Count | 1 (single AZ) | Cost optimization; acceptable for shared environment |
| Placement | public-a subnet | Primary AZ |
| Elastic IP | Allocated | Stable outbound IP for allowlisting |

**Note**: Single NAT Gateway is a cost trade-off. For production with strict availability requirements, deploy NAT Gateway per AZ. In this shared environment, VPC endpoints handle most AWS API traffic; NAT is primarily for JWKS fetches to Cognito and any external integrations.

---

## 10. Resource Tags

All infrastructure resources receive consistent tags:

| Tag Key | Value | Purpose |
|---------|-------|---------|
| `project` | `aws-debut` | Cost allocation |
| `service` | `platform-api` | Service identification |
| `environment` | `shared` | Single environment designation |
| `owner` | `team-debut` | Ownership |
| `managed-by` | `cdk` | IaC tracking |
| `cost-center` | `debut-modernization` | Budget tracking |
