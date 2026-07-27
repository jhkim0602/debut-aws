# Incident Response Runbooks

This document provides step-by-step operational runbooks for each P1/P2 alarm scenario. Each runbook is self-contained and designed to be followed by the on-call responder within the defined SLA windows.

## Prerequisites

- AWS CLI configured with appropriate IAM credentials
- Access to CloudWatch Logs Insights, ECS console, and RDS console
- Slack #platform-alerts channel membership
- PagerDuty account with platform-cluster service access
- SSH/Session Manager access to ECS tasks (via `aws ecs execute-command`)

---

## Runbook 1: P1 — platform-availability-degraded (Composite Alarm)

### Trigger Condition

Composite alarm fires when BOTH conditions are true simultaneously:
- `platform-alb-5xx-high`: ALB 5xx count > 10 in 5 minutes (sum)
- `platform-api-unhealthy-host`: UnHealthyHostCount >= 1 for 2 consecutive 60s periods

This indicates the platform-api service is actively degraded and serving errors to users. Maps to `U2_DOWN` degradation level.

### Response SLA

| Metric | Target |
|--------|--------|
| Acknowledge | 15 minutes |
| Contain | 30 minutes |
| Resolve | 2 hours |

### Immediate Actions (< 5 minutes)

1. **Acknowledge the incident** in PagerDuty and post in #platform-alerts:
   ```
   ACK: platform-availability-degraded triggered at <timestamp>. Investigating.
   ```

2. **Verify platform-api task status**:
   ```bash
   aws ecs describe-services \
     --cluster platform-cluster \
     --services platform-platform-api \
     --query 'services[0].{desired:desiredCount,running:runningCount,pending:pendingCount,deployments:deployments[*].{status:status,running:runningCount,desired:desiredCount,taskDef:taskDefinition}}'
   ```

3. **Check ALB target health**:
   ```bash
   aws elbv2 describe-target-health \
     --target-group-arn "arn:aws:elasticloadbalancing:us-east-1:<account>:targetgroup/platform-api-tg/<id>" \
     --query 'TargetHealthDescriptions[*].{target:Target.Id,health:TargetHealth.State,reason:TargetHealth.Reason}'
   ```

4. **Check for recent deployments** (last 30 minutes):
   ```bash
   aws ecs describe-services \
     --cluster platform-cluster \
     --services platform-platform-api \
     --query 'services[0].events[:5]'
   ```

### Investigation Steps (5-30 minutes)

5. **Query application logs for errors** (CloudWatch Logs Insights):
   ```
   fields @timestamp, @message, level, error_code, correlation_id
   | filter @logStream like /platform-api/
   | filter level = "ERROR"
   | sort @timestamp desc
   | limit 50
   ```
   Log group: `/ecs/platform/platform-api`

6. **Check 5xx error distribution by endpoint**:
   ```
   fields @timestamp, method, path, status_code, response_time_ms
   | filter status_code >= 500
   | stats count(*) as error_count by path, status_code
   | sort error_count desc
   | limit 20
   ```
   Log group: `/ecs/platform/platform-api`

7. **Check ECS task stopped reasons** (if task count dropped):
   ```bash
   aws ecs list-tasks \
     --cluster platform-cluster \
     --service-name platform-platform-api \
     --desired-status STOPPED \
     --query 'taskArns[:5]'

   # For each stopped task:
   aws ecs describe-tasks \
     --cluster platform-cluster \
     --tasks <task-arn> \
     --query 'tasks[*].{stopCode:stopCode,stoppedReason:stoppedReason,stoppedAt:stoppedAt,containers[0].exitCode:containers[0].exitCode}'
   ```

8. **Check downstream dependencies** (circuit breaker states):
   ```bash
   aws cloudwatch get-metric-data \
     --metric-data-queries '[
       {"Id":"pg_cb","MetricStat":{"Metric":{"Namespace":"platform-core","MetricName":"pg.circuit_breaker.state","Dimensions":[{"Name":"circuit","Value":"pg"}]},"Period":60,"Stat":"Maximum"}},
       {"Id":"bedrock_cb","MetricStat":{"Metric":{"Namespace":"platform-core","MetricName":"bedrock.circuit_breaker.state","Dimensions":[{"Name":"circuit","Value":"bedrock-haiku"}]},"Period":60,"Stat":"Maximum"}}
     ]' \
     --start-time "$(date -u -v-15M '+%Y-%m-%dT%H:%M:%S')" \
     --end-time "$(date -u '+%Y-%m-%dT%H:%M:%S')"
   ```

9. **Check RDS connectivity** (if pg circuit breaker is OPEN):
   ```bash
   aws rds describe-db-instances \
     --db-instance-identifier platform-db \
     --query 'DBInstances[0].{status:DBInstanceStatus,cpu:ProcessorFeatures,az:AvailabilityZone}'
   ```

### Resolution Paths

#### Path A: Recent deployment caused the issue (ROLLBACK)

**Decision criteria**: Issue started within 30 minutes of a deployment; no external dependency failure.

1. **Trigger rollback**:
   ```bash
   # Via GitHub Actions workflow dispatch:
   gh workflow run rollback.yml -f reason="P1: platform-availability-degraded post-deploy regression"
   ```

   Or manual rollback:
   ```bash
   aws s3 cp "s3://<account>-platform-deploy-audit/rollback/last-stable.json" last-stable.json
   STABLE_SHA=$(jq -r .sha last-stable.json)

   aws ecs update-service \
     --cluster platform-cluster \
     --service platform-platform-api \
     --task-definition "platform-api-task-def:${STABLE_REVISION}" \
     --force-new-deployment

   aws ecs wait services-stable \
     --cluster platform-cluster \
     --services platform-platform-api
   ```

2. **Verify recovery**: Confirm ALB returns healthy targets and 5xx rate drops.

3. **Note**: S2 platform-api uses stop-before-start (minimumHealthyPercent=0, maximumPercent=100). Rollback involves ~30 seconds of downtime while the stable task starts. ALB returns 502 during this window.

#### Path B: External dependency failure (WAIT + MITIGATE)

**Decision criteria**: Circuit breaker alarms show OPEN state for RDS, Redis, or Bedrock. No recent deployment.

1. Check specific dependency health (see Runbook 3 for RDS/Redis, Runbook 5 for Bedrock).
2. If RDS is the root cause, follow database remediation in Runbook 3.
3. If the dependency is AWS-managed and unrecoverable from our side, document and wait for AWS recovery.
4. Consider scaling interview-runtime and web services to handle retry storms.

#### Path C: Task crash loop (FIX FORWARD)

**Decision criteria**: ECS task repeatedly stops with OOMKilled, segfault, or application panic. Not caused by a dependency.

1. **Force restart** (may resolve transient state corruption):
   ```bash
   aws ecs update-service \
     --cluster platform-cluster \
     --service platform-platform-api \
     --force-new-deployment
   ```

2. If crash loop persists, rollback to last stable (Path A).

### Escalation

| Condition | Action |
|-----------|--------|
| Not contained within 30 minutes | Escalate to `<secondary-oncall>` |
| Not resolved within 1 hour | Escalate to `<project-owner>` |
| Data loss suspected | Immediate escalation to `<project-owner>` |

---

## Runbook 2: P1 — platform-api-task-loss (ECS Task Count = 0)

### Trigger Condition

Alarm `platform-api-task-loss` fires when:
- ECS RunningTaskCount for ServiceName=platform-api drops to 0
- Evaluation: 1 of 1 periods at 60s granularity
- TreatMissingData: breaching (missing data = outage)

This is a complete service outage for the platform-api. All API requests return ALB 502.

### Response SLA

| Metric | Target |
|--------|--------|
| Acknowledge | 15 minutes |
| Contain | 30 minutes |
| Resolve | 2 hours |

### Immediate Actions (< 5 minutes)

1. **Acknowledge in PagerDuty** and post to #platform-alerts.

2. **Check current service state**:
   ```bash
   aws ecs describe-services \
     --cluster platform-cluster \
     --services platform-platform-api \
     --query 'services[0].{desired:desiredCount,running:runningCount,pending:pendingCount,status:status}'
   ```

3. **Check if ECS is attempting to relaunch**:
   ```bash
   aws ecs list-tasks \
     --cluster platform-cluster \
     --service-name platform-platform-api \
     --desired-status RUNNING
   ```

4. **Force a new deployment** (immediate recovery attempt):
   ```bash
   aws ecs update-service \
     --cluster platform-cluster \
     --service platform-platform-api \
     --force-new-deployment
   ```

### Investigation Steps (5-30 minutes)

5. **Find stopped task and reason**:
   ```bash
   aws ecs list-tasks \
     --cluster platform-cluster \
     --service-name platform-platform-api \
     --desired-status STOPPED \
     --query 'taskArns[:3]'

   aws ecs describe-tasks \
     --cluster platform-cluster \
     --tasks <task-arn> \
     --query 'tasks[*].{stopCode:stopCode,stoppedReason:stoppedReason,stoppedAt:stoppedAt,containers[*].{name:name,exitCode:exitCode,reason:reason}}'
   ```

6. **Check for OOM kill** (common cause):
   ```
   fields @timestamp, @message
   | filter @message like /OutOfMemory|OOMKilled|memory/
   | sort @timestamp desc
   | limit 10
   ```
   Log group: `/ecs/platform/platform-api`

7. **Check for health check failures** (ECS may have killed the task):
   ```bash
   aws ecs describe-services \
     --cluster platform-cluster \
     --services platform-platform-api \
     --query 'services[0].events[:10]'
   ```

8. **Check Fargate capacity** (rare but possible):
   ```bash
   # Look for "RESOURCE:FARGATE" in stopped reason
   aws ecs describe-tasks \
     --cluster platform-cluster \
     --tasks <task-arn> \
     --query 'tasks[0].stoppedReason'
   ```

### Resolution Paths

#### Path A: Task crashed and ECS is relaunching (WAIT)

If `pendingCount > 0` from step 2, ECS is already recovering.

1. Wait for task to reach RUNNING state (typically < 2 minutes).
2. Verify health check passes:
   ```bash
   # Poll until healthy
   aws elbv2 describe-target-health \
     --target-group-arn "arn:aws:elasticloadbalancing:us-east-1:<account>:targetgroup/platform-api-tg/<id>"
   ```

#### Path B: Task crash looping (ROLLBACK)

If the task stops repeatedly within 5 minutes:

1. Check if a recent deployment is the cause (step 7 events).
2. Rollback to last stable task definition:
   ```bash
   aws s3 cp "s3://<account>-platform-deploy-audit/rollback/last-stable.json" last-stable.json
   STABLE_REVISION=$(jq -r .task_def_revision last-stable.json)

   aws ecs update-service \
     --cluster platform-cluster \
     --service platform-platform-api \
     --task-definition "platform-api-task-def:${STABLE_REVISION}" \
     --force-new-deployment
   ```

#### Path C: Fargate capacity unavailable (CROSS-AZ)

If stopped reason indicates `RESOURCE:FARGATE`:

1. Check if the issue is AZ-specific:
   ```bash
   aws ecs describe-tasks \
     --cluster platform-cluster \
     --tasks <task-arn> \
     --query 'tasks[0].availabilityZone'
   ```

2. Update service to use a different subnet (temporary):
   ```bash
   aws ecs update-service \
     --cluster platform-cluster \
     --service platform-platform-api \
     --network-configuration "awsvpcConfiguration={subnets=[<other-az-subnet>],securityGroups=[<sg-id>],assignPublicIp=DISABLED}" \
     --force-new-deployment
   ```

### Escalation

| Condition | Action |
|-----------|--------|
| Task not recovered within 10 minutes | Escalate to `<secondary-oncall>` |
| Crash loop not resolved by rollback | Escalate to `<project-owner>` |
| Fargate regional capacity issue | File AWS Support case (Business support) |

---

## Runbook 3: P2 — platform-data-layer-degraded (Composite Alarm)

### Trigger Condition

Composite alarm fires when BOTH conditions are true simultaneously:
- `platform-rds-cpu-high`: RDS CPUUtilization > 80% for 3 consecutive 60s periods
- `platform-redis-evictions`: ElastiCache Evictions > 0 for 1 period (60s)

This indicates coordinated data-layer pressure: cache evictions force more misses, which fall through to PostgreSQL, driving RDS CPU up. Leading indicator for pg.circuit_breaker OPEN state.

### Response SLA

| Metric | Target |
|--------|--------|
| Acknowledge | 30 minutes |
| Contain | 2 hours |
| Resolve | 8 hours |

### Immediate Actions (< 5 minutes)

1. **Acknowledge** in PagerDuty and post to #platform-alerts.

2. **Assess RDS current state**:
   ```bash
   aws cloudwatch get-metric-statistics \
     --namespace AWS/RDS \
     --metric-name CPUUtilization \
     --dimensions Name=DBInstanceIdentifier,Value=platform-db \
     --start-time "$(date -u -v-30M '+%Y-%m-%dT%H:%M:%S')" \
     --end-time "$(date -u '+%Y-%m-%dT%H:%M:%S')" \
     --period 60 \
     --statistics Average Maximum
   ```

3. **Assess Redis eviction rate**:
   ```bash
   aws cloudwatch get-metric-statistics \
     --namespace AWS/ElastiCache \
     --metric-name Evictions \
     --dimensions Name=CacheClusterId,Value=platform-redis \
     --start-time "$(date -u -v-30M '+%Y-%m-%dT%H:%M:%S')" \
     --end-time "$(date -u '+%Y-%m-%dT%H:%M:%S')" \
     --period 60 \
     --statistics Sum
   ```

4. **Check connection pool saturation** (leading P1 indicator):
   ```bash
   aws cloudwatch get-metric-statistics \
     --namespace AWS/RDS \
     --metric-name DatabaseConnections \
     --dimensions Name=DBInstanceIdentifier,Value=platform-db \
     --start-time "$(date -u -v-15M '+%Y-%m-%dT%H:%M:%S')" \
     --end-time "$(date -u '+%Y-%m-%dT%H:%M:%S')" \
     --period 60 \
     --statistics Maximum
   ```

### Investigation Steps (5 minutes - 2 hours)

5. **Identify top queries consuming CPU** (CloudWatch Logs Insights on RDS slow query log):
   ```
   fields @timestamp, db_user, duration_ms, query
   | filter duration_ms > 100
   | stats count(*) as query_count, avg(duration_ms) as avg_ms by query
   | sort avg_ms desc
   | limit 20
   ```

6. **Check Redis key count and memory breakdown**:
   ```bash
   # Via ECS execute-command to platform-api task
   aws ecs execute-command \
     --cluster platform-cluster \
     --task <platform-api-task-id> \
     --container platform-api \
     --interactive \
     --command "redis-cli -h platform-redis.xxxxx.cache.amazonaws.com INFO memory"
   ```

7. **Check if identity cache namespace is the source of evictions**:
   ```bash
   # Check key counts by namespace pattern
   aws ecs execute-command \
     --cluster platform-cluster \
     --task <platform-api-task-id> \
     --container platform-api \
     --interactive \
     --command "redis-cli -h platform-redis.xxxxx.cache.amazonaws.com --scan --pattern 'identity:*' | wc -l"
   ```

8. **Check for connection pool wait queue** (application metric):
   ```bash
   aws cloudwatch get-metric-statistics \
     --namespace platform-core \
     --metric-name pg.pool.waiting \
     --dimensions Name=service,Value=platform-api \
     --start-time "$(date -u -v-15M '+%Y-%m-%dT%H:%M:%S')" \
     --end-time "$(date -u '+%Y-%m-%dT%H:%M:%S')" \
     --period 60 \
     --statistics Maximum
   ```

### Resolution Paths

#### Path A: Traffic spike causing cache pressure (SCALE)

**Decision criteria**: Evictions started with a traffic increase; no code deployment; no query change.

1. **Flush rate-limit keys** (safe; they regenerate):
   ```bash
   aws ecs execute-command \
     --cluster platform-cluster \
     --task <platform-api-task-id> \
     --container platform-api \
     --interactive \
     --command "redis-cli -h platform-redis.xxxxx.cache.amazonaws.com --scan --pattern 'ratelimit:*' | xargs redis-cli DEL"
   ```

2. If evictions persist, consider upgrading ElastiCache node type (requires downtime for single-node cluster):
   - Evaluate: Is this a sustained pattern or transient spike?
   - If sustained: Schedule maintenance window for `cache.t4g.small` upgrade.

#### Path B: Runaway query or missing index (FIX FORWARD)

**Decision criteria**: A specific query dominates CPU; likely caused by a recent schema change or new code path.

1. Identify the problematic query from step 5.
2. If it is a sequential scan that should use an index:
   ```sql
   -- Check query plan
   EXPLAIN ANALYZE <problematic-query>;
   ```
3. Add missing index via migration if safe.
4. If the query is from a recent deployment, consider rollback (Path C).

#### Path C: Recent deployment introduced regression (ROLLBACK)

**Decision criteria**: Data layer degradation started within 30 minutes of a deployment.

1. Trigger application rollback per Runbook 1, Path A.
2. After rollback, verify RDS CPU and Redis evictions return to baseline.

### Escalation

| Condition | Action |
|-----------|--------|
| RDS connections > 190 (CRITICAL threshold) | Escalate immediately — P1 imminent |
| pg.circuit_breaker enters OPEN state | Promote to P1; follow Runbook 1 |
| Not contained within 2 hours | Escalate to `<project-owner>` |

---

## Runbook 4: P2 — DLQ Depth (platform-job-queue-dlq or ai-jobs-dlq)

### Trigger Condition

Either alarm fires when:
- `platform-job-queue-dlq-depth`: ApproximateNumberOfMessagesVisible > 0 on `platform-job-queue-dlq`
- `platform-ai-jobs-dlq-depth`: ApproximateNumberOfMessagesVisible > 0 on `ai-jobs-dlq`

A message reaching the DLQ has exhausted its 3 receive attempts (max_receive_count: 3) and requires investigation. The message will not be processed again without operator intervention.

### Response SLA

| Metric | Target |
|--------|--------|
| Acknowledge | 30 minutes |
| Contain | 2 hours |
| Resolve | 8 hours |

### Immediate Actions (< 5 minutes)

1. **Acknowledge** in PagerDuty and post to #platform-alerts.

2. **Check DLQ depth and message ages**:
   ```bash
   # Platform job queue DLQ
   aws sqs get-queue-attributes \
     --queue-url "https://sqs.us-east-1.amazonaws.com/<account>/platform-job-queue-dlq" \
     --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible

   # AI jobs DLQ
   aws sqs get-queue-attributes \
     --queue-url "https://sqs.us-east-1.amazonaws.com/<account>/ai-jobs-dlq" \
     --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible
   ```

3. **Sample DLQ messages** (peek without consuming):
   ```bash
   aws sqs receive-message \
     --queue-url "https://sqs.us-east-1.amazonaws.com/<account>/<dlq-name>" \
     --max-number-of-messages 5 \
     --visibility-timeout 0 \
     --message-attribute-names All \
     --attribute-names All
   ```

### Investigation Steps (5 minutes - 2 hours)

4. **Classify failure reason** from message attributes:
   - Check `error_code` attribute on DLQ messages
   - Cross-reference with non-retryable error codes in reliability-design.md section 2.3
   - If `DEPENDENCY_BEDROCK_ERROR`: Bedrock was unavailable during all 3 attempts
   - If `JOB_DEADLINE_EXCEEDED`: Job processing took longer than allowed
   - If `INTERNAL_UNEXPECTED`: Unknown error requiring code investigation

5. **Check worker logs for the failed job_id** (from DLQ message body):
   ```
   fields @timestamp, @message, job_id, error_code, attempt
   | filter job_id = "<job-id-from-dlq-message>"
   | sort @timestamp asc
   | limit 50
   ```
   Log group: `/ecs/platform/ai-job-worker` or `/ecs/platform/platform-api`

6. **Check if the failure is systemic or isolated**:
   ```bash
   # Check main queue health (are new messages processing normally?)
   aws sqs get-queue-attributes \
     --queue-url "https://sqs.us-east-1.amazonaws.com/<account>/ai-jobs-queue" \
     --attribute-names ApproximateNumberOfMessages ApproximateAgeOfOldestMessage
   ```

7. **Check circuit breaker states** (DLQ often follows circuit breaker recovery):
   ```bash
   aws cloudwatch get-metric-data \
     --metric-data-queries '[
       {"Id":"bedrock_haiku","MetricStat":{"Metric":{"Namespace":"platform-core","MetricName":"bedrock.circuit_breaker.state","Dimensions":[{"Name":"circuit","Value":"bedrock-haiku"}]},"Period":60,"Stat":"Maximum"}},
       {"Id":"bedrock_sonnet","MetricStat":{"Metric":{"Namespace":"platform-core","MetricName":"bedrock.circuit_breaker.state","Dimensions":[{"Name":"circuit","Value":"bedrock-sonnet"}]},"Period":60,"Stat":"Maximum"}},
       {"Id":"u2_cb","MetricStat":{"Metric":{"Namespace":"platform-core","MetricName":"pg.circuit_breaker.state","Dimensions":[{"Name":"circuit","Value":"pg"}]},"Period":60,"Stat":"Maximum"}}
     ]' \
     --start-time "$(date -u -v-1H '+%Y-%m-%dT%H:%M:%S')" \
     --end-time "$(date -u '+%Y-%m-%dT%H:%M:%S')"
   ```

### Resolution Paths

#### Path A: Transient dependency failure (REDRIVE)

**Decision criteria**: Dependency has recovered (circuit breaker CLOSED); failure was `DEPENDENCY_*` error code; main queue is processing normally.

1. **Redrive DLQ messages** back to the source queue:
   ```bash
   aws sqs start-message-move-task \
     --source-arn "arn:aws:sqs:us-east-1:<account>:ai-jobs-dlq" \
     --destination-arn "arn:aws:sqs:us-east-1:<account>:ai-jobs-queue"
   ```

2. **Monitor reprocessing**:
   ```bash
   # Watch DLQ drain and main queue process
   watch -n 10 'aws sqs get-queue-attributes \
     --queue-url "https://sqs.us-east-1.amazonaws.com/<account>/ai-jobs-dlq" \
     --attribute-names ApproximateNumberOfMessages --output text'
   ```

#### Path B: Poison message (PURGE specific messages)

**Decision criteria**: Failure is `JOB_SCHEMA_VERSION_MISMATCH`, `INGESTION_DOMAIN_NOT_ALLOWED`, or another non-retryable code that will never succeed.

1. Document the affected messages (job_id, error_code, timestamp).
2. Delete the specific messages from the DLQ:
   ```bash
   aws sqs delete-message \
     --queue-url "https://sqs.us-east-1.amazonaws.com/<account>/<dlq-name>" \
     --receipt-handle "<receipt-handle>"
   ```
3. Create a follow-up ticket to fix the root cause (bad input validation, schema version gap, etc.).

#### Path C: Code bug causing systematic failures (ROLLBACK + REDRIVE)

**Decision criteria**: DLQ depth is growing continuously; failure is `INTERNAL_UNEXPECTED`; recent deployment.

1. Rollback the worker to last stable task definition.
2. After rollback confirmed healthy, redrive DLQ messages (Path A).
3. Create a post-incident ticket with the code fix.

### Escalation

| Condition | Action |
|-----------|--------|
| DLQ depth > 50 messages | Escalate to `<secondary-oncall>` |
| DLQ depth growing after redrive attempt | Promote containment priority |
| All AI job processing stopped | Escalate to `<project-owner>` |

---

## Runbook 5: P2 — Bedrock Circuit Breaker Open (platform-api-bedrock-cb-open)

### Trigger Condition

Alarm `platform-api-bedrock-cb-open` fires when:
- Custom metric `platform-core/bedrock.circuit_breaker.state` reaches value 2 (OPEN)
- Dimensions: circuit=bedrock-haiku OR circuit=bedrock-sonnet
- Evaluation: 3 of 3 periods at 10s granularity (sustained OPEN for 30 seconds)
- Bedrock circuit opens after 10 consecutive 5xx/ServiceUnavailable errors (failureThreshold: 10)

When the Bedrock circuit breaker is OPEN, AI-dependent features (resume analysis, job matching, interview prep) are unavailable. Jobs requiring Bedrock fail with `DEPENDENCY_BEDROCK_ERROR` and nack for SQS retry.

### Response SLA

| Metric | Target |
|--------|--------|
| Acknowledge | 30 minutes |
| Contain | 2 hours |
| Resolve | 8 hours |

### Immediate Actions (< 5 minutes)

1. **Acknowledge** in PagerDuty and post to #platform-alerts:
   ```
   ACK: Bedrock circuit breaker OPEN for <model-name>. AI features degraded.
   ```

2. **Identify which model circuit is open**:
   ```bash
   aws cloudwatch get-metric-data \
     --metric-data-queries '[
       {"Id":"haiku","MetricStat":{"Metric":{"Namespace":"platform-core","MetricName":"bedrock.circuit_breaker.state","Dimensions":[{"Name":"circuit","Value":"bedrock-haiku"}]},"Period":10,"Stat":"Maximum"}},
       {"Id":"sonnet","MetricStat":{"Metric":{"Namespace":"platform-core","MetricName":"bedrock.circuit_breaker.state","Dimensions":[{"Name":"circuit","Value":"bedrock-sonnet"}]},"Period":10,"Stat":"Maximum"}}
     ]' \
     --start-time "$(date -u -v-10M '+%Y-%m-%dT%H:%M:%S')" \
     --end-time "$(date -u '+%Y-%m-%dT%H:%M:%S')"
   ```

3. **Check AWS Bedrock service health**:
   ```bash
   # Check AWS Health Dashboard for Bedrock events
   aws health describe-events \
     --filter "services=bedrock,eventStatusCodes=open,upcoming" \
     --region us-east-1 2>/dev/null || echo "No Health events (or no Business/Enterprise support)"
   ```

### Investigation Steps (5 minutes - 2 hours)

4. **Check Bedrock invocation errors** in application logs:
   ```
   fields @timestamp, @message, model_id, error_name, error_message
   | filter @message like /bedrock/ and level = "ERROR"
   | sort @timestamp desc
   | limit 30
   ```
   Log group: `/ecs/platform/platform-api` and `/ecs/platform/ai-job-worker`

5. **Classify the error type**:
   - `ThrottlingException` (429): Request rate exceeded; SDK retry handles this. If circuit opened, rate limit is extreme.
   - `ServiceUnavailableException`: AWS-side issue; wait for recovery.
   - `AccessDeniedException`: IAM misconfiguration (likely not transient).
   - `ModelNotReadyException`: Model warming; typically resolves in minutes.
   - `ValidationException`: Bad request payload (application bug, not AWS issue).

6. **Test Bedrock directly** (bypass application):
   ```bash
   aws bedrock-runtime invoke-model \
     --model-id "anthropic.claude-3-haiku-20240307-v1:0" \
     --body '{"anthropic_version":"bedrock-2023-05-31","max_tokens":10,"messages":[{"role":"user","content":"test"}]}' \
     --content-type "application/json" \
     /dev/stdout 2>&1 | head -20
   ```

7. **Check Bedrock quotas** (throttling investigation):
   ```bash
   aws service-quotas get-service-quota \
     --service-code bedrock \
     --quota-code L-XXXXXXXX \
     --region us-east-1
   ```

### Resolution Paths

#### Path A: AWS Bedrock service issue (WAIT)

**Decision criteria**: Direct Bedrock invocation (step 6) fails with ServiceUnavailable; AWS Health shows an event.

1. The circuit breaker will automatically probe after `halfOpenAfterMs: 60_000` (60 seconds).
2. When Bedrock recovers, the circuit transitions HALF_OPEN -> CLOSED after 3 successful probes.
3. Queued jobs will automatically retry from SQS when circuit closes.
4. Monitor: Watch for circuit state metric returning to 0 (CLOSED).
5. No manual intervention needed unless outage exceeds 1 hour.

#### Path B: Throttling due to request volume (REDUCE LOAD)

**Decision criteria**: Error is ThrottlingException; direct invocation succeeds; high request rate.

1. Check if ai-job-worker has scaled up and is sending too many concurrent requests:
   ```bash
   aws ecs describe-services \
     --cluster platform-cluster \
     --services platform-ai-job-worker \
     --query 'services[0].runningCount'
   ```

2. Temporarily reduce ai-job-worker desired count:
   ```bash
   aws ecs update-service \
     --cluster platform-cluster \
     --service platform-ai-job-worker \
     --desired-count 1
   ```

3. Request a quota increase via AWS Service Quotas if the pattern is expected growth.

#### Path C: Application bug (ROLLBACK)

**Decision criteria**: Error is ValidationException; request payloads are malformed; recent deployment.

1. Rollback platform-api or ai-job-worker to last stable revision.
2. Verify circuit transitions to CLOSED after rollback.
3. Create ticket for the payload formatting bug.

#### Path D: IAM misconfiguration (FIX FORWARD)

**Decision criteria**: Error is AccessDeniedException; likely caused by a recent CDK deployment.

1. Check the ECS task execution role:
   ```bash
   aws iam simulate-principal-policy \
     --policy-source-arn "arn:aws:iam::<account>:role/platform-api-task-role" \
     --action-names "bedrock:InvokeModel" \
     --resource-arns "arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-3-haiku-20240307-v1:0"
   ```
2. If permission is missing, revert the IAM change or add the required permission via CDK fix.

### Escalation

| Condition | Action |
|-----------|--------|
| Circuit OPEN for > 30 minutes with no AWS Health event | Escalate to `<secondary-oncall>` |
| Both Haiku AND Sonnet circuits OPEN simultaneously | Escalate immediately (all AI features down) |
| Not resolved within 4 hours | Escalate to `<project-owner>` |
| IAM/access issue suspected | Escalate to `<project-owner>` (CDK fix needed) |

---

---

## Runbook 6: P2 — platform-api-pg-cb-open (PostgreSQL Circuit Breaker)

### Trigger Condition

`platform-api-pg-cb-open` fires when the `pg.circuit_breaker.state` custom metric reaches >= 2 (OPEN) for 5 consecutive 10-second periods. This occurs after 5 consecutive PostgreSQL connection acquire timeouts within the 3-second `connectionTimeoutMillis` boundary (`performance-design.md` §3.1). The circuit may open without `platform-rds-cpu-high` being active — pool saturation at normal CPU is a common cause (all 20 connections in use, new acquires queue then time out).

This differs from `platform-data-layer-degraded` (Runbook 3), which fires only when BOTH `platform-rds-cpu-high` AND `platform-redis-evictions` are active simultaneously.

### Response SLA

| Metric | Target |
|--------|--------|
| Acknowledge | 30 minutes |
| Contain | 2 hours |
| Resolve | 8 hours |

### Immediate Actions (< 5 min)

1. Acknowledge PagerDuty MEDIUM alert.
2. Post in #platform-alerts: "platform-api PostgreSQL circuit breaker OPEN — investigating connection pool."
3. Check whether a deployment is in progress (ECS events or `rollback.yml` output).
4. Check RDS instance status:
   ```bash
   aws rds describe-db-instances --db-instance-identifier platform-db \
     --query 'DBInstances[0].DBInstanceStatus' --output text
   ```

### Investigation Steps

**Step 1: Check connection count**
```bash
aws cloudwatch get-metric-statistics \
  --namespace AWS/RDS --metric-name DatabaseConnections \
  --dimensions Name=DBInstanceIdentifier,Value=platform-db \
  --start-time $(date -u -v-10M +%Y-%m-%dT%H:%M:%SZ) \
  --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
  --period 60 --statistics Maximum --output table
```
If connections >= 160 (80% of max_connections=200), pool saturation is the cause.

**Step 2: Check pool wait queue in logs**
CloudWatch Insights on `/ecs/platform/platform-api`:
```
fields @timestamp, message, error
| filter message like "pool" or error like "timeout" or error like "connectionTimeoutMillis"
| sort @timestamp desc
| limit 50
```

**Step 3: Check ECS task count and CPU**
```bash
aws ecs describe-services --cluster platform-cluster \
  --services platform-api \
  --query 'services[0].{running:runningCount,desired:desiredCount,cpu:deployments[0].updatedAt}'
```

**Step 4: Check RDS slow queries (if CPU is elevated)**
CloudWatch Insights on `/aws/rds/platform-db/postgresql`:
```
fields @timestamp, @message
| filter @message like "duration:"
| sort @timestamp desc
| limit 30
```

**Step 5: Check for long-running transactions locking connections**
This requires `aws ecs execute-command` to a running task with `pg_stat_activity` query if accessible.

### Resolution Paths

**Path A: Pool saturation — no available connections**

Cause: All 20 connections in use; new requests queue then time out.

1. Check for any slow or blocked queries (Step 4 and 5).
2. If a specific query is blocking: identify and kill via the platform-api `/api/admin/db/cancel-query` endpoint (if available) or via `pg_cancel_backend(pid)`.
3. If platform-api has elevated traffic: the circuit half-open probe will auto-resume after 30 seconds. Monitor `bedrock.circuit_breaker.state` metric for HALF_OPEN → CLOSED transition.
4. If connections remain saturated: trigger rollback to previous stable version to eliminate any new query patterns:
   ```bash
   gh workflow run rollback.yml -f reason="pg-circuit-breaker-pool-saturation"
   ```

**Path B: RDS instance restart / failover**

1. Verify RDS instance status is `available`.
2. If Multi-AZ failover occurred: wait 60–120 seconds for DNS propagation; circuit should close automatically.
3. If instance is `rebooting`: wait for completion; monitor circuit state metric.

**Path C: Migration left long-running DDL**

1. Check recent deployments for migration steps.
2. Identify blocking DDL via `pg_stat_activity`:
   ```sql
   SELECT pid, now() - query_start AS duration, query, state
   FROM pg_stat_activity WHERE state != 'idle' ORDER BY duration DESC;
   ```
3. If DDL is blocking: cancel via `pg_cancel_backend(pid)`.

### Escalation

| Condition | Action |
|-----------|--------|
| Circuit OPEN > 1 hour | Escalate to `<secondary-oncall>` |
| Connection count at max (200) with no blocking query found | Escalate to `<project-owner>` (RDS instance resize may be needed) |
| Not resolved within 4 hours | Escalate to `<project-owner>` |
| Composite `platform-availability-degraded` fires | Promote to P1, follow Runbook 1 |

---

## Runbook 7: P1 — platform-api-slo-fast-burn (Error Budget Fast Burn)

### Trigger Condition

`platform-api-slo-fast-burn` fires when the availability error budget is burning at 14.4× the normal rate over a 1-hour window (per `slo-config.md` §Burn Rate Alerting). This alarm can fire BEFORE a composite alarm triggers — for example, when the 5xx rate is persistently elevated at 1–2% (above the SLO's 0.5% threshold) but below the `platform-alb-5xx-high` threshold (10 per 5 min sum). At 14.4× burn, the 30-day budget would be exhausted in ~2 days.

### Response SLA

| Metric | Target |
|--------|--------|
| Acknowledge | 15 minutes |
| Contain | 30 minutes |
| Resolve | 2 hours |

### Immediate Actions (< 5 min)

1. Acknowledge PagerDuty HIGH alert.
2. Post in #platform-alerts: "SLO fast-burn alert: availability budget burning at 14.4x — investigating error rate."
3. Check current SLO burn rate in the `slo-burnrate` CloudWatch dashboard.
4. Check current ALB 5xx rate:
   ```bash
   aws cloudwatch get-metric-statistics \
     --namespace AWS/ApplicationELB \
     --metric-name HTTPCode_Target_5XX_Count \
     --dimensions Name=LoadBalancer,Value=app/platform-alb/<id> \
     --start-time $(date -u -v-30M +%Y-%m-%dT%H:%M:%SZ) \
     --end-time $(date -u +%Y-%m-%dT%H:%M:%SZ) \
     --period 60 --statistics Sum --output table
   ```

### Investigation Steps

**Step 1: Identify which endpoints are generating 5xx errors**

CloudWatch Insights on `/ecs/platform/platform-api`:
```
fields @timestamp, path, method, statusCode, error, correlationId
| filter statusCode >= 500
| stats count(*) as errors by path, statusCode
| sort errors desc
| limit 20
```

**Step 2: Check recent deployments**
```bash
aws ecs describe-services --cluster platform-cluster --services platform-api \
  --query 'services[0].deployments'
```
If a recent deployment exists, correlation is likely. Check `deployments[0].updatedAt` vs burn-rate alarm trigger time.

**Step 3: Check dependency health**
```bash
# Are RDS / Redis alarms firing?
aws cloudwatch describe-alarm-history \
  --alarm-name-prefix platform-rds \
  --history-item-type StateUpdate \
  --start-date $(date -u -v-1H +%Y-%m-%dT%H:%M:%SZ) \
  --output table
```

**Step 4: Check error patterns in logs**
```
fields @timestamp, level, message, context, error, stack
| filter level = "error"
| stats count(*) as count by context, error
| sort count desc
| limit 20
```
Log group: `/ecs/platform/platform-api`

**Step 5: Check X-Ray error traces**
In AWS X-Ray console → `error-traces` group filter: `error = true OR fault = true`. Look for patterns in service map (which downstream call is failing).

### Resolution Paths

**Path A: Caused by recent deployment (most common)**
1. Trigger rollback immediately if error rate > 1% for > 5 minutes:
   ```bash
   gh workflow run rollback.yml -f reason="slo-fast-burn-post-deployment"
   ```
2. Monitor `platform-api-slo-fast-burn` alarm; it should clear within 5–10 minutes of successful rollback.

**Path B: Caused by upstream dependency (Bedrock, RDS)**
1. Check if `platform-api-bedrock-cb-open` or `platform-api-pg-cb-open` fired — if so, cross-reference Runbook 5 or Runbook 6.
2. If a fallback is available (Bedrock → degraded response), verify fallback is active in logs.

**Path C: Traffic spike causing legitimate overload**
1. Check ECS task count vs CPU:
   ```bash
   aws ecs describe-services --cluster platform-cluster \
     --services platform-api platform-web \
     --query 'services[*].{name:serviceName,running:runningCount,cpu:deployments[0].cpu}'
   ```
2. platform-api is fixed at 1 task. Temporarily increase desired count if task CPU > 80%:
   ```bash
   aws ecs update-service --cluster platform-cluster \
     --service platform-api --desired-count 2
   ```
   Note: This bypasses the stop-before-start constraint. Document this emergency change in audit.md per the emergency bypass protocol.

**Path D: False positive — no user-visible issue**
1. Verify actual user impact via smoke test endpoints.
2. If no user impact: document in #platform-alerts and monitor; alarm clears automatically as burn rate normalizes.

### Escalation

| Condition | Action |
|-----------|--------|
| Error rate > 2% sustained > 10 min | Escalate to `<secondary-oncall>` |
| Composite `platform-availability-degraded` fires | P1 composite + this alarm together = critical; escalate to `<project-owner>` |
| Cannot identify root cause within 30 min | Escalate to `<secondary-oncall>` |
| Not resolved within 2 hours | Escalate to `<project-owner>` |

---

## Cross-Runbook References

| Scenario | Primary Runbook | Escalation Target |
|----------|----------------|-------------------|
| P1 composite → P2 data layer root cause | Start Runbook 1, pivot to Runbook 3 | secondary-oncall |
| DLQ accumulation → Bedrock circuit open | Start Runbook 4, cross-reference Runbook 5 | secondary-oncall |
| Availability degraded → task loss | Start Runbook 1, escalate via Runbook 2 if task count = 0 | project-owner |
| Data layer degraded → PG circuit opens → P1 | Start Runbook 3, promote to P1 via Runbook 1 | project-owner |
| PG circuit open → data layer composite fires | Start Runbook 6, promote to P1 via Runbook 1 if composite fires | project-owner |
| SLO fast-burn + no composite firing | Start Runbook 7, check Runbooks 3–6 for root cause | secondary-oncall |
| SLO fast-burn + composite firing | Runbook 7 + Runbook 1 simultaneously | project-owner (immediate) |
