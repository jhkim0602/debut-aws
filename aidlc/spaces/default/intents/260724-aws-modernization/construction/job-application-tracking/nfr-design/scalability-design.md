# Scalability Design — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-requirements/scalability-requirements.md` | Horizontal scaling (Section 1), stateless design (Section 2), data partitioning (Section 3), queue decoupling (Section 4), auto-scaling policies (Section 5) |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | ECS Fargate Min 2 / Max 8, 0.5 vCPU / 1GB, RDS db.t4g.medium Multi-AZ |
| `construction/job-application-tracking/nfr-requirements/performance-requirements.md` | 100 RPS sustained, 200 RPS burst, 12 RPS/task capacity |
| `construction/job-application-tracking/functional-design/domain-entities.md` | < 100K total rows, UUID distribution, user_id leading index |

---

## 1. Horizontal Scaling Architecture

### 1.1 ECS Service Configuration

```json
{
  "serviceName": "platform-api",
  "launchType": "FARGATE",
  "platformVersion": "1.4.0",
  "networkConfiguration": {
    "awsvpcConfiguration": {
      "subnets": ["private-subnet-a", "private-subnet-b"],
      "securityGroups": ["sg-platform-api"],
      "assignPublicIp": "DISABLED"
    }
  },
  "deploymentConfiguration": {
    "minimumHealthyPercent": 100,
    "maximumPercent": 200,
    "deploymentCircuitBreaker": {
      "enable": true,
      "rollback": true
    }
  },
  "desiredCount": 2,
  "healthCheckGracePeriodSeconds": 60
}
```

### 1.2 Task Definition

```json
{
  "family": "platform-api",
  "cpu": "512",
  "memory": "1024",
  "runtimePlatform": {
    "cpuArchitecture": "ARM64",
    "operatingSystemFamily": "LINUX"
  },
  "containerDefinitions": [{
    "name": "platform-api",
    "image": "${ECR_REPO}:${IMAGE_TAG}",
    "portMappings": [{ "containerPort": 3000, "protocol": "tcp" }],
    "command": ["node", "--max-old-space-size=768", "dist/main.js"],
    "healthCheck": {
      "command": ["CMD-SHELL", "curl -f http://localhost:3000/health/live || exit 1"],
      "interval": 30,
      "timeout": 5,
      "retries": 3,
      "startPeriod": 60
    },
    "logConfiguration": {
      "logDriver": "awslogs",
      "options": {
        "awslogs-group": "/ecs/platform-api",
        "awslogs-region": "us-east-1",
        "awslogs-stream-prefix": "ecs"
      }
    }
  }]
}
```

### 1.3 Task Capacity Model

| Tasks | Combined RPS Capacity | DB Connections Used | Scenario |
|---|---|---|---|
| 2 (minimum) | 24 RPS | 40 | Normal off-peak |
| 4 | 48 RPS | 80 | Moderate load |
| 6 | 72 RPS | 120 | High load |
| 8 (maximum) | 96 RPS | 160 | Peak / burst absorption |

Each task handles ~12 RPS sustained (based on 0.5 vCPU with async I/O workload and 10ms avg DB query latency).

---

## 2. Auto-Scaling Policy

### 2.1 Primary Policy: Target Tracking (CPU)

```json
{
  "PolicyName": "cpu-target-tracking",
  "PolicyType": "TargetTrackingScaling",
  "TargetTrackingScalingPolicyConfiguration": {
    "TargetValue": 70.0,
    "PredefinedMetricSpecification": {
      "PredefinedMetricType": "ECSServiceAverageCPUUtilization"
    },
    "ScaleOutCooldown": 120,
    "ScaleInCooldown": 300
  }
}
```

### 2.2 Secondary Policy: Step Scaling (Request Count)

```json
{
  "PolicyName": "request-count-step",
  "PolicyType": "StepScaling",
  "StepScalingPolicyConfiguration": {
    "AdjustmentType": "ChangeInCapacity",
    "StepAdjustments": [
      {
        "MetricIntervalLowerBound": 0,
        "MetricIntervalUpperBound": 30,
        "ScalingAdjustment": 1
      },
      {
        "MetricIntervalLowerBound": 30,
        "ScalingAdjustment": 2
      }
    ],
    "Cooldown": 120
  }
}
```

Alarm: `ALBRequestCountPerTarget > 50/min for 3 consecutive datapoints (1-min periods)`

### 2.3 Custom Metric Triggers

| Metric | Alarm Condition | Scaling Action |
|---|---|---|
| Event loop lag (`nodejs.eventloop.lag.p99`) | > 100ms for 3 minutes | +1 task via Step Scaling |
| Connection pool utilization (`db.pool.active / db.pool.max`) | > 80% for 2 minutes | +1 task via Step Scaling |
| SQS ApproximateNumberOfMessagesVisible | > 50 for 5 minutes | +1 task (if import processing is task-local) |

### 2.4 Scale-In Protection

| Protection | Configuration | Rationale |
|---|---|---|
| Minimum tasks | 2 (never below) | AZ redundancy; survives single-task failure |
| Scale-in cooldown | 300 seconds (5 min) | Prevents flapping after brief traffic spikes |
| Scale-in metric | CPU < 30% for 10 min AND RequestCount < 15/min for 10 min | Both conditions must be met for scale-in |
| Deployment pause | Auto-scaling suspended during ECS rolling update | Prevents scale-in during deployment drain period |
| Task drain period | 30 seconds (ALB deregistration delay) | In-flight requests complete before task removal |

---

## 3. Stateless Design Confirmation

### 3.1 Statelessness Checklist

| Aspect | Status | Evidence |
|---|---|---|
| Server-side sessions | NONE | JWT authentication is stateless; no session store. `@nestjs/passport` does not create sessions. |
| In-process cache (mutable) | NONE | JWKS cache is read-only with TTL. No application-level mutable cache. |
| Local file system state | NONE | No fs.writeFile to persistent paths. ECS Fargate ephemeral storage (/tmp) used only for Node.js internals. |
| Sticky sessions | DISABLED | ALB uses round-robin target selection. No session affinity cookies. |
| In-memory queues | NONE | All async work goes to SQS (external). No in-process job queues. |
| Singleton mutable state | NONE | NestJS singletons (services, repositories) hold only immutable config and pool references. |

### 3.2 Request Routing Independence

```
ALB (round-robin, no affinity)
  |
  +-- Task A (AZ-a): handles request, reads DB, returns response
  +-- Task B (AZ-b): handles next request from same user, reads same DB, returns identical response
```

Any task can handle any request from any user. The database is the single source of truth. Optimistic locking (version field) handles concurrent writes regardless of which task processes each request.

### 3.3 Cold Start Budget

| Phase | Time | Notes |
|---|---|---|
| ECS Fargate task launch | ~15s | Container image pull (cached after first) + ENI creation |
| Node.js process start | ~2s | Module loading, DI container initialization |
| NestJS bootstrap | ~3s | Module initialization, guard/pipe registration |
| DB pool initialization | ~1s | Open min connections (5), verify connectivity |
| JWKS initial fetch | ~500ms | First fetch of public keys from identity provider |
| **Total cold start** | **~22s** | Well within 30s health check start period |

### 3.4 Rolling Deployment Zero-Downtime

```
Time 0:   [Task-v1-A] [Task-v1-B]  <- serving traffic
Time 1:   [Task-v1-A] [Task-v1-B] [Task-v2-A launching...]
Time 22s: [Task-v1-A] [Task-v1-B] [Task-v2-A healthy]  <- ALB routes to v2-A
Time 23s: [Task-v1-A draining...] [Task-v1-B] [Task-v2-A]
Time 53s: [Task-v1-A stopped] [Task-v1-B] [Task-v2-A] [Task-v2-B launching...]
Time 75s: [Task-v2-A] [Task-v2-B healthy]  <- complete
```

- `minimumHealthyPercent: 100%` ensures old tasks stay until new ones pass health check
- `maximumPercent: 200%` allows temporary doubling during deployment
- ALB drains connections for 30s before removing old task from target group

---

## 4. Data Partitioning Strategy

### 4.1 Current State: No Partitioning Needed

| Table | Year 1 Projected Rows | Data Size | Decision |
|---|---|---|---|
| job_postings | 100,000 | ~200 MB | No partitioning; user_id leading index provides per-user scan efficiency |
| application_folders | 5,000 | ~1 MB | No partitioning; trivial size |
| attachment_snapshots | 200,000 | ~80 MB | No partitioning; posting_id index sufficient |
| calendar_events | 150,000 | ~45 MB | No partitioning; user_id + scheduled_at index covers calendar queries |

**Total data footprint**: ~326 MB (fits in RDS buffer cache of 256MB for hot data; cold data on gp3 SSD).

### 4.2 Natural Partitioning via Index Design

The `user_id` leading position in all indexes provides effective per-user data isolation at the query planner level:

```sql
-- All queries naturally partition by user
WHERE user_id = $1 AND ...
-- Planner uses idx_job_postings_user_status for status filter
-- Planner uses idx_job_postings_user_created for date sort
-- Each user's data is clustered together on disk (insertion order approximates user clustering)
```

### 4.3 Future Scaling Triggers

| Trigger | Threshold | Action | Impact |
|---|---|---|---|
| Total rows > 1M | Monitor via pg_stat_user_tables | Evaluate RANGE partitioning by `created_at` (monthly) | Online; pg_partman for automated management |
| FTS P95 > 200ms | Monitor via X-Ray span | Consider dedicated search (OpenSearch Serverless) | Separate data path for search; DB remains source of truth |
| Per-user rows > 50K | Monitor via app-level metric | Implement user-level archival policy (old REJECTED/WITHDRAWN to cold table) | Background job; transparent to user (archived postings still queryable) |
| Total DB size > 50 GB | Monitor via RDS FreeStorageSpace | Instance upgrade (db.r6g.large) or add read replica for list queries | Online vertical scale or read replica for read-heavy paths |

### 4.4 S3 Object Key Distribution

```
attachments/{posting_id}/{snapshot_id}.pdf
```

UUID v4 first characters distribute uniformly across S3's internal partitions. No prefix hotspot risk at any scale. S3 handles 5,500 GET/s and 3,500 PUT/s per prefix without throttling — far above our expected 20 concurrent S3 operations.

---

## 5. Queue-Based Decoupling Design

### 5.1 SQS Queue Architecture

```
                    platform-api
                         |
          +--------------+--------------+
          |                             |
   SQS: job-tracking-import-requests   |
          |                             |
          v                             |
     job-control worker            SQS: job-tracking-import-results
          |                             ^
          |                             |
          +-----------------------------+
          |
          v
     DLQ: job-tracking-import-dlq
```

### 5.2 Queue Configuration

| Queue | Type | Visibility Timeout | Retention | Max Receive | DLQ |
|---|---|---|---|---|---|
| `job-tracking-import-requests` | Standard | 120s | 4 days | 3 | `job-tracking-import-dlq` |
| `job-tracking-import-results` | Standard | 30s | 4 days | 3 | `job-tracking-import-dlq` |
| `job-tracking-import-dlq` | Standard | N/A | 14 days | N/A | None (terminal) |

### 5.3 Message Schema (Import Request)

```json
{
  "messageType": "URL_IMPORT_REQUEST",
  "version": "1.0",
  "payload": {
    "jobId": "uuid",
    "userId": "uuid",
    "url": "https://...",
    "idempotencyKey": "sha256-hash",
    "parserVersion": "1.0.0",
    "submittedAt": "ISO-8601"
  }
}
```

### 5.4 Backpressure and Flow Control

| Layer | Mechanism | Configuration | Effect |
|---|---|---|---|
| API ingress | Per-user rate limit | 100 req/user/min | Max 1.67 import requests/second per user |
| SQS producer | Send retry | 3 attempts, exponential backoff | Handles transient SQS throttling |
| SQS consumer | Visibility timeout | 120s | Prevents duplicate processing during slow URL fetch |
| Consumer failure | Max receive count | 3 → DLQ | Poison messages isolated |
| DLQ alarm | ApproximateNumberOfMessagesVisible > 0 | Immediate alert | Human investigation for persistent failures |

### 5.5 EventBridge Scheduled Jobs

```json
{
  "rules": [
    {
      "name": "job-tracking-draft-expiration",
      "schedule": "rate(1 hour)",
      "target": "ecs-run-task",
      "input": { "command": ["node", "dist/jobs/expire-drafts.js"] }
    },
    {
      "name": "job-tracking-rejected-cleanup",
      "schedule": "cron(0 3 * * ? *)",
      "target": "ecs-run-task",
      "input": { "command": ["node", "dist/jobs/cleanup-rejected.js"] }
    },
    {
      "name": "job-tracking-folder-reconcile",
      "schedule": "rate(6 hours)",
      "target": "ecs-run-task",
      "input": { "command": ["node", "dist/jobs/reconcile-folders.js"] }
    },
    {
      "name": "job-tracking-s3-orphan-cleanup",
      "schedule": "rate(7 days)",
      "target": "ecs-run-task",
      "input": { "command": ["node", "dist/jobs/cleanup-s3-orphans.js"] }
    }
  ]
}
```

Each scheduled job runs as a separate ECS task invocation (same task definition, different command). Max concurrency 1 per rule — if previous invocation is still running, the new one is skipped.

---

## 6. Scaling Verification Plan

### 6.1 Scale-Out Test

| Step | Action | Expected Outcome |
|---|---|---|
| 1 | Start at 2 tasks, apply 200 RPS load | CPU exceeds 70% threshold |
| 2 | Wait 120s (scale-out cooldown) | 3rd task launches |
| 3 | Continue load; wait for task healthy | ALB routes to new task within 30s of health check pass |
| 4 | P95 latency returns below target | < 500ms within 300s of spike onset |

### 6.2 Scale-In Test

| Step | Action | Expected Outcome |
|---|---|---|
| 1 | Run at 4 tasks under low load (< 15 RPS) | CPU drops below 30% |
| 2 | Wait 300s (scale-in cooldown) | 1 task begins drain |
| 3 | ALB drains task for 30s | In-flight requests complete |
| 4 | Task stops | 3 tasks remain; no requests dropped |
| 5 | Continue low load | Eventually settles to 2 tasks (minimum) |

### 6.3 Task Kill Resilience Test

| Step | Action | Expected Outcome |
|---|---|---|
| 1 | Run at 2 tasks under moderate load | Normal operation |
| 2 | Force-stop 1 task | ALB detects unhealthy within 30s (2 failed checks) |
| 3 | ALB routes all traffic to surviving task | Temporary P95 increase (acceptable) |
| 4 | ECS launches replacement task | New task healthy within 30s |
| 5 | Verify data integrity | Zero data loss; all concurrent writes committed or cleanly failed with 409 |
