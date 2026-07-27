# Scalability Design — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/nfr-requirements/scalability-requirements.md` (ECS auto-scaling, stateless design, data partitioning, queue-based decoupling)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (ECS Fargate, SQS Standard, DynamoDB on-demand)
- Consumes: `construction/ai-jobs/nfr-requirements/performance-requirements.md` (concurrency model, throughput targets)
- Consumes: `construction/ai-jobs/functional-design/domain-entities.md` (WorkerConfig, concurrency weights)

---

## 1. Horizontal Scaling Architecture

### 1.1 ECS Task Definition

```typescript
// infra/constructs/ai-job-worker-service.ts (CDK)
const taskDefinition = new ecs.FargateTaskDefinition(this, 'AiJobWorkerTask', {
  cpu: 1024,          // 1 vCPU
  memoryLimitMiB: 2048, // 2 GB
  runtimePlatform: {
    cpuArchitecture: ecs.CpuArchitecture.ARM64,  // Cost-efficient; Graviton3
    operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
  },
  taskRole: aiJobWorkerTaskRole,
  executionRole: ecsExecutionRole,
});

const container = taskDefinition.addContainer('worker', {
  image: ecs.ContainerImage.fromEcrRepository(repository, imageTag),
  logging: ecs.LogDrivers.awsLogs({
    streamPrefix: 'ai-job-worker',
    logGroup: logGroup,
  }),
  healthCheck: {
    command: ['CMD', 'node', 'healthcheck.mjs'],
    interval: Duration.seconds(30),
    timeout: Duration.seconds(5),
    retries: 3,
    startPeriod: Duration.seconds(60),
  },
  environment: {
    SQS_QUEUE_URL: queue.queueUrl,
    SQS_DLQ_URL: dlq.queueUrl,
    JOB_EXECUTION_PORT_BASE_URL: u2InternalAlb.loadBalancerDnsName,
    BEDROCK_MODEL_ID: 'anthropic.claude-sonnet-4-20250514',
    BEDROCK_REGION: Aws.REGION,
    CHECKPOINT_TABLE_NAME: checkpointTable.tableName,
    SNAPSHOT_BUCKET: snapshotBucket.bucketName,
    REPORT_BUCKET: reportBucket.bucketName,
    CONCURRENCY_LIMIT: '5',
    GRACEFUL_SHUTDOWN_TIMEOUT_S: '60',
    LOG_LEVEL: 'INFO',
  },
  stopTimeout: Duration.seconds(60), // Match graceful shutdown
});

// ADOT sidecar for tracing
taskDefinition.addContainer('adot-collector', {
  image: ecs.ContainerImage.fromRegistry('amazon/aws-otel-collector:latest'),
  cpu: 256,
  memoryLimitMiB: 256,
  essential: false,
  logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'adot', logGroup }),
});

const service = new ecs.FargateService(this, 'AiJobWorkerService', {
  cluster,
  taskDefinition,
  desiredCount: 2,                 // Minimum for availability
  minHealthyPercent: 100,          // Zero-downtime deploy
  maxHealthyPercent: 200,          // Allow double during rolling update
  circuitBreaker: { rollback: true }, // Auto-rollback on deploy failure
  capacityProviderStrategies: [{
    capacityProvider: 'FARGATE',
    weight: 1,
  }],
  vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
  securityGroups: [workerSecurityGroup],
  enableExecuteCommand: false,      // No SSH/exec in production
  propagateTags: ecs.PropagatedTagSource.SERVICE,
});
```

### 1.2 Auto-Scaling Policy Configuration

```typescript
// infra/constructs/ai-job-worker-scaling.ts
const scaling = service.autoScaleTaskCount({
  minCapacity: 2,
  maxCapacity: 10,
});

// Primary: Target tracking on messages-per-task
scaling.scaleOnMetric('SqsBacklogPerTask', {
  metric: new cloudwatch.MathExpression({
    expression: 'visible / tasks',
    usingMetrics: {
      visible: queue.metricApproximateNumberOfMessagesVisible(),
      tasks: service.metricCpuUtilization().with({ statistic: 'SampleCount' }),
    },
    period: Duration.minutes(1),
  }),
  scalingSteps: [
    { lower: 0, upper: 10, change: 0 },   // Healthy: no change
    { lower: 10, upper: 25, change: +1 },  // Light backlog
    { lower: 25, upper: 50, change: +2 },  // Moderate backlog
    { lower: 50, change: +3 },             // Heavy backlog
  ],
  cooldown: Duration.seconds(60),
  evaluationPeriods: 2,
});

// Secondary: Message age alarm (fast response to aging)
scaling.scaleOnMetric('SqsMessageAge', {
  metric: queue.metricApproximateAgeOfOldestMessage({
    period: Duration.minutes(1),
    statistic: 'Maximum',
  }),
  scalingSteps: [
    { lower: 0, upper: 60, change: 0 },     // Normal
    { lower: 60, upper: 120, change: +1 },   // Warning
    { lower: 120, upper: 240, change: +2 },  // Urgent
    { lower: 240, change: +4 },              // Critical: scale fast
  ],
  cooldown: Duration.seconds(60),
  evaluationPeriods: 2,
});

// Scale-in: conservative
scaling.scaleOnMetric('ScaleIn', {
  metric: queue.metricApproximateNumberOfMessagesVisible({
    period: Duration.minutes(1),
    statistic: 'Average',
  }),
  scalingSteps: [
    { upper: 10, change: -1 },  // Low queue: remove one task
  ],
  cooldown: Duration.seconds(300),
  evaluationPeriods: 5,         // 5 minutes of low queue before scale-in
});
```

### 1.3 Scaling Behavior Diagram

```
Tasks  Messages  Age     Action
  2      < 10    < 30s   Steady state (no action)
  2      10-25   30-60s  Scale to 3 (+1)
  2      25-50   60-120s Scale to 4 (+2)
  2      > 50    > 120s  Scale to 5 (+3)
  ...    ...     ...     Continue stepping up
  10     any     any     MAX — alert operator if still backed up
  any    < 10    < 10s   Scale in -1 (after 5 min cooldown)
  2      < 10    < 10s   MIN — no further scale-in
```

---

## 2. Stateless Design Confirmation

### 2.1 Statelessness Verification Matrix

| State Category | Location | Survives Task Kill? | Survives Deploy? |
|---|---|---|---|
| Job progress | U2 (PostgreSQL) via JobExecutionPort | Yes | Yes |
| LangGraph checkpoints | DynamoDB (external) | Yes | Yes |
| Job results | U2 (PostgreSQL) via complete() | Yes | Yes |
| Report artifacts | S3 (external) | Yes | Yes |
| In-flight message | SQS (visibility timeout) | Yes (redelivered) | Yes (redelivered) |
| Worker identity | Derived from ECS metadata at boot | Recreated on new task | Recreated |
| Connection pool | In-process (Node.js Agent) | Lost (acceptable) | Lost (acceptable) |
| Semaphore state | In-process | Lost; messages redeliver | Lost; messages redeliver |
| Configuration | Environment variables (immutable per deploy) | Recreated from task def | Updated via new task def |

### 2.2 No Server-Side Session

ai-jobs has zero concept of sessions:
- No HTTP listener = no HTTP sessions
- SQS messages are stateless commands; each stands alone
- No inter-message state (each job_id is independent)
- No task affinity (SQS distributes freely to any consumer)

### 2.3 No In-Process Cache

The only process-local state that matters:
- AWS SDK connection pool (recreated transparently)
- OpenTelemetry span buffers (flushed by ADOT sidecar; loss is acceptable)
- Pino log buffers (flushed on SIGTERM; loss of last few entries is acceptable)

None of these represent business state. Task kill = zero data loss.

### 2.4 Task Replacement Procedure

```
Task killed (SIGKILL or AZ failure)
  │
  ├─ ECS detects unhealthy (health check fails within 90s)
  │
  ├─ ECS launches replacement task in healthy AZ
  │   └─ New task starts in < 10s (container pull cached; node boot ~3s)
  │
  ├─ In-flight messages (on killed task):
  │   ├─ SQS visibility timeout expires (300s)
  │   ├─ Messages become visible again
  │   └─ Any consumer (including replacement) picks them up
  │
  ├─ LangGraph jobs on killed task:
  │   ├─ Last checkpoint preserved in DynamoDB
  │   ├─ On redelivery: claim() succeeds (lease expired)
  │   └─ LangGraph resumes from checkpoint (no repeated Bedrock calls)
  │
  └─ Net effect: messages delayed by up to 300s; zero permanent loss
```

---

## 3. Data Partitioning Strategy

### 3.1 DynamoDB Partition Key Design

```
Table: ai_jobs_langgraph_checkpoints
  PK: thread_id = "{graph_name}:{job_id}"
       └── graph_name: "report" or "portfolio" (2 values)
       └── job_id: UUID v4 (uniformly random)

Partition distribution:
  - UUID v4 provides 128 bits of randomness in the suffix
  - DynamoDB hashes PK to determine physical partition
  - Even distribution guaranteed by UUID randomness
  - No hot partition risk at 100 jobs/min (3000+ WCU per partition capacity)
```

**Capacity at target load**:
- 100 jobs/min; ~40% use LangGraph (portfolio + report)
- 40 jobs/min x 5 checkpoints avg = 200 writes/min = ~3.3 WCU
- DynamoDB on-demand burst: 4,000 WCU initial; adapts within 30 min
- Conclusion: no partition pressure whatsoever at current scale

### 3.2 SQS Message Distribution

| Aspect | Design | Justification |
|---|---|---|
| Queue type | Standard (not FIFO) | Order irrelevant; each job independent |
| Queue count | 1 (single queue for all job types) | 100 jobs/min is trivial for SQS Standard (3000 msg/sec capacity) |
| Consumer distribution | All tasks poll same queue | SQS distributes messages across consumers automatically |
| No partitioning by job type | Handler dispatch happens in-process after receipt | Simplicity; avoids managing 5 queues |
| Message size | < 256 KB (SQS limit); typical 2-5 KB | Well within limits; no extended client needed |

### 3.3 S3 Object Key Strategy

```
Snapshot bucket:
  snapshots/{job_id}/{timestamp}.json
  └── UUID job_id prefix ensures S3 partitions distribute evenly
  └── Supports 5,500 GET/s per prefix

Report bucket:
  reports/{job_type}/{job_id}/{timestamp}.json
  └── job_type prefix for organizational grouping (5 prefixes)
  └── UUID within prefix ensures distribution
  └── Supports 3,500 PUT/s per prefix
  └── At 100 jobs/min: ~1.7 PUT/s — negligible
```

### 3.4 Scaling Boundaries

| Resource | Current Capacity | Scale Limit | When to Rearchitect |
|---|---|---|---|
| ECS tasks | 2-10 | 10 (configured max) | > 500 jobs/min sustained |
| SQS throughput | Near-unlimited (Standard) | 120,000 in-flight messages | Never at current design |
| DynamoDB WCU | On-demand (auto-scales) | Burst 4,000 → adapts | Never at current design |
| Bedrock TPS | ~10 TPS on-demand per model | Regional limit | > 10 concurrent Bedrock calls |
| S3 request rate | 5,500 GET + 3,500 PUT per prefix | Per-prefix limit | Never at current design |

---

## 4. Queue-Based Decoupling Design

### 4.1 Producer-Consumer Decoupling

```
┌──────────────────────┐         ┌─────────────────┐         ┌───────────────────┐
│  U2 (job-control)    │         │  SQS Queue      │         │  ai-jobs (U5)     │
│                      │         │  ai-jobs-queue   │         │                   │
│  - Accepts job       │ Publish │                  │  Poll   │  - SQS Consumer   │
│    submission        │────────>│  Visibility: 300s│<────────│  - Handlers       │
│  - Validates input   │         │  Retention: 14d  │         │  - Bedrock calls  │
│  - Creates snapshot  │         │  SSE: enabled    │         │  - Result delivery│
│  - Publishes command │         │  Long-poll: 20s  │         │                   │
│                      │         │  Batch: 5 msgs   │         │                   │
└──────────────────────┘         └────────┬────────┘         └───────────────────┘
                                          │
                                          │ maxReceiveCount exceeded
                                          v
                                 ┌─────────────────┐
                                 │  SQS DLQ        │
                                 │  ai-jobs-dlq    │
                                 │                 │
                                 │  Retention: 14d │
                                 │  Consumer: U2   │
                                 │  (reconciliation)│
                                 └─────────────────┘
```

### 4.2 Temporal Decoupling Benefits

| Scenario | Without Queue | With SQS Queue |
|---|---|---|
| ai-jobs down for 5 min | Job submissions fail | Messages accumulate; processed on recovery |
| ai-jobs slow (Bedrock throttled) | U2 request timeouts | Messages age in queue; auto-scaling adds capacity |
| Submission burst (1000 in 30s) | ai-jobs overwhelmed | Queue absorbs burst; ai-jobs processes at own pace |
| ai-jobs deployment | Brief downtime | Zero downtime; messages held in queue |
| U2 deployment | Producer briefly unavailable | Consumer continues processing existing messages |

### 4.3 Queue Configuration (IaC)

```typescript
// infra/constructs/ai-jobs-queue.ts
const dlq = new sqs.Queue(this, 'AiJobsDlq', {
  queueName: 'ai-jobs-dlq',
  retentionPeriod: Duration.days(14),
  encryption: sqs.QueueEncryption.SQS_MANAGED,
});

const queue = new sqs.Queue(this, 'AiJobsQueue', {
  queueName: 'ai-jobs-queue',
  visibilityTimeout: Duration.seconds(300),
  retentionPeriod: Duration.days(14),
  receiveMessageWaitTime: Duration.seconds(20),
  encryption: sqs.QueueEncryption.SQS_MANAGED,
  deadLetterQueue: {
    queue: dlq,
    maxReceiveCount: 3,
  },
});

// Access control: only U2's role can send
queue.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'AllowU2Send',
  effect: iam.Effect.ALLOW,
  principals: [new iam.ArnPrincipal(u2TaskRoleArn)],
  actions: ['sqs:SendMessage'],
  resources: [queue.queueArn],
}));

queue.addToResourcePolicy(new iam.PolicyStatement({
  sid: 'DenyOtherSend',
  effect: iam.Effect.DENY,
  principals: [new iam.AnyPrincipal()],
  actions: ['sqs:SendMessage'],
  resources: [queue.queueArn],
  conditions: {
    ArnNotEquals: { 'aws:PrincipalArn': u2TaskRoleArn },
  },
}));
```

### 4.4 Failure Isolation Matrix

| Failure | Impact on U2 | Impact on ai-jobs | Recovery |
|---|---|---|---|
| ai-jobs crash (all tasks) | None (queue buffers) | Messages age; DLQ timer runs | ECS auto-replaces; backlog drains |
| U2 down | No new messages published | Existing messages still processed | Backlog clears; new messages resume when U2 recovers |
| SQS regional outage | U2 cannot publish; ai-jobs cannot consume | Both stopped | AWS recovery (SQS 99.9% SLA) |
| DynamoDB throttle | None | Checkpoints degrade; jobs still complete | Auto-resolves within 30 min |
| Bedrock outage | None | AI jobs fail; accumulate for retry | Jobs retry via SQS; DLQ after max attempts |

---

## 5. Capacity Planning Triggers

### 5.1 Growth Thresholds

| Load Level | Jobs/Min | Tasks Needed | Bedrock TPS | Action Required |
|---|---|---|---|---|
| Current (100 sessions) | 100 | 2-4 | ~2 | None |
| 2x (200 sessions) | 200 | 4-6 | ~4 | None |
| 5x (500 sessions) | 500 | 10 (max) | ~10 | Evaluate Bedrock provisioned throughput |
| 10x (1000 sessions) | 1000 | 10+ (limit hit) | ~20 | Increase ECS max; Bedrock provisioned; possible multi-queue |

### 5.2 Scaling Alarm Configuration

```typescript
// infra/constructs/ai-jobs-alarms.ts
new cloudwatch.Alarm(this, 'QueueDepthHigh', {
  metric: queue.metricApproximateNumberOfMessagesVisible({
    period: Duration.minutes(1),
    statistic: 'Average',
  }),
  threshold: 500,
  evaluationPeriods: 3,
  comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
  alarmDescription: 'Queue depth high at max scale; may need capacity increase',
  actionsEnabled: true,
  alarmActions: [operatorTopic],
});

new cloudwatch.Alarm(this, 'DlqNotEmpty', {
  metric: dlq.metricApproximateNumberOfMessagesVisible(),
  threshold: 0,
  evaluationPeriods: 1,
  comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
  alarmDescription: 'DLQ has messages; investigate failed jobs',
  actionsEnabled: true,
  alarmActions: [operatorTopic],
});
```
