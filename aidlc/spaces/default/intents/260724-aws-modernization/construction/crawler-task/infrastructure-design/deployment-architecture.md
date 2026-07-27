# Deployment Architecture: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Tech Stack Decisions | `construction/crawler-task/nfr-requirements/tech-stack-decisions.md` | ECS Fargate one-shot, 1vCPU/2GB, EventBridge Scheduler |
| Scalability Design | `construction/crawler-task/nfr-design/scalability-design.md` | Horizontal scaling topology, ECS task definition, scaling policies |
| Security Design | `construction/crawler-task/nfr-design/security-design.md` | Private subnet, no inbound ports, IAM task role |
| Reliability Design | `construction/crawler-task/nfr-design/reliability-design.md` | Failover strategy, graceful shutdown, health signals |
| Application Design | `inception/application-design/services.md` | S5 definition, lifecycle, scaling |

---

## 1. Region and Availability Zone Placement

| Aspect | Configuration |
|---|---|
| **Region** | us-east-1 |
| **AZ strategy** | Multi-AZ (Fargate places tasks across available AZs in configured subnets) |
| **Subnets** | Private subnets only (minimum 2 AZs for NAT redundancy) |
| **Public exposure** | None — zero inbound ports, no ALB target group |

### 1.1 Network Topology

```
┌──────────────────────────────────────────────────────────────────────┐
│ VPC (us-east-1)                                                       │
│                                                                      │
│  ┌─────────────────────────┐   ┌─────────────────────────┐          │
│  │ Private Subnet (AZ-a)   │   │ Private Subnet (AZ-b)   │          │
│  │                         │   │                         │          │
│  │  ┌───────────────────┐  │   │  ┌───────────────────┐  │          │
│  │  │ crawler-task       │  │   │  │ crawler-task       │  │          │
│  │  │ (Fargate task)     │  │   │  │ (burst task)       │  │          │
│  │  │ No port mappings   │  │   │  │ No port mappings   │  │          │
│  │  └───────────────────┘  │   │  └───────────────────┘  │          │
│  │                         │   │                         │          │
│  │  ┌───────────────────┐  │   │  ┌───────────────────┐  │          │
│  │  │ NAT Gateway       │  │   │  │ NAT Gateway       │  │          │
│  │  └───────────────────┘  │   │  └───────────────────┘  │          │
│  └─────────────────────────┘   └─────────────────────────┘          │
│                                                                      │
│  ┌─────────────────────────────────────────────────────────────┐    │
│  │ VPC Endpoints (Interface)                                    │    │
│  │  - com.amazonaws.us-east-1.ecr.api                          │    │
│  │  - com.amazonaws.us-east-1.ecr.dkr                          │    │
│  │  - com.amazonaws.us-east-1.secretsmanager                   │    │
│  │  - com.amazonaws.us-east-1.logs                             │    │
│  │  - com.amazonaws.us-east-1.monitoring                       │    │
│  ├─────────────────────────────────────────────────────────────┤    │
│  │ VPC Endpoints (Gateway)                                      │    │
│  │  - com.amazonaws.us-east-1.dynamodb                         │    │
│  │  - com.amazonaws.us-east-1.s3                               │    │
│  └─────────────────────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 2. ECS Fargate Task Definition

### 2.1 Task Definition Parameters

```json
{
  "family": "crawler-task",
  "taskRoleArn": "arn:aws:iam::${Account}:role/crawler-task-role",
  "executionRoleArn": "arn:aws:iam::${Account}:role/crawler-task-execution-role",
  "networkMode": "awsvpc",
  "requiresCompatibilities": ["FARGATE"],
  "cpu": "1024",
  "memory": "2048",
  "runtimePlatform": {
    "cpuArchitecture": "X86_64",
    "operatingSystemFamily": "LINUX"
  },
  "ephemeralStorage": {
    "sizeInGiB": 21
  },
  "containerDefinitions": [
    {
      "name": "crawler",
      "image": "${Account}.dkr.ecr.us-east-1.amazonaws.com/crawler-task:${ImageTag}",
      "essential": true,
      "portMappings": [],
      "readonlyRootFilesystem": false,
      "privileged": false,
      "user": "1000:1000",
      "stopTimeout": 120,
      "environment": [
        { "name": "AWS_REGION", "value": "us-east-1" },
        { "name": "MAX_RUN_DURATION", "value": "900" },
        { "name": "MAX_CONCURRENT_SOURCES", "value": "1" },
        { "name": "DB_POOL_MIN", "value": "2" },
        { "name": "DB_POOL_MAX", "value": "10" },
        { "name": "ENRICHMENT_ENABLED", "value": "false" },
        { "name": "SQS_QUEUE_URL", "value": "https://sqs.us-east-1.amazonaws.com/${Account}/content-ingestion-queue.fifo" },
        { "name": "DYNAMODB_TABLE", "value": "CrawlerDeduplication" },
        { "name": "SECRETS_PREFIX", "value": "crawler/" },
        { "name": "LOG_LEVEL", "value": "INFO" },
        { "name": "OTEL_SERVICE_NAME", "value": "crawler-task" },
        { "name": "OTEL_EXPORTER_OTLP_ENDPOINT", "value": "https://xray.us-east-1.amazonaws.com" }
      ],
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": {
          "awslogs-group": "/ecs/crawler-task",
          "awslogs-region": "us-east-1",
          "awslogs-stream-prefix": "crawler",
          "awslogs-create-group": "true"
        }
      },
      "healthCheck": null,
      "linuxParameters": {
        "initProcessEnabled": true
      }
    }
  ]
}
```

### 2.2 Resource Justification

| Resource | Value | Rationale |
|---|---|---|
| CPU | 1 vCPU (1024 units) | Async I/O bound workload; Playwright headless browser needs baseline CPU |
| Memory | 2 GB (2048 MiB) | Playwright browser process (~500MB) + Python runtime (~200MB) + content buffers (~500MB) + headroom |
| Ephemeral storage | 21 GiB | Playwright browser cache, temporary content downloads; default 20 GiB + 1 GiB |
| Stop timeout | 120s | Graceful shutdown: finalize run status, release lease, flush metrics |

### 2.3 Container Specifications

| Aspect | Detail |
|---|---|
| Base image | `python:3.12-slim` (multi-stage build) |
| Non-root user | UID 1000 / GID 1000 (`crawler` user) |
| Entrypoint | `python -m crawler_task.main` |
| Platform version | Fargate LATEST (1.4.0+) for ephemeral storage encryption |
| Init process | Enabled (`initProcessEnabled: true`) for proper signal handling |
| Port mappings | None (no inbound connectivity) |
| Privileged | false |
| Read-only filesystem | false (Playwright requires /tmp write access) |

---

## 3. VPC Subnet Placement

### 3.1 Subnet Configuration

| Subnet Type | Purpose | CIDR Example | AZ | Route Table |
|---|---|---|---|---|
| Private App (AZ-a) | ECS task placement | 10.0.4.0/24 | us-east-1a | NAT GW (AZ-a) -> IGW |
| Private App (AZ-b) | ECS task placement | 10.0.5.0/24 | us-east-1b | NAT GW (AZ-b) -> IGW |

### 3.2 Security Group: `crawler-task-sg`

```json
{
  "GroupName": "crawler-task-sg",
  "Description": "Security group for crawler-task ECS Fargate tasks",
  "IngressRules": [],
  "EgressRules": [
    {
      "Description": "HTTPS to internet (crawl sources)",
      "Protocol": "tcp",
      "Port": 443,
      "Destination": "0.0.0.0/0"
    },
    {
      "Description": "HTTP to internet (redirect following only)",
      "Protocol": "tcp",
      "Port": 80,
      "Destination": "0.0.0.0/0"
    },
    {
      "Description": "PostgreSQL to RDS",
      "Protocol": "tcp",
      "Port": 5432,
      "Destination": "sg-rds-postgres"
    },
    {
      "Description": "HTTPS to VPC endpoints",
      "Protocol": "tcp",
      "Port": 443,
      "Destination": "pl-vpce-prefix-list"
    }
  ]
}
```

**Note:** Zero ingress rules — crawler-task has no inbound connectivity (SEC-AUTH-003).

---

## 4. Load Balancer / API Gateway Configuration

**Not applicable.** crawler-task is a one-shot batch process with zero inbound ports. It does not participate in any ALB target group or API Gateway integration.

| Aspect | Status |
|---|---|
| ALB target group | None |
| API Gateway | None |
| Service Connect | None |
| Cloud Map | None |

---

## 5. Service Networking

### 5.1 Outbound Connectivity

| Destination | Method | Purpose |
|---|---|---|
| External crawl sources | NAT Gateway -> Internet | RSS/web page fetching |
| DynamoDB | VPC Gateway Endpoint | Dedup table operations |
| SQS | NAT Gateway (no VPC endpoint for FIFO queues) | Message publishing |
| Secrets Manager | VPC Interface Endpoint | Credential retrieval |
| ECR | VPC Interface Endpoint | Image pull at task start |
| CloudWatch Logs | VPC Interface Endpoint | Log delivery |
| CloudWatch Metrics | VPC Interface Endpoint | Metric publication |
| Bedrock | NAT Gateway | Model invocation (enrichment) |
| RDS PostgreSQL | Direct VPC routing (private subnet) | Content persistence |

### 5.2 DNS Configuration

| Aspect | Detail |
|---|---|
| VPC DNS | `enableDnsHostnames: true`, `enableDnsSupport: true` |
| RDS endpoint | Private DNS via VPC (e.g., `crawler-db.cluster-xxxx.us-east-1.rds.amazonaws.com`) |
| VPC endpoint DNS | Private DNS enabled on all interface endpoints |
| External DNS | Resolved via NAT Gateway path; pinned per-source for SSRF safety |

---

## 6. Auto-Scaling Policy

### 6.1 Scaling Model

crawler-task is NOT an ECS Service — it uses event-driven task launching, not ECS Service Auto Scaling.

```
┌──────────────────────────────────────────────────────────────────┐
│ Scaling Model: Event-Driven Task Launch                           │
│                                                                  │
│  Trigger 1: EventBridge Scheduler (Primary)                      │
│    - Schedule: cron(0 2 * * ? *)  (daily at 02:00 UTC)          │
│    - Action: ECS RunTask x 1                                     │
│    - Retry: 2 attempts, 60s between                             │
│                                                                  │
│  Trigger 2: CloudWatch Alarm (Burst)                            │
│    - Metric: SQS ApproximateNumberOfMessagesVisible > 100       │
│    - Period: 2 x 1-min evaluation periods                       │
│    - Action: EventBridge rule -> ECS RunTask x 1                │
│    - Ceiling: 5 concurrent tasks (checked before launch)        │
│    - Cooldown: 5 min between burst launches                     │
│                                                                  │
│  Scale-in: Automatic (one-shot tasks exit on completion)        │
│  Zero cost between runs                                          │
└──────────────────────────────────────────────────────────────────┘
```

### 6.2 Task Concurrency Control

| Parameter | Value | Enforcement |
|---|---|---|
| Max concurrent tasks | 5 | DynamoDB lease prevents duplicate source processing; burst trigger checks ECS RunningTaskCount |
| Min tasks | 0 (no always-on cost) | One-shot model; tasks only exist during execution |
| Scheduled tasks | 1 per daily invocation | EventBridge fires exactly once per schedule |
| Burst tasks | 1-4 additional (up to ceiling) | SQS depth alarm triggers incremental launches |

### 6.3 EventBridge Scheduler Configuration

```json
{
  "Name": "crawler-task-daily",
  "ScheduleExpression": "cron(0 2 * * ? *)",
  "ScheduleExpressionTimezone": "UTC",
  "FlexibleTimeWindow": { "Mode": "OFF" },
  "Target": {
    "Arn": "arn:aws:ecs:us-east-1:${Account}:cluster/${ClusterName}",
    "RoleArn": "arn:aws:iam::${Account}:role/crawler-scheduler-role",
    "EcsParameters": {
      "TaskDefinitionArn": "arn:aws:ecs:us-east-1:${Account}:task-definition/crawler-task",
      "TaskCount": 1,
      "LaunchType": "FARGATE",
      "PlatformVersion": "LATEST",
      "NetworkConfiguration": {
        "AwsvpcConfiguration": {
          "Subnets": ["subnet-private-a", "subnet-private-b"],
          "SecurityGroups": ["sg-crawler-task"],
          "AssignPublicIp": "DISABLED"
        }
      },
      "EnableExecuteCommand": false
    },
    "RetryPolicy": {
      "MaximumEventAgeInSeconds": 300,
      "MaximumRetryAttempts": 2
    }
  },
  "State": "ENABLED"
}
```

---

## 7. Deployment Strategy

### 7.1 Deployment Model

Since crawler-task is a one-shot task (not a service), deployment is image-based:

| Aspect | Detail |
|---|---|
| Strategy | New image tag in task definition revision |
| Rollback | Revert task definition to previous revision |
| Zero-downtime | Not applicable (tasks are ephemeral; no live traffic) |
| Canary | Not applicable (batch workload) |
| Circuit breaker | Not applicable (no ECS Service deployment controller) |

### 7.2 Deployment Flow

```
1. Build new container image -> push to ECR
2. Register new ECS task definition revision (new image tag)
3. Update EventBridge Scheduler target to new task definition ARN
4. Next scheduled invocation uses new image
5. Rollback: re-register previous task definition; update scheduler target
```

### 7.3 Tagging Strategy

| Tag Key | Value | Purpose |
|---|---|---|
| `project` | `aws-debut` | Cost allocation |
| `service` | `crawler-task` | Service identification |
| `environment` | `shared` | Single shared environment |
| `owner` | `platform-team` | Ownership |
| `cost-center` | `engineering` | Budget tracking |
| `managed-by` | `cdk` | IaC identification |
