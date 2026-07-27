# Scalability Design -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Scalability Requirements | `construction/portfolio-publishing/nfr-requirements/scalability-requirements.md` |
| Performance Requirements | `construction/portfolio-publishing/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |

---

## 1. Horizontal Scaling Architecture

### 1.1 ECS Fargate Service Configuration

```typescript
// CDK: ECS Service definition
const portfolioService = new ecs.FargateService(this, 'PortfolioService', {
  cluster,
  taskDefinition: portfolioTaskDef,
  desiredCount: 2,              // steady-state
  minHealthyPercent: 100,       // rolling deploy: new task healthy before old drains
  maxHealthyPercent: 200,       // allow double capacity during deploy
  healthCheckGracePeriod: Duration.seconds(30), // allow bootstrap time
  circuitBreaker: { rollback: true }, // automatic rollback on deploy failure
  deploymentController: { type: ecs.DeploymentControllerType.ECS },
});
```

### 1.2 Task Definition

```typescript
const portfolioTaskDef = new ecs.FargateTaskDefinition(this, 'PortfolioTask', {
  cpu: 512,                     // 0.5 vCPU
  memoryLimitMiB: 1024,         // 1 GB
  runtimePlatform: {
    cpuArchitecture: ecs.CpuArchitecture.ARM64, // cost-efficient Graviton
    operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
  },
});
```

### 1.3 Auto-Scaling Policies

```typescript
const scaling = portfolioService.autoScaleTaskCount({
  minCapacity: 2,   // HA minimum; never scale to zero
  maxCapacity: 6,   // 3x steady-state capacity
});

// Primary: CPU target tracking
scaling.scaleOnCpuUtilization('CpuScaling', {
  targetUtilizationPercent: 60,
  scaleInCooldown: Duration.seconds(300),   // 5 min cool-down prevents flapping
  scaleOutCooldown: Duration.seconds(60),   // fast scale-out (1 min)
});

// Secondary: Request count per target
scaling.scaleOnRequestCount('RequestScaling', {
  requestsPerTarget: 200, // per minute per target
  targetGroup: portfolioTargetGroup,
  scaleInCooldown: Duration.seconds(300),
  scaleOutCooldown: Duration.seconds(60),
});

// Emergency: Step scaling for CPU spike
const cpuAlarm = new cloudwatch.Alarm(this, 'EmergencyCpuAlarm', {
  metric: portfolioService.metricCpuUtilization(),
  threshold: 85,
  evaluationPeriods: 1,
  datapointsToAlarm: 1,
});
scaling.scaleOnMetric('EmergencyScaleOut', {
  metric: portfolioService.metricCpuUtilization(),
  scalingSteps: [
    { upper: 85, change: 0 },
    { lower: 85, change: +2 }, // add 2 tasks immediately
  ],
  adjustmentType: autoscaling.AdjustmentType.CHANGE_IN_CAPACITY,
  cooldown: Duration.seconds(30),
});
```

---

## 2. Scaling Triggers and Thresholds

### 2.1 Scale-Out Triggers

| Metric | Threshold | Evaluation | Action |
|---|---|---|---|
| Average CPU | > 60% | 3 consecutive 1-min periods | Add tasks to bring CPU to 60% target |
| Request count/target | > 200 req/min | 2 consecutive 1-min periods | Add tasks to distribute load |
| CPU spike | > 85% | 1 period (immediate) | Add 2 tasks (step scaling) |
| Connection pool active | > 8/10 per task | 2 consecutive 1-min periods | Custom alarm; triggers investigation + possible scale-out |

### 2.2 Scale-In Triggers

| Metric | Threshold | Evaluation | Action |
|---|---|---|---|
| Average CPU | < 30% | 10 consecutive 1-min periods | Remove tasks toward min (2) |
| Request count/target | < 80 req/min | 10 consecutive 1-min periods | Remove tasks toward min (2) |
| Hard floor | -- | Always | Never reduce below 2 tasks |

### 2.3 Scaling Behavior Timeline

```
Time    Load            Tasks   CPU%    Action
t+0     100 sessions    2       45%     Steady state
t+1     Spike to 300    2       72%     Scale-out triggered (>60% for 3 min)
t+4     300 sessions    3       55%     Stabilizing; third task absorbing
t+5     400 sessions    3       68%     Scale-out triggered again
t+8     400 sessions    4       52%     Stable at 4 tasks
t+30    Drop to 100     4       25%     Scale-in evaluating (< 30%)
t+40    100 sessions    3       30%     One task removed
t+50    100 sessions    2       42%     Back to minimum; scale-in stops
```

---

## 3. Stateless Design Confirmation

### 3.1 State Inventory

| State Type | Location | Shared Across Tasks? |
|---|---|---|
| User session | JWT token (client-held) | Yes -- any task can verify |
| Portfolio data | RDS PostgreSQL | Yes -- shared database |
| Assets | S3 | Yes -- shared bucket |
| Generation jobs | SQS | Yes -- any consumer can process |
| JWKS cache | In-process per task | No -- each task maintains own (acceptable; TTL-coherent) |
| Handle cache | In-process per task | No -- each task maintains own (acceptable; event-driven invalidation) |
| Rate limit counters | In-process per task | No -- effective limit = limit x taskCount (acceptable for cost-protection) |

### 3.2 Stateless Verification Criteria

| Requirement | Implementation | Verification |
|---|---|---|
| No server-side sessions | JWT stateless auth; no session store | ALB round-robin with no affinity; any task serves any request |
| No sticky sessions | ALB uses round-robin algorithm | No `AWSALB` affinity cookie configured |
| No local file system | No temp files persisted; all data in RDS/S3 | Task replacement loses zero state; ECS Fargate ephemeral storage used only for Node.js runtime |
| Idempotent mutations | CAS versioning (version field); same request with same version = 409 | Replay test: send duplicate request, verify idempotent behavior |

### 3.3 Task Replacement Test

```
Test: Kill task under load
1. Service running with 2 tasks, 100 concurrent sessions
2. Terminate one task (ECS task stop)
3. ALB deregistration delay: 30s (in-flight requests complete)
4. Remaining task absorbs load (capacity headroom exists at 2 tasks for 100 sessions)
5. ECS launches replacement task (health check grace: 30s)
6. New task registers with ALB after health check passes
7. Expected: zero user-visible errors beyond in-flight requests during 30s drain
```

---

## 4. Data Partitioning Strategy

### 4.1 Current Scale: No Partitioning Required

At NFR-PERF-001 scale (100 concurrent sessions, ~2000 portfolios):
- All tables fit in memory with their indexes
- Single-row PK lookups dominate the query pattern
- Partial indexes provide partition-like efficiency for filtered scans

### 4.2 S3 Key Namespace (Natural Partitioning)

```
portfolio-assets/
  {userId}/              <-- UUID prefix: distributed across S3 partitions
    {portfolioId}/       <-- per-portfolio grouping for batch operations
      {assetId}/         <-- unique per asset; enables immutable addressing
        {filename}
```

Properties:
- UUID-prefixed keys avoid S3 hot-partition problem (no lexicographic clustering)
- Per-portfolio prefix enables efficient `ListObjectsV2` + `DeleteObjects` for cleanup
- Per-user prefix enables IAM policy-based namespace isolation

### 4.3 Future Partitioning Triggers (Documented)

| Trigger | Threshold | Recommended Action | Lead Time |
|---|---|---|---|
| `portfolios` row count | > 100,000 | Range partition by `created_at` (hot/cold) | 2 weeks |
| `portfolio_assets` row count | > 1,000,000 | Hash partition by `portfolio_id` | 2 weeks |
| Public read latency p95 at origin | > 50ms | Add RDS read replica for public queries | 1 week (CDK change) |
| Total DB connections | > 80% of RDS limit | Add RDS Proxy for connection multiplexing | 1 week |
| Single-user portfolio count raised | > 100 | Evaluate user-based sharding | 4 weeks |

---

## 5. Queue-Based Decoupling Design

### 5.1 AI Generation Queue Architecture

```
                     +------------------+
  Dispatch API ----->| SQS Standard     |-----> Generation Consumer
  (producer)         | Queue            |       (consumer, in-app)
                     |                  |
                     | Visibility: 300s |
                     | Retention: 4 days|
                     | DLQ after 3      |
                     +--------+---------+
                              |
                              | (after 3 failures)
                              v
                     +------------------+
                     | SQS Dead Letter  |-----> Manual inspection
                     | Queue            |       + CloudWatch alarm
                     +------------------+
```

**Message Schema**:
```typescript
interface GenerationJobMessage {
  jobId: string;           // UUID
  portfolioId: string;     // UUID
  userId: string;          // UUID
  sourceContent: {         // Self-contained; no DB lookup needed by consumer
    hero: HeroSection;
    about: AboutSection;
    projects: ProjectItem[];
    // ... all sections
  };
  sourceRevision: number;  // portfolio.version at dispatch time
  requestedSections: SectionType[]; // which sections to generate
  dispatchedAt: string;    // ISO 8601
}
```

**Consumer Concurrency Model**:
- 1 message processed at a time per consumer instance
- Bedrock has per-account concurrency limits; sequential processing prevents throttling
- At max scale (6 tasks, each running a consumer), effective parallelism = 6 generation jobs
- Queue depth alarm at > 50 messages triggers investigation

### 5.2 S3 Cleanup Queue

```
Portfolio Delete -----> SQS Cleanup Queue -----> Cleanup Worker
(event emit)            |                        (batch S3 delete)
                        | Visibility: 600s
                        | Max receives: 5
                        | Retention: 4 days
                        +----> DLQ (alarm on depth > 0)
```

**Message Schema**:
```typescript
interface CleanupJobMessage {
  userId: string;
  portfolioId: string;
  s3Prefix: string;  // `portfolio-assets/{userId}/{portfolioId}/`
  requestedAt: string;
}
```

### 5.3 Event-Driven Integration Points

| Event | Transport | Consumer Action | Decoupling Benefit |
|---|---|---|---|
| `UserHandleChanged` | SNS -> SQS subscription (or internal event bus) | Update all user portfolio handles + re-publish views | Identity service changes do not block portfolio operations |
| `PortfolioDeleted` | In-process event -> SQS cleanup message | Async S3 object deletion | Delete response returns immediately (< 100ms) |
| `PortfolioPublished` | In-process event -> fire-and-forget | CloudFront invalidation with retry | Publish response returns without waiting for CDN propagation |
| `GenerationJobCompleted` | In-process domain event (`@OnEvent`) | Apply result or mark conflict | Same process boundary; no network hop; SQS consumer emits event |

---

## 6. Connection Scaling Model

### 6.1 Connection Budget Per Scale Level

| Tasks | DB Connections (per-task pool: 10) | Total | RDS Budget Impact |
|---|---|---|---|
| 2 (minimum) | 20 | 20 | Well within allocation |
| 3 (scaled) | 30 | 30 | Comfortable |
| 4 (scaled) | 40 | 40 | Monitor other module usage |
| 6 (maximum) | 60 | 60 | Near ceiling; validate with DBA |

### 6.2 Connection Pool Behavior Under Scale

```
Scale-out event (2 -> 3 tasks):
  t+0:   New task starts; pool initializes with min=2 connections
  t+5:   Health check passes; ALB routes traffic
  t+10:  Pool grows to ~5 connections under load
  t+30:  Pool stabilizes at 6-8 connections

Scale-in event (3 -> 2 tasks):
  t+0:   Task marked for draining
  t+30:  Deregistration delay expires; no new requests
  t+35:  In-flight queries complete
  t+40:  Pool connections closed gracefully (pool.end())
  t+45:  Task terminated; 10 connections returned to RDS budget
```

### 6.3 RDS Proxy Trigger (Future)

When total connections from all platform-api modules approach 80% of RDS `max_connections`:
- Deploy RDS Proxy between application and RDS
- Proxy multiplexes hundreds of application connections over fewer RDS connections
- Application connection string changes to proxy endpoint (no code change)
- CDK infrastructure change only; estimated lead time: 1 week

---

## 7. Load Balancer Configuration

### 7.1 ALB Target Group

```typescript
const targetGroup = new elbv2.ApplicationTargetGroup(this, 'PortfolioTG', {
  port: 3000,
  protocol: elbv2.ApplicationProtocol.HTTP,
  targetType: elbv2.TargetType.IP,
  vpc,
  healthCheck: {
    path: '/health/ready',
    interval: Duration.seconds(15),
    timeout: Duration.seconds(5),
    healthyThresholdCount: 2,
    unhealthyThresholdCount: 2,
    healthyHttpCodes: '200',
  },
  deregistrationDelay: Duration.seconds(30),
  stickiness: undefined, // NO sticky sessions; round-robin only
});
```

### 7.2 ALB Listener Rules

| Priority | Condition | Action |
|---|---|---|
| 1 | Path: `/health/*` | Forward to portfolio target group (health checks) |
| 2 | Header: `X-Origin-Verify` matches secret value | Forward to portfolio target group (CloudFront origin) |
| 3 | Default | Return 403 (block direct ALB access without origin header) |

---

## 8. Capacity Model (NFR-PERF-004)

### 8.1 Current Capacity (100 Sessions)

| Resource | Provisioned | Utilized (steady) | Headroom |
|---|---|---|---|
| ECS tasks | 2 | 2 | 0 (minimum; auto-scales on load) |
| CPU per task | 0.5 vCPU | ~0.2 vCPU (45%) | 55% |
| Memory per task | 1024 MB | ~400 MB | 60% |
| DB connections | 20 (2x10) | ~12 active | 40% |
| SQS throughput | Unlimited (standard queue) | ~1 msg/min | N/A |

### 8.2 Growth Path to 500 Sessions

| Resource | Current | 500-Session Estimate | Action Required |
|---|---|---|---|
| ECS tasks | 2 | 4-5 | Auto-scaling handles; no config change |
| CPU per task | 0.5 vCPU | 0.5 vCPU (more tasks, not bigger tasks) | None |
| DB connections | 20 | 50 (5x10) | Verify RDS max_connections budget; consider RDS Proxy |
| RDS instance | db.t4g.medium | db.t4g.large or add read replica | Instance upgrade or read replica for public reads |
| CDN capacity | CloudFront auto-scales | CloudFront auto-scales | None |
| SQS capacity | Standard queue auto-scales | Standard queue auto-scales | None |
