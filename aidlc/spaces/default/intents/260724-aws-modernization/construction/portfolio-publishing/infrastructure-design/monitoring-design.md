# Monitoring Design -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Performance Design | `construction/portfolio-publishing/nfr-design/performance-design.md` |
| Reliability Design | `construction/portfolio-publishing/nfr-design/reliability-design.md` |
| Security Design | `construction/portfolio-publishing/nfr-design/security-design.md` |
| Logical Components | `construction/portfolio-publishing/nfr-design/logical-components.md` |

---

## 1. CloudWatch Metrics

### 1.1 Custom Namespace: `PortfolioPublishing`

All application-emitted metrics use this namespace with standardized dimensions.

| Metric Name | Dimensions | Unit | Description |
|---|---|---|---|
| `request.latency` | endpoint, method, statusClass | Milliseconds | Request processing time (p50, p95, p99) |
| `request.count` | endpoint, method, statusClass | Count | Total request count |
| `request.error_rate` | statusClass (4xx, 5xx) | Percent | Error percentage over window |
| `db.query.duration` | query_name | Milliseconds | Individual query execution time |
| `db.pool.active` | -- | Count | Active connections in pool |
| `db.pool.idle` | -- | Count | Idle connections in pool |
| `db.pool.waiting` | -- | Count | Requests waiting for a connection |
| `db.pool.errors` | -- | Count | Connection errors |
| `db.retry.count` | code | Count | Database retry occurrences |
| `cdn.hit_ratio` | -- | Percent | CloudFront cache hit percentage |
| `cdn.invalidation.latency` | -- | Milliseconds | Time to complete invalidation |
| `cdn.invalidation.fallback` | -- | Count | Invalidations that fell back to TTL |
| `generation.queue.depth` | -- | Count | Approximate messages visible in queue |
| `generation.queue.age` | -- | Seconds | Age of oldest message in queue |
| `generation.processing.duration` | -- | Milliseconds | Time to process a generation job |
| `generation.dispatch.count` | status (success, failed) | Count | Generation dispatch attempts |
| `generation.dlq.depth` | -- | Count | Messages in dead letter queue |
| `circuit.state` | breaker_name (cloudfront, bedrock, identity) | None | 0=closed, 1=half-open, 2=open |
| `circuit.fallback` | breaker_name | Count | Circuit breaker fallback executions |
| `upload.initiate.count` | -- | Count | Pre-signed URL generation count |
| `upload.confirm.count` | status (success, failed) | Count | Upload confirmations |
| `publish.count` | -- | Count | Portfolio publish events |
| `auth.failure` | reason (expired, invalid_sig, missing) | Count | Authentication failures |
| `authz.failure` | reason (ownership, forbidden) | Count | Authorization failures |
| `ratelimit.triggered` | endpoint | Count | Rate limit 429 responses |

### 1.2 Metric Emission Implementation

```typescript
@Injectable()
export class MetricsService {
  private readonly client = new CloudWatchClient({});
  private readonly namespace = 'PortfolioPublishing';
  private buffer: MetricDatum[] = [];

  async recordLatency(params: {
    endpoint: string;
    method: string;
    statusCode: number;
    durationMs: number;
  }): Promise<void> {
    const statusClass = `${Math.floor(params.statusCode / 100)}xx`;
    this.buffer.push({
      MetricName: 'request.latency',
      Dimensions: [
        { Name: 'endpoint', Value: params.endpoint },
        { Name: 'method', Value: params.method },
        { Name: 'statusClass', Value: statusClass },
      ],
      Value: params.durationMs,
      Unit: StandardUnit.Milliseconds,
      Timestamp: new Date(),
    });
    await this.flushIfNeeded();
  }

  // Flush buffer every 20 metrics or 60 seconds (CloudWatch PutMetricData limit: 1000 per call)
  private async flushIfNeeded(): Promise<void> {
    if (this.buffer.length >= 20) {
      await this.flush();
    }
  }

  private async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const batch = this.buffer.splice(0, 1000);
    await this.client.send(new PutMetricDataCommand({
      Namespace: this.namespace,
      MetricData: batch,
    }));
  }
}
```

---

## 2. CloudWatch Alarms

### 2.1 SLO-Based Alarms

| Alarm Name | Metric | Threshold | Evaluation | Severity | Action |
|---|---|---|---|---|---|
| `portfolio-latency-p95-crud` | `request.latency` (p95, CRUD endpoints) | > 200ms | 3 of 5 min | Warning | SNS notification |
| `portfolio-latency-p95-publish` | `request.latency` (p95, publish) | > 300ms | 3 of 5 min | Warning | SNS notification |
| `portfolio-latency-p99-any` | `request.latency` (p99, all) | > 500ms | 3 of 5 min | Critical | SNS + PagerDuty |
| `portfolio-error-rate-5xx` | `request.error_rate` (5xx) | >= 1% | 2 of 5 min | Critical | SNS + PagerDuty |
| `portfolio-error-rate-5xx-warn` | `request.error_rate` (5xx) | >= 0.5% | 3 of 5 min | Warning | SNS notification |

### 2.2 Infrastructure Alarms

| Alarm Name | Metric | Threshold | Evaluation | Severity | Action |
|---|---|---|---|---|---|
| `portfolio-db-pool-high` | `db.pool.active` | > 8 (80% of pool) | 2 of 3 min | Warning | SNS notification |
| `portfolio-db-pool-waiting` | `db.pool.waiting` | > 0 | 1 of 3 min (sustained) | Warning | SNS notification |
| `portfolio-db-connections-total` | RDS `DatabaseConnections` | > 66 (80% of max) | 3 of 5 min | Critical | SNS + PagerDuty |
| `portfolio-rds-cpu` | RDS `CPUUtilization` | > 80% | 3 of 5 min | Warning | SNS notification |
| `portfolio-rds-freeable-memory` | RDS `FreeableMemory` | < 500 MB | 3 of 5 min | Warning | SNS notification |
| `portfolio-rds-read-latency` | RDS `ReadLatency` | > 20ms | 3 of 5 min | Warning | SNS notification |
| `portfolio-ecs-cpu` | ECS `CPUUtilization` | > 80% | 2 of 3 min | Warning | SNS notification |
| `portfolio-ecs-memory` | ECS `MemoryUtilization` | > 80% | 2 of 3 min | Warning | SNS notification |

### 2.3 Queue and Processing Alarms

| Alarm Name | Metric | Threshold | Evaluation | Severity | Action |
|---|---|---|---|---|---|
| `portfolio-generation-queue-depth` | SQS `ApproximateNumberOfMessagesVisible` | > 50 | 2 of 5 min | Warning | SNS notification |
| `portfolio-generation-queue-age` | SQS `ApproximateAgeOfOldestMessage` | > 600s (10 min) | 1 of 1 min | Critical | SNS + PagerDuty |
| `portfolio-generation-dlq-depth` | DLQ `ApproximateNumberOfMessagesVisible` | > 0 | 1 of 1 min | Critical | SNS + PagerDuty |
| `portfolio-cleanup-dlq-depth` | Cleanup DLQ messages | > 0 | 1 of 1 min | Warning | SNS notification |
| `portfolio-generation-duration-p95` | `generation.processing.duration` (p95) | > 120s | 3 of 5 min | Warning | SNS notification |

### 2.4 Security Alarms

| Alarm Name | Metric | Threshold | Evaluation | Severity | Action |
|---|---|---|---|---|---|
| `portfolio-auth-failures-spike` | `auth.failure` | > 50/5min | 1 of 5 min | Warning | SNS notification |
| `portfolio-authz-failures-spike` | `authz.failure` | > 20/5min | 1 of 5 min | Critical | SNS + PagerDuty |
| `portfolio-ratelimit-spike` | `ratelimit.triggered` | > 100/5min | 1 of 5 min | Warning | SNS notification |

### 2.5 Circuit Breaker Alarms

| Alarm Name | Metric | Threshold | Evaluation | Severity | Action |
|---|---|---|---|---|---|
| `portfolio-circuit-bedrock-open` | `circuit.state` (bedrock) | = 2 (open) | 1 of 1 min | Critical | SNS + PagerDuty |
| `portfolio-circuit-cloudfront-open` | `circuit.state` (cloudfront) | = 2 (open) | 2 of 5 min | Warning | SNS notification |
| `portfolio-circuit-identity-open` | `circuit.state` (identity) | = 2 (open) | 1 of 1 min | Warning | SNS notification |

### 2.6 CDK Alarm Definition Example

```typescript
const errorRateAlarm = new cloudwatch.Alarm(this, 'ErrorRate5xx', {
  alarmName: 'portfolio-error-rate-5xx',
  metric: new cloudwatch.MathExpression({
    expression: '(errors / total) * 100',
    usingMetrics: {
      errors: new cloudwatch.Metric({
        namespace: 'PortfolioPublishing',
        metricName: 'request.count',
        dimensionsMap: { statusClass: '5xx' },
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      total: new cloudwatch.Metric({
        namespace: 'PortfolioPublishing',
        metricName: 'request.count',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
    },
  }),
  threshold: 1,
  evaluationPeriods: 2,
  datapointsToAlarm: 2,
  comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
  treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  actionsEnabled: true,
  alarmActions: [criticalSnsTopic],
  okActions: [criticalSnsTopic],
});
```

---

## 3. CloudWatch Logs

### 3.1 Log Groups

| Log Group | Source | Retention | Rationale |
|---|---|---|---|
| `/ecs/platform-api` | ECS task stdout/stderr | 30 days | Application logs (structured JSON) |
| `/aws/rds/instance/platform-db/postgresql` | RDS PostgreSQL | 14 days | DB error and slow query logs |
| `/aws/cloudfront/portfolio-distribution` | CloudFront access logs | 14 days | CDN access patterns and errors |
| `/aws/alb/shared-alb` | ALB access logs | 14 days | Request routing and latency |

### 3.2 Structured Log Format

All application logs emit structured JSON:

```json
{
  "timestamp": "2026-07-28T10:15:30.123Z",
  "level": "info",
  "event": "portfolio.published",
  "correlationId": "req-abc123-def456",
  "traceId": "1-abc123-def456",
  "userId": "550e8400-e29b-41d4-a716-446655440000",
  "service": "platform-api",
  "module": "portfolio-publishing",
  "component": "PublishService",
  "action": "PUBLISH",
  "outcome": "SUCCESS",
  "durationMs": 87,
  "metadata": {
    "portfolioId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
    "publicationRevision": 3
  }
}
```

### 3.3 Log Metric Filters

| Filter Name | Pattern | Metric | Purpose |
|---|---|---|---|
| `5xx-errors` | `{ $.level = "error" && $.statusCode >= 500 }` | `Errors5xx` | Track server errors |
| `auth-failures` | `{ $.event = "auth.failure" }` | `AuthFailures` | Security monitoring |
| `db-connection-errors` | `{ $.event = "db.pool.error" }` | `DbConnectionErrors` | DB health |
| `circuit-breaker-open` | `{ $.event = "circuit.open" }` | `CircuitBreakerOpen` | Dependency health |
| `generation-failures` | `{ $.event = "generation.failed" }` | `GenerationFailures` | AI pipeline health |
| `slow-queries` | `{ $.event = "db.query.slow" && $.durationMs > 1000 }` | `SlowQueries` | Performance degradation |

### 3.4 CDK Log Group Definition

```typescript
const platformApiLogGroup = new logs.LogGroup(this, 'PlatformApiLogs', {
  logGroupName: '/ecs/platform-api',
  retention: logs.RetentionDays.ONE_MONTH,
  removalPolicy: RemovalPolicy.RETAIN,
});

// Metric filter example
new logs.MetricFilter(this, 'ErrorMetricFilter', {
  logGroup: platformApiLogGroup,
  filterPattern: logs.FilterPattern.all(
    logs.FilterPattern.stringValue('$.level', '=', 'error'),
    logs.FilterPattern.numberValue('$.statusCode', '>=', 500),
  ),
  metricNamespace: 'PortfolioPublishing',
  metricName: 'Errors5xx',
  metricValue: '1',
  defaultValue: 0,
});
```

---

## 4. AWS X-Ray Tracing

### 4.1 Configuration

| Parameter | Value |
|---|---|
| Sampling rule | 5% of requests (reservoir: 1/s, fixed rate: 0.05) |
| Segments | Per HTTP request (NestJS middleware) |
| Subsegments | Per DB query, per AWS SDK call, per external HTTP call |
| Annotations | userId, endpoint, statusCode, correlationId |
| Metadata | Request path (no body), response status, error details |

### 4.2 Implementation

```typescript
// NestJS middleware for X-Ray tracing
@Injectable()
export class TracingMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const segment = AWSXRay.getSegment();
    const subsegment = segment?.addNewSubsegment('portfolio-request');

    if (subsegment) {
      subsegment.addAnnotation('endpoint', req.path);
      subsegment.addAnnotation('method', req.method);
      if (req.user?.sub) subsegment.addAnnotation('userId', req.user.sub);
    }

    res.on('finish', () => {
      if (subsegment) {
        subsegment.addAnnotation('statusCode', res.statusCode);
        if (res.statusCode >= 500) subsegment.addError(new Error(`HTTP ${res.statusCode}`));
        subsegment.close();
      }
    });

    next();
  }
}
```

### 4.3 Service Map

X-Ray service map visualizes:
- `platform-api` -> `RDS PostgreSQL` (DB queries)
- `platform-api` -> `S3` (asset operations)
- `platform-api` -> `SQS` (generation dispatch)
- `platform-api` -> `Bedrock` (AI generation)
- `platform-api` -> `CloudFront` (invalidation API)
- `CloudFront` -> `platform-api` (origin requests)
- `CloudFront` -> `S3` (asset reads)

---

## 5. CloudWatch Dashboards

### 5.1 Portfolio Publishing Operations Dashboard

| Panel | Metrics | Widget Type |
|---|---|---|
| **Request Rate** | `request.count` by endpoint | Line chart (5 min) |
| **Latency Distribution** | `request.latency` p50/p95/p99 | Line chart (1 min) |
| **Error Rate** | 4xx and 5xx percentages | Stacked area (5 min) |
| **Active DB Connections** | `db.pool.active`, `db.pool.waiting` | Line chart (1 min) |
| **CDN Hit Ratio** | CloudFront `CacheHitRate` | Single value + trend |
| **Generation Queue** | `ApproximateNumberOfMessagesVisible`, `ApproximateAgeOfOldestMessage` | Line + number |
| **DLQ Depth** | Generation DLQ + Cleanup DLQ depth | Number (alarm if > 0) |
| **Circuit Breaker States** | `circuit.state` per breaker | Status indicators |
| **ECS Task Count** | `RunningTaskCount` | Number + line |
| **ECS CPU/Memory** | `CPUUtilization`, `MemoryUtilization` | Line chart |

### 5.2 Portfolio Publishing Health Dashboard

| Panel | Metrics | Widget Type |
|---|---|---|
| **RDS Health** | CPU, connections, read/write latency, freeable memory | Multi-line |
| **S3 Operations** | Request count, errors, latency by operation | Bar chart |
| **SQS Metrics** | Messages sent/received/deleted, age | Multi-line |
| **Bedrock Usage** | Invocation count, latency, throttle events | Line + number |
| **CloudFront** | Requests, bytes transferred, error rate, origin latency | Multi-line |
| **Auth Events** | Success/failure counts, rate limit triggers | Stacked bar |

### 5.3 CDK Dashboard Definition

```typescript
const dashboard = new cloudwatch.Dashboard(this, 'PortfolioDashboard', {
  dashboardName: 'Portfolio-Publishing-Operations',
  periodOverride: cloudwatch.PeriodOverride.AUTO,
});

dashboard.addWidgets(
  new cloudwatch.GraphWidget({
    title: 'Request Latency (p50/p95/p99)',
    left: [
      new cloudwatch.Metric({
        namespace: 'PortfolioPublishing',
        metricName: 'request.latency',
        statistic: 'p50',
        period: Duration.minutes(1),
      }),
      new cloudwatch.Metric({
        namespace: 'PortfolioPublishing',
        metricName: 'request.latency',
        statistic: 'p95',
        period: Duration.minutes(1),
      }),
      new cloudwatch.Metric({
        namespace: 'PortfolioPublishing',
        metricName: 'request.latency',
        statistic: 'p99',
        period: Duration.minutes(1),
      }),
    ],
    width: 12,
    height: 6,
  }),
);
```

---

## 6. Alert Routing

### 6.1 SNS Topics

| Topic | Purpose | Subscribers |
|---|---|---|
| `platform-alerts-critical` | P1 incidents: service down, data loss risk | PagerDuty integration + email |
| `platform-alerts-warning` | P2 degradation: latency, capacity | Email + Slack webhook |
| `platform-alerts-info` | Informational: deploys, scale events | Slack webhook |

### 6.2 Alert Severity Matrix

| Severity | Response Time | Examples |
|---|---|---|
| Critical (P1) | 15 min | 5xx > 1%, DLQ > 0, DB unreachable, circuit breaker open (bedrock) |
| Warning (P2) | 4 hours | Latency SLO breach, pool high, CPU/memory high |
| Info | Next business day | Scale events, deploy completions, cleanup metrics |

### 6.3 CDK SNS Configuration

```typescript
const criticalTopic = new sns.Topic(this, 'CriticalAlerts', {
  topicName: 'platform-alerts-critical',
  displayName: 'Platform Critical Alerts',
});

// PagerDuty integration (HTTPS endpoint)
criticalTopic.addSubscription(
  new subscriptions.UrlSubscription(
    'https://events.pagerduty.com/integration/<key>/enqueue',
    { protocol: sns.SubscriptionProtocol.HTTPS }
  )
);

// Email subscription
criticalTopic.addSubscription(
  new subscriptions.EmailSubscription('platform-oncall@example.com')
);

const warningTopic = new sns.Topic(this, 'WarningAlerts', {
  topicName: 'platform-alerts-warning',
});
```

---

## 7. Synthetic Monitoring

### 7.1 CloudWatch Synthetics Canaries

| Canary | Schedule | Target | Success Criteria |
|---|---|---|---|
| `portfolio-deep-health` | Every 5 min | `GET /health/deep` | 200 OK within 30s |
| `portfolio-public-read` | Every 5 min | `GET /p/test-user/test-portfolio` | 200 OK within 2s |
| `portfolio-cdn-latency` | Every 5 min | CloudFront URL for published portfolio | Response < 100ms |

### 7.2 Canary Alarm

```typescript
const canaryAlarm = new cloudwatch.Alarm(this, 'DeepHealthCanaryAlarm', {
  alarmName: 'portfolio-deep-health-canary',
  metric: canary.metricSuccessPercent({ period: Duration.minutes(5) }),
  threshold: 100,
  evaluationPeriods: 2,
  datapointsToAlarm: 2,
  comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
  alarmActions: [criticalTopic],
});
```

---

## 8. Log Correlation and Observability Standards

### 8.1 Correlation ID Propagation

```typescript
// Middleware: Generate or propagate correlation ID
@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const correlationId = req.headers['x-correlation-id'] as string
      || `req-${crypto.randomUUID()}`;
    req.correlationId = correlationId;
    res.setHeader('X-Correlation-Id', correlationId);
    next();
  }
}
```

### 8.2 What Is Never Logged (Security)

- JWT token values
- Database credentials or connection strings
- S3 pre-signed URLs (full URL with signature)
- Request/response bodies containing user content
- Email addresses or PII
- AWS access key IDs or secrets
- Origin verify header value

### 8.3 Log Levels

| Level | Usage |
|---|---|
| `error` | Unrecoverable failures, 5xx responses, circuit breaker open |
| `warn` | Degraded operations (CF invalidation fallback), retries, rate limits |
| `info` | Business events (publish, delete), health state changes, deploy events |
| `debug` | Query execution details, cache hit/miss (disabled in production by default) |
