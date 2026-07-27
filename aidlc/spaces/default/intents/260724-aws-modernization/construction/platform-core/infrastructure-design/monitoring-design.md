# Monitoring Design — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-design/security-design.md` §7 (Audit Logging)
- Consumes: `construction/platform-core/nfr-design/performance-design.md` §2 (Latency Budget Enforcement)
- Consumes: `construction/platform-core/nfr-design/reliability-design.md` §1 (Circuit Breakers), §3 (Health Checks), §4 (Degradation)
- Consumes: `construction/platform-core/nfr-design/scalability-design.md` §2 (Auto-Scaling Metrics)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §2.5 (Observability), §4.7 (CloudWatch + X-Ray)

---

## 1. CloudWatch Metrics

### 1.1 Custom Application Metrics (Namespace: `platform-core`)

| Metric Name | Dimensions | Unit | Source | Purpose |
|---|---|---|---|---|
| `api.latency.p50` | operation, method | Milliseconds | ADOT/OTLP | Baseline latency tracking |
| `api.latency.p95` | operation, method | Milliseconds | ADOT/OTLP | SLO compliance (target < budget x 1.5) |
| `api.latency.p99` | operation, method | Milliseconds | ADOT/OTLP | Tail latency monitoring |
| `api.requests.total` | method, status_code | Count | ADOT/OTLP | Request volume and error rate |
| `api.errors.5xx` | operation | Count | ADOT/OTLP | Server error tracking |
| `api.errors.4xx` | operation | Count | ADOT/OTLP | Client error tracking |
| `auth.pipeline.duration` | cache_hit | Milliseconds | Custom span | Auth overhead measurement |
| `auth.errors.total` | error_code | Count | AuthGuard | Security incident detection |
| `authz.denied.total` | action, reason | Count | RoleGuard/ResourceAuth | Authorization anomaly detection |
| `identity.cache.hit_rate` | — | Percent | IdentityCacheService | Cache effectiveness |
| `ratelimit.triggered.total` | scope, key_type | Count | RateLimitGuard | Abuse detection |
| `jwks.circuit_breaker.state` | — | None (0/1/2) | JwksCacheService | JWKS health (0=CLOSED, 1=OPEN, 2=HALF_OPEN) |
| `pg.circuit_breaker.state` | — | None (0/1/2) | CircuitBreakerService | DB health |
| `redis.circuit_breaker.state` | — | None (0/1/2) | CircuitBreakerService | Cache health |
| `sqs.circuit_breaker.state` | — | None (0/1/2) | OutboxRelayService | Queue health |
| `pg.pool.total` | — | Count | pg pool events | Connection pool utilization |
| `pg.pool.idle` | — | Count | pg pool events | Available connections |
| `pg.pool.waiting` | — | Count | pg pool events | Queued acquire requests |
| `pg.pool.acquire_timeout` | — | Count | Error counter | Pool exhaustion indicator |
| `pg.query.duration` | query_name | Milliseconds | Drizzle instrumentation | Slow query detection |
| `eventloop.lag.p99` | — | Milliseconds | perf_hooks | CPU saturation detection |
| `outbox.depth` | status | Count | Periodic poll | Relay health |
| `outbox.relay.batch_size` | — | Count | OutboxRelayService | Throughput tracking |
| `outbox.relay.error` | — | Count | OutboxRelayService | Relay failure rate |
| `degradation.mode` | mode | None (0/1) | DegradationService | Active degradation tracking |
| `admin.action.total` | action_type | Count | AuditService | Admin activity monitoring |

### 1.2 AWS Service Metrics (Auto-collected)

| Service | Key Metrics | Source |
|---|---|---|
| ECS | CPUUtilization, MemoryUtilization, RunningTaskCount | CloudWatch ECS namespace |
| ALB | RequestCount, TargetResponseTime, HTTPCode_Target_5XX_Count, HealthyHostCount, UnHealthyHostCount | CloudWatch ALB namespace |
| RDS | CPUUtilization, FreeableMemory, ReadIOPS, WriteIOPS, DatabaseConnections, FreeStorageSpace, ReplicaLag | CloudWatch RDS namespace |
| ElastiCache | CurrConnections, CacheHitRate, ReplicationLag, EngineCPUUtilization | CloudWatch ElastiCache namespace |
| SQS | NumberOfMessagesSent, NumberOfMessagesReceived, ApproximateNumberOfMessagesVisible, ApproximateAgeOfOldestMessage | CloudWatch SQS namespace |

---

## 2. CloudWatch Alarms

### 2.1 Critical Alarms (Immediate Action Required)

| Alarm Name | Metric | Threshold | Period | Eval Periods | Action |
|---|---|---|---|---|---|
| `platform-core-5xx-rate-critical` | ALB HTTPCode_Target_5XX_Count / RequestCount | > 5% | 60s | 2 | SNS → PagerDuty |
| `platform-core-no-healthy-hosts` | ALB HealthyHostCount | < 1 | 60s | 1 | SNS → PagerDuty |
| `platform-core-pg-connection-exhaustion` | `pg.pool.acquire_timeout` | > 5 in 60s | 60s | 1 | SNS → PagerDuty |
| `platform-core-rds-cpu-critical` | RDS CPUUtilization | > 90% | 60s | 5 | SNS → PagerDuty |
| `platform-core-rds-storage-critical` | RDS FreeStorageSpace | < 5 GB | 300s | 1 | SNS → PagerDuty |
| `platform-core-auth-failure-spike` | `auth.errors.total` | > 50 in 5 min | 300s | 1 | SNS → PagerDuty |
| `platform-core-jwks-cb-open` | `jwks.circuit_breaker.state` | = 1 | 60s | 1 | SNS → PagerDuty |

### 2.2 Warning Alarms (Investigation Required)

| Alarm Name | Metric | Threshold | Period | Eval Periods | Action |
|---|---|---|---|---|---|
| `platform-core-5xx-rate-warning` | ALB HTTPCode_Target_5XX_Count / RequestCount | > 1% | 60s | 3 | SNS → Slack |
| `platform-core-p99-latency-breach` | `api.latency.p99` | > 500ms | 60s | 3 | SNS → Slack |
| `platform-core-p95-latency-warning` | `api.latency.p95` | > 300ms | 60s | 5 | SNS → Slack |
| `platform-core-eventloop-lag` | `eventloop.lag.p99` | > 100ms | 30s | 2 | SNS → Slack |
| `platform-core-pg-pool-waiting` | `pg.pool.waiting` | > 5 | 60s | 3 | SNS → Slack |
| `platform-core-redis-cb-open` | `redis.circuit_breaker.state` | = 1 | 60s | 1 | SNS → Slack |
| `platform-core-sqs-cb-open` | `sqs.circuit_breaker.state` | = 1 | 60s | 1 | SNS → Slack |
| `platform-core-outbox-depth` | `outbox.depth` (status=PENDING) | > 1000 | 300s | 1 | SNS → Slack |
| `platform-core-dlq-messages` | SQS DLQ ApproximateNumberOfMessagesVisible | > 0 | 60s | 1 | SNS → Slack |
| `platform-core-authz-denial-spike` | `authz.denied.total` | > 20 in 5 min | 300s | 1 | SNS → Slack |
| `platform-core-ratelimit-spike` | `ratelimit.triggered.total` | > 100 in 5 min | 300s | 1 | SNS → Slack |
| `platform-core-max-capacity` | ECS RunningTaskCount | = 8 | 60s | 3 | SNS → Slack |
| `platform-core-rds-connections-high` | RDS DatabaseConnections | > 150 | 300s | 3 | SNS → Slack |

### 2.3 Informational Alarms (Dashboard Visibility)

| Alarm Name | Metric | Threshold | Period | Action |
|---|---|---|---|---|
| `platform-core-admin-offhours` | `admin.action.total` (00:00-06:00 KST) | > 0 | 3600s | SNS → Slack |
| `platform-core-degradation-active` | `degradation.mode` (any mode) | = 1 | 60s | Dashboard highlight |
| `platform-core-cache-hit-rate-low` | `identity.cache.hit_rate` | < 70% | 300s | Dashboard highlight |
| `platform-core-rds-storage-warning` | RDS FreeStorageSpace | < 15 GB | 3600s | SNS → Slack |

---

## 3. CloudWatch Logs

### 3.1 Log Groups

| Log Group | Retention | Source | Format |
|---|---|---|---|
| `/ecs/platform-core` | 30 days | Application container (stdout/stderr) | Structured JSON |
| `/ecs/platform-core/metrics` | 7 days | ADOT collector embedded metrics | EMF JSON |
| `/ecs/platform-core/audit` | 90 days | AuditService security events | Structured JSON |
| `/aws/rds/instance/platform-core-db/postgresql` | 30 days | RDS PostgreSQL engine logs | PostgreSQL format |
| `/aws/rds/instance/platform-core-db/slowquery` | 30 days | RDS slow query log | PostgreSQL format |

### 3.2 Structured Log Format

```json
{
  "timestamp": "2026-07-28T12:00:00.000Z",
  "level": "info",
  "message": "Request completed",
  "correlationId": "550e8400-e29b-41d4-a716-446655440000",
  "traceId": "1-abc123-def456789",
  "spanId": "span123",
  "service": "platform-core",
  "version": "1.0.0",
  "environment": "shared",
  "operation": "profile.getCurrent",
  "method": "GET",
  "path": "/api/v1/profiles/me",
  "statusCode": 200,
  "durationMs": 25,
  "userId": "user-uuid-here",
  "taskId": "ecs-task-id"
}
```

### 3.3 Log Metric Filters

| Filter Name | Pattern | Metric | Purpose |
|---|---|---|---|
| `AppErrors5xx` | `{ $.statusCode >= 500 }` | `platform-core/AppErrors5xx` | Application error count |
| `AuthRejections` | `{ $.level = "warn" AND $.category = "authentication" AND $.decision = "DENIED" }` | `platform-core/AuthRejections` | Auth failure count |
| `SlowQueries` | `{ $.durationMs > 1000 AND $.operation = "db.query" }` | `platform-core/SlowQueries` | Slow query count |
| `CircuitBreakerTrips` | `{ $.message = "Circuit breaker state change" AND $.newState = "OPEN" }` | `platform-core/CircuitBreakerTrips` | CB activation count |
| `UnhandledExceptions` | `{ $.level = "error" AND $.message = "Unhandled exception" }` | `platform-core/UnhandledExceptions` | Crash/panic count |
| `MemoryWarning` | `{ $.message = "Heap usage above threshold" }` | `platform-core/MemoryWarning` | OOM risk detection |

### 3.4 Log Insights Saved Queries

```
# Top 10 slowest endpoints (last 1 hour)
fields @timestamp, operation, method, durationMs, statusCode
| filter level = "info" and durationMs > 0
| sort durationMs desc
| limit 10

# Auth failure breakdown (last 24 hours)
fields @timestamp, correlationId, error_code, source_ip
| filter category = "authentication" and decision = "DENIED"
| stats count() by error_code
| sort count desc

# Error rate by operation (last 1 hour)
fields operation, statusCode
| filter statusCode >= 500
| stats count() as errors by operation
| sort errors desc

# Circuit breaker events timeline
fields @timestamp, circuit_breaker_name, oldState, newState, reason
| filter message = "Circuit breaker state change"
| sort @timestamp desc
```

---

## 4. X-Ray Tracing Configuration

### 4.1 ADOT Collector Configuration

| Parameter | Value |
|---|---|
| Sampling rate | 5% of all requests (production) |
| Sampling rule: errors | 100% of 5xx responses |
| Sampling rule: slow | 100% of requests > 500ms |
| Sampling rule: auth failures | 100% of 401/403 responses |
| Trace ID propagation | `X-Amzn-Trace-Id` header |
| Service map | Auto-generated from instrumented calls |

### 4.2 Instrumented Components

| Component | Span Name | Key Attributes |
|---|---|---|
| HTTP request (inbound) | `HTTP {method} {route}` | `http.method`, `http.status_code`, `http.url`, `http.route` |
| Auth pipeline | `auth.pipeline` | `auth.cache_hit`, `auth.user_id`, `auth.roles` |
| JWT verification | `auth.jwt_verify` | `auth.kid`, `auth.jwks_cache_hit` |
| Identity mapping | `auth.identity_map` | `auth.source` (redis/postgresql) |
| PostgreSQL query | `db.query` | `db.statement` (parameterized), `db.operation`, `db.rows_affected` |
| Redis command | `cache.redis` | `cache.operation`, `cache.hit` |
| SQS publish | `sqs.send_message` | `sqs.queue`, `sqs.message_count` |
| JWKS fetch | `auth.jwks_fetch` | `http.status_code`, `jwks.keys_count` |
| Outbox relay | `outbox.relay` | `outbox.batch_size`, `outbox.success_count` |

### 4.3 Trace Annotations and Metadata

```typescript
// Added to every trace segment
segment.addAnnotation('userId', principal.subject);
segment.addAnnotation('operation', operationName);
segment.addAnnotation('environment', 'shared');

// Added to error traces
segment.addMetadata('error', {
  code: errorCode,
  message: sanitizedMessage,  // No PII
  correlationId: correlationId,
});
```

### 4.4 Sensitive Data Exclusion

The following are NEVER included in trace attributes or metadata:
- Authorization header values
- JWT token content
- Email addresses
- Display names
- Database credentials
- Redis AUTH tokens
- Request/response bodies containing user content

---

## 5. CloudWatch Dashboards

### 5.1 Operations Dashboard: `platform-core-operations`

| Panel | Widget Type | Metrics | Purpose |
|---|---|---|---|
| Request Rate | Time Series | `api.requests.total` by method | Traffic volume |
| Error Rate (%) | Time Series | 5xx / total x 100 | SLO compliance |
| p50/p95/p99 Latency | Time Series | `api.latency.{p50,p95,p99}` | Performance overview |
| Active Tasks | Number | ECS RunningTaskCount | Capacity status |
| ALB Healthy Hosts | Number | ALB HealthyHostCount | Availability |
| CPU Utilization | Time Series | ECS CPUUtilization (avg, max) | Scaling trigger |
| Memory Utilization | Time Series | ECS MemoryUtilization (avg, max) | OOM risk |
| Event Loop Lag | Time Series | `eventloop.lag.p99` | Saturation indicator |
| Active Alarms | Alarm Status | All CRITICAL + WARNING alarms | At-a-glance status |

### 5.2 Database Dashboard: `platform-core-database`

| Panel | Widget Type | Metrics | Purpose |
|---|---|---|---|
| RDS CPU | Time Series | RDS CPUUtilization | DB health |
| RDS Connections | Time Series | RDS DatabaseConnections | Connection pressure |
| RDS IOPS | Time Series | RDS ReadIOPS + WriteIOPS | I/O patterns |
| RDS Free Storage | Number | RDS FreeStorageSpace | Capacity planning |
| App Pool Total | Time Series | `pg.pool.total` | Pool utilization |
| App Pool Waiting | Time Series | `pg.pool.waiting` | Exhaustion indicator |
| Slow Queries | Time Series | Log metric: SlowQueries | Query performance |
| Redis Hit Rate | Time Series | `identity.cache.hit_rate` | Cache effectiveness |
| Redis Circuit Breaker | Number | `redis.circuit_breaker.state` | Cache health |

### 5.3 Security Dashboard: `platform-core-security`

| Panel | Widget Type | Metrics | Purpose |
|---|---|---|---|
| Auth Failures | Time Series | `auth.errors.total` by error_code | Attack detection |
| Authorization Denials | Time Series | `authz.denied.total` by reason | Privilege escalation attempts |
| Rate Limit Triggers | Time Series | `ratelimit.triggered.total` | Abuse patterns |
| Admin Actions | Time Series | `admin.action.total` by action_type | Admin audit |
| JWKS CB State | Number | `jwks.circuit_breaker.state` | Identity provider health |
| Off-Hours Admin | Stat | `admin.action.total` (00:00-06:00) | Suspicious activity |

### 5.4 Async Processing Dashboard: `platform-core-async`

| Panel | Widget Type | Metrics | Purpose |
|---|---|---|---|
| Outbox Depth | Time Series | `outbox.depth` by status | Relay health |
| Relay Batch Size | Time Series | `outbox.relay.batch_size` | Throughput |
| SQS Messages Sent | Time Series | SQS NumberOfMessagesSent | Producer rate |
| SQS Age of Oldest | Time Series | SQS ApproximateAgeOfOldestMessage | Consumer lag |
| DLQ Messages | Number | DLQ ApproximateNumberOfMessagesVisible | Failed events |
| SQS CB State | Number | `sqs.circuit_breaker.state` | Queue health |
| Relay Errors | Time Series | `outbox.relay.error` | Failure rate |

---

## 6. Alert Routing

### 6.1 SNS Topics

| Topic | Purpose | Subscribers |
|---|---|---|
| `platform-core-critical` | Service-impacting issues requiring immediate response | PagerDuty integration endpoint |
| `platform-core-warning` | Issues requiring investigation within 1 hour | Slack #platform-alerts channel |
| `platform-core-info` | Informational; no action required | Slack #platform-monitoring channel |

### 6.2 Alert Escalation Path

```
Level 1 (WARNING): Slack notification → Team acknowledges within 1 hour
Level 2 (CRITICAL): PagerDuty page → On-call responds within 15 minutes
Level 3 (ESCALATION): PagerDuty escalation → Project owner notified after 30 minutes unacknowledged
```

### 6.3 Alert Suppression Rules

| Scenario | Suppression | Rationale |
|---|---|---|
| Deployment in progress | Suppress unhealthy-host for 5 min | Tasks cycling during rolling update |
| Scheduled maintenance | Suppress all non-critical for window duration | Expected downtime |
| Circuit breaker recovery | Suppress after CLOSED transition for 2 min | Avoid flap noise |

---

## 7. SLO Monitoring

### 7.1 Service Level Objectives

| SLO | Target | Measurement | Error Budget |
|---|---|---|---|
| Availability | 99.5% (30-day rolling) | (1 - 5xx_count / total_count) x 100 | 3.6 hours/month |
| Latency (p95) | < 300ms for authenticated endpoints | CloudWatch metric `api.latency.p95` | 5% of requests may exceed |
| Latency (p99) | < 500ms for authenticated endpoints | CloudWatch metric `api.latency.p99` | 1% of requests may exceed |
| Auth latency (p95) | < 50ms (cache hit path) | `auth.pipeline.duration` where cache_hit=true | 5% of auth checks may exceed |

### 7.2 Error Budget Calculation

Published weekly via CloudWatch Insights query:

```
# Weekly error budget consumption
fields @timestamp, statusCode
| filter statusCode >= 500
| stats count() as errors by bin(1h)
| sort @timestamp asc
```

Dashboard widget shows: budget consumed (%), budget remaining (hours), burn rate (errors/hour).

---

## 8. Operational Runbook Integration

### 8.1 Alarm-to-Runbook Mapping

| Alarm | Runbook | First Action |
|---|---|---|
| `platform-core-5xx-rate-critical` | Check ECS task logs for unhandled exceptions; verify RDS connectivity | `aws logs tail /ecs/platform-core --filter-pattern '{ $.statusCode >= 500 }'` |
| `platform-core-no-healthy-hosts` | Check ECS service events; verify deployment status; check health endpoint | `aws ecs describe-services --cluster platform-core-cluster --services platform-core-service` |
| `platform-core-pg-connection-exhaustion` | Check for long-running queries; verify RDS status; consider scale-out | `SELECT * FROM pg_stat_activity WHERE state != 'idle' ORDER BY duration DESC LIMIT 10;` |
| `platform-core-jwks-cb-open` | Verify Cognito endpoint reachability; check NAT Gateway status | `curl -s https://cognito-idp.us-east-1.amazonaws.com/{pool}/.well-known/jwks.json` |
| `platform-core-dlq-messages` | Inspect DLQ messages; identify failure pattern; reprocess if appropriate | `aws sqs receive-message --queue-url {dlq-url} --max-number-of-messages 5` |
