# Deployment Architecture — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Scalability Design | `construction/workspace-collaboration/nfr-design/scalability-design.md` | §1 Phase 1 single-task, §1.3 vertical scaling, §2 auto-scaling |
| Reliability Design | `construction/workspace-collaboration/nfr-design/reliability-design.md` | §3 Health checks, §5 Failover, §7 Deployment reliability |
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §4.1 ECS Fargate, §4.2 Networking |
| Application Design Services | `inception/application-design/services.md` | §5 S2 platform-api lifecycle/scaling |

---

## 1. AWS Region and AZ Placement

| Parameter | Value | Rationale |
|---|---|---|
| Region | us-east-1 | Project constraint: single region |
| AZ strategy (Phase 1) | Single AZ (private subnet) | Single-task deployment; cost optimization; NAT in one AZ |
| AZ strategy (Phase 2) | Multi-AZ (2 AZs minimum) | Required for multi-task HA after coordination POC |
| VPC | Shared project VPC | Single VPC per project constraint |

### Subnet Placement

```
VPC (10.0.0.0/16)
├── Public Subnets (2 AZs)
│   ├── us-east-1a: 10.0.1.0/24  ── ALB, NAT Gateway
│   └── us-east-1b: 10.0.2.0/24  ── ALB (multi-AZ requirement)
├── Private Subnets (Application)
│   ├── us-east-1a: 10.0.10.0/24 ── ECS Fargate Tasks (D2 platform-api)
│   └── us-east-1b: 10.0.11.0/24 ── (Phase 2: second task AZ)
└── Isolated Subnets (Data)
    ├── us-east-1a: 10.0.20.0/24 ── RDS PostgreSQL Primary
    └── us-east-1b: 10.0.21.0/24 ── (RDS Multi-AZ standby when enabled)
```

---

## 2. ECS Fargate Task Definition

### Phase 1 — Single Task (Initial Deployment)

```json
{
  "family": "d2-platform-api",
  "taskRoleArn": "arn:aws:iam::ACCOUNT:role/d2-platform-api-task-role",
  "executionRoleArn": "arn:aws:iam::ACCOUNT:role/d2-platform-api-execution-role",
  "networkMode": "awsvpc",
  "requiresCompatibilities": ["FARGATE"],
  "cpu": "512",
  "memory": "1024",
  "runtimePlatform": {
    "cpuArchitecture": "ARM64",
    "operatingSystemFamily": "LINUX"
  },
  "containerDefinitions": [
    {
      "name": "d2-api",
      "image": "${AWS_ACCOUNT_ID}.dkr.ecr.us-east-1.amazonaws.com/d2-platform-api:${GIT_SHA}",
      "essential": true,
      "portMappings": [
        {
          "containerPort": 3000,
          "protocol": "tcp",
          "name": "http"
        }
      ],
      "readonlyRootFilesystem": true,
      "environment": [
        { "name": "NODE_ENV", "value": "production" },
        { "name": "NODE_OPTIONS", "value": "--max-old-space-size=512" },
        { "name": "PORT", "value": "3000" },
        { "name": "AWS_REGION", "value": "us-east-1" },
        { "name": "APP_VERSION", "value": "${GIT_SHA}" },
        { "name": "LOG_LEVEL", "value": "info" },
        { "name": "SOCKETIO_NAMESPACE", "value": "/collaboration" },
        { "name": "SOCKETIO_MAX_BUFFER_SIZE", "value": "1048576" },
        { "name": "SOCKETIO_PING_TIMEOUT", "value": "20000" },
        { "name": "SOCKETIO_PING_INTERVAL", "value": "25000" },
        { "name": "DB_POOL_MIN", "value": "2" },
        { "name": "DB_POOL_MAX", "value": "10" },
        { "name": "HOCUSPOCUS_DEBOUNCE_MS", "value": "2000" },
        { "name": "HOCUSPOCUS_MAX_DIRTY_MS", "value": "30000" }
      ],
      "secrets": [
        {
          "name": "DB_SECRET_ARN",
          "valueFrom": "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:/d2/db-credentials"
        },
        {
          "name": "COGNITO_USER_POOL_ID",
          "valueFrom": "arn:aws:ssm:us-east-1:ACCOUNT:parameter/d2/cognito-pool-id"
        },
        {
          "name": "COGNITO_CLIENT_ID",
          "valueFrom": "arn:aws:ssm:us-east-1:ACCOUNT:parameter/d2/cognito-client-id"
        }
      ],
      "healthCheck": {
        "command": ["CMD-SHELL", "curl -f http://localhost:3000/health/live || exit 1"],
        "interval": 10,
        "timeout": 5,
        "retries": 3,
        "startPeriod": 30
      },
      "stopTimeout": 45,
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": {
          "awslogs-group": "/ecs/d2-platform-api",
          "awslogs-region": "us-east-1",
          "awslogs-stream-prefix": "d2",
          "awslogs-create-group": "true"
        }
      },
      "linuxParameters": {
        "initProcessEnabled": true
      },
      "mountPoints": [
        {
          "sourceVolume": "tmp",
          "containerPath": "/tmp",
          "readOnly": false
        }
      ]
    }
  ],
  "volumes": [
    {
      "name": "tmp",
      "host": {}
    }
  ]
}
```

### Vertical Scaling Steps

| Step | CPU | Memory | Node.js Heap | Trigger |
|---|---|---|---|---|
| Initial | 0.5 vCPU | 1024 MB | 512 MB | Baseline |
| Step 1 | 1.0 vCPU | 2048 MB | 1024 MB | >50 connections sustained or CPU >70% at 0.5 vCPU |
| Step 2 | 2.0 vCPU | 4096 MB | 2048 MB | >100 connections sustained or CPU >70% at 1 vCPU |
| Maximum | 4.0 vCPU | 8192 MB | 4096 MB | Before Phase 2 POC triggered |

---

## 3. ECS Service Configuration

### Phase 1 — Stop-Before-Start

```json
{
  "cluster": "d2-cluster",
  "serviceName": "d2-platform-api",
  "taskDefinition": "d2-platform-api:LATEST",
  "desiredCount": 1,
  "launchType": "FARGATE",
  "platformVersion": "1.4.0",
  "deploymentConfiguration": {
    "minimumHealthyPercent": 0,
    "maximumPercent": 100,
    "deploymentCircuitBreaker": {
      "enable": true,
      "rollback": true
    }
  },
  "networkConfiguration": {
    "awsvpcConfiguration": {
      "subnets": ["subnet-private-1a"],
      "securityGroups": ["sg-d2-platform-api"],
      "assignPublicIp": "DISABLED"
    }
  },
  "loadBalancers": [
    {
      "targetGroupArn": "arn:aws:elasticloadbalancing:us-east-1:ACCOUNT:targetgroup/d2-api-tg/...",
      "containerName": "d2-api",
      "containerPort": 3000
    }
  ],
  "healthCheckGracePeriodSeconds": 60,
  "enableExecuteCommand": false,
  "propagateTags": "SERVICE",
  "tags": [
    { "key": "project", "value": "aws-debut" },
    { "key": "service", "value": "d2-platform-api" },
    { "key": "environment", "value": "shared" },
    { "key": "owner", "value": "platform-team" }
  ]
}
```

**Deployment constraint**: `minimumHealthyPercent=0` and `maximumPercent=100` ensures the old task is fully stopped before the new task starts. This guarantees no two D2 tasks run simultaneously (required because workspace-collaboration lacks Redis coordination).

### Phase 2 — Rolling Update (Post-Coordination POC)

```json
{
  "desiredCount": 2,
  "deploymentConfiguration": {
    "minimumHealthyPercent": 50,
    "maximumPercent": 200,
    "deploymentCircuitBreaker": {
      "enable": true,
      "rollback": true
    }
  }
}
```

---

## 4. Load Balancer Configuration

### Application Load Balancer

| Parameter | Value | Rationale |
|---|---|---|
| Scheme | internet-facing | Receives traffic from CloudFront |
| Subnets | Public subnets (both AZs) | ALB multi-AZ requirement |
| Security group | sg-alb-public | Inbound: 443 from CloudFront prefix list; Outbound: container port to ECS SG |
| Idle timeout | 120 seconds | WebSocket connections need extended timeout |
| HTTP/2 | Enabled | For REST API endpoints |
| Desync mitigation | Strictest | Security hardening |
| Drop invalid headers | Enabled | Prevent header injection |

### HTTPS Listener

```json
{
  "Port": 443,
  "Protocol": "HTTPS",
  "SslPolicy": "ELBSecurityPolicy-TLS13-1-2-2021-06",
  "Certificates": [
    {
      "CertificateArn": "arn:aws:acm:us-east-1:ACCOUNT:certificate/CERT_ID"
    }
  ],
  "DefaultActions": [
    {
      "Type": "fixed-response",
      "FixedResponseConfig": {
        "StatusCode": "404",
        "ContentType": "application/json",
        "MessageBody": "{\"error\":\"not_found\"}"
      }
    }
  ]
}
```

### Listener Rules

| Priority | Condition | Target Group | Notes |
|---|---|---|---|
| 10 | Path: `/collaboration/*` AND Header: `Upgrade: websocket` | d2-api-tg | WebSocket upgrade for Socket.IO |
| 20 | Path: `/socket.io/*` | d2-api-tg | Socket.IO polling fallback |
| 30 | Path: `/api/v1/*` | d2-api-tg | REST API endpoints |
| 40 | Path: `/health*` | d2-api-tg | Health check endpoints |

### Target Group

```json
{
  "Name": "d2-api-tg",
  "Protocol": "HTTP",
  "Port": 3000,
  "TargetType": "ip",
  "VpcId": "vpc-...",
  "HealthCheckProtocol": "HTTP",
  "HealthCheckPath": "/health",
  "HealthCheckPort": "3000",
  "HealthCheckIntervalSeconds": 10,
  "HealthCheckTimeoutSeconds": 5,
  "HealthyThresholdCount": 2,
  "UnhealthyThresholdCount": 3,
  "Matcher": { "HttpCode": "200" },
  "TargetGroupAttributes": [
    { "Key": "deregistration_delay.timeout_seconds", "Value": "45" },
    { "Key": "stickiness.enabled", "Value": "false" }
  ]
}
```

---

## 5. CloudFront Distribution

| Parameter | Value | Rationale |
|---|---|---|
| Origin | ALB DNS name (HTTPS only) | TLS to origin |
| Origin protocol | HTTPS only | No plaintext to origin |
| Viewer protocol | HTTPS only (redirect HTTP) | Enforce TLS |
| Security policy | TLSv1.2_2021 | Minimum TLS 1.2, prefer 1.3 |
| WebSocket support | Enabled | Required for Socket.IO |
| Cache policy (API) | CachingDisabled (Managed) | Dynamic API responses |
| Cache policy (WebSocket) | CachingDisabled | Real-time connections |
| Origin request policy | AllViewerExceptHostHeader | Forward all headers except Host |
| Response headers policy | Custom: HSTS, X-Content-Type-Options, X-Frame-Options | Security headers |
| WAF | Regional WAF Web ACL | Rate limiting: 10 connections/IP/second |

### WAF Rules

| Rule | Action | Configuration |
|---|---|---|
| Rate-based (IP) | Block | 100 requests/5 min per IP (new connections) |
| AWS Managed Core Rule Set | Block | Standard protections |
| AWS Managed Known Bad Inputs | Block | SQL injection, XSS patterns |
| Size restriction | Block | Body > 1MB |

---

## 6. Service Networking

### Security Groups

**sg-d2-platform-api** (ECS Tasks):
| Direction | Protocol | Port | Source/Destination | Purpose |
|---|---|---|---|---|
| Inbound | TCP | 3000 | sg-alb-public | ALB to container |
| Outbound | TCP | 5432 | sg-rds-postgres | DB access |
| Outbound | TCP | 6379 | sg-elasticache (future) | Redis access |
| Outbound | TCP | 443 | 0.0.0.0/0 (via NAT) | AWS APIs (Cognito JWKS, Secrets Manager, CloudWatch) |

**sg-alb-public** (ALB):
| Direction | Protocol | Port | Source/Destination | Purpose |
|---|---|---|---|---|
| Inbound | TCP | 443 | CloudFront prefix list | HTTPS from CDN |
| Outbound | TCP | 3000 | sg-d2-platform-api | To ECS tasks |

**sg-rds-postgres** (Database):
| Direction | Protocol | Port | Source/Destination | Purpose |
|---|---|---|---|---|
| Inbound | TCP | 5432 | sg-d2-platform-api | From D2 tasks |
| Inbound | TCP | 5432 | sg-d3-interview (future) | From D3 tasks |
| Outbound | None | - | - | No outbound needed |

### VPC Endpoints (PrivateLink)

| Service | Type | Rationale |
|---|---|---|
| com.amazonaws.us-east-1.ecr.api | Interface | ECR image pull without NAT |
| com.amazonaws.us-east-1.ecr.dkr | Interface | Docker layer pull |
| com.amazonaws.us-east-1.s3 | Gateway | ECR layers stored in S3; CloudWatch log delivery |
| com.amazonaws.us-east-1.logs | Interface | CloudWatch Logs without NAT |
| com.amazonaws.us-east-1.secretsmanager | Interface | Secret retrieval at startup |
| com.amazonaws.us-east-1.ssm | Interface | Parameter Store access |
| com.amazonaws.us-east-1.monitoring | Interface | CloudWatch metrics PutMetricData |

---

## 7. Auto-Scaling Policy

### Phase 1 — No Auto-Scaling (Single Task)

Phase 1 uses a fixed `desiredCount=1`. Scaling is manual via task definition size increase (vertical scaling steps in Section 2).

Monitoring thresholds that trigger coordination POC (no auto-scaling action):
- Active connections > 100 sustained 7 days
- CPU > 70% at 2 vCPU sustained 5 minutes
- Memory > 75% at 4096 MB sustained 5 minutes
- Event loop P95 > 50ms during normal operation

### Phase 2 — ECS Service Auto Scaling

```json
{
  "ScalableTarget": {
    "ServiceNamespace": "ecs",
    "ResourceId": "service/d2-cluster/d2-platform-api",
    "ScalableDimension": "ecs:service:DesiredCount",
    "MinCapacity": 2,
    "MaxCapacity": 4
  },
  "ScalingPolicies": [
    {
      "PolicyName": "d2-cpu-target-tracking",
      "PolicyType": "TargetTrackingScaling",
      "TargetTrackingScalingPolicyConfiguration": {
        "TargetValue": 60.0,
        "PredefinedMetricSpecification": {
          "PredefinedMetricType": "ECSServiceAverageCPUUtilization"
        },
        "ScaleOutCooldown": 60,
        "ScaleInCooldown": 300
      }
    },
    {
      "PolicyName": "d2-memory-target-tracking",
      "PolicyType": "TargetTrackingScaling",
      "TargetTrackingScalingPolicyConfiguration": {
        "TargetValue": 70.0,
        "PredefinedMetricSpecification": {
          "PredefinedMetricType": "ECSServiceAverageMemoryUtilization"
        },
        "ScaleOutCooldown": 60,
        "ScaleInCooldown": 300
      }
    }
  ]
}
```

---

## 8. Graceful Shutdown Sequence

```
SIGTERM received (ECS stop signal)
  |
  v (0s)
Stop accepting new WebSocket handshakes
  |
  v (1s)
Emit 'server.draining' to all connected clients (reconnectAfterMs: 60000)
  |
  v (2-12s)
Force-flush all dirty Hocuspocus documents (max 10s timeout)
  |
  v (12-42s)
Drain active connections (clients receive draining signal and disconnect)
  |
  v (42s)
Force-disconnect remaining sockets
  |
  v (43s)
Close pg-pool (drain active queries, max 2s)
  |
  v (45s) = stopTimeout
Process exit 0
```

ECS `stopTimeout: 45` provides the upper bound. The ALB `deregistration_delay: 45s` aligns with this to prevent routing to a draining task.

---

## 9. Deployment Rollback

| Mechanism | Trigger | Behavior |
|---|---|---|
| ECS Deployment Circuit Breaker | New task fails readiness 3x | Automatic rollback to previous task definition revision |
| Manual rollback | Post-deploy health degradation | `aws ecs update-service --task-definition d2-platform-api:PREVIOUS_REV` |
| CloudFormation/CDK rollback | Stack update failure | Automatic resource rollback |

**Rollback constraint (Phase 1)**: Rollback also uses stop-before-start. The failed new task is fully stopped before the previous revision starts. No two active D2 tasks are ever permitted.
