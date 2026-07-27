# SLO Configuration

This document defines Service Level Objectives (SLOs), SLI measurement configuration, and error budget policies for the AWS modernization project. Derived from `construction/platform-core/nfr-design/performance-design.md`, `construction/interview-runtime/nfr-design/reliability-design.md`, and `delivery-platform/infrastructure-design/infrastructure-services.md`.

## SLO Definitions

| Service | SLI Metric | SLO Target | Error Budget (30-day) | Measurement Window |
|---------|-----------|-----------|----------------------|-------------------|
| platform-api | Availability (HTTP 2xx+3xx / total requests) | 99.5% | 3.6 hours | 30-day rolling |
| job search (`GET /api/jobs`) | p95 latency | < 500ms | 0.5% of requests may exceed | 5-min rolling average |
| job apply (`POST /api/applications`) | p95 latency | < 800ms | 0.5% of requests may exceed | 5-min rolling average |
| auth login (`POST /api/auth/login`) | p95 latency | < 500ms | 0.5% of requests may exceed | 5-min rolling average |
| portfolio showcase (`GET /api/portfolio/:id`) | p95 latency | < 400ms | 0.5% of requests may exceed | 5-min rolling average |
| interview-runtime | Session success rate (started / failed mid-session) | 99% | 1% of sessions may fail | 7-day rolling |
| ai-job-worker | Job completion rate (completed / (completed + DLQ)) | 98% | 2% DLQ rate acceptable | 24-hour rolling |

## Error Budget Policy

Error budget consumption triggers graduated responses:

| Budget Consumed | Action | Owner |
|----------------|--------|-------|
| 25% | Automated alert; team reviews trend | Both contributors |
| 50% | Freeze non-critical deployments; investigate root cause | Both contributors |
| 75% | Incident declared; block all deployments until root cause identified and test added | Project owner |
| 100% | All deployments frozen; SRE review; post-incident report required before resuming | Project owner |

Error budget resets on the first day of each 30-day rolling window.

## SLI Measurement Configuration

All SLIs are measured via CloudWatch metrics. Specific namespaces and dimensions:

### Availability SLI (platform-api)

```
Metric: AWS/ApplicationELB → HTTPCode_Target_2XX_Count + HTTPCode_Target_3XX_Count
        / AWS/ApplicationELB → RequestCount
Dimension: LoadBalancer = platform-alb, TargetGroup = platform-api-tg
Period: 300 seconds
Statistic: Sum (for counts), then compute ratio
```

### Latency SLIs (p95 per endpoint)

```
Metric: AWS/ApplicationELB → TargetResponseTime
Dimension: LoadBalancer = platform-alb, TargetGroup = platform-api-tg
Statistic: p95
Period: 300 seconds
```

Note: Per-endpoint p95 requires CloudWatch Metrics Insights or custom metric emission from the application. The platform-api emits a custom metric `platform/api/latency` with `endpoint` and `method` dimensions for per-route breakdown.

### Job Completion Rate SLI (ai-job-worker)

Queue names from `ai-jobs/infrastructure-design/infrastructure-services.md` §1: `ai-jobs-queue` and `ai-jobs-dlq`.

```
Metric: AWS/SQS → NumberOfMessagesDeleted (ai-jobs-queue) as successful completions
        AWS/SQS → ApproximateNumberOfMessagesVisible (ai-jobs-dlq) as failure accumulator
Period: 86400 seconds (24-hour)
Statistic: Sum
```

### Interview Session Success Rate (interview-runtime)

```
Custom metric: platform/interview/session_outcome {result: "success"|"failed"}
Emitted by interview-runtime on session close
Period: 604800 seconds (7-day)
Statistic: count by result
```

## Burn Rate Alerting

Fast and slow burn rate alerts per Google SRE book patterns:

| Alert | Burn Rate Multiplier | Window | Meaning | Action |
|-------|--------------------|----|---------|--------|
| Fast burn (P1) | 14.4× | 1 hour | Will exhaust 30-day budget in 2 days | Page oncall immediately |
| Fast burn (P2) | 6× | 6 hours | Will exhaust budget in ~5 days | Create ticket; investigate |
| Slow burn (warning) | 3× | 72 hours | Budget degrading | Monitor; plan investigation |

CloudWatch alarm for fast burn (P1):

```yaml
AlarmName: platform-api-slo-fast-burn
Namespace: AWS/ApplicationELB
MetricName: HTTPCode_Target_5XX_Count
Threshold: 14.4x normal 5xx rate (calculated from 30-day baseline)
EvaluationPeriods: 3
Period: 1200
TreatMissingData: notBreaching
AlarmActions:
  - !Ref PlatformAlertsTopic
```

## Review

**Verdict**: READY

SLO definitions, SLI metrics, error budget policy, and burn rate alerting are fully specified. All values trace to `performance-design.md` latency targets and `reliability-design.md` availability requirements. `infrastructure-services.md` provides the CloudWatch namespace/dimension reference.
