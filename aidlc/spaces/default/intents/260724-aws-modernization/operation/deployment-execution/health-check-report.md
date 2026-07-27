# Health Check Report

**Status**: Not yet executed. This document defines the health check criteria and monitoring baseline for the shared environment. It will be updated with live results after first deployment. References `environment-provisioning/validation-report.md`, `deployment-pipeline/deployment-strategy.md`, and `construction/build-and-test/build-test-results.md`.

## ECS Service Health Criteria

| Service | Target Group Health | Minimum Running Tasks | Health Check Path |
|---------|--------------------|--------------------|------------------|
| S1 web (`platform-web`) | ≥ 1 healthy | 1 | `GET /api/health` → HTTP 200 |
| S2 platform-api (`platform-platform-api`) | 1 healthy | 1 | `GET /health` → HTTP 200 |
| S3 interview-runtime (`platform-interview-runtime`) | ≥ 1 healthy | 1 | `GET /health` → HTTP 200 |

S4 and S5 are not long-running services; they have no persistent health check.

## CloudWatch Alarm Baseline

Alarms fire to `platform-alerts` SNS topic. Alert criteria per service:

| Alarm | Metric | Threshold | Action |
|-------|--------|-----------|--------|
| web-cpu-high | ECS CPUUtilization (web) | > 85% for 5 min | Alert; investigate scaling |
| api-cpu-high | ECS CPUUtilization (api) | > 80% for 5 min | Alert; evaluate coordination POC |
| api-memory-high | ECS MemoryUtilization (api) | > 85% for 5 min | Alert |
| alb-5xx-rate | ALB HTTPCode_Target_5XX_Count | > 10 per 5 min | Alert; investigate error rate |
| rds-connections-high | RDS DatabaseConnections | > 80% of max_connections | Alert; check connection pooling |
| rds-cpu-high | RDS CPUUtilization | > 80% for 5 min | Alert |
| redis-evictions | ElastiCache Evictions | > 0 per minute | Alert; review cache size |
| sqs-dlq-depth | SQS ApproximateNumberOfMessagesVisible (DLQ) | > 0 | Alert; investigate job failures |
| job-queue-age | SQS ApproximateAgeOfOldestMessage | > 600s | Alert; check worker scaling |

## SLO Thresholds

Defined from NFR requirements and performance design artifacts:

| Endpoint | p50 target | p95 target | p99 target |
|----------|-----------|-----------|-----------|
| Job search (`GET /api/jobs`) | < 100ms | < 500ms | < 1000ms |
| Job apply (`POST /api/applications`) | < 200ms | < 800ms | < 2000ms |
| Profile update (`PATCH /api/users/profile`) | < 150ms | < 600ms | < 1500ms |
| Auth login (`POST /api/auth/login`) | < 200ms | < 500ms | < 1000ms |
| Portfolio showcase (`GET /api/portfolio/:id`) | < 100ms | < 400ms | < 800ms |

k6 load tests at `packages/platform-api/test/load/` enforce these thresholds before shared-environment deployment.

## Post-Deployment Health Check Checklist

After first CDK deploy and ECS service start:

### Infrastructure Health

- [ ] All ECS services: `runningCount ≥ 1` (web, api, interview)
- [ ] All ALB target groups: at least 1 healthy target
- [ ] RDS instance: `DBInstanceStatus: available`
- [ ] ElastiCache: `CacheClusterStatus: available`
- [ ] SQS queues: both `platform-job-queue` and `platform-job-queue-dlq` exist
- [ ] CloudWatch Log Groups: receiving entries from ECS tasks within 5 minutes of startup
- [ ] X-Ray: traces appearing in X-Ray console from platform-api and web services

### Application Health

- [ ] Smoke tests all pass (see smoke-test-results.md)
- [ ] No ERROR log entries in `/ecs/platform-api` CloudWatch log group within first 5 minutes (excluding expected startup logs)
- [ ] ALB access logs written to `platform-alb-logs` S3 bucket
- [ ] No SQS DLQ messages (DLQ should be empty on fresh environment)

### Security Posture

- [ ] No security groups with unexpected inbound rules (compare to environment-inventory.md)
- [ ] All ECS tasks running as UID 1000 (non-root)
- [ ] Secrets not appearing in CloudWatch logs or ECS task definition plaintext
- [ ] VPC Flow Logs active (check CloudWatch Logs for VPC flow log group)

## Health Report Template

When first deployment completes, update this section with actual results:

| Check | Date | Status | Notes |
|-------|------|--------|-------|
| ECS services stable | TBD | PENDING | — |
| Smoke tests | TBD | PENDING | — |
| CloudWatch alarms configured | TBD | PENDING | — |
| X-Ray traces visible | TBD | PENDING | — |
| k6 load tests pass | TBD | PENDING | Run in isolated validation window |
| First stable SHA recorded | TBD | PENDING | Written to S3 by deploy.yml |
