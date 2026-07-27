# Scalability Design — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/nfr-requirements/scalability-requirements.md` (2-6 instances, CPU/memory/stream/response-time triggers, stateless contract, no-partition assessment, no-queue policy, 500-session capacity model)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` (ECS Fargate, connection pool 5-20, NestJS in-process scheduling)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/performance-requirements.md` (50 RPS, 20 concurrent streams, resource bounds)
- Consumes: `construction/cover-letter-authoring/functional-design/business-logic-model.md` (StreamRegistry process-local, IdempotencyStore in PostgreSQL)

---

## 1. Horizontal Scaling Architecture

### 1.1 ECS Service Definition

```
┌─────────────────────────────────────────────────────────────────┐
│                     ECS Service: platform-api                     │
│                                                                   │
│  Task Definition:                                                 │
│  ┌─────────────────────────────────────────────────────────────┐ │
│  │  Container: platform-api                                     │ │
│  │  Image: <ecr-repo>/platform-api:{{tag}}                     │ │
│  │  CPU: 1024 (1 vCPU)                                         │ │
│  │  Memory: 2048 MB (2 GB)                                     │ │
│  │  Port: 3000                                                  │ │
│  │  Health Check: GET /health/ready (interval 15s, timeout 5s) │ │
│  │  Environment: from Secrets Manager ARN + config env vars     │ │
│  │  Essential: true                                             │ │
│  └─────────────────────────────────────────────────────────────┘ │
│                                                                   │
│  Service Config:                                                  │
│  ├─ Desired Count: 2                                             │
│  ├─ Min Capacity: 2                                              │
│  ├─ Max Capacity: 6                                              │
│  ├─ Launch Type: FARGATE                                         │
│  ├─ Platform Version: LATEST                                     │
│  ├─ Deployment: Rolling (min healthy 100%, max 200%)             │
│  ├─ Deregistration Delay: 120s                                   │
│  └─ Health Check Grace Period: 60s                               │
│                                                                   │
│  Network:                                                         │
│  ├─ Subnets: Private (AZ-a, AZ-b)                               │
│  ├─ Security Group: app-sg (inbound from ALB only)               │
│  └─ Assign Public IP: false                                      │
└─────────────────────────────────────────────────────────────────┘
```

### 1.2 Task Resource Sizing

| Resource | Allocation | Rationale |
|----------|-----------|-----------|
| CPU | 1024 units (1 vCPU) | Node.js single-threaded; 1 vCPU sufficient for 50 RPS + SSE overhead |
| Memory | 2048 MB | Node.js heap 1024 MB + OS/runtime overhead + SSE buffer headroom |
| Ephemeral Storage | 20 GB (Fargate default) | No local storage needed; all data in RDS |

### 1.3 Multi-AZ Distribution

```
                    ┌─────────────────┐
                    │   Application   │
                    │   Load Balancer │
                    │   (public, 2 AZ)│
                    └────────┬────────┘
                             │
              ┌──────────────┼──────────────┐
              │                             │
    ┌─────────▼──────────┐      ┌──────────▼─────────┐
    │   AZ-a (private)   │      │   AZ-b (private)   │
    │                    │      │                    │
    │  ┌──────────────┐  │      │  ┌──────────────┐  │
    │  │ ECS Task #1  │  │      │  │ ECS Task #2  │  │
    │  │ platform-api │  │      │  │ platform-api │  │
    │  └──────────────┘  │      │  └──────────────┘  │
    └────────────────────┘      └────────────────────┘
                             │
              ┌──────────────┼──────────────┐
              │                             │
    ┌─────────▼──────────┐      ┌──────────▼─────────┐
    │   AZ-a (isolated)  │      │   AZ-b (isolated)  │
    │  ┌──────────────┐  │      │  ┌──────────────┐  │
    │  │ RDS Primary  │  │      │  │ RDS Standby  │  │
    │  │ (writer)     │  │      │  │ (Multi-AZ)   │  │
    │  └──────────────┘  │      │  └──────────────┘  │
    └────────────────────┘      └────────────────────┘
```

Minimum 2 tasks across 2 AZs ensures single-AZ failure does not cause total service loss.

---

## 2. Auto-Scaling Policies

### 2.1 Target Tracking — CPU Utilization (Primary)

```yaml
Policy: PlatformApiCpuScaling
  PolicyType: TargetTrackingScaling
  TargetTrackingScalingPolicyConfiguration:
    TargetValue: 60.0
    PredefinedMetricSpecification:
      PredefinedMetricType: ECSServiceAverageCPUUtilization
    ScaleOutCooldown: 60
    ScaleInCooldown: 300
    DisableScaleIn: false
```

**Behavior**: Maintains average CPU at 60%. At 50 RPS on 2 instances, typical CPU is 20-30%. Auto-scaling activates when sustained traffic increase pushes CPU above 60%.

### 2.2 Target Tracking — Memory Utilization (Safety)

```yaml
Policy: PlatformApiMemoryScaling
  PolicyType: TargetTrackingScaling
  TargetTrackingScalingPolicyConfiguration:
    TargetValue: 75.0
    PredefinedMetricSpecification:
      PredefinedMetricType: ECSServiceAverageMemoryUtilization
    ScaleOutCooldown: 60
    ScaleInCooldown: 300
```

**Behavior**: Memory scaling is a safety net. Normal operation uses ~40-50% memory. Activates only if memory leak or unexpectedly large payloads accumulate.

### 2.3 Step Scaling — Response Time (Latency Protection)

```yaml
Policy: PlatformApiResponseTimeScaling
  PolicyType: StepScaling
  StepScalingPolicyConfiguration:
    AdjustmentType: ChangeInCapacity
    StepAdjustments:
      - MetricIntervalLowerBound: 0     # 400ms - 800ms p95
        MetricIntervalUpperBound: 400
        ScalingAdjustment: 1
      - MetricIntervalLowerBound: 400   # >800ms p95
        ScalingAdjustment: 2
    Cooldown: 60

Alarm: PlatformApiHighLatency
  MetricName: TargetResponseTime
  Namespace: AWS/ApplicationELB
  Statistic: p95
  Period: 60
  EvaluationPeriods: 2
  Threshold: 0.4  # 400ms
  ComparisonOperator: GreaterThanThreshold
```

### 2.4 Custom Metric — Active SSE Streams (AI Load)

```yaml
Policy: PlatformApiStreamScaling
  PolicyType: StepScaling
  StepScalingPolicyConfiguration:
    AdjustmentType: ChangeInCapacity
    StepAdjustments:
      - MetricIntervalLowerBound: 0     # 15-25 streams per instance
        MetricIntervalUpperBound: 10
        ScalingAdjustment: 1
      - MetricIntervalLowerBound: 10    # >25 streams per instance
        ScalingAdjustment: 2
    Cooldown: 30

# Custom metric published by application
Alarm: PlatformApiHighStreamCount
  MetricName: cover_letter.stream.active_count
  Namespace: PlatformApi/Custom
  Statistic: Maximum
  Period: 60
  EvaluationPeriods: 1
  Threshold: 15
```

### 2.5 Scale-In Protection

| Protection | Configuration | Rationale |
|-----------|--------------|-----------|
| Minimum tasks | 2 (never scale below) | Multi-AZ availability guarantee |
| Scale-in cooldown | 300s (5 min) | Prevent oscillation after traffic spike subsides |
| Connection draining | 120s deregistration delay | Allow in-flight SSE streams to complete gracefully |
| Business hours protection | Scheduled scaling: min=2 during 09:00-23:00 KST | Prevent false scale-in during active usage |

---

## 3. Stateless Design Confirmation

### 3.1 Process-Local State Audit

| Component | State | Type | Loss Impact | Acceptable |
|-----------|-------|------|-------------|-----------|
| StreamRegistry | Active SSE stream references | Volatile map | Client reconnects; starts new stream | YES — no data loss; draft persisted before final event |
| Rate limiter counters | Per-user request counts | Volatile map | Brief over-permission (max 60s window) | YES — security risk is minimal for rate limiting |
| JWKS key cache | Public keys with TTL | Volatile map | Re-fetch from auth service (adds ~200ms to first post-restart request) | YES — keys are public and re-fetchable |
| Connection pool | pg connections | Volatile pool | New connections established (cold start ~100ms per connection) | YES — pool warms within 5s |
| NestJS DI container | Singleton service instances | Code-level | Recreated on task replacement | YES — no user state in singletons |

### 3.2 Stateless Contract Enforcement

```typescript
// Design patterns that enforce statelessness:

// 1. No in-memory user data persistence
// ✅ CORRECT: All user data in PostgreSQL
const cl = await this.coverLetterRepo.findById(id, ownerId);

// ❌ FORBIDDEN: Never cache user documents in process memory
// private documentCache = new Map<string, CoverLetterDocument>(); // NEVER

// 2. No file system writes for user data
// Fargate default: read-only root filesystem (task definition readonlyRootFilesystem: true)
// Exception: /tmp for ephemeral operations (none needed for this module)

// 3. No sticky sessions required
// ALB target group: stickiness DISABLED
// Every request self-contained with JWT + DB query

// 4. SSE stream loss is acceptable
// Client reconnection flow:
//   1. Client detects connection close
//   2. Client re-authenticates (JWT still valid)
//   3. Client initiates new stream (new operation_id)
//   4. No state to recover — streaming is idempotent (generates new draft)
```

### 3.3 Instance Replacement Verification

| Test | Procedure | Expected Result |
|------|-----------|----------------|
| Kill one of two tasks | `aws ecs stop-task` on task A | ALB routes to task B within 15s; CRUD requests succeed; ECS replaces task A within 60s |
| Rolling deployment | Update task definition | Old tasks drain (120s); new tasks start; zero downtime |
| Scaling event (add task) | Trigger CPU alarm | New task joins within 90s; ALB distributes traffic |
| Scaling event (remove task) | Reduce desired count | Task drains (120s); in-flight SSE streams get graceful close |

---

## 4. Data Partitioning Strategy

### 4.1 Current State: No Partitioning Required

At projected scale (100 users, 10K cover letters, 200K questions in year 1), all queries use indexed lookups on `owner_id`. Sequential scan is never triggered for user-facing operations.

**Performance at current scale**:
- `user_cover_letters`: 10K rows, `owner_id` index → <5ms lookup
- `cover_letter_questions`: 200K rows, `cover_letter_id` index → <10ms per cover letter
- `cover_letter_ai_drafts`: <5K rows (bounded by 24h TTL purge) → <5ms

### 4.2 Partitioning Decision Framework

| Table | Trigger Condition | Partition Strategy | Implementation |
|-------|------------------|-------------------|----------------|
| `user_cover_letters` | >1M rows OR `owner_id` index scan >50ms P95 | HASH on `owner_id` (4 partitions) | `PARTITION BY HASH (owner_id)` with partition pruning |
| `cover_letter_questions` | >5M rows OR join latency >100ms P95 | Inherit from parent (partition-aligned FK) | Same hash as parent; Drizzle schema declares partition |
| `cover_letter_ai_drafts` | >1M rows (purge failure) | RANGE on `expires_at` (daily) | Auto-drop old partitions instead of DELETE |
| `idempotency_keys` | >500K rows | RANGE on `created_at` (daily) | Auto-drop old partitions; investigate purge job failure |

### 4.3 Query-Level Tenant Isolation

```sql
-- Every query includes owner_id as leading predicate
-- PostgreSQL optimizer uses owner_id index for all user-facing queries
-- No cross-user data access paths exist in the application layer

-- Example: list query always scoped
SELECT * FROM user_cover_letters
WHERE owner_id = $1               -- Index: idx_ucl_owner_status
  AND status != 'ARCHIVED'
ORDER BY COALESCE(updated_at, created_at) DESC
LIMIT 20 OFFSET 0;

-- Explain shows: Index Scan using idx_ucl_owner_status
-- Never: Seq Scan on user_cover_letters
```

### 4.4 Data Growth Monitoring

| Metric | Current | Alert Threshold | Action |
|--------|---------|----------------|--------|
| `user_cover_letters` row count | ~10K/year | >500K | Evaluate partitioning |
| `cover_letter_questions` row count | ~200K/year | >2M | Evaluate partitioning |
| `cover_letter_ai_drafts` row count | <5K steady | >50K | Investigate purge failure |
| Table bloat (dead tuples) | <10% | >30% | Trigger manual VACUUM ANALYZE |
| Index size vs table size ratio | ~0.3 | >1.0 | Evaluate index consolidation |

---

## 5. Queue-Based Decoupling Design

### 5.1 Current Architecture: No External Queue

Per BR-CL-20, this module operates without SQS, SNS, EventBridge, or any external messaging:

```
Client ──REST──▶ NestJS Controller ──sync──▶ Service ──sync──▶ PostgreSQL
                                                    │
Client ◀──SSE──── NestJS SSE ◀──stream──── Service ◀──stream── Bedrock
```

All operations are synchronous request-response (CRUD) or synchronous-streaming (SSE coaching). No fire-and-forget patterns.

### 5.2 Why No Queue (Design Justification)

| Pattern | Why Queue Is Not Needed | What Would Trigger Queue Introduction |
|---------|------------------------|--------------------------------------|
| CRUD operations | <200ms P95; no downstream side-effects beyond DB write | Never — CRUD is inherently synchronous |
| AI coaching | Real-time SSE streaming requires synchronous delivery to client | Bedrock consistently >30s → introduce async job with polling |
| Draft purge | Simple DELETE batch; no fan-out; no retry complexity | Purge takes >5 min → move to dedicated Lambda via SQS |
| Notifications to other modules | Not in scope (BR-CL-20) | Domain events needed → platform-level EventBridge |
| Cross-instance coordination | Stream registry is acceptably process-local | Need strict one-stream system-wide → Redis pub/sub or SQS |

### 5.3 Queue Introduction Triggers (Future)

| Trigger | Measured Condition | Queue Technology | Migration Path |
|---------|-------------------|-----------------|----------------|
| Bedrock latency >30s P50 consistently | 1 week of degraded AI performance | SQS Standard + DLQ | Introduce polling endpoint; client polls for draft completion |
| Rate limiting needs system-wide accuracy | Multiple instances + business requires exact limits | ElastiCache (Redis) | Shared sliding window counter; atomic INCR + TTL |
| Domain events to other modules | Product requires cross-module notifications | EventBridge | Platform-level decision; this module emits events |
| Purge job exceeds 5 minutes regularly | Table growth beyond TTL purge capacity | SQS + Lambda | Move batch deletion to event-driven Lambda |

### 5.4 Decoupling Without Queues

Even without external queues, the architecture uses these decoupling patterns:

| Pattern | Implementation | Benefit |
|---------|---------------|---------|
| Module boundary isolation | NestJS module encapsulation; no cross-module direct DB access | Each module can be extracted to a separate service later |
| Repository abstraction | Service → Repository interface → Drizzle implementation | Database can be replaced without service changes |
| Adapter pattern for Bedrock | Service → CareerAiAdapter interface → Bedrock implementation | AI provider can be swapped; unit tests mock adapter |
| Idempotency for retry safety | Idempotency keys in PostgreSQL | Enables safe client retry without distributed transaction |
| Revision CAS for optimistic concurrency | `WHERE revision = $base` | No distributed locking needed across instances |

---

## 6. Scaling Test Acceptance Matrix

| Test | Setup | Load | Pass Criteria |
|------|-------|------|--------------|
| Scale-out under ramp | 2 instances baseline | 50 → 200 RPS linear over 5 min | New instance joins within 90s of threshold; no P95 > 500ms; no 5xx during scale-out |
| Scale-in after reduction | 4 instances (post scale-out) | 200 → 50 RPS step down | Instance drains within 120s; no request errors during drain; no SSE interruption during drain |
| Instance failure | 2 instances; kill 1 | 50 RPS sustained | ALB deregisters within 30s; zero 5xx after deregistration; surviving instance handles full load |
| DB connection ceiling | 6 instances (each 20 pool) | 300 RPS burst | Total connections (120) within RDS limit; if exceeded, appropriate 503 responses |
| AZ failure simulation | 2 instances (1 per AZ); fail 1 AZ | 50 RPS | Surviving AZ task handles traffic; RDS fails over; recovery < 120s |
| 10x data volume | Seed 100K cover letters, 2M questions | 50 RPS standard operations | Query P95 within budgets; no sequential scans; pool utilization stable |
