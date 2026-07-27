# CloudWatch Alarms — AWS Modernization Platform

## Overview

This document specifies all CloudWatch alarms for the AWS modernization platform. All alarms route
actions to the SNS topic `platform-alerts`. Thresholds are derived from:

- `construction/platform-core/nfr-design/performance-design.md` — latency budgets and connection
  pool thresholds (§2, §3)
- `construction/ai-jobs/nfr-design/reliability-design.md` — circuit breaker failure thresholds for
  Bedrock (failureThreshold: 10) and RDS/U2 (failureThreshold: 5), degradation hierarchy (§1, §4)
- `construction/platform-core/infrastructure-design/infrastructure-services.md` — RDS
  `max_connections = 200`, storage baseline 50 GB gp3, ElastiCache key namespaces (`session:`, `ratelimit:`, `ws:`)

All alarm names follow the pattern `platform-<service>-<condition>`. Evaluation period granularity
is 60 seconds unless stated otherwise.

---

## ECS Service Alarms

The platform runs four ECS Fargate services. Alarms cover CPU saturation, memory pressure, task
count drops, and circuit-breaker state emissions from application code.

`platform-web` (Next.js 15 web-shell) scales 1–4 tasks and serves the frontend. `platform-platform-api`
(NestJS 11) is pinned to 1 task; any task loss is a complete service outage. `platform-interview-runtime`
scales 1–3 tasks for synchronous interview sessions. `platform-ai-job-worker` is a zero-based
scaler (0–3 tasks) driven by SQS depth.

All ECS metric alarms require both `ClusterName` and `ServiceName` dimensions. Cluster: `platform-cluster` (deployment-architecture.md §3.1).

| Alarm Name | Metric | Dimensions | Threshold | Evaluation Periods | Action |
|---|---|---|---|---|---|
| `platform-web-cpu-high` | ECS/CPUUtilization | ClusterName=platform-cluster, ServiceName=web | > 80% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-web-mem-high` | ECS/MemoryUtilization | ClusterName=platform-cluster, ServiceName=web | > 85% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-web-task-low` | ECS/RunningTaskCount | ClusterName=platform-cluster, ServiceName=web | < 1 | 1 of 1 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-api-cpu-high` | ECS/CPUUtilization | ClusterName=platform-cluster, ServiceName=platform-api | > 75% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-api-mem-high` | ECS/MemoryUtilization | ClusterName=platform-cluster, ServiceName=platform-api | > 85% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-api-task-loss` | ECS/RunningTaskCount | ClusterName=platform-cluster, ServiceName=platform-api | < 1 | 1 of 1 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-api-unhealthy-host` | ApplicationELB/UnHealthyHostCount | LoadBalancer=app/platform-alb/\<id\>, TargetGroup=targetgroup/platform-api-tg/\<id\> | >= 1 | 2 of 2 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-interview-cpu-high` | ECS/CPUUtilization | ClusterName=platform-cluster, ServiceName=interview-runtime | > 80% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-interview-task-low` | ECS/RunningTaskCount | ClusterName=platform-cluster, ServiceName=interview-runtime | < 1 | 1 of 1 (60 s) | SNS platform-alerts |
| `platform-ai-worker-cpu-high` | ECS/CPUUtilization | ClusterName=platform-cluster, ServiceName=ai-job-worker | > 80% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-ai-worker-mem-high` | ECS/MemoryUtilization | ClusterName=platform-cluster, ServiceName=ai-job-worker | > 90% | 2 of 2 (60 s) | SNS platform-alerts |
| `platform-api-bedrock-cb-open` | platform-core/bedrock.circuit_breaker.state | circuit=bedrock-haiku or bedrock-sonnet | >= 2 (OPEN) | 3 of 3 (10 s) | SNS platform-alerts (CRITICAL) |
| `platform-api-pg-cb-open` | platform-core/pg.circuit_breaker.state | circuit=pg | >= 2 (OPEN) | 5 of 5 (10 s) | SNS platform-alerts (CRITICAL) |
| `platform-api-eventloop-lag` | platform-core/eventloop.lag.p99 | service=platform-api | > 100 ms | 2 of 2 (30 s) | SNS platform-alerts |
| `platform-api-pg-pool-wait` | platform-core/pg.pool.waiting | service=platform-api | > 5 | 3 of 3 (60 s) | SNS platform-alerts |

**Notes on fixed-count service alarms**: Because `platform-platform-api` is pinned at 1 task
(`minHealthyPercent=0, maximumPercent=100` per the stop-before-start deployment policy), the
`platform-api-task-loss` and `platform-api-unhealthy-host` alarms both trigger at threshold 1 with
a 1-period evaluation to detect outage within 60 seconds.

The Bedrock circuit breaker alarm maps to application-emitted custom metric `bedrock.circuit_breaker.state`
with values 0=CLOSED, 1=HALF_OPEN, 2=OPEN (as defined in
`construction/ai-jobs/nfr-design/reliability-design.md` §1.4). The `failureThreshold: 10` for
Bedrock Haiku and Sonnet triggers the state transition (reliability-design.md line 71, line 97);
the alarm fires when state reaches OPEN.
The U2 / RDS circuit breaker uses `failureThreshold: 5` (5 consecutive failures, reliability-design.md line 24)
before transitioning to OPEN, per `performance-design.md` §3.1.

---

## Data Layer Alarms

### RDS PostgreSQL 16 (db.t4g.medium)

The RDS instance is provisioned with `max_connections = 200` to support 8 tasks × 20 connections
per pool. The 80% threshold for `DatabaseConnections` corresponds to 160 connections — the
watermark above which new pool acquires risk timing out at the 3-second `connectionTimeoutMillis`
boundary defined in `construction/platform-core/nfr-design/performance-design.md` §3.1. The
`FreeStorageSpace < 5 GB` alarm provides lead time before the 50 GB gp3 baseline is exhausted;
storage autoscaling ceiling is 200 GB (`infrastructure-services.md` §1.1).

| Alarm Name | Metric | Threshold | Evaluation Periods | Action |
|---|---|---|---|---|
| `platform-rds-cpu-high` | RDS/CPUUtilization | > 80% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-rds-cpu-critical` | RDS/CPUUtilization | > 90% | 2 of 2 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-rds-connections-high` | RDS/DatabaseConnections | > 160 (80% of max_connections=200) | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-rds-connections-critical` | RDS/DatabaseConnections | > 190 | 1 of 1 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-rds-storage-low` | RDS/FreeStorageSpace | < 5 GB (5,368,709,120 bytes) | 1 of 1 (300 s) | SNS platform-alerts (CRITICAL) |
| `platform-rds-storage-warn` | RDS/FreeStorageSpace | < 10 GB | 1 of 1 (300 s) | SNS platform-alerts |
| `platform-rds-read-latency` | RDS/ReadLatency | > 0.010 s (10 ms) | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-rds-write-latency` | RDS/WriteLatency | > 0.020 s (20 ms) | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-rds-freeable-mem-low` | RDS/FreeableMemory | < 512 MB | 3 of 3 (60 s) | SNS platform-alerts |

Namespace: `AWS/RDS`. Dimension: `DBInstanceIdentifier=platform-db`.

### ElastiCache Redis 7.2 (cache.t4g.micro)

`cache.t4g.micro` has 0.5 vCPU and 512 MB memory. The identity cache namespace
`identity:{cognito_sub}` stores ~150 bytes per user with a 300-second TTL; rate-limit counters use
`ratelimit:{scope}:{key}` at 60-second TTL (`infrastructure-services.md` §2.3). Any eviction
signals that the working set has exceeded available memory, which compromises the cache-aside
pattern for identity resolution described in `performance-design.md` §1.3.

The cache-hit ratio alarm uses CloudWatch metric math:
`CacheHits / (CacheHits + CacheMisses)`. A ratio below 0.8 over two consecutive periods indicates
degraded cache effectiveness, which forces identity lookups to fall back to PostgreSQL and increases
p50 auth pipeline latency from 3 ms (cache hit) to 15 ms (PostgreSQL direct).

| Alarm Name | Metric | Threshold | Evaluation Periods | Action |
|---|---|---|---|---|
Namespace: `AWS/ElastiCache`. Dimension: `CacheClusterId=platform-redis`. The deployment is a single-node non-serverless cluster (`cache.t4g.micro`, 0 replicas — infrastructure-services.md §2.1), so `ReplicationLag` does not apply and is not alarmed.

| Alarm Name | Metric | Threshold | Evaluation Periods | Action |
|---|---|---|---|---|
| `platform-redis-evictions` | ElastiCache/Evictions | > 0 per minute | 1 of 1 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-redis-cpu-high` | ElastiCache/EngineCPUUtilization | > 70% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-redis-hit-ratio-low` | METRIC_MATH: CacheHits / (CacheHits + CacheMisses) | < 0.8 | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-redis-curr-connections` | ElastiCache/CurrConnections | > 50 | 3 of 3 (60 s) | SNS platform-alerts |

### SQS Queues

Two queue pairs are monitored. The platform-core job queue `platform-job-queue` / `platform-job-queue-dlq`
is defined in `delivery-platform/infrastructure-design/infrastructure-services.md` §3. The AI-jobs
worker queue `ai-jobs-queue` / `ai-jobs-dlq` is defined in `ai-jobs/infrastructure-design/infrastructure-services.md` §1.
The `ApproximateAgeOfOldestMessage > 600 s` threshold on the ai-jobs queue indicates that messages are
aging beyond the expected processing window, which can signal a stalled consumer loop — the
health-check criterion in `ai-jobs/nfr-design/reliability-design.md` §3.2 flags a consumer as dead
when the SQS poll timestamp file is more than 60 seconds stale.

Any DLQ depth above zero is an unconditional alert: a message reaching the DLQ has exhausted its
three receive attempts (`max_receive_count: 3` per infrastructure-services.md) and requires
operator investigation or replay.

| Alarm Name | Metric | Threshold | Evaluation Periods | Action |
|---|---|---|---|---|
| `platform-job-queue-dlq-depth` | SQS/ApproximateNumberOfMessagesVisible (queue=platform-job-queue-dlq) | > 0 | 1 of 1 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-ai-jobs-dlq-depth` | SQS/ApproximateNumberOfMessagesVisible (queue=ai-jobs-dlq) | > 0 | 1 of 1 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-ai-jobs-age-high` | SQS/ApproximateAgeOfOldestMessage (queue=ai-jobs-queue) | > 600 s | 2 of 2 (60 s) | SNS platform-alerts |
| `platform-job-queue-age-high` | SQS/ApproximateAgeOfOldestMessage (queue=platform-job-queue) | > 300 s | 2 of 2 (60 s) | SNS platform-alerts |
| `platform-ai-jobs-depth-high` | SQS/ApproximateNumberOfMessagesVisible (queue=ai-jobs-queue) | > 500 | 3 of 3 (60 s) | SNS platform-alerts (scale-out trigger) |

Namespace: `AWS/SQS`.

---

## ALB and Application Alarms

### Application Load Balancer

The ALB fronts `platform-platform-api` (NestJS 11) through the `platform-api-tg` target group.
The `HTTPCode_Target_5XX_Count > 10` threshold over a 5-minute window distinguishes transient
upstream errors from a sustained fault. The `TargetResponseTime` p95 threshold of 500 ms aligns
with the p99 latency budgets of 120 ms (auth + profile read) and 200 ms (community feed) defined
in `performance-design.md` §2.2: p95 breaching 500 ms signals that the p99 tail is significantly
worse and the latency SLO is at risk.

| Alarm Name | Metric | Threshold | Evaluation Periods | Action |
|---|---|---|---|---|
| `platform-alb-5xx-high` | ApplicationELB/HTTPCode_Target_5XX_Count | > 10 in 5 min (sum) | 1 of 1 (300 s) | SNS platform-alerts (CRITICAL) |
| `platform-alb-5xx-rate` | METRIC_MATH: HTTPCode_Target_5XX_Count / RequestCount | > 5% | 2 of 2 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-alb-5xx-warning` | METRIC_MATH: HTTPCode_Target_5XX_Count / RequestCount | > 1% | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-alb-p95-latency` | ApplicationELB/TargetResponseTime (ExtendedStatistic=p95) | > 0.500 s (500 ms) | 3 of 3 (60 s) | SNS platform-alerts |
| `platform-alb-p99-latency` | ApplicationELB/TargetResponseTime (ExtendedStatistic=p99) | > 1.000 s | 2 of 2 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-alb-no-healthy-hosts` | ApplicationELB/HealthyHostCount | < 1 | 1 of 1 (60 s) | SNS platform-alerts (CRITICAL) |
| `platform-alb-rejected-connections` | ApplicationELB/RejectedConnectionCount | > 0 | 1 of 1 (60 s) | SNS platform-alerts |

Namespace: `AWS/ApplicationELB`. Dimension: `LoadBalancer=app/platform-alb/<id>`.

### CloudFront Distribution

The web-shell (Next.js 15) is served through CloudFront with `PriceClass_100` and a WAF WebACL as
specified in `infrastructure-services.md` §5. The `5xxErrorRate > 1%` threshold covers both origin
errors (ALB/S3 returning 5xx) and CloudFront-generated errors (530, 503 from capacity or WAF
blocks). A 2-period evaluation window (each period = 5 minutes) prevents single-request noise from
firing pages while ensuring a sustained degradation is caught within 10 minutes. CloudFront enhanced
metrics must be opted in (approximately $10/month per distribution); confirm before enabling.

| Alarm Name | Metric | Threshold | Evaluation Periods | Action |
|---|---|---|---|---|
| `platform-cf-5xx-rate` | CloudFront/5xxErrorRate (distribution=platform-web-cf) | > 1% | 2 of 2 (300 s) | SNS platform-alerts |
| `platform-cf-4xx-rate` | CloudFront/4xxErrorRate | > 5% | 3 of 3 (300 s) | SNS platform-alerts |
| `platform-cf-origin-latency` | CloudFront/OriginLatency (ExtendedStatistic=p95) | > 1000 ms | 3 of 3 (300 s) | SNS platform-alerts |

Namespace: `AWS/CloudFront`. Dimension: `DistributionId=<id>`.

---

## Composite Alarms

Composite alarms combine child alarm states using Boolean logic. They reduce alert noise by
requiring correlated conditions before paging on-call, and they surface higher-level service health
signals that individual metric alarms cannot express alone.

CloudWatch composite alarms evaluate the `AlarmState` of their referenced child alarms, not raw
metrics. Child alarms must be in ALARM state for the composite rule to trigger. All composite alarms
route to `platform-alerts` with the same SNS topic as their child alarms.

### platform-availability-degraded

**Rule**:

```
ALARM("platform-alb-5xx-high") AND ALARM("platform-api-unhealthy-host")
```

An ALB 5xx spike alone can be caused by a momentary upstream dependency timeout (Bedrock throttle,
Redis miss) that resolves within seconds and should not page on-call. An unhealthy host alone may
reflect a single task failing its health check during a rolling deployment. The combination —
elevated 5xx _and_ at least one unhealthy target — indicates that the platform-api service is
actively degraded and serving errors, warranting immediate escalation. This maps to the `U2_DOWN`
degradation level in `construction/ai-jobs/nfr-design/reliability-design.md` §4.1.

| Property | Value |
|---|---|
| Alarm Name | `platform-availability-degraded` |
| Child Alarms | `platform-alb-5xx-high`, `platform-api-unhealthy-host` |
| Composite Rule | ALARM("platform-alb-5xx-high") AND ALARM("platform-api-unhealthy-host") |
| Action | SNS platform-alerts — PagerDuty on-call escalation |
| Severity | P1 — service unavailable |

### platform-data-layer-degraded

**Rule**:

```
ALARM("platform-rds-cpu-high") AND ALARM("platform-redis-evictions")
```

High RDS CPU alone may reflect a burst of legitimate read queries during a traffic spike, which is
normal under auto-scaling. Redis evictions alone on `cache.t4g.micro` may indicate a temporary key
explosion from a test run or misconfigured TTL. When both occur simultaneously it signals coordinated
data-layer pressure: the cache is unable to absorb load, evictions force more cache misses, those
misses fall through to PostgreSQL, and RDS CPU climbs as a result. This is the leading indicator for
connection pool exhaustion and eventual `pg.circuit_breaker` OPEN state documented in
`performance-design.md` §3.1. The circuit breaker transitions to OPEN after 5 consecutive pool
acquire timeouts, per `reliability-design.md` §1.

| Property | Value |
|---|---|
| Alarm Name | `platform-data-layer-degraded` |
| Child Alarms | `platform-rds-cpu-high`, `platform-redis-evictions` |
| Composite Rule | ALARM("platform-rds-cpu-high") AND ALARM("platform-redis-evictions") |
| Action | SNS platform-alerts — PagerDuty on-call escalation |
| Severity | P2 — data layer degradation, elevated risk of P1 |

---

## Alarm Actions

### SNS Topic

All alarms publish to the single SNS topic `platform-alerts`
(ARN: `arn:aws:sns:us-east-1:{account}:platform-alerts`).

| Subscriber | Type | Scope |
|---|---|---|
| PagerDuty integration endpoint | HTTPS | Alarms tagged `(CRITICAL)` and all composite alarms |
| Slack `#platform-alerts` webhook (via Lambda) | HTTPS | All alarms |
| Email: platform-team@{org} | Email | All alarms |

Alarms marked `(CRITICAL)` in this document carry a `Severity=CRITICAL` message attribute on the
SNS publish. The Lambda SNS subscriber filters on this attribute and routes matching messages to
PagerDuty; all other messages go to Slack only.

### On-Call Escalation Path

| Step | Trigger | Action |
|---|---|---|
| 1 | Any alarm enters ALARM state | SNS → Slack #platform-alerts |
| 2 | CRITICAL alarm fires | SNS → PagerDuty → primary on-call (15-minute response SLA) |
| 3 | No acknowledgement within 15 min | PagerDuty escalates to secondary on-call |
| 4 | No acknowledgement within 30 min | PagerDuty escalates to project owner |
| 5 | Composite P1 alarm fires | SNS → PagerDuty page + direct SMS to project owner |

### Auto-Scaling Triggers

Two alarms serve as scale-out signals in addition to SNS notifications:

| Alarm | Service | Scaling Action |
|---|---|---|
| `platform-ai-jobs-depth-high` (SQS depth > 500) | platform-ai-job-worker | ECS Application Auto Scaling: step scaling +1 task at 500 messages, +2 tasks at 1000 messages; scale-in cooldown 300 s after depth falls below 50 |
| `platform-api-eventloop-lag` (event loop p99 > 100 ms) | platform-platform-api | Alarm triggers SNS notification only — platform-api is fixed at 1 task and does not auto-scale; the alarm prompts an operator decision on whether to investigate the root cause or temporarily increase desired count |

The SQS-depth auto-scaling target policy for `platform-ai-job-worker` uses a target tracking policy
with `ApproximateNumberOfMessagesVisible` as the scaling metric and a target of 100 messages per
task. The `platform-ai-jobs-depth-high` alarm acts as an additional step-scaling trigger for
conditions where target tracking alone is too slow to respond to a sudden burst.

### Alarm State Defaults

- `TreatMissingData = breaching` for all health-count and task-count alarms: missing data on a
  running-task metric means the data source is gone, which should be treated as an outage.
- `TreatMissingData = notBreaching` for throughput and latency alarms: missing data during
  low-traffic windows (e.g., overnight) should not generate false pages.
- All alarms set `INSUFFICIENT_DATA` actions to publish to `platform-alerts` with a warning
  message to detect metric publication gaps.
- Alarm history is retained for 14 days in CloudWatch. Composite alarm state transitions are
  logged to CloudWatch Logs at `/platform/alarms/composite-state-changes` for post-incident review.
