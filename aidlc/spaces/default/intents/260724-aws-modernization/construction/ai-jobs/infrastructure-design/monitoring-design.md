# Monitoring Design — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/nfr-design/performance-design.md` (latency histograms, metrics)
- Consumes: `construction/ai-jobs/nfr-design/reliability-design.md` (circuit breaker states, health checks)
- Consumes: `construction/ai-jobs/nfr-design/security-design.md` (audit events, PII containment)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md` (ADOT, pino, OpenTelemetry)
- Consumes: `inception/application-design/services.md` (S4 SLI: queue depth/age, job duration, retry/DLQ)

---

## 1. CloudWatch Metrics — Custom Namespace

### 1.1 Namespace and Dimensions

| Attribute | Value |
|---|---|
| Namespace | `AWSDebut/AiJobs` |
| Common dimensions | `ServiceName=ai-job-worker`, `Environment=shared` |
| Per-metric dimensions | `JobType`, `Outcome`, `ModelId`, `CircuitName`, `ErrorCode` |
| Resolution | Standard (60 seconds) unless noted |

### 1.2 Job Processing Metrics

| Metric Name | Type | Unit | Dimensions | Description |
|---|---|---|---|---|
| `JobsReceived` | Counter | Count | JobType | Messages received from SQS |
| `JobsProcessed` | Counter | Count | JobType, Outcome (success/failure) | Jobs that reached terminal state |
| `JobsFailed` | Counter | Count | JobType, ErrorCode, Retryable (true/false) | Jobs that failed with error classification |
| `JobsDeadLettered` | Counter | Count | JobType, LastErrorCode | Messages sent to DLQ |
| `JobProcessingDuration` | Histogram | Milliseconds | JobType, Outcome | Total time from receive to ack/nack |
| `InternalOverheadDuration` | Histogram | Milliseconds | JobType | Processing time excluding Bedrock and external fetch |
| `JobsInFlight` | Gauge | Count | — | Current number of handlers active |
| `SemaphoreUtilization` | Gauge | Percent | — | `(used_slots / total_slots) * 100` |

### 1.3 Bedrock Metrics

| Metric Name | Type | Unit | Dimensions | Description |
|---|---|---|---|---|
| `BedrockInvocations` | Counter | Count | ModelId, JobType | Total Bedrock API calls |
| `BedrockLatency` | Histogram | Milliseconds | ModelId, JobType | Per-invocation latency |
| `BedrockInputTokens` | Counter | Count | ModelId, JobType | Input tokens consumed |
| `BedrockOutputTokens` | Counter | Count | ModelId, JobType | Output tokens generated |
| `BedrockThrottles` | Counter | Count | ModelId | ThrottlingException occurrences |
| `BedrockRepairAttempts` | Counter | Count | ModelId, JobType | Output validation repair re-invocations |
| `BedrockRepairSuccess` | Counter | Count | ModelId, JobType | Successful repairs |

### 1.4 SQS Consumer Metrics

| Metric Name | Type | Unit | Dimensions | Description |
|---|---|---|---|---|
| `SqsPollLatency` | Histogram | Milliseconds | — | Time per ReceiveMessage call (includes wait) |
| `SqsMessagesPerPoll` | Histogram | Count | — | Messages returned per poll |
| `SqsMessageAge` | Histogram | Seconds | JobType | `SentTimestamp` to receive time |
| `SqsVisibilityExtensions` | Counter | Count | — | Visibility timeout extensions during graceful shutdown |

### 1.5 Dependency Health Metrics

| Metric Name | Type | Unit | Dimensions | Description |
|---|---|---|---|---|
| `CircuitBreakerState` | Gauge | None (0/1/2) | CircuitName | 0=CLOSED, 1=HALF_OPEN, 2=OPEN |
| `DependencyLatency` | Histogram | Milliseconds | Dependency (u2/dynamodb/s3/bedrock) | Per-call latency to each dependency |
| `DependencyErrors` | Counter | Count | Dependency, ErrorType | Errors by dependency and type |
| `ConnectionPoolActive` | Gauge | Count | — | Active HTTPS connections |
| `ConnectionPoolWaiting` | Gauge | Count | — | Requests waiting for pool slot |
| `ConnectionReuseRate` | Gauge | Percent | — | Connection reuse percentage |

### 1.6 Process Health Metrics

| Metric Name | Type | Unit | Dimensions | Description |
|---|---|---|---|---|
| `EventLoopLagP95` | Gauge | Milliseconds | — | Event loop delay P95 (10s window) |
| `HeapUsedMB` | Gauge | Megabytes | — | V8 heap used |
| `RssMemoryMB` | Gauge | Megabytes | — | Resident set size |
| `ExternalMemoryMB` | Gauge | Megabytes | — | External memory (buffers) |

---

## 2. CloudWatch Alarms

### 2.1 SLO Breach Alarms (Critical — Page Operator)

| Alarm Name | Metric | Condition | Evaluation | Action |
|---|---|---|---|---|
| `AiJobs-DLQ-NotEmpty` | SQS DLQ `ApproximateNumberOfMessagesVisible` | > 0 | 1 period (1 min) | SNS → operator |
| `AiJobs-ErrorRate-High` | `JobsFailed / (JobsProcessed + JobsFailed)` | > 10% | 3 consecutive 5-min periods | SNS → operator |
| `AiJobs-QueueAge-Critical` | SQS `ApproximateAgeOfOldestMessage` | > 600 seconds (10 min) | 2 consecutive 1-min periods | SNS → operator |
| `AiJobs-QueueDepth-AtMaxScale` | SQS `ApproximateNumberOfMessagesVisible` | > 500 with tasks = 10 | 3 consecutive 1-min periods | SNS → operator |
| `AiJobs-AllCircuitsOpen` | `CircuitBreakerState` sum across all circuits | All circuits at 2 | 1 period (1 min) | SNS → operator |

### 2.2 Performance Degradation Alarms (Warning)

| Alarm Name | Metric | Condition | Evaluation | Action |
|---|---|---|---|---|
| `AiJobs-JobDuration-P95-High` | `JobProcessingDuration` P95 | > 2x target (varies by JobType) | 2 consecutive 5-min periods | SNS → warning topic |
| `AiJobs-BedrockLatency-P95-High` | `BedrockLatency` P95 | > 30 seconds (Sonnet), > 10 seconds (Haiku) | 3 consecutive 5-min periods | SNS → warning topic |
| `AiJobs-InternalOverhead-High` | `InternalOverheadDuration` P95 | > 1000 ms | 2 consecutive 5-min periods | SNS → warning topic |
| `AiJobs-BedrockThrottle-Rate` | `BedrockThrottles / BedrockInvocations` | > 10% | 3 consecutive 5-min periods | SNS → warning topic |
| `AiJobs-EventLoopLag-High` | `EventLoopLagP95` | > 200 ms | 3 consecutive 1-min periods | SNS → warning topic |
| `AiJobs-MemoryPressure` | `RssMemoryMB` | > 1800 MB (90% of 2 GB) | 2 consecutive 1-min periods | SNS → warning topic |

### 2.3 Circuit Breaker Alarms (Informational)

| Alarm Name | Metric | Condition | Evaluation | Action |
|---|---|---|---|---|
| `AiJobs-CB-U2-Open` | `CircuitBreakerState{CircuitName=u2}` | = 2 (OPEN) | 1 period | SNS → info topic |
| `AiJobs-CB-BedrockHaiku-Open` | `CircuitBreakerState{CircuitName=bedrock-haiku}` | = 2 (OPEN) | 1 period | SNS → info topic |
| `AiJobs-CB-BedrockSonnet-Open` | `CircuitBreakerState{CircuitName=bedrock-sonnet}` | = 2 (OPEN) | 1 period | SNS → info topic |
| `AiJobs-CB-DynamoDB-Open` | `CircuitBreakerState{CircuitName=dynamodb}` | = 2 (OPEN) | 1 period | SNS → info topic |

### 2.4 Scaling Alarms (Auto-Scaling Triggers)

| Alarm Name | Metric | Condition | Action |
|---|---|---|---|
| `AiJobs-ScaleOut-QueueDepth` | Backlog per task (math expression) | See scaling steps in deployment-architecture.md | ECS Application Auto Scaling |
| `AiJobs-ScaleOut-MessageAge` | `ApproximateAgeOfOldestMessage` | See scaling steps | ECS Application Auto Scaling |
| `AiJobs-ScaleIn-LowQueue` | `ApproximateNumberOfMessagesVisible` average | < 10 for 5 min | ECS Application Auto Scaling |

---

## 3. CloudWatch Logs

### 3.1 Log Group Configuration

| Log Group | Retention | Encryption | Purpose |
|---|---|---|---|
| `/ecs/ai-job-worker` | 90 days | AWS-managed | Application structured JSON logs |
| `/ecs/ai-job-worker/adot` | 14 days | AWS-managed | ADOT collector operational logs |

### 3.2 Log Format (Structured JSON via pino)

Every log entry is a single-line JSON object:

```json
{
  "level": "info",
  "time": "2026-07-28T12:00:00.000Z",
  "msg": "job.completed",
  "service": "ai-job-worker",
  "worker_id": "cluster:task-abc123",
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "correlation_id": "660e8400-e29b-41d4-a716-446655440000",
  "job_type": "NORMALIZE_RESUME",
  "duration_ms": 4523,
  "bedrock_input_tokens": 1200,
  "bedrock_output_tokens": 800,
  "trace_id": "1-abcdef12-3456789012345678"
}
```

### 3.3 Log Metric Filters

| Filter Name | Pattern | Metric | Purpose |
|---|---|---|---|
| `DLQMessages` | `{ $.msg = "job.dead_lettered" }` | `AWSDebut/AiJobs/DLQEvents` | Detect DLQ events from application perspective |
| `SecurityBlocked` | `{ $.msg = "security.ssrf_blocked" }` | `AWSDebut/AiJobs/SSRFBlocked` | SSRF prevention audit |
| `CircuitOpen` | `{ $.msg = "security.circuit_open" }` | `AWSDebut/AiJobs/CircuitOpenEvents` | Circuit breaker state changes |
| `OOMWarning` | `{ $.msg = "UNHEALTHY" && $.reason = "Memory*" }` | `AWSDebut/AiJobs/MemoryWarnings` | Pre-OOM detection |
| `ErrorLevel` | `{ $.level = "error" }` | `AWSDebut/AiJobs/ErrorLogCount` | Total error log volume |
| `BedrockRepair` | `{ $.msg = "bedrock.repair_attempted" }` | `AWSDebut/AiJobs/BedrockRepairs` | AI output quality tracking |

### 3.4 CloudWatch Insights Saved Queries

| Query Name | Purpose |
|---|---|
| `ai-jobs-failed-jobs-by-error` | Group failed jobs by error_code for incident triage |
| `ai-jobs-bedrock-latency-by-model` | P50/P95/P99 Bedrock latency per model |
| `ai-jobs-job-lifecycle` | Trace a single job_id through all lifecycle events |
| `ai-jobs-dlq-investigation` | All events for jobs that ended in DLQ |
| `ai-jobs-circuit-breaker-timeline` | Circuit state transitions with timestamps |

```
# Example: ai-jobs-failed-jobs-by-error
fields @timestamp, job_id, job_type, error_code, retryable
| filter msg = "job.failed"
| stats count(*) as failures by error_code, job_type, retryable
| sort failures desc
| limit 20
```

---

## 4. AWS X-Ray Distributed Tracing

### 4.1 Tracing Configuration

| Attribute | Value |
|---|---|
| Collector | ADOT sidecar container (OpenTelemetry → X-Ray) |
| Sampling rule | 100% for errors; 10% for successful jobs (cost management) |
| Trace propagation | W3C TraceContext + X-Ray format |
| Correlation | `correlation_id` from SQS message carried through all spans |
| Service map entry | `ai-job-worker` node with edges to SQS, Bedrock, DynamoDB, S3, U2 |

### 4.2 Span Hierarchy

```
ai-job-worker
└── job.process (root span per job)
    ├── sqs.receive_message
    ├── message.validate (Zod validation)
    ├── job_execution_port.claim (HTTP to U2)
    ├── handler.{job_type}
    │   ├── s3.get_snapshot
    │   ├── bedrock.invoke (per model call)
    │   │   └── bedrock.repair (if validation failed)
    │   ├── langgraph.checkpoint_write (DynamoDB)
    │   └── s3.put_report
    ├── job_execution_port.progress (HTTP to U2, repeated)
    ├── job_execution_port.complete|fail (HTTP to U2)
    └── sqs.delete_message
```

### 4.3 Span Attributes

| Attribute | Included | Excluded (PII) |
|---|---|---|
| `job.id` | Always | — |
| `job.type` | Always | — |
| `job.correlation_id` | Always | — |
| `bedrock.model_id` | Always | — |
| `bedrock.input_tokens` | Always | — |
| `bedrock.output_tokens` | Always | — |
| `http.status_code` | Always | — |
| `error.code` | On error | — |
| — | — | Document content |
| — | — | Personal info |
| — | — | Resume text |
| — | — | Pre-signed URL query params |

### 4.4 ADOT Collector Configuration

```yaml
# SSM Parameter: /ai-jobs/adot-config
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318

processors:
  batch:
    timeout: 5s
    send_batch_size: 256
  memory_limiter:
    limit_mib: 200
    spike_limit_mib: 50
    check_interval: 5s

exporters:
  awsxray:
    region: us-east-1
    local_mode: true
  awsemf:
    region: us-east-1
    namespace: AWSDebut/AiJobs
    log_group_name: /ecs/ai-job-worker/metrics

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [memory_limiter, batch]
      exporters: [awsxray]
    metrics:
      receivers: [otlp]
      processors: [memory_limiter, batch]
      exporters: [awsemf]
```

---

## 5. CloudWatch Dashboards

### 5.1 Dashboard: `AiJobs-Operations`

**Purpose**: Single-pane operational view for daily monitoring.

| Panel | Widget Type | Metrics Displayed |
|---|---|---|
| **Queue Health** | Line graph | `ApproximateNumberOfMessagesVisible`, `ApproximateAgeOfOldestMessage`, DLQ depth |
| **Job Throughput** | Stacked area | `JobsProcessed` by JobType, `JobsFailed` overlay |
| **Error Rate** | Line + threshold | `JobsFailed / Total` percentage, 10% threshold line |
| **Active Tasks** | Line | ECS running task count, desired count |
| **Semaphore Utilization** | Gauge | Current slot usage percentage |
| **Bedrock Latency** | Multi-line | P50/P95/P99 by model |
| **Bedrock Token Usage** | Stacked bar | Input + output tokens by model (hourly) |
| **Circuit Breaker Status** | Status widget | Current state of all 4 circuits (color-coded) |
| **Memory and CPU** | Multi-axis | ECS task CPU%, Memory%, event loop lag |
| **DLQ Messages** | Number | Current DLQ depth (large, red if > 0) |

### 5.2 Dashboard: `AiJobs-Performance`

**Purpose**: Detailed performance analysis for optimization.

| Panel | Widget Type | Metrics Displayed |
|---|---|---|
| **Job Duration Distribution** | Histogram | `JobProcessingDuration` by JobType |
| **Internal Overhead** | Line | `InternalOverheadDuration` P50/P95 |
| **Dependency Latency Breakdown** | Stacked area | Per-dependency latency (U2, Bedrock, DynamoDB, S3) |
| **Connection Pool Health** | Multi-line | Active connections, waiting requests, reuse rate |
| **SQS Polling Efficiency** | Line | Messages per poll, poll latency |
| **Bedrock Throttle Rate** | Line + threshold | Throttles/invocations, 10% threshold |
| **Event Loop Lag** | Line + zones | P95 lag with green/yellow/red zones |
| **DynamoDB Consumed Capacity** | Line | Read/write capacity units consumed |

### 5.3 Dashboard: `AiJobs-Cost`

**Purpose**: Cost visibility for budget monitoring.

| Panel | Widget Type | Metrics Displayed |
|---|---|---|
| **ECS Fargate Hours** | Number + trend | Total vCPU-hours and GB-hours (daily) |
| **Bedrock Token Cost** | Bar chart | Estimated cost by model (input vs output tokens) |
| **DynamoDB Consumed** | Line | Read/write request units (cost proxy) |
| **S3 Operations** | Bar | GET/PUT request counts (daily) |
| **Data Transfer** | Line | NAT Gateway bytes processed |

---

## 6. Alert Routing

### 6.1 SNS Topics

| Topic | Subscribers | Purpose |
|---|---|---|
| `ai-jobs-critical` | Operator email/phone, PagerDuty integration | SLO breach, DLQ, full outage |
| `ai-jobs-warning` | Operator email, Slack channel | Performance degradation, approaching limits |
| `ai-jobs-info` | Slack channel only | Circuit breaker state changes, scaling events |

### 6.2 Escalation Matrix

| Severity | Condition | Response Time | Escalation |
|---|---|---|---|
| Critical (P1) | DLQ growing + all circuits open | 15 minutes | Immediate page |
| High (P2) | Error rate > 10% sustained | 30 minutes | Page if not ack'd |
| Medium (P3) | Performance degradation, single circuit open | 4 hours | Warning notification |
| Low (P4) | Scaling events, informational | Next business day | Slack only |

### 6.3 Alert Suppression Rules

| Rule | Condition | Suppression |
|---|---|---|
| Deployment window | ECS service update in progress | Suppress P3/P4 for 10 minutes |
| Known Bedrock maintenance | AWS Health event for Bedrock | Suppress Bedrock circuit alarms |
| Scale-in expected | Time-based (low-traffic hours) | Suppress queue depth warnings if < 100 |

---

## 7. Operational Runbook References

### 7.1 DLQ Investigation

```
Trigger: AiJobs-DLQ-NotEmpty alarm
Steps:
1. CloudWatch Insights: query ai-jobs-dlq-investigation
2. Identify: error_code distribution (DEPENDENCY_* vs INTERNAL_*)
3. If DEPENDENCY_BEDROCK_*: check Bedrock service health, circuit state
4. If INTERNAL_*: check recent deployment, review logs for stack traces
5. After root cause resolved: replay DLQ messages via operator tool
6. Monitor: DLQ depth returns to 0
```

### 7.2 High Error Rate

```
Trigger: AiJobs-ErrorRate-High alarm
Steps:
1. Dashboard: AiJobs-Operations → Error Rate panel
2. Identify: dominant error_code via ai-jobs-failed-jobs-by-error query
3. Check: circuit breaker states (any OPEN?)
4. Check: U2 health (is JobExecutionPort responding?)
5. Check: Bedrock status (throttling? service errors?)
6. If deployment-related: verify ECS circuit breaker has not auto-rolled back
7. If persistent: consider scaling down to reduce retry storm
```

### 7.3 Queue Backlog at Max Scale

```
Trigger: AiJobs-QueueDepth-AtMaxScale alarm
Steps:
1. Confirm: all 10 tasks healthy and processing
2. Check: Bedrock throttle rate (bottleneck?)
3. Check: job duration distribution (longer than normal?)
4. Decision tree:
   a. Bedrock throttled → request quota increase or provisioned throughput
   b. Jobs slower (external URLs) → check NAT/external targets
   c. Sustained growth → increase maxCapacity temporarily
5. If transient burst: monitor for natural drain within 30 min
```
