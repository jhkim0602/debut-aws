# Monitoring Design — delivery-platform

## Upstream Coverage

| Artifact | Path |
|---|---|
| Tech Stack Decisions | `construction/delivery-platform/nfr-requirements/tech-stack-decisions.md` §2.6 |
| Services Design | `inception/application-design/services.md` §11 |
| Security Design | `construction/delivery-platform/nfr-design/security-design.md` §6.1 A09 |

---

## 1. CloudWatch Log Groups

| Log Group | Source | Retention | Encryption |
|---|---|---|---|
| `/ecs/platform/web` | S1 container stdout/stderr | 30 days | AWS-managed KMS |
| `/ecs/platform/platform-api` | S2 container stdout/stderr | 30 days | AWS-managed KMS |
| `/ecs/platform/interview-runtime` | S3 container stdout/stderr | 30 days | AWS-managed KMS |
| `/ecs/platform/ai-job-worker` | S4 container stdout/stderr | 30 days | AWS-managed KMS |
| `/ecs/platform/crawler-task` | S5 container stdout/stderr | 30 days | AWS-managed KMS |
| `/aws/vpc/flowlogs` | VPC Flow Logs (REJECT traffic) | 30 days | AWS-managed KMS |
| `/aws/rds/platform-db/postgresql` | RDS PostgreSQL logs | 30 days | AWS-managed KMS |
| `/aws/elasticache/platform-redis` | ElastiCache slow logs | 30 days | AWS-managed KMS |
| `/aws/waf/platform-web-acl` | WAF access logs | 30 days | AWS-managed KMS |
| `/platform/deploy-audit` | Deployment events from CI | 30 days | AWS-managed KMS |
| `/platform/otel-collector` | ADOT collector internal logs | 7 days | AWS-managed KMS |

### 1.1 Structured Log Format

All application services emit JSON structured logs with the following required fields:

```json
{
  "timestamp": "2026-07-28T12:00:00.000Z",
  "level": "info|warn|error|debug",
  "service": "platform-api",
  "traceId": "abc123...",
  "spanId": "def456...",
  "correlationId": "req-789...",
  "message": "...",
  "context": {}
}
```

Excluded fields (never logged): `password`, `secret`, `token`, `key`, `authorization`, `cookie`, `ssn`, `creditCard`.

---

## 2. CloudWatch Metrics — Custom Namespaces

### 2.1 Application Metrics (via ADOT Collector)

| Namespace | Service | Metric Name | Unit | Dimensions |
|---|---|---|---|---|
| `Platform/Web` | S1 | `RequestCount` | Count | Route, StatusCode |
| `Platform/Web` | S1 | `RequestLatencyP95` | Milliseconds | Route |
| `Platform/Web` | S1 | `SSRErrorCount` | Count | Route |
| `Platform/API` | S2 | `RequestCount` | Count | Endpoint, Method, StatusCode |
| `Platform/API` | S2 | `RequestLatencyP95` | Milliseconds | Endpoint |
| `Platform/API` | S2 | `ErrorRate5xx` | Percent | — |
| `Platform/API` | S2 | `AuthDenyCount` | Count | Reason |
| `Platform/API` | S2 | `ActiveWebSocketConnections` | Count | — |
| `Platform/API` | S2 | `CareerAIFirstTokenLatency` | Milliseconds | Capability |
| `Platform/API` | S2 | `CareerAIStreamErrorCount` | Count | Capability |
| `Platform/API` | S2 | `CareerAICostPerRequest` | None (USD cents) | Capability |
| `Platform/API` | S2 | `DurableAckLatency` | Milliseconds | — |
| `Platform/API` | S2 | `DBPoolUtilization` | Percent | — |
| `Platform/Interview` | S3 | `ActiveSessions` | Count | — |
| `Platform/Interview` | S3 | `STTLatencyP95` | Milliseconds | — |
| `Platform/Interview` | S3 | `LLMLatencyP95` | Milliseconds | — |
| `Platform/Interview` | S3 | `TTSLatencyP95` | Milliseconds | — |
| `Platform/Interview` | S3 | `FrameDropRate` | Percent | — |
| `Platform/Interview` | S3 | `ResumeSuccessRate` | Percent | — |
| `Platform/Interview` | S3 | `ProviderTimeoutCount` | Count | Provider |
| `Platform/Jobs` | S4 | `JobDurationP95` | Milliseconds | JobType |
| `Platform/Jobs` | S4 | `JobRetryCount` | Count | JobType |
| `Platform/Jobs` | S4 | `DLQMessageCount` | Count | — |
| `Platform/Jobs` | S4 | `ProviderCostPerJob` | None (USD cents) | JobType |
| `Platform/Crawler` | S5 | `LastSuccessTimestamp` | None (epoch seconds) | — |
| `Platform/Crawler` | S5 | `SourceFreshness` | Seconds | SourceId |
| `Platform/Crawler` | S5 | `ItemsProcessed` | Count | SourceId |
| `Platform/Crawler` | S5 | `DedupCount` | Count | SourceId |
| `Platform/Crawler` | S5 | `FailureCount` | Count | SourceId |

### 2.2 Infrastructure Metrics (AWS Native)

| Source | Key Metrics |
|---|---|
| ECS | CPUUtilization, MemoryUtilization, RunningTaskCount per service |
| ALB | RequestCount, TargetResponseTime, HTTPCode_Target_5XX_Count, ActiveConnectionCount, HealthyHostCount |
| RDS | CPUUtilization, FreeableMemory, DatabaseConnections, ReadLatency, WriteLatency, FreeStorageSpace |
| ElastiCache | CPUUtilization, NetworkBytesIn/Out, CurrConnections, CacheHitRate, Evictions, ReplicationLag |
| SQS | ApproximateNumberOfMessagesVisible, ApproximateAgeOfOldestMessage, NumberOfMessagesSent, NumberOfMessagesDeleted |
| NAT Gateway | BytesOutToSource, ConnectionsEstablished, ErrorPortAllocation |

---

## 3. CloudWatch Alarms

### 3.1 Critical Alarms (SNS notification — immediate action required)

| Alarm Name | Metric | Threshold | Period | Eval Periods | Action |
|---|---|---|---|---|---|
| `platform-api-5xx-high` | ALB HTTPCode_Target_5XX_Count | > 50 in 5 min | 60s | 5 | SNS critical |
| `platform-api-latency-breach` | ALB TargetResponseTime P95 | > 3000 ms | 60s | 5 | SNS critical |
| `interview-provider-timeout` | Platform/Interview ProviderTimeoutCount | > 5 in 5 min | 60s | 5 | SNS critical |
| `rds-cpu-critical` | RDS CPUUtilization | > 90% | 60s | 5 | SNS critical |
| `rds-storage-critical` | RDS FreeStorageSpace | < 5 GB | 300s | 3 | SNS critical |
| `rds-connections-critical` | RDS DatabaseConnections | > 80 (of 100 max for t4g.medium) | 60s | 5 | SNS critical |
| `sqs-dlq-messages` | SQS DLQ ApproximateNumberOfMessagesVisible | > 0 | 60s | 1 | SNS critical |
| `ecs-no-running-tasks` | ECS RunningTaskCount (S1, S2, S3) | < 1 | 60s | 2 | SNS critical |
| `deploy-rollback-triggered` | Custom metric from CI | = 1 | 60s | 1 | SNS critical |

### 3.2 Warning Alarms (SNS notification — investigate within 1 hour)

| Alarm Name | Metric | Threshold | Period | Eval Periods | Action |
|---|---|---|---|---|---|
| `platform-api-5xx-warning` | ALB HTTPCode_Target_5XX_Count | > 10 in 5 min | 60s | 5 | SNS warning |
| `platform-api-db-pool-high` | Platform/API DBPoolUtilization | > 80% | 60s | 5 | SNS warning |
| `platform-api-ws-reconnect-surge` | Platform/API ActiveWebSocketConnections (rate of change) | > 50% drop in 1 min | 60s | 1 | SNS warning |
| `interview-frame-drop-high` | Platform/Interview FrameDropRate | > 10% | 60s | 3 | SNS warning |
| `interview-resume-failure` | Platform/Interview ResumeSuccessRate | < 80% | 300s | 3 | SNS warning |
| `jobs-oldest-message-age` | SQS ApproximateAgeOfOldestMessage | > 600s | 60s | 5 | SNS warning |
| `jobs-queue-depth-high` | SQS ApproximateNumberOfMessages | > 50 | 60s | 5 | SNS warning |
| `crawler-missed-schedule` | Platform/Crawler LastSuccessTimestamp | > 86400s stale | 3600s | 1 | SNS warning |
| `rds-cpu-warning` | RDS CPUUtilization | > 70% | 60s | 10 | SNS warning |
| `elasticache-evictions` | ElastiCache Evictions | > 100 in 5 min | 60s | 5 | SNS warning |
| `nat-gateway-port-allocation` | NAT ErrorPortAllocation | > 0 | 60s | 3 | SNS warning |
| `budget-80-percent` | AWS Budgets | 80% actual spend | Daily | 1 | SNS warning |
| `career-ai-throttle` | Platform/API CareerAIStreamErrorCount (429) | > 10 in 5 min | 60s | 5 | SNS warning |

### 3.3 Composite Alarms

| Composite Alarm | Child Alarms | Purpose |
|---|---|---|
| `platform-unhealthy` | `ecs-no-running-tasks` OR `rds-cpu-critical` OR `rds-storage-critical` | Platform-wide health degradation |
| `interview-degraded` | `interview-provider-timeout` OR `interview-frame-drop-high` | Interview service quality breach |
| `deployment-failure` | `deploy-rollback-triggered` AND `ecs-no-running-tasks` | Failed deployment requiring immediate intervention |

---

## 4. CloudWatch Metric Filters

| Log Group | Filter Pattern | Metric Name | Namespace |
|---|---|---|---|
| `/ecs/platform/platform-api` | `{ $.level = "error" }` | `ApplicationErrorCount` | `Platform/API` |
| `/ecs/platform/platform-api` | `{ $.message = "Unhandled*" }` | `UnhandledExceptionCount` | `Platform/API` |
| `/ecs/platform/interview-runtime` | `{ $.level = "error" && $.context.provider = * }` | `ProviderErrorCount` | `Platform/Interview` |
| `/ecs/platform/ai-job-worker` | `{ $.message = "*DLQ*" }` | `DLQRouteCount` | `Platform/Jobs` |
| `/ecs/platform/crawler-task` | `{ $.level = "error" }` | `CrawlerErrorCount` | `Platform/Crawler` |
| `/aws/vpc/flowlogs` | `REJECT` | `VPCRejectCount` | `Platform/Network` |

---

## 5. AWS X-Ray Tracing

| Property | Value |
|---|---|
| Instrumentation | OpenTelemetry SDK (auto-instrumentation for HTTP, DB, Redis, AWS SDK) |
| Collector | AWS Distro for OpenTelemetry (ADOT) as ECS sidecar container |
| Sampling Rate | 5% default; 100% for error traces |
| Trace Groups | Per-service segmentation |
| Service Map | Auto-generated from trace data |
| Annotations | `service`, `correlationId`, `userId` (hashed), `route` |
| Metadata | Request/response sizes, DB query text (sanitized), SQS message attributes |

### 5.1 ADOT Collector Sidecar Configuration

```yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

processors:
  batch:
    timeout: 5s
    send_batch_size: 256

exporters:
  awsxray:
    region: us-east-1
  awsemf:
    region: us-east-1
    namespace: Platform/{ServiceName}
    log_group_name: /ecs/platform/{service}/metrics

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [awsxray]
    metrics:
      receivers: [otlp]
      processors: [batch]
      exporters: [awsemf]
```

### 5.2 Cross-Service Trace Propagation

| Boundary | Propagation Method |
|---|---|
| S1 to S2 (HTTP) | W3C TraceContext header (`traceparent`) |
| S2 to S3 (HTTP) | W3C TraceContext header |
| S2 to SQS (async) | SQS message attribute `AWSTraceHeader` |
| S4 from SQS (async) | Extract from `AWSTraceHeader`, create linked span |
| S2/S3 to Bedrock | AWS SDK auto-instrumentation |
| S2/S3/S5 to RDS | DB client instrumentation (query spans) |

---

## 6. CloudWatch Dashboards

### 6.1 Platform Overview Dashboard

| Panel | Metrics | Visualization |
|---|---|---|
| Service Health | RunningTaskCount per service; HealthyHostCount | Stat widgets (green/red) |
| Request Rate | ALB RequestCount by target group | Line graph (5 min) |
| Error Rate | 5xx count per service; total error rate | Line graph + threshold line |
| Latency | ALB TargetResponseTime P50/P95/P99 | Line graph |
| Active Connections | WebSocket connections (S2); Interview sessions (S3) | Gauge |
| Queue Health | Messages visible; oldest message age; DLQ count | Number + line graph |
| Infrastructure | RDS CPU/connections; ElastiCache hit rate; NAT bytes | Multi-metric line |

### 6.2 Interview Runtime Dashboard

| Panel | Metrics | Visualization |
|---|---|---|
| Active Sessions | Platform/Interview ActiveSessions | Gauge |
| Provider Latency | STT/LLM/TTS P95 latency | Stacked line graph |
| Frame Quality | FrameDropRate over time | Line with threshold |
| Resume Success | ResumeSuccessRate rolling window | Gauge (target > 95%) |
| Provider Errors | ProviderTimeoutCount by provider | Bar chart |
| Session Duration | Histogram of session lengths | Bar chart |

### 6.3 Job Processing Dashboard

| Panel | Metrics | Visualization |
|---|---|---|
| Queue Depth | Messages visible over time | Area graph |
| Processing Rate | Messages sent vs deleted | Dual line graph |
| Job Duration | P50/P95 by job type | Line graph |
| DLQ | DLQ message count | Number (red if > 0) |
| Worker Tasks | RunningTaskCount for S4 | Line graph |
| Cost per Job | CareerAI/Bedrock cost by type | Bar chart |

### 6.4 Deployment Dashboard

| Panel | Metrics | Visualization |
|---|---|---|
| Last Deploy | Timestamp, Git SHA, status per service | Table |
| Deploy Frequency | Deployments per day (past 30 days) | Bar chart |
| Rollback Count | Rollbacks per week | Number |
| Pipeline Duration | CI/CD pipeline P50/P95 | Line graph |
| Security Findings | CDK Nag, Snyk, Trivy counts | Stat widgets |

---

## 7. Alert Routing

### 7.1 SNS Topics

| Topic | Purpose | Subscribers |
|---|---|---|
| `platform-alerts-critical` | Immediate action required | Email (team), future: PagerDuty/Slack webhook |
| `platform-alerts-warning` | Investigate within 1 hour | Email (team), future: Slack channel |
| `platform-deploy-notifications` | Deployment events | Email (team) |

### 7.2 Escalation Policy

| Severity | Response Time | Notification Channel | Escalation |
|---|---|---|---|
| Critical | 15 minutes | Email + future PagerDuty | If unacknowledged in 30 min, re-notify |
| Warning | 1 hour | Email | Daily digest if unresolved |
| Info | Next business day | Dashboard only | No escalation |

---

## 8. SLO Monitoring

| SLI | Target | Measurement Window | Alarm Threshold |
|---|---|---|---|
| API Availability (non-5xx / total) | 99.5% | 30-day rolling | Alarm at 99.0% (budget burn) |
| API Latency P95 | < 500ms (read), < 2000ms (write) | 5-minute window | Alarm at 1.5x target |
| Interview Session Success | > 95% sessions complete without provider failure | Daily | Alarm at < 90% |
| Job Processing Latency | < 5 min P95 for standard jobs | 1-hour window | Alarm at > 10 min |
| Crawler Freshness | < 24 hours since last successful run | Daily check | Alarm at > 36 hours |

---

## 9. Log Analysis Queries (CloudWatch Logs Insights)

### 9.1 Saved Queries

| Query Name | Purpose | Log Group |
|---|---|---|
| `top-errors-by-endpoint` | Find most frequent 5xx endpoints | `/ecs/platform/platform-api` |
| `slow-requests` | Requests > 2s by endpoint | `/ecs/platform/platform-api` |
| `auth-failures` | Authentication/authorization denials | `/ecs/platform/platform-api` |
| `provider-errors` | Bedrock/Transcribe/Polly failures | `/ecs/platform/interview-runtime` |
| `dlq-messages` | Jobs that hit DLQ with error context | `/ecs/platform/ai-job-worker` |
| `rejected-connections` | VPC flow log rejects by source IP | `/aws/vpc/flowlogs` |
| `deploy-events` | Deployment timeline with outcomes | `/platform/deploy-audit` |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — monitoring design covers log groups, custom metrics, alarms, X-Ray tracing, dashboards, and alert routing with SLO-based thresholds aligned to services.md observability requirements.
