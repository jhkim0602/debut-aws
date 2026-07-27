# Deployment Architecture — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/nfr-design/scalability-design.md` (ECS service definition, task sizing, multi-AZ, auto-scaling policies)
- Consumes: `construction/cover-letter-authoring/nfr-design/reliability-design.md` (health checks, failover, deployment strategy)
- Consumes: `construction/cover-letter-authoring/nfr-design/security-design.md` (TLS termination, network placement, security groups)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` (Node.js 22, NestJS 11, ECS Fargate)
- Consumes: `inception/application-design/services.md` (S2 platform-api service definition, single shared environment)

---

## 1. AWS Region and AZ Placement

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Region | `us-east-1` | Single-region deployment per project constraint; Bedrock model availability |
| Availability Zones | `us-east-1a`, `us-east-1b` | Minimum 2 AZs for Multi-AZ RDS and ECS task distribution |
| VPC | Single shared VPC | One VPC for all services per project constraint |

### 1.1 Subnet Layout

```
┌─────────────────────────────────────────────────────────────────────┐
│                         VPC (10.0.0.0/16)                            │
│                                                                      │
│  PUBLIC SUBNETS (ALB placement)                                      │
│  ┌──────────────────────────┐  ┌──────────────────────────┐        │
│  │ public-a (10.0.1.0/24)   │  │ public-b (10.0.2.0/24)   │        │
│  │ us-east-1a               │  │ us-east-1b               │        │
│  │ ┌──────────────────────┐ │  │ ┌──────────────────────┐ │        │
│  │ │ Application LB (ENI) │ │  │ │ Application LB (ENI) │ │        │
│  │ └──────────────────────┘ │  │ └──────────────────────┘ │        │
│  └──────────────────────────┘  └──────────────────────────┘        │
│                                                                      │
│  PRIVATE SUBNETS (Application placement)                             │
│  ┌──────────────────────────┐  ┌──────────────────────────┐        │
│  │ app-a (10.0.10.0/24)     │  │ app-b (10.0.11.0/24)     │        │
│  │ us-east-1a               │  │ us-east-1b               │        │
│  │ ┌──────────────────────┐ │  │ ┌──────────────────────┐ │        │
│  │ │ ECS Task (platform-  │ │  │ │ ECS Task (platform-  │ │        │
│  │ │ api) instance 1      │ │  │ │ api) instance 2      │ │        │
│  │ └──────────────────────┘ │  │ └──────────────────────┘ │        │
│  └──────────────────────────┘  └──────────────────────────┘        │
│                                                                      │
│  ISOLATED SUBNETS (Database placement)                               │
│  ┌──────────────────────────┐  ┌──────────────────────────┐        │
│  │ db-a (10.0.20.0/24)      │  │ db-b (10.0.21.0/24)      │        │
│  │ us-east-1a               │  │ us-east-1b               │        │
│  │ ┌──────────────────────┐ │  │ ┌──────────────────────┐ │        │
│  │ │ RDS Primary          │ │  │ │ RDS Standby          │ │        │
│  │ └──────────────────────┘ │  │ └──────────────────────┘ │        │
│  └──────────────────────────┘  └──────────────────────────┘        │
└─────────────────────────────────────────────────────────────────────┘
```

- Public subnets: Internet-facing ALB only; NAT Gateways for egress
- Private subnets: ECS Fargate tasks; outbound via NAT Gateway
- Isolated subnets: RDS instances; no internet route; access only from app subnets

---

## 2. ECS Fargate Task Definition

### 2.1 Task Definition

```yaml
Family: platform-api
NetworkMode: awsvpc
RequiresCompatibilities: [FARGATE]
RuntimePlatform:
  CpuArchitecture: ARM64
  OperatingSystemFamily: LINUX
Cpu: "1024"          # 1 vCPU
Memory: "2048"       # 2 GB
EphemeralStorage:
  SizeInGiB: 21      # Default + 1 GB
ExecutionRoleArn: arn:aws:iam::{account}:role/platform-api-execution-role
TaskRoleArn: arn:aws:iam::{account}:role/platform-api-task-role

ContainerDefinitions:
  - Name: platform-api
    Image: {account}.dkr.ecr.us-east-1.amazonaws.com/platform-api:{tag}
    Essential: true
    PortMappings:
      - ContainerPort: 3000
        Protocol: tcp
    ReadonlyRootFilesystem: true
    Environment:
      - Name: NODE_ENV
        Value: production
      - Name: PORT
        Value: "3000"
      - Name: AUTH_JWKS_URI
        Value: "https://cognito-idp.us-east-1.amazonaws.com/{pool-id}/.well-known/jwks.json"
      - Name: DATABASE_SECRET_ARN
        Value: "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-api/rds/master"
      - Name: BEDROCK_REGION
        Value: us-east-1
      - Name: CORS_ALLOWED_ORIGINS
        Value: "https://app.example.com"
      - Name: OTEL_EXPORTER_OTLP_ENDPOINT
        Value: "http://localhost:4318"
      - Name: APP_VERSION
        Value: "{git-sha-short}"
    LogConfiguration:
      LogDriver: awslogs
      Options:
        awslogs-group: /ecs/platform-api
        awslogs-region: us-east-1
        awslogs-stream-prefix: ecs
    HealthCheck:
      Command: ["CMD-SHELL", "curl -f http://localhost:3000/health/live || exit 1"]
      Interval: 30
      Timeout: 5
      Retries: 3
      StartPeriod: 30

  - Name: otel-collector
    Image: public.ecr.aws/aws-observability/aws-otel-collector:latest
    Essential: false
    PortMappings:
      - ContainerPort: 4318
        Protocol: tcp
    Environment:
      - Name: AOT_CONFIG_CONTENT
        Value: |
          receivers:
            otlp:
              protocols:
                http:
                  endpoint: 0.0.0.0:4318
          exporters:
            awsxray: {}
            awsemf:
              namespace: PlatformApi/Custom
              log_group_name: /ecs/platform-api/metrics
          service:
            pipelines:
              traces:
                receivers: [otlp]
                exporters: [awsxray]
              metrics:
                receivers: [otlp]
                exporters: [awsemf]
    LogConfiguration:
      LogDriver: awslogs
      Options:
        awslogs-group: /ecs/platform-api/otel
        awslogs-region: us-east-1
        awslogs-stream-prefix: otel
```

### 2.2 Resource Sizing Rationale

| Resource | Value | Justification |
|----------|-------|---------------|
| CPU | 1024 units (1 vCPU) | Node.js single-threaded event loop; 1 vCPU handles 50 RPS + SSE streaming overhead |
| Memory | 2048 MB | V8 heap limit 1024 MB + runtime overhead + 50 concurrent SSE stream buffers (64 KB each = 3.2 MB) + connection pool objects |
| Architecture | ARM64 | 20% cost reduction vs x86; Node.js has full ARM64 support |
| Ephemeral storage | 21 GB | Default 20 GB + 1 GB for /tmp (read-only root filesystem with tmpfs mount) |

### 2.3 Container Image Specification

```dockerfile
FROM public.ecr.aws/docker/library/node:22-alpine AS base
WORKDIR /app

FROM base AS deps
COPY pnpm-lock.yaml package.json ./
RUN corepack enable pnpm && pnpm install --frozen-lockfile --prod

FROM base AS build
COPY pnpm-lock.yaml package.json tsconfig.json ./
RUN corepack enable pnpm && pnpm install --frozen-lockfile
COPY src ./src
RUN pnpm build

FROM base AS runtime
RUN apk add --no-cache curl tini
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY certs/rds-ca-bundle.pem ./certs/

USER node
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--max-old-space-size=1024", "dist/main.js"]
```

---

## 3. Load Balancer Configuration

### 3.1 Application Load Balancer

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Scheme | internet-facing | Receives traffic from CloudFront |
| Subnets | public-a, public-b | Multi-AZ placement |
| Security Policy | ELBSecurityPolicy-TLS13-1-2-2021-06 | TLS 1.2 minimum, prefer 1.3 |
| Idle Timeout | 300 seconds | Supports SSE streams (coaching can run up to 60s) |
| Deletion Protection | enabled | Prevent accidental removal |

### 3.2 Target Group (platform-api)

```yaml
TargetGroup:
  Name: platform-api-tg
  Protocol: HTTP
  Port: 3000
  TargetType: ip
  VpcId: {vpc-id}
  HealthCheck:
    Path: /health/ready
    Protocol: HTTP
    Port: 3000
    HealthyThresholdCount: 2
    UnhealthyThresholdCount: 3
    Interval: 15
    Timeout: 5
    Matcher:
      HttpCode: "200"
  Stickiness:
    Enabled: false     # Stateless service; no sticky sessions needed
  DeregistrationDelay: 120   # Allow SSE streams to complete during drain
  Attributes:
    - Key: deregistration_delay.timeout_seconds
      Value: "120"
    - Key: load_balancing.algorithm.type
      Value: least_outstanding_requests
```

### 3.3 Listener Rules

```yaml
Listener:
  Port: 443
  Protocol: HTTPS
  DefaultAction: fixed-response 404

  Rules:
    - Priority: 100
      Conditions:
        - Field: path-pattern
          Values: ["/api/v1/cover-letters*", "/api/v1/cover-letters/*/questions*"]
      Actions:
        - Type: forward
          TargetGroupArn: platform-api-tg

    - Priority: 200
      Conditions:
        - Field: path-pattern
          Values: ["/health/*"]
      Actions:
        - Type: forward
          TargetGroupArn: platform-api-tg
```

---

## 4. ECS Service Configuration

### 4.1 Service Definition

```yaml
Service:
  ServiceName: platform-api
  Cluster: aws-debut-cluster
  TaskDefinition: platform-api:{revision}
  LaunchType: FARGATE
  PlatformVersion: LATEST
  DesiredCount: 2
  NetworkConfiguration:
    AwsvpcConfiguration:
      Subnets: [app-a, app-b]
      SecurityGroups: [platform-api-sg]
      AssignPublicIp: DISABLED
  LoadBalancers:
    - TargetGroupArn: platform-api-tg
      ContainerName: platform-api
      ContainerPort: 3000
  DeploymentConfiguration:
    MinimumHealthyPercent: 100
    MaximumPercent: 200
    DeploymentCircuitBreaker:
      Enable: true
      Rollback: true
  HealthCheckGracePeriodSeconds: 60
  EnableExecuteCommand: true    # For debugging in shared environment
  PropagateTags: SERVICE
  Tags:
    - Key: project
      Value: aws-debut
    - Key: service
      Value: platform-api
    - Key: environment
      Value: shared
```

### 4.2 Deployment Strategy

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Type | Rolling update | Zero-downtime with min healthy 100% |
| Min healthy | 100% | At least 2 tasks always serving traffic |
| Max percent | 200% | Allows 4 tasks during deployment (old 2 + new 2) |
| Circuit breaker | Enabled with rollback | Auto-rollback if new tasks fail health checks |
| Deregistration delay | 120 seconds | In-flight SSE streams (max 60s) complete gracefully |
| Health check grace | 60 seconds | Allows cold start (JWKS fetch, pool warm-up) |

### 4.3 Deployment Lifecycle

```
1. New task definition registered with updated image tag
2. ECS starts new tasks (up to max 200%)
3. New tasks pass health check after grace period (60s)
4. ALB registers new tasks in target group
5. ALB begins routing traffic to new tasks (least_outstanding_requests)
6. Old tasks marked for deregistration
7. ALB stops sending new requests to old tasks
8. Deregistration delay (120s): existing connections drain
   - In-flight SSE streams receive completion or graceful close
   - CRUD requests complete normally
9. Old tasks stopped after drain completes
10. If new tasks fail health checks: circuit breaker triggers rollback
```

---

## 5. Service Networking

### 5.1 Security Groups

```yaml
# ALB Security Group
ALBSecurityGroup:
  Ingress:
    - Protocol: tcp
      Port: 443
      Source: 0.0.0.0/0       # Internet (CloudFront)
  Egress:
    - Protocol: tcp
      Port: 3000
      Destination: PlatformApiSecurityGroup

# Platform API Security Group
PlatformApiSecurityGroup:
  Ingress:
    - Protocol: tcp
      Port: 3000
      Source: ALBSecurityGroup  # Only from ALB
  Egress:
    - Protocol: tcp
      Port: 5432
      Destination: DatabaseSecurityGroup  # RDS
    - Protocol: tcp
      Port: 443
      Destination: 0.0.0.0/0   # AWS APIs (Bedrock, Secrets Manager, CloudWatch) via NAT

# Database Security Group
DatabaseSecurityGroup:
  Ingress:
    - Protocol: tcp
      Port: 5432
      Source: PlatformApiSecurityGroup  # Only from application tasks
  Egress: []   # No outbound needed
```

### 5.2 VPC Endpoints (PrivateLink)

| Service | Endpoint Type | Rationale |
|---------|--------------|-----------|
| `com.amazonaws.us-east-1.ecr.dkr` | Interface | Image pull without NAT |
| `com.amazonaws.us-east-1.ecr.api` | Interface | ECR API without NAT |
| `com.amazonaws.us-east-1.s3` | Gateway | ECR layer storage, free |
| `com.amazonaws.us-east-1.logs` | Interface | CloudWatch Logs without NAT |
| `com.amazonaws.us-east-1.secretsmanager` | Interface | Credential fetch without NAT |
| `com.amazonaws.us-east-1.bedrock-runtime` | Interface | AI invocations without NAT; lower latency |
| `com.amazonaws.us-east-1.xray` | Interface | Trace export without NAT |

VPC endpoints reduce NAT Gateway data processing costs and provide lower, more consistent latency for high-frequency AWS API calls (Bedrock streaming, CloudWatch metrics).

### 5.3 DNS and Service Discovery

| Component | DNS Name | Resolution |
|-----------|----------|-----------|
| ALB | `api.aws-debut.internal` | Route 53 private hosted zone A record (ALB alias) |
| RDS | `db.aws-debut.internal` | RDS endpoint (CNAME managed by AWS) |
| Platform API (internal) | via ALB target group | No service discovery needed; single ALB routes all |

Service discovery (Cloud Map) is NOT used since platform-api is a single service behind ALB. Internal service-to-service calls between S2 and S3 use the ALB internal DNS name.

---

## 6. Auto-Scaling Policy

### 6.1 ECS Service Auto Scaling

```yaml
ScalableTarget:
  ServiceNamespace: ecs
  ResourceId: service/aws-debut-cluster/platform-api
  ScalableDimension: ecs:service:DesiredCount
  MinCapacity: 2
  MaxCapacity: 6

ScalingPolicies:
  # Primary: CPU Target Tracking
  - PolicyName: platform-api-cpu-scaling
    PolicyType: TargetTrackingScaling
    TargetTrackingScalingPolicyConfiguration:
      TargetValue: 60.0
      PredefinedMetricSpecification:
        PredefinedMetricType: ECSServiceAverageCPUUtilization
      ScaleOutCooldown: 60
      ScaleInCooldown: 300
      DisableScaleIn: false

  # Safety: Memory Target Tracking
  - PolicyName: platform-api-memory-scaling
    PolicyType: TargetTrackingScaling
    TargetTrackingScalingPolicyConfiguration:
      TargetValue: 75.0
      PredefinedMetricSpecification:
        PredefinedMetricType: ECSServiceAverageMemoryUtilization
      ScaleOutCooldown: 60
      ScaleInCooldown: 300

  # Latency: Step Scaling on ALB Response Time
  - PolicyName: platform-api-latency-scaling
    PolicyType: StepScaling
    StepScalingPolicyConfiguration:
      AdjustmentType: ChangeInCapacity
      StepAdjustments:
        - MetricIntervalLowerBound: 0
          MetricIntervalUpperBound: 400
          ScalingAdjustment: 1       # 400ms-800ms: add 1 task
        - MetricIntervalLowerBound: 400
          ScalingAdjustment: 2       # >800ms: add 2 tasks
      Cooldown: 60

  # AI Load: Step Scaling on Active Streams
  - PolicyName: platform-api-stream-scaling
    PolicyType: StepScaling
    StepScalingPolicyConfiguration:
      AdjustmentType: ChangeInCapacity
      StepAdjustments:
        - MetricIntervalLowerBound: 0
          MetricIntervalUpperBound: 10
          ScalingAdjustment: 1       # 15-25 streams/instance: add 1
        - MetricIntervalLowerBound: 10
          ScalingAdjustment: 2       # >25 streams/instance: add 2
      Cooldown: 30
```

### 6.2 Scaling Behavior Summary

| Trigger | Threshold | Action | Cooldown |
|---------|-----------|--------|----------|
| CPU > 60% average | 2 evaluation periods (60s each) | Scale out | 60s out / 300s in |
| Memory > 75% average | 2 evaluation periods | Scale out | 60s out / 300s in |
| P95 response time > 400ms | 2 consecutive periods | +1 or +2 tasks | 60s |
| Active streams > 15/instance | 1 evaluation period | +1 or +2 tasks | 30s |
| Scale-in | All metrics below threshold | Remove tasks (min 2) | 300s cooldown |

### 6.3 Connection Budget at Scale

| Instance Count | Max DB Connections | RDS Limit (db.t4g.medium) | Headroom |
|---------------|-------------------|---------------------------|----------|
| 2 (baseline) | 40 | 83 | 43 (52%) |
| 4 (scaled) | 80 | 83 | 3 (4%) - approaching limit |
| 6 (max) | 120 | 83 | EXCEEDED |

**Mitigation at max scale**: If scaling reaches 5+ instances, RDS Proxy or instance upgrade to `db.t4g.large` (171 connections) is required. Alert at 4 instances triggers capacity planning review.

---

## 7. Rollback Strategy

### 7.1 ECS Deployment Circuit Breaker

```yaml
DeploymentCircuitBreaker:
  Enable: true
  Rollback: true
```

**Behavior**: If new tasks fail to reach RUNNING state or fail ALB health checks within the deployment timeout, ECS automatically rolls back to the previous stable task definition revision.

### 7.2 Manual Rollback Procedure

```bash
# Identify previous stable task definition
aws ecs describe-services --cluster aws-debut-cluster --services platform-api \
  --query 'services[0].deployments'

# Force new deployment with previous task definition
aws ecs update-service \
  --cluster aws-debut-cluster \
  --service platform-api \
  --task-definition platform-api:{previous-revision} \
  --force-new-deployment

# Verify rollback health
aws ecs wait services-stable --cluster aws-debut-cluster --services platform-api
```

### 7.3 Rollback Decision Matrix

| Signal | Automated | Manual | Evidence Required |
|--------|-----------|--------|-------------------|
| Health check failures during deploy | YES (circuit breaker) | N/A | ECS event logs |
| 5xx error rate > 5% post-deploy | NO | YES | CloudWatch alarm + correlation |
| P95 latency > 1s for 5 min | NO | YES | ALB metrics + application traces |
| Data integrity issue | NO | YES + DB PITR | Investigation report |
