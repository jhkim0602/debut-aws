# Monitoring Design — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Performance Design | `construction/resume-document/nfr-design/performance-design.md` |
| Reliability Design | `construction/resume-document/nfr-design/reliability-design.md` |
| Scalability Design | `construction/resume-document/nfr-design/scalability-design.md` |
| Security Design | `construction/resume-document/nfr-design/security-design.md` |
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |

---

## 1. CloudWatch Metrics

### 1.1 Custom Metrics Namespace: `AWSDebut/ResumeDocument`

| Metric Name | Type | Unit | Dimensions | Emission Rate | Purpose |
|---|---|---|---|---|---|
| `RequestCount` | Counter | Count | Endpoint, Method, StatusCode | Per request | Traffic volume |
| `RequestDuration` | Histogram | Milliseconds | Endpoint, Method | Per request | Latency tracking (P50/P95/P99) |
| `ErrorCount` | Counter | Count | Endpoint, ErrorCode | Per error | Error rate monitoring |
| `DBConnectionPoolActive` | Gauge | Count | TaskId | Every 10s | Pool pressure detection |
| `DBConnectionPoolIdle` | Gauge | Count | TaskId | Every 10s | Available capacity |
| `DBConnectionPoolWaiting` | Gauge | Count | TaskId | Every 10s | Immediate scale signal |
| `DBConnectionAcquireTime` | Histogram | Milliseconds | TaskId | Per acquisition | Connection wait time |
| `DBQueryDuration` | Histogram | Milliseconds | QueryType | Per query | Slow query detection |
| `CircuitBreakerState` | Gauge | None (0/1/2) | Dependency | On state change | Fault isolation status |
| `CircuitBreakerRejections` | Counter | Count | Dependency | Per rejection | Dependency impact |
| `ActiveCoachStreams` | Gauge | Count | TaskId | On connect/disconnect | Stream capacity |
| `DispatchSemaphoreUtilization` | Gauge | Percent | TaskId | Per request | Back-pressure indicator |
| `ResumeCount` | Gauge | Count | UserId (hashed) | Per create/delete | Limit enforcement |
| `ExportDispatched` | Counter | Count | TemplateId | Per dispatch | Export volume |
| `LockTimeoutReconciled` | Counter | Count | — | Per reconciler run | Stale lock detection |
| `RateLimitExceeded` | Counter | Count | LimitName | Per violation | Abuse detection |
| `JWKSCacheHitRate` | Gauge | Percent | — | Every 60s | Auth cache efficiency |
| `SnapshotCleanupRows` | Counter | Count | — | Per cleanup run | Retention effectiveness |

### 1.2 ALB Metrics (AWS-Managed)

| Metric | Statistic | Purpose |
|---|---|---|
| `TargetResponseTime` | P50, P95, P99, Avg | End-to-end latency |
| `HTTPCode_Target_2XX_Count` | Sum | Success rate |
| `HTTPCode_Target_4XX_Count` | Sum | Client error rate |
| `HTTPCode_Target_5XX_Count` | Sum | Server error rate |
| `RequestCount` | Sum | Total traffic |
| `ActiveConnectionCount` | Avg | Connection load |
| `HealthyHostCount` | Min | Capacity indicator |
| `UnHealthyHostCount` | Max | Health status |

### 1.3 RDS Metrics (AWS-Managed, Enhanced Monitoring)

| Metric | Statistic | Purpose |
|---|---|---|
| `CPUUtilization` | Avg, Max | Compute pressure |
| `FreeableMemory` | Min | Memory pressure |
| `DatabaseConnections` | Max | Connection budget |
| `ReadIOPS` / `WriteIOPS` | Sum | I/O volume |
| `ReadLatency` / `WriteLatency` | Avg, P99 | Storage latency |
| `FreeStorageSpace` | Min | Storage headroom |
| `ReplicaLag` (if read replica added) | Max | Replication health |

---

## 2. CloudWatch Alarms

### 2.1 SLO Breach Alarms (P1 — Critical)

| Alarm Name | Metric | Condition | Period | Evaluation | Action |
|---|---|---|---|---|---|
| `resume-doc-high-error-rate` | Target 5XX / Total Requests | > 1% | 5 min | 1 period | SNS → PagerDuty P1 |
| `resume-doc-error-budget-burn` | Composite: 5XX rate > 5x normal burn | > 10% budget in 1 hour | 1 hour | 1 period | SNS → PagerDuty P1 |
| `resume-doc-rds-failover` | RDS Event: `failover-started` | Any occurrence | — | — | SNS → PagerDuty P1 |

### 2.2 Latency Alarms (P2 — High)

| Alarm Name | Metric | Condition | Period | Evaluation | Action |
|---|---|---|---|---|---|
| `resume-doc-p99-latency-high` | `TargetResponseTime` P99 | > 500ms | 5 min | 2 consecutive | SNS → PagerDuty P2 |
| `resume-doc-p95-latency-warn` | `TargetResponseTime` P95 | > 200ms | 5 min | 3 consecutive | SNS → Slack warning |
| `resume-doc-db-query-slow` | `DBQueryDuration` P99 | > 100ms | 5 min | 2 consecutive | SNS → Slack warning |

### 2.3 Capacity Alarms (P2 — High)

| Alarm Name | Metric | Condition | Period | Evaluation | Action |
|---|---|---|---|---|---|
| `resume-doc-pool-exhausted` | `DBConnectionPoolWaiting` | > 0 for 2 min | 1 min | 2 consecutive | SNS → PagerDuty P2 + scale trigger |
| `resume-doc-pool-pressure` | `DBConnectionPoolActive` | > 8 (80%) for 2 min | 1 min | 2 consecutive | SNS → Slack warning |
| `resume-doc-rds-connections-high` | RDS `DatabaseConnections` | > 70 (80% of 87) | 5 min | 2 consecutive | SNS → PagerDuty P2 |
| `resume-doc-rds-cpu-high` | RDS `CPUUtilization` | > 80% | 5 min | 3 consecutive | SNS → Slack warning |
| `resume-doc-memory-high` | ECS `MemoryUtilization` | > 85% | 5 min | 2 consecutive | SNS → PagerDuty P2 |
| `resume-doc-rds-storage-low` | RDS `FreeStorageSpace` | < 10 GB | 5 min | 1 period | SNS → Slack warning |

### 2.4 Reliability Alarms (P2/P3)

| Alarm Name | Metric | Condition | Period | Evaluation | Action |
|---|---|---|---|---|---|
| `resume-doc-circuit-open` | `CircuitBreakerState` | = 2 (OPEN) | 1 min | 1 period | SNS → PagerDuty P2 |
| `resume-doc-unhealthy-tasks` | ALB `UnHealthyHostCount` | > 0 | 1 min | 2 consecutive | SNS → PagerDuty P2 |
| `resume-doc-lock-timeout` | `LockTimeoutReconciled` | > 0 | 5 min | 1 period | SNS → Slack P3 |
| `resume-doc-export-failure-rate` | Export errors / dispatches | > 10% | 15 min | 2 consecutive | SNS → Slack P3 |

### 2.5 Security Alarms (P2)

| Alarm Name | Metric | Condition | Period | Evaluation | Action |
|---|---|---|---|---|---|
| `resume-doc-auth-failures-spike` | Log metric filter: `auth.token_rejected` | > 50 in 5 min | 5 min | 1 period | SNS → PagerDuty P2 |
| `resume-doc-cross-user-attempt` | Log metric filter: `authz.cross_user_attempt` | > 0 | 1 min | 1 period | SNS → PagerDuty P2 |
| `resume-doc-rate-limit-spike` | `RateLimitExceeded` | > 20 in 5 min | 5 min | 1 period | SNS → Slack warning |

---

## 3. CloudWatch Logs

### 3.1 Log Groups

| Log Group | Retention | Purpose |
|---|---|---|
| `/ecs/platform-api` | 30 days | Application logs (structured JSON) |
| `/ecs/platform-api/otel` | 7 days | OTel collector operational logs |
| `/aws/rds/instance/platform-api-db/postgresql` | 30 days | RDS PostgreSQL engine logs |
| `/aws/rds/instance/platform-api-db/upgrade` | 90 days | RDS upgrade logs |

### 3.2 Log Format (Application)

```json
{
  "timestamp": "2026-07-28T12:00:00.000Z",
  "level": "INFO",
  "service": "platform-api",
  "module": "resume-document",
  "correlationId": "req-abc-123",
  "traceId": "1-abc-def-ghi",
  "spanId": "span-123",
  "event": "resume.created",
  "userId": "user-uuid",
  "resourceId": "resume-uuid",
  "durationMs": 45,
  "metadata": {}
}
```

### 3.3 Log Metric Filters

| Filter Name | Pattern | Metric | Namespace |
|---|---|---|---|
| `AuthTokenRejected` | `{ $.event = "auth.token_rejected" }` | `AuthTokenRejected` | AWSDebut/ResumeDocument |
| `AuthzAccessDenied` | `{ $.event = "authz.access_denied" }` | `AuthzAccessDenied` | AWSDebut/ResumeDocument |
| `CrossUserAttempt` | `{ $.event = "authz.cross_user_attempt" }` | `CrossUserAttempt` | AWSDebut/ResumeDocument |
| `ServerErrors` | `{ $.level = "ERROR" && $.module = "resume-document" }` | `ApplicationErrors` | AWSDebut/ResumeDocument |
| `SecretRotation` | `{ $.event = "secret.rotation_detected" }` | `SecretRotationEvents` | AWSDebut/ResumeDocument |
| `SlowQuery` | `{ $.event = "db.query" && $.durationMs > 100 }` | `SlowQueries` | AWSDebut/ResumeDocument |

### 3.4 CloudWatch Logs Insights Saved Queries

| Query Name | Purpose |
|---|---|
| `resume-doc-errors-by-type` | Group errors by event/code in time window |
| `resume-doc-slow-requests` | Requests exceeding P95 latency budget |
| `resume-doc-auth-failures` | Authentication/authorization failures with context |
| `resume-doc-lock-operations` | Lock acquire/release/timeout audit trail |
| `resume-doc-export-lifecycle` | Export dispatch → completion lifecycle |

---

## 4. AWS X-Ray Tracing

### 4.1 Configuration

| Parameter | Value |
|---|---|
| SDK | OpenTelemetry SDK with OTLP exporter to AWS X-Ray |
| Sampling rule (default) | 5% of requests; 1 req/s reservoir |
| Sampling rule (errors) | 100% of fault responses |
| Sampling rule (slow) | 100% of requests > 500ms |
| Propagation | W3C TraceContext headers |
| Service map | Auto-generated (platform-api → RDS, S3) |

### 4.2 Custom Span Instrumentation

| Span Name | Trigger | Attributes |
|---|---|---|
| `resume.create` | ResumeDocumentService.create() | userId, resumeId, idempotencyKey |
| `resume.update` | ResumeDocumentService.update() | resumeId, baseRevision, newRevision |
| `resume.setActive` | ResumeDocumentService.setActive() | resumeId, previousActiveId |
| `resume.export.dispatch` | ResumeDocumentService.export() | resumeId, templateId, jobId |
| `resume.lock.acquire` | Lock operation | resumeId, jobId, lockKind |
| `resume.lock.release` | Unlock operation | resumeId, jobId, reason |
| `db.query` | Drizzle query execution | queryType, table, durationMs |
| `circuit_breaker.call` | Cross-module call via circuit breaker | dependency, state, success |
| `s3.presign` | S3PresignService operations | bucket, key, operation |
| `coach.stream` | Coach stream lifecycle | resumeId, streamDuration |

### 4.3 X-Ray Groups and Annotations

| Group | Filter Expression | Purpose |
|---|---|---|
| `platform-api-errors` | `fault = true` | Error investigation |
| `platform-api-slow` | `responsetime > 0.5` | Performance analysis |
| `resume-exports` | `annotation.operation = "export"` | Export pipeline tracing |

---

## 5. CloudWatch Dashboards

### 5.1 Dashboard: `ResumeDocument-Operations`

**Layout**: 4 columns x 6 rows

| Row | Panel 1 | Panel 2 | Panel 3 | Panel 4 |
|---|---|---|---|---|
| 1 | Request Rate (RPS) | Error Rate (%) | P50/P95/P99 Latency | Active Tasks |
| 2 | Status Code Distribution (2xx/4xx/5xx) | Top Error Codes | Endpoint Latency Breakdown | Health Status |
| 3 | DB Pool Active/Idle/Waiting | DB Query Duration P95 | RDS CPU% | RDS Connections |
| 4 | Circuit Breaker States | Export Dispatch Rate | Export Failure Rate | Active Coach Streams |
| 5 | Lock Timeout Events | Rate Limit Violations | Auth Failures | Cross-User Attempts |
| 6 | ECS CPU/Memory | Scaling Events | Cost (daily estimate) | Storage Used |

### 5.2 Dashboard: `ResumeDocument-Scaling`

| Panel | Metrics | Purpose |
|---|---|---|
| Task Count (Desired vs Running) | ECS DesiredCount, RunningCount | Verify scaling response |
| CPU Utilization per Task | Per-task CPU% | Even load distribution |
| Request Count per Target | ALB metric | Load balancing verification |
| DB Connection Pool per Task | Active/Idle per TaskId | Connection budget tracking |
| Scaling Events Timeline | Scale-out/in events | Audit scaling decisions |
| P99 vs Scale Events | Latency overlaid with scale actions | Correlation analysis |

### 5.3 Dashboard: `ResumeDocument-Security`

| Panel | Metrics | Purpose |
|---|---|---|
| Auth Token Rejections | By reason (expired/invalid/wrong-aud) | Attack detection |
| Authorization Denials | By resource type | Access control verification |
| Rate Limit Violations | By limit name and user | Abuse patterns |
| Secret Rotation Events | Timeline | Rotation health |
| Cross-User Access Attempts | Count + details | Security incident detection |

---

## 6. Alert Routing

### 6.1 SNS Topics

| Topic | Purpose | Subscribers |
|---|---|---|
| `platform-api-critical` | P1 alerts (service down, data at risk) | PagerDuty integration |
| `platform-api-high` | P2 alerts (degraded, action needed) | PagerDuty + Slack #alerts |
| `platform-api-warning` | P3 alerts (attention, no immediate action) | Slack #monitoring |
| `platform-api-security` | Security events | Slack #security + PagerDuty P2 |

### 6.2 Alert Escalation Policy

| Severity | Initial Response | Escalation (15 min no-ack) | Resolution SLA |
|---|---|---|---|
| P1 (Critical) | Page on-call immediately | Escalate to team lead | 30 min response, 4h resolution |
| P2 (High) | Notify on-call + Slack | Page on-call if no ack | 1h response, 8h resolution |
| P3 (Warning) | Slack notification only | No escalation | Next business day |

### 6.3 Alert Suppression Rules

| Rule | Condition | Action |
|---|---|---|
| Deployment window | Active ECS deployment in progress | Suppress P3 latency warnings for 10 min |
| Known maintenance | RDS maintenance window active | Suppress RDS connection alerts |
| Dependency cascade | Upstream circuit breaker OPEN | Annotate downstream 503 alerts |

---

## 7. Operational Runbook Integration

### 7.1 Alarm-to-Runbook Mapping

| Alarm | Runbook | Key Steps |
|---|---|---|
| `resume-doc-high-error-rate` | `runbook-high-error-rate.md` | Check X-Ray service map, identify failing dependency, check circuit breakers |
| `resume-doc-p99-latency-high` | `runbook-latency.md` | Check DB pool, slow queries, check if scaling needed |
| `resume-doc-pool-exhausted` | `runbook-db-pool.md` | Verify task count, check for connection leaks, consider RDS Proxy |
| `resume-doc-circuit-open` | `runbook-circuit-breaker.md` | Identify failed dependency, check health, verify recovery |
| `resume-doc-rds-failover` | `runbook-rds-failover.md` | Verify application recovery, check data integrity, monitor latency |
| `resume-doc-auth-failures-spike` | `runbook-auth-spike.md` | Check Cognito health, verify JWKS, look for attack patterns |
