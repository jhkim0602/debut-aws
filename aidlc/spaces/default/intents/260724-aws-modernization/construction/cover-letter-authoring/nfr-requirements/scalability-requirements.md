# Scalability Requirements — cover-letter-authoring

## Upstream Coverage

- Consumes: `inception/requirements-analysis/requirements.md` §NFR-PERF-001 (100 concurrent sessions mandatory, 500 aspirational), §NFR-PERF-004 (500-session capacity model: record bottlenecks, scaling triggers, not mandatory pass)
- Consumes: `inception/requirements-analysis/requirements.md` §NFR-REL-001 (99.5% availability, implies scaling for failover)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` §4.5 (ECS Fargate horizontal scaling), §3.3 (connection pool 5-20), §4.2 (RDS db.t4g.medium Multi-AZ)
- Consumes: `construction/cover-letter-authoring/functional-design/business-rules.md` BR-CL-18 (rate limiting: 10 streams/min per user), BR-CL-20 (no Redis/cache; no external event bus)
- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` §6 (partition/retention: owner_id indexed, no sharding needed at current scale)

---

## 1. Horizontal Scaling Requirements

### 1.1 Compute Scaling

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Minimum instances | 2 | Multi-AZ availability for 99.5% target (NFR-REL-001); survive single-instance failure |
| Maximum instances | 6 | Headroom for 500-session aspirational model (NFR-PERF-004); 3x current 2-instance baseline |
| Desired instances (steady state) | 2 | Sufficient for 100 concurrent sessions at 50 RPS with headroom |

### 1.2 Scaling Triggers

| Trigger | Scale-Out Threshold | Scale-In Threshold | Cooldown |
|---------|--------------------|--------------------|----------|
| CPU utilization (target tracking) | >60% average over 3 min | <30% average over 10 min | Scale-out: 60s; Scale-in: 300s |
| Memory utilization | >75% average over 3 min | <40% average over 10 min | Scale-out: 60s; Scale-in: 300s |
| Active SSE stream count per instance | >15 streams per instance | <5 streams per instance | Scale-out: 30s; Scale-in: 300s |
| Request queue depth (ALB target response time) | p95 response time >400ms for 2 min | p95 <100ms for 10 min | Scale-out: 60s; Scale-in: 300s |

### 1.3 Scaling Constraints

| Constraint | Value | Rationale |
|-----------|-------|-----------|
| Scale-out step | +1 instance | Gradual scale to avoid oscillation |
| Scale-in step | -1 instance | Never drop below minimum (2) |
| Scale-in protection | Never scale below 2 during business hours (09:00-23:00 KST) | Prevents brief traffic dips from reducing to minimum during peak usage window |
| Connection draining | 120s | Allow in-flight SSE streams to complete (max stream duration ~30s + buffer) |
| Health check grace period | 60s after launch | NestJS startup + DB connection + JWKS fetch |

**Acceptance Criterion**: Under a linear ramp from 50 to 200 RPS over 5 minutes, auto-scaling adds instances such that no request exceeds 500ms p95 and no instance exceeds 80% CPU for more than 3 minutes. Scale-in after load reduction does not cause request errors.

---

## 2. Stateless Design Requirements

### 2.1 Process-Local State Inventory

| Component | State Type | Scaling Impact | Mitigation |
|-----------|-----------|---------------|------------|
| SSE StreamRegistry | Active stream references (per cover letter) | Stream affinity lost on scale-in/failover | Acceptable: client reconnects and starts new stream; no data loss (draft persisted to DB on `final` event). One-active-per-cover-letter constraint is per-process (slightly permissive across instances). |
| Rate limiter counters | Sliding window counters per user | Counters not shared across instances | Acceptable at current scale: per-instance limiting is slightly permissive (user gets N x instance_count budget). True system-wide limiting deferred to API Gateway or shared store when needed. |
| JWKS key cache | Public keys with TTL | Independent per instance; no consistency issue | Each instance fetches independently; slight extra JWKS traffic (negligible). |
| Connection pool | DB connections | Each instance maintains own pool | Pool size per instance (20 max); total max connections = instances x 20. RDS max_connections must accommodate. |
| NestJS DI container | Singleton services, module registrations | Identical across instances (code-level) | Stateless: no request-scoped singletons holding user data. |

### 2.2 Stateless Contract

| Requirement | Enforcement | Test |
|-------------|-------------|------|
| No user session state stored in process memory | All user data in PostgreSQL; authentication via JWT (stateless token) | Kill one instance mid-request; verify client retries succeed on other instance |
| No file system writes for user data | Cover letter content in DB; AI drafts in DB; no local temp files | Read-only filesystem (Fargate default); verify no write attempts in logs |
| Request routing is arbitrary | ALB round-robin; no sticky sessions required | Verify all endpoints return identical results regardless of target instance |
| SSE stream loss on instance termination is acceptable | Client receives connection close; reconnects and re-initiates stream | Terminate instance during active stream; verify client reconnect flow |
| Background job idempotency | Purge jobs run on all instances but use `FOR UPDATE SKIP LOCKED` to avoid duplicate work | Run 2 instances simultaneously; verify no duplicate deletes or race conditions |

**Acceptance Criterion**: Remove any single instance from the cluster; all CRUD requests continue serving within 5s (ALB health check deregistration). SSE clients reconnect and successfully start new streams within 10s. No data loss occurs.

---

## 3. Data Partitioning and Growth Strategy

### 3.1 Current Scale (No Partitioning Required)

| Table | Expected Row Count (1 year) | Growth Rate | Index Strategy |
|-------|---------------------------|-------------|----------------|
| `user_cover_letters` | 10,000 (100 users x 100 letters avg) | ~800/month | `owner_id` B-tree index; WHERE status != ARCHIVED partial index |
| `cover_letter_questions` | 200,000 (10K letters x 20 questions avg) | ~16,000/month | `cover_letter_id` + `sort_order` composite; `owner_id` for admin |
| `cover_letter_ai_drafts` | <5,000 active (24h TTL + 48h purge) | Steady-state (purge keeps bounded) | `expires_at` for purge; `owner_id, cover_letter_id` for access |
| `idempotency_keys` | <50,000 active (24h TTL) | Steady-state (purge keeps bounded) | `key_hash, user_id` composite unique |

### 3.2 Future Partitioning Triggers

| Table | Trigger | Partition Strategy | Action Required |
|-------|---------|-------------------|-----------------|
| `user_cover_letters` | >1M rows OR query latency p95 >50ms | RANGE by `created_at` (monthly) or LIST by `owner_id` hash | Evaluate partitioning vs. index optimization |
| `cover_letter_questions` | >5M rows OR join latency p95 >100ms | Inherit partition from parent (`cover_letter_id` FK) | Partition in lockstep with parent |
| `cover_letter_ai_drafts` | >1M rows (unusual; purge should prevent) | RANGE by `expires_at` (daily) | Already suggested in domain-entities.md §6 |
| `idempotency_keys` | >500K rows (purge failure) | RANGE by `created_at` (daily) | Investigate purge job failure first |

### 3.3 Data Isolation

| Requirement | Implementation | Rationale |
|-------------|----------------|-----------|
| Tenant isolation is at query level, not partition level | All queries include `WHERE owner_id = $principal` | Single-tenant partitioning unnecessary at <1000 users |
| No cross-user JOINs | Service layer enforces; no query joins across different owner_ids | BR-CL-20 forbids cross-user data access |
| Read/write locality | All cover-letter data in same DB (no cross-service queries) | Single schema authority; no distributed transactions |

**Acceptance Criterion**: At 10x current expected data volume (100K cover letters, 2M questions), query latency for indexed operations stays within the P95 targets defined in performance-requirements.md. Verified by load test with synthetic data seeded to 10x volume.

---

## 4. Queue-Based Decoupling

### 4.1 Current Architecture (No External Queue)

Per BR-CL-20, this module does not use SQS, SNS, or EventBridge. All operations are synchronous (CRUD) or synchronous-streaming (SSE).

| Interaction | Pattern | Rationale for No Queue |
|-------------|---------|----------------------|
| Cover letter CRUD | Request-response (REST) | Simple read/write; <200ms latency budget |
| AI coaching | Synchronous SSE stream | Real-time user-facing streaming; queue would break UX |
| Draft purge | In-process scheduled job | Simple DELETE batch; no fan-out or retry complexity |
| Idempotency cleanup | In-process scheduled job | Same as above |

### 4.2 Queue Introduction Triggers

| Trigger | Candidate Queue Pattern | Migration Path |
|---------|------------------------|----------------|
| AI coaching needs async fallback (Bedrock consistently >30s) | SQS + polling for completion status | Introduce `job-control` unit integration (per BR-CL-20, queues belong there) |
| Event-driven notifications to other modules needed | SNS/EventBridge domain events | Introduce at platform level, not per-module |
| Purge jobs take >5 min (data growth) | SQS for distributed batch processing | Move purge to dedicated Lambda/ECS task |
| Rate limiting needs cross-instance accuracy | ElastiCache/Redis shared counter | Evaluate API Gateway rate limiting or shared store |

**Acceptance Criterion**: No external queue or message broker is introduced in this module unless a measured trigger (above) is reached and approved via architecture decision. Current synchronous patterns meet latency and throughput targets.

---

## 5. Auto-Scaling Policies

### 5.1 ECS Service Auto-Scaling

```
Policy: CoverLetterCpuScaling
  Type: TargetTrackingScaling
  TargetValue: 60  (percent)
  MetricType: ECSServiceAverageCPUUtilization
  ScaleOutCooldown: 60s
  ScaleInCooldown: 300s

Policy: CoverLetterMemoryScaling
  Type: TargetTrackingScaling
  TargetValue: 75  (percent)
  MetricType: ECSServiceAverageMemoryUtilization
  ScaleOutCooldown: 60s
  ScaleInCooldown: 300s

Policy: CoverLetterResponseTimeScaling
  Type: StepScaling
  Steps:
    - LowerBound: 400ms, UpperBound: 800ms -> +1 instance
    - LowerBound: 800ms -> +2 instances
  MetricType: ALBTargetGroupResponseTime (p95)
  EvaluationPeriods: 2
  Period: 60s
  ScaleInSteps:
    - UpperBound: 100ms -> -1 instance
  ScaleInEvaluationPeriods: 5
  ScaleInPeriod: 60s
```

### 5.2 Database Scaling

| Parameter | Current | Scale Trigger | Scale Action |
|-----------|---------|---------------|--------------|
| RDS instance class | db.t4g.medium (2 vCPU, 4GB) | CPU >70% sustained 15 min OR connections >80% of max | Vertical scale to db.t4g.large (2 vCPU, 8GB) or db.r7g.large (2 vCPU, 16GB) |
| RDS storage | 50 GB gp3 | >80% used | Auto-scaling to 200 GB (configured in IaC) |
| RDS read replicas | 0 | Read queries >70% of total AND read latency p95 >50ms | Add 1 read replica; route `list` queries to replica |
| Max connections per instance | 83 (RDS default for t4g.medium) | >60 active connections | Evaluate RDS Proxy or instance upgrade |

### 5.3 500-Session Capacity Model (NFR-PERF-004)

| Component | Current (100 sessions) | Projected (500 sessions) | Bottleneck | Scaling Action |
|-----------|----------------------|--------------------------|------------|----------------|
| Compute instances | 2 | 4-6 | CPU at 250 RPS sustained | Scale to 4+ instances via auto-scaling |
| DB connections | 40 (2 x 20 pool) | 80-120 (4-6 x 20) | RDS max_connections (83 on t4g.medium) | Upgrade to db.t4g.large (166 max) or introduce RDS Proxy |
| DB query throughput | 150 QPS | 750 QPS | Single-writer RDS at high write load | Evaluate read replicas for list/get; consider connection multiplexing |
| Concurrent SSE streams | 20 | 100 | Per-instance memory (6.4 MB at 64KB/stream) | Distribute across instances; memory is not bottleneck |
| Bedrock throughput | 10 streams/min/user | System-wide 50 concurrent | Bedrock service quota (model-specific TPM) | Request quota increase; implement queue-based overflow |
| ALB connections | 200 | 1000 | ALB scales automatically | No action (ALB is managed) |

**Acceptance Criterion for Capacity Model**: Document identifies all bottlenecks above and specifies the exact scaling action and trigger threshold for each. Actual 500-session load test is NOT required (per NFR-PERF-004) but the model must be validated by napkin math showing feasibility.

---

## 6. Scaling Test Acceptance Criteria

| Test | Pass Criteria |
|------|--------------|
| Horizontal scale-out under load ramp (50->200 RPS, 5 min) | New instances join within 90s of threshold breach; no request failures during scale-out |
| Horizontal scale-in after load reduction (200->50 RPS) | Instances deregister gracefully (120s draining); no in-flight request failures; no SSE stream interruptions during draining |
| Instance failure simulation (kill 1 of 2) | ALB deregisters within 30s; surviving instance handles full load; no data loss; SSE clients reconnect |
| Connection pool exhaustion (all 20 connections busy) | New requests receive 503 with `SERVICE_TEMPORARILY_UNAVAILABLE` within 5s (acquire timeout); no hang |
| DB failover (Multi-AZ) | Application reconnects within 60s; requests receive transient 503 during failover; no data corruption |
| 10x data volume seed + standard load | Query latency stays within P95 targets; no table scan regressions |

---

## Review

This specification defines horizontal scaling with 2-6 instance range, four scaling triggers (CPU, memory, stream count, response time), stateless design validation with explicit process-local state inventory, a no-partitioning-needed assessment with future triggers, no-queue justification per BR-CL-20 with introduction triggers, auto-scaling policies for compute and database, and a 500-session capacity model per NFR-PERF-004. All requirements trace to upstream NFR-PERF and NFR-REL sections and are testable.

**Verdict**: READY
