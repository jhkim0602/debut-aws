# Monitoring Design -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Performance Design | `construction/job-control/nfr-design/performance-design.md` |
| Reliability Design | `construction/job-control/nfr-design/reliability-design.md` |
| Scalability Design | `construction/job-control/nfr-design/scalability-design.md` |
| Logical Components | `construction/job-control/nfr-design/logical-components.md` |
| Security Design | `construction/job-control/nfr-design/security-design.md` |

---

## 1. CloudWatch Custom Metrics

### 1.1 Metric Namespace and Dimensions

| Namespace | Dimension Set | Emission Interval |
|---|---|---|
| `JobControl` | Service=job-control | 15 seconds (custom metrics) |
| `JobControl/Operations` | Service=job-control, Operation={submit,poll,cancel,claim,complete,fail} | Per-request (via OpenTelemetry) |
| `JobControl/Background` | Service=job-control, Process={outbox-relay,lease-reconciler,dlq-reconciler} | Per-cycle |

### 1.2 Application Metrics

| Metric Name | Unit | Dimensions | Description |
|---|---|---|---|
| `job.submission.latency_ms` | Milliseconds | Operation=submit, JobType | End-to-end job submission latency |
| `job.status_poll.latency_ms` | Milliseconds | Operation=poll | Status query latency |
| `job.cancel.latency_ms` | Milliseconds | Operation=cancel | Cancel operation latency |
| `job.execution.claim.latency_ms` | Milliseconds | Operation=claim | Lease claim latency |
| `job.submissions.count` | Count | JobType | Job submissions per period |
| `job.completions.count` | Count | JobType | Jobs completed per period |
| `job.failures.count` | Count | JobType, ErrorCode | Jobs failed per period |
| `job.cancellations.count` | Count | - | Jobs cancelled per period |

### 1.3 Infrastructure Metrics

| Metric Name | Unit | Description |
|---|---|---|
| `OutboxQueueDepth` | Count | Pending outbox entries awaiting SQS relay |
| `OutboxOldestEntryAgeMs` | Milliseconds | Age of oldest pending outbox entry |
| `OutboxRelayBatchSize` | Count | Entries processed per relay cycle |
| `OutboxRelayDurationMs` | Milliseconds | Relay cycle execution time |
| `OutboxRelayFailureCount` | Count | Failed relay attempts per cycle |
| `LeaseExpiredReclaimed` | Count | Expired leases reclaimed per reconciler cycle |
| `LeaseReconcilerDurationMs` | Milliseconds | Lease reconciler cycle time |
| `DlqMessagesProcessed` | Count | DLQ messages ingested per cycle |
| `DlqReconcilerDurationMs` | Milliseconds | DLQ reconciler cycle time |
| `PoolTotalCount` | Count | Total DB pool connections |
| `PoolIdleCount` | Count | Idle DB pool connections |
| `PoolWaitingCount` | Count | Requests waiting for pool connection |
| `CircuitBreakerState` | None (0/1/2) | Per-component circuit state (0=CLOSED, 1=HALF_OPEN, 2=OPEN) |
| `EventLoopLagMs` | Milliseconds | Node.js event loop lag |
| `HeapUsedMB` | Megabytes | Node.js heap memory usage |

### 1.4 Metric Emission Implementation

```typescript
// src/observability/metrics.service.ts
@Injectable()
export class MetricsService {
  private readonly cloudwatch = new CloudWatchClient({});
  private readonly namespace = 'JobControl';

  @Cron('*/15 * * * * *')
  async emitInfrastructureMetrics() {
    const poolStats = this.pool.getStats();
    const outboxDepth = await this.outboxRepo.getPendingCount();
    const oldestEntry = await this.outboxRepo.getOldestEntryAgeMs();
    const eventLoopLag = await this.getEventLoopLag();
    const heapUsed = process.memoryUsage().heapUsed / 1024 / 1024;

    await this.cloudwatch.send(new PutMetricDataCommand({
      Namespace: this.namespace,
      MetricData: [
        { MetricName: 'OutboxQueueDepth', Value: outboxDepth, Unit: 'Count',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }] },
        { MetricName: 'OutboxOldestEntryAgeMs', Value: oldestEntry, Unit: 'Milliseconds',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }] },
        { MetricName: 'PoolTotalCount', Value: poolStats.total, Unit: 'Count',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }] },
        { MetricName: 'PoolIdleCount', Value: poolStats.idle, Unit: 'Count',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }] },
        { MetricName: 'PoolWaitingCount', Value: poolStats.waiting, Unit: 'Count',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }] },
        { MetricName: 'EventLoopLagMs', Value: eventLoopLag, Unit: 'Milliseconds',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }] },
        { MetricName: 'HeapUsedMB', Value: heapUsed, Unit: 'Megabytes',
          Dimensions: [{ Name: 'Service', Value: 'job-control' }] },
      ],
    }));
  }
}
```

---

## 2. CloudWatch Alarms

### 2.1 SLO Breach Alarms (Critical)

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| `JobControl-SubmissionLatencyP95` | job.submission.latency_ms P95 | > 80ms for 5 consecutive min | 5 of 5 datapoints | SNS -> on-call |
| `JobControl-StatusPollLatencyP95` | job.status_poll.latency_ms P95 | > 50ms for 5 consecutive min | 5 of 5 datapoints | SNS -> on-call |
| `JobControl-ErrorRate5xx` | ALB HTTP 5xx count / total | > 1% for 5 consecutive min | 5 of 5 datapoints | SNS -> on-call |
| `JobControl-AvailabilitySLO` | ALB healthy host count | < 1 for 1 min | 1 of 1 datapoint | SNS -> on-call (critical) |

### 2.2 Operational Alarms (Warning)

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| `JobControl-OutboxDepthHigh` | OutboxQueueDepth | > 100 for 2 min | 2 of 2 datapoints | SNS -> ops channel |
| `JobControl-OutboxDepthCritical` | OutboxQueueDepth | > 500 for 1 min | 1 of 1 datapoint | SNS -> on-call |
| `JobControl-PoolWaitingHigh` | PoolWaitingCount | > 5 for 1 min | 1 of 1 datapoint | SNS -> ops channel |
| `JobControl-CircuitBreakerOpen` | CircuitBreakerState (max) | = 2 for 5 min | 5 of 5 datapoints | SNS -> on-call |
| `JobControl-DlqMessageCount` | SQS ApproximateNumberOfMessagesVisible (DLQ) | > 0 for 5 min | 1 of 1 datapoint | SNS -> ops channel |
| `JobControl-EventLoopLag` | EventLoopLagMs P99 | > 100ms for 3 min | 3 of 3 datapoints | SNS -> ops channel |
| `JobControl-HeapMemoryHigh` | HeapUsedMB | > 512 MB for 5 min | 5 of 5 datapoints | SNS -> ops channel |
| `JobControl-OldestOutboxEntry` | OutboxOldestEntryAgeMs | > 60000ms (1 min) for 2 min | 2 of 2 datapoints | SNS -> ops channel |

### 2.3 Infrastructure Alarms

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| `JobControl-CpuHigh` | ECS CPUUtilization | > 70% avg for 5 min | 3 of 5 datapoints | Auto-scaling + SNS |
| `JobControl-MemoryHigh` | ECS MemoryUtilization | > 80% for 5 min | 3 of 5 datapoints | SNS -> ops channel |
| `JobControl-RdsCpuHigh` | RDS CPUUtilization | > 60% for 10 min | 3 of 3 datapoints | SNS -> ops channel |
| `JobControl-RdsConnections` | RDS DatabaseConnections | > 70 for 5 min | 5 of 5 datapoints | SNS -> ops channel |
| `JobControl-RdsFreeStorage` | RDS FreeStorageSpace | < 5 GB | 1 of 1 datapoint | SNS -> on-call |
| `JobControl-RdsReadLatency` | RDS ReadLatency | > 10ms avg for 5 min | 3 of 5 datapoints | SNS -> ops channel |

### 2.4 Security Alarms

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| `JobControl-AuthFailureSpike` | auth.failure.count | > 50 in 5 min | 1 of 1 datapoint | SNS -> security channel |
| `JobControl-RateLimitSpike` | rate_limit.triggered.count | > 100 in 5 min | 1 of 1 datapoint | SNS -> security channel |

### 2.5 CDK Alarm Configuration Example

```typescript
// SLO breach alarm
new cloudwatch.Alarm(this, 'SubmissionLatencyAlarm', {
  alarmName: 'JobControl-SubmissionLatencyP95',
  alarmDescription: 'Job submission P95 latency exceeds 80ms SLO for 5 minutes',
  metric: new cloudwatch.Metric({
    namespace: 'JobControl/Operations',
    metricName: 'job.submission.latency_ms',
    dimensionsMap: { Service: 'job-control', Operation: 'submit' },
    statistic: 'p95',
    period: Duration.minutes(1),
  }),
  threshold: 80,
  evaluationPeriods: 5,
  datapointsToAlarm: 5,
  comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
  treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  actionsEnabled: true,
  alarmActions: [onCallTopic],
  okActions: [onCallTopic],
});
```

---

## 3. CloudWatch Logs

### 3.1 Log Group Configuration

| Log Group | Retention | Purpose |
|---|---|---|
| `/ecs/job-control` | 30 days | Application structured logs |
| `/ecs/job-control-otel` | 7 days | ADOT collector sidecar logs |
| `/aws/rds/instance/job-control-db/postgresql` | 30 days | PostgreSQL slow query and connection logs |

### 3.2 Structured Log Format

```json
{
  "level": "INFO",
  "timestamp": "2026-07-28T10:30:00.000Z",
  "correlationId": "req-abc-123",
  "traceId": "1-abc-def",
  "spanId": "span-456",
  "service": "job-control",
  "operation": "submitJob",
  "jobId": "uuid-...",
  "jobType": "NORMALIZE_RESUME",
  "tenantId": "tenant-uuid",
  "statusCode": 202,
  "durationMs": 18,
  "message": "Job submitted successfully"
}
```

**Exclusions (NEVER logged)**: payload body, result body, credentials, PII, stack traces (in production), SQL query parameters, internal file paths.

### 3.3 Log Metric Filters

```typescript
// Error rate metric filter
new logs.MetricFilter(this, 'ErrorRateFilter', {
  logGroup: jobControlLogGroup,
  filterPattern: logs.FilterPattern.literal('{ $.level = "ERROR" }'),
  metricNamespace: 'JobControl',
  metricName: 'ApplicationErrorCount',
  metricValue: '1',
  defaultValue: 0,
});

// Authentication failure metric filter
new logs.MetricFilter(this, 'AuthFailureFilter', {
  logGroup: jobControlLogGroup,
  filterPattern: logs.FilterPattern.literal(
    '{ $.level = "WARN" && $.operation = "authentication" && $.message = "Authentication failed" }'
  ),
  metricNamespace: 'JobControl',
  metricName: 'AuthFailureCount',
  metricValue: '1',
  defaultValue: 0,
});

// Circuit breaker state change filter
new logs.MetricFilter(this, 'CircuitBreakerFilter', {
  logGroup: jobControlLogGroup,
  filterPattern: logs.FilterPattern.literal(
    '{ $.message = "Circuit breaker *" && $.level = "WARN" }'
  ),
  metricNamespace: 'JobControl',
  metricName: 'CircuitBreakerTransition',
  metricValue: '1',
  defaultValue: 0,
});

// DLQ record creation filter
new logs.MetricFilter(this, 'DlqRecordFilter', {
  logGroup: jobControlLogGroup,
  filterPattern: logs.FilterPattern.literal(
    '{ $.level = "ERROR" && $.operation = "dlqReconciler" }'
  ),
  metricNamespace: 'JobControl',
  metricName: 'DlqRecordCreated',
  metricValue: '1',
  defaultValue: 0,
});

// Slow query detection (> 5s query duration)
new logs.MetricFilter(this, 'SlowQueryFilter', {
  logGroup: jobControlLogGroup,
  filterPattern: logs.FilterPattern.literal(
    '{ $.durationMs > 5000 && $.operation = "database" }'
  ),
  metricNamespace: 'JobControl',
  metricName: 'SlowQueryCount',
  metricValue: '1',
  defaultValue: 0,
});
```

### 3.4 Log Insights Saved Queries

| Query Name | Purpose | Query |
|---|---|---|
| Error Summary | Top errors by code in last hour | `fields @timestamp, errorCode, message | filter level = "ERROR" | stats count(*) as cnt by errorCode | sort cnt desc | limit 20` |
| Job Lifecycle | Track single job through states | `fields @timestamp, operation, jobId, statusCode | filter jobId = "UUID" | sort @timestamp asc` |
| Latency Outliers | Requests exceeding P99 budget | `fields @timestamp, operation, durationMs | filter durationMs > 100 | sort durationMs desc | limit 50` |
| Outbox Health | Relay performance over time | `fields @timestamp, operation, batchSize, durationMs | filter operation = "outboxRelay" | stats avg(durationMs), max(batchSize), count(*) by bin(5m)` |
| Auth Failures | Authentication failure patterns | `fields @timestamp, correlationId, reason, sourceIp | filter level = "WARN" and operation = "authentication" | sort @timestamp desc | limit 100` |

---

## 4. X-Ray Tracing Configuration

### 4.1 OpenTelemetry to X-Ray Setup

```typescript
// src/observability/tracing.ts
import { NodeSDK } from '@opentelemetry/sdk-node';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { Resource } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';

const sdk = new NodeSDK({
  resource: new Resource({
    [ATTR_SERVICE_NAME]: 'job-control',
    'service.version': process.env.APP_VERSION || 'unknown',
    'deployment.environment': 'shared',
  }),
  traceExporter: new OTLPTraceExporter({
    url: 'http://localhost:4318/v1/traces',  // ADOT sidecar
  }),
  instrumentations: [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-pg': { enabled: true },
      '@opentelemetry/instrumentation-http': { enabled: true },
      '@opentelemetry/instrumentation-express': { enabled: true },
      '@opentelemetry/instrumentation-aws-sdk': { enabled: true },
    }),
  ],
});

sdk.start();
```

### 4.2 Custom Span Attributes

| Span | Custom Attributes | Purpose |
|---|---|---|
| `job.submit` | job.type, job.id, tenant_id (hashed), idempotency_key | Trace job creation |
| `job.status_poll` | job.id, tenant_id (hashed), result_status | Trace status queries |
| `job.cancel` | job.id, tenant_id (hashed), cancel_reason | Trace cancellation |
| `execution.claim` | job.id, job.type, worker_id | Trace lease acquisition |
| `execution.complete` | job.id, job.type, duration_ms | Trace job completion |
| `outbox.relay` | batch_size, queue_name, success_count, failure_count | Trace relay operations |
| `db.query` | operation, table, rows_affected | Trace database operations |
| `sqs.send` | queue_name, message_group_id | Trace SQS sends |

### 4.3 Sampling Configuration

| Rule | Condition | Sample Rate | Rationale |
|---|---|---|---|
| Health checks | Path = /health/* | 0% (never trace) | High volume, no diagnostic value |
| Errors | HTTP 4xx or 5xx | 100% | Always capture error traces |
| Slow requests | Duration > 100ms | 100% | Always capture latency outliers |
| Normal requests | All other | 10% | Cost-effective baseline visibility |
| Background processes | Outbox relay, reconcilers | 5% | High frequency; sample is sufficient |

---

## 5. CloudWatch Dashboards

### 5.1 Primary Operations Dashboard: `JobControl-Operations`

**Panels (top to bottom, left to right):**

| Row | Panel | Widget Type | Metric |
|---|---|---|---|
| 1 | Submission P95 Latency | Line graph (1m period) | job.submission.latency_ms P95 |
| 1 | Status Poll P95 Latency | Line graph (1m period) | job.status_poll.latency_ms P95 |
| 1 | Error Rate (5xx) | Line graph (1m period) | ALB 5xx / total requests |
| 2 | Jobs Submitted (per type) | Stacked area (5m period) | job.submissions.count by JobType |
| 2 | Jobs Completed vs Failed | Stacked area (5m period) | completions + failures by JobType |
| 2 | Active Jobs by Status | Number widget | Current count per status |
| 3 | Outbox Queue Depth | Line + threshold (15s period) | OutboxQueueDepth |
| 3 | Outbox Oldest Entry Age | Line + threshold (15s period) | OutboxOldestEntryAgeMs |
| 3 | Relay Throughput | Line graph (1m period) | OutboxRelayBatchSize sum/min |
| 4 | Circuit Breaker States | Number widget (per component) | CircuitBreakerState current |
| 4 | DLQ Messages (all queues) | Number + alarm indicator | SQS ApproximateNumberOfMessagesVisible |
| 4 | Lease Expiry Reclaimed | Bar chart (5m period) | LeaseExpiredReclaimed |

### 5.2 Infrastructure Dashboard: `JobControl-Infrastructure`

| Row | Panel | Widget Type | Metric |
|---|---|---|---|
| 1 | ECS CPU Utilization | Line graph (1m period) | ECS CPUUtilization per task |
| 1 | ECS Memory Utilization | Line graph (1m period) | ECS MemoryUtilization per task |
| 1 | Running Task Count | Number widget | ECS RunningTaskCount |
| 2 | DB Pool (Total/Idle/Waiting) | Stacked area (15s period) | PoolTotalCount, PoolIdleCount, PoolWaitingCount |
| 2 | Event Loop Lag | Line graph (15s period) | EventLoopLagMs |
| 2 | Heap Memory | Line + threshold (15s period) | HeapUsedMB |
| 3 | RDS CPU | Line graph (1m period) | RDS CPUUtilization |
| 3 | RDS Connections | Line + threshold (1m period) | RDS DatabaseConnections |
| 3 | RDS Free Storage | Line + threshold (1m period) | RDS FreeStorageSpace |
| 4 | SQS Queue Depths (main) | Line graph per queue (1m period) | ApproximateNumberOfMessagesVisible |
| 4 | SQS Oldest Message Age | Line graph per queue (1m period) | ApproximateAgeOfOldestMessage |
| 4 | SQS DLQ Depths | Number + alarm (1m period) | DLQ ApproximateNumberOfMessagesVisible |

### 5.3 Security Dashboard: `JobControl-Security`

| Row | Panel | Widget Type | Metric |
|---|---|---|---|
| 1 | Auth Failures by Reason | Stacked bar (5m period) | Log metric: AuthFailure by reason |
| 1 | Rate Limit Triggers | Line graph (5m period) | rate_limit.triggered.count |
| 1 | 4xx vs 5xx Error Codes | Pie chart (1h period) | ALB error codes breakdown |
| 2 | Auth Failure Source IPs | Table (last 1h) | Log Insights: top source IPs |
| 2 | Cross-Tenant Access Attempts | Number widget | auth.cross_tenant_blocked count |

---

## 6. Alert Routing

### 6.1 SNS Topics

| Topic Name | Purpose | Subscribers |
|---|---|---|
| `job-control-oncall` | Critical/SLO breach alarms | PagerDuty integration endpoint |
| `job-control-ops` | Warning/operational alarms | Slack #platform-ops channel |
| `job-control-security` | Security event alarms | Slack #security-alerts channel |

### 6.2 Alert Severity Classification

| Severity | Response Time | Examples | Routing |
|---|---|---|---|
| Critical (P1) | Immediate (< 15 min) | Availability SLO breach, all circuits open, RDS failover | PagerDuty on-call |
| High (P2) | < 1 hour | Latency SLO breach, outbox critical depth, DLQ growth | PagerDuty + Slack #platform-ops |
| Medium (P3) | Next business day | Pool waiting high, CPU warning, memory warning | Slack #platform-ops |
| Low (P4) | Informational | Auth failure patterns, rate limiting | Slack #security-alerts |

### 6.3 Alarm Action Configuration

```typescript
const onCallTopic = new sns.Topic(this, 'OnCallTopic', {
  topicName: 'job-control-oncall',
  displayName: 'Job Control On-Call Alerts',
});

const opsTopic = new sns.Topic(this, 'OpsTopic', {
  topicName: 'job-control-ops',
  displayName: 'Job Control Operations',
});

const securityTopic = new sns.Topic(this, 'SecurityTopic', {
  topicName: 'job-control-security',
  displayName: 'Job Control Security Events',
});

// PagerDuty HTTPS endpoint subscription (configured post-deploy)
// Slack webhook subscription (configured post-deploy)
```

---

## 7. Health Check Monitoring

### 7.1 ALB Health Check Integration

| Check | Endpoint | Interval | Threshold | Failure Action |
|---|---|---|---|---|
| ECS Liveness | GET /health/liveness | 10s (ECS) | 3 consecutive failures | ECS kills and replaces task |
| ALB Readiness | GET /health/readiness | 15s (ALB) | 2 consecutive failures | ALB deregisters target |

### 7.2 Synthetic Monitoring (Future)

| Monitor | Frequency | What It Validates |
|---|---|---|
| Job Submit + Poll | Every 5 min | End-to-end submission and status query |
| Health Endpoint | Every 1 min | ALB + task availability |

---

## 8. Operational Runbook Triggers

| Alarm Firing | Immediate Action | Runbook Reference |
|---|---|---|
| AvailabilitySLO | Check ECS task status, ALB targets, RDS health | `runbooks/job-control-availability.md` |
| SubmissionLatencyP95 | Check DB pool waiting, outbox depth, slow queries | `runbooks/job-control-latency.md` |
| OutboxDepthCritical | Check SQS circuit breaker state, relay errors | `runbooks/job-control-outbox.md` |
| CircuitBreakerOpen | Identify which component (DB/SQS), check dependency health | `runbooks/job-control-circuit-breaker.md` |
| DlqMessageCount | Check DLQ messages for error patterns, resolve or requeue | `runbooks/job-control-dlq.md` |
| RdsCpuHigh | Check pg_stat_statements for slow queries, missing indexes | `runbooks/job-control-db-performance.md` |
