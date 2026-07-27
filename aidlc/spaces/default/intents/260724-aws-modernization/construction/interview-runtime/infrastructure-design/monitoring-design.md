# Monitoring Design — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Performance Design | `construction/interview-runtime/nfr-design/performance-design.md` |
| Reliability Design | `construction/interview-runtime/nfr-design/reliability-design.md` |
| Scalability Design | `construction/interview-runtime/nfr-design/scalability-design.md` |
| Security Design | `construction/interview-runtime/nfr-design/security-design.md` |
| Logical Components | `construction/interview-runtime/nfr-design/logical-components.md` |

---

## 1. CloudWatch Metrics

### 1.1 Custom Namespace: `interview-runtime`

| Metric Name | Unit | Dimensions | Emission Method | Purpose |
|---|---|---|---|---|
| active_sessions | Count | task_id | EMF log (10s interval) | Auto-scaling signal; capacity monitoring |
| active_websocket_connections | Count | task_id | EMF log (10s interval) | Connection density tracking |
| operation_latency_ms | Milliseconds | operation, task_id | EMF log (per-request) | Latency SLO tracking |
| api_latency_ms | Milliseconds | endpoint, method, status_code | EMF log (per-request) | HTTP API performance |
| ws_operation_latency_ms | Milliseconds | operation, task_id | EMF log (per-message) | WebSocket operation performance |
| provider_latency_ms | Milliseconds | provider (bedrock/transcribe/polly/s3/d2) | EMF log (per-call) | External dependency tracking |
| turn_pipeline_latency_ms | Milliseconds | stage (stt/llm/tts/complete) | EMF log (per-turn) | Pipeline stage breakdown |
| error_count | Count | error_type, operation | EMF log (per-error) | Error rate monitoring |
| circuit_breaker_state | None (custom) | dependency, state (open/closed/half_open) | PutMetricData (on transition) | Dependency health |
| frame_drop_rate | Percent | task_id | EMF log (per-minute aggregate) | Backpressure monitoring |
| db_pool_checkout_ms | Milliseconds | task_id | EMF log (per-checkout) | Pool saturation detection |
| db_pool_active_connections | Count | task_id | EMF log (10s interval) | Pool utilization |
| memory_usage_mb | Megabytes | task_id | EMF log (10s interval) | Memory watchdog |
| s3_upload_latency_ms | Milliseconds | task_id | EMF log (per-upload) | Storage health |
| ticket_issuance_count | Count | task_id | EMF log (per-issuance) | Usage tracking |
| session_created_count | Count | task_id | EMF log (per-creation) | Usage tracking |
| turn_completed_count | Count | task_id, status (complete/failed/skipped) | EMF log (per-turn) | Success/failure ratio |
| reconnect_count | Count | task_id | EMF log (per-reconnect) | Connection stability |
| auth_failure_count | Count | reason (jwt_expired/ticket_invalid/replay/lease_conflict) | EMF log (per-failure) | Security monitoring |

### 1.2 Embedded Metric Format (EMF) Configuration

```python
import json
import sys

def emit_emf_metric(
    namespace: str,
    metric_name: str,
    value: float,
    unit: str,
    dimensions: dict[str, str],
) -> None:
    """Emit CloudWatch EMF-formatted metric via stdout (captured by awslogs)."""
    emf_log = {
        "_aws": {
            "Timestamp": int(time.time() * 1000),
            "CloudWatchMetrics": [{
                "Namespace": namespace,
                "Dimensions": [list(dimensions.keys())],
                "Metrics": [{"Name": metric_name, "Unit": unit}],
            }],
        },
        metric_name: value,
        **dimensions,
    }
    print(json.dumps(emf_log), file=sys.stdout, flush=True)
```

### 1.3 AWS Service Metrics (Automatic)

| Service | Key Metrics | Namespace |
|---|---|---|
| ECS | CPUUtilization, MemoryUtilization, RunningTaskCount | AWS/ECS |
| ALB | RequestCount, TargetResponseTime, HTTPCode_Target_5XX_Count, ActiveConnectionCount | AWS/ApplicationELB |
| RDS | CPUUtilization, FreeableMemory, DatabaseConnections, ReadLatency, WriteLatency | AWS/RDS |
| S3 | NumberOfObjects, BucketSizeBytes, 4xxErrors, 5xxErrors | AWS/S3 |

---

## 2. CloudWatch Alarms

### 2.1 SLO Breach Alarms (Critical — Page On-Call)

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| interview-runtime-api-p95-latency | api_latency_ms (P95) | > 400ms | 3 datapoints in 3 min | SNS -> PagerDuty |
| interview-runtime-ws-p95-latency | ws_operation_latency_ms (P95) | > 150ms | 3 datapoints in 3 min | SNS -> PagerDuty |
| interview-runtime-error-rate | error_count / total_requests | > 1% | 3 datapoints in 5 min | SNS -> PagerDuty |
| interview-runtime-5xx-rate | ALB HTTPCode_Target_5XX_Count | > 5 in 5 min | 1 datapoint | SNS -> PagerDuty |
| interview-runtime-all-tasks-unhealthy | ALB HealthyHostCount | < 1 | 1 datapoint in 1 min | SNS -> PagerDuty |

### 2.2 Dependency Health Alarms (High — Page)

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| interview-runtime-rds-cpu | RDS CPUUtilization | > 80% | 3 datapoints in 5 min | SNS -> PagerDuty |
| interview-runtime-rds-connections | RDS DatabaseConnections | > 80 (of 100) | 3 datapoints in 5 min | SNS -> PagerDuty |
| interview-runtime-rds-free-memory | RDS FreeableMemory | < 512 MB | 3 datapoints in 5 min | SNS -> PagerDuty |
| interview-runtime-circuit-open | circuit_breaker_state (OPEN on any dependency) | Any OPEN > 5 min | 5 datapoints in 5 min | SNS -> PagerDuty |
| interview-runtime-db-pool-wait | db_pool_checkout_ms (P95) | > 100ms | 3 datapoints in 3 min | SNS -> PagerDuty |

### 2.3 Capacity Alarms (Medium — Alert Channel)

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| interview-runtime-sessions-high | active_sessions (service avg) | > 40 per task | 3 datapoints in 3 min | SNS -> Slack |
| interview-runtime-memory-high | memory_usage_mb (any task) | > 1600 MB (80%) | 2 datapoints in 2 min | SNS -> Slack |
| interview-runtime-cpu-high | ECS CPUUtilization | > 75% | 3 datapoints in 3 min | SNS -> Slack |
| interview-runtime-max-tasks | ECS RunningTaskCount | >= 8 (approaching max 10) | 1 datapoint | SNS -> Slack |
| interview-runtime-provider-latency | provider_latency_ms (P95) | > 2x expected P95 | 5 datapoints in 5 min | SNS -> Slack |

### 2.4 Security Alarms (High — Page)

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| interview-runtime-auth-failures-spike | auth_failure_count | > 50 in 5 min | 1 datapoint | SNS -> PagerDuty + Security |
| interview-runtime-waf-blocked-spike | WAF BlockedRequests | > 100 in 5 min | 1 datapoint | SNS -> Security Slack |

### 2.5 Informational Alarms (Low — Dashboard Only)

| Alarm Name | Metric | Threshold | Evaluation | Action |
|---|---|---|---|---|
| interview-runtime-frame-drops | frame_drop_rate | > 0.1% | 5 datapoints in 5 min | Dashboard annotation |
| interview-runtime-reconnects-high | reconnect_count | > 10 in 5 min | 1 datapoint | Dashboard annotation |
| interview-runtime-s3-upload-slow | s3_upload_latency_ms (P95) | > 500ms | 5 datapoints in 5 min | Dashboard annotation |

---

## 3. CloudWatch Logs

### 3.1 Log Groups

| Log Group | Retention | Source | Purpose |
|---|---|---|---|
| /ecs/interview-runtime | 30 days | ECS task stdout/stderr (structlog JSON) | Application logs |
| /aws/rds/interview-runtime | 30 days | RDS PostgreSQL logs | Database slow queries, errors |
| /aws/alb/interview-runtime | 30 days | ALB access logs (via S3 -> Logs) | Request tracing |

### 3.2 Structured Log Format

```json
{
  "timestamp": "2026-07-27T10:00:00.123Z",
  "level": "info",
  "event": "turn_completed",
  "correlation_id": "req-a1b2c3d4e5f6g7h8",
  "service": "interview-runtime",
  "version": "1.2.3",
  "task_id": "arn:aws:ecs:us-east-1:123456789012:task/debut-shared/abc123",
  "session_id": "550e8400-e29b-41d4-a716-446655440000",
  "turn_index": 3,
  "latency_ms": 2450.5,
  "stt_latency_ms": 800.2,
  "llm_latency_ms": 1200.1,
  "tts_latency_ms": 450.2
}
```

### 3.3 Log Metric Filters

| Filter Name | Pattern | Metric | Purpose |
|---|---|---|---|
| ErrorCount | `{ $.level = "error" }` | interview-runtime/log_error_count | Error rate from logs |
| AuthFailure | `{ $.event = "auth_failed" }` | interview-runtime/auth_failure_log | Auth issue detection |
| SlowQuery | `{ $.event = "operation_complete" && $.latency_ms > 1000 }` | interview-runtime/slow_operations | Latency outliers |
| CircuitOpen | `{ $.event = "circuit_breaker_state_change" && $.new_state = "open" }` | interview-runtime/circuit_open_log | Dependency failures |
| OOMWarning | `{ $.event = "memory_high" }` | interview-runtime/memory_warning | Memory pressure |
| BackpressureEvent | `{ $.event = "backpressure_triggered" }` | interview-runtime/backpressure_log | Overload detection |

### 3.4 CloudWatch Logs Insights Saved Queries

**Latency percentiles by operation (last 1 hour)**:
```
fields @timestamp, operation, latency_ms
| filter @logStream like /ecs/
| stats percentile(latency_ms, 50) as p50,
        percentile(latency_ms, 95) as p95,
        percentile(latency_ms, 99) as p99,
        count() as requests
  by operation
| sort p95 desc
```

**Error breakdown (last 1 hour)**:
```
fields @timestamp, error_type, operation, correlation_id
| filter level = "error"
| stats count() as error_count by error_type, operation
| sort error_count desc
```

**Session lifecycle trace**:
```
fields @timestamp, event, session_id, correlation_id
| filter session_id = "{session_id}"
| sort @timestamp asc
```

---

## 4. AWS X-Ray Tracing

### 4.1 Configuration

| Parameter | Value |
|---|---|
| Sampling rate | 5% of requests (adjustable) |
| Sampling rule | Default + 100% for errors |
| SDK | aws-xray-sdk-python |
| Trace header propagation | X-Amzn-Trace-Id (ALB -> ECS) |
| Subsegment annotations | session_id, operation, provider |

### 4.2 Trace Segments

| Segment Name | Type | Parent | Duration Target |
|---|---|---|---|
| interview-runtime.http.{method}.{path} | Segment (root) | ALB | Varies by endpoint |
| interview-runtime.ws.{message_type} | Segment (root) | Per WS message | Varies by operation |
| interview-runtime.db.{query_name} | Subsegment | HTTP/WS | < 10ms |
| interview-runtime.s3.put_object | Subsegment | WS | < 300ms |
| interview-runtime.bedrock.invoke_model | Subsegment | WS | < 30s (plan) / < 15s (eval) |
| interview-runtime.transcribe.stream | Subsegment | WS | Duration of STT session |
| interview-runtime.polly.synthesize | Subsegment | WS | < 5s |
| interview-runtime.d2.{operation} | Subsegment | WS/HTTP | < 10s |
| interview-runtime.auth.jwt_verify | Subsegment | HTTP/WS | < 15ms |
| interview-runtime.auth.ticket_validate | Subsegment | WS | < 50ms |

### 4.3 Service Map Integration

X-Ray service map shows:
- ALB -> interview-runtime -> RDS (PostgreSQL)
- interview-runtime -> S3
- interview-runtime -> Bedrock
- interview-runtime -> Transcribe
- interview-runtime -> Polly
- interview-runtime -> platform-api (D2)

### 4.4 Annotations and Metadata

Annotations (indexed, searchable):
- `session_id`: Interview session UUID
- `user_id`: Authenticated user UUID (hashed)
- `operation`: High-level operation name
- `error`: Boolean (true if trace has error)
- `provider`: External provider name

Metadata (not indexed, for detail):
- Request/response sizes
- Retry count
- Circuit breaker state at call time
- Cache hit/miss status

---

## 5. CloudWatch Dashboards

### 5.1 Primary Operations Dashboard: `interview-runtime-operations`

**Row 1: Service Health (4 widgets)**

| Widget | Type | Metrics |
|---|---|---|
| Service Status | Number | HealthyHostCount, RunningTaskCount |
| Error Rate (5m) | Number | error_count / total as percentage |
| P95 API Latency | Number | api_latency_ms P95 |
| Active Sessions | Number | Sum of active_sessions across tasks |

**Row 2: Latency (3 widgets)**

| Widget | Type | Metrics |
|---|---|---|
| HTTP API Latency | Line (P50/P95/P99) | api_latency_ms by endpoint |
| WebSocket Op Latency | Line (P50/P95/P99) | ws_operation_latency_ms by operation |
| Provider Latency | Line (P95) | provider_latency_ms by provider |

**Row 3: Throughput (3 widgets)**

| Widget | Type | Metrics |
|---|---|---|
| Request Rate | Line | ALB RequestCount (1-min periods) |
| Sessions Created | Line | session_created_count |
| Turns Completed | Stacked area | turn_completed_count by status |

**Row 4: Infrastructure (4 widgets)**

| Widget | Type | Metrics |
|---|---|---|
| ECS CPU/Memory | Line | CPUUtilization, MemoryUtilization |
| DB Connections | Line | DatabaseConnections, db_pool_active_connections |
| DB Pool Wait Time | Line (P95) | db_pool_checkout_ms |
| Memory per Task | Line | memory_usage_mb by task_id |

**Row 5: Dependencies (3 widgets)**

| Widget | Type | Metrics |
|---|---|---|
| Circuit Breaker States | Status (traffic light) | circuit_breaker_state per dependency |
| Provider Error Rate | Bar | error_count where provider != null |
| Reconnection Rate | Line | reconnect_count |

### 5.2 Turn Pipeline Dashboard: `interview-runtime-pipeline`

| Widget | Type | Metrics |
|---|---|---|
| Pipeline Stage Breakdown | Stacked bar | turn_pipeline_latency_ms by stage |
| STT Confidence Distribution | Histogram | stt_confidence (if emitted) |
| LLM Token Usage | Line | bedrock tokens per turn |
| TTS Generation Time | Line (P50/P95) | polly latency |
| Frame Drop Events | Annotation | frame_drop_rate > 0 |
| Audio Upload Queue Depth | Line | in-process queue size |

### 5.3 Security Dashboard: `interview-runtime-security`

| Widget | Type | Metrics |
|---|---|---|
| Auth Failures by Reason | Pie chart | auth_failure_count by reason |
| WAF Blocked Requests | Line | WAF BlockedRequests |
| Ticket Issuance Rate | Line | ticket_issuance_count |
| Rate Limit Triggers | Bar | 429 responses by endpoint |

---

## 6. Alert Routing

### 6.1 SNS Topics

| Topic | Purpose | Subscribers |
|---|---|---|
| interview-runtime-critical | SLO breach, service down | PagerDuty integration |
| interview-runtime-warning | Capacity, dependency degradation | Slack #interview-alerts |
| interview-runtime-security | Auth anomalies, WAF spikes | Slack #security-alerts + PagerDuty |
| interview-runtime-info | Dashboard annotations | Slack #interview-ops (low volume) |

### 6.2 Alarm-to-Topic Mapping

| Alarm Severity | SNS Topic | Response Time Target |
|---|---|---|
| Critical (SLO breach, all-down) | interview-runtime-critical | 5 minutes |
| High (dependency, security) | interview-runtime-critical | 15 minutes |
| Medium (capacity, performance) | interview-runtime-warning | 1 hour |
| Low (informational) | interview-runtime-info | Next business day |

### 6.3 Escalation Path

```
Level 1 (0-15 min): On-call engineer via PagerDuty
    |
    v (no ack in 15 min)
Level 2 (15-30 min): Team lead via PagerDuty escalation
    |
    v (no resolution in 1 hour)
Level 3 (1+ hour): Engineering manager + incident channel
```

---

## 7. Operational Runbook Hooks

Each critical alarm links to a runbook action:

| Alarm | Runbook Action |
|---|---|
| API P95 > 400ms | Check DB pool wait, RDS CPU, active session count, recent deployment |
| Error rate > 1% | Check error_type breakdown in Logs Insights; identify top error |
| Circuit breaker OPEN > 5min | Check provider status page; verify credentials; check quota |
| RDS connections > 80 | Check per-task pool usage; identify connection leaks; evaluate RDS Proxy |
| Memory > 80% | Check active_sessions count; verify no leak; consider graceful restart |
| All tasks unhealthy | Check ECS events; verify ECR image; check RDS availability |

---

## 8. Cost Monitoring

| Resource | Estimated Monthly Cost | Metric to Watch |
|---|---|---|
| ECS Fargate (2 tasks ARM64 24/7) | ~$45 | RunningTaskCount * hours |
| RDS db.t4g.medium Multi-AZ | ~$80 | Instance hours |
| S3 storage + requests | ~$5-15 | BucketSizeBytes, request count |
| CloudWatch (logs + metrics + alarms) | ~$20-30 | Log ingestion GB, metric count |
| NAT Gateway (data processing) | ~$30-50 | BytesProcessed |
| Bedrock (invocations) | Variable (~$20-100) | Token usage per model |
| Transcribe Streaming | Variable (~$10-50) | Stream minutes |
| Polly | Variable (~$5-20) | Character count |

Total estimated: $215-390/month at design capacity (50 sessions/day).

Budget alert configured at $500/month threshold via AWS Budgets.
