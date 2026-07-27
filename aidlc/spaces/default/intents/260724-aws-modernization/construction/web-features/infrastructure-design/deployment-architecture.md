# Deployment Architecture -- web-features

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Application Design Services | `inception/application-design/services.md` | S1 web, §3 AWS placement, §4 S1 lifecycle/scaling |
| Tech Stack Decisions | `construction/web-features/nfr-requirements/tech-stack-decisions.md` | §2.1 Next.js 15, §4 AWS Services, §3.2 Static Asset Storage |
| Performance Design | `construction/web-features/nfr-design/performance-design.md` | §1.1 Cache Tier Design (Tier 2/3), §6.4 Bundle Splitting |
| Security Design | `construction/web-features/nfr-design/security-design.md` | §3 Encryption, §5 Security Headers |
| Logical Components | `construction/web-features/nfr-design/logical-components.md` | §1.1 Shell Integration Layer, §2.1 Boundary Diagram |

---

## 1. Deployment Model

### 1.1 Packaging Strategy

The web-features unit is a collection of framework-agnostic React feature packages (`packages/features/*`) that produce no independent deployable artifact. They are consumed at build time by the **web-shell-core** (S1 `web`) Next.js application, which bundles them into route-based JavaScript/CSS chunks.

```text
Build-Time Composition:
  packages/features/career/     --+
  packages/features/community/  --+-- Next.js Build (Turbopack)
  packages/features/interview/  --+       |
  packages/features/workspace/  --+       v
  packages/features/content/    --+   .next/static/ (hashed chunks)
  packages/features/_shared/    --+   .next/server/ (RSC/SSR bundles)
                                          |
                                          v
                                  Docker Image (web-shell-core)
                                          |
                                   +------+------+
                                   |             |
                              ECS Fargate    CloudFront
                              (SSR/RSC)     (static assets)
```

**Artifact Outputs:**

| Output | Content | Delivery |
|---|---|---|
| Static chunks (`_next/static/`) | Route-based JS/CSS with content-hash filenames | S3 origin -> CloudFront CDN edge |
| Server bundles (`_next/server/`) | React Server Components, SSR handlers | ECS Fargate task filesystem |
| Docker image | Node.js 20 + Next.js standalone output | ECR -> ECS Fargate |

### 1.2 No Independent Deployment

web-features does NOT deploy independently. It deploys as part of the web-shell-core container image. A change to any feature package triggers a full web-shell-core build and deployment cycle.

---

## 2. AWS Region and AZ Placement

| Resource | Region | AZ Placement | Rationale |
|---|---|---|---|
| ECS Fargate tasks (S1 web) | us-east-1 | Multi-AZ (us-east-1a, us-east-1b) | AZ failure tolerance for SSR availability |
| Application Load Balancer | us-east-1 | Multi-AZ (same as tasks) | Cross-AZ load distribution |
| CloudFront distribution | Global (edge) | All edge locations | Lowest latency for static asset delivery worldwide |
| S3 static asset bucket | us-east-1 | Regional (cross-AZ replication built-in) | Origin for CloudFront; same region as ECS for deployment simplicity |
| ECR repository | us-east-1 | Regional | Container image storage for ECS pull |

---

## 3. ECS Fargate Task Definition

### 3.1 Task Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Launch type | FARGATE | No cluster management; per-task billing; aligns with project constraints |
| Platform version | 1.4.0 (LATEST) | Latest Fargate platform features |
| CPU | 512 (0.5 vCPU) | Sufficient for Next.js SSR; Node.js is single-threaded per request |
| Memory | 1024 MB | Next.js standalone build + React SSR rendering heap; headroom for concurrent requests |
| OS/Architecture | Linux/X86_64 | Standard Node.js runtime target |
| Network mode | awsvpc | Required for Fargate; each task gets ENI |

### 3.2 Container Specification

```text
Container: web-shell
  Image: {account-id}.dkr.ecr.us-east-1.amazonaws.com/aws-debut/web:${IMAGE_TAG}
  Port mappings: 3000/tcp (containerPort)
  Essential: true
  Health check:
    Command: ["CMD-SHELL", "curl -f http://localhost:3000/api/health || exit 1"]
    Interval: 30s
    Timeout: 5s
    Retries: 3
    Start period: 60s
  Environment:
    NODE_ENV: production
    PORT: 3000
    NEXT_TELEMETRY_DISABLED: 1
    PLATFORM_API_INTERNAL_URL: http://platform-api.aws-debut.local:8000
    CDN_DOMAIN: https://{distribution-id}.cloudfront.net
    COGNITO_USER_POOL_ID: (from Secrets Manager)
    COGNITO_CLIENT_ID: (from Secrets Manager)
  Log configuration:
    Driver: awslogs
    Options:
      awslogs-group: /ecs/aws-debut/web
      awslogs-region: us-east-1
      awslogs-stream-prefix: web
  Resource limits:
    Memory reservation: 896 MB (soft limit)
    Memory hard limit: 1024 MB
```

### 3.3 Docker Image (Multi-Stage Build)

```text
Stage 1: deps
  FROM node:20-alpine
  Install pnpm, copy lockfile, install dependencies

Stage 2: build
  Copy source (all packages including features)
  Run: pnpm turbo build --filter=web-shell-core
  Next.js standalone output mode produces minimal server bundle

Stage 3: runtime
  FROM node:20-alpine (minimal)
  Copy: .next/standalone/ (server)
  Copy: .next/static/ (for fallback; primarily served via CDN)
  Copy: public/ (static files)
  User: node (non-root)
  Expose: 3000
  CMD: ["node", "server.js"]

Final image size target: < 150 MB
```

---

## 4. VPC Subnet Placement

```text
VPC: aws-debut-vpc (10.0.0.0/16)
+---------------------------------------------------------------+
|                                                               |
|  Public Subnets (internet-facing)                             |
|  +---------------------------+  +---------------------------+ |
|  | us-east-1a: 10.0.1.0/24  |  | us-east-1b: 10.0.2.0/24  | |
|  | - ALB ENI                 |  | - ALB ENI                 | |
|  | - NAT Gateway             |  |                           | |
|  +---------------------------+  +---------------------------+ |
|                                                               |
|  Private Subnets (application)                                |
|  +---------------------------+  +---------------------------+ |
|  | us-east-1a: 10.0.11.0/24 |  | us-east-1b: 10.0.12.0/24 | |
|  | - ECS Fargate tasks (web) |  | - ECS Fargate tasks (web) | |
|  +---------------------------+  +---------------------------+ |
|                                                               |
+---------------------------------------------------------------+
```

| Component | Subnet Type | Rationale |
|---|---|---|
| ALB | Public | Internet-facing; receives traffic from CloudFront |
| ECS Fargate tasks (S1 web) | Private | No direct internet exposure; egress via NAT for Cognito/external calls |
| NAT Gateway | Public | Enables private subnet egress for ECS tasks |

---

## 5. Load Balancer Configuration

### 5.1 Application Load Balancer

| Parameter | Value | Rationale |
|---|---|---|
| Scheme | Internet-facing | CloudFront origin; receives edge-forwarded HTTPS requests |
| Listeners | HTTPS:443 (TLS 1.2+) | All traffic encrypted; HTTP:80 redirects to HTTPS |
| TLS certificate | ACM-managed wildcard for project domain | Auto-renewal; no manual certificate rotation |
| Security policy | ELBSecurityPolicy-TLS13-1-2-2021-06 | Minimum TLS 1.2; strong cipher suites |
| Idle timeout | 60s | Adequate for SSR responses; prevents hung connections |
| Access logs | Enabled (S3 bucket) | Audit trail for security review |

### 5.2 Target Group (web)

| Parameter | Value | Rationale |
|---|---|---|
| Target type | ip | Required for Fargate awsvpc networking |
| Protocol | HTTP | TLS terminates at ALB; internal traffic is HTTP within VPC |
| Port | 3000 | Next.js server port |
| Health check path | /api/health | Lightweight endpoint; confirms Node.js process and Next.js router are operational |
| Health check interval | 30s | Balanced between detection speed and load |
| Healthy threshold | 2 | Two consecutive successes to enter service |
| Unhealthy threshold | 3 | Three failures before removal (tolerates transient issues) |
| Deregistration delay | 30s | Allows in-flight SSR requests to complete before task removal |
| Stickiness | Disabled | S1 web is stateless; any task can serve any request |

### 5.3 Routing Rules

| Priority | Condition | Action | Purpose |
|---|---|---|---|
| 1 | Path: `/_next/static/*` | Return 404 (should not reach ALB) | Static assets served by CloudFront directly from S3 |
| 2 | Path: `/api/health` | Forward to web target group | Health check endpoint |
| Default | All other paths | Forward to web target group | SSR/RSC for all application routes |

---

## 6. CloudFront Distribution

### 6.1 Distribution Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Price class | PriceClass_100 (NA, EU) | Primary users in KR/US; cost optimization |
| Viewer protocol policy | Redirect HTTP to HTTPS | Enforce encryption in transit |
| Minimum TLS version | TLSv1.2_2021 | Security compliance |
| HTTP/2 | Enabled | Multiplexed connections for parallel asset loading |
| HTTP/3 (QUIC) | Enabled | Lower latency for repeat visitors |
| WAF | Not attached initially | Added when threat assessment requires it |
| Response headers policy | Custom (security headers) | HSTS, X-Frame-Options, CSP per security-design.md |

### 6.2 Origin Configuration

| Origin | Type | Path Pattern | Protocol | Failover |
|---|---|---|---|---|
| S3 static assets | S3 (OAC) | `/_next/static/*`, `/static/*` | HTTPS | None (S3 regional durability) |
| ALB (SSR) | Custom origin | Default (`*`) | HTTPS | None (ECS multi-AZ handles availability) |

### 6.3 Cache Behaviors

| Path Pattern | Origin | Cache Policy | TTL | Compress |
|---|---|---|---|---|
| `/_next/static/*` | S3 | CachingOptimized | 365 days (immutable, content-hash) | Yes (gzip + brotli) |
| `/static/*` | S3 | CachingOptimized | 365 days (immutable, content-hash) | Yes |
| `/fonts/*` | S3 | CachingOptimized | 365 days | Yes |
| `/_next/image/*` | ALB | CachingDisabled | 0 (pass-through) | Yes |
| `/api/*` | ALB | CachingDisabled | 0 (pass-through, no-store) | No |
| `*` (default) | ALB | CachingDisabled | 0 (SSR responses are dynamic) | Yes |

### 6.4 S3 Static Asset Bucket

| Parameter | Value | Rationale |
|---|---|---|
| Bucket name | `aws-debut-web-static-{account-id}` | Globally unique; tied to account |
| Access | CloudFront OAC only (no public access) | Principle of least privilege; no direct S3 URL exposure |
| Versioning | Disabled | Content-hash filenames provide versioning; old deploys cleaned by lifecycle |
| Lifecycle rule | Delete objects older than 30 days with no matching CloudFront invalidation | Prevent unbounded storage growth |
| Encryption | SSE-S3 (AES-256) | Data at rest encryption for static assets |

---

## 7. Service Networking

### 7.1 Service Discovery

| Service | Discovery Method | DNS Name | Purpose |
|---|---|---|---|
| platform-api (S2) | AWS Cloud Map (ECS Service Connect) | `platform-api.aws-debut.local` | S1 web SSR calls to platform-api for data fetching |
| web (S1) | ALB target group | N/A (reached via ALB/CloudFront) | External traffic routing |

### 7.2 Security Groups

| Resource | Inbound | Outbound | Rationale |
|---|---|---|---|
| ALB SG | 443/tcp from CloudFront prefix list | 3000/tcp to ECS task SG | Only CloudFront can reach ALB; ALB reaches only ECS tasks |
| ECS task SG (web) | 3000/tcp from ALB SG | 443/tcp to NAT GW (Cognito), 8000/tcp to platform-api SG | Tasks accept only ALB traffic; egress limited to required services |

### 7.3 VPC Endpoints (Cost Optimization)

| Endpoint | Type | Purpose |
|---|---|---|
| com.amazonaws.us-east-1.ecr.api | Interface | ECR image pull without NAT |
| com.amazonaws.us-east-1.ecr.dkr | Interface | ECR Docker layer pull without NAT |
| com.amazonaws.us-east-1.s3 | Gateway | S3 access (static asset upload) without NAT; free |
| com.amazonaws.us-east-1.logs | Interface | CloudWatch Logs without NAT |
| com.amazonaws.us-east-1.secretsmanager | Interface | Secrets retrieval without NAT |

---

## 8. Auto-Scaling Policy

### 8.1 ECS Service Auto Scaling

| Parameter | Value | Rationale |
|---|---|---|
| Min capacity | 1 | Single shared environment; cost optimization |
| Max capacity | 4 | Handles burst to 400 concurrent sessions (4x baseline) |
| Desired count (baseline) | 2 | Multi-AZ availability; handles 100 concurrent sessions per NFR target |

### 8.2 Scaling Policies

| Policy | Metric | Target | Scale-In Cooldown | Scale-Out Cooldown |
|---|---|---|---|---|
| CPU tracking | ECS CPUUtilization | 70% | 300s | 60s |
| Request count | ALBRequestCountPerTarget | 500 req/min | 300s | 60s |

### 8.3 Scaling Behavior

```text
Scale-out triggers (ANY):
  - Average CPU > 70% for 2 consecutive 60s datapoints
  - ALB request count per target > 500/min for 1 datapoint

Scale-in triggers (ALL must be true):
  - Average CPU < 40% for 5 consecutive 60s datapoints
  - ALB request count per target < 200/min for 5 datapoints
  - No scale-out in last 300s

Deployment behavior:
  - Minimum healthy percent: 100% (always maintain full capacity during deploy)
  - Maximum percent: 200% (allow double capacity during rolling update)
  - Deployment circuit breaker: enabled (auto-rollback on health check failure)
```

---

## 9. IAM Role (Task Execution and Task)

### 9.1 Task Execution Role

```text
Role: aws-debut-web-task-execution
Trust: ecs-tasks.amazonaws.com
Policies:
  - AmazonECSTaskExecutionRolePolicy (managed)
  - Custom: ecr:GetAuthorizationToken, ecr:BatchGetImage (scoped to web repo)
  - Custom: logs:CreateLogStream, logs:PutLogEvents (scoped to /ecs/aws-debut/web)
  - Custom: secretsmanager:GetSecretValue (scoped to aws-debut/web/* secrets)
```

### 9.2 Task Role

```text
Role: aws-debut-web-task
Trust: ecs-tasks.amazonaws.com
Policies:
  - NONE (web-features and web-shell-core have zero direct AWS SDK calls)
  - Future: If X-Ray SDK is added, xray:PutTraceSegments scoped to service

Note: The web service communicates exclusively with platform-api via HTTP.
      All AWS service interactions (Cognito token exchange, S3 signed URLs)
      are mediated by platform-api. The task role is intentionally empty
      to enforce the zero-direct-AWS-dependency constraint.
```

---

## 10. Deployment Strategy

### 10.1 Rolling Update (ECS)

| Parameter | Value | Rationale |
|---|---|---|
| Deployment type | Rolling update | Simplest; sufficient for stateless web tier |
| Minimum healthy percent | 100 | No capacity loss during deployment |
| Maximum percent | 200 | Allows new tasks to start before draining old |
| Circuit breaker | Enabled with auto-rollback | Automatic rollback if new tasks fail health checks |
| Health check grace period | 60s | Allow Next.js cold start before health check enforcement |

### 10.2 Deployment Sequence

```text
1. New task definition registered (updated image tag)
2. ECS creates new tasks (up to maximum percent)
3. New tasks pass health checks (ALB target group)
4. ALB begins routing traffic to new tasks
5. Old tasks enter draining (30s deregistration delay)
6. Old tasks stopped after drain completes
7. If new tasks fail health checks within grace period:
   - Circuit breaker triggers
   - New tasks stopped
   - Service reverts to previous task definition
   - CloudWatch alarm fires for deployment failure
```

### 10.3 Static Asset Deployment

```text
1. Build produces hashed static assets (_next/static/*)
2. Assets uploaded to S3 bucket (aws s3 sync)
3. New assets coexist with previous version (content-hash avoids collision)
4. ECS deployment proceeds (new server bundle references new hashes)
5. CloudFront serves new assets immediately (cache miss -> S3 origin)
6. No CloudFront invalidation needed (new hashes = new URLs)
7. S3 lifecycle rule cleans assets older than 30 days
```

---

## 11. Cost Estimation (Monthly Baseline)

| Resource | Configuration | Estimated Cost |
|---|---|---|
| ECS Fargate (2 tasks) | 0.5 vCPU, 1 GB each, 24/7 | ~$29/month |
| ALB | 1 ALB + LCU usage (low traffic) | ~$22/month |
| CloudFront | 50 GB transfer, 1M requests | ~$8/month |
| S3 (static assets) | < 1 GB storage, PUT/GET | ~$1/month |
| NAT Gateway | 1 NAT GW + data processing | ~$35/month |
| VPC Endpoints (4 interface) | $0.01/hr each | ~$30/month |
| ECR | < 1 GB image storage | ~$0.10/month |
| **Total (web tier)** | | **~$125/month** |

Note: NAT Gateway and VPC endpoints are shared infrastructure costs across all services. The web-specific marginal cost is approximately $60/month (Fargate + ALB LCU + CloudFront).
