# Deployment Architecture -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Scalability Design | `construction/portfolio-publishing/nfr-design/scalability-design.md` |
| Reliability Design | `construction/portfolio-publishing/nfr-design/reliability-design.md` |
| Performance Design | `construction/portfolio-publishing/nfr-design/performance-design.md` |
| Security Design | `construction/portfolio-publishing/nfr-design/security-design.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Application Design Services | `inception/application-design/services.md` |

---

## 1. Region and Availability Zone Placement

| Parameter | Value |
|---|---|
| AWS Region | `us-east-1` |
| VPC | Single shared VPC (all platform services) |
| Availability Zones | 2 AZs minimum (us-east-1a, us-east-1b) for HA |
| Subnet strategy | Private subnets for ECS tasks; public subnets for ALB |
| NAT Gateway | Shared NAT in public subnets for outbound internet (Bedrock, CloudFront API) |

```
                        Internet
                           |
                    +------+------+
                    | CloudFront  |  (Edge -- global)
                    +------+------+
                           |
                    +------+------+
                    |     ALB     |  (Public subnets, us-east-1a + 1b)
                    +------+------+
                           |
              +------------+------------+
              |                         |
    +---------+---------+   +---------+---------+
    | ECS Task (AZ-a)   |   | ECS Task (AZ-b)   |   (Private subnets)
    | portfolio-publish  |   | portfolio-publish  |
    +---------+---------+   +---------+---------+
              |                         |
              +------------+------------+
                           |
                    +------+------+
                    | RDS Primary |  (Private subnet, Multi-AZ)
                    | (AZ-a)     |
                    +------+------+
                           |
                    +------+------+
                    | RDS Standby |  (Private subnet, AZ-b)
                    +------+------+
```

---

## 2. Deployment Unit Context

Portfolio-publishing is a **NestJS module** (`PortfolioModule`) registered within the `platform-api` ECS Fargate service (S2). It does NOT run as a standalone service. The deployment unit is S2 `platform-api`.

| Attribute | Value |
|---|---|
| Service ID | S2 `platform-api` |
| Module | `PortfolioModule` (domain module within platform-api) |
| Container runtime | Node.js 22 LTS |
| Framework | NestJS 11.x |
| Deployment scope | Full platform-api container (includes all domain modules) |

---

## 3. ECS Fargate Task Definition

```typescript
// CDK: Task Definition
const platformApiTaskDef = new ecs.FargateTaskDefinition(this, 'PlatformApiTask', {
  family: 'platform-api',
  cpu: 512,                       // 0.5 vCPU
  memoryLimitMiB: 1024,          // 1 GB RAM
  runtimePlatform: {
    cpuArchitecture: ecs.CpuArchitecture.ARM64,   // Graviton (cost-efficient)
    operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
  },
  taskRole: platformApiTaskRole,         // Least-privilege IAM role
  executionRole: platformApiExecRole,    // ECR pull + Secrets Manager read
});

// Container definition
const appContainer = platformApiTaskDef.addContainer('app', {
  image: ecs.ContainerImage.fromEcrRepository(platformApiRepo, imageTag),
  containerName: 'platform-api',
  portMappings: [{ containerPort: 3000, protocol: ecs.Protocol.TCP }],
  logging: ecs.LogDrivers.awsLogs({
    logGroup: platformApiLogGroup,
    streamPrefix: 'platform-api',
  }),
  environment: {
    NODE_ENV: 'production',
    PORT: '3000',
    JWKS_URL: `https://cognito-idp.us-east-1.amazonaws.com/${userPoolId}/.well-known/jwks.json`,
    CLOUDFRONT_DISTRIBUTION_ID: distributionId,
    SQS_GENERATION_QUEUE_URL: generationQueue.queueUrl,
    SQS_CLEANUP_QUEUE_URL: cleanupQueue.queueUrl,
    S3_PORTFOLIO_BUCKET: portfolioBucket.bucketName,
    CDN_DOMAIN: `https://${cfDomain}`,
  },
  secrets: {
    DB_HOST: ecs.Secret.fromSecretsManager(dbSecret, 'host'),
    DB_PORT: ecs.Secret.fromSecretsManager(dbSecret, 'port'),
    DB_USER: ecs.Secret.fromSecretsManager(dbSecret, 'username'),
    DB_PASSWORD: ecs.Secret.fromSecretsManager(dbSecret, 'password'),
    DB_NAME: ecs.Secret.fromSecretsManager(dbSecret, 'dbname'),
    ORIGIN_VERIFY_HEADER: ecs.Secret.fromSecretsManager(originVerifySecret, 'value'),
  },
  healthCheck: {
    command: ['CMD-SHELL', 'curl -f http://localhost:3000/health/live || exit 1'],
    interval: Duration.seconds(10),
    timeout: Duration.seconds(3),
    retries: 3,
    startPeriod: Duration.seconds(30),
  },
});
```

### Resource Sizing Rationale

| Resource | Value | Rationale |
|---|---|---|
| CPU | 0.5 vCPU | Node.js single-threaded; 0.5 vCPU sufficient for 100 concurrent sessions per task |
| Memory | 1024 MB | Node.js heap (~400MB active) + OS overhead + connection pools + in-process caches |
| Architecture | ARM64 (Graviton) | 20% cost reduction vs x86; Node.js fully supported |
| Ephemeral storage | 20 GB (default) | No local file persistence; sufficient for container runtime |

---

## 4. ECS Fargate Service Configuration

```typescript
const platformApiService = new ecs.FargateService(this, 'PlatformApiService', {
  serviceName: 'platform-api',
  cluster: ecsCluster,
  taskDefinition: platformApiTaskDef,
  desiredCount: 2,                       // Steady-state HA minimum
  minHealthyPercent: 100,                // Rolling: new task healthy before old drains
  maxHealthyPercent: 200,                // Allow double capacity during deploy
  healthCheckGracePeriod: Duration.seconds(30),
  circuitBreaker: { rollback: true },    // Auto-rollback on deploy failure
  deploymentController: {
    type: ecs.DeploymentControllerType.ECS,
  },
  assignPublicIp: false,                 // Private subnets; NAT for outbound
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
  securityGroups: [platformApiSg],
  enableExecuteCommand: true,            // ECS Exec for debugging (prod: restrict via IAM)
});
```

---

## 5. Load Balancer Configuration

### 5.1 Application Load Balancer (Shared)

```typescript
const alb = new elbv2.ApplicationLoadBalancer(this, 'SharedAlb', {
  vpc,
  internetFacing: true,
  securityGroup: albSg,
  vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
});

// HTTPS listener (443)
const httpsListener = alb.addListener('HttpsListener', {
  port: 443,
  protocol: elbv2.ApplicationProtocol.HTTPS,
  certificates: [certificate],          // ACM certificate
  sslPolicy: elbv2.SslPolicy.TLS13_RES, // TLS 1.3 recommended
});

// HTTP -> HTTPS redirect
alb.addListener('HttpRedirect', {
  port: 80,
  action: elbv2.ListenerAction.redirect({
    protocol: 'HTTPS',
    port: '443',
    statusCode: 'HTTP_301',
  }),
});
```

### 5.2 Target Group

```typescript
const platformApiTg = new elbv2.ApplicationTargetGroup(this, 'PlatformApiTG', {
  vpc,
  port: 3000,
  protocol: elbv2.ApplicationProtocol.HTTP,
  targetType: elbv2.TargetType.IP,
  healthCheck: {
    path: '/health/ready',
    interval: Duration.seconds(15),
    timeout: Duration.seconds(5),
    healthyThresholdCount: 2,
    unhealthyThresholdCount: 2,
    healthyHttpCodes: '200',
  },
  deregistrationDelay: Duration.seconds(30),   // Drain in-flight requests
  stickiness: undefined,                       // NO sticky sessions (stateless)
});

platformApiService.attachToApplicationTargetGroup(platformApiTg);
```

### 5.3 Listener Rules

| Priority | Condition | Action | Purpose |
|---|---|---|---|
| 10 | Path `/health/*` + Source: VPC CIDR | Forward to platform-api TG | Internal health checks |
| 20 | Header `X-Origin-Verify` matches secret | Forward to platform-api TG | CloudFront origin requests |
| 100 | Default | Return 403 | Block direct ALB access |

---

## 6. CloudFront Distribution

```typescript
const distribution = new cloudfront.Distribution(this, 'PortfolioDistribution', {
  defaultBehavior: {
    origin: new origins.HttpOrigin(alb.loadBalancerDnsName, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      customHeaders: { 'X-Origin-Verify': originVerifyValue },
      connectionTimeout: Duration.seconds(5),
      readTimeout: Duration.seconds(30),
    }),
    viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,  // API default: no cache
    allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
    responseHeadersPolicy: securityHeadersPolicy,
  },
  additionalBehaviors: {
    '/p/*': {
      origin: albOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: portfolioPageCachePolicy,   // 24h TTL
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
      responseHeadersPolicy: securityHeadersPolicy,
    },
    '/assets/*': {
      origin: new origins.S3BucketOrigin(portfolioBucket, {
        originAccessControl: oac,
      }),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: immutableAssetCachePolicy,  // 1 year TTL
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
    },
  },
  minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
  httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
  priceClass: cloudfront.PriceClass.PRICE_CLASS_100,  // North America + Europe
});
```

---

## 7. Service Networking

### 7.1 Security Groups

| Resource | Inbound | Outbound |
|---|---|---|
| ALB SG | 443/TCP from 0.0.0.0/0 (internet) | 3000/TCP to ECS tasks SG |
| ECS Task SG | 3000/TCP from ALB SG only | 5432/TCP to RDS SG; 443/TCP to NAT (AWS services) |
| RDS SG | 5432/TCP from ECS Task SG only | None (no outbound needed) |

### 7.2 VPC Endpoints (PrivateLink)

| Service | Endpoint Type | Rationale |
|---|---|---|
| `com.amazonaws.us-east-1.s3` | Gateway | Free; reduces NAT bandwidth for S3 |
| `com.amazonaws.us-east-1.sqs` | Interface | Private SQS access; avoids NAT |
| `com.amazonaws.us-east-1.secretsmanager` | Interface | Private secret retrieval at task start |
| `com.amazonaws.us-east-1.ecr.dkr` | Interface | Private ECR image pull |
| `com.amazonaws.us-east-1.ecr.api` | Interface | Private ECR API |
| `com.amazonaws.us-east-1.logs` | Interface | Private CloudWatch Logs |
| `com.amazonaws.us-east-1.bedrock-runtime` | Interface | Private Bedrock invocation |

### 7.3 Internal Service Discovery

Not required for portfolio-publishing since it is a module within platform-api. Cross-module communication is in-process (NestJS dependency injection). Identity service handle lookup uses internal ALB routing or Cloud Map if separated.

---

## 8. Auto-Scaling Policy

```typescript
const scaling = platformApiService.autoScaleTaskCount({
  minCapacity: 2,     // HA floor: never below 2 tasks
  maxCapacity: 6,     // 3x steady-state; sufficient for 500 sessions
});

// Primary: CPU target tracking
scaling.scaleOnCpuUtilization('CpuTargetScaling', {
  targetUtilizationPercent: 60,
  scaleInCooldown: Duration.seconds(300),    // 5 min (prevent flapping)
  scaleOutCooldown: Duration.seconds(60),    // 1 min (fast response)
});

// Secondary: Request count per target
scaling.scaleOnRequestCount('RequestCountScaling', {
  requestsPerTarget: 200,                    // 200 req/min per target
  targetGroup: platformApiTg,
  scaleInCooldown: Duration.seconds(300),
  scaleOutCooldown: Duration.seconds(60),
});

// Emergency: Step scaling for CPU spike
scaling.scaleOnMetric('EmergencyCpuScaleOut', {
  metric: platformApiService.metricCpuUtilization(),
  scalingSteps: [
    { upper: 85, change: 0 },
    { lower: 85, change: +2 },
  ],
  adjustmentType: autoscaling.AdjustmentType.CHANGE_IN_CAPACITY,
  cooldown: Duration.seconds(30),
});
```

### Scaling Behavior Summary

| Metric | Scale-Out Threshold | Scale-In Threshold | Cooldown |
|---|---|---|---|
| CPU average | > 60% (3 min) | < 30% (10 min) | Out: 60s / In: 300s |
| Requests/target | > 200/min (2 min) | < 80/min (10 min) | Out: 60s / In: 300s |
| CPU spike | > 85% (immediate) | N/A | 30s |
| Hard floor | N/A | Never below 2 | N/A |

---

## 9. Deployment Strategy

| Parameter | Value |
|---|---|
| Controller | ECS Rolling Update |
| Min healthy | 100% (new task must be healthy before old drains) |
| Max healthy | 200% (allows running double during deploy) |
| Circuit breaker | Enabled with auto-rollback |
| Health check grace | 30s (task bootstrap time) |
| Deregistration delay | 30s (drain in-flight requests) |
| Rollback trigger | Health check failures exceed threshold during deploy |

### Deployment Sequence

```
1. New task definition registered (new image digest)
2. ECS launches new task(s) in addition to existing (max 200%)
3. New task passes container health check (liveness: /health/live)
4. New task passes ALB health check (readiness: /health/ready)
5. ALB begins routing traffic to new task
6. Old task marked for deregistration (30s drain period)
7. Old task stopped after drain completes
8. If new tasks fail health checks: circuit breaker triggers rollback
```
