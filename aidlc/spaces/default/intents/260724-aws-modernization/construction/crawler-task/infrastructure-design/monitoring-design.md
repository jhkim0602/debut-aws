# Monitoring Design: crawler-task

## Upstream Coverage

| Artifact | Path | Consumed Sections |
|---|---|---|
| Reliability Design | `construction/crawler-task/nfr-design/reliability-design.md` | Health signals, alarms, heartbeat |
| Performance Design | `construction/crawler-task/nfr-design/performance-design.md` | Latency budgets, metric publication |
| Security Design | `construction/crawler-task/nfr-design/security-design.md` | Audit logging, security events |
| Scalability Design | `construction/crawler-task/nfr-design/scalability-design.md` | Scaling triggers, capacity metrics |
| Application Design | `inception/application-design/services.md` | S5 SLI: last success, source freshness |

---

## 1. CloudWatch Custom Metrics

### 1.1 Metric Namespace

All crawler-task metrics are published under: `AWSDebut/CrawlerTask`

### 1.2 Metric Inventory

| Metric Name | Unit | Dimensions | Description | Publication |
|---|---|---|---|---|
| `RunDuration` | Milliseconds | `RunId` | Total task execution time from start to finalization | Per-run |
| `SourcesProcessed` | Count | `RunId`, `Status` | Sources processed (dimensions: success/partial/failed/skipped) | Per-run |
| `ItemsCrawled` | Count | `RunId`, `SourceId` | Total items extracted from sources | Per-source |
| `ItemsDeduplicated` | Count | `RunId`, `SourceId` | Items skipped due to dedup match | Per-source |
| `ItemsEnqueued` | Count | `RunId` | Items successfully published to SQS | Per-run |
| `ItemsFailed` | Count | `RunId`, `SourceId` | Items that failed processing | Per-source |
| `FetchDuration` | Milliseconds | `SourceId` | HTTP fetch round-trip time per source | Per-source |
| `ParseDuration` | Milliseconds | `SourceId` | Feed parsing time per source | Per-source |
| `DedupCheckDuration` | Milliseconds | — | DynamoDB dedup check latency | Per-item (sampled) |
| `EnqueueDuration` | Milliseconds | — | SQS SendMessage latency | Per-item (sampled) |
| `EnrichmentDuration` | Milliseconds | — | Bedrock InvokeModel latency | Per-enrichment |
| `EnrichmentBudgetUsed` | Percent | `RunId` | Enrichment budget consumption (calls or tokens) | Per-run |
| `LeaseAcquireResult` | Count | `Result` (acquired/conflict/error) | Lease acquisition outcome | Per-run |
| `SourceAutoDisabled` | Count | `SourceId` | Circuit breaker trips | Per-event |
| `SSRFBlocked` | Count | `Reason` (ip/domain/redirect) | SSRF prevention activations | Per-event |
| `TaskHeartbeat` | Count | — | Periodic liveness signal (every 60s) | Periodic |
| `RunCompletionStatus` | Count | `Status` (success/partial/failed/timeout) | Run outcome classification | Per-run |

### 1.3 OpenTelemetry Metric Configuration

```python
# observability/metrics.py
from opentelemetry import metrics
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.exporter.otlp.proto.grpc.metric_exporter import OTLPMetricExporter

# CloudWatch EMF (Embedded Metric Format) via stdout for Fargate
# OR OTLP -> CloudWatch OTLP endpoint
meter = metrics.get_meter("crawler-task", version="1.0.0")

run_duration = meter.create_histogram("crawler.run.duration_ms", unit="ms")
fetch_duration = meter.create_histogram("crawler.fetch.duration_ms", unit="ms")
parse_duration = meter.create_histogram("crawler.parse.duration_ms", unit="ms")
dedup_duration = meter.create_histogram("crawler.dedup.duration_ms", unit="ms")
items_crawled = meter.create_counter("crawler.items.crawled")
items_deduped = meter.create_counter("crawler.items.deduplicated")
items_enqueued = meter.create_counter("crawler.items.enqueued")
items_failed = meter.create_counter("crawler.items.failed")
ssrf_blocked = meter.create_counter("crawler.security.ssrf_blocked")
```

---

## 2. CloudWatch Alarms

### 2.1 Critical Alarms (P1 — Immediate Action)

| Alarm Name | Metric/Source | Threshold | Evaluation | Action |
|---|---|---|---|---|
| `crawler-task-hung` | Log metric filter: no events for 120s during active run | Missing data treatment: ALARM | 2 x 1-min periods | SNS -> PagerDuty |
| `crawler-task-ecs-crash` | ECS task state: stopCode != `EssentialContainerExited` with exit 0 | Any occurrence | 1 x event | SNS -> PagerDuty |

### 2.2 High-Priority Alarms (P2 — Investigate within 1 hour)

| Alarm Name | Metric/Source | Threshold | Evaluation | Action |
|---|---|---|---|---|
| `crawler-run-failed` | `RunCompletionStatus` where Status=failed | >= 1 | 1 x per run | SNS -> ops-alerts |
| `crawler-schedule-missed` | EventBridge: invocation did not occur in expected window | No invocation between 02:00-02:30 UTC | 1 x 30-min period | SNS -> ops-alerts |
| `crawler-enqueue-failure-rate` | `ItemsFailed / (ItemsEnqueued + ItemsFailed)` | > 5% | 1 x per run | SNS -> ops-alerts |
| `crawler-dlq-depth` | SQS: `ApproximateNumberOfMessagesVisible` on DLQ | > 0 | 1 x 1-min period | SNS -> ops-alerts |
| `crawler-source-auto-disabled` | `SourceAutoDisabled` | >= 1 | 1 x per event | SNS -> ops-alerts |

### 2.3 Warning Alarms (P3 — Review within 24 hours)

| Alarm Name | Metric/Source | Threshold | Evaluation | Action |
|---|---|---|---|---|
| `crawler-run-duration-high` | `RunDuration` P95 | > 720,000ms (12 min) | 3 consecutive runs | SNS -> ops-warnings |
| `crawler-success-rate-low` | `RunCompletionStatus` success rate | < 90% over 7 days | 7-day rolling | SNS -> ops-warnings |
| `crawler-source-staleness` | Custom metric: time since last successful crawl per source | > 72 hours | Daily check | SNS -> ops-warnings |
| `crawler-dynamodb-throttle` | DynamoDB: `ThrottledRequests` | > 0 | 1 x 5-min period | SNS -> ops-warnings |
| `crawler-memory-high` | ECS Container Insights: `MemoryUtilized` | > 75% (1536 MiB) | 2 x 1-min during run | SNS -> ops-warnings |

### 2.4 Burst Scaling Alarm

| Alarm Name | Metric/Source | Threshold | Evaluation | Action |
|---|---|---|---|---|
| `crawler-queue-depth-burst` | SQS: `ApproximateNumberOfMessagesVisible` on content-ingestion queue | > 100 | 2 x 1-min periods | EventBridge -> ECS RunTask |

---

## 3. CloudWatch Logs

### 3.1 Log Groups

| Log Group | Retention | Purpose |
|---|---|---|
| `/ecs/crawler-task` | 30 days | Application structured logs (JSON) |
| `/ecs/crawler-task/performance` | 14 days | Performance trace logs (optional verbose) |

### 3.2 Log Format (Structured JSON)

```json
{
  "timestamp": "2026-07-28T02:01:15.234Z",
  "level": "info",
  "event": "source.processed",
  "run_id": "550e8400-e29b-41d4-a716-446655440000",
  "source_id": "a1b2c3d4-...",
  "correlation_id": "550e8400-e29b-41d4-a716-446655440000",
  "task_arn": "arn:aws:ecs:us-east-1:123456789:task/cluster/task-id",
  "items_found": 12,
  "items_new": 8,
  "items_deduped": 4,
  "duration_ms": 3200,
  "status": "success"
}
```

### 3.3 Metric Filters

| Filter Name | Pattern | Metric | Purpose |
|---|---|---|---|
| `CrawlerSSRFBlocked` | `{ $.event = "security.ssrf_blocked" }` | `AWSDebut/CrawlerTask/SSRFBlocked` | Security anomaly detection |
| `CrawlerSourceDisabled` | `{ $.event = "security.source_auto_disabled" }` | `AWSDebut/CrawlerTask/SourceAutoDisabled` | Circuit breaker trip detection |
| `CrawlerTaskStarted` | `{ $.event = "audit.task_started" }` | `AWSDebut/CrawlerTask/TaskStarted` | Schedule execution verification |
| `CrawlerTaskCompleted` | `{ $.event = "audit.task_completed" }` | `AWSDebut/CrawlerTask/TaskCompleted` | Run completion tracking |
| `CrawlerLeaseConflict` | `{ $.event = "security.lease_conflict" }` | `AWSDebut/CrawlerTask/LeaseConflict` | Duplicate execution detection |
| `CrawlerErrorRate` | `{ $.level = "error" }` | `AWSDebut/CrawlerTask/ErrorCount` | General error rate |
| `CrawlerHeartbeat` | `{ $.event = "heartbeat" }` | `AWSDebut/CrawlerTask/Heartbeat` | Liveness detection |

### 3.4 Log Insights Saved Queries

```
# Failed sources in last 7 days
fields @timestamp, source_id, error_type, error_message
| filter event = "source.failed"
| sort @timestamp desc
| limit 100

# Run duration trend
fields @timestamp, run_id, duration_ms, sources_total, items_total
| filter event = "audit.task_completed"
| sort @timestamp desc
| stats avg(duration_ms) as avg_duration by bin(1d)

# SSRF blocked events
fields @timestamp, url, resolved_ip, blocked_range, source_id
| filter event = "security.ssrf_blocked"
| sort @timestamp desc
```

---

## 4. X-Ray Tracing Configuration

### 4.1 Tracing Setup

| Parameter | Value |
|---|---|
| SDK | OpenTelemetry Python SDK 1.28.x |
| Exporter | OTLP -> AWS X-Ray (via X-Ray daemon or direct OTLP endpoint) |
| Sampling | 100% (low-volume batch workload; all runs traced) |
| Service name | `crawler-task` |
| Propagation | AWS X-Ray format + W3C TraceContext |

### 4.2 Instrumented Operations (Span Hierarchy)

```
crawler-task.run (root span)
├── run.startup
│   ├── secrets.retrieve
│   ├── config.validate
│   └── lease.acquire
├── run.process_sources (parent for all sources)
│   ├── source.process [source_id=...]
│   │   ├── source.fetch
│   │   │   ├── dns.resolve
│   │   │   ├── ssrf.validate
│   │   │   └── http.request
│   │   ├── source.parse
│   │   ├── source.items (parent for items)
│   │   │   ├── item.dedup
│   │   │   │   ├── dynamodb.GetItem (primary)
│   │   │   │   └── dynamodb.GetItem (secondary)
│   │   │   ├── item.persist
│   │   │   │   └── postgresql.insert
│   │   │   ├── item.enqueue
│   │   │   │   └── sqs.SendMessage
│   │   │   └── item.enrich (optional)
│   │   │       └── bedrock.InvokeModel
│   │   └── source.cursor_advance
│   │       └── postgresql.update
│   └── source.health_update
└── run.finalize
    ├── lease.release
    └── metrics.flush
```

### 4.3 Span Attributes

| Attribute | Value Source | Applied To |
|---|---|---|
| `run.id` | Generated UUID | All spans |
| `source.id` | Source configuration | Source spans |
| `source.kind` | `rss`, `atom`, `json`, `html` | Source spans |
| `item.id` | Generated UUID | Item spans |
| `item.dedup_result` | `new`, `duplicate` | Dedup span |
| `error.type` | Exception class name | Error spans |
| `db.system` | `postgresql`, `dynamodb` | DB spans |
| `messaging.system` | `aws_sqs` | SQS spans |

---

## 5. CloudWatch Dashboards

### 5.1 Crawler Operations Dashboard

**Dashboard name:** `CrawlerTask-Operations`

| Panel | Type | Metrics/Query | Period |
|---|---|---|---|
| **Run Status Timeline** | Timeline/annotations | `RunCompletionStatus` by Status | 30 days |
| **Run Duration Trend** | Line chart | `RunDuration` P50, P95, P99 | 30 days |
| **Items Processed** | Stacked area | `ItemsCrawled`, `ItemsDeduplicated`, `ItemsFailed` | 7 days |
| **Source Health** | Number widget | Sources enabled vs disabled (custom metric) | Current |
| **SQS Queue Depth** | Line chart | `ApproximateNumberOfMessagesVisible` (main + DLQ) | 7 days |
| **DynamoDB Operations** | Line chart | `ConsumedReadCapacityUnits`, `ConsumedWriteCapacityUnits` | 7 days |
| **Task Resource Usage** | Line chart (dual-axis) | ECS `CpuUtilized`, `MemoryUtilized` | 7 days |
| **Enrichment Budget** | Gauge | `EnrichmentBudgetUsed` latest run | Per-run |
| **Error Rate** | Line chart | `ErrorCount` from log metric filter | 7 days |
| **SSRF Events** | Number widget | `SSRFBlocked` sum | 30 days |

### 5.2 Crawler Source Health Dashboard

**Dashboard name:** `CrawlerTask-SourceHealth`

| Panel | Type | Metrics/Query | Period |
|---|---|---|---|
| **Per-Source Status** | Table | Log Insights: latest status per source_id | Last run |
| **Fetch Latency by Source** | Heatmap | `FetchDuration` by SourceId | 7 days |
| **Consecutive Failures** | Bar chart | Sources sorted by failure count | Current |
| **Source Freshness** | Table | Hours since last successful crawl per source | Current |
| **Auto-Disabled Sources** | Log table | `security.source_auto_disabled` events | 30 days |

---

## 6. Alert Routing

### 6.1 SNS Topics

| Topic Name | Purpose | Subscribers |
|---|---|---|
| `crawler-task-critical` | P1 alarms (immediate action) | PagerDuty integration endpoint |
| `crawler-task-alerts` | P2 alarms (investigate within 1h) | Slack #ops-alerts channel, email |
| `crawler-task-warnings` | P3 alarms (review within 24h) | Slack #ops-warnings channel |

### 6.2 Alert Escalation Matrix

| Severity | Response Time | Channel | Escalation |
|---|---|---|---|
| P1 (Critical) | 15 min | PagerDuty on-call | Page if no ack in 15 min |
| P2 (High) | 1 hour | Slack #ops-alerts | Escalate to P1 if unresolved in 4h |
| P3 (Warning) | 24 hours | Slack #ops-warnings | Review in next standup |

### 6.3 Alert Suppression

| Rule | Condition | Action |
|---|---|---|
| Maintenance window | EventBridge parameter `maintenance=true` | Suppress P3 alarms |
| Known outage | Manual alarm state override | Suppress related cascading alarms |
| Burst scaling in progress | RunningTaskCount increasing | Suppress queue-depth alarm for 10 min |

---

## 7. Operational Runbook Hooks

### 7.1 Automated Responses

| Trigger | Automated Action | Manual Follow-up |
|---|---|---|
| Schedule missed (no run in window) | Alert only | Investigate EventBridge/IAM |
| DLQ depth > 0 | Alert with sample message | Investigate consumer failure |
| Source auto-disabled | Alert with source details | Investigate source URL, re-enable if resolved |
| Task crash (non-zero exit) | Alert with task ARN + stop reason | Check logs for OOM/error |
| Lease conflict | Info log only | Verify no duplicate schedules |

### 7.2 Key Diagnostic Queries

```bash
# Get recent task executions
aws ecs list-tasks --cluster $CLUSTER --family crawler-task --desired-status STOPPED

# Get task stop reason
aws ecs describe-tasks --cluster $CLUSTER --tasks $TASK_ARN --query 'tasks[0].{stopCode:stopCode,stoppedReason:stoppedReason}'

# Check DLQ messages
aws sqs receive-message --queue-url $DLQ_URL --max-number-of-messages 5

# Force manual run
aws ecs run-task --cluster $CLUSTER --task-definition crawler-task --launch-type FARGATE --network-configuration '...'
```
