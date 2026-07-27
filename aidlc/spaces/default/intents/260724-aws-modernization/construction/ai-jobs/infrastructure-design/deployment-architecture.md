# Deployment Architecture — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/nfr-design/scalability-design.md` (ECS task definition, auto-scaling policy)
- Consumes: `construction/ai-jobs/nfr-design/reliability-design.md` (multi-AZ, circuit breaker rollback)
- Consumes: `construction/ai-jobs/nfr-design/security-design.md` (zero inbound surface, IAM task role)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (ECS Fargate, ARM64, Node.js 20)
- Consumes: `inception/application-design/services.md` (S4 ai-job-worker placement)

---

## 1. AWS Region and Availability Zone Placement

| Attribute | Value |
|---|---|
| Region | us-east-1 |
| VPC | Shared project VPC (single VPC, single account) |
| Availability Zones | All AZs available in VPC (minimum 2) |
| Task distribution | ECS Fargate AZ-spread (automatic across private subnets) |

### 1.1 Subnet Placement

| Resource | Subnet Type | Justification |
|---|---|---|
| ECS Fargate tasks (ai-job-worker) | Private with egress (NAT) | No inbound traffic; outbound to AWS services and external URLs |
| VPC Interface Endpoints | Private subnets | Same AZ locality as tasks |
| NAT Gateway | Public subnet (per-AZ or shared) | Required for SafeFetchPort external URL fetch |

```
us-east-1
├── AZ-a
│   ├── Private Subnet (tasks + VPC endpoints)
│   └── Public Subnet (NAT Gateway)
├── AZ-b
│   ├── Private Subnet (tasks + VPC endpoints)
│   └── Public Subnet (NAT Gateway if multi-AZ NAT)
└── AZ-c (if available)
    └── Private Subnet (overflow scaling)
```

---

## 2. ECS Fargate Task Definition

### 2.1 Task-Level Configuration

| Attribute | Value | Rationale |
|---|---|---|
| Launch type | Fargate | Serverless; no EC2 management |
| Platform version | 1.4.0 (LATEST) | Supports VPC endpoints, EFS, enhanced networking |
| CPU | 1024 units (1 vCPU) | Sufficient for I/O-bound SQS consumer with 5 concurrent handlers |
| Memory | 2048 MiB (2 GB) | Node.js heap 1536 MB + 512 MB for runtime/OS |
| CPU architecture | ARM64 (Graviton3) | 20% cost reduction over x86; same performance for I/O-bound workloads |
| OS family | Linux | Required for ARM64 Fargate |
| Task role | `ai-job-worker-task-role` | Least-privilege IAM (see security-design.md) |
| Execution role | `ai-job-worker-execution-role` | ECR pull, CloudWatch Logs create |
| Ephemeral storage | 20 GB (default) | Sufficient; no large local storage needed |

### 2.2 Container Specifications

#### Primary Container: `worker`

| Attribute | Value |
|---|---|
| Image | `{account}.dkr.ecr.us-east-1.amazonaws.com/ai-job-worker:{git-sha}` |
| Base image | `node:20-alpine` (ARM64) |
| Entry point | `["node", "--enable-source-maps", "dist/main.mjs"]` |
| Health check command | `["CMD", "node", "healthcheck.mjs"]` |
| Health check interval | 30 seconds |
| Health check timeout | 5 seconds |
| Health check retries | 3 |
| Health check start period | 60 seconds |
| Stop timeout | 60 seconds (graceful shutdown window) |
| Essential | true |
| Read-only root filesystem | true |
| Privileged | false |
| User | `node` (non-root, UID 1000) |

**Environment Variables** (non-sensitive configuration):

| Variable | Source | Example Value |
|---|---|---|
| `SQS_QUEUE_URL` | CDK output | `https://sqs.us-east-1.amazonaws.com/{account}/ai-jobs-queue` |
| `SQS_DLQ_URL` | CDK output | `https://sqs.us-east-1.amazonaws.com/{account}/ai-jobs-dlq` |
| `JOB_EXECUTION_PORT_BASE_URL` | CDK output | `https://{internal-alb-dns}` |
| `BEDROCK_MODEL_ID` | Static | `anthropic.claude-sonnet-4-20250514` |
| `BEDROCK_MODEL_ID_LIGHT` | Static | `anthropic.claude-haiku-4-20250514` |
| `AWS_REGION` | Static | `us-east-1` |
| `CHECKPOINT_TABLE_NAME` | CDK output | `ai_jobs_langgraph_checkpoints` |
| `CHECKPOINT_WRITES_TABLE_NAME` | CDK output | `ai_jobs_langgraph_writes` |
| `SNAPSHOT_BUCKET` | CDK output | `{prefix}-snapshots` |
| `REPORT_BUCKET` | CDK output | `{prefix}-reports` |
| `CONCURRENCY_LIMIT` | Static | `5` |
| `GRACEFUL_SHUTDOWN_TIMEOUT_S` | Static | `60` |
| `LOG_LEVEL` | Static | `info` |
| `NODE_OPTIONS` | Static | `--max-old-space-size=1536 --enable-source-maps` |
| `UV_THREADPOOL_SIZE` | Static | `16` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Static | `http://localhost:4318` |
| `OTEL_SERVICE_NAME` | Static | `ai-job-worker` |

#### Sidecar Container: `adot-collector`

| Attribute | Value |
|---|---|
| Image | `public.ecr.aws/aws-observability/aws-otel-collector:latest` |
| CPU | 256 units (0.25 vCPU, shared from task) |
| Memory | 256 MiB (hard limit) |
| Essential | false |
| Port mappings | None (receives OTLP on localhost:4318) |
| Configuration | SSM Parameter `/ai-jobs/adot-config` |

### 2.3 CDK Task Definition

```typescript
// infra/constructs/ai-job-worker-task.ts
const taskDefinition = new ecs.FargateTaskDefinition(this, 'AiJobWorkerTask', {
  cpu: 1024,
  memoryLimitMiB: 2048,
  runtimePlatform: {
    cpuArchitecture: ecs.CpuArchitecture.ARM64,
    operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
  },
  taskRole: aiJobWorkerTaskRole,
  executionRole: ecsExecutionRole,
  family: 'ai-job-worker',
});

taskDefinition.addContainer('worker', {
  image: ecs.ContainerImage.fromEcrRepository(repository, imageTag),
  logging: ecs.LogDrivers.awsLogs({
    streamPrefix: 'ai-job-worker',
    logGroup,
  }),
  healthCheck: {
    command: ['CMD', 'node', 'healthcheck.mjs'],
    interval: Duration.seconds(30),
    timeout: Duration.seconds(5),
    retries: 3,
    startPeriod: Duration.seconds(60),
  },
  environment: { /* see table above */ },
  stopTimeout: Duration.seconds(60),
  readonlyRootFilesystem: true,
  user: '1000',
});

taskDefinition.addContainer('adot-collector', {
  image: ecs.ContainerImage.fromRegistry(
    'public.ecr.aws/aws-observability/aws-otel-collector:latest'
  ),
  cpu: 256,
  memoryLimitMiB: 256,
  essential: false,
  logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'adot', logGroup }),
  secrets: {
    AOT_CONFIG_CONTENT: ecs.Secret.fromSsmParameter(adotConfigParam),
  },
});
```

---

## 3. Service Networking

### 3.1 No Load Balancer (Zero Inbound Surface)

ai-jobs has **no ALB, no NLB, no API Gateway, and no Cloud Map service discovery** for inbound traffic. This is an intentional zero-inbound-surface design:

- The service consumes messages from SQS (pull-based)
- All communication is outbound-only
- Health is monitored via ECS container health check (CMD script)
- No service mesh registration needed

### 3.2 Outbound Network Paths

| Destination | Network Path | DNS Resolution |
|---|---|---|
| SQS (ai-jobs-queue) | VPC Interface Endpoint | Private DNS (`sqs.us-east-1.amazonaws.com` resolves to ENI) |
| Bedrock Runtime | VPC Interface Endpoint | Private DNS (`bedrock-runtime.us-east-1.amazonaws.com`) |
| DynamoDB | VPC Gateway Endpoint | Route table entry (prefix list) |
| S3 | VPC Gateway Endpoint | Route table entry (prefix list) |
| U2 platform-api (JobExecutionPort) | Internal ALB (private subnets) | Private Route 53 or ALB DNS |
| External URLs (SafeFetchPort) | NAT Gateway to Internet | Public DNS via VPC resolver |
| CloudWatch Logs | VPC Interface Endpoint | Private DNS |
| X-Ray (via ADOT) | VPC Interface Endpoint | Private DNS |

### 3.3 Security Group

```typescript
// infra/constructs/ai-job-worker-sg.ts
const workerSg = new ec2.SecurityGroup(this, 'AiJobWorkerSg', {
  vpc,
  description: 'ai-job-worker ECS tasks - zero inbound',
  allowAllOutbound: false,
});

// ZERO inbound rules (no ingress from any source)

// Outbound: HTTPS to VPC endpoints and internal ALB
workerSg.addEgressRule(
  vpcEndpointSg,
  ec2.Port.tcp(443),
  'HTTPS to VPC endpoints (SQS, Bedrock, CW, X-Ray)'
);
workerSg.addEgressRule(
  internalAlbSg,
  ec2.Port.tcp(443),
  'HTTPS to U2 internal ALB'
);
// Outbound: HTTPS via NAT for external URL fetch
workerSg.addEgressRule(
  ec2.Peer.anyIpv4(),
  ec2.Port.tcp(443),
  'HTTPS to external URLs via NAT Gateway'
);
// DynamoDB and S3 use gateway endpoints (no SG rule needed; route table based)
```

---

## 4. Auto-Scaling Policy

### 4.1 ECS Service Auto Scaling Configuration

| Attribute | Value |
|---|---|
| Minimum tasks | 2 |
| Maximum tasks | 10 |
| Scaling metric (primary) | SQS `ApproximateNumberOfMessagesVisible` / running task count |
| Scaling metric (secondary) | SQS `ApproximateAgeOfOldestMessage` |
| Scale-out cooldown | 60 seconds |
| Scale-in cooldown | 300 seconds |
| Scale-in evaluation periods | 5 (conservative) |

### 4.2 Step Scaling Rules

**Scale-Out (messages per task)**:

| Queue Depth / Task | Action |
|---|---|
| 0-10 | No change (steady state) |
| 10-25 | +1 task |
| 25-50 | +2 tasks |
| > 50 | +3 tasks |

**Scale-Out (message age)**:

| Oldest Message Age | Action |
|---|---|
| < 60 seconds | No change |
| 60-120 seconds | +1 task |
| 120-240 seconds | +2 tasks |
| > 240 seconds | +4 tasks |

**Scale-In**:

| Condition | Action |
|---|---|
| Average messages visible < 10 for 5 consecutive minutes | -1 task |
| Never scale below 2 tasks | Hard minimum |

### 4.3 Scaling Behavior at Limits

```
At max scale (10 tasks) with growing queue:
  → CloudWatch alarm fires (QueueDepthHigh > 500)
  → SNS notification to operator
  → Operator evaluates: increase max, provision Bedrock throughput, or accept delay
```

---

## 5. Deployment Strategy

### 5.1 Rolling Update Configuration

| Attribute | Value |
|---|---|
| Deployment controller | ECS (rolling) |
| Minimum healthy percent | 100% |
| Maximum healthy percent | 200% |
| Circuit breaker | Enabled with auto-rollback |
| Deployment timeout | 10 minutes |

### 5.2 Deployment Sequence

```
1. New task definition registered (new image digest)
2. ECS launches new tasks (up to maxHealthyPercent)
3. New tasks must pass health check (start period: 60s + 3 checks)
4. Old tasks receive SIGTERM
5. Old tasks stop polling SQS (immediate)
6. Old tasks wait for in-flight handlers (up to 60s)
7. Old tasks exit gracefully
8. If new tasks fail health checks → circuit breaker rolls back to previous revision
```

### 5.3 Zero-Downtime Properties

- No ALB deregistration delay needed (no inbound traffic)
- SQS messages naturally route to healthy consumers
- In-flight messages on draining tasks: handled by graceful shutdown or SQS redelivery
- No blue/green needed: rolling update with circuit breaker provides equivalent safety

---

## 6. Container Image Specifications

### 6.1 Multi-Stage Dockerfile

```dockerfile
# Build stage
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/ai-jobs/package.json packages/ai-jobs/
COPY packages/data-contracts/package.json packages/data-contracts/
COPY packages/content-ingestion/package.json packages/content-ingestion/
RUN corepack enable && pnpm install --frozen-lockfile --prod=false
COPY packages/ packages/
RUN pnpm --filter ai-jobs build

# Production stage
FROM node:20-alpine AS runtime
RUN apk add --no-cache tini && \
    addgroup -g 1000 node || true && \
    adduser -u 1000 -G node -s /bin/sh -D node || true
WORKDIR /app
COPY --from=build --chown=node:node /app/packages/ai-jobs/dist ./dist/
COPY --from=build --chown=node:node /app/packages/ai-jobs/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules/
COPY --chown=node:node healthcheck.mjs ./
USER node
ENV NODE_OPTIONS="--max-old-space-size=1536 --enable-source-maps"
ENV UV_THREADPOOL_SIZE=16
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.mjs"]
```

### 6.2 Image Properties

| Attribute | Value |
|---|---|
| Base | `node:20-alpine` (ARM64) |
| Estimated size | ~150-200 MB |
| Tag strategy | Immutable git SHA tags |
| Scan on push | Enabled (ECR) |
| No secrets in layers | Enforced by multi-stage build |
| Non-root user | `node` (UID 1000) |
| Init process | `tini` (proper signal handling) |
