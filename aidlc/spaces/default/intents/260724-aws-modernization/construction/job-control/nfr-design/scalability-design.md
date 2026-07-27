# Scalability Design -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Scalability Requirements | `construction/job-control/nfr-requirements/scalability-requirements.md` |
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Performance Requirements | `construction/job-control/nfr-requirements/performance-requirements.md` |
| Domain Entities | `construction/job-control/functional-design/domain-entities.md` |

---

## 1. Horizontal Scaling Architecture

### 1.1 ECS Fargate Task Definition

```typescript
// CDK: ECS Task Definition for job-control
const taskDefinition = new ecs.FargateTaskDefinition(this, 'JobControlTask', {
  cpu: 512,           // 0.5 vCPU
  memoryLimitMiB: 1024, // 1 GB
  runtimePlatform: {
    cpuArchitecture: ecs.CpuArchitecture.ARM64,  // Graviton (cost + performance)
    operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
  },
  taskRole: jobControlTaskRole,
  executionRole: jobControlExecutionRole,
});

const container = taskDefinition.addContainer('app', {
  image: ecs.ContainerImage.fromEcrRepository(repo, imageTag),
  logging: ecs.LogDrivers.awsLogs({
    streamPrefix: 'job-control',
    logGroup: logGroup,
  }),
  healthCheck: {
    command: ['CMD-SHELL', 'curl -f http://localhost:3000/health/liveness || exit 1'],
    interval: Duration.seconds(10),
    timeout: Duration.seconds(5),
    retries: 3,
    startPeriod: Duration.seconds(30),
  },
  environment: {
    NODE_ENV: 'production',
    LOG_LEVEL: 'info',
    PORT: '3000',
  },
  secrets: {
    DB_CREDENTIALS: ecs.Secret.fromSecretsManager(dbSecret),
  },
  portMappings: [{ containerPort: 3000, protocol: ecs.Protocol.TCP }],
});
```

### 1.2 ECS Service Configuration

```typescript
const service = new ecs.FargateService(this, 'JobControlService', {
  cluster,
  taskDefinition,
  desiredCount: 2,         // Baseline for NFR-PERF-001 (100 sessions)
  minHealthyPercent: 50,   // Rolling deployment: at least 1 task during deploy
  maxHealthyPercent: 200,  // Allow doubling during deployment
  assignPublicIp: false,   // Private subnet only
  circuitBreaker: { rollback: true },  // Auto-rollback on deployment failure
  enableExecuteCommand: false,          // No exec in production
  healthCheckGracePeriod: Duration.seconds(60),
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
});

// ALB target group
const targetGroup = new elbv2.ApplicationTargetGroup(this, 'JobControlTG', {
  port: 3000,
  protocol: elbv2.ApplicationProtocol.HTTP,
  targets: [service],
  healthCheck: {
    path: '/health/readiness',
    interval: Duration.seconds(15),
    timeout: Duration.seconds(5),
    healthyThresholdCount: 2,
    unhealthyThresholdCount: 2,
  },
  deregistrationDelay: Duration.seconds(30),  // Graceful drain
});
```

### 1.3 Auto-Scaling Policies

```typescript
const scaling = service.autoScaleTaskCount({
  minCapacity: 2,
  maxCapacity: 6,
});

// Policy 1: CPU target tracking
scaling.scaleOnCpuUtilization('CpuScaling', {
  targetUtilizationPercent: 60,
  scaleInCooldown: Duration.seconds(300),
  scaleOutCooldown: Duration.seconds(120),
});

// Policy 2: Request count per target
scaling.scaleOnRequestCount('RequestScaling', {
  requestsPerTarget: 500, // per minute
  targetGroup,
  scaleInCooldown: Duration.seconds(300),
  scaleOutCooldown: Duration.seconds(120),
});

// Policy 3: Custom outbox depth step scaling
const outboxAlarm100 = new cloudwatch.Alarm(this, 'OutboxDepth100', {
  metric: outboxDepthMetric,
  threshold: 100,
  evaluationPeriods: 2,
  datapointsToAlarm: 2,
});

const outboxAlarm500 = new cloudwatch.Alarm(this, 'OutboxDepth500', {
  metric: outboxDepthMetric,
  threshold: 500,
  evaluationPeriods: 1,
  datapointsToAlarm: 1,
});

scaling.scaleOnMetric('OutboxScaling', {
  metric: outboxDepthMetric,
  scalingSteps: [
    { upper: 100, change: 0 },
    { lower: 100, upper: 500, change: +1 },
    { lower: 500, change: +2 },
  ],
  cooldown: Duration.seconds(60),
});
```

---

## 2. Scaling Triggers and Thresholds

| Trigger | Metric Source | Scale-Out Threshold | Scale-In Threshold | Cooldown (Out/In) |
|---|---|---|---|---|
| CPU utilization | ECS CPUUtilization | > 60% avg for 3 min | < 30% avg for 10 min | 120s / 300s |
| Request count | ALB RequestCountPerTarget | > 500 req/min/target for 2 min | < 150 req/min/target for 10 min | 120s / 300s |
| Outbox queue depth | Custom CloudWatch metric | > 100 entries for 2 min | < 10 entries for 10 min | 60s / 300s |
| Connection pool saturation | Custom metric: pool_waiting | > 5 waiting for 1 min | < 1 waiting for 5 min | 120s / 300s |

**Custom Metric Emission:**

```typescript
// src/observability/metrics.service.ts
@Injectable()
export class MetricsService {
  private readonly cloudwatch = new CloudWatchClient({});

  @Cron('*/15 * * * * *') // Every 15 seconds
  async emitCustomMetrics() {
    const poolStats = this.pool.getStats();
    const outboxDepth = await this.outboxRepo.getPendingCount();

    await this.cloudwatch.send(new PutMetricDataCommand({
      Namespace: 'JobControl',
      MetricData: [
        {
          MetricName: 'OutboxQueueDepth',
          Value: outboxDepth,
          Unit: 'Count',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }],
        },
        {
          MetricName: 'PoolWaitingCount',
          Value: poolStats.waiting,
          Unit: 'Count',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }],
        },
      ],
    }));
  }
}
```

---

## 3. Stateless Design Confirmation

### 3.1 State Externalization Proof

| State Category | Storage Location | Coordination Mechanism | No In-Process State |
|---|---|---|---|
| Job lifecycle (async_job) | PostgreSQL | CAS (version column) | Each request reads from DB; no in-memory job map |
| Outbox pending items | PostgreSQL (job_outbox) | Row-level lock (locked_until, locked_by) | Multiple relay instances coordinate via DB locks |
| Configuration | SSM Parameter Store (read at startup) | Immutable for task lifetime | All tasks read identical config at start |
| Secrets | Secrets Manager (read at startup) | Rotation via Lambda | Cached in task memory; re-fetched on auth error |
| Auth state | Stateless JWT (no sessions) | N/A -- token is self-contained | No session store |

### 3.2 Multi-Instance Relay Coordination

```sql
-- Outbox relay uses SKIP LOCKED to prevent contention between tasks
SELECT * FROM job_outbox
WHERE (locked_until IS NULL OR locked_until < NOW())
ORDER BY priority_weight DESC, created_at ASC
LIMIT 50
FOR UPDATE SKIP LOCKED;

-- Each task locks entries for 30s with its task ID
UPDATE job_outbox
SET locked_until = NOW() + INTERVAL '30 seconds',
    locked_by = :taskId
WHERE outbox_id = ANY(:selectedIds);
```

Multiple ECS tasks running the outbox relay concurrently will each claim a disjoint set of outbox entries. No leader election required. No duplicate SQS delivery.

### 3.3 Request Routing Independence

- ALB distributes via round-robin (no sticky sessions)
- Any task can serve any tenant/job request (tenant_id scoping is query-based)
- No in-memory cache of job state; every read goes to DB via connection pool
- WebSocket/long-polling not used (clients poll status via GET)

### 3.4 Graceful Shutdown Sequence

```typescript
// src/main.ts
async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Enable graceful shutdown hooks
  app.enableShutdownHooks();

  await app.listen(3000);
}

// src/app.module.ts
@Module({})
export class AppModule implements OnApplicationShutdown {
  constructor(
    private readonly pool: Pool,
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {}

  async onApplicationShutdown(signal: string) {
    // 1. Stop accepting new requests (handled by NestJS shutdown hook)
    // 2. Cancel all scheduled tasks (stop reconcilers)
    this.schedulerRegistry.getCronJobs().forEach((job) => job.stop());

    // 3. Wait for in-flight requests (30s drain via ALB deregistration)
    // 4. Close DB pool
    await this.pool.end();

    // 5. Log shutdown complete
    this.logger.log(`Shutdown complete (signal: ${signal})`);
  }
}
```

---

## 4. Data Partitioning Strategy

### 4.1 Table-Level Strategy

| Table | Current Strategy | Growth Trigger | Future Strategy |
|---|---|---|---|
| async_job | No partition (< 1M rows/year) | 5M rows (monitor via pg_stat_user_tables) | Range partition by created_at (monthly) |
| job_event_log | Range partition by occurred_at (monthly) from day one | N/A -- partitioned from start | Drop partitions older than 365 days |
| job_outbox | No partition (ephemeral, < 100 rows typical) | N/A | N/A |
| job_dlq_record | No partition (< 1000 rows expected) | N/A | N/A |

### 4.2 job_event_log Partition Implementation

```sql
-- Partitioned table (created at deployment)
CREATE TABLE job_event_log (
  event_id        UUID            NOT NULL DEFAULT gen_random_uuid(),
  job_id          UUID            NOT NULL,
  event_type      VARCHAR(48)     NOT NULL,
  from_status     VARCHAR(24),
  to_status       VARCHAR(24),
  actor           VARCHAR(255)    NOT NULL,
  actor_type      VARCHAR(16)     NOT NULL,
  correlation_id  VARCHAR(128)    NOT NULL,
  detail          JSONB,
  occurred_at     TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  CONSTRAINT pk_job_event_log PRIMARY KEY (event_id, occurred_at)
) PARTITION BY RANGE (occurred_at);

-- Monthly partitions created via pg_partman or scheduled CDK Lambda
CREATE TABLE job_event_log_2026_07
  PARTITION OF job_event_log
  FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');

CREATE TABLE job_event_log_2026_08
  PARTITION OF job_event_log
  FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
-- ... auto-created monthly
```

### 4.3 Retention Automation

```typescript
// Scheduled Lambda (weekly) or in-process cron (daily)
// Archive: Export partitions > 90 days to S3 (Parquet)
// Drop: Remove partitions > 365 days

// async_job terminal record cleanup (90-day TTL)
@Cron('0 3 * * *') // Daily at 3 AM
async archiveTerminalJobs() {
  const cutoff = subDays(new Date(), 90);
  // Export to S3 (Parquet via pg_dump or COPY)
  // DELETE WHERE status IN ('COMPLETED','FAILED','QUEUE_FAILED','CANCELLED')
  //   AND finished_at < cutoff
}
```

### 4.4 Tenant Data Distribution

- Current: < 100 tenants; no hot-partition risk
- Index `idx_async_job_tenant_status` provides efficient per-tenant access
- WHERE clause isolation (not physical partition) -- simpler operations
- Future trigger: > 10,000 tenants -> evaluate hash partition on tenant_id

---

## 5. Queue-Based Decoupling Design

### 5.1 Queue Topology

```
job-control (Producer)
  |
  +-- Outbox Relay
       |
       +---> [job-queue-url-import.fifo]      --> URL Import Workers
       |       DLQ: [job-queue-url-import-dlq.fifo]
       |
       +---> [job-queue-resume-normalize.fifo] --> Resume Workers  
       |       DLQ: [job-queue-resume-normalize-dlq.fifo]
       |
       +---> [job-queue-ai-generation.fifo]    --> AI Generation Workers
               DLQ: [job-queue-ai-generation-dlq.fifo]
               (shared: GENERATE_TARGET_RESUME, GENERATE_PORTFOLIO,
                GENERATE_SHOWCASE, INTERVIEW_REPORT)
```

### 5.2 Queue Configuration (CDK)

```typescript
// Per-queue configuration
const queueConfigs = [
  {
    name: 'url-import',
    visibilityTimeout: Duration.seconds(120),  // Matches lease duration
    messageRetentionPeriod: Duration.days(4),
    maxReceiveCount: 3,
  },
  {
    name: 'resume-normalize',
    visibilityTimeout: Duration.seconds(180),
    messageRetentionPeriod: Duration.days(4),
    maxReceiveCount: 3,
  },
  {
    name: 'ai-generation',
    visibilityTimeout: Duration.seconds(300),
    messageRetentionPeriod: Duration.days(4),
    maxReceiveCount: 3,
  },
];

for (const config of queueConfigs) {
  const dlq = new sqs.Queue(this, `${config.name}-dlq`, {
    fifo: true,
    queueName: `job-queue-${config.name}-dlq.fifo`,
    messageRetentionPeriod: Duration.days(14), // Longer retention for operator resolution
  });

  const mainQueue = new sqs.Queue(this, `${config.name}-queue`, {
    fifo: true,
    queueName: `job-queue-${config.name}.fifo`,
    visibilityTimeout: config.visibilityTimeout,
    messageRetentionPeriod: config.messageRetentionPeriod,
    contentBasedDeduplication: false, // Explicit dedup ID = jobId
    deadLetterQueue: {
      queue: dlq,
      maxReceiveCount: config.maxReceiveCount,
    },
  });

  // Restrict SendMessage to job-control task role only
  mainQueue.addToResourcePolicy(new iam.PolicyStatement({
    effect: iam.Effect.DENY,
    principals: [new iam.AnyPrincipal()],
    actions: ['sqs:SendMessage'],
    conditions: {
      ArnNotEquals: {
        'aws:PrincipalArn': jobControlTaskRole.roleArn,
      },
    },
  }));
}
```

### 5.3 Backpressure Design

```
Backpressure Signal Flow:

  SQS Queue Depth
       |
       v (CloudWatch metric: ApproximateNumberOfMessagesVisible)
       |
  [> 1000 messages] ----> Alert: Investigate consumer health
       |
  Outbox Queue Depth (PostgreSQL)
       |
       v (Custom metric: pending_outbox_entries)
       |
  [> 100 entries, 2 min] ----> ECS Scale-Out (+1 task)
  [> 500 entries, 1 min] ----> ECS Scale-Out (+2 tasks) + Page on-call
       |
  Per-Tenant Rate Limit (API Gateway / ALB)
       |
       v
  [> 100 RPS per tenant] ----> 429 Too Many Requests
```

### 5.4 Queue Capacity at Scale

| Scale Point | Total Job Rate | Queue Throughput Needed | SQS FIFO Capacity | Headroom |
|---|---|---|---|---|
| 100 sessions (current) | ~50 msg/s peak | 50 msg/s across 3 queues | 300 msg/s per queue (no batch) | 6x |
| 500 sessions (NFR-PERF-004) | ~250 msg/s peak | 250 msg/s across 3 queues | 3000 msg/s per queue (with batch) | 12x with batching |

**Scaling trigger:** When ApproximateNumberOfMessagesVisible > 500 sustained on any queue, enable SendMessageBatch (10 messages per batch) in the outbox relay to increase throughput from 300 to 3000 msg/s.

---

## 6. Database Connection Scaling Plan

### 6.1 Connection Math

| Task Count | Total Pool Capacity | RDS db.t4g.medium Max | Status |
|---|---|---|---|
| 2 (baseline) | 40 connections | ~90 | Safe (44% utilization) |
| 3 | 60 connections | ~90 | Safe (67% utilization) |
| 4 | 80 connections | ~90 | Warning (89% utilization) |
| 5-6 (max scale) | 100-120 connections | ~90 | EXCEEDS LIMIT |

### 6.2 Mitigation: RDS Proxy

```typescript
// CDK: RDS Proxy (deployed when task count > 3 sustained)
const proxy = new rds.DatabaseProxy(this, 'JobControlProxy', {
  proxyTarget: rds.ProxyTarget.fromInstance(dbInstance),
  secrets: [dbSecret],
  vpc,
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
  requireTLS: true,
  maxConnectionsPercent: 90,   // Use up to 90% of RDS max
  maxIdleConnectionsPercent: 50,
  borrowTimeout: Duration.seconds(5),
  iamAuth: false, // Password auth via Secrets Manager
});
```

**RDS Proxy benefits at scale:**
- Connection multiplexing: 120 app connections -> 50-60 actual RDS connections
- Connection reuse: reduces connection churn during scale-out/in
- Graceful failover: proxy handles RDS failover transparent to application
- Latency: < 2ms additional per query (measured requirement)

### 6.3 Alternative: Reduce Per-Task Pool

If RDS Proxy not yet deployed and task count temporarily exceeds 3:

```typescript
// Dynamic pool sizing based on task count (read from ECS metadata)
const maxPoolSize = taskCount > 3 ? 15 : 20;
// At 6 tasks with max=15: 90 total = exactly at RDS limit
```
