# Log Queries

Defines CloudWatch Logs structure and Insights queries for the AWS modernization project. Derived from `delivery-platform/infrastructure-design/infrastructure-services.md` (log groups) and security requirements (audit log retention).

## Log Structure

All services emit structured JSON logs. NestJS platform-api uses the built-in logger configured for JSON output:

```json
{
  "level": "info|warn|error",
  "message": "Human-readable message",
  "timestamp": "2026-07-28T00:00:00.000Z",
  "correlationId": "req_abc123",
  "userId": "usr_xyz789",
  "context": "AuthService",
  "method": "POST",
  "path": "/api/auth/login",
  "statusCode": 200,
  "duration": 45,
  "error": "Error message (error logs only)",
  "stack": "Stack trace (error logs only)"
}
```

Log groups and retention (names from `delivery-platform/infrastructure-design/monitoring-design.md` §1):

| Log Group | Service | Retention | Purpose |
|-----------|---------|-----------|---------|
| `/ecs/platform/platform-api` | NestJS platform-api | 30 days | Application logs |
| `/ecs/platform/web` | Next.js web-shell | 30 days | SSR logs |
| `/ecs/platform/interview-runtime` | interview-runtime | 30 days | Session logs |
| `/ecs/platform/ai-job-worker` | ai-job-worker | 30 days | Job processing logs |
| `/ecs/platform/crawler-task` | crawler-task | 30 days | Crawler logs |
| `/aws/vpc/flowlogs` | VPC Flow Logs | 30 days | Network audit |
| `/aws/rds/platform-db/postgresql` | RDS PostgreSQL | 30 days | DB slow query / error logs |
| `/platform/deploy-audit` | CI deployment events | 30 days | Deployment audit |
| ALB access logs (`platform-alb-logs` S3 bucket) | ALB → S3 directly | 30 days (lifecycle per infrastructure-services.md §4.3) | Request audit trail |
| `/audit/platform-api` | Auth/security events | 90 days CloudWatch; S3 export required for 365-day compliance (see note) | Compliance audit log |

## Error Investigation Queries

### Find all ERROR logs in the last hour

Log group: `/ecs/platform/platform-api`

```
fields @timestamp, level, message, correlationId, userId, context, error
| filter level = "error"
| sort @timestamp desc
| limit 100
```

### Find auth failures (401/403) with user context

Log group: `/ecs/platform/platform-api`

```
fields @timestamp, message, correlationId, userId, path, statusCode
| filter statusCode in [401, 403]
| sort @timestamp desc
| limit 50
```

### Find requests over 1000ms

Log group: `/ecs/platform/platform-api`

```
fields @timestamp, method, path, duration, statusCode, correlationId, userId
| filter duration > 1000
| sort duration desc
| limit 50
```

### Find job processing failures in ai-job-worker

Log group: `/ecs/platform/ai-job-worker`

```
fields @timestamp, message, jobId, error, stack
| filter level = "error"
| sort @timestamp desc
| limit 50
```

## Performance Investigation Queries

All performance queries run against log group: `/ecs/platform/platform-api`.

### p50/p95/p99 latency by endpoint in the last hour

```
fields @timestamp, path, duration
| filter ispresent(duration) and ispresent(path)
| stats
    pct(duration, 50) as p50,
    pct(duration, 95) as p95,
    pct(duration, 99) as p99,
    count(*) as requests
  by path
| sort p95 desc
| limit 20
```

### Slowest 10 endpoint categories in the last 24 hours

```
fields @timestamp, path, duration
| filter ispresent(duration)
| stats avg(duration) as avg_ms, pct(duration, 95) as p95_ms, count(*) as requests by path
| sort p95_ms desc
| limit 10
```

### Redis cache miss rate (if logged)

```
fields @timestamp, cacheResult
| filter context = "CacheService"
| stats
    count_distinct_values(cacheResult) as results,
    sum(cacheResult = "miss") as misses,
    sum(cacheResult = "hit") as hits
  by bin(5m)
```

Log group: `/ecs/platform/platform-api`. Requires platform-api to emit `cacheResult: "hit"|"miss"` in the log entry (from performance-design.md §1.3 L2 cache implementation).

## Operational Queries

### Deployment verification: errors pre vs post deploy

```
-- Run this query twice: once for the 5 minutes before deploy, once after
fields @timestamp, level, message, error
| filter level = "error"
| filter @timestamp between <deploy-start-epoch - 300000> and <deploy-start-epoch>
| count(*) as pre_deploy_errors
```

Compare `pre_deploy_errors` (before deploy) to post-deploy count. An increase > 5× is a signal to trigger rollback investigation.

### Trace a request end-to-end by correlationId

```
fields @timestamp, level, message, context, duration, statusCode
| filter correlationId = "req_abc123"
| sort @timestamp asc
```

Run across log groups: `/ecs/platform/platform-api`, `/ecs/platform/web`, `/ecs/platform/interview-runtime`. The `correlationId` header (`X-Correlation-ID`) is propagated across all service boundaries.

### WebSocket disconnects per hour (interview-runtime)

Log group: `/ecs/platform/interview-runtime`

```
fields @timestamp, message, sessionId, reason
| filter message like "WebSocket disconnected" or message like "session ended"
| stats count(*) as disconnects by bin(1h)
| sort @timestamp desc
```

## Log Retention Configuration

| Log Group | CloudWatch Retention | S3 Archive | Rationale |
|-----------|---------------------|-----------|-----------|
| Application logs (`/ecs/platform/*`) | 30 days | None | Short-lived debugging; no compliance requirement |
| `/audit/platform-api` | 90 days | 365 days via CloudWatch export task or Kinesis Firehose subscription filter (explicit pipeline required — CloudWatch does not export automatically) | Auth/security audit requirement per security-design.md §7.1 |
| ALB access logs (`platform-alb-logs` S3 bucket) | N/A — direct S3 delivery | 30-day S3 expiry (infrastructure-services.md §4.3) | ALB logs bypass CloudWatch; 30-day lifecycle confirmed |
| VPC flow logs, RDS, ElastiCache slow logs | 30 days | None | Operational debugging |

**Note on audit log S3 archival**: The 365-day retention for `/audit/platform-api` requires an explicit export mechanism — either a scheduled CloudWatch Logs export task (manual trigger) or a CloudWatch Logs subscription filter → Kinesis Firehose → S3 delivery stream. This pipeline must be provisioned in `ObservabilityStack`; it does not happen automatically. Without it, audit logs are deleted at 90 days, violating the compliance requirement.

Estimated log volume: ~1 GB/day for all services combined at moderate traffic. CloudWatch Logs Insights query cost: $0.005 per GB scanned (free tier: 5 GB/month included).
