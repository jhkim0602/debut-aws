# Deployment Architecture — web-shell-core

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/web-shell-core/nfr-requirements/tech-stack-decisions.md` |
| Performance Design | `construction/web-shell-core/nfr-design/performance-design.md` |
| Security Design | `construction/web-shell-core/nfr-design/security-design.md` |
| Logical Components | `construction/web-shell-core/nfr-design/logical-components.md` |
| Application Design Services | `inception/application-design/services.md` (S1 web) |

---

## 1. Region and Availability Zone Placement

| Resource | Region | AZ Strategy | Rationale |
|---|---|---|---|
| ECS Fargate Tasks | us-east-1 | Multi-AZ (2 AZs minimum: us-east-1a, us-east-1b) | NFR-REL-001 99.5% availability; AZ failure isolation |
| Application Load Balancer | us-east-1 | Cross-zone (us-east-1a, us-east-1b) | Required for multi-AZ ECS distribution |
| CloudFront Distribution | Global edge | All edge locations | Static asset delivery; WAF attachment point |
| S3 Origin Bucket | us-east-1 | Regional redundancy (S3 standard) | Portfolio assets, tech logos, static images |
| ECR Repository | us-east-1 | Regional | Container image storage for ECS pulls |

---

## 2. Network Architecture

### 2.1 VPC Subnet Placement

```
+-----------------------------------------------------------------------+
|  VPC (shared) — us-east-1                                             |
|                                                                       |
|  +---------------------------+    +---------------------------+       |
|  | Public Subnet (1a)        |    | Public Subnet (1b)        |       |
|  | - ALB ENI                 |    | - ALB ENI                 |       |
|  | - NAT Gateway             |    | - NAT Gateway (standby)   |       |
|  +---------------------------+    +---------------------------+       |
|                                                                       |
|  +---------------------------+    +---------------------------+       |
|  | Private Subnet (1a)       |    | Private Subnet (1b)       |       |
|  | - ECS Fargate Tasks       |    | - ECS Fargate Tasks       |       |
|  | - VPC Endpoints (if used) |    | - VPC Endpoints (if used) |       |
|  +---------------------------+    +---------------------------+       |
+-----------------------------------------------------------------------+
```

### 2.2 Security Groups

| Security Group | Inbound | Outbound | Attached To |
|---|---|---|---|
| `sg-web-alb` | 443/TCP from CloudFront prefix list | All to `sg-web-ecs` on 3000/TCP | Application Load Balancer |
| `sg-web-ecs` | 3000/TCP from `sg-web-alb` only | 443/TCP to platform-api ALB SG; 443/TCP to Cognito (NAT/VPC endpoint); 443/TCP to S3 (gateway endpoint) | ECS Fargate Tasks |

### 2.3 VPC Endpoints (Cost Optimization)

| Endpoint | Type | Rationale |
|---|---|---|
| `com.amazonaws.us-east-1.s3` | Gateway | Free; eliminates NAT charges for S3 image optimization fetches |
| `com.amazonaws.us-east-1.ecr.api` | Interface | Reduces NAT bandwidth for image pulls |
| `com.amazonaws.us-east-1.ecr.dkr` | Interface | Reduces NAT bandwidth for image layer pulls |
| `com.amazonaws.us-east-1.logs` | Interface | CloudWatch Logs emission without NAT |
| `com.amazonaws.us-east-1.secretsmanager` | Interface | Secret injection at task start without NAT |

---

## 3. ECS Fargate Service Definition

### 3.1 Cluster

| Property | Value |
|---|---|
| Cluster Name | `aws-debut-shared` |
| Capacity Provider | FARGATE (primary), FARGATE_SPOT (not used for web — latency-sensitive) |
| Container Insights | Enabled (CloudWatch Container Insights) |
| Service Connect | Enabled (for internal service discovery to platform-api) |

### 3.2 Task Definition

```
Task Definition: web-shell-core
  Family: aws-debut-web
  Revision: (auto-incremented)
  Network Mode: awsvpc
  Requires Compatibilities: FARGATE
  Runtime Platform:
    OS: LINUX
    CPU Architecture: ARM64
  Task CPU: 1024 (1 vCPU)
  Task Memory: 2048 (2 GB)
  Execution Role: arn:aws:iam::{account}:role/ecs-task-execution-web
  Task Role: arn:aws:iam::{account}:role/ecs-task-web

  Container Definitions:
    - Name: web-shell
      Image: {account}.dkr.ecr.us-east-1.amazonaws.com/aws-debut-web:${IMAGE_TAG}
      Essential: true
      PortMappings:
        - ContainerPort: 3000
          Protocol: tcp
          Name: http
      Environment:
        - NODE_ENV=production
        - NEXT_TELEMETRY_DISABLED=1
        - PORT=3000
        - HOSTNAME=0.0.0.0
      Secrets:
        - Name: AUTH_SECRET
          ValueFrom: arn:aws:secretsmanager:us-east-1:{account}:secret:web-shell/auth-secret
        - Name: COGNITO_CLIENT_SECRET
          ValueFrom: arn:aws:secretsmanager:us-east-1:{account}:secret:web-shell/cognito-client-secret
      EnvironmentFiles: []
      LogConfiguration:
        LogDriver: awslogs
        Options:
          awslogs-group: /ecs/aws-debut-web
          awslogs-region: us-east-1
          awslogs-stream-prefix: web
          awslogs-create-group: "true"
      HealthCheck:
        Command: ["CMD-SHELL", "curl -f http://localhost:3000/api/health || exit 1"]
        Interval: 15
        Timeout: 5
        Retries: 3
        StartPeriod: 30
      StopTimeout: 30
      ReadonlyRootFilesystem: true
      User: "1001:1001"
      Tmpfs:
        - ContainerPath: /tmp
          Size: 512
          MountOptions: ["noexec", "nosuid"]
```

### 3.3 CPU Architecture Decision

| Aspect | Decision |
|---|---|
| Architecture | ARM64 (Graviton3) |
| Rationale | 20% lower cost than x86; better power efficiency; Next.js/Node.js fully supports ARM64; multi-arch Docker build via buildx |
| Build | Docker buildx with `--platform linux/arm64` in CI |

### 3.4 Task Sizing Rationale

| Resource | Value | Rationale |
|---|---|---|
| CPU | 1 vCPU (1024 units) | Sufficient for SSR workload at 100 concurrent sessions distributed across 2+ tasks; Node.js single-threaded event loop with RSC streaming |
| Memory | 2 GB | Next.js standalone requires ~200MB base; JWKS cache, fetch cache, connection pools add ~300MB; 1.5GB headroom for request processing bursts |
| Ephemeral Storage | 20 GB (default) | Next.js ISR cache, image optimization cache; cleared per deployment |

---

## 4. Application Load Balancer Configuration

### 4.1 ALB Properties

| Property | Value |
|---|---|
| Name | `aws-debut-alb` (shared across S1, S2, S3) |
| Scheme | internet-facing |
| IP Address Type | dualstack |
| Subnets | Public subnets (us-east-1a, us-east-1b) |
| Security Group | `sg-web-alb` |
| Idle Timeout | 60 seconds |
| Desync Mitigation | Strictest |
| Drop Invalid Headers | Enabled |

### 4.2 Listener Rules (web-shell-core specific)

| Priority | Condition | Action | Target Group |
|---|---|---|---|
| 10 | Host: `{domain}` AND Path: `/_next/*` | Forward | `tg-web` |
| 20 | Host: `{domain}` AND Path: `/api/auth/*` | Forward | `tg-web` |
| 30 | Host: `{domain}` AND Path: `/api/health` | Forward | `tg-web` |
| 40 | Host: `{domain}` AND Path: `/api/csp-report` | Forward | `tg-web` |
| 50 | Host: `{domain}` AND Path: `/api/revalidate` | Forward | `tg-web` |
| 100 | Host: `{domain}` AND NOT Path: `/api/v1/*` AND NOT Path: `/ws/*` | Forward | `tg-web` (default for UI routes) |

### 4.3 Target Group

| Property | Value |
|---|---|
| Name | `tg-web` |
| Target Type | ip (awsvpc mode) |
| Protocol | HTTP |
| Port | 3000 |
| Health Check Path | `/api/health` |
| Health Check Interval | 15s |
| Health Check Timeout | 5s |
| Healthy Threshold | 2 |
| Unhealthy Threshold | 3 |
| Deregistration Delay | 30s (matches container StopTimeout) |
| Stickiness | Disabled (stateless) |
| Slow Start | 30s |

---

## 5. CloudFront Distribution

### 5.1 Distribution Configuration

| Property | Value |
|---|---|
| Origin | ALB DNS (for dynamic content) + S3 bucket (for portfolio assets) |
| Price Class | PriceClass_100 (North America + Europe + Asia) |
| SSL Certificate | ACM certificate (us-east-1, required for CloudFront) |
| Minimum Protocol Version | TLSv1.2_2021 |
| HTTP Version | HTTP/2 and HTTP/3 |
| IPv6 | Enabled |
| WAF Web ACL | Attached (see security-design.md section 11) |
| Logging | S3 bucket for access logs |
| Default Root Object | (none — handled by Next.js) |

### 5.2 Cache Behaviors

| Path Pattern | Origin | Cache Policy | TTL | Origin Request Policy |
|---|---|---|---|---|
| `/_next/static/*` | ALB | CachingOptimized (managed) | 31536000s (1 year) | AllViewerExceptHostHeader |
| `/_next/image/*` | ALB | Custom: query string forwarded | 5184000s (60 days) | AllViewerExceptHostHeader |
| `/static/*` | S3 (OAC) | CachingOptimized | 2592000s (30 days) | S3 Origin (OAC signed) |
| `/p/*` | ALB | Custom: s-maxage=300, SWR=60 | 300s | AllViewerExceptHostHeader |
| `/api/*` | ALB | CachingDisabled | 0 | AllViewer |
| `*` (default) | ALB | CachingDisabled | 0 | AllViewer (includes Cookie, Authorization) |

### 5.3 Origin Access Control (S3)

| Property | Value |
|---|---|
| Origin Type | S3 |
| Signing Protocol | SigV4 |
| Signing Behavior | Always |
| S3 Bucket Policy | Allow `s3:GetObject` from CloudFront distribution only |

### 5.4 Custom Error Pages

| HTTP Code | Custom Page | TTL |
|---|---|---|
| 502 | `/static/errors/502.html` (S3) | 10s |
| 503 | `/static/errors/503.html` (S3) | 10s |
| 504 | `/static/errors/504.html` (S3) | 10s |

---

## 6. Auto-Scaling Configuration

### 6.1 ECS Service Auto Scaling

| Property | Value |
|---|---|
| Min Tasks | 2 (multi-AZ availability) |
| Max Tasks | 6 |
| Desired Tasks | 2 (steady state) |

### 6.2 Scaling Policies

| Policy | Type | Metric | Target | Scale-In Cooldown | Scale-Out Cooldown |
|---|---|---|---|---|---|
| CPU Tracking | Target Tracking | ECSServiceAverageCPUUtilization | 70% | 300s | 60s |
| Memory Tracking | Target Tracking | ECSServiceAverageMemoryUtilization | 80% | 300s | 60s |
| Request Count | Target Tracking | ALBRequestCountPerTarget | 500 req/min per target | 300s | 60s |

### 6.3 Scaling Rationale

| Scenario | Expected Load | Tasks Needed |
|---|---|---|
| Baseline (off-peak) | < 20 concurrent sessions | 2 (minimum for HA) |
| Normal peak | 50-80 concurrent sessions | 2-3 tasks |
| Full load (NFR-PERF-001) | 100 concurrent sessions | 3-4 tasks |
| Burst (2x normal) | 200 concurrent sessions | 5-6 tasks |

---

## 7. Container Image (Dockerfile Strategy)

### 7.1 Multi-Stage Build

```
Stage 1: deps (install dependencies)
  FROM node:22-alpine AS deps
  - Copy pnpm-lock.yaml and package.json files
  - pnpm install --frozen-lockfile --prod

Stage 2: build (compile Next.js)
  FROM node:22-alpine AS build
  - Copy source + all deps
  - pnpm --filter web-shell build
  - Next.js output: standalone

Stage 3: runner (minimal production image)
  FROM node:22-alpine AS runner
  - Non-root user (1001:1001)
  - Copy only: .next/standalone, .next/static, public/
  - EXPOSE 3000
  - CMD ["node", "server.js"]
```

### 7.2 Image Properties

| Property | Value |
|---|---|
| Base Image | `node:22-alpine` (ARM64) |
| Target Size | < 150MB (standalone output is ~50MB; Alpine base ~50MB; deps ~40MB) |
| User | 1001:1001 (non-root) |
| Healthcheck | Built into task definition (not Dockerfile HEALTHCHECK) |
| Labels | `org.opencontainers.image.source`, `org.opencontainers.image.revision` |

---

## 8. Deployment Strategy

### 8.1 ECS Rolling Update

| Property | Value |
|---|---|
| Deployment Type | Rolling update |
| Minimum Healthy Percent | 100% |
| Maximum Percent | 200% |
| Deployment Circuit Breaker | Enabled with rollback |
| Health Check Grace Period | 60s |

### 8.2 Deployment Flow

```
1. New task definition registered (new image tag)
2. ECS starts new tasks (up to max percent)
3. New tasks pass health check (30s start period + 2 consecutive checks)
4. ALB target group registers new tasks (slow start 30s)
5. Old tasks begin draining (deregistration delay 30s)
6. Old tasks receive SIGTERM
7. Application handles graceful shutdown:
   - Stop accepting new connections
   - Complete in-flight requests (up to 30s)
   - Exit 0
8. ECS stops old tasks
9. If new tasks fail health check:
   - Circuit breaker triggers
   - Automatic rollback to previous task definition
   - Alarm fires for investigation
```

### 8.3 Rollback

| Trigger | Action | Recovery Time |
|---|---|---|
| Health check failure (3 consecutive) | ECS deployment circuit breaker rolls back | < 2 min |
| Error rate spike (> 5% 5xx in 2 min) | CloudWatch alarm triggers manual rollback or automatic via Step Functions | < 5 min (manual) |
| Performance degradation (P95 > 1500ms for 3 min) | Alert; manual assessment and rollback if confirmed | < 10 min |

---

## 9. IAM Roles

### 9.1 Task Execution Role

```
Role: ecs-task-execution-web
Trust: ecs-tasks.amazonaws.com

Policies:
  - AmazonECSTaskExecutionRolePolicy (managed)
  - Custom inline:
    - ecr:GetAuthorizationToken
    - ecr:BatchGetImage, ecr:GetDownloadUrlForLayer (resource: aws-debut-web repo ARN)
    - logs:CreateLogGroup, logs:CreateLogStream, logs:PutLogEvents (resource: /ecs/aws-debut-web)
    - secretsmanager:GetSecretValue (resource: web-shell/auth-secret, web-shell/cognito-client-secret ARNs)
    - ssm:GetParameters (resource: /web-shell/* parameter paths)
```

### 9.2 Task Role

```
Role: ecs-task-web
Trust: ecs-tasks.amazonaws.com

Policies:
  - Custom inline (least-privilege):
    - s3:GetObject (resource: arn:aws:s3:::aws-debut-assets/static/*)
    - xray:PutTraceSegments, xray:PutTelemetryRecords
    - (NO database access — all data through platform-api HTTP)
    - (NO SQS access — web does not produce/consume queue messages)
    - (NO Bedrock access — AI calls go through platform-api)
```

---

## 10. SSM Parameter Store Configuration

| Parameter Path | Type | Value Description |
|---|---|---|
| `/web-shell/cognito-client-id` | String | Cognito App Client ID |
| `/web-shell/cognito-issuer` | String | `https://cognito-idp.us-east-1.amazonaws.com/{poolId}` |
| `/web-shell/cognito-jwks-url` | String | `https://cognito-idp.us-east-1.amazonaws.com/{poolId}/.well-known/jwks.json` |
| `/web-shell/platform-api-url` | String | Internal ALB URL for platform-api |
| `/web-shell/cdn-url` | String | CloudFront distribution domain |
| `/web-shell/revalidation-secret` | SecureString | Secret for ISR webhook auth |

---

## 11. Health Check Design

### 11.1 `/api/health` Endpoint

```typescript
// Response contract
interface HealthResponse {
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: string;
  version: string;          // Git commit SHA
  uptime: number;           // seconds
  checks: {
    memory: { status: string; usedMB: number; limitMB: number };
    eventLoop: { status: string; lagMs: number };
  };
}

// healthy: all checks pass
// degraded: non-critical check fails (still serves traffic)
// unhealthy: critical check fails (ALB removes from rotation)
```

### 11.2 Liveness vs Readiness

| Check | Mechanism | Failure Action |
|---|---|---|
| Liveness | ECS task health check (curl /api/health) | Task killed and replaced |
| Readiness | ALB target group health check | Removed from load balancing |
| Startup | Health check start period (30s) | Allows initialization time |

---

## 12. Graceful Shutdown

```
SIGTERM received
  |
  +-> Set server to not accept new connections
  |
  +-> Return 503 on /api/health (ALB deregisters)
  |
  +-> Wait for in-flight requests (max 30s)
  |
  +-> Flush observability buffer
  |
  +-> Close connection pools (platform-api, Cognito)
  |
  +-> Exit 0
```

| Phase | Timeout | Action on Timeout |
|---|---|---|
| Deregistration (ALB) | 30s | ALB stops sending traffic |
| Request drain | 30s (ECS stopTimeout) | Forceful SIGKILL |
| Total | 60s max | ECS force-stops container |
