# Deployment Architecture — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-design/scalability-design.md` | ECS task definition, auto-scaling policies, stateless design, rolling deployment |
| `construction/job-application-tracking/nfr-design/reliability-design.md` | Health checks, graceful shutdown, failover strategy |
| `construction/job-application-tracking/nfr-design/security-design.md` | TLS termination, WAF placement, VPC network segmentation |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | ECS Fargate 0.5 vCPU/1GB, Node.js 22, NestJS 11, ARM64 |
| `inception/application-design/services.md` | S2 platform-api as NestJS modular monolith on ECS Fargate |

---

## 1. Region and Availability Zone Placement

| Resource | Region | AZ Placement | Rationale |
|---|---|---|---|
| ECS Fargate Tasks | us-east-1 | us-east-1a, us-east-1b (spread) | AZ redundancy with min 2 tasks |
| Application Load Balancer | us-east-1 | us-east-1a, us-east-1b (multi-AZ) | Required for cross-AZ routing |
| RDS PostgreSQL | us-east-1 | Primary: us-east-1a, Standby: us-east-1b | Multi-AZ for automatic failover |
| NAT Gateway | us-east-1 | us-east-1a (single, cost optimization) | Outbound HTTPS for JWKS, OTel |
| S3 Bucket | us-east-1 | Regional (automatic cross-AZ) | 11-nine durability built-in |

---

## 2. VPC Subnet Architecture

```
VPC: 10.0.0.0/16 (platform-vpc)
|
+-- Public Subnets (ALB, NAT Gateway)
|   +-- 10.0.1.0/24 (us-east-1a) -- ALB ENI, NAT Gateway
|   +-- 10.0.2.0/24 (us-east-1b) -- ALB ENI
|
+-- Private Subnets (ECS Tasks)
|   +-- 10.0.10.0/24 (us-east-1a) -- Fargate tasks
|   +-- 10.0.11.0/24 (us-east-1b) -- Fargate tasks
|
+-- Isolated Subnets (Database)
    +-- 10.0.20.0/24 (us-east-1a) -- RDS Primary
    +-- 10.0.21.0/24 (us-east-1b) -- RDS Standby
```

| Subnet Type | Internet Access | Inbound From | Outbound To |
|---|---|---|---|
| Public | IGW (direct) | Internet (HTTPS only via ALB) | Internet |
| Private | NAT Gateway (outbound only) | ALB (port 3000) | RDS (5432), S3 (VPC Endpoint), SQS (VPC Endpoint), JWKS endpoint (NAT), OTel (localhost) |
| Isolated | None | Private subnets (5432 only) | None |

---

## 3. ECS Fargate Task Definition

```json
{
  "family": "platform-api",
  "taskRoleArn": "arn:aws:iam::ACCOUNT:role/platform-api-task-role",
  "executionRoleArn": "arn:aws:iam::ACCOUNT:role/platform-api-execution-role",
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
      "name": "platform-api",
      "image": "${AWS_ACCOUNT_ID}.dkr.ecr.us-east-1.amazonaws.com/platform-api:${IMAGE_TAG}",
      "essential": true,
      "portMappings": [
        { "containerPort": 3000, "protocol": "tcp" }
      ],
      "command": ["node", "--max-old-space-size=768", "dist/main.js"],
      "healthCheck": {
        "command": ["CMD-SHELL", "curl -f http://localhost:3000/health/live || exit 1"],
        "interval": 30,
        "timeout": 5,
        "retries": 3,
        "startPeriod": 60
      },
      "environment": [
        { "name": "NODE_ENV", "value": "production" },
        { "name": "PORT", "value": "3000" },
        { "name": "JWT_AUDIENCE", "value": "platform-api" },
        { "name": "OTEL_EXPORTER_OTLP_ENDPOINT", "value": "http://localhost:4318" },
        { "name": "OTEL_SERVICE_NAME", "value": "platform-api" }
      ],
      "secrets": [
        {
          "name": "DB_USERNAME",
          "valueFrom": "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:platform-api/db-credentials:username::"
        },
        {
          "name": "DB_PASSWORD",
          "valueFrom": "arn:aws:secretsmanager:us-east-1:ACCOUNT:secret:platform-api/db-credentials:password::"
        }
      ],
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": {
          "awslogs-group": "/ecs/platform-api",
          "awslogs-region": "us-east-1",
          "awslogs-stream-prefix": "ecs",
          "awslogs-create-group": "true"
        }
      }
    },
    {
      "name": "otel-collector",
      "image": "public.ecr.aws/aws-observability/aws-otel-collector:latest",
      "essential": false,
      "portMappings": [
        { "containerPort": 4318, "protocol": "tcp" }
      ],
      "command": ["--config=/etc/ecs/otel-config.yaml"],
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": {
          "awslogs-group": "/ecs/platform-api/otel-collector",
          "awslogs-region": "us-east-1",
          "awslogs-stream-prefix": "otel"
        }
      }
    }
  ]
}
```

### Resource Sizing Rationale

| Parameter | Value | Justification |
|---|---|---|
| CPU | 0.5 vCPU (512 units) | Async I/O workload; 12 RPS/task proven capacity at this CPU |
| Memory | 1024 MB | Node.js heap 768MB + OS overhead + OTel sidecar (~128MB) |
| Architecture | ARM64 (Graviton) | 20% cost reduction vs x86; Node.js 22 has full ARM64 support |
| Max old space | 768 MB | Prevents OOM by capping V8 heap below container memory limit |

---

## 4. Application Load Balancer Configuration

### 4.1 ALB Specification

| Property | Value |
|---|---|
| Scheme | Internet-facing |
| Subnets | Public subnets (us-east-1a, us-east-1b) |
| Security Group | sg-alb: inbound 443 from 0.0.0.0/0; outbound 3000 to sg-platform-api |
| WAF WebACL | Attached (see security-design.md Section 8) |

### 4.2 Listeners

| Listener | Port | Action |
|---|---|---|
| HTTPS | 443 | Forward to target group `tg-platform-api` |
| HTTP | 80 | Redirect to HTTPS (301) |

### 4.3 TLS Configuration

| Property | Value |
|---|---|
| SSL Policy | ELBSecurityPolicy-TLS13-1-2-2021-06 |
| Certificate | ACM-managed certificate for API domain |
| Minimum TLS | 1.2 |

### 4.4 Target Group

```json
{
  "targetGroupName": "tg-platform-api",
  "targetType": "ip",
  "port": 3000,
  "protocol": "HTTP",
  "vpcId": "vpc-platform",
  "healthCheck": {
    "path": "/health/ready",
    "port": "traffic-port",
    "protocol": "HTTP",
    "healthyThresholdCount": 2,
    "unhealthyThresholdCount": 2,
    "interval": 15,
    "timeout": 5,
    "matcher": { "httpCode": "200" }
  },
  "deregistrationDelay": 30,
  "stickiness": { "enabled": false }
}
```

### 4.5 Routing Rules

| Priority | Condition | Target |
|---|---|---|
| 1 | Path: `/api/v1/*` | tg-platform-api |
| 2 | Path: `/health/*` | tg-platform-api |
| Default | No match | Fixed 404 response |

---

## 5. Service Networking

### 5.1 Security Groups

| Security Group | Inbound Rules | Outbound Rules |
|---|---|---|
| `sg-alb` | 443/tcp from 0.0.0.0/0 | 3000/tcp to sg-platform-api |
| `sg-platform-api` | 3000/tcp from sg-alb | 5432/tcp to sg-rds; 443/tcp to 0.0.0.0/0 (NAT for JWKS) |
| `sg-rds` | 5432/tcp from sg-platform-api | None (isolated) |

### 5.2 VPC Endpoints (PrivateLink)

| Endpoint | Type | Service | Rationale |
|---|---|---|---|
| S3 | Gateway | com.amazonaws.us-east-1.s3 | Free; keeps S3 traffic off NAT Gateway |
| SQS | Interface | com.amazonaws.us-east-1.sqs | Eliminates NAT cost for SQS traffic |
| Secrets Manager | Interface | com.amazonaws.us-east-1.secretsmanager | Secret retrieval stays in VPC |
| ECR (API + DKR) | Interface | com.amazonaws.us-east-1.ecr.api, .dkr | Image pulls stay in VPC |
| CloudWatch Logs | Interface | com.amazonaws.us-east-1.logs | Log delivery stays in VPC |

### 5.3 DNS and Service Discovery

| Component | DNS Resolution | Method |
|---|---|---|
| RDS | `platform-db.xxxxxxx.us-east-1.rds.amazonaws.com` | RDS-managed endpoint (auto-failover) |
| ALB | `api.platform.example.com` | Route 53 alias to ALB |
| SQS | Regional endpoint via VPC Endpoint | SDK automatic resolution |
| S3 | Regional endpoint via Gateway Endpoint | SDK automatic resolution |

---

## 6. Auto-Scaling Policy

### 6.1 ECS Service Auto Scaling

```json
{
  "serviceNamespace": "ecs",
  "resourceId": "service/platform-cluster/platform-api",
  "scalableDimension": "ecs:service:DesiredCount",
  "minCapacity": 2,
  "maxCapacity": 8
}
```

### 6.2 Primary Policy: Target Tracking (CPU)

```json
{
  "policyName": "cpu-target-tracking",
  "policyType": "TargetTrackingScaling",
  "targetTrackingScalingPolicyConfiguration": {
    "targetValue": 70.0,
    "predefinedMetricSpecification": {
      "predefinedMetricType": "ECSServiceAverageCPUUtilization"
    },
    "scaleOutCooldown": 120,
    "scaleInCooldown": 300
  }
}
```

### 6.3 Secondary Policy: Step Scaling (Request Count)

| Metric | Threshold | Action |
|---|---|---|
| ALBRequestCountPerTarget > 50/min (3 consecutive 1-min) | Lower bound | +1 task |
| ALBRequestCountPerTarget > 80/min (3 consecutive 1-min) | Upper bound | +2 tasks |

### 6.4 Scale-In Protection

| Protection | Value | Rationale |
|---|---|---|
| Minimum tasks | 2 | AZ redundancy |
| Scale-in cooldown | 300s | Prevents flapping |
| Scale-in condition | CPU < 30% AND RequestCount < 15/min for 10 min | Dual condition prevents premature scale-in |
| Deregistration delay | 30s | In-flight requests complete before removal |

### 6.5 Task Capacity Model

| Tasks | Combined RPS | DB Connections | Scenario |
|---|---|---|---|
| 2 (minimum) | 24 RPS | 40 | Off-peak |
| 4 | 48 RPS | 80 | Moderate load |
| 6 | 72 RPS | 120 | High load |
| 8 (maximum) | 96 RPS | 160 | Peak burst |

---

## 7. Deployment Strategy

### 7.1 Rolling Update Configuration

```json
{
  "deploymentConfiguration": {
    "minimumHealthyPercent": 100,
    "maximumPercent": 200,
    "deploymentCircuitBreaker": {
      "enable": true,
      "rollback": true
    }
  },
  "healthCheckGracePeriodSeconds": 60
}
```

### 7.2 Deployment Sequence

```
Time 0s:    [Task-v1-A] [Task-v1-B]           <- serving traffic
Time 1s:    [Task-v1-A] [Task-v1-B] [Task-v2-A launching]
Time ~22s:  [Task-v1-A] [Task-v1-B] [Task-v2-A healthy]  <- ALB routes
Time ~23s:  [Task-v1-A draining] [Task-v1-B] [Task-v2-A]
Time ~53s:  [Task-v1-A stopped] [Task-v1-B] [Task-v2-A] [Task-v2-B launching]
Time ~75s:  [Task-v2-A] [Task-v2-B]           <- complete
```

### 7.3 Rollback

| Trigger | Action | RTO |
|---|---|---|
| Deployment circuit breaker (50% failure) | Automatic rollback to previous task definition | < 2 minutes |
| Manual (operational decision) | `aws ecs update-service --task-definition platform-api:$PREV` | < 5 minutes |
| Health check timeout (60s grace, then fails) | ECS stops new tasks, keeps old tasks | < 1 minute (no change) |

---

## 8. Background Job Execution (Scheduled Tasks)

| Job | Trigger | ECS Configuration | Schedule |
|---|---|---|---|
| Draft expiration | EventBridge rule | Same task def, command override: `["node", "dist/jobs/expire-drafts.js"]` | `rate(1 hour)` |
| Rejected cleanup | EventBridge rule | Same task def, command override: `["node", "dist/jobs/cleanup-rejected.js"]` | `cron(0 3 * * ? *)` |
| Folder reconciliation | EventBridge rule | Same task def, command override: `["node", "dist/jobs/reconcile-folders.js"]` | `rate(6 hours)` |
| S3 orphan cleanup | EventBridge rule | Same task def, command override: `["node", "dist/jobs/cleanup-s3-orphans.js"]` | `rate(7 days)` |

Background jobs run as separate ECS RunTask invocations (not long-running service tasks). Concurrency: 1 per rule; duplicate invocations are skipped.
