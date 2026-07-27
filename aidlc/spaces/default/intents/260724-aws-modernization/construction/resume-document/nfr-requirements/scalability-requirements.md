# Scalability Requirements — resume-document

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT; functional-design artifacts for resume-document (domain-entities.md, business-rules.md); tech-stack-decisions.md §3, §4; performance-requirements.md §2, §4

| Requirement ID | Applicable Section |
|---|---|
| NFR-PERF-001 | §1, §2 — 100 concurrent sessions baseline; scaling triggers |
| NFR-PERF-004 | §1, §4 — 500-session expansion model and triggers |
| NFR-REL-001 | §1, §3 — 99.5% availability during scale events |
| NFR-MNT-004 | §2 — Adapter boundaries enable independent scaling |
| NFR-MNT-006 | §2 — Module separation by responsibility |
| FR-OPS-001 | §5 — Single shared environment, no env replication |

---

## 1. Horizontal Scaling Requirements

### 1.1 ECS Service Auto-Scaling Configuration

| Parameter | Value | Rationale |
|---|---|---|
| Minimum tasks | 2 | Redundancy for Multi-AZ; zero-downtime deploys require >= 2 |
| Maximum tasks | 8 | Bounded by RDS max_connections (87) / pool_size (10) = 8.7; rounded down |
| Desired tasks (baseline) | 2 | Sufficient for 200 RPS sustained (2 x 100 RPS/task) |
| Scale-out cooldown | 60 seconds | Fast reaction to load spikes |
| Scale-in cooldown | 300 seconds | Prevent thrashing; allow traffic stabilization |
| Health check grace period | 120 seconds | NestJS startup + DB connection pool warm + JWKS cache prime |

### 1.2 Scaling Triggers (Target-Tracking Policies)

| Trigger | Metric | Target | Scale-Out When | Scale-In When |
|---|---|---|---|---|
| CPU utilization | ECS CPUUtilization | 70% | > 70% sustained 3 min | < 40% sustained 10 min |
| Request count per target | ALB RequestCountPerTarget | 100 | > 100 avg over 1 min | < 50 avg over 5 min |
| Connection pool saturation | Custom: active_connections / pool_size | 80% | > 80% sustained 2 min | < 40% sustained 10 min |

### 1.3 Step-Scaling Policy (Emergency)

| Step | Condition | Action | Cooldown |
|---|---|---|---|
| Moderate surge | CPU > 85% for 1 min | +2 tasks | 60s |
| Critical surge | CPU > 95% for 1 min | +4 tasks (up to max) | 30s |
| Response degradation | ALB TargetResponseTime p99 > 1000ms for 2 min | +2 tasks | 60s |
| Pool exhaustion | All 10 connections busy for > 3s avg | +2 tasks | 60s |

### 1.4 500-Session Expansion Analysis (NFR-PERF-004)

| Metric | 100-Session (Current) | 500-Session (Future) | Action Required |
|---|---|---|---|
| ECS tasks | 2-3 | 6-8 | Scale within current max |
| RDS connections (cluster) | 20-30 | 60-80 | Approaching limit; RDS Proxy or instance upgrade |
| RDS instance class | db.t4g.medium (87 conn) | db.t4g.large or db.r6g.large | Instance upgrade or PgBouncer |
| Read throughput | 140-210 RPS | 350-500 RPS | May require read replica for list queries |
| IOPS | ~500 (well within gp3 3000 baseline) | ~2500 (still within baseline) | No action |
| ALB | Shared, no concern | Shared, monitor CU consumption | Review cross-account limits |
| S3 (exports) | ~50 objects/hour | ~250 objects/hour | Well within S3 limits (3500 PUT/s) |

### 1.5 Acceptance Criteria

- **PASS**: Scale-out from 2 to 4 tasks completes within 3 minutes of trigger condition. New tasks pass health check within 120 seconds. No requests drop during scale-out (ALB drains to healthy targets). At 4+ tasks, all latency P95 targets still met.
- **FAIL**: Scale-out takes > 5 minutes, OR new tasks fail health checks, OR requests return 5xx during scaling event, OR scaled cluster cannot sustain the proportional RPS increase.

---

## 2. Stateless Design Requirements

### 2.1 Application State Rules

| Rule ID | Requirement | Verification |
|---|---|---|
| SCALE-STATE-01 | No request-scoped state persists in application memory beyond the request lifecycle. Each request is independently handleable by any instance. | Load test with round-robin routing: identical results regardless of target task |
| SCALE-STATE-02 | Session state (authentication) is carried entirely in the JWT token. No server-side session store exists. Token validation is stateless (JWKS cache is read-only, eventually-consistent). | Kill one task mid-session: user's next request succeeds on remaining task without re-authentication |
| SCALE-STATE-03 | In-memory caches (JWKS keys, resume count, active resume ID) are per-instance, read-through, and tolerate inconsistency within their TTL. No cross-instance cache coordination required. | Two instances may disagree on count cache for up to 60 seconds; both serve correct (possibly stale) data |
| SCALE-STATE-04 | Coach stream connections (SSE) are pinned to a single instance via ALB sticky sessions for the duration of the stream. Stream disconnection triggers clean reconnect to any instance. | Kill the instance hosting an active coach stream: client reconnects, new stream starts on any available instance |
| SCALE-STATE-05 | File uploads for PDF import use direct-to-S3 presigned URLs. No file bytes transit through the application task. | Upload works regardless of which task generated the presigned URL |
| SCALE-STATE-06 | Background job state (locks, operation IDs) is persisted in PostgreSQL, not in task memory. Any task can process a job-completion callback. | Job callback arrives at a different task than the one that dispatched: lock released correctly |

### 2.2 Sticky Session Configuration (Coach Streams Only)

| Parameter | Value | Notes |
|---|---|---|
| Stickiness type | ALB application cookie | Only for `/resumes/:id/coach/stream` path |
| Cookie duration | 3600 seconds (1 hour) | Matches max stream duration (draft expiry) |
| Fallback on target loss | Re-route to any healthy target | Client must handle stream reset and re-initiate |

### 2.3 Acceptance Criteria

- **PASS**: Deploy 4 instances, disable sticky sessions for non-stream requests: all functional tests pass with round-robin routing. Scale down from 4 to 2 tasks during steady load: no data loss, no 5xx beyond the draining period (30s).
- **FAIL**: Any non-stream request returns incorrect data or state error when routed to a different instance than the previous request in the same user session.

---

## 3. Data Partitioning and Growth Strategy

### 3.1 Current Scale (No Partitioning Required)

| Table | Expected Row Count (Year 1) | Growth Rate | Partitioning Decision |
|---|---|---|---|
| resume | < 100K | ~200/day (50 users x 4 resumes avg) | None — single table, indexed by user_id |
| resume_revision_snapshot | < 2M | ~4000/day (20 edits/user x 200 active users) | None — retention cleanup keeps < 2M; revisit at 10M |
| resume_export_record | < 50K | ~100/day | None — low volume, auto-purge via S3 lifecycle |

### 3.2 Scaling Triggers for Partitioning

| Trigger Condition | Recommended Action | Expected Timeline |
|---|---|---|
| resume table > 1M rows | Range partition by created_at (yearly) | Not expected within this intent |
| resume_revision_snapshot > 10M rows | Range partition by created_at (monthly) | Possible at 500+ active users after 2+ years |
| Single user with > 50 resumes | Already prevented by BR-RD-25 soft limit | N/A — application constraint |
| Index scan > 10ms at P95 for list queries | Consider partial indexes per status or composite covering indexes | Monitor; likely not needed at < 1M rows |

### 3.3 JSONB Storage Optimization

| Strategy | Implementation | Trigger |
|---|---|---|
| TOAST compression | PostgreSQL automatic (default) | JSONB values > 2KB auto-compressed |
| Column statistics | `ALTER TABLE resume ALTER COLUMN work_experiences SET STATISTICS 1000` | If query planner misestimates JSONB selectivity |
| GIN indexes on JSONB | NOT recommended at current scale | Only if full-text search within resume content is required (not in scope) |

### 3.4 Read Scaling Strategy (Future)

| Scale Point | Strategy | Implementation Notes |
|---|---|---|
| Read RPS > 500 | Add RDS read replica for list/history/export-record queries | Route via application-level read/write split in Drizzle |
| Read RPS > 2000 | Add ElastiCache (Redis) for frequently-accessed resume metadata | Cache key: `resume:{userId}:list` with 30s TTL |
| Cross-module read pressure | Materialized view for resume-count and active-resume-id queries | Refreshed on write; reduces repeated count(*) queries |

### 3.5 Acceptance Criteria

- **PASS**: At 100K resume rows, all indexed queries complete within P95 latency budgets. Retention cleanup (90-day snapshot, 30-day export) runs in < 60 seconds. No table bloat exceeds 20% dead tuple ratio.
- **FAIL**: Query performance degrades beyond latency budgets at expected row counts. OR retention cleanup causes table locks > 1 second. OR autovacuum cannot keep up with write rate (dead tuples > 20%).

---

## 4. Queue-Based Decoupling

### 4.1 Job Dispatch Interface (Resume-Document -> Job-Control)

| Aspect | Design | Notes |
|---|---|---|
| Coupling | resume-document calls job-control's application service interface | No direct SQS dependency (BR-RD-27) |
| Message contract | `{ jobType, resumeId, userId, payload, correlationId, idempotencyKey }` | Typed DTO; versioned schema |
| Delivery guarantee | At-least-once (job-control + SQS provides this) | Resume-document handles duplicate callbacks via idempotent unlock |
| Back-pressure | If job-control rejects (queue full), resume-document returns 503 Service Busy | Client retries with exponential backoff |

### 4.2 Callback Interface (Job-Control -> Resume-Document)

| Aspect | Design | Notes |
|---|---|---|
| Mechanism | Internal HTTP callback to resume-document module endpoint | Same NestJS process in modular monolith; future: async event |
| Authentication | Service-to-service token (SEC-RD-AUTH-07) | Short-lived, scoped to `resume:unlock` |
| Idempotency | Unlock is idempotent: if already unlocked, callback is a no-op | Prevents issues with duplicate SQS deliveries |
| Timeout | Callback must complete within 5 seconds | job-control retries on timeout (max 3 retries) |

### 4.3 Domain Event Decoupling

| Event | Producer | Consumer (resume-document) | Delivery |
|---|---|---|---|
| job_posting.deleted | job-application-tracking module | Clears target_posting_id on affected resumes | In-process event bus (NestJS EventEmitter2); future: SQS/EventBridge |
| resume.lock_expired | Lock timeout reconciler | Emits observability event, clears lock | Internal scheduled task |
| resume.archived | setActive swap | Informational event for downstream consumers | In-process event bus |

### 4.4 Decoupling Boundaries

| Boundary | Current Coupling | Decoupling Strategy | Trigger for Migration |
|---|---|---|---|
| resume-document <-> job-control | In-process method call | Async event via SQS | When modules deploy as separate services |
| resume-document <-> career-ai | In-process streaming adapter | HTTP/gRPC streaming | When career-ai scales independently |
| resume-document <-> job-application-tracking | In-process event | Async event via EventBridge | When modules deploy as separate services |

### 4.5 Acceptance Criteria

- **PASS**: Job dispatch succeeds even if the eventual job worker is temporarily unavailable (job-control queues the message). Callback processing is idempotent: duplicate callbacks do not cause errors or state corruption. Event handler failure for job_posting.deleted does not crash the resume-document module; it logs the failure and retries on next event delivery.
- **FAIL**: resume-document module directly interacts with SQS (violates BR-RD-27). OR callback failure permanently locks a resume. OR event processing error crashes the module or corrupts resume state.

---

## 5. Auto-Scaling Policies

### 5.1 ECS Service Scaling (Platform-API Task — Shared)

```
Resource: ECS Service (platform-api)
ScalableTarget:
  MinCapacity: 2
  MaxCapacity: 8
  ServiceNamespace: ecs
  ScalableDimension: ecs:service:DesiredCount

TargetTrackingPolicies:
  - MetricName: CPUUtilization
    TargetValue: 70
    ScaleOutCooldown: 60
    ScaleInCooldown: 300

  - MetricName: RequestCountPerTarget (ALB)
    TargetValue: 100
    ScaleOutCooldown: 60
    ScaleInCooldown: 300

StepScaling (emergency):
  - MetricName: CPUUtilization
    Steps:
      - LowerBound: 85, UpperBound: 95 -> +2 tasks
      - LowerBound: 95 -> +4 tasks
    Cooldown: 30
```

### 5.2 RDS Storage Auto-Scaling

| Parameter | Value | Notes |
|---|---|---|
| Initial storage | 50 GB gp3 | Sufficient for 100K resumes + 2M snapshots |
| Max storage | 200 GB | Auto-scales in 10 GB increments |
| Scale trigger | FreeStorageSpace < 10 GB | AWS-managed |
| IOPS | 3000 baseline (gp3 default) | Sufficient for 500 RPS |
| Throughput | 125 MiB/s baseline | Sufficient for JSONB reads |

### 5.3 Custom CloudWatch Metrics for Scaling Decisions

| Metric | Namespace | Dimensions | Use |
|---|---|---|---|
| `DBConnectionPoolUtilization` | AWSDebut/ResumeDocument | ServiceName, TaskId | Scale trigger at 80% |
| `ActiveCoachStreams` | AWSDebut/ResumeDocument | ServiceName, TaskId | Capacity planning |
| `PendingJobDispatches` | AWSDebut/ResumeDocument | ServiceName | Queue pressure indicator |
| `LockTimeoutReconciliations` | AWSDebut/ResumeDocument | ServiceName | Health indicator |
| `ResumeCountByStatus` | AWSDebut/ResumeDocument | Status | Growth tracking |

### 5.4 Scaling Constraints and Safety

| Constraint | Rule | Rationale |
|---|---|---|
| Max task scale rate | +4 tasks per minute | Prevent DB connection stampede |
| Min healthy targets during scale-in | 2 | Maintain Multi-AZ redundancy |
| Deployment minimum healthy percent | 100% | No capacity reduction during deploys |
| Deployment maximum percent | 200% | Allow full parallel deployment |
| Deregistration delay | 30 seconds | Allow in-flight requests to complete |
| RDS connection guard | Total cluster pool < 80 connections | Reserve 7 connections for admin/monitoring |

### 5.5 Acceptance Criteria

- **PASS**: Load ramp from 50 RPS to 400 RPS over 5 minutes triggers scale-out to 4+ tasks within 3 minutes. No 5xx during scale-out. Scale-in after load decrease from 400 to 50 RPS completes within 15 minutes without premature task termination (in-flight requests complete). Custom metrics publish within 60 seconds of state change.
- **FAIL**: Scale-out does not trigger despite sustained metric breach. OR scale-in kills tasks with active connections. OR scaled cluster exceeds RDS connection limit causing connection refused errors. OR custom metrics lag > 5 minutes.

---

## Review

Scaling requirements are bounded by the shared ECS Fargate task model (platform-api modular monolith) and the single RDS instance. Horizontal scaling is constrained by RDS max_connections (87); the 8-task maximum respects this limit with 10 connections/task + admin overhead. Stateless design requirements ensure any instance can handle any request (except coach streams which use ALB sticky sessions). Data partitioning is deferred as unnecessary at target scale (< 100K resumes). Queue decoupling respects the architectural boundary (BR-RD-27: no direct SQS from resume-document). All sections reference upstream NFR-PERF-004 for 500-session expansion analysis.

**Verdict**: READY
