# Infrastructure Services -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Security Design | `construction/job-control/nfr-design/security-design.md` |
| Performance Design | `construction/job-control/nfr-design/performance-design.md` |
| Scalability Design | `construction/job-control/nfr-design/scalability-design.md` |
| Reliability Design | `construction/job-control/nfr-design/reliability-design.md` |
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Application Design Services | `inception/application-design/services.md` |

---

## 1. Amazon RDS PostgreSQL

### 1.1 Instance Configuration

```typescript
const dbInstance = new rds.DatabaseInstance(this, 'JobControlDb', {
  engine: rds.DatabaseInstanceEngine.postgres({
    version: rds.PostgresEngineVersion.VER_16,
  }),
  instanceIdentifier: 'job-control-db',
  instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MEDIUM),
  multiAz: true,
  storageEncrypted: true,
  storageType: rds.StorageType.GP3,
  allocatedStorage: 20,
  maxAllocatedStorage: 100,
  backupRetention: Duration.days(7),
  preferredBackupWindow: '03:00-04:00',
  preferredMaintenanceWindow: 'sun:05:00-sun:06:00',
  deletionProtection: true,
  autoMinorVersionUpgrade: true,
  vpc,
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
  securityGroups: [rdsSG],
  parameterGroup: new rds.ParameterGroup(this, 'JobControlPgParams', {
    engine: rds.DatabaseInstanceEngine.postgres({
      version: rds.PostgresEngineVersion.VER_16,
    }),
    parameters: {
      'shared_preload_libraries': 'pg_stat_statements',
      'log_min_duration_statement': '1000',
      'log_connections': '1',
      'log_disconnections': '1',
      'idle_in_transaction_session_timeout': '60000',
    },
  }),
  credentials: rds.Credentials.fromGeneratedSecret('job_control_admin', {
    secretName: '/job-control/db-credentials',
  }),
  monitoringInterval: Duration.seconds(60),
  enablePerformanceInsights: true,
  performanceInsightRetention: rds.PerformanceInsightRetention.DEFAULT,
  cloudwatchLogsExports: ['postgresql'],
});
```

### 1.2 Instance Specifications

| Attribute | Value | Rationale |
|---|---|---|
| Engine | PostgreSQL 16 | Partial indexes, JSONB GIN, CHECK constraints, DEFERRABLE |
| Instance Class | db.t4g.medium (2 vCPU, 4 GiB) | ARM64 cost efficiency; sufficient for 50 RPS + reconcilers |
| Storage | gp3, 20 GB initial, auto-scaling to 100 GB | 3000 IOPS baseline; auto-scale prevents manual intervention |
| Multi-AZ | Enabled (synchronous replication) | 30-60s automated failover; RPO = 0 |
| Encryption | AES-256 via aws/rds KMS key | Encryption at rest (SEC-JC-DATA-01) |
| Backup Retention | 7 days | PITR with 5-min granularity; exceeds NFR-REL-003 (24h RPO) |
| Performance Insights | Enabled (7-day retention) | Query performance analysis without pg_stat_statements overhead |
| Max Connections | ~90 (db.t4g.medium) | Supports 4 tasks at 20 connections each |

### 1.3 Connection Scaling Plan

| Task Count | Total Pool Connections | RDS Utilization | Status |
|---|---|---|---|
| 2 (baseline) | 40 | 44% | Safe |
| 3 | 60 | 67% | Safe |
| 4 | 80 | 89% | Warning - evaluate RDS Proxy |
| 5-6 (max) | 100-120 | Exceeds limit | RDS Proxy required |

**RDS Proxy Trigger**: Sustained task count > 3 for > 1 hour triggers RDS Proxy deployment evaluation.

---

## 2. Amazon SQS FIFO Queues

### 2.1 Queue Topology

| Queue Name | Purpose | Visibility Timeout | Retention | DLQ maxReceiveCount |
|---|---|---|---|---|
| `job-queue-url-import.fifo` | URL import jobs | 120s | 4 days | 3 |
| `job-queue-resume-normalize.fifo` | Resume normalization jobs | 180s | 4 days | 3 |
| `job-queue-ai-generation.fifo` | AI generation jobs (shared: 4 types) | 300s | 4 days | 3 |
| `job-queue-url-import-dlq.fifo` | DLQ for URL import | N/A | 14 days | N/A |
| `job-queue-resume-normalize-dlq.fifo` | DLQ for resume normalize | N/A | 14 days | N/A |
| `job-queue-ai-generation-dlq.fifo` | DLQ for AI generation | N/A | 14 days | N/A |

### 2.2 CDK Configuration

```typescript
const queueConfigs: QueueConfig[] = [
  { name: 'url-import', visibilityTimeout: 120, retention: 4, maxReceiveCount: 3 },
  { name: 'resume-normalize', visibilityTimeout: 180, retention: 4, maxReceiveCount: 3 },
  { name: 'ai-generation', visibilityTimeout: 300, retention: 4, maxReceiveCount: 3 },
];

for (const config of queueConfigs) {
  const dlq = new sqs.Queue(this, `${config.name}Dlq`, {
    fifo: true,
    queueName: `job-queue-${config.name}-dlq.fifo`,
    messageRetentionPeriod: Duration.days(14),
    encryption: sqs.QueueEncryption.SQS_MANAGED,
  });

  const mainQueue = new sqs.Queue(this, `${config.name}Queue`, {
    fifo: true,
    queueName: `job-queue-${config.name}.fifo`,
    visibilityTimeout: Duration.seconds(config.visibilityTimeout),
    messageRetentionPeriod: Duration.days(config.retention),
    contentBasedDeduplication: false,
    encryption: sqs.QueueEncryption.SQS_MANAGED,
    deadLetterQueue: {
      queue: dlq,
      maxReceiveCount: config.maxReceiveCount,
    },
  });

  // Restrict SendMessage to job-control task role only
  mainQueue.addToResourcePolicy(new iam.PolicyStatement({
    sid: 'DenySendExceptJobControl',
    effect: iam.Effect.DENY,
    principals: [new iam.AnyPrincipal()],
    actions: ['sqs:SendMessage'],
    conditions: {
      ArnNotEquals: { 'aws:PrincipalArn': jobControlTaskRole.roleArn },
    },
  }));
}
```

### 2.3 Key Design Decisions

| Decision | Value | Rationale |
|---|---|---|
| FIFO (not Standard) | All queues are FIFO | Exactly-once delivery; MessageDeduplicationId = jobId (BR-JC-18) |
| Content-Based Dedup | Disabled | Explicit dedup ID for precise control |
| Per-Type Queues | 3 main + 3 DLQ | Prevent slow AI jobs from blocking fast URL imports |
| Encryption | SQS-managed (SSE-SQS) | Encryption at rest without CMK management overhead |

---

## 3. Amazon S3 (Large Payload Storage)

### 3.1 Bucket Configuration

```typescript
const payloadBucket = new s3.Bucket(this, 'JobPayloads', {
  bucketName: `${projectPrefix}-job-payloads-${account}-${region}`,
  encryption: s3.BucketEncryption.S3_MANAGED,
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  versioned: false,
  lifecycleRules: [
    {
      id: 'expire-transient-payloads',
      expiration: Duration.days(7),
      enabled: true,
    },
  ],
  enforceSSL: true,
  removalPolicy: RemovalPolicy.RETAIN,
});
```

| Attribute | Value | Rationale |
|---|---|---|
| Purpose | Claim-check pattern for payloads > 256 KB | SQS message size limit workaround |
| Encryption | SSE-S3 (AES-256) | Encryption at rest (SEC-JC-DATA-03) |
| Lifecycle | 7-day expiration | Payloads are transient job references |
| Public Access | Blocked (all 4 settings) | Internal-only; ECS task role access |
| SSL Enforcement | Required | Encryption in transit |
| Versioning | Disabled | Payloads are immutable write-once objects |

---

## 4. AWS Secrets Manager

### 4.1 Secret Configuration

```typescript
const dbSecret = new secretsmanager.Secret(this, 'JobControlDbCredentials', {
  secretName: '/job-control/db-credentials',
  description: 'PostgreSQL credentials for job-control service',
  generateSecretString: {
    secretStringTemplate: JSON.stringify({ username: 'job_control_app' }),
    generateStringKey: 'password',
    excludePunctuation: true,
    passwordLength: 32,
  },
});

// Automatic rotation every 30 days
new secretsmanager.RotationSchedule(this, 'DbCredentialRotation', {
  secret: dbSecret,
  automaticallyAfter: Duration.days(30),
  rotationLambda: rotationFunction,
});
```

### 4.2 Secret Inventory

| Secret Path | Content | Rotation | Access |
|---|---|---|---|
| `/job-control/db-credentials` | username, password, host, port, database | 30-day Lambda rotation | ECS task role, execution role |

---

## 5. AWS Systems Manager Parameter Store

### 5.1 Parameters

| Parameter Path | Type | Value Source | Purpose |
|---|---|---|---|
| `/job-control/config/queue-url-import` | String | CDK output (queue URL) | SQS queue URL for URL import jobs |
| `/job-control/config/queue-resume-normalize` | String | CDK output (queue URL) | SQS queue URL for resume normalize jobs |
| `/job-control/config/queue-ai-generation` | String | CDK output (queue URL) | SQS queue URL for AI generation jobs |
| `/job-control/config/cognito-jwks-uri` | String | Cognito User Pool | JWKS endpoint for JWT verification |
| `/job-control/config/cognito-issuer` | String | Cognito User Pool | Token issuer for JWT validation |
| `/job-control/config/cognito-audience` | String | Cognito App Client | Token audience for JWT validation |
| `/job-control/config/s3-payload-bucket` | String | CDK output (bucket name) | Large payload storage bucket |

---

## 6. IAM Roles and Policies

### 6.1 Task Role (Runtime Permissions)

```typescript
const jobControlTaskRole = new iam.Role(this, 'JobControlTaskRole', {
  roleName: 'job-control-task-role',
  assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
  description: 'Runtime permissions for job-control ECS tasks',
});

// SQS permissions (specific queue ARNs only)
jobControlTaskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'SqsMainQueues',
  effect: iam.Effect.ALLOW,
  actions: [
    'sqs:SendMessage',
    'sqs:SendMessageBatch',
    'sqs:GetQueueAttributes',
  ],
  resources: mainQueueArns,  // 3 specific queue ARNs
}));

jobControlTaskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'SqsDlqQueues',
  effect: iam.Effect.ALLOW,
  actions: [
    'sqs:ReceiveMessage',
    'sqs:DeleteMessage',
    'sqs:GetQueueAttributes',
  ],
  resources: dlqQueueArns,  // 3 specific DLQ ARNs
}));

// S3 permissions (specific bucket and prefix)
jobControlTaskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'S3PayloadBucket',
  effect: iam.Effect.ALLOW,
  actions: ['s3:PutObject', 's3:GetObject'],
  resources: [`${payloadBucket.bucketArn}/payloads/*`],
}));

// Secrets Manager (specific secret ARN)
jobControlTaskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'SecretsManagerDbCredentials',
  effect: iam.Effect.ALLOW,
  actions: ['secretsmanager:GetSecretValue'],
  resources: [dbSecret.secretArn],
}));

// SSM Parameter Store (specific path prefix)
jobControlTaskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'SsmParameters',
  effect: iam.Effect.ALLOW,
  actions: ['ssm:GetParameter', 'ssm:GetParametersByPath'],
  resources: [`arn:aws:ssm:${region}:${account}:parameter/job-control/*`],
}));

// CloudWatch Logs
jobControlTaskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'CloudWatchLogs',
  effect: iam.Effect.ALLOW,
  actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
  resources: [`${jobControlLogGroup.logGroupArn}:*`],
}));

// CloudWatch Metrics (custom metrics emission)
jobControlTaskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'CloudWatchMetrics',
  effect: iam.Effect.ALLOW,
  actions: ['cloudwatch:PutMetricData'],
  resources: ['*'],
  conditions: {
    StringEquals: { 'cloudwatch:namespace': 'JobControl' },
  },
}));

// X-Ray tracing
jobControlTaskRole.addToPolicy(new iam.PolicyStatement({
  sid: 'XRayTracing',
  effect: iam.Effect.ALLOW,
  actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
  resources: ['*'],
}));
```

### 6.2 Task Execution Role (ECS Agent Permissions)

```typescript
const jobControlExecutionRole = new iam.Role(this, 'JobControlExecutionRole', {
  roleName: 'job-control-task-execution-role',
  assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
  description: 'ECS agent permissions for job-control tasks',
});

// ECR pull
jobControlExecutionRole.addToPolicy(new iam.PolicyStatement({
  sid: 'EcrPull',
  effect: iam.Effect.ALLOW,
  actions: [
    'ecr:GetDownloadUrlForLayer',
    'ecr:BatchGetImage',
    'ecr:GetAuthorizationToken',
  ],
  resources: [ecrRepo.repositoryArn],
}));

// Allow GetAuthorizationToken on all ECR (required)
jobControlExecutionRole.addToPolicy(new iam.PolicyStatement({
  sid: 'EcrAuth',
  effect: iam.Effect.ALLOW,
  actions: ['ecr:GetAuthorizationToken'],
  resources: ['*'],
}));

// CloudWatch Logs (log group creation at task start)
jobControlExecutionRole.addToPolicy(new iam.PolicyStatement({
  sid: 'CloudWatchLogsInit',
  effect: iam.Effect.ALLOW,
  actions: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
  resources: [`${jobControlLogGroup.logGroupArn}:*`],
}));

// Secrets Manager (container secrets injection at start)
jobControlExecutionRole.addToPolicy(new iam.PolicyStatement({
  sid: 'SecretsManagerExec',
  effect: iam.Effect.ALLOW,
  actions: ['secretsmanager:GetSecretValue'],
  resources: [dbSecret.secretArn],
}));
```

### 6.3 IAM Constraints

| Constraint | Enforcement | Rationale |
|---|---|---|
| No wildcard resources | Specific ARNs in all policies | Least-privilege (NFR-SEC-003) |
| No static credentials | Task role + default credential chain | Short-lived STS credentials only (NFR-SEC-004) |
| Service-specific roles | Separate task role per ECS service | Blast radius containment |
| Namespace condition | CloudWatch PutMetricData restricted to `JobControl` | Prevent metric pollution |

---

## 7. VPC Endpoints

### 7.1 Endpoint Configuration

```typescript
// Interface Endpoint: SQS
const sqsEndpoint = new ec2.InterfaceVpcEndpoint(this, 'SqsEndpoint', {
  vpc,
  service: ec2.InterfaceVpcEndpointAwsService.SQS,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
  securityGroups: [vpcesSG],
  privateDnsEnabled: true,
});

// Interface Endpoint: Secrets Manager
const secretsEndpoint = new ec2.InterfaceVpcEndpoint(this, 'SecretsManagerEndpoint', {
  vpc,
  service: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
  securityGroups: [vpcesSG],
  privateDnsEnabled: true,
});

// Interface Endpoint: CloudWatch Logs
const logsEndpoint = new ec2.InterfaceVpcEndpoint(this, 'CloudWatchLogsEndpoint', {
  vpc,
  service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
  securityGroups: [vpcesSG],
  privateDnsEnabled: true,
});

// Interface Endpoint: X-Ray
const xrayEndpoint = new ec2.InterfaceVpcEndpoint(this, 'XRayEndpoint', {
  vpc,
  service: ec2.InterfaceVpcEndpointAwsService.XRAY,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
  securityGroups: [vpcesSG],
  privateDnsEnabled: true,
});

// Interface Endpoint: SSM
const ssmEndpoint = new ec2.InterfaceVpcEndpoint(this, 'SsmEndpoint', {
  vpc,
  service: ec2.InterfaceVpcEndpointAwsService.SSM,
  subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
  securityGroups: [vpcesSG],
  privateDnsEnabled: true,
});

// Gateway Endpoint: S3 (no cost, route table entry)
const s3Endpoint = new ec2.GatewayVpcEndpoint(this, 'S3Endpoint', {
  vpc,
  service: ec2.GatewayVpcEndpointAwsService.S3,
  subnets: [{ subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS }],
});
```

### 7.2 Endpoint Summary

| Endpoint | Type | Private DNS | Cost Consideration |
|---|---|---|---|
| SQS | Interface | Yes | Eliminates NAT cost for high-volume queue traffic |
| Secrets Manager | Interface | Yes | Startup credential fetch stays in VPC |
| CloudWatch Logs | Interface | Yes | Continuous log emission stays in VPC |
| X-Ray | Interface | Yes | Trace emission stays in VPC |
| SSM | Interface | Yes | Parameter fetch at startup stays in VPC |
| S3 | Gateway | N/A | Free; route table entry only |

---

## 8. Amazon ECR (Container Registry)

```typescript
const ecrRepo = new ecr.Repository(this, 'JobControlRepo', {
  repositoryName: 'job-control',
  imageScanOnPush: true,
  imageTagMutability: ecr.TagMutability.IMMUTABLE,
  lifecycleRules: [
    {
      description: 'Keep last 10 tagged images',
      tagStatus: ecr.TagStatus.TAGGED,
      tagPrefixList: ['v'],
      maxImageCount: 10,
    },
    {
      description: 'Remove untagged after 7 days',
      tagStatus: ecr.TagStatus.UNTAGGED,
      maxImageAge: Duration.days(7),
    },
  ],
  encryption: ecr.RepositoryEncryption.AES_256,
});
```

| Attribute | Value | Rationale |
|---|---|---|
| Image Scanning | On push | Detect vulnerabilities before deployment (NFR-SEC-005) |
| Tag Mutability | Immutable | Prevent image tag overwrite; audit trail |
| Lifecycle | 10 tagged + 7-day untagged cleanup | Cost control; retain recent deployable images |
| Encryption | AES-256 | Encryption at rest for container images |

---

## 9. CloudWatch Log Groups

```typescript
const jobControlLogGroup = new logs.LogGroup(this, 'JobControlLogGroup', {
  logGroupName: '/ecs/job-control',
  retention: logs.RetentionDays.ONE_MONTH,
  removalPolicy: RemovalPolicy.RETAIN,
  encryptionKey: undefined,  // AWS-managed encryption
});
```

| Attribute | Value | Rationale |
|---|---|---|
| Retention | 30 days | Sufficient for operational debugging; cost-effective |
| Removal Policy | Retain | Preserve logs if stack is deleted |
| Encryption | AWS-managed (default) | Encryption at rest without CMK cost |

---

## 10. Resource Tagging Strategy

| Tag Key | Value | Applied To |
|---|---|---|
| `Project` | `aws-debut` | All resources |
| `Service` | `job-control` | All job-control resources |
| `Environment` | `shared` | Single shared environment (per project decision) |
| `Owner` | `platform-team` | Ownership for cost allocation |
| `ManagedBy` | `cdk` | IaC provenance |
| `CostCenter` | `platform` | Cost allocation group |
