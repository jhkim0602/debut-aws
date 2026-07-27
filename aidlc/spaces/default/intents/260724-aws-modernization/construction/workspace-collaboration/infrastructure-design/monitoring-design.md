# Monitoring Design — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Reliability Design | `construction/workspace-collaboration/nfr-design/reliability-design.md` | §3 Health checks, §4 Degradation |
| Performance Design | `construction/workspace-collaboration/nfr-design/performance-design.md` | §2 Latency budgets, §6 Event loop protection |
| Security Design | `construction/workspace-collaboration/nfr-design/security-design.md` | §6 Audit logging |
| Scalability Design | `construction/workspace-collaboration/nfr-design/scalability-design.md` | §2 Scaling triggers |
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §4.5 Observability |

---

## 1. CloudWatch Metrics — Custom Namespace

### Namespace: `D2/WorkspaceCollaboration`

| Metric Name | Unit | Dimensions | Resolution | Source |
|---|---|---|---|---|
| `ActiveConnections` | Count | ServiceName | 60s | CollaborationGateway periodic emission |
| `ActiveWorkspaces` | Count | ServiceName | 60s | PresenceStore room count |
| `ConnectionsPerWorkspace` | Count | WorkspaceId | 60s | Room size snapshot |
| `WebSocketHandshakeLatency` | Milliseconds | Outcome (success/failure) | Per-event | AuthMiddleware measurement |
| `WorkspaceJoinLatency` | Milliseconds | Percentile | Per-event | CollaborationApplication measurement |
| `DocumentPersistLatency` | Milliseconds | Percentile | Per-event | DocumentService measurement |
| `DocumentBroadcastLatency` | Milliseconds | Percentile | Per-event | CollaborationGateway broadcast measurement |
| `ChatSendLatency` | Milliseconds | Percentile | Per-event | ChatService measurement |
| `PresenceBroadcastCount` | Count | ServiceName | 60s | PresenceStore emission |
| `MessageThroughput` | Count/Second | MessageType (document/chat/presence) | 60s | Gateway event counter |
| `DurableAckCount` | Count | Outcome (success/conflict/error) | Per-event | DocumentService |
| `CASConflictCount` | Count | ServiceName | Per-event | DocumentRepository |
| `IdempotencyHitCount` | Count | ServiceName | Per-event | DocumentRepository/ChatRepository |
| `CircuitBreakerState` | None (enum: 0=closed,1=open,2=half-open) | BreakerName (database/jwks) | On state change | CircuitBreakerRegistry |
| `DBPoolUtilization` | Percent | ServiceName | 30s | pg-pool stats periodic emission |
| `DBPoolWaitingCount` | Count | ServiceName | 30s | pg-pool stats |
| `EventLoopLagP50` | Milliseconds | ServiceName | 10s | perf_hooks histogram |
| `EventLoopLagP99` | Milliseconds | ServiceName | 10s | perf_hooks histogram |
| `HeapUsedMB` | Megabytes | ServiceName | 30s | process.memoryUsage() |
| `HeapUtilizationPercent` | Percent | ServiceName | 30s | heapUsed / maxOldSpaceSize |
| `AuthFailureCount` | Count | Reason (expired/invalid_sig/invalid_iss/inactive) | Per-event | AuthMiddleware |
| `AuthzDeniedCount` | Count | Operation, Role | Per-event | WorkspaceAuthorizationGuard |
| `MembershipRevocationCount` | Count | ServiceName | Per-event | MembershipService |
| `HocuspocusFlushCount` | Count | Outcome (success/failure) | Per-event | HocuspocusServer |
| `HocuspocusDirtyDocuments` | Count | ServiceName | 30s | HocuspocusServer periodic |
| `DegradationMode` | None (enum: 0=healthy,1=db_degraded,2=perf_degraded,3=multi_degraded) | ServiceName | On change | DegradationController |
| `GracefulShutdownDuration` | Milliseconds | ServiceName | Per-event | GracefulShutdown handler |
| `ClientReconnectCount` | Count | ServiceName | 60s | CollaborationGateway connect events with `reconnect` flag |

### Metric Emission Pattern

```typescript
// CloudWatch embedded metric format (EMF) via structured log
const emitMetric = (metricName: string, value: number, unit: string, dimensions: Record<string, string>) => {
  logger.info({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: 'D2/WorkspaceCollaboration',
        Dimensions: [Object.keys(dimensions)],
        Metrics: [{ Name: metricName, Unit: unit }],
      }],
    },
    ...dimensions,
    [metricName]: value,
  });
};
```

Using CloudWatch Embedded Metric Format (EMF) via structured logs avoids direct `PutMetricData` API calls and their associated costs/rate limits.

---

## 2. CloudWatch Alarms

### SLO Breach Alarms

| Alarm Name | Metric | Threshold | Period | Eval Periods | Action |
|---|---|---|---|---|---|
| `d2-wc-availability-breach` | ALB `HTTPCode_Target_5XX_Count` / Total requests | > 0.5% (99.5% SLO) | 5 min | 3 consecutive | SNS: d2-critical-alerts |
| `d2-wc-latency-p95-breach` | `WorkspaceJoinLatency` P95 | > 120ms | 5 min | 3 consecutive | SNS: d2-warning-alerts |
| `d2-wc-persist-latency-p95` | `DocumentPersistLatency` P95 | > 100ms | 5 min | 3 consecutive | SNS: d2-warning-alerts |
| `d2-wc-broadcast-latency-p95` | `DocumentBroadcastLatency` P95 | > 50ms | 5 min | 3 consecutive | SNS: d2-warning-alerts |

### Error Rate Alarms

| Alarm Name | Metric | Threshold | Period | Eval Periods | Action |
|---|---|---|---|---|---|
| `d2-wc-auth-failure-spike` | `AuthFailureCount` | > 50 in 5 min | 5 min | 1 | SNS: d2-security-alerts |
| `d2-wc-persist-error-rate` | `DurableAckCount` (outcome=error) / total | > 5% | 5 min | 2 | SNS: d2-critical-alerts |
| `d2-wc-cas-conflict-spike` | `CASConflictCount` | > 20 in 5 min | 5 min | 2 | SNS: d2-warning-alerts |

### Resource Saturation Alarms

| Alarm Name | Metric | Threshold | Period | Eval Periods | Action |
|---|---|---|---|---|---|
| `d2-wc-connections-high` | `ActiveConnections` | > 150 (75% of 200 ceiling) | 5 min | 3 | SNS: d2-warning-alerts |
| `d2-wc-db-pool-exhaustion` | `DBPoolUtilization` | > 70% | 5 min | 3 | SNS: d2-warning-alerts |
| `d2-wc-db-pool-waiting` | `DBPoolWaitingCount` | > 3 | 1 min | 3 | SNS: d2-critical-alerts |
| `d2-wc-heap-critical` | `HeapUtilizationPercent` | > 85% | 1 min | 3 | SNS: d2-critical-alerts |
| `d2-wc-heap-warning` | `HeapUtilizationPercent` | > 70% | 5 min | 3 | SNS: d2-warning-alerts |
| `d2-wc-event-loop-lag` | `EventLoopLagP99` | > 50ms | 1 min | 3 | SNS: d2-warning-alerts |
| `d2-wc-event-loop-critical` | `EventLoopLagP99` | > 500ms | 1 min | 1 | SNS: d2-critical-alerts |

### Infrastructure Alarms

| Alarm Name | Metric | Threshold | Period | Eval Periods | Action |
|---|---|---|---|---|---|
| `d2-wc-circuit-db-open` | `CircuitBreakerState` (database) | = 1 (OPEN) | 1 min | 1 | SNS: d2-critical-alerts |
| `d2-wc-circuit-jwks-open` | `CircuitBreakerState` (jwks) | = 1 (OPEN) | 1 min | 1 | SNS: d2-critical-alerts |
| `d2-wc-degraded-mode` | `DegradationMode` | > 0 | 1 min | 1 | SNS: d2-warning-alerts |
| `d2-wc-task-cpu-high` | ECS `CpuUtilized` / `CpuReserved` | > 70% | 5 min | 3 | SNS: d2-warning-alerts |
| `d2-wc-task-memory-high` | ECS `MemoryUtilized` / `MemoryReserved` | > 75% | 5 min | 3 | SNS: d2-warning-alerts |
| `d2-wc-task-restart` | ECS `RunningTaskCount` | < 1 | 1 min | 2 | SNS: d2-critical-alerts |
| `d2-wc-rds-cpu-high` | RDS `CPUUtilization` | > 80% | 5 min | 3 | SNS: d2-warning-alerts |
| `d2-wc-rds-connections-high` | RDS `DatabaseConnections` | > 150 | 5 min | 3 | SNS: d2-warning-alerts |
| `d2-wc-rds-storage-low` | RDS `FreeStorageSpace` | < 5 GiB | 15 min | 1 | SNS: d2-warning-alerts |

### Post-Deployment Alarms

| Alarm Name | Purpose | Auto-Resolve |
|---|---|---|
| `d2-wc-deploy-health-check` | New task passes readiness within 120s | ECS circuit breaker rollback |
| `d2-wc-deploy-error-rate` | Error rate < 5% in first 10 minutes post-deploy | Manual rollback trigger |
| `d2-wc-deploy-reconnect-storm` | `ClientReconnectCount` < 200 in 5 min after deploy | Informational (expected during stop-before-start) |

---

## 3. CloudWatch Logs

### Log Groups

| Log Group | Retention | Source | Purpose |
|---|---|---|---|
| `/ecs/d2-platform-api` | 30 days | ECS awslogs driver | General application logs |
| `/d2/security` | 90 days | Subscription filter from `/ecs/d2-platform-api` | Security event isolation |
| `/d2/audit` | 90 days | Subscription filter from `/ecs/d2-platform-api` | Membership/persistence audit trail |
| `/ecs/d2-platform-api/slow-queries` | 30 days | Metric filter extraction | DB queries > 1000ms |

### Log Format (Pino JSON)

```json
{
  "level": "info",
  "time": "2026-07-28T10:15:30.123Z",
  "correlationId": "550e8400-e29b-41d4-a716-446655440000",
  "connectionId": "conn_abc123",
  "component": "collaboration",
  "operation": "document.persist",
  "workspaceId": "ws_def456",
  "msg": "Document persisted successfully",
  "duration_ms": 45,
  "version": 12,
  "outcome": "success"
}
```

### Subscription Filters

| Filter Name | Pattern | Destination | Purpose |
|---|---|---|---|
| `security-events` | `{ $.component = "security" }` | `/d2/security` log group | Isolate auth/authz events |
| `audit-events` | `{ $.eventType = "MEMBERSHIP_CHANGE" || $.eventType = "DOCUMENT_PERSIST" || $.eventType = "REVOCATION" }` | `/d2/audit` log group | Compliance audit trail |

### Metric Filters

| Filter Name | Pattern | Metric | Purpose |
|---|---|---|---|
| `auth-failures` | `{ $.component = "security" && $.outcome = "denied" }` | `D2/WorkspaceCollaboration/AuthFailureFromLogs` | Redundant detection path |
| `unhandled-errors` | `{ $.level = "error" && $.err.unhandled = true }` | `D2/WorkspaceCollaboration/UnhandledErrors` | Detect unhandled exceptions |
| `slow-db-queries` | `{ $.metric = "operation_latency" && $.duration_ms > 1000 }` | `D2/WorkspaceCollaboration/SlowQueries` | Performance regression detection |
| `circuit-breaker-open` | `{ $.event = "circuit_breaker_open" }` | `D2/WorkspaceCollaboration/CircuitOpened` | Failover detection |

### Log Sanitization Guarantee

The Pino logger configuration strips sensitive data before emission:

| Data Type | Sanitization | Verification |
|---|---|---|
| JWT tokens | Never logged (stripped at serializer) | ESLint rule + log audit test |
| Document content (Yjs state) | Only size logged, not content | Serializer replaces with `[binary:${size}]` |
| Chat message content | Redacted in security/audit logs | Only logged in application log with explicit flag |
| User passwords | Never reaches application layer | Secrets Manager only |
| Connection credentials | Replaced with `[REDACTED]` | Pino redact paths configured |

---

## 4. AWS X-Ray Tracing

### Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Sampling rule | 5% of requests (reservoir: 1/s) | Sufficient for tracing without cost explosion |
| Segment naming | `d2-workspace-collaboration` | Service identification in trace map |
| Subsegments | DB queries, JWKS fetch, Socket.IO events | Latency breakdown per dependency |
| Annotations | `workspaceId`, `operation`, `outcome` | Filterable trace attributes |
| Metadata | `correlationId`, `connectionId`, `role` | Debug context |

### Instrumentation Points

```typescript
// X-Ray subsegment for DB operations
const segment = AWSXRay.getSegment();
const subsegment = segment?.addNewSubsegment('PostgreSQL');
subsegment?.addAnnotation('operation', 'document.persist');
subsegment?.addAnnotation('workspaceId', workspaceId);
try {
  const result = await dbOperation();
  subsegment?.close();
  return result;
} catch (error) {
  subsegment?.addError(error);
  subsegment?.close();
  throw error;
}
```

### Trace Context Propagation

| Boundary | Propagation Method |
|---|---|
| HTTP requests (health check) | `X-Amzn-Trace-Id` header (automatic with X-Ray SDK) |
| Socket.IO events | `correlationId` field in event payload; mapped to X-Ray segment |
| DB queries | Subsegment created per query within parent segment |
| AWS SDK calls | Automatic instrumentation via `aws-xray-sdk-node` |

---

## 5. CloudWatch Dashboards

### Dashboard: `D2-WorkspaceCollaboration-Operations`

#### Panel Layout (4 columns)

| Row | Panel 1 | Panel 2 | Panel 3 | Panel 4 |
|---|---|---|---|---|
| **Row 1: SLIs** | Availability % (5xx rate) | Join Latency P95 | Persist Latency P95 | Broadcast Latency P95 |
| **Row 2: Connections** | Active Connections (line) | Active Workspaces (line) | Connections/Workspace (heatmap) | Client Reconnects/min |
| **Row 3: Throughput** | Messages/sec by type | Durable Acks/min (stacked: success/conflict/error) | Chat messages/min | Presence broadcasts/min |
| **Row 4: Resources** | DB Pool Utilization % | Event Loop Lag P99 | Heap Utilization % | ECS CPU/Memory % |
| **Row 5: Reliability** | Circuit Breaker States | Degradation Mode | CAS Conflicts/min | Auth Failures/min |
| **Row 6: Infrastructure** | RDS CPU % | RDS Connections | RDS IOPS | RDS Free Storage |

### Dashboard: `D2-WorkspaceCollaboration-Security`

| Row | Panel 1 | Panel 2 | Panel 3 | Panel 4 |
|---|---|---|---|---|
| **Row 1** | Auth Failures by Reason | AuthZ Denied by Operation | Revocations/hour | JWKS Circuit State |
| **Row 2** | Connections by Source IP (top 10) | Rate-limited IPs | Security Events Timeline | Audit Event Volume |

### Dashboard: `D2-WorkspaceCollaboration-Deployment`

| Row | Panel 1 | Panel 2 | Panel 3 |
|---|---|---|---|
| **Row 1** | Deployment Events (annotation) | Error Rate (15-min window around deploy) | Reconnect Storm (post-deploy) |
| **Row 2** | Task Health Status | Shutdown Duration | Hocuspocus Flush Count/Duration |

---

## 6. Alert Routing

### SNS Topics

| Topic | Purpose | Subscribers |
|---|---|---|
| `d2-critical-alerts` | Service-impacting issues requiring immediate action | Team email, PagerDuty (P2) |
| `d2-warning-alerts` | Degradation signals requiring attention within 1 hour | Team Slack channel |
| `d2-security-alerts` | Security events (auth failures, revocation anomalies) | Security Slack channel, team email |
| `d2-deployment-alerts` | Deployment lifecycle events | Team Slack channel |

### Alert Priority Matrix

| Priority | Response Time | Examples | Notification |
|---|---|---|---|
| P1 (Critical) | 15 minutes | Task down (RunningTaskCount < 1), total service loss | PagerDuty page + Slack + email |
| P2 (High) | 1 hour | Circuit breaker open, persistent error rate > 5%, DB pool exhaustion | PagerDuty alert + Slack |
| P3 (Medium) | 4 hours | Heap warning, event loop lag, high connection count | Slack only |
| P4 (Low) | Next business day | Approaching capacity thresholds, cost anomalies | Daily digest |

### CloudWatch Alarm Actions

```json
{
  "AlarmActions": ["arn:aws:sns:us-east-1:ACCOUNT:d2-critical-alerts"],
  "OKActions": ["arn:aws:sns:us-east-1:ACCOUNT:d2-deployment-alerts"],
  "InsufficientDataActions": ["arn:aws:sns:us-east-1:ACCOUNT:d2-warning-alerts"]
}
```

---

## 7. Synthetic Monitoring (CloudWatch Synthetics)

### Canary: `d2-wc-health-probe`

| Parameter | Value |
|---|---|
| Schedule | Every 1 minute |
| Endpoint | `https://{domain}/health` |
| Success criteria | HTTP 200, response time < 5s, body contains `"status":"healthy"` |
| Failure action | CloudWatch alarm -> SNS d2-critical-alerts |

### Canary: `d2-wc-websocket-probe`

| Parameter | Value |
|---|---|
| Schedule | Every 5 minutes |
| Script | Connect via Socket.IO, authenticate with synthetic JWT, join test workspace, send presence, disconnect |
| Success criteria | Connection established < 2s, join response < 500ms |
| Failure action | CloudWatch alarm -> SNS d2-critical-alerts |

---

## 8. Log Insights Saved Queries

### Query: Slow Operations

```
fields @timestamp, correlationId, operation, duration_ms, outcome
| filter component = "collaboration" and duration_ms > 100
| sort duration_ms desc
| limit 50
```

### Query: Error Analysis

```
fields @timestamp, correlationId, operation, err.code, err.message, connectionId, workspaceId
| filter level = "error" and component = "collaboration"
| stats count(*) as errorCount by err.code
| sort errorCount desc
```

### Query: Connection Lifecycle

```
fields @timestamp, event, connectionId, workspaceId, principal.subject
| filter event in ["connection_established", "workspace_joined", "disconnect", "revocation"]
| sort @timestamp desc
| limit 100
```

### Query: Security Events

```
fields @timestamp, eventType, actor.subject, actor.sourceIp, target.resourceType, outcome
| filter component = "security"
| sort @timestamp desc
| limit 200
```

---

## 9. Cost Monitoring

### CloudWatch Cost Controls

| Control | Configuration | Rationale |
|---|---|---|
| Metric resolution | 60s standard (not 1s high-resolution) | Cost: $0.30/metric/month vs $0.90 |
| EMF for custom metrics | Via log ingestion | Avoids PutMetricData API charges |
| Log retention | 30 days (application), 90 days (security/audit) | Balance cost vs compliance |
| X-Ray sampling | 5% + 1/s reservoir | Sufficient coverage without high cost |
| Synthetics frequency | 1 min (health), 5 min (WebSocket) | Adequate detection without excess |

### Estimated Monthly Cost

| Service | Configuration | Estimated Cost |
|---|---|---|
| CloudWatch Metrics | ~25 custom metrics | ~$7.50 |
| CloudWatch Logs | ~5 GB/month ingestion + 30-day retention | ~$5.00 |
| CloudWatch Alarms | ~20 alarms | ~$2.00 |
| CloudWatch Dashboards | 2 dashboards | ~$6.00 |
| CloudWatch Synthetics | 2 canaries | ~$2.40 |
| X-Ray | 5% sampling, ~100K traces/month | ~$5.00 |
| **Total Observability** | | **~$28/month** |
