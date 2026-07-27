# Deployment Architecture — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-design/scalability-design.md` §1 (ECS task definition, ALB target group, startup sequence)
- Consumes: `construction/platform-core/nfr-design/reliability-design.md` §3 (health checks), §4 (graceful degradation), §5 (failover)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §4.1 (ECS Fargate), §4.3 (ALB)
- Consumes: `inception/application-design/services.md` §3 (single account AWS placement)

---

## 1. AWS Region and Availability Zone Placement

| Parameter | Value | Rationale |
|---|---|---|
| Region | us-east-1 | Project constraint; single region deployment |
| VPC | Single VPC with 2 AZs minimum | High availability without cross-region complexity |
| AZ spread | ECS placement strategy: `spread` by `attribute:ecs.availability-zone` | Survive single AZ failure |
| Subnet model | Public subnets (ALB), Private subnets (ECS tasks, RDS, ElastiCache) | Defense in depth; no direct internet access to compute |

### 1.1 Network Topology

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        VPC: 10.0.0.0/16 (us-east-1)                          │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  ┌─── Public Subnets (2 AZs) ──────────────────────────────────────────┐   │
│  │  10.0.0.0/24 (us-east-1a)    10.0.1.0/24 (us-east-1b)              │   │
│  │                                                                      │   │
│  │  [ALB: platform-core-alb]                                            │   │
│  │    Listener: HTTPS:443 (ACM certificate)                             │   │
│  │    Listener: HTTP:80 (redirect to HTTPS)                             │   │
│  │                                                                      │   │
│  │  [NAT Gateway x2] (one per AZ for egress)                           │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                              │
│  ┌─── Private Subnets — Application (2 AZs) ───────────────────────────┐   │
│  │  10.0.10.0/24 (us-east-1a)   10.0.11.0/24 (us-east-1b)             │   │
│  │                                                                      │   │
│  │  [ECS Fargate Tasks: platform-core-service]                          │   │
│  │    Task 1 (AZ-a)    Task 2 (AZ-b)    ... up to 8                    │   │
│  │                                                                      │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                              │
│  ┌─── Private Subnets — Data (2 AZs) ──────────────────────────────────┐   │
│  │  10.0.20.0/24 (us-east-1a)   10.0.21.0/24 (us-east-1b)             │   │
│  │                                                                      │   │
│  │  [RDS PostgreSQL 16 — Multi-AZ]                                      │   │
│  │  [ElastiCache Redis 7 Serverless]                                    │   │
│  │                                                                      │   │
│  └──────────────────────────────────────────────────────────────────────┘   │
│                                                                              │
│  VPC Endpoints (Private):                                                    │
│    - com.amazonaws.us-east-1.sqs (Interface)                                │
│    - com.amazonaws.us-east-1.secretsmanager (Interface)                     │
│    - com.amazonaws.us-east-1.ssm (Interface)                                │
│    - com.amazonaws.us-east-1.ecr.api (Interface)                            │
│    - com.amazonaws.us-east-1.ecr.dkr (Interface)                            │
│    - com.amazonaws.us-east-1.s3 (Gateway)                                   │
│    - com.amazonaws.us-east-1.logs (Interface)                               │
│    - com.amazonaws.us-east-1.xray (Interface)                               │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. ECS Fargate Task Definition

### 2.1 Task Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Family | `platform-core-task` | Revision-tracked; rollback targets prior revision |
| CPU | 512 units (0.5 vCPU) | Sufficient for 100 RPS sustained; Node.js single-threaded workload |
| Memory | 1024 MB | Node.js heap (768 MB) + ADOT sidecar (128 MB) + OS overhead |
| Network mode | `awsvpc` | Required for Fargate; gives each task its own ENI |
| Launch type | FARGATE | Serverless containers; no cluster management |
| Platform version | LATEST | Access to latest Fargate features and security patches |
| Execution role | `platform-core-execution-role` | Pull images from ECR, retrieve secrets |
| Task role | `platform-core-task-role` | Runtime AWS API access (SQS, SSM, Secrets Manager) |

### 2.2 Container Definitions

#### Application Container: `platform-core-app`

```json
{
  "name": "platform-core-app",
  "image": "{account}.dkr.ecr.us-east-1.amazonaws.com/platform-core:{git-sha}",
  "essential": true,
  "cpu": 448,
  "memory": 896,
  "memoryReservation": 768,
  "portMappings": [
    { "containerPort": 3001, "protocol": "tcp" }
  ],
  "command": ["node", "--max-old-space-size=768", "dist/main.js"],
  "healthCheck": {
    "command": ["CMD-SHELL", "curl -f http://localhost:3001/health/live || exit 1"],
    "interval": 10,
    "timeout": 5,
    "retries": 3,
    "startPeriod": 15
  },
  "environment": [
    { "name": "NODE_ENV", "value": "production" },
    { "name": "PORT", "value": "3001" },
    { "name": "OTEL_EXPORTER_OTLP_ENDPOINT", "value": "http://localhost:4318" },
    { "name": "OTEL_SERVICE_NAME", "value": "platform-core" },
    { "name": "OTEL_RESOURCE_ATTRIBUTES", "value": "deployment.environment=shared" }
  ],
  "secrets": [
    { "name": "DB_USER", "valueFrom": "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-core/db-credentials:username::" },
    { "name": "DB_PASSWORD", "valueFrom": "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-core/db-credentials:password::" },
    { "name": "DB_HOST", "valueFrom": "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-core/db-credentials:host::" },
    { "name": "REDIS_AUTH_TOKEN", "valueFrom": "arn:aws:secretsmanager:us-east-1:{account}:secret:platform-core/redis-auth:token::" },
    { "name": "COGNITO_USER_POOL_ID", "valueFrom": "arn:aws:ssm:us-east-1:{account}:parameter/platform-core/cognito-pool-id" },
    { "name": "COGNITO_CLIENT_IDS", "valueFrom": "arn:aws:ssm:us-east-1:{account}:parameter/platform-core/cognito-client-ids" },
    { "name": "SQS_QUEUE_URL", "valueFrom": "arn:aws:ssm:us-east-1:{account}:parameter/platform-core/sqs-queue-url" },
    { "name": "CORS_ALLOWED_ORIGINS", "valueFrom": "arn:aws:ssm:us-east-1:{account}:parameter/platform-core/cors-origins" }
  ],
  "logConfiguration": {
    "logDriver": "awslogs",
    "options": {
      "awslogs-group": "/ecs/platform-core",
      "awslogs-region": "us-east-1",
      "awslogs-stream-prefix": "app"
    }
  },
  "stopTimeout": 30
}
```

#### Sidecar Container: `adot-collector`

```json
{
  "name": "adot-collector",
  "image": "public.ecr.aws/aws-observability/aws-otel-collector:latest",
  "essential": false,
  "cpu": 64,
  "memory": 128,
  "portMappings": [
    { "containerPort": 4317, "protocol": "tcp" },
    { "containerPort": 4318, "protocol": "tcp" }
  ],
  "environment": [
    { "name": "AOT_CONFIG_CONTENT", "value": "extensions:\\n  health_check:\\nreceivers:\\n  otlp:\\n    protocols:\\n      grpc:\\n        endpoint: 0.0.0.0:4317\\n      http:\\n        endpoint: 0.0.0.0:4318\\nexporters:\\n  awsxray:\\n    region: us-east-1\\n  awsemf:\\n    region: us-east-1\\n    namespace: platform-core\\n    log_group_name: /ecs/platform-core/metrics\\nservice:\\n  extensions: [health_check]\\n  pipelines:\\n    traces:\\n      receivers: [otlp]\\n      exporters: [awsxray]\\n    metrics:\\n      receivers: [otlp]\\n      exporters: [awsemf]" }
  ],
  "logConfiguration": {
    "logDriver": "awslogs",
    "options": {
      "awslogs-group": "/ecs/platform-core",
      "awslogs-region": "us-east-1",
      "awslogs-stream-prefix": "adot"
    }
  }
}
```

---

## 3. VPC Subnet Placement

| Component | Subnet Type | Security Group | Rationale |
|---|---|---|---|
| ALB | Public (2 AZs) | `sg-alb`: inbound 443/80 from 0.0.0.0/0 | Internet-facing TLS termination |
| ECS Tasks | Private Application (2 AZs) | `sg-ecs`: inbound 3001 from sg-alb only | No direct internet access; ALB-only ingress |
| RDS PostgreSQL | Private Data (2 AZs) | `sg-rds`: inbound 5432 from sg-ecs only | Database accessible only from application tasks |
| ElastiCache Redis | Private Data (2 AZs) | `sg-redis`: inbound 6379 from sg-ecs only | Cache accessible only from application tasks |
| VPC Endpoints | Private Application (2 AZs) | `sg-vpce`: inbound 443 from sg-ecs | AWS API access without NAT traversal |

### 3.1 Security Group Rules

```
sg-alb:
  Inbound:  TCP 443  from 0.0.0.0/0 (HTTPS)
            TCP 80   from 0.0.0.0/0 (HTTP redirect)
  Outbound: TCP 3001 to sg-ecs

sg-ecs:
  Inbound:  TCP 3001 from sg-alb
  Outbound: TCP 5432 to sg-rds
            TCP 6379 to sg-redis
            TCP 443  to sg-vpce (AWS APIs)
            TCP 443  to 0.0.0.0/0 (Cognito JWKS via NAT)

sg-rds:
  Inbound:  TCP 5432 from sg-ecs
  Outbound: None required

sg-redis:
  Inbound:  TCP 6379 from sg-ecs
  Outbound: None required

sg-vpce:
  Inbound:  TCP 443  from sg-ecs
  Outbound: None required
```

---

## 4. Load Balancer Configuration

### 4.1 Application Load Balancer

| Parameter | Value |
|---|---|
| Name | `platform-core-alb` |
| Scheme | internet-facing |
| IP type | ipv4 |
| Subnets | Public subnets (2 AZs) |
| Security group | sg-alb |
| Idle timeout | 60 seconds |
| HTTP/2 | Enabled |
| Drop invalid headers | true |
| Desync mitigation | strictest |

### 4.2 Listener Rules

| Listener | Port | Action |
|---|---|---|
| HTTPS | 443 | Forward to `platform-core-tg` (default); ACM certificate with auto-renewal |
| HTTP | 80 | Redirect to HTTPS (301) |

### 4.3 Target Group

| Parameter | Value | Rationale |
|---|---|---|
| Name | `platform-core-tg` |  |
| Protocol | HTTP | TLS terminated at ALB |
| Port | 3001 | NestJS application port |
| Target type | ip | Required for awsvpc Fargate tasks |
| Health check path | `/health` | Readiness probe; checks PostgreSQL, Redis, JWKS |
| Health check interval | 30s | Balance between detection speed and task startup |
| Healthy threshold | 2 | Two consecutive 200s = healthy |
| Unhealthy threshold | 3 | Three consecutive failures = deregistered |
| Health check timeout | 5s | Aligns with dependency probe timeouts |
| Deregistration delay | 300s | Allow in-flight requests to complete on scale-in |
| Stickiness | Disabled | Stateless design; no session affinity |
| Algorithm | Round robin | Even distribution across tasks |
| Slow start | 30s | Warm connection pools before full traffic |

---

## 5. Service Networking

### 5.1 Service Discovery

| Parameter | Value |
|---|---|
| Method | ALB-based routing (no Cloud Map for single service) |
| Internal DNS | RDS endpoint via Secrets Manager; ElastiCache endpoint via Secrets Manager |
| Cross-service | Not applicable; platform-core is the sole API service in this unit |

### 5.2 Egress Routing

| Destination | Path | Rationale |
|---|---|---|
| SQS | VPC Interface Endpoint | No NAT cost; private connectivity |
| Secrets Manager | VPC Interface Endpoint | Secret retrieval at startup and rotation |
| SSM Parameter Store | VPC Interface Endpoint | Configuration retrieval at startup |
| ECR | VPC Interface Endpoint | Image pull without NAT |
| CloudWatch Logs | VPC Interface Endpoint | Log shipping without NAT |
| X-Ray | VPC Interface Endpoint | Trace export without NAT |
| S3 | VPC Gateway Endpoint | ECR layer cache; free gateway endpoint |
| Cognito JWKS | NAT Gateway | External HTTPS to Cognito regional endpoint |

---

## 6. Auto-Scaling Policy

### 6.1 ECS Service Auto Scaling

| Parameter | Value |
|---|---|
| Service | `platform-core-service` |
| Min capacity | 2 tasks |
| Max capacity | 8 tasks |
| Scalable dimension | `ecs:service:DesiredCount` |

### 6.2 Scaling Policies

| Policy | Type | Metric | Target | Cooldown (out/in) |
|---|---|---|---|---|
| CPU tracking | Target Tracking | `ECSServiceAverageCPUUtilization` | 60% | 60s / 300s |
| Request count | Target Tracking | `ALBRequestCountPerTarget` | 100 | 60s / 300s |
| CPU emergency | Step Scaling | CPU > 85% for 60s | +2 tasks | 60s |
| 5xx emergency | Step Scaling | 5XX > 5% for 30s | +1 task | 120s |

### 6.3 Scaling Behavior

- Scale-out: Responds within 60 seconds of threshold breach; new task serves traffic in ~15 seconds after launch
- Scale-in: Conservative 300-second cooldown prevents flapping; deregistration delay (300s) drains connections
- Floor guarantee: Minimum 2 tasks ensures AZ redundancy at all times
- Ceiling alert: CloudWatch alarm when tasks = 8 AND any scaling metric elevated

---

## 7. Deployment Strategy

### 7.1 Rolling Update Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Deployment type | Rolling update | Simplest; supports circuit breaker |
| Minimum healthy percent | 50% | At min 2 tasks: 1 task stays healthy during deploy |
| Maximum percent | 200% | Allows new tasks to start before old ones drain |
| Circuit breaker | Enabled with auto-rollback | Detects failed deployment; reverts to last good revision |
| Health check grace period | 30s | Allow task startup before health check starts counting |

### 7.2 Deployment Flow

```
1. New task definition registered (new image digest)
2. ECS launches new task(s) (up to maximumPercent)
3. New task passes container health check (15s)
4. ALB marks new task healthy (2 consecutive /health 200s)
5. ALB begins routing traffic to new task
6. ECS drains old task (deregistration delay 300s)
7. Old task receives SIGTERM; graceful shutdown (30s budget)
8. Old task terminated

On failure (circuit breaker):
- New tasks fail health checks repeatedly
- Circuit breaker triggers after deployment threshold failures
- ECS automatically rolls back to previous task definition revision
- No manual intervention required
```

### 7.3 Image Tagging Strategy

| Tag | Purpose | Example |
|---|---|---|
| Git SHA (immutable) | Production deployment reference | `abc123def456` |
| `latest` | Development convenience only; never used in production | N/A |
| Digest | Task definition pins by digest for reproducibility | `sha256:...` |
