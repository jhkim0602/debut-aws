# Anomaly Detection Configuration

Defines CloudWatch Anomaly Detection configuration for the platform. Derived from `construction/platform-core/nfr-design/performance-design.md` (latency budgets), `alarms.md` (metric namespaces), and `slo-config.md` (SLO thresholds).

## Overview

CloudWatch Anomaly Detection uses machine learning to learn metric baselines and create expected value bands. Alarms can then fire when observed values fall outside the learned band rather than against a fixed threshold — useful for metrics with time-of-day seasonality (request rates, latency) where rigid thresholds produce false positives during off-peak hours.

**Training period requirement**: CloudWatch Anomaly Detection requires **at least 2 weeks of data** to produce a reliable model. For this project, anomaly detection alarms should be **enabled at week 3 of live operation**, not at initial deployment. Fixed-threshold alarms in `alarms.md` cover the same metrics during the training period.

## Metrics Covered by Anomaly Detection

| Metric | Namespace | Rationale |
|--------|-----------|-----------|
| `RequestCount` | `AWS/ApplicationELB` | Traffic volume has daily seasonality; request rate drop at 3am is not an anomaly |
| `TargetResponseTime p95` | `AWS/ApplicationELB` | Latency has time-of-day variance; anomaly detection finds unexpected regressions |
| `CPUUtilization` | `AWS/ECS` (platform-api, platform-web) | CPU has traffic-correlated peaks; anomaly helps distinguish load-driven vs leak-driven spikes |
| `CacheHits` / `CacheMisses` | `AWS/ElastiCache` | Cache hit rate should be consistent during business hours; anomaly helps flag sudden rate drops |
| `ApproximateNumberOfMessagesVisible` | `AWS/SQS` | Queue depth spikes during expected batch windows; anomaly separates expected from unexpected |

## Anomaly Detection Alarm Definitions

### platform-api response time anomaly

Fires when the p95 response time exceeds the anomaly band for 3 consecutive periods. Supplements the fixed 500ms threshold alarm in `alarms.md`.

```
AlarmName: platform-api-latency-anomaly
AlarmType: ANOMALY_DETECTION
Namespace: AWS/ApplicationELB
MetricName: TargetResponseTime
Dimensions:
  - LoadBalancer: app/platform-alb/<id>
  - TargetGroup: targetgroup/platform-api-tg/<id>
Statistic: p95
Period: 300
EvaluationPeriods: 3
DatapointsToAlarm: 3
ComparisonOperator: GreaterThanUpperThreshold
Threshold: 2.0          # Standard deviations above the band
TreatMissingData: notBreaching
AlarmDescription: "p95 latency exceeds 2-sigma anomaly band — enable at week 3 of live operation"
AlarmActions:
  - !Ref PlatformAlertsTopic
```

**Activation gate**: Do not enable until production traffic is running for ≥ 14 days. CDK resource condition: `anomalyDetectionEnabled: CfnCondition` gated on a parameter `AnomalyDetectionEnabled` (default `false`, manually set to `true` at week 3).

### ALB request rate anomaly

Fires when request count drops unexpectedly (traffic loss signal). Complements the `platform-alb-no-healthy-hosts` fixed alarm.

```
AlarmName: platform-alb-request-rate-anomaly
AlarmType: ANOMALY_DETECTION
Namespace: AWS/ApplicationELB
MetricName: RequestCount
Statistic: Sum
Period: 300
EvaluationPeriods: 2
DatapointsToAlarm: 2
ComparisonOperator: LessThanLowerThreshold
Threshold: 2.0          # More than 2-sigma below the expected rate
TreatMissingData: breaching   # Missing data = no traffic = anomalous
AlarmDescription: "Request count unexpectedly low — possible traffic loss or DNS issue — enable at week 3"
AlarmActions:
  - !Ref PlatformAlertsTopic
```

### Redis cache hit rate anomaly

```
AlarmName: platform-redis-hit-rate-anomaly
AlarmType: ANOMALY_DETECTION
Namespace: AWS/ElastiCache
MetricName: CacheHits
Period: 300
EvaluationPeriods: 3
DatapointsToAlarm: 3
ComparisonOperator: LessThanLowerThreshold
Threshold: 2.0
TreatMissingData: notBreaching
AlarmDescription: "Cache hit rate anomaly — possible cache warming loss or key namespace explosion — enable at week 3"
AlarmActions:
  - !Ref PlatformAlertsTopic
```

## Alert Routing for Anomaly Alarms

Given the 2-person team, anomaly alarms use a **lighter routing policy** than fixed-threshold alarms to avoid alert fatigue during the model stabilization period (weeks 3–6):

| Alarm Type | Route | SLA |
|------------|-------|-----|
| Anomaly alarm (any) | Slack `#platform-alerts` only | Review within 2 hours |
| Fixed-threshold CRITICAL alarm | Slack + PagerDuty page | 15-minute response |
| Composite alarm | Slack + PagerDuty page | Immediate |

Anomaly alarms do NOT page on-call directly. They are investigative signals, not definitive outage indicators. After 6 weeks of stable model operation, the team may elevate specific anomaly alarms to PagerDuty routing based on false-positive rate observed.

## Contributor Insights Rules

CloudWatch Contributor Insights identifies the top contributors to a metric change. Two rules are configured:

### Top 10 slowest endpoints

```json
{
  "Schema": { "Name": "CloudWatchLogRule", "Version": 1 },
  "AggregateOn": "Count",
  "Contribution": {
    "Filters": [{ "Match": "$.duration", "GreaterThan": 500 }],
    "Keys": ["$.path"]
  },
  "LogFormat": "JSON",
  "LogGroupNames": ["/ecs/platform/platform-api"],
  "Name": "slow-endpoints"
}
```

Reports the top 10 paths generating responses > 500ms. Updates every minute. Useful post-incident for identifying which endpoint regressed.

### Top user IDs by error rate

```json
{
  "Schema": { "Name": "CloudWatchLogRule", "Version": 1 },
  "AggregateOn": "Count",
  "Contribution": {
    "Filters": [{ "Match": "$.level", "EqualTo": "error" }],
    "Keys": ["$.userId"]
  },
  "LogFormat": "JSON",
  "LogGroupNames": ["/ecs/platform/platform-api"],
  "Name": "error-by-user"
}
```

Reports top 10 userIds in error logs. Helps distinguish a systemic error from one user's bad state (e.g., corrupted session).

## CDK Provisioning Note

Anomaly Detection models are created via the `aws_cloudwatch.CfnAnomalyDetector` L1 CDK construct. The alarms that reference them use `aws_cloudwatch.CfnAlarm` with `ThresholdMetricId` pointing to the anomaly band expression. These resources are gated behind the `AnomalyDetectionEnabled` CloudFormation parameter — they are provisioned in CDK but disabled by default, enabling a clean `cdk deploy --parameters AnomalyDetectionEnabled=true` activation at week 3 without a code change.
