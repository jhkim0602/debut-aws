# Deployment Architecture -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Scalability Design | `construction/job-control/nfr-design/scalability-design.md` |
| Reliability Design | `construction/job-control/nfr-design/reliability-design.md` |
| Security Design | `construction/job-control/nfr-design/security-design.md` |
| Performance Design | `construction/job-control/nfr-design/performance-design.md` |
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Application Design Services | `inception/application-design/services.md` |

---

## 1. Region and Availability Zone Placement

| Resource | Region | AZ Strategy | Rationale |
|---|---|---|---|
| ECS Fargate Service | us-east-1 | Spread across 2+ AZs | AZ failure tolerance; ECS placement strategy enforces spread |
| RDS PostgreSQL | us-east-1 | Multi-AZ (synchronous standby) | 30-60s automated failover; zero data loss |
| ALB | us-east-1 | Cross-zone load balancing enabled | Even distribution regardless of AZ task count |
| SQS FIFO Queues | us-east-1 | Regional (cross-AZ by design) | No single-AZ failure causes message loss |
| VPC Endpoints | us-east-1 | Multi-AZ (interface endpoints in private subnets) | Redundant paths to AWS services |

---

## 2. ECS Fargate Task Definition

```typescript
// infra/lib/constructs/job-control-task.ts
const taskDefinition = new ecs.FargateTaskDefinition(this, 'JobControlTask', {
  family: 'job-control',
  cpu: 512,              // 0.5 vCPU
  memoryLimitMiB: 1024,  // 1 GB
  runtimePlatform: {
    cpuArchitecture: ecs.CpuArchitecture.ARM64,
    operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
  },
  taskRole: jobControlTaskRole,
  executionRole: jobControlExecutionRole,
});

const container = taskDefinition.addContainer('app', {
  image: ecs.ContainerImage.fromEcrRepository(ecrRepo, imageTag),
  containerName: 'job-control',
  logging: ecs.LogDrivers.awsLogs({
    streamPrefix: 'job-control',
    logGroup: jobControlLogGroup,
  }),
  healthCheck: {
    command: ['CMD-SHELL', 'curl -f http://localhost:3000/health/liveness || exit 1'],
    interval: Duration.seconds(10),
    timeout: Duration.seconds(5),
    retries: 3,
    startPeriod: Duration.seconds(30),
  },
  environment: {
    NODE_ENV: 'production',
    LOG_LEVEL: 'info',
    PORT: '3000',
    OTEL_SERVICE_NAME: 'job-control',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4318',
  },
  secrets: {
    DB_CREDENTIALS: ecs.Secret.fromSecretsManager(dbSecret),
  },
  portMappings: [{ containerPort: 3000, protocol: ecs.Protocol.TCP }],
});

// ADOT sidecar for OpenTelemetry collection
taskDefinition.addContainer('otel-collector', {
  image: ecs.ContainerImage.fromRegistry(
    'public.ecr.aws/aws-observability/aws-otel-collector:latest'
  ),
  containerName: 'otel-collector',
  command: ['--config=/etc/ecs/ecs-xray.yaml'],
  logging: ecs.LogDrivers.awsLogs({
    streamPrefix: 'job-control-otel',
    logGroup: jobControlLogGroup,
  }),
  cpu: 64,
  memoryLimitMiB: 128,
  essential: false,
});
```

### Container Specifications

| Attribute | Value | Rationale |
|---|---|---|
| CPU | 512 (0.5 vCPU) | Sufficient for NestJS + 3 background reconcilers at 50 RPS |
| Memory | 1024 MiB | Node.js heap 512 MB + OS/sidecar overhead |
| Architecture | ARM64 (Graviton) | 20% cost reduction vs x86; same performance |
| Base Image | `node:20-alpine` | Minimal attack surface; Node.js 20 LTS |
| Health Check | HTTP /health/liveness every 10s | Detect event loop stalls; 3 failures = task replacement |
| Start Period | 30s | Allow for Secrets Manager fetch + DB pool init + JWKS warm |
| ADOT Sidecar | 64 CPU / 128 MiB | OpenTelemetry traces to X-Ray |

---

## 3. VPC Subnet Placement

```
Internet
  |
  v
[Public Subnets - 2+ AZs]
  |  ALB (internet-facing)
  |  NAT Gateways (for ECR pull, JWKS fetch)
  |
  v
[Private Subnets with Egress - 2+ AZs]
  |  ECS Fargate Tasks (job-control)
  |  VPC Interface Endpoints (SQS, Secrets Manager, CloudWatch, X-Ray)
  |
  v
[Private Isolated Subnets - 2+ AZs]
     RDS PostgreSQL (Multi-AZ primary + standby)
     No internet route, no NAT route
```

| Resource | Subnet Type | Internet Access | Rationale |
|---|---|---|---|
| ALB | Public | Direct inbound (443) | TLS termination for external clients |
| ECS Tasks | Private with Egress | Outbound via NAT (ECR pull, JWKS) | No direct inbound from internet |
| RDS PostgreSQL | Private Isolated | None | Database accessible only from private subnets |
| VPC Endpoints | Private with Egress | N/A (AWS backbone) | Private connectivity to AWS services |
| S3 Gateway Endpoint | Route table entry | N/A | No traffic leaves VPC for S3 access |

---

## 4. Load Balancer Configuration

```typescript
// ALB Listener (shared ALB across platform services)
const httpsListener = alb.addListener('HttpsListener', {
  port: 443,
  protocol: elbv2.ApplicationProtocol.HTTPS,
  certificates: [certificate],
  sslPolicy: elbv2.SslPolicy.TLS13_RES,
});

// HTTP redirect
alb.addListener('HttpRedirect', {
  port: 80,
  protocol: elbv2.ApplicationProtocol.HTTP,
  defaultAction: elbv2.ListenerAction.redirect({
    protocol: 'HTTPS',
    port: '443',
    permanent: true,
  }),
});

// Target Group for job-control
const jobControlTG = new elbv2.ApplicationTargetGroup(this, 'JobControlTG', {
  targetGroupName: 'job-control-tg',
  port: 3000,
  protocol: elbv2.ApplicationProtocol.HTTP,
  targetType: elbv2.TargetType.IP,
  vpc,
  healthCheck: {
    path: '/health/readiness',
    interval: Duration.seconds(15),
    timeout: Duration.seconds(5),
    healthyThresholdCount: 2,
    unhealthyThresholdCount: 2,
    healthyHttpCodes: '200',
  },
  deregistrationDelay: Duration.seconds(30),
});

// Path-based routing rule
httpsListener.addTargetGroups('JobControlRule', {
  targetGroups: [jobControlTG],
  priority: 20,
  conditions: [
    elbv2.ListenerCondition.pathPatterns(['/api/jobs/*', '/api/execution/*', '/health/*']),
  ],
});
```

### ALB Configuration Summary

| Attribute | Value | Rationale |
|---|---|---|
| Type | Application Load Balancer (shared) | Layer 7 path routing across platform services |
| SSL Policy | TLS13_RES (TLS 1.3 required, TLS 1.2 allowed) | Security design: TLS 1.2+ minimum |
| Health Check Path | /health/readiness | Validates DB + SQS connectivity |
| Health Check Interval | 15s | Balance between detection speed and overhead |
| Deregistration Delay | 30s | Matches graceful shutdown drain period |
| Idle Timeout | 60s | Default; no long-polling or WebSocket on job-control |
| Cross-Zone | Enabled | Even distribution across AZs |

---

## 5. Service Networking

### Service Discovery

| Mechanism | Configuration | Purpose |
|---|---|---|
| ALB DNS (external) | Path-based routing on shared ALB | User and service JWT access to job-control API |
| Cloud Map (internal) | `job-control.platform.local` (private DNS namespace) | Service-to-service discovery within VPC |
| VPC Endpoints | Private DNS enabled | AWS service access without internet traversal |

### Security Groups

```typescript
// ALB Security Group
const albSG = new ec2.SecurityGroup(this, 'AlbSG', { vpc });
albSG.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS from internet');
albSG.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), 'HTTP redirect');

// ECS Task Security Group
const ecsSG = new ec2.SecurityGroup(this, 'JobControlEcsSG', { vpc });
ecsSG.addIngressRule(albSG, ec2.Port.tcp(3000), 'ALB to ECS task');

// RDS Security Group
const rdsSG = new ec2.SecurityGroup(this, 'JobControlRdsSG', { vpc });
rdsSG.addIngressRule(ecsSG, ec2.Port.tcp(5432), 'ECS task to RDS');

// VPC Endpoint Security Group
const vpcesSG = new ec2.SecurityGroup(this, 'VpcEndpointSG', { vpc });
vpcesSG.addIngressRule(ecsSG, ec2.Port.tcp(443), 'ECS task to VPC endpoints');
```

### Egress Rules (ECS Task - Explicit Allowlist)

| Destination | Port | Protocol | Purpose |
|---|---|---|---|
| RDS Security Group | 5432 | TCP | PostgreSQL queries |
| VPC Endpoint SG (SQS) | 443 | TCP | Queue operations |
| S3 Gateway Endpoint | 443 | TCP | Large payload storage |
| VPC Endpoint SG (Secrets Manager) | 443 | TCP | Credential fetch at startup |
| VPC Endpoint SG (CloudWatch) | 443 | TCP | Logs and metrics emission |
| VPC Endpoint SG (X-Ray) | 443 | TCP | Trace segment export |
| NAT Gateway | 443 | TCP | ECR image pull, Cognito JWKS fetch |

No unrestricted egress (0.0.0.0/0) rule. All outbound traffic is explicitly allowed.

---

## 6. Auto-Scaling Policy

```typescript
const service = new ecs.FargateService(this, 'JobControlService', {
  cluster,
  taskDefinition,
  serviceName: 'job-control',
  desiredCount: 2,
  minHealthyPercent: 50,
  maxHealthyPercent: 200,
  assignPublicIp: false,
  circuitBreaker: { rollback: true },
  enableExecuteCommand: false,
  healthCheckGracePeriod: Duration.seconds(60),
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
  securityGroups: [ecsSG],
  capacityProviderStrategies: [
    { capacityProvider: 'FARGATE', weight: 1, base: 2 },
    { capacityProvider: 'FARGATE_SPOT', weight: 0 },
  ],
  placementStrategies: [
    ecs.PlacementStrategy.spreadAcross(ecs.BuiltInAttributes.AVAILABILITY_ZONE),
  ],
});

// Auto-scaling configuration
const scaling = service.autoScaleTaskCount({
  minCapacity: 2,
  maxCapacity: 6,
});

// Policy 1: CPU target tracking (primary)
scaling.scaleOnCpuUtilization('CpuScaling', {
  targetUtilizationPercent: 60,
  scaleInCooldown: Duration.seconds(300),
  scaleOutCooldown: Duration.seconds(120),
});

// Policy 2: Request count per target
scaling.scaleOnRequestCount('RequestScaling', {
  requestsPerTarget: 500,
  targetGroup: jobControlTG,
  scaleInCooldown: Duration.seconds(300),
  scaleOutCooldown: Duration.seconds(120),
});

// Policy 3: Custom outbox depth step scaling
scaling.scaleOnMetric('OutboxScaling', {
  metric: new cloudwatch.Metric({
    namespace: 'JobControl',
    metricName: 'OutboxQueueDepth',
    dimensionsMap: { Service: 'job-control' },
    statistic: 'Average',
    period: Duration.seconds(60),
  }),
  scalingSteps: [
    { upper: 100, change: 0 },
    { lower: 100, upper: 500, change: +1 },
    { lower: 500, change: +2 },
  ],
  cooldown: Duration.seconds(60),
});
```

### Scaling Triggers Summary

| Trigger | Scale-Out Threshold | Scale-In Threshold | Cooldown (Out/In) |
|---|---|---|---|
| CPU utilization | > 60% avg for 3 min | < 30% avg for 10 min | 120s / 300s |
| Request count per target | > 500 req/min for 2 min | < 150 req/min for 10 min | 120s / 300s |
| Outbox queue depth | > 100 entries for 2 min | < 10 entries for 10 min | 60s / 300s |

### Capacity Boundaries

| Parameter | Value | Rationale |
|---|---|---|
| Minimum tasks | 2 | AZ redundancy; zero-impact single task failure |
| Maximum tasks | 6 | RDS connection limit constraint (120 connections at max=20/task) |
| Desired (baseline) | 2 | Sufficient for 100 concurrent sessions at < 50 RPS |
| Placement | Spread across AZs | AZ failure tolerance |

---

## 7. Deployment Strategy

### Rolling Update Configuration

```typescript
{
  deploymentConfiguration: {
    minimumHealthyPercent: 50,   // At least 1 of 2 tasks during deploy
    maximumPercent: 200,         // Allow 4 tasks (old + new) during deployment
  },
  circuitBreaker: {
    enable: true,
    rollback: true,              // Auto-rollback if new tasks fail health checks
  },
  deploymentController: {
    type: ecs.DeploymentControllerType.ECS,  // Rolling update
  },
}
```

### Zero-Downtime Deployment Sequence

```
1. ECS launches new task(s) with updated image tag
2. New tasks enter 30s start period (Secrets Manager fetch, DB pool init)
3. New tasks pass liveness check (10s intervals, 3 consecutive)
4. New tasks pass readiness check (ALB health, 15s intervals, 2 consecutive)
5. ALB registers new targets in target group
6. ALB deregisters old targets (30s deregistration delay)
7. Old tasks receive SIGTERM
8. Old tasks: stop scheduler (reconcilers), drain HTTP (30s), close DB pool
9. Old tasks exit
10. Deployment complete

Total duration: ~2-3 minutes
Client-visible impact: Zero (ALB routes only to healthy targets)
```

### Rollback Triggers

| Condition | Detection | Action |
|---|---|---|
| New task fails readiness 3 times | ECS circuit breaker | Automatic rollback to previous task definition |
| Error rate > 5% within 5 min post-deploy | CloudWatch alarm | Manual rollback decision |
| P95 latency > 2x baseline post-deploy | CloudWatch alarm | Manual investigation + rollback |
| DB migration failure | Deployment script exit code | Abort deployment; execute reverse migration |
