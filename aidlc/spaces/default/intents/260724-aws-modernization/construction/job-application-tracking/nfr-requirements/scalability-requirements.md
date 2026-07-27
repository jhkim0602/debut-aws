# Scalability Requirements — job-application-tracking

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT; functional-design artifacts for job-application-tracking

| Upstream Artifact | Sections Referenced |
|---|---|
| `inception/requirements-analysis/requirements.md` | NFR-PERF-001 (100 sessions baseline), NFR-PERF-004 (500-session capacity model), NFR-REL-001 (99.5% availability) |
| `construction/job-application-tracking/functional-design/domain-entities.md` | < 10K postings/user, < 100K total rows, partition strategy |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | ECS Fargate Min 2 / Max 8 tasks, RDS db.t4g.medium Multi-AZ |

---

## 1. Horizontal Scaling Requirements

### 1.1 Compute Scaling (ECS Fargate)

| Parameter | Value | Rationale |
|---|---|---|
| Minimum tasks | 2 | High availability: survives single-task failure without service interruption. NFR-REL-001 (99.5%). |
| Maximum tasks | 8 | Cost cap at current scale. 8 tasks x 12 RPS/task = 96 RPS capacity; matches NFR-PERF-001 target. |
| Desired baseline tasks | 2 | Handles 24 RPS sustained (2 x 12 RPS) which covers normal off-peak traffic. |

### 1.2 Scaling Triggers

| Trigger | Metric | Threshold | Scale-Out Action | Cool-Down |
|---|---|---|---|---|
| CPU utilization | ECS Service average CPU | > 70% for 3 consecutive minutes | Add 1 task | 120 seconds |
| Request count | ALB RequestCountPerTarget | > 50 requests/minute/target for 3 minutes | Add 1 task | 120 seconds |
| Event loop lag | Custom CloudWatch metric | > 100ms average for 3 minutes | Add 1 task | 120 seconds |
| Connection pool exhaustion | Custom metric (active/total) | > 80% for 2 minutes | Add 1 task | 120 seconds |

### 1.3 Scale-In Triggers

| Trigger | Metric | Threshold | Scale-In Action | Cool-Down |
|---|---|---|---|---|
| CPU utilization | ECS Service average CPU | < 30% for 10 minutes | Remove 1 task | 300 seconds |
| Request count | ALB RequestCountPerTarget | < 15 requests/minute/target for 10 minutes | Remove 1 task | 300 seconds |

**Constraints**:
- Scale-in MUST NOT reduce below minimum (2 tasks).
- Scale-in cool-down (300s) is longer than scale-out (120s) to prevent flapping.
- During deployment, scaling is paused until the new task passes health check.

**Pass/Fail**: Under a 2x traffic spike (200 RPS for 30s), the service MUST scale to handle the load within 180 seconds (ECS task launch + health check pass) without exceeding P99 latency targets for more than the scaling window.

---

## 2. Stateless Design Requirements

### 2.1 Application State

| Requirement | Enforcement | Verification |
|---|---|---|
| No in-process session state | JWT authentication is stateless; no server-side session store | Integration test: sequential requests to different tasks produce identical results |
| No local file system writes | ECS Fargate ephemeral storage used only for temp (Node.js `/tmp`); no persistent local files | Code review: no `fs.writeFile` to non-temp paths |
| No in-memory cache that creates inconsistency | JWKS cache is read-only with short TTL (5min); stale keys cause re-fetch, not stale auth decisions | Unit test: JWKS rotation handled gracefully across instances |
| Request-scoped dependency injection | NestJS default scope is singleton (safe for stateless); request-scoped where user context needed | Static analysis: no `Scope.REQUEST` on shared services holding mutable state |
| No sticky sessions | ALB uses round-robin; no session affinity cookie | ALB configuration audit: stickiness disabled |

### 2.2 Database as Single Source of Truth

| Requirement | Rationale |
|---|---|
| All mutations go through PostgreSQL with ACID guarantees | No eventual consistency within a single request-response cycle |
| Optimistic locking (version field) handles concurrent writes | CAS pattern works regardless of which task handles the request |
| Denormalized folder_posting_count is reconciled, never authoritative | Count discrepancies self-heal; no task holds the "true" count |

**Pass/Fail**: Kill any single ECS task during a load test. All in-flight requests to that task may fail (acceptable: ALB retries to healthy target), but no data is lost and subsequent requests to other tasks are unaffected.

---

## 3. Data Partitioning and Growth Strategy

### 3.1 Current Scale (No Partitioning)

| Table | Expected Max Rows (Year 1) | Row Size (avg) | Total Size | Partitioning |
|---|---|---|---|---|
| job_postings | 100,000 | ~2 KB (incl. JSONB TOAST) | ~200 MB | None needed |
| application_folders | 5,000 | ~200 B | ~1 MB | None needed |
| attachment_snapshots | 200,000 | ~400 B | ~80 MB | None needed |
| calendar_events | 150,000 | ~300 B | ~45 MB | None needed |

**Rationale**: At < 500MB total data with proper B-tree and GIN indexes, PostgreSQL handles the workload without partitioning. The user_id leading index on all tables provides natural per-user isolation in query plans.

### 3.2 Growth Triggers for Future Partitioning

| Trigger | Threshold | Recommended Action |
|---|---|---|
| job_postings row count | > 1M rows | Consider RANGE partitioning by `created_at` (monthly) |
| Full-text search latency P95 | > 200ms sustained | Consider partitioned GIN indexes or migrate to OpenSearch |
| Single-user posting count | > 50K per user | Consider per-user archival policy (move old REJECTED/WITHDRAWN to archive) |
| Total database size | > 50 GB | Evaluate RDS instance upgrade (db.r6g.large) or read replicas |

### 3.3 S3 Object Key Strategy (for future scaling)

| Current Pattern | Future Consideration |
|---|---|
| `attachments/{posting_id}/{snapshot_id}.pdf` | Prefix distribution is inherently good (UUID first characters distribute uniformly across S3 partitions). No prefix hotspot risk. |

**Pass/Fail**: Database query plans MUST use index scans (not sequential scans) for all user-scoped queries under test load. Explain plans are validated in integration tests.

---

## 4. Queue-Based Decoupling

### 4.1 URL Import Processing

| Component | Queue/Topic | Purpose | Configuration |
|---|---|---|---|
| Import request submission | SQS Standard Queue (`job-tracking-import-requests`) | Decouple API response from URL parsing work | Visibility timeout: 120s, Message retention: 4 days, Max receive count: 3 |
| Import result delivery | SQS Standard Queue (`job-tracking-import-results`) or direct DB write by job-control | Deliver parsed results back to this module | Visibility timeout: 30s |
| Dead letter queue | SQS DLQ (`job-tracking-import-dlq`) | Capture permanently failed imports | Retention: 14 days, alarm on depth > 0 |

### 4.2 Background Job Scheduling

| Job | Trigger Mechanism | Queue Involvement | Rationale |
|---|---|---|---|
| Draft expiration | EventBridge Scheduler (hourly) | None (direct DB batch operation) | Low volume; < 60s execution. No queue needed. |
| Rejected draft hard-delete | EventBridge Scheduler (daily) | None (direct DB + S3 batch) | Bounded work; < 5min. No queue needed. |
| Folder count reconciliation | EventBridge Scheduler (6-hourly) | None (direct DB batch) | < 30s execution. Advisory metric only. |
| S3 orphan reconciliation | EventBridge Scheduler (weekly) | SQS for large batches if > 1000 orphans | Paginated S3 listing vs. DB query; queue if batch is large. |

### 4.3 Backpressure Handling

| Mechanism | Configuration | Behavior |
|---|---|---|
| SQS message visibility timeout | 120s for imports | If consumer dies, message reappears after 120s for retry |
| Max receive count (before DLQ) | 3 | After 3 processing failures, message moves to DLQ; prevents infinite retry loops |
| API rate limiting | 100 req/user/min | Prevents single user from flooding the import queue |
| Concurrency limit on background jobs | 1 invocation at a time (EventBridge target with max concurrency 1) | Prevents overlapping cleanup runs |

**Pass/Fail**: If the import processing queue depth exceeds 100 messages for more than 5 minutes, an alarm fires. Under normal operation (3 RPS import requests), queue depth MUST remain below 10 messages.

---

## 5. Auto-Scaling Policies

### 5.1 ECS Service Auto-Scaling Policy

```
Policy: Target Tracking
  Target metric: ECSServiceAverageCPUUtilization
  Target value: 70%
  Scale-out cooldown: 120 seconds
  Scale-in cooldown: 300 seconds
  Min capacity: 2
  Max capacity: 8

Policy: Step Scaling (secondary)
  Metric: ALBRequestCountPerTarget
  Step 1: > 50/min for 3 min -> +1 task
  Step 2: > 80/min for 3 min -> +2 tasks
  Scale-in: < 15/min for 10 min -> -1 task
```

### 5.2 Database Scaling Strategy

| Aspect | Current | 500-Session Trigger | Action |
|---|---|---|---|
| Instance class | db.t4g.medium (2 vCPU, 4GB) | CPU > 80% sustained 15 min | Upgrade to db.t4g.large (2 vCPU, 8GB) |
| Read replicas | None | Read latency P95 > 200ms sustained | Add 1 read replica for list/search queries |
| Storage IOPS | gp3 (3000 baseline) | IOPS utilization > 80% | Increase provisioned IOPS |
| Max connections | 200 (RDS default for medium) | Active connections > 160 (80%) | Instance upgrade or PgBouncer |

### 5.3 500-Session Capacity Model (NFR-PERF-004)

Per NFR-PERF-004, this section documents the expected behavior at 500 concurrent sessions without mandating a passing test:

| Resource | Current Capacity | 500-Session Estimate | Bottleneck | Mitigation |
|---|---|---|---|---|
| ECS tasks | 8 max (96 RPS) | Need ~42 tasks at 12 RPS/task for 500 RPS | Task limit, cost (~$165/mo compute) | Increase max capacity; consider larger task size |
| DB connections | 160 max (8 x 20) | 42 x 20 = 840 needed | Exceeds RDS max_connections | Add PgBouncer as connection pooler |
| RDS CPU | db.t4g.medium (burstable) | Sustained load exceeds burst credits | CPU throttling | Upgrade to db.r6g.large (dedicated CPU) |
| Network bandwidth | 5 Gbps (Fargate default) | Sufficient for JSON API traffic | Not a bottleneck | N/A |

**Scaling Trigger for 500-Session Work**: If sustained P95 latency exceeds 300ms or error rate exceeds 0.5% at traffic levels above 100 concurrent sessions, initiate capacity upgrade evaluation.

**Pass/Fail**: Auto-scaling MUST respond to a simulated 2x load spike (0 to 200 RPS) by launching additional tasks within 180 seconds and returning P95 latency below target within 300 seconds of spike onset. Scale-in MUST NOT trigger within 5 minutes of a scale-out event (flap prevention).

---

## 6. Statelessness Verification Checklist

| Check | Method | Expected Result |
|---|---|---|
| Request routing independence | Send 100 requests with round-robin; compare results | Identical responses regardless of target task |
| Task termination resilience | Kill 1 of 2 tasks during load test | Zero data loss; requests retry to healthy task within ALB deregistration delay (30s) |
| Rolling deployment | Deploy new version while under load | Zero downtime; old and new tasks coexist during drain period |
| Cold start latency | Measure time from task launch to first healthy response | < 30 seconds (NestJS bootstrap + DB pool init + JWKS fetch) |

**Pass/Fail**: Rolling deployment during NFR-PERF-001 load test MUST complete with zero failed health checks on the new tasks and P95 latency increase of no more than 50ms during the transition.

---

## Review

Scalability requirements cover horizontal compute scaling (ECS 2-8 tasks with CPU/request/event-loop triggers), stateless design (no in-process state, round-robin routing, JWT auth), data growth strategy (no partitioning needed at < 100K rows; triggers documented for future action), queue-based decoupling (SQS for URL imports, EventBridge for scheduled jobs), and auto-scaling policies (target tracking + step scaling). The 500-session capacity model satisfies NFR-PERF-004's documentation requirement without mandating a passing load test. All criteria have explicit pass/fail thresholds.

**Verdict**: READY
