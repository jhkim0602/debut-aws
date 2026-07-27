# Infrastructure Services -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Security Design | `construction/portfolio-publishing/nfr-design/security-design.md` |
| Performance Design | `construction/portfolio-publishing/nfr-design/performance-design.md` |
| Reliability Design | `construction/portfolio-publishing/nfr-design/reliability-design.md` |
| Scalability Design | `construction/portfolio-publishing/nfr-design/scalability-design.md` |
| Logical Components | `construction/portfolio-publishing/nfr-design/logical-components.md` |

---

## 1. Amazon RDS (PostgreSQL 16)

### 1.1 Instance Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Engine | PostgreSQL 16.x | Required for `gen_random_uuid()`, partial indexes, enhanced JSONB (tech-stack-decisions.md) |
| Instance class | `db.t4g.medium` | 2 vCPU, 4 GB RAM; sufficient for 100 concurrent sessions; ARM64/Graviton cost-efficient |
| Storage | 20 GB gp3, auto-scaling to 100 GB | gp3: 3000 IOPS baseline, 125 MiB/s throughput; auto-scale avoids manual intervention |
| Multi-AZ | Enabled | Automatic failover < 120s; reliability-design.md requirement |
| Encryption | AES-256 via `aws/rds` KMS managed key | At-rest encryption; security-design.md SEC-CTRL-02 |
| Backup retention | 7 days automated | Point-in-time recovery with 5-min granularity (reliability-design.md) |
| Maintenance window | Sunday 04:00-05:00 UTC | Low-traffic window |
| Parameter group | Custom: `statement_timeout=5000`, `log_min_duration_statement=1000` | 5s query timeout; log slow queries > 1s |
| Connection limit | `max_connections` default (~83 for t4g.medium) | Budget: 60 for portfolio (6 tasks x 10) + 23 for other modules |

### 1.2 Network Configuration

| Parameter | Value |
|---|---|
| Subnet group | Private subnets (us-east-1a, us-east-1b) |
| Security group | Inbound: 5432/TCP from ECS Task SG only |
| Public access | Disabled |
| SSL enforcement | `rds.force_ssl = 1` (parameter group) |

### 1.3 CDK Definition

```typescript
const database = new rds.DatabaseInstance(this, 'PlatformDb', {
  engine: rds.DatabaseInstanceEngine.postgres({
    version: rds.PostgresEngineVersion.VER_16,
  }),
  instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MEDIUM),
  vpc,
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
  multiAz: true,
  allocatedStorage: 20,
  maxAllocatedStorage: 100,
  storageType: rds.StorageType.GP3,
  storageEncrypted: true,
  credentials: rds.Credentials.fromGeneratedSecret('platform_admin', {
    secretName: 'platform-db-credentials',
  }),
  backupRetention: Duration.days(7),
  deletionProtection: true,
  removalPolicy: RemovalPolicy.SNAPSHOT,
  monitoringInterval: Duration.seconds(60),     // Enhanced Monitoring
  enablePerformanceInsights: true,
  performanceInsightRetention: rds.PerformanceInsightRetention.DEFAULT, // 7 days free
  parameterGroup: dbParameterGroup,
});
```

---

## 2. Amazon S3 (Portfolio Assets)

### 2.1 Bucket Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Bucket name | `${stackName}-portfolio-assets` | Stack-scoped unique name |
| Region | us-east-1 | Data locality with compute |
| Encryption | SSE-S3 (AES-256) | S3-managed; no CMK overhead (security-design.md) |
| Versioning | Enabled | 30-day non-current retention for accidental delete recovery |
| Public access | Block ALL | No public bucket access; CloudFront OAC for reads |
| SSL enforcement | Bucket policy denies `aws:SecureTransport: false` | TLS required for all access |
| CORS | Allowed origin: CDN domain; PUT method for pre-signed uploads | Browser direct upload support |

### 2.2 Key Structure

```
portfolio-assets/
  {userId}/                    # UUID prefix (distributed S3 partitioning)
    {portfolioId}/             # Per-portfolio grouping (batch cleanup)
      {assetId}/               # Unique per asset (immutable addressing)
        {sanitized-filename}   # Original filename (sanitized)
```

### 2.3 Lifecycle Rules

| Rule | Condition | Action |
|---|---|---|
| Non-current version cleanup | Non-current > 30 days | Delete non-current versions |
| Delete marker cleanup | Delete marker > 7 days with no non-current versions | Remove delete marker |
| Incomplete multipart | Multipart upload > 1 day | Abort |

### 2.4 CDK Definition

```typescript
const portfolioBucket = new s3.Bucket(this, 'PortfolioAssets', {
  bucketName: `${Stack.of(this).stackName}-portfolio-assets`,
  encryption: s3.BucketEncryption.S3_MANAGED,
  enforceSSL: true,
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  versioned: true,
  removalPolicy: RemovalPolicy.RETAIN,
  lifecycleRules: [
    {
      noncurrentVersionExpiration: Duration.days(30),
      abortIncompleteMultipartUploadAfter: Duration.days(1),
    },
  ],
  cors: [{
    allowedOrigins: [`https://${cfDomain}`],
    allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.HEAD],
    allowedHeaders: ['Content-Type', 'Content-Length'],
    maxAge: 3600,
  }],
});
```

---

## 3. Amazon SQS (Generation Queue + Cleanup Queue + DLQs)

### 3.1 Generation Queue

| Parameter | Value | Rationale |
|---|---|---|
| Queue type | Standard | At-least-once delivery sufficient; ordering not required |
| Visibility timeout | 300s (5 min) | Bedrock generation can take 60-120s with retries |
| Message retention | 4 days | Recovery window for consumer outages |
| Max receive count | 3 | After 3 failed receives, move to DLQ |
| Encryption | SSE-SQS | SQS-managed encryption at rest |
| Dead letter queue | `portfolio-generation-dlq` | Failed messages for investigation |

### 3.2 Cleanup Queue

| Parameter | Value | Rationale |
|---|---|---|
| Queue type | Standard | Batch S3 deletion; order irrelevant |
| Visibility timeout | 600s (10 min) | S3 batch delete with large prefixes |
| Message retention | 4 days | Recovery window |
| Max receive count | 5 | More retries for cleanup (non-critical) |
| Encryption | SSE-SQS | Encryption at rest |
| Dead letter queue | `portfolio-cleanup-dlq` | Failed cleanup for manual review |

### 3.3 CDK Definition

```typescript
const generationDlq = new sqs.Queue(this, 'GenerationDLQ', {
  queueName: 'portfolio-generation-dlq',
  encryption: sqs.QueueEncryption.SQS_MANAGED,
  retentionPeriod: Duration.days(14),
});

const generationQueue = new sqs.Queue(this, 'GenerationQueue', {
  queueName: 'portfolio-generation',
  encryption: sqs.QueueEncryption.SQS_MANAGED,
  visibilityTimeout: Duration.seconds(300),
  retentionPeriod: Duration.days(4),
  deadLetterQueue: {
    queue: generationDlq,
    maxReceiveCount: 3,
  },
});

const cleanupDlq = new sqs.Queue(this, 'CleanupDLQ', {
  queueName: 'portfolio-cleanup-dlq',
  encryption: sqs.QueueEncryption.SQS_MANAGED,
  retentionPeriod: Duration.days(14),
});

const cleanupQueue = new sqs.Queue(this, 'CleanupQueue', {
  queueName: 'portfolio-cleanup',
  encryption: sqs.QueueEncryption.SQS_MANAGED,
  visibilityTimeout: Duration.seconds(600),
  retentionPeriod: Duration.days(4),
  deadLetterQueue: {
    queue: cleanupDlq,
    maxReceiveCount: 5,
  },
});
```

---

## 4. Amazon Bedrock

### 4.1 Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Service | Amazon Bedrock Runtime | AWS-native LLM inference |
| Model | `anthropic.claude-sonnet-4-20250514` | Approved model for portfolio content generation |
| Access | IAM-authenticated (task role) | No static API keys |
| Network path | VPC endpoint (private) | No public internet traversal |
| Max tokens | Configured per section type (hero: 500, about: 1000, project: 800) | Bounded generation cost |
| Timeout | 120s per invocation | Reliability-design.md circuit breaker threshold |

### 4.2 IAM Policy (Scoped)

```typescript
const bedrockPolicy = new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: [
    'bedrock:InvokeModel',
    'bedrock:InvokeModelWithResponseStream',
  ],
  resources: [
    `arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-sonnet-4-20250514`,
  ],
});
```

---

## 5. Amazon CloudFront

### 5.1 Configuration

| Parameter | Value |
|---|---|
| Price class | PriceClass_100 (North America + Europe) |
| HTTP version | HTTP/2 and HTTP/3 |
| Minimum TLS | TLS 1.2 (2021 policy) |
| Origin Access Control | Enabled for S3 origin |
| Custom origin header | `X-Origin-Verify` for ALB origin |
| Security headers | HSTS, X-Content-Type-Options, X-Frame-Options, Referrer-Policy |

### 5.2 Cache Behaviors

| Path Pattern | Origin | Cache TTL | Invalidation |
|---|---|---|---|
| `/p/*` | ALB (platform-api) | 24h (86400s) | On publish/unpublish via API |
| `/assets/*` | S3 (OAC) | 1 year (31536000s) | Never (immutable UUID keys) |
| Default (`/*`) | ALB (platform-api) | Disabled (no cache) | N/A |

---

## 6. AWS Secrets Manager

### 6.1 Secrets Inventory

| Secret Name | Contents | Rotation | Consumer |
|---|---|---|---|
| `platform-db-credentials` | host, port, username, password, dbname | Auto: 30-day cycle (RDS integration) | ECS task definition (injected as env vars) |
| `portfolio-origin-verify` | X-Origin-Verify header value | Manual: quarterly or on security event | ECS task definition + CloudFront origin config |

### 6.2 Rotation Configuration

```typescript
// RDS-integrated rotation
database.addRotationSingleUser({
  automaticallyAfter: Duration.days(30),
  securityGroup: rotationLambdaSg,
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
});
```

---

## 7. IAM Roles and Policies

### 7.1 ECS Task Role (`platform-api-task-role`)

```typescript
const taskRole = new iam.Role(this, 'PlatformApiTaskRole', {
  roleName: 'platform-api-task-role',
  assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
});

// S3: Portfolio bucket operations
taskRole.addToPolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: ['s3:PutObject', 's3:GetObject', 's3:HeadObject', 's3:DeleteObject', 's3:ListBucket'],
  resources: [
    portfolioBucket.bucketArn,
    `${portfolioBucket.bucketArn}/*`,
  ],
}));

// SQS: Generation and cleanup queues
taskRole.addToPolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: ['sqs:SendMessage', 'sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes'],
  resources: [
    generationQueue.queueArn,
    cleanupQueue.queueArn,
  ],
}));

// CloudFront: Invalidation
taskRole.addToPolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: ['cloudfront:CreateInvalidation'],
  resources: [`arn:aws:cloudfront::${account}:distribution/${distributionId}`],
}));

// Bedrock: Model invocation
taskRole.addToPolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
  resources: [`arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-sonnet-4-20250514`],
}));

// Secrets Manager: DB credentials
taskRole.addToPolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: ['secretsmanager:GetSecretValue'],
  resources: [dbSecret.secretArn, originVerifySecret.secretArn],
}));

// CloudWatch: Metrics and logs
taskRole.addToPolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: ['cloudwatch:PutMetricData'],
  resources: ['*'],
  conditions: { StringEquals: { 'cloudwatch:namespace': 'PortfolioPublishing' } },
}));

// X-Ray: Tracing
taskRole.addToPolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
  resources: ['*'],
}));
```

### 7.2 ECS Execution Role (`platform-api-execution-role`)

```typescript
const executionRole = new iam.Role(this, 'PlatformApiExecRole', {
  roleName: 'platform-api-execution-role',
  assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
  managedPolicies: [
    iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'),
  ],
});

// Additional: Secrets Manager for secret injection at task start
executionRole.addToPolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  actions: ['secretsmanager:GetSecretValue'],
  resources: [dbSecret.secretArn, originVerifySecret.secretArn],
}));
```

### 7.3 S3 Bucket Policy

```typescript
portfolioBucket.addToResourcePolicy(new iam.PolicyStatement({
  effect: iam.Effect.DENY,
  principals: [new iam.AnyPrincipal()],
  actions: ['s3:*'],
  resources: [portfolioBucket.bucketArn, `${portfolioBucket.bucketArn}/*`],
  conditions: {
    Bool: { 'aws:SecureTransport': 'false' },
  },
}));

// Allow CloudFront OAC
portfolioBucket.addToResourcePolicy(new iam.PolicyStatement({
  effect: iam.Effect.ALLOW,
  principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
  actions: ['s3:GetObject'],
  resources: [`${portfolioBucket.bucketArn}/*`],
  conditions: {
    StringEquals: {
      'AWS:SourceArn': `arn:aws:cloudfront::${account}:distribution/${distributionId}`,
    },
  },
}));
```

---

## 8. VPC Endpoints

```typescript
// Gateway endpoint (free)
const s3Endpoint = vpc.addGatewayEndpoint('S3Endpoint', {
  service: ec2.GatewayVpcEndpointAwsService.S3,
});

// Interface endpoints (cost: ~$7.30/month per endpoint per AZ)
const sqsEndpoint = vpc.addInterfaceEndpoint('SqsEndpoint', {
  service: ec2.InterfaceVpcEndpointAwsService.SQS,
  privateDnsEnabled: true,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
});

const secretsEndpoint = vpc.addInterfaceEndpoint('SecretsEndpoint', {
  service: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
  privateDnsEnabled: true,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
});

const bedrockEndpoint = vpc.addInterfaceEndpoint('BedrockEndpoint', {
  service: ec2.InterfaceVpcEndpointAwsService.BEDROCK_RUNTIME,
  privateDnsEnabled: true,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
});

const logsEndpoint = vpc.addInterfaceEndpoint('LogsEndpoint', {
  service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
  privateDnsEnabled: true,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
});

const ecrEndpoint = vpc.addInterfaceEndpoint('EcrEndpoint', {
  service: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
  privateDnsEnabled: true,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
});

const ecrApiEndpoint = vpc.addInterfaceEndpoint('EcrApiEndpoint', {
  service: ec2.InterfaceVpcEndpointAwsService.ECR,
  privateDnsEnabled: true,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
});
```

---

## 9. AWS Systems Manager Parameter Store

Non-secret configuration values stored as SSM parameters for CDK cross-stack references:

| Parameter Path | Value | Type |
|---|---|---|
| `/platform/portfolio/cloudfront-distribution-id` | Distribution ID | String |
| `/platform/portfolio/s3-bucket-name` | Bucket name | String |
| `/platform/portfolio/generation-queue-url` | SQS queue URL | String |
| `/platform/portfolio/cleanup-queue-url` | SQS queue URL | String |
| `/platform/portfolio/cdn-domain` | CloudFront domain name | String |

---

## 10. Resource Tagging Strategy

All resources tagged with:

```typescript
Tags.of(this).add('Project', 'aws-debut');
Tags.of(this).add('Service', 'platform-api');
Tags.of(this).add('Module', 'portfolio-publishing');
Tags.of(this).add('Environment', 'shared');
Tags.of(this).add('Owner', 'platform-team');
Tags.of(this).add('ManagedBy', 'cdk');
Tags.of(this).add('CostCenter', 'engineering');
```

---

## 11. Cost Estimate (Monthly Steady-State)

| Service | Configuration | Estimated Cost |
|---|---|---|
| ECS Fargate (2 tasks) | 0.5 vCPU + 1 GB ARM64 x 2 x 730h | ~$25 |
| RDS db.t4g.medium (Multi-AZ) | Reserved or on-demand | ~$65 |
| S3 (10 GB stored) | Standard + requests | ~$1 |
| CloudFront | 50 GB transfer + 1M requests | ~$6 |
| SQS | < 1M requests/month | < $1 |
| Bedrock (Claude Sonnet) | ~500 generations/month | ~$15 (varies) |
| VPC Endpoints (5 interface) | $7.30 x 5 x 2 AZs | ~$73 |
| Secrets Manager (2 secrets) | $0.40 x 2 + API calls | ~$1 |
| NAT Gateway (1, shared) | Hourly + per-GB | ~$35 (shared) |
| **Total (portfolio module share)** | | **~$220/month** |
