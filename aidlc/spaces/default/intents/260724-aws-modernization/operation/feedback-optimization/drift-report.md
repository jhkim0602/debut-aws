# Configuration & Infrastructure Drift Report

## Upstream Coverage

- Consumes: `operation/observability-setup/dashboards.md` (dashboard widget configuration as design baseline)
- Consumes: `operation/observability-setup/alarms.md` (alarm configuration as design baseline)
- Consumes: `operation/observability-setup/slo-config.md` (SLO targets — drift in these triggers incident response)
- Consumes: `operation/deployment-execution/deployment-log.md` (deployment state baseline)
- Consumes: `operation/incident-response/incident-plan.md` (drift-triggered escalation rules)

---

## Status: DESIGN-TO-IMPLEMENTATION AUDIT

No live infrastructure exists. This report audits design-to-code drift: where the implementation (CDK stacks, application code) has diverged from or not yet implemented the operational design specifications.

---

## 1. Design-to-Implementation Drift Analysis

### 1.1 Alarm Configuration Drift

| Design (alarms.md) | Implementation Status | Drift |
|---------------------|----------------------|-------|
| 30 CloudWatch alarms defined | CDK ObservabilityStack defines alarms | **Verify on deploy**: count match |
| 2 composite alarms | CDK composite alarm constructs | **Verify on deploy** |
| Auto-scaling trigger (SQS depth) | CDK Application Auto Scaling policy | **Verify on deploy** |
| Anomaly detection (disabled at deploy) | CDK parameter `AnomalyDetectionEnabled=false` | No drift — disabled by design |

### 1.2 SLO Measurement Drift

| Design (slo-config.md) | Implementation Status | Drift |
|--------------------------|----------------------|-------|
| Custom metric `platform/api/latency` with endpoint dimension | platform-api OTEL instrumentation | **Verify**: metric namespace matches |
| Custom metric `platform/interview/session_outcome` | interview-runtime event emission | **Verify on deploy** |
| SQS-based job completion rate | No custom logic needed (native SQS metrics) | No drift |
| Burn rate alert (14.4x) | `platform-api-slo-fast-burn` alarm in CDK | **Verify threshold calculation** |

### 1.3 Dashboard Widget Drift

| Design (dashboards.md) | Implementation Status | Drift |
|--------------------------|----------------------|-------|
| 4 dashboard sections (Overview, Data Layer, Application, SLO) | CDK Dashboard construct | **Verify widget count** |
| Log Insights queries in widgets | Query strings in CDK | **Verify log group names match** |

---

## 2. Configuration Drift Detection (Post-Deployment)

### 2.1 AWS Config Rules (Planned)

| Rule | Purpose | Remediation |
|------|---------|-------------|
| `ecs-task-definition-memory-hard-limit` | Detect task def changes outside CDK | Alert + redeploy from CDK |
| `rds-instance-public-access-check` | Ensure RDS stays private | Auto-remediate: disable public access |
| `elasticache-redis-cluster-automatic-backup-check` | Verify backup enabled | Alert project owner |
| `alb-waf-enabled` | WAF remains attached to ALB | Alert + redeploy |
| `vpc-flow-logs-enabled` | VPC flow logs active | Alert + enable |
| `secretsmanager-rotation-enabled-check` | Secret rotation active | Alert (not auto-remediate) |

### 2.2 CloudFormation Drift Detection

Schedule: Weekly (Monday 09:00 UTC) via EventBridge rule triggering `cloudformation:DetectStackDrift` for all 5 stacks.

| Stack | Expected State | Drift Action |
|-------|---------------|--------------|
| NetworkStack | STABLE (rarely changes) | Alert if any resource modified |
| DataStack | STABLE | Alert; investigate manual DB changes |
| ComputeStack | Dynamic (task defs update on deploy) | Alert only on non-deploy changes |
| ObservabilityStack | STABLE | Alert; redeploy from CDK |
| SecurityStack | CRITICAL — never drift | Immediate alert; investigate |

### 2.3 IaC Drift Prevention

| Control | Mechanism | Scope |
|---------|-----------|-------|
| CDK as sole change authority | IAM policies restrict console modifications | All stacks |
| `cdk diff` in CI pipeline | PR check shows infrastructure changes before merge | Every PR |
| Tag enforcement (`managed-by: cdk`) | AWS Config rule | All tagged resources |
| Manual change detection | CloudTrail → EventBridge → Slack alert for non-CDK API calls | Critical resources |

---

## 3. Application Configuration Drift

### 3.1 Environment Variables

| Variable | Source | Drift Risk |
|----------|--------|-----------|
| Database URL | Secrets Manager → ECS task def | Low (CDK-managed) |
| Redis URL | SSM Parameter → ECS task def | Low (CDK-managed) |
| JWT secret | Secrets Manager → ECS env | Low (rotation-safe) |
| Cognito IDs | SSM Parameter → ECS env | Low (stable) |
| OTEL endpoint | Hardcoded sidecar address | None (localhost:4317) |
| Feature flags | None configured (future: AppConfig) | N/A |

### 3.2 Schema Migration Drift

| Check | Method | Frequency |
|-------|--------|-----------|
| Migration files match running schema | `prisma migrate status` in CI | Every PR |
| No manual DDL detected | pg_stat_statements audit | Weekly |
| Schema version matches deployment record | Migration hash in deployment-log | Every deploy |

---

## 4. Drift Remediation Procedures

### 4.1 Detected Infrastructure Drift

```
1. Alert fires (Config rule or CFN drift detection)
2. Primary on-call acknowledges (Slack #platform-alerts)
3. Assess: Is drift intentional? (emergency bypass, manual hotfix?)
   - Yes → Document in audit.md; schedule CDK reconciliation within 24h
   - No → Immediate investigation; treat as potential security incident
4. Remediate: `cdk deploy --all` to reconcile
5. Verify: Run drift detection again to confirm resolution
6. Post-action: Review IAM permissions; tighten if console access was used
```

### 4.2 Detected Application Drift

```
1. CI pipeline reports schema drift or config mismatch
2. Block deployments until drift resolved
3. Identify source: manual change, failed migration, or concurrent modification
4. Resolve: Apply correct migration or revert unauthorized change
5. Add regression: Ensure CI check catches this class of drift going forward
```

---

## 5. Drift Monitoring Dashboard (Post-Deployment)

| Widget | Metric | Alert |
|--------|--------|-------|
| CFN Drift Status | `AWS/CloudFormation DriftStatus` per stack | Any DRIFTED → Slack |
| Config Rule Compliance | `AWS/Config ComplianceByConfigRule` | Any NON_COMPLIANT → Slack |
| Manual API calls (CloudTrail) | EventBridge filter for non-CDK principals | Any match → Slack |
| Schema version match | Custom metric from deployment pipeline | Mismatch → P3 |
