# Deployment Architecture — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Scalability Design | `construction/resume-document/nfr-design/scalability-design.md` |
| Reliability Design | `construction/resume-document/nfr-design/reliability-design.md` |
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |
| Services Architecture | `inception/application-design/services.md` |

---

## 1. Region and AZ Placement

| Parameter | Value | Rationale |
|---|---|---|
| AWS Region | `us-east-1` | Project constraint: single region |
| Availability Zones | `us-east-1a`, `us-east-1b` | Multi-AZ for redundancy; 2 AZs sufficient for 99.9% availability target |
| VPC | Single shared VPC | Project constraint: one VPC, one shared execution environment |
| Subnet placement (service) | Private subnets (one per AZ) | No public IP; ingress only via ALB |
| Subnet placement (ALB) | Public subnets (one per AZ) | Internet-facing load balancer |
| Subnet placement (RDS) | Private subnets (DB subnet group, both AZs) | Multi-AZ failover across AZs |

---

## 2. ECS Fargate Task Definition

### 2.1 Task Configuration

```yaml
TaskDefinition:
  Family: platform-api
  RequiresCompatibilities: [FARGATE]
  NetworkMode: awsvpc
  Cpu: "512"           # 0.5 vCPU
  Memory: "1024"       # 1 GB
  RuntimePlatform:
    CpuArchitecture: ARM64
    OperatingSystemFamily: LINUX
  ExecutionRoleArn: arn:aws:iam::{account}:role/platform-api-execution-role
  TaskRoleArn: arn:aws:iam::{account}:role/platform-api-task-role

  ContainerDefinitions:
    - Name: platform-api
      Image: "{account}.dkr.ecr.us-east-1.amazonaws.com/platform-api:{git-sha}"
      Essential: true
      PortMappings:
        - ContainerPort: 3000
          Protocol: tcp
      HealthCheck:
        Command: ["CMD-SHELL", "curl -f http://localhost:3000/health/live || exit 1"]
        Interval: 10
        Timeout: 5
        Retries: 3
        StartPeriod: 120
      LogConfiguration:
        LogDriver: awslogs
        Options:
          awslogs-group: /ecs/platform-api
          awslogs-region: us-east-1
          awslogs-stream-prefix: api
      Secrets:
        - Name: DATABASE_URL
          ValueFrom: arn:aws:secretsmanager:us-east-1:{account}:secret:platform-api/database
        - Name: INTERNAL_SERVICE_SECRET
          ValueFrom: arn:aws:secretsmanager:us-east-1:{account}:secret:platform-api/internal-service
      Environment:
        - Name: NODE_ENV
          Value: production
        - Name: PORT
          Value: "3000"
        - Name: OTEL_SERVICE_NAME
          Value: platform-api
        - Name: OTEL_EXPORTER_OTLP_ENDPOINT
          Value: http://localhost:4318
        - Name: AWS_REGION
          Value: us-east-1

    - Name: otel-collector
      Image: public.ecr.aws/aws-observability/aws-otel-collector:latest
      Essential: false
      PortMappings:
        - ContainerPort: 4318
          Protocol: tcp
      LogConfiguration:
        LogDriver: awslogs
        Options:
          awslogs-group: /ecs/platform-api/otel
          awslogs-region: us-east-1
          awslogs-stream-prefix: otel
```

### 2.2 Resource Sizing Rationale

| Parameter | Value | Rationale |
|---|---|---|
| CPU (0.5 vCPU) | 512 CPU units | NestJS monolith with 100 RPS; avg CPU < 30% at steady state per perf-design |
| Memory (1 GB) | 1024 MiB | Node.js heap 800 MB + OS/container overhead; health check deregisters at 90% |
| Architecture | ARM64 (Graviton) | 20% better price/performance for Node.js workloads |
| Ephemeral storage | 20 GB (default) | No local persistence; puppeteer temp files only |

---

## 3. ECS Service Configuration

```yaml
ECSService:
  ServiceName: platform-api
  Cluster: aws-debut-cluster
  LaunchType: FARGATE
  PlatformVersion: LATEST
  DesiredCount: 2
  DeploymentConfiguration:
    MinimumHealthyPercent: 100
    MaximumPercent: 200
    DeploymentCircuitBreaker:
      Enable: true
      Rollback: true
  NetworkConfiguration:
    AwsvpcConfiguration:
      Subnets:
        - subnet-private-1a
        - subnet-private-1b
      SecurityGroups:
        - sg-platform-api
      AssignPublicIp: DISABLED
  LoadBalancers:
    - TargetGroupArn: arn:aws:elasticloadbalancing:us-east-1:{account}:targetgroup/platform-api/...
      ContainerName: platform-api
      ContainerPort: 3000
  ServiceRegistries:
    - RegistryArn: arn:aws:servicediscovery:us-east-1:{account}:service/srv-platform-api
  EnableExecuteCommand: true
```

---

## 4. Application Load Balancer Configuration

### 4.1 ALB Resources

| Resource | Configuration |
|---|---|
| ALB | Internet-facing, public subnets (us-east-1a, us-east-1b) |
| Security group | Inbound 443 (HTTPS) from CloudFront prefix list; Outbound 3000 to private subnets |
| TLS certificate | ACM certificate for API domain |
| Security policy | `ELBSecurityPolicy-TLS13-1-2-2021-06` (TLS 1.2+ only) |
| Access logs | S3 bucket `{account}-alb-access-logs-us-east-1` |
| Idle timeout | 60s (default) |

### 4.2 Target Group

| Parameter | Value | Notes |
|---|---|---|
| Protocol | HTTP | TLS terminated at ALB |
| Port | 3000 | NestJS listening port |
| Target type | ip | Fargate awsvpc mode |
| Health check path | `/health/ready` | Verifies DB pool + memory |
| Health check interval | 15s | Fast detection |
| Healthy threshold | 3 | Prevent flapping |
| Unhealthy threshold | 2 | Fast deregistration |
| Deregistration delay | 30s | Drain in-flight requests |
| Stickiness | Disabled for resume-document paths | Stateless API; no session affinity needed |

### 4.3 Listener Rules (resume-document paths)

| Priority | Condition | Action |
|---|---|---|
| 100 | Path: `/api/resumes*` | Forward to platform-api target group |
| 110 | Path: `/internal/resume/*` | Forward to platform-api target group (internal only) |
| 200 | Path: `/health/*` | Forward to platform-api target group |

---

## 5. Service Networking

### 5.1 VPC Configuration

| Component | CIDR | Purpose |
|---|---|---|
| VPC | 10.0.0.0/16 | Shared VPC |
| Public subnet 1a | 10.0.1.0/24 | ALB, NAT Gateway |
| Public subnet 1b | 10.0.2.0/24 | ALB, NAT Gateway |
| Private subnet 1a | 10.0.10.0/24 | ECS tasks, RDS primary |
| Private subnet 1b | 10.0.11.0/24 | ECS tasks, RDS standby |

### 5.2 Security Groups

| Security Group | Inbound | Outbound | Purpose |
|---|---|---|---|
| `sg-alb` | 443 from CloudFront prefix list | 3000 to sg-platform-api | ALB |
| `sg-platform-api` | 3000 from sg-alb | 5432 to sg-rds; 443 to 0.0.0.0/0 (AWS APIs) | ECS tasks |
| `sg-rds` | 5432 from sg-platform-api | None | RDS instance |

### 5.3 Service Discovery

| Parameter | Value |
|---|---|
| Namespace | `aws-debut.local` (private DNS) |
| Service name | `platform-api.aws-debut.local` |
| DNS record type | A (routed via Route 53 private hosted zone) |
| Purpose | Internal service-to-service communication (job-control callbacks) |

### 5.4 VPC Endpoints

| Endpoint | Type | Purpose |
|---|---|---|
| `com.amazonaws.us-east-1.s3` | Gateway | S3 access without NAT (free) |
| `com.amazonaws.us-east-1.ecr.api` | Interface | ECR image pull |
| `com.amazonaws.us-east-1.ecr.dkr` | Interface | ECR Docker registry |
| `com.amazonaws.us-east-1.logs` | Interface | CloudWatch Logs |
| `com.amazonaws.us-east-1.secretsmanager` | Interface | Secrets Manager access |
| `com.amazonaws.us-east-1.ssm` | Interface | Parameter Store access |
| `com.amazonaws.us-east-1.xray` | Interface | X-Ray trace submission |

---

## 6. Auto-Scaling Policy

### 6.1 Target Tracking Policies (Primary)

| Policy | Metric | Target | Scale-Out Cooldown | Scale-In Cooldown |
|---|---|---|---|---|
| CPU utilization | `ECSServiceAverageCPUUtilization` | 70% | 60s | 300s |
| Request count | `ALBRequestCountPerTarget` | 100 requests/target | 60s | 300s |

### 6.2 Step Scaling (Emergency)

| Condition | Action | Cooldown |
|---|---|---|
| CPU > 85% for 1 min | +2 tasks | 60s |
| CPU > 95% for 1 min | +4 tasks (up to max) | 30s |
| ALB TargetResponseTime P99 > 1000ms for 2 min | +2 tasks | 60s |
| Custom: DB pool utilization > 80% for 2 min | +2 tasks | 60s |

### 6.3 Scaling Bounds

| Parameter | Value | Rationale |
|---|---|---|
| Minimum capacity | 2 | Multi-AZ redundancy; zero-downtime deploys |
| Maximum capacity | 8 | RDS max_connections (87) / pool_per_task (10) = 8.7 |
| Scale-out rate | +4 tasks/minute max | Prevent DB connection stampede |

### 6.4 Scheduled Scaling (Optional)

| Schedule | Action | Rationale |
|---|---|---|
| Weekdays 09:00 KST | Min = 3 | Anticipate business-hour traffic |
| Weekdays 22:00 KST | Min = 2 | Reduce overnight cost |

---

## 7. Deployment Strategy

### 7.1 Rolling Update Configuration

| Parameter | Value | Behavior |
|---|---|---|
| MinimumHealthyPercent | 100% | Never reduce below desired capacity |
| MaximumPercent | 200% | Deploy full parallel set before draining old |
| Circuit breaker | Enabled with auto-rollback | Rolls back if new tasks fail health checks |
| Force new deployment | Via CI/CD on image change | Triggers rolling replacement |

### 7.2 Deployment Lifecycle

```
1. CI pushes new image to ECR with git-sha tag
2. CDK updates ECS task definition (new image)
3. ECS launches new tasks (up to MaximumPercent)
4. New tasks pass startup probe (120s grace)
5. New tasks pass readiness probe (3 consecutive)
6. ALB registers new targets
7. Old tasks deregistered (30s drain)
8. Old tasks stopped
9. If health check failures exceed threshold → circuit breaker triggers rollback
```

### 7.3 Rollback Procedure

| Trigger | Action | RTO |
|---|---|---|
| Circuit breaker (auto) | ECS redeploys previous task definition | ~2 min |
| Manual (operator) | `aws ecs update-service --force-new-deployment` with previous image | ~3 min |
| CDK rollback | `cdk deploy --rollback` | ~5 min |
