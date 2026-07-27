# Monitoring Design — data-contracts

## Upstream Coverage

Consumes:
- `construction/data-contracts/nfr-design/security-design.md` (§8 Audit Logging Design, §8.4 Failure Alerting Chain)
- `construction/data-contracts/nfr-requirements/tech-stack-decisions.md` (CloudWatch for migration audit)
- `inception/application-design/services.md` (§11 observability responsibilities)

---

## 1. Monitoring Scope

The `data-contracts` unit is a spec-kind package with no persistent runtime. Monitoring covers:

1. **Migration pipeline execution** — success/failure, duration, applied files
2. **RDS PostgreSQL health** — instance metrics, connection capacity, storage
3. **Secret rotation health** — rotation success, upcoming expiry
4. **Pipeline security** — unauthorized access attempts, role assumption

---

## 2. CloudWatch Metrics

### 2.1 Custom Metrics (Namespace: DataContracts/Migration)

| Metric Name | Unit | Dimensions | Source | Description |
|-------------|------|------------|--------|-------------|
| MigrationExecutionCount | Count | Status={success,failure}, Branch | Pipeline audit script | Count of migration runs |
| MigrationDurationMs | Milliseconds | Branch | Pipeline audit script | Total migration execution time |
| MigrationFilesApplied | Count | Branch | Pipeline audit script | Number of SQL files applied per run |
| MigrationRollbackCount | Count | Reason={manual,auto} | Pipeline audit script | Rollback executions |

**Emission**: Custom metrics are published by the pipeline post-build script using `aws cloudwatch put-metric-data`.

### 2.2 RDS Instance Metrics (Namespace: AWS/RDS, auto-collected)

| Metric | Alarm Threshold | Period | Rationale |
|--------|----------------|--------|-----------|
| CPUUtilization | > 80% sustained 10 min | 1 min | Instance right-sizing signal |
| FreeableMemory | < 500 MB for 5 min | 1 min | Memory pressure warning |
| FreeStorageSpace | < 2 GB | 5 min | Storage auto-scaling verification |
| DatabaseConnections | > 80 (of ~120 max for t4g.medium) | 1 min | Connection pool exhaustion |
| ReadLatency | > 20 ms p99 for 5 min | 1 min | I/O performance degradation |
| WriteLatency | > 50 ms p99 for 5 min | 1 min | Migration write performance |
| DiskQueueDepth | > 10 sustained 5 min | 1 min | I/O saturation |
| SwapUsage | > 0 for 5 min | 1 min | Memory insufficiency signal |
| ReplicaLag | N/A (no replicas in Bolt 01) | — | Future: read replica health |

### 2.3 Secrets Manager Metrics (Namespace: AWS/SecretsManager)

| Metric | Alarm Threshold | Description |
|--------|----------------|-------------|
| RotationSucceeded | Absence > 35 days | Rotation not completing on schedule |
| RotationFailed | > 0 in 24h | Rotation Lambda error |

### 2.4 CodeBuild Metrics (Namespace: AWS/CodeBuild)

| Metric | Alarm Threshold | Description |
|--------|----------------|-------------|
| FailedBuilds | > 0 | Migration build failure |
| Duration | > 600000 ms (10 min) | Unusually long migration |
| SucceededBuilds | Absence > 7 days | Pipeline not running (staleness) |

---

## 3. CloudWatch Alarms

### 3.1 Critical Alarms (immediate notification)

| Alarm Name | Metric | Condition | Actions |
|------------|--------|-----------|---------|
| dc-migration-failure | DataContracts/Migration.MigrationExecutionCount [Status=failure] | >= 1 in 1 evaluation period (1 min) | SNS: data-contracts-migration-alerts |
| dc-rds-storage-critical | AWS/RDS.FreeStorageSpace | < 1 GB for 1 period (5 min) | SNS: data-contracts-migration-alerts |
| dc-rds-connections-critical | AWS/RDS.DatabaseConnections | > 100 for 2 periods (2 min) | SNS: data-contracts-migration-alerts |
| dc-secret-rotation-failed | Custom check (EventBridge rule) | RotationFailed event | SNS: data-contracts-migration-alerts |

### 3.2 Warning Alarms (email notification, non-urgent)

| Alarm Name | Metric | Condition | Actions |
|------------|--------|-----------|---------|
| dc-rds-cpu-high | AWS/RDS.CPUUtilization | > 80% for 10 min | SNS: data-contracts-warnings |
| dc-rds-memory-low | AWS/RDS.FreeableMemory | < 500 MB for 5 min | SNS: data-contracts-warnings |
| dc-rds-storage-warning | AWS/RDS.FreeStorageSpace | < 2 GB for 5 min | SNS: data-contracts-warnings |
| dc-migration-duration-high | DataContracts/Migration.MigrationDurationMs | > 120000 (2 min) | SNS: data-contracts-warnings |
| dc-rds-swap | AWS/RDS.SwapUsage | > 0 for 5 min | SNS: data-contracts-warnings |
| dc-pipeline-stale | Custom check (EventBridge scheduled rule) | No successful migration in 7 days | SNS: data-contracts-warnings |

### 3.3 Composite Alarms

| Alarm Name | Composition | Rationale |
|------------|-------------|-----------|
| dc-rds-health-degraded | dc-rds-cpu-high AND dc-rds-memory-low | Combined resource pressure indicates right-sizing needed |

---

## 4. CloudWatch Logs

### 4.1 Log Groups

| Log Group | Retention | Encryption | Purpose |
|-----------|-----------|------------|---------|
| /aws/migration/data-contracts | 90 days | aws/logs KMS | Migration audit trail (structured JSON) |
| /aws/codebuild/data-contracts-migrate | 30 days | aws/logs KMS | Build execution logs |
| /aws/rds/instance/<instance-id>/postgresql | 30 days | aws/logs KMS | RDS PostgreSQL error log |
| /aws/lambda/rds-password-rotator-data-contracts | 14 days | aws/logs KMS | Rotation Lambda execution |

### 4.2 Log Metric Filters

| Filter Name | Log Group | Pattern | Metric |
|-------------|-----------|---------|--------|
| MigrationFailure | /aws/migration/data-contracts | { $.outcome = "failure" } | DataContracts/Migration.MigrationExecutionCount [Status=failure] |
| MigrationSuccess | /aws/migration/data-contracts | { $.outcome = "success" } | DataContracts/Migration.MigrationExecutionCount [Status=success] |
| MigrationDuration | /aws/migration/data-contracts | { $.totalDurationMs = * } | DataContracts/Migration.MigrationDurationMs |
| RDSLockTimeout | /aws/rds/.../postgresql | "lock timeout" | DataContracts/RDS.LockTimeoutCount |
| RDSDeadlock | /aws/rds/.../postgresql | "deadlock detected" | DataContracts/RDS.DeadlockCount |

### 4.3 Migration Audit Log Format

Every migration execution emits a structured JSON entry:

```json
{
  "timestamp": "2026-07-28T14:30:00.000Z",
  "event": "migration.executed",
  "correlationId": "build-<codebuild-build-number>",
  "actor": {
    "type": "pipeline",
    "buildId": "<codebuild-build-id>",
    "sourceVersion": "<commit-sha>",
    "repository": "<org>/<repo>",
    "branch": "<integration-branch>",
    "iamRole": "arn:aws:iam::<account>:role/data-contracts-codebuild-role"
  },
  "target": {
    "dbIdentifier": "<rds-instance-id>",
    "database": "aws_debut",
    "host": "<rds-endpoint>"
  },
  "migrations": [
    {
      "file": "0001_create_users.sql",
      "status": "applied",
      "durationMs": 120
    },
    {
      "file": "0002_create_user_profiles.sql",
      "status": "applied",
      "durationMs": 85
    }
  ],
  "outcome": "success",
  "totalMigrationsApplied": 2,
  "totalDurationMs": 450,
  "schemaVersion": "0002"
}
```

---

## 5. X-Ray Tracing

**Not applicable** for Bolt 01. The `data-contracts` unit has no persistent runtime to instrument with X-Ray. However:

- CodeBuild supports X-Ray tracing for build execution. Enable when cross-service trace correlation is needed.
- Consuming services (S2, S3, S5) trace their database queries. The RDS instance appears as a downstream node in their X-Ray service maps automatically.

**Future (Bolt 02+)**: If migration execution becomes part of a larger deployment workflow traced end-to-end, enable X-Ray active tracing on the CodeBuild project.

---

## 6. Dashboards

### Dashboard: DataContracts-Migration-Health

| Panel | Type | Metrics | Period |
|-------|------|---------|--------|
| Migration Success Rate | Number (stat) | MigrationExecutionCount [success] / total | 30 days |
| Last Migration Time | Number (stat) | Most recent MigrationDurationMs | Latest |
| Migration History | Bar chart | MigrationExecutionCount by Status | 30 days, daily |
| Migration Duration Trend | Line chart | MigrationDurationMs p50, p90, p99 | 30 days |
| Files Applied per Run | Line chart | MigrationFilesApplied | 30 days |
| RDS CPU Utilization | Line chart | AWS/RDS.CPUUtilization | 7 days, 5 min |
| RDS Free Storage | Line chart | AWS/RDS.FreeStorageSpace | 30 days, 1 hour |
| RDS Connections | Line chart | AWS/RDS.DatabaseConnections | 7 days, 1 min |
| RDS Read/Write Latency | Line chart | AWS/RDS.ReadLatency, WriteLatency | 7 days, 1 min |
| Secret Rotation Status | Number (stat) | Days since last successful rotation | Latest |
| Active Alarms | Alarm status widget | All dc-* alarms | Current |

### Dashboard: DataContracts-RDS-Deep-Dive

| Panel | Type | Metrics | Period |
|-------|------|---------|--------|
| CPU Utilization | Line | CPUUtilization | 24h, 1 min |
| Freeable Memory | Line | FreeableMemory | 24h, 1 min |
| IOPS | Stacked area | ReadIOPS, WriteIOPS | 24h, 1 min |
| Throughput | Stacked area | ReadThroughput, WriteThroughput | 24h, 1 min |
| Queue Depth | Line | DiskQueueDepth | 24h, 1 min |
| Network Throughput | Line | NetworkReceiveThroughput, NetworkTransmitThroughput | 24h, 1 min |
| Swap Usage | Line | SwapUsage | 7 days, 5 min |
| DB Connections | Line | DatabaseConnections | 24h, 1 min |
| Lock Timeouts | Bar | Custom: LockTimeoutCount | 7 days, 1 hour |
| Deadlocks | Bar | Custom: DeadlockCount | 7 days, 1 hour |

---

## 7. Alert Routing

```
Migration Failure / Critical RDS Issue
  → CloudWatch Alarm (ALARM state)
    → SNS Topic: data-contracts-migration-alerts
      → Email: on-call-team@<domain>
      → (Future Bolt 02+: Slack webhook integration)
      → (Future: PagerDuty integration for P1)

Warning (non-urgent)
  → CloudWatch Alarm (ALARM state)
    → SNS Topic: data-contracts-warnings
      → Email: platform-team@<domain>
```

### Escalation Policy

| Severity | Response Time | Channel | Condition |
|----------|--------------|---------|-----------|
| Critical | < 30 min | Email + future Slack/PagerDuty | Migration failure, storage critical, connection exhaustion |
| Warning | < 4 hours (business hours) | Email | CPU/memory pressure, duration anomaly, staleness |
| Informational | Next business day | Dashboard review | Trend changes, capacity planning signals |

---

## 8. EventBridge Rules (Monitoring-Related)

| Rule Name | Event Pattern | Target | Purpose |
|-----------|---------------|--------|---------|
| dc-secret-rotation-monitor | `{"source": ["aws.secretsmanager"], "detail-type": ["AWS API Call via CloudTrail"], "detail": {"eventName": ["RotationFailed"]}}` | SNS: data-contracts-migration-alerts | Rotation failure notification |
| dc-rds-event-monitor | RDS event notifications (failover, maintenance, configuration change) | SNS: data-contracts-warnings | RDS lifecycle events |
| dc-pipeline-staleness-check | Scheduled: rate(1 day) | Lambda: check last successful build timestamp | Pipeline not running detection |

---

## 9. SLO Definitions

| SLO | Target | Measurement | Alarm Threshold |
|-----|--------|-------------|-----------------|
| Migration Success Rate | 99% over 30-day rolling window | Successful / Total migration executions | < 95% in 7 days |
| Migration Duration | p95 < 60 seconds | MigrationDurationMs percentile | p95 > 120s for 3 consecutive runs |
| RDS Availability | 99.5% (per NFR-REL-001) | RDS instance uptime | CloudWatch: StatusCheckFailed > 0 |
| Secret Freshness | Rotation within 35 days | Days since last rotation | > 35 days without rotation |
| Schema Drift Detection | Zero drift between code and DB | CI validation (drizzle-kit check) | Any drift detected in CI |

---

## 10. Runbook References

| Scenario | Runbook Location | Key Steps |
|----------|-----------------|-----------|
| Migration failure | runbooks/data-contracts/migration-failure.md | 1. Check CloudWatch log for error detail 2. Identify failing SQL 3. Test against ephemeral DB 4. Fix and re-run or rollback |
| RDS storage full | runbooks/data-contracts/rds-storage.md | 1. Verify auto-scaling status 2. Check for bloat (VACUUM) 3. Increase max storage if needed |
| Secret rotation failure | runbooks/data-contracts/rotation-failure.md | 1. Check Lambda logs 2. Verify RDS connectivity 3. Manual rotation if needed |
| Connection exhaustion | runbooks/data-contracts/connection-exhaustion.md | 1. Identify connection sources 2. Kill idle connections 3. Consider RDS Proxy |

---

## Review
**Reviewer**: aidlc-architecture-reviewer-agent
**Status**: PENDING
