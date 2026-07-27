# Dashboards

Defines CloudWatch dashboards for the shared AWS environment. Derived from `delivery-platform/infrastructure-design/infrastructure-services.md` and `construction/platform-core/nfr-design/performance-design.md`. Provisioned via CDK `ObservabilityStack`.

## Dashboard Inventory

| Dashboard Name | Purpose | Audience |
|---------------|---------|---------|
| `platform-overview` | Top-level health of all services; oncall first view | Oncall, project owner |
| `platform-api-deep` | API latency, error rates, cache, DB connections | Developers |
| `slo-burnrate` | Error budget burn rates; SLO compliance trend | Project owner |

## platform-overview Dashboard

Widgets (left-to-right, top-to-bottom):

| Widget | Type | Metrics | Description |
|--------|------|---------|-------------|
| Service Health | Alarm status | All P1 composite alarms | Red/green indicator for each service |
| ALB Request Rate | Line | `RequestCount` per 5min | Overall traffic volume |
| ALB 5xx Rate | Number | `HTTPCode_Target_5XX_Count` | Error rate last 1h |
| Active ECS Tasks | Number (4 values) | `RunningTaskCount` per service | web/api/interview/worker task counts |
| Job Queue Depth | Line | `ApproximateNumberOfMessages` | Job queue + DLQ depth |
| RDS CPU | Gauge | `CPUUtilization` | Database load |
| Redis Hit Rate | Number | `CacheHits/(CacheHits+CacheMisses)` | Cache effectiveness |
| ALB p95 Latency | Line | `TargetResponseTime p95` | User-facing latency |

## platform-api-deep Dashboard

Widgets:

| Widget | Type | Metrics | Description |
|--------|------|---------|-------------|
| Request Rate by Status | Stacked line | 2xx, 4xx, 5xx counts | Traffic breakdown |
| p50/p95/p99 Latency | Multi-line | `TargetResponseTime` stats | Latency percentiles |
| PostgreSQL Connection Pool | Line | `DatabaseConnections` + `rds-connections-high` alarm | Pool usage vs threshold |
| Redis Cache Hit Rate | Line | `CacheHits`/(`CacheHits`+`CacheMisses`) | L2 cache effectiveness from performance-design.md §1.3 |
| L1 JWKS Hit Rate | Custom metric | `platform/api/jwks_cache_hit` | In-process key cache from performance-design.md §1.2 |
| ECS CPU & Memory | Multi-line | `CPUUtilization`, `MemoryUtilization` (api) | Resource consumption |
| Error Detail | Logs Insights | Last 20 ERROR logs from `/ecs/platform/platform-api` | Live error stream |

## slo-burnrate Dashboard

Widgets:

| Widget | Type | Metrics | Description |
|--------|------|---------|-------------|
| Availability % (30d) | Number | Calculated: 1 - (5xx/total) | Current SLO status |
| Error Budget Remaining | Gauge | (budget - consumed) / budget | % of 30-day budget left |
| Burn Rate (1h) | Number | Current 5xx rate / baseline rate | Fast burn detection |
| p95 Latency Trend | Multi-line | p95 per endpoint (7-day) | Latency drift |
| Job Completion Rate | Number | Completed / (Completed + DLQ) | ai-job-worker SLO |
| Interview Session Success | Number | success / total sessions | interview-runtime SLO |

## Dashboard CDK IaC Reference

```typescript
// ObservabilityStack — simplified CDK widget structure
const overviewDashboard = new cloudwatch.Dashboard(this, 'PlatformOverview', {
  dashboardName: 'platform-overview',
  widgets: [
    [
      new cloudwatch.AlarmStatusWidget({
        title: 'Service Health',
        alarms: [availabilityDegradedAlarm, dataLayerDegradedAlarm],
        width: 6, height: 4,
      }),
      new cloudwatch.GraphWidget({
        title: 'ALB Request Rate',
        left: [albRequestCount],
        width: 6, height: 4,
      }),
      new cloudwatch.GraphWidget({
        title: 'ALB 5xx Rate',
        left: [alb5xxCount],
        width: 6, height: 4,
      }),
      new cloudwatch.SingleValueWidget({
        title: 'Active ECS Tasks',
        metrics: [webTaskCount, apiTaskCount, interviewTaskCount, workerTaskCount],
        width: 6, height: 4,
      }),
    ],
    // ... additional rows
  ],
});
```

Full CDK implementation resides in `packages/infra/lib/observability-stack.ts` — dashboard widget definitions use `infrastructure-services.md` namespace/dimension references.
