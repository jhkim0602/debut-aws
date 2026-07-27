# Monitoring Design — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-design/performance-design.md` | Latency budgets, P50/P95/P99 targets, alerting thresholds |
| `construction/job-application-tracking/nfr-design/reliability-design.md` | Circuit breaker observability, health check design, failover detection |
| `construction/job-application-tracking/nfr-design/scalability-design.md` | Auto-scaling metrics, pool utilization, queue depth |
| `construction/job-application-tracking/nfr-design/security-design.md` | Security audit events, auth failures, ownership violations |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | OpenTelemetry SDK, X-Ray integration, CloudWatch |

---

## 1. CloudWatch Metrics

### 1.1 Custom Metrics Namespace

**Namespace**: `platform-api/job-tracking`

| Metric Name | Unit | Dimensions | Emission Frequency |
|---|---|---|---|
| `api.latency` | Milliseconds | `operation`, `statusCode` | Per request |
| `api.request.count` | Count | `operation`, `statusCode` | Per request |
| `api.error.count` | Count | `operation`, `errorCode` | Per error |
| `db.query.duration` | Milliseconds | `queryType` (select/insert/update/delete) | Per query |
| `db.pool.active` | Count | None | Every 15s |
| `db.pool.waiting` | Count | None | Every 15s |
| `db.pool.idle` | Count | None | Every 15s |
| `circuit_breaker.state` | None (dimension value) | `name`, `state` (closed/open/half_open) | On state change |
| `circuit_breaker.rejected` | Count | `name` | Per rejection |
| `s3.operation.duration` | Milliseconds | `operation` (put/get/delete/head) | Per operation |
| `sqs.send.duration` | Milliseconds | `queue` | Per send |
| `sqs.send.failure` | Count | `queue`, `errorType` | Per failure |
| `import.job.duration` | Milliseconds | `status` (completed/failed) | Per job completion |
| `auth.token.validated` | Count | None | Sampled 5% |
| `auth.token.rejected` | Count | `reason` | Per rejection |
| `ownership.violation` | Count | `resourceType` | Per violation |
| `background_job.duration` | Milliseconds | `jobType` | Per execution |
| `background_job.items_processed` | Count | `jobType` | Per execution |

### 1.2 EMF (Embedded Metric Format) Integration

Application logs emit metrics in CloudWatch Embedded Metric Format for zero-latency metric publication:

```json
{
  "_aws": {
    "Timestamp": 1722081600000,
    "CloudWatchMetrics": [{
      "Namespace": "platform-api/job-tracking",
      "Dimensions": [["operation", "statusCode"]],
      "Metrics": [
        { "Name": "api.latency", "Unit": "Milliseconds" }
      ]
    }]
  },
  "operation": "GET /postings/:id",
  "statusCode": "200",
  "api.latency": 14.5
}
```

---

## 2. CloudWatch Alarms

### 2.1 SLO Breach Alarms

| Alarm Name | Metric | Threshold | Period | Datapoints | Severity | Action |
|---|---|---|---|---|---|---|
| `platform-api-p95-latency-breach` | api.latency P95 | > 500ms | 5 min | 2/3 | Critical | SNS: ops-critical |
| `platform-api-p99-latency-breach` | api.latency P99 | > 800ms | 3 min | 2/3 | Critical | SNS: ops-critical |
| `platform-api-error-rate-high` | api.error.count / api.request.count | > 5% | 5 min | 3/3 | Critical | SNS: ops-critical |
| `platform-api-5xx-rate` | ALB HTTPCode_Target_5XX_Count | > 10/min | 1 min | 3/5 | Warning | SNS: ops-warning |

### 2.2 Infrastructure Alarms

| Alarm Name | Metric | Threshold | Period | Severity | Action |
|---|---|---|---|---|---|
| `rds-cpu-high` | RDS CPUUtilization | > 80% | 10 min | Warning | SNS: ops-warning |
| `rds-connections-high` | RDS DatabaseConnections | > 180 | 5 min | Critical | SNS: ops-critical |
| `rds-freeable-memory-low` | RDS FreeableMemory | < 256 MB | 5 min | Warning | SNS: ops-warning |
| `rds-free-storage-low` | RDS FreeStorageSpace | < 5 GB | 15 min | Warning | SNS: ops-warning |
| `rds-read-latency-high` | RDS ReadLatency | > 20ms | 5 min | Warning | SNS: ops-warning |
| `ecs-cpu-high` | ECS CPUUtilization | > 85% | 5 min | Warning | SNS: ops-warning |
| `ecs-memory-high` | ECS MemoryUtilization | > 85% | 5 min | Warning | SNS: ops-warning |
| `nat-gateway-error` | NAT ErrorPortAllocation | > 0 | 5 min | Warning | SNS: ops-warning |

### 2.3 Application Health Alarms

| Alarm Name | Metric | Threshold | Period | Severity | Action |
|---|---|---|---|---|---|
| `db-circuit-breaker-open` | circuit_breaker.state{name=database,state=open} | > 0 | 1 min | Critical | SNS: ops-critical |
| `s3-circuit-breaker-open` | circuit_breaker.state{name=s3,state=open} | > 0 | 1 min | Warning | SNS: ops-warning |
| `db-pool-exhaustion` | db.pool.waiting | > 0 for 60s | 1 min | Critical | SNS: ops-critical |
| `db-pool-utilization-high` | db.pool.active / 20 (max) | > 80% | 2 min | Warning | Auto-scale trigger |
| `auth-rejection-spike` | auth.token.rejected | > 50/min | 1 min | Warning | SNS: ops-warning |
| `ownership-violation-spike` | ownership.violation | > 10/min | 1 min | Warning | SNS: security-alerts |
| `import-dlq-non-empty` | SQS ApproximateNumberOfMessagesVisible (DLQ) | > 0 | 1 min | Warning | SNS: ops-warning |
| `import-queue-depth-high` | SQS ApproximateNumberOfMessagesVisible | > 50 | 5 min | Warning | SNS: ops-warning |
| `import-oldest-message-age` | SQS ApproximateAgeOfOldestMessage | > 300s | 5 min | Warning | SNS: ops-warning |

### 2.4 Background Job Alarms

| Alarm Name | Metric | Threshold | Period | Severity |
|---|---|---|---|---|
| `draft-expiration-failure` | background_job.duration{jobType=expire-drafts} absent | Missing for 2h | 2 hours | Warning |
| `rejected-cleanup-failure` | background_job.duration{jobType=cleanup-rejected} absent | Missing for 26h | 26 hours | Warning |
| `folder-reconcile-failure` | background_job.duration{jobType=reconcile-folders} absent | Missing for 8h | 8 hours | Warning |

---

## 3. CloudWatch Logs

### 3.1 Log Groups

| Log Group | Source | Retention | Purpose |
|---|---|---|---|
| `/ecs/platform-api` | Application container stdout | 30 days | Application logs (structured JSON) |
| `/ecs/platform-api/otel-collector` | OTel sidecar container | 7 days | Collector diagnostics |
| `/ecs/platform-api/security` | Metric filter extraction | 90 days | Security event audit trail |
| `aws-waf-logs-platform-api` | WAF | 30 days | WAF rule matches and blocks |
| `/aws/rds/instance/platform-db/postgresql` | RDS PostgreSQL logs | 7 days | Slow queries, connection errors |

### 3.2 Structured Log Format

```json
{
  "timestamp": "2026-07-28T10:30:00.000Z",
  "level": "INFO",
  "service": "platform-api",
  "module": "job-tracking",
  "operation": "createPosting",
  "correlationId": "550e8400-e29b-41d4-a716-446655440000",
  "traceId": "1-abc123-def456789012345678901234",
  "userId": "usr_xxxxxxxx",
  "duration": 25,
  "statusCode": 201,
  "message": "Job posting created successfully"
}
```

### 3.3 Log Metric Filters

| Filter Name | Pattern | Metric | Purpose |
|---|---|---|---|
| `SecurityEvents` | `{ $.event = "auth.*" || $.event = "authz.*" || $.event = "security.*" }` | `security.events.count` | Route security events to 90-day log group |
| `ErrorEvents` | `{ $.level = "ERROR" }` | `application.errors.count` | Error rate tracking |
| `SlowQueries` | `{ $.module = "database" && $.duration > 3000 }` | `db.slow_queries.count` | Slow query detection |
| `CircuitBreakerTrips` | `{ $.event = "circuit_breaker.state_change" && $.to = "open" }` | `circuit_breaker.trips.count` | Immediate visibility of breaker trips |
| `OwnershipViolations` | `{ $.event = "authz.ownership_violation" }` | `security.ownership_violations.count` | Security incident detection |

### 3.4 CloudWatch Insights Saved Queries

| Query Name | Purpose | Query |
|---|---|---|
| Slow API Calls | Find requests > 500ms | `filter duration > 500 | stats count(*) by operation, bin(5m)` |
| Auth Failures | Authentication rejection analysis | `filter event like /auth.token_rejected/ | stats count(*) by reason, bin(1h)` |
| Error Breakdown | Error classification | `filter level = "ERROR" | stats count(*) by module, errorCode, bin(15m)` |
| User Activity | Requests per user (sampled) | `filter userId != "" | stats count(*) as requests by userId | sort requests desc | limit 20` |
| Circuit Breaker History | Breaker state transitions | `filter event like /circuit_breaker/ | display timestamp, name, from, to` |

---

## 4. AWS X-Ray Tracing

### 4.1 Tracing Configuration

| Property | Value |
|---|---|
| SDK | @opentelemetry/sdk-node + auto-instrumentations-node |
| Exporter | OTLP HTTP to localhost:4318 (ADOT sidecar) |
| Backend | AWS X-Ray (via ADOT exporter) |
| Service name | `platform-api` |
| Sampling (normal traffic) | 5% |
| Sampling (errors) | 100% |
| Sampling (slow requests > 1s) | 100% |

### 4.2 Instrumented Spans

| Span Name | Attributes | Parent |
|---|---|---|
| `HTTP {method} {route}` | `http.method`, `http.route`, `http.status_code`, `user.id` | Root |
| `auth.validate` | `auth.issuer`, `auth.result` | HTTP span |
| `validation.pipe` | `validation.errors` (count) | HTTP span |
| `service.{operation}` | `service.name`, `operation` | HTTP span |
| `db.query` | `db.system=postgresql`, `db.operation`, `db.statement` (sanitized) | Service span |
| `s3.{operation}` | `s3.bucket`, `s3.key`, `s3.operation` | Service span |
| `sqs.sendMessage` | `sqs.queue`, `sqs.messageId` | Service span |
| `circuit_breaker.execute` | `cb.name`, `cb.state`, `cb.result` | Service span |

### 4.3 Trace Propagation

```
Browser (no tracing) --> ALB --> ECS Task (root span created)
                                  |
                                  +-- DB query spans
                                  +-- S3 operation spans
                                  +-- SQS send spans
                                  +-- Cross-module call spans
```

The correlation ID from `X-Correlation-Id` header is attached to X-Ray traces as annotation for cross-reference with application logs.

---

## 5. Dashboards

### 5.1 Operations Dashboard: "Job Tracking - Operations"

| Panel | Visualization | Metrics |
|---|---|---|
| API Latency (P50/P95/P99) | Line chart, 5-min granularity | `api.latency` percentiles by operation |
| Request Rate | Stacked area | `api.request.count` by statusCode |
| Error Rate (%) | Line + threshold | (5xx count / total count) * 100 |
| Active ECS Tasks | Number + line | ECS DesiredCount vs RunningCount |
| CPU Utilization (per task) | Line chart | ECS CPUUtilization |
| Memory Utilization (per task) | Line chart | ECS MemoryUtilization |
| DB Connection Pool | Stacked area | `db.pool.active`, `db.pool.idle`, `db.pool.waiting` |
| RDS CPU / Connections | Dual axis | RDS CPUUtilization, DatabaseConnections |
| Circuit Breaker States | Status indicator | `circuit_breaker.state` per name |
| ALB Healthy Hosts | Number | ALB HealthyHostCount |

### 5.2 Performance Dashboard: "Job Tracking - Performance"

| Panel | Visualization | Metrics |
|---|---|---|
| Latency by Operation | Heatmap | `api.latency` per operation (P50, P95) |
| DB Query Latency | Line chart | `db.query.duration` P50/P95 by queryType |
| S3 Operation Latency | Line chart | `s3.operation.duration` by operation |
| Slow Queries (> 3s) | Counter | `db.slow_queries.count` |
| Connection Pool Utilization (%) | Gauge | active/max * 100 |
| Import Job Duration | Bar chart | `import.job.duration` P50/P95 |
| SQS Queue Depth | Line chart | ApproximateNumberOfMessagesVisible |
| SQS Oldest Message Age | Line chart | ApproximateAgeOfOldestMessage |

### 5.3 Security Dashboard: "Job Tracking - Security"

| Panel | Visualization | Metrics |
|---|---|---|
| Auth Rejections | Bar chart | `auth.token.rejected` by reason |
| Ownership Violations | Counter + line | `ownership.violation` by resourceType |
| WAF Blocks | Stacked bar | WAF BlockedRequests by rule |
| Rate Limit Hits | Line chart | WAF rate-based rule triggers |
| SSRF Blocks | Counter | `security.ssrf_blocked` count |
| Failed Login Trend | Line chart | `auth.token.rejected` rate over 24h |

### 5.4 Reliability Dashboard: "Job Tracking - Reliability"

| Panel | Visualization | Metrics |
|---|---|---|
| Service Availability (%) | Single stat | (1 - 5xx/total) * 100, 30-day rolling |
| Circuit Breaker Trips (24h) | Timeline | State change events |
| Health Check Failures | Counter | ALB UnHealthyHostCount |
| DLQ Message Count | Number (red if > 0) | SQS DLQ ApproximateNumberOfMessagesVisible |
| RDS Failover Events | Event list | RDS event subscription |
| Deployment Status | Timeline | ECS deployment events |
| Background Job Last Success | Table | Per job type, last successful timestamp |
| Backup Status | Table | RDS snapshot availability |

---

## 6. Alert Routing

### 6.1 SNS Topics

| Topic | Purpose | Subscribers |
|---|---|---|
| `ops-critical` | Service-affecting issues requiring immediate attention | On-call (PagerDuty/email) |
| `ops-warning` | Degradation signals requiring investigation within 1h | Team channel (Slack/email) |
| `security-alerts` | Security-relevant events | Security team + ops channel |
| `deployment-notifications` | Deployment start/complete/rollback | Team channel |

### 6.2 Escalation Matrix

| Severity | Response Time | Notification | Examples |
|---|---|---|---|
| Critical | < 15 minutes | PagerDuty page + Slack | P95 > 500ms, DB circuit open, error rate > 5% |
| Warning | < 1 hour | Slack channel | High CPU, pool utilization, DLQ non-empty |
| Info | Next business day | Dashboard only | Successful deployments, background job completions |

### 6.3 Alarm Composite Rules

| Composite Alarm | Components | Purpose |
|---|---|---|
| `platform-api-service-down` | p95-latency-breach AND error-rate-high | Confirms actual service degradation (not transient) |
| `platform-api-capacity-critical` | ecs-cpu-high AND db-pool-exhaustion | Infrastructure saturation requiring immediate scale action |
| `platform-api-data-risk` | rds-connections-high AND rds-cpu-high | Database at capacity; risk of connection rejection |

---

## 7. Operational Runbook Triggers

| Alert | Runbook Action |
|---|---|
| `db-circuit-breaker-open` | Check RDS events for failover; verify DNS resolution; check pg connection from bastion; wait for auto-recovery (30s) |
| `db-pool-exhaustion` | Check for long-running queries (`pg_stat_activity`); check for leaked connections; scale out ECS tasks if load-driven |
| `platform-api-p95-latency-breach` | Check X-Ray for slow spans; check RDS metrics; check for missing indexes; verify no full table scans |
| `import-dlq-non-empty` | Inspect DLQ messages for error pattern; check URL fetch failures; redrive if transient; fix and redeploy if bug |
| `auth-rejection-spike` | Check JWKS endpoint availability; verify Cognito status; check for token clock skew; check for credential stuffing pattern |
| `ownership-violation-spike` | Check for enumeration attack pattern; verify no authorization bypass; consider temporary IP block via WAF |
