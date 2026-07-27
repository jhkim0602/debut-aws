# Deployment Architecture — delivery-platform

## Upstream Coverage

| Artifact | Path |
|---|---|
| Services Design | `inception/application-design/services.md` — S1-S5 |
| Tech Stack Decisions | `construction/delivery-platform/nfr-requirements/tech-stack-decisions.md` |
| Security Design | `construction/delivery-platform/nfr-design/security-design.md` |
| Domain Entities | `construction/delivery-platform/functional-design/domain-entities.md` |

---

## 1. Region and Availability Zone Placement

| Property | Value |
|---|---|
| AWS Region | `us-east-1` |
| Availability Zones | 2 AZs (`us-east-1a`, `us-east-1b`) |
| Account | Single shared AWS account |
| Environment Tag | `shared` (sole value) |

All resources are deployed within a single VPC spanning two AZs. Multi-AZ placement provides fault tolerance for RDS, ALB, and NAT Gateway without the cost of a third AZ. The IaC parameterizes AZ selection via CDK context, enabling future region changes without construct rewrites.

---

## 2. VPC Subnet Strategy

| Subnet Type | CIDR (per AZ) | Purpose | Internet Access |
|---|---|---|---|
| Public | `/24` x 2 | ALB, NAT Gateway | Internet Gateway direct |
| Private (with egress) | `/22` x 2 | ECS Fargate tasks (S1-S5) | NAT Gateway outbound only |
| Isolated | `/24` x 2 | RDS, ElastiCache | None (no route to IGW or NAT) |

ECS tasks reside in private subnets with NAT Gateway egress for pulling ECR images, calling AWS APIs, and outbound HTTPS (crawler, Bedrock). Database and cache reside in isolated subnets with no internet route.

---

## 3. ECS Fargate Cluster

| Property | Value |
|---|---|
| Cluster Name | `platform-cluster` |
| Launch Type | Fargate (exclusively; no EC2 capacity provider) |
| Container Insights | Enabled |
| Service Connect | Disabled (ALB-based routing used instead) |

### 3.1 Service Task Definitions

| Service ID | Service Name | CPU | Memory | Container Port | Min Tasks | Max Tasks | Scaling Metric |
|---|---|---|---|---|---|---|---|
| S1 | `web` | 512 | 1024 MB | 3000 | 1 | 4 | ALBRequestCountPerTarget, CPUUtilization |
| S2 | `platform-api` | 1024 | 2048 MB | 4000 | 1 | 1 | Fixed (single-task constraint until coordination POC) |
| S3 | `interview-runtime` | 1024 | 2048 MB | 8000 | 1 | 3 | ActiveConnectionCount, CPUUtilization |
| S4 | `ai-job-worker` | 512 | 1024 MB | — | 0 | 3 | SQS ApproximateNumberOfMessages, ApproximateAgeOfOldestMessage |
| S5 | `crawler-task` | 512 | 1024 MB | — | 0 (one-shot) | 1 | EventBridge Scheduler invocation |

### 3.2 Container Specifications (all services)

| Property | Value |
|---|---|
| Base Image (JS) | `node:22-alpine` |
| Base Image (Python) | `python:3.12-slim` |
| User | Non-root UID 1000:1000 |
| Read-only Root FS | `true` |
| Writable Paths | `/tmp`, `/app/logs` |
| Health Check | HTTP GET `/health` (2s timeout, 10s interval, 3 retries, 30s start period) |
| Image Tag | 12-char Git SHA (immutable) |
| Log Driver | `awslogs` (CloudWatch) |
| ADOT Sidecar | OpenTelemetry Collector container (traces + metrics) |

### 3.3 S2 platform-api Deployment Constraint

S2 runs with `desiredCount=1`, `minimumHealthyPercent=0`, `maximumPercent=100`. This enforces stop-before-start deployment semantics: the old task is fully drained, deregistered, and stopped before the new task launches. This prevents dual-write conflicts for Hocuspocus/Yjs collaboration state without Redis coordination.

Scale-out to `desiredCount > 1` is gated by the collaboration coordination POC (ElastiCache/Redis adapter, room affinity, or separate collaboration deployable).

---

## 4. Application Load Balancer

| Property | Value |
|---|---|
| Type | Application Load Balancer (internet-facing) |
| Name | `platform-alb` |
| Scheme | Internet-facing |
| Subnets | Public subnets (2 AZs) |
| Security Group | Inbound 443 from `0.0.0.0/0`; Inbound 80 from `0.0.0.0/0` (redirect only) |
| Certificate | ACM certificate (domain TBD; initially ALB DNS) |
| HTTP/2 | Enabled |
| Idle Timeout | 300s (WebSocket support for S3 interview-runtime) |
| Access Logs | S3 bucket `platform-alb-logs` |

### 4.1 Listener Rules

| Priority | Condition | Target Group | Notes |
|---|---|---|---|
| 1 | Host header match + Path `/api/interview/*` | S3 target group (port 8000) | Interview HTTP API |
| 2 | Path `/ws/interview/*` | S3 target group (port 8000) | WebSocket upgrade for interview |
| 3 | Path `/api/*` | S2 target group (port 4000) | Platform API (REST + SSE) |
| 4 | Path `/socket.io/*` | S2 target group (port 4000) | Socket.IO workspace collaboration |
| 5 | Default | S1 target group (port 3000) | Next.js web shell (SSR + static) |

### 4.2 Target Group Health Checks

| Service | Path | Interval | Timeout | Healthy Threshold | Unhealthy Threshold | Deregistration Delay |
|---|---|---|---|---|---|---|
| S1 web | `/api/health` | 15s | 5s | 2 | 3 | 30s |
| S2 platform-api | `/health` | 15s | 5s | 2 | 3 | 120s (drain WebSocket) |
| S3 interview-runtime | `/health` | 15s | 5s | 2 | 3 | 120s (drain audio sessions) |

### 4.3 WAFv2 Attachment

| Property | Value |
|---|---|
| Web ACL | Attached to ALB |
| Managed Rules | AWSManagedRulesCommonRuleSet, AWSManagedRulesKnownBadInputsRuleSet |
| Rate Limiting | 2000 requests per 5-minute window per IP |
| IP Reputation | AWSManagedRulesAmazonIpReputationList |

---

## 5. CloudFront Distribution

| Property | Value |
|---|---|
| Origin 1 | S3 bucket `platform-static-assets` (OAC) |
| Origin 2 | ALB (custom origin, HTTPS only) |
| Behavior: `/static/*` | S3 origin, cache policy: CachingOptimized, 30-day TTL |
| Behavior: `/assets/*` | S3 origin, cache policy: CachingOptimized, 7-day TTL |
| Behavior: Default `*` | ALB origin, cache policy: CachingDisabled, origin request policy: AllViewerExceptHostHeader |
| Viewer Protocol | redirect-to-https |
| TLS | TLSv1.2_2021 minimum |
| HTTP/2 | Enabled |
| Price Class | PriceClass_100 (US, Canada, Europe) |
| WAF | Optional separate Web ACL (or share ALB WAF via ALB origin) |

---

## 6. Service Networking

### 6.1 Service Discovery (Internal)

Internal service-to-service communication uses the ALB internal routing. S3 calls S2 report-job port via the ALB private DNS or internal ALB (if provisioned). S4 calls S2 execution port similarly.

| Communication | Path | Mechanism |
|---|---|---|
| S3 to S2 (report-job) | Private REST via ALB internal path | ALB listener rule priority |
| S4 to S2 (execution-port) | Private REST via ALB internal path | ALB listener rule priority |
| S2 to SQS | AWS SDK via VPC endpoint | Interface VPC endpoint |
| All to RDS | Direct TCP 5432 via private subnet | Security group allow |
| All to ElastiCache | Direct TCP 6379 via private subnet | Security group allow |

### 6.2 VPC Endpoints

| Endpoint | Type | Purpose |
|---|---|---|
| `com.amazonaws.us-east-1.ecr.api` | Interface | ECR API calls |
| `com.amazonaws.us-east-1.ecr.dkr` | Interface | Docker image pull |
| `com.amazonaws.us-east-1.s3` | Gateway | S3 access (logs, assets, artifacts) |
| `com.amazonaws.us-east-1.logs` | Interface | CloudWatch Logs |
| `com.amazonaws.us-east-1.secretsmanager` | Interface | Secrets Manager |
| `com.amazonaws.us-east-1.ssm` | Interface | Parameter Store |
| `com.amazonaws.us-east-1.sqs` | Interface | SQS queue operations |
| `com.amazonaws.us-east-1.bedrock-runtime` | Interface | Bedrock model invocation |
| `com.amazonaws.us-east-1.monitoring` | Interface | CloudWatch metrics |

---

## 7. Auto-Scaling Policies

### 7.1 S1 web — Target Tracking

| Policy | Target | Scale-in Cooldown | Scale-out Cooldown |
|---|---|---|---|
| ALBRequestCountPerTarget | 500 requests/target | 300s | 60s |
| CPU Utilization | 70% | 300s | 60s |

### 7.2 S3 interview-runtime — Step Scaling

| Metric | Threshold | Action |
|---|---|---|
| ActiveConnectionCount | > 15 per task (sustained 2 min) | Add 1 task |
| ActiveConnectionCount | < 5 per task (sustained 5 min) | Remove 1 task |
| CPUUtilization | > 75% (sustained 2 min) | Add 1 task |

### 7.3 S4 ai-job-worker — Step Scaling

| Metric | Threshold | Action |
|---|---|---|
| SQS ApproximateNumberOfMessages | > 10 (sustained 1 min) | Scale to ceiling(messages/5) tasks |
| SQS ApproximateAgeOfOldestMessage | > 300s | Add 1 task |
| SQS ApproximateNumberOfMessages | 0 (sustained 5 min) | Scale to 0 |

### 7.4 S2 platform-api — Fixed (No Auto-Scaling)

Fixed at 1 task until collaboration coordination POC passes. The ECS service alarm fires if CPU > 80% or memory > 85% sustained 5 minutes, notifying the team to evaluate the multi-task coordination design.

---

## 8. Deployment Strategy

### 8.1 ECS Rolling Update (S1, S3, S4)

| Property | Value |
|---|---|
| Deployment Type | Rolling update |
| Minimum Healthy Percent | 100% |
| Maximum Percent | 200% |
| Circuit Breaker | Enabled with rollback |
| Health Check Grace Period | 60s |

### 8.2 S2 Stop-Before-Start

| Property | Value |
|---|---|
| Deployment Type | Rolling update |
| Minimum Healthy Percent | 0% |
| Maximum Percent | 100% |
| Circuit Breaker | Enabled with rollback |
| Health Check Grace Period | 90s |
| Pre-deployment | Drain WebSocket connections, flush durable updates, ALB deregistration |

### 8.3 S5 Crawler Task (One-Shot)

| Property | Value |
|---|---|
| Execution | EventBridge Scheduler triggers `ecs:RunTask` |
| Task Override | Schedule parameters (source set, run window) |
| Retry | EventBridge retry policy: 2 retries, 60s between |
| Concurrency | Run lease prevents duplicate execution |

### 8.4 Rollback

| Trigger | Action |
|---|---|
| ECS deployment circuit breaker (3 consecutive task failures) | Automatic rollback to previous task definition |
| Post-deploy smoke test failure (exit code 1) | Manual rollback via `scripts/rollback.sh` — updates ECS service to previous task definition digest from `last-stable.json` |
| Critical alarm within 15 minutes of deployment | Manual rollback triggered by operator |

`last-stable.json` in S3 deployment audit bucket stores: service name, task definition ARN, image digest, Git SHA, deploy timestamp, and smoke test result for the last successful deployment.

---

## 9. Resource Tagging Strategy

| Tag Key | Value | Applied To |
|---|---|---|
| `Project` | `aws-debut` | All resources |
| `Environment` | `shared` | All resources |
| `Service` | `web` / `platform-api` / `interview-runtime` / `ai-job-worker` / `crawler-task` / `shared` | Per-service resources |
| `Owner` | `platform-team` | All resources |
| `ManagedBy` | `cdk` | All CDK-managed resources |
| `CostCenter` | `engineering` | All resources |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — deployment architecture covers region/AZ placement, ECS task definitions, ALB routing, CloudFront CDN, auto-scaling, and deployment strategy for all five services within project constraints (single account, no EKS, OIDC credentials).
