# Deployment Architecture — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |
| Scalability Design | `construction/interview-runtime/nfr-design/scalability-design.md` |
| Reliability Design | `construction/interview-runtime/nfr-design/reliability-design.md` |
| Security Design | `construction/interview-runtime/nfr-design/security-design.md` |
| Application Design Services | `inception/application-design/services.md` |

---

## 1. AWS Region and Availability Zone Placement

| Parameter | Value |
|---|---|
| Region | us-east-1 |
| VPC | Shared VPC (debut-vpc) |
| Availability Zones | us-east-1a, us-east-1b |
| Subnet placement (ECS tasks) | Private subnets (one per AZ) |
| Subnet placement (ALB) | Public subnets (one per AZ) |
| Subnet placement (RDS) | Private subnets (DB subnet group spanning both AZs) |
| NAT Gateway | One per AZ (for outbound to Bedrock, Transcribe, Polly, Secrets Manager) |
| S3 access | VPC Gateway Endpoint (no NAT traversal for S3) |

---

## 2. ECS Fargate Task Definition

```yaml
Family: interview-runtime
NetworkMode: awsvpc
RequiresCompatibilities: [FARGATE]
RuntimePlatform:
  CpuArchitecture: ARM64
  OperatingSystemFamily: LINUX
Cpu: "1024"          # 1 vCPU
Memory: "2048"       # 2 GB

ContainerDefinitions:
  - Name: interview-runtime
    Image: "{account_id}.dkr.ecr.us-east-1.amazonaws.com/interview-runtime:{version}"
    Essential: true
    PortMappings:
      - ContainerPort: 8000
        Protocol: tcp
    HealthCheck:
      Command: ["CMD-SHELL", "curl -f http://localhost:8000/health || exit 1"]
      Interval: 30
      Timeout: 5
      Retries: 3
      StartPeriod: 60
    Ulimits:
      - Name: nofile
        SoftLimit: 65535
        HardLimit: 65535
    Environment:
      - Name: APP_ENV
        Value: shared
      - Name: AWS_REGION
        Value: us-east-1
      - Name: LOG_LEVEL
        Value: INFO
      - Name: UVICORN_WORKERS
        Value: "1"
      - Name: UVICORN_PORT
        Value: "8000"
    Secrets:
      - Name: DATABASE_URL
        ValueFrom: "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/db-credentials"
      - Name: TICKET_SIGNING_KEY_ARN
        ValueFrom: "arn:aws:secretsmanager:us-east-1:{account_id}:secret:/interview-runtime/ticket-signing-key"
    LogConfiguration:
      LogDriver: awslogs
      Options:
        awslogs-group: /ecs/interview-runtime
        awslogs-region: us-east-1
        awslogs-stream-prefix: ecs
        awslogs-create-group: "true"
    StopTimeout: 120

TaskRoleArn: arn:aws:iam::{account_id}:role/interview-runtime-task-role
ExecutionRoleArn: arn:aws:iam::{account_id}:role/interview-runtime-execution-role
```

### Container Specifications

| Parameter | Value | Rationale |
|---|---|---|
| Base image | python:3.12.4-slim-bookworm | Minimal attack surface; team-standardized |
| Architecture | ARM64 (Graviton) | 20% cost savings over x86; no native dependencies blocking |
| CPU | 1 vCPU (1024 units) | Sufficient for 25 concurrent sessions per task |
| Memory | 2 GB (2048 MiB) | 50 sessions x ~2 MB per session + Python runtime overhead |
| Workers | 1 uvicorn worker per task | Horizontal scaling via ECS tasks, not in-process workers |
| Port | 8000 | Internal application port (ALB terminates TLS) |
| Stop timeout | 120s | Matches ALB deregistration delay for graceful drain |

---

## 3. VPC Subnet Placement

```
Internet
    |
    v
[Internet Gateway]
    |
    v
+----------------------------------+----------------------------------+
| Public Subnet (us-east-1a)       | Public Subnet (us-east-1b)       |
|  - ALB ENI                       |  - ALB ENI                       |
|  - NAT Gateway                   |  - NAT Gateway                   |
+----------------------------------+----------------------------------+
    |                                  |
    v                                  v
+----------------------------------+----------------------------------+
| Private Subnet (us-east-1a)      | Private Subnet (us-east-1b)      |
|  - ECS Fargate Tasks (D3)        |  - ECS Fargate Tasks (D3)        |
+----------------------------------+----------------------------------+
    |                                  |
    v                                  v
+----------------------------------+----------------------------------+
| DB Subnet (us-east-1a)           | DB Subnet (us-east-1b)           |
|  - RDS Primary                   |  - RDS Standby (Multi-AZ)        |
+----------------------------------+----------------------------------+
```

### Security Groups

| SG Name | Inbound | Outbound | Attached To |
|---|---|---|---|
| sg-alb-interview | 443/tcp from 0.0.0.0/0 | 8000/tcp to sg-ecs-interview | ALB |
| sg-ecs-interview | 8000/tcp from sg-alb-interview | 5432/tcp to sg-rds-interview; 443/tcp to 0.0.0.0/0 (NAT for AWS APIs) | ECS Tasks |
| sg-rds-interview | 5432/tcp from sg-ecs-interview | None required | RDS Instance |

---

## 4. Application Load Balancer Configuration

| Parameter | Value |
|---|---|
| Scheme | Internet-facing |
| Type | Application |
| IP address type | IPv4 |
| Subnets | Public subnets (both AZs) |
| Security group | sg-alb-interview |

### Listener Configuration

| Listener | Protocol | Port | Action |
|---|---|---|---|
| HTTP | HTTP | 80 | Redirect to HTTPS (301) |
| HTTPS | HTTPS | 443 | Forward to target group |

### HTTPS Listener Rules

| Priority | Condition | Action |
|---|---|---|
| 1 | Path: /api/v1/interviews/* | Forward to tg-interview-runtime |
| 2 | Path: /health, /ready | Forward to tg-interview-runtime |
| Default | No match | Return 404 |

### TLS Configuration

| Parameter | Value |
|---|---|
| Certificate | ACM-managed (auto-renewed) |
| Security policy | ELBSecurityPolicy-TLS13-1-2-2021-06 |
| ALPN policy | HTTP2Preferred |

### Target Group Configuration

| Parameter | Value |
|---|---|
| Name | tg-interview-runtime |
| Target type | IP (awsvpc mode) |
| Protocol | HTTP |
| Port | 8000 |
| VPC | debut-vpc |
| Health check path | /health |
| Health check interval | 30s |
| Health check timeout | 5s |
| Healthy threshold | 2 consecutive 200 |
| Unhealthy threshold | 3 consecutive non-200 |
| Deregistration delay | 120s |
| Stickiness | Disabled (WebSocket uses connection-level affinity inherently) |
| Idle timeout | 300s (accommodates long-lived WebSocket connections) |

### WAF WebACL (Attached to ALB)

| Rule | Configuration | Action |
|---|---|---|
| IP rate limit | 1000 requests per 5 minutes per IP | Block |
| AWS Managed - SQL injection | AWSManagedRulesSQLiRuleSet | Block |
| AWS Managed - XSS | AWSManagedRulesCommonRuleSet (XSS subset) | Block |
| AWS Managed - Known bad inputs | AWSManagedRulesKnownBadInputsRuleSet | Block |
| Size constraint | Body > 2 MB | Block |

---

## 5. ECS Service Configuration

```yaml
ServiceName: interview-runtime
Cluster: debut-shared
TaskDefinition: interview-runtime:{revision}
DesiredCount: 2
LaunchType: FARGATE

NetworkConfiguration:
  AwsvpcConfiguration:
    Subnets:
      - subnet-private-1a
      - subnet-private-1b
    SecurityGroups:
      - sg-ecs-interview
    AssignPublicIp: DISABLED

LoadBalancers:
  - TargetGroupArn: arn:aws:elasticloadbalancing:us-east-1:{account_id}:targetgroup/tg-interview-runtime/*
    ContainerName: interview-runtime
    ContainerPort: 8000

DeploymentConfiguration:
  MinimumHealthyPercent: 50
  MaximumPercent: 200
  DeploymentCircuitBreaker:
    Enable: true
    Rollback: true

ServiceRegistries: []  # No Cloud Map; ALB handles routing

EnableExecuteCommand: true  # For debugging via ECS Exec (IAM-gated)
```

---

## 6. Auto-Scaling Policy

### Primary: Target Tracking on Custom Metric (Session Density)

| Parameter | Value |
|---|---|
| Policy name | interview-runtime-session-density |
| Scaling type | TargetTrackingScaling |
| Metric | Custom CloudWatch: `interview-runtime/active_sessions` (Average per task) |
| Target value | 25 sessions per task |
| Scale-out cooldown | 60 seconds |
| Scale-in cooldown | 300 seconds |
| Min capacity | 2 |
| Max capacity | 10 |

### Secondary: Step Scaling on CPU

| Threshold | Duration | Action |
|---|---|---|
| 60-75% CPU | 3 minutes | +1 task |
| 75-90% CPU | 2 minutes | +2 tasks |
| > 90% CPU | 1 minute | +3 tasks (emergency) |
| < 30% CPU | 10 minutes | -1 task |

### Tertiary: Memory Threshold

| Threshold | Duration | Action |
|---|---|---|
| > 70% memory | 3 minutes | +1 task |
| < 40% memory | 10 minutes | -1 task |

### Scaling Timeline

```
t=0:      Session density exceeds 25/task sustained
t=2m:     CloudWatch alarm fires (2-minute evaluation)
t=2m:     Auto-scaling decides +1 task
t=3m:     Cooldown expires; scaling action executes
t=3m:     New Fargate task starts (ECR image pull)
t=4m:     Container starts, uvicorn binds port 8000
t=4.5m:   Health check passes (2 consecutive 200 from ALB)
t=4.5m:   ALB registers target; new task receives connections
Total:    ~4.5 minutes from trigger to accepting traffic
```

---

## 7. Service Networking

### Internal DNS / Service Discovery

interview-runtime does not use AWS Cloud Map for service discovery. Communication patterns:

| From | To | Resolution |
|---|---|---|
| Browser | interview-runtime | Public ALB DNS (e.g., interview.debut.example.com via Route 53) |
| interview-runtime | platform-api (S2) | Private ALB DNS or internal ALB listener rule |
| interview-runtime | RDS | RDS endpoint DNS (e.g., debut-interview.{id}.us-east-1.rds.amazonaws.com) |
| interview-runtime | AWS Services | AWS service endpoints via NAT or VPC endpoints |

### VPC Endpoints

| Service | Endpoint Type | Rationale |
|---|---|---|
| S3 | Gateway | Eliminates NAT cost for high-volume audio PUTs; no data transfer charges |
| ECR (ecr.api + ecr.dkr) | Interface | Image pulls during task launch stay in VPC |
| CloudWatch Logs | Interface | High-volume log shipping without NAT |
| Secrets Manager | Interface | Startup secret fetch without NAT dependency |
| STS | Interface | Token refresh for cross-service calls |

### Network Flow Summary

```
Outbound via VPC Gateway Endpoint:
  - S3 PutObject/GetObject (audio chunks, TTS output)

Outbound via VPC Interface Endpoints:
  - ECR image pull
  - CloudWatch Logs PutLogEvents
  - Secrets Manager GetSecretValue
  - STS AssumeRole

Outbound via NAT Gateway:
  - Bedrock InvokeModel (no VPC endpoint available)
  - Transcribe Streaming (WebSocket to streaming endpoint)
  - Polly SynthesizeSpeech
  - Cognito JWKS fetch (infrequent, cached 1h)
  - platform-api (D2) HTTP calls (if routed externally)
```

---

## 8. Deployment Strategy

| Parameter | Value |
|---|---|
| Strategy | Rolling update |
| Minimum healthy percent | 50% |
| Maximum percent | 200% |
| Circuit breaker | Enabled with automatic rollback |
| Deregistration delay | 120s |
| Stop timeout | 120s (SIGTERM grace) |
| Health check grace period | 60s (allows container startup) |

### Deployment Sequence

```
1. New task definition revision registered
2. ECS starts new tasks (up to MaximumPercent)
3. New tasks pull image from ECR, start uvicorn
4. ALB health check passes after 60s startup + 2 consecutive 200
5. New tasks registered in target group, begin receiving traffic
6. Old tasks deregistered (120s drain period)
   - Application receives no new connections
   - Active WebSocket connections receive server_drain message
   - Pending S3 uploads and DB transactions flush
7. After deregistration delay: SIGTERM sent to old tasks
8. After stop timeout (120s): SIGKILL if still running
9. If new tasks fail health checks: circuit breaker triggers rollback
   - New tasks stopped
   - Previous task definition revision re-launched
```

### Rollback Triggers

| Condition | Action |
|---|---|
| Health check failure (3 consecutive) on new tasks | Automatic rollback via circuit breaker |
| Error rate > 5% within 5 minutes of deployment | Manual rollback (alarm notifies) |
| P95 latency > 2x baseline within 5 minutes | Manual rollback (alarm notifies) |
