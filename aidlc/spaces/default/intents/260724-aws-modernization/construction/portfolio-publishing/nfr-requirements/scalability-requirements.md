# Scalability Requirements -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` (NFR-PERF-001, NFR-PERF-004, NFR-REL-001) |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Rules | `construction/portfolio-publishing/functional-design/business-rules.md` |
| Security Requirements | `construction/portfolio-publishing/nfr-requirements/security-requirements.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |
| Unit of Work | `inception/units-generation/units/UoW-06-portfolio-publishing.md` |

---

## 1. Horizontal Scaling Requirements

### 1.1 Compute Scaling (ECS Fargate Tasks)

| Parameter | Value | Rationale |
|---|---|---|
| Minimum tasks | 2 | High availability; survive single-task failure without service interruption (NFR-REL-001: 99.5%) |
| Maximum tasks | 6 | 3x capacity over steady-state (100 sessions); handles NFR-PERF-004 expansion modeling toward 500 sessions |
| Desired (steady-state) | 2 | Sufficient for NFR-PERF-001 load (100 concurrent sessions) with headroom |

### 1.2 Scaling Triggers

| Metric | Scale-Out Threshold | Scale-In Threshold | Cooldown | Rationale |
|---|---|---|---|---|
| Average CPU utilization | > 60% for 3 consecutive 1-min periods | < 30% for 10 consecutive 1-min periods | Scale-out: 60s; Scale-in: 300s | CPU is the primary bottleneck for Zod validation and serialization |
| Request count per target (ALB) | > 200 requests/min per task sustained 2min | < 80 requests/min per task sustained 10min | Scale-out: 60s; Scale-in: 300s | Prevents request queuing under load spike |
| Active connection count | > 80% of pool (8/10) sustained 2min | N/A (scale-in uses CPU) | 60s | Prevents connection pool exhaustion |

**Pass criterion**: Auto-scaling adds a task within 2 minutes of threshold breach. Service maintains p95 latency targets during scale-out event. Scale-in never reduces below 2 tasks.

**Fail criterion**: Scale-out takes > 5 minutes (including container pull and health check). Service latency exceeds p99 targets during scaling transition.

### 1.3 Scaling Behavior Constraints

| Constraint | Requirement | Rationale |
|---|---|---|
| No scale-to-zero | Minimum 2 tasks always running | Avoid cold-start latency; maintain availability SLO |
| Rolling deployment | One task at a time; new task healthy before old drains | Zero-downtime deployments per NFR-OPS-003 |
| Health check grace period | 30s after task start | Allow NestJS bootstrap, DB pool establishment, JWKS fetch |
| Deregistration delay | 30s | Allow in-flight requests to complete before task termination |

---

## 2. Stateless Design Requirements

### 2.1 Application State

| Aspect | Requirement | Verification |
|---|---|---|
| No in-memory session state | All user state is in JWT token (stateless auth) or database. No server-side session store. | Any task can serve any request; load balancer uses round-robin. |
| No local file system state | All persistent data in RDS or S3. Temporary files (if any) are task-local and ephemeral. | Task replacement preserves zero local state. |
| No sticky sessions | ALB routing is round-robin. No session affinity cookies or headers. | Verified by killing a task mid-session; next request succeeds on different task. |
| Idempotent operations | All write operations use CAS versioning (BR-PP-23). Re-sending the same request with same version either succeeds (first time) or returns 409 (already applied). | Repeat request test with same payload and version. |

**Pass criterion**: Terminate any single task during active load; zero user-visible errors (requests retry to surviving task within ALB timeout). No request depends on which task serves it.

**Fail criterion**: Task termination causes user-visible errors beyond the in-flight requests on that specific task (drain period handles these).

### 2.2 Cache Coherence

| Cache | Coherence Model | Acceptable Staleness |
|---|---|---|
| JWKS keys (in-process) | Cache-aside with TTL refresh | 1 hour (keys rotate with overlap) |
| User handle (in-process LRU) | TTL + event-driven invalidation | 5s after handle-change event delivery |
| Portfolio count (in-process) | TTL only | 60s (soft limit; race condition creates at most 1 extra portfolio, correctable) |

**Pass criterion**: With 2+ tasks running, all caches converge within their stated staleness window. No cross-task cache coordination required.

**Fail criterion**: Stale cache causes incorrect behavior (e.g., wrong handle in published URL for > 60s after event delivery).

### 2.3 Connection Pool Scaling

| Tasks Running | Total DB Connections | Per-Task Pool | RDS Budget |
|---|---|---|---|
| 2 (minimum) | 20 | 10 | Within shared RDS max_connections allocation |
| 4 (scaled) | 40 | 10 | Within budget; verify with other modules |
| 6 (maximum) | 60 | 10 | Near budget ceiling; monitor overall RDS utilization |

**Pass criterion**: At maximum scale (6 tasks), total connection count stays within RDS `max_connections` allocation for the portfolio module (provisioned as percentage of total).

**Fail criterion**: Connection limit exceeded at any scale level, causing `too many connections` errors.

---

## 3. Data Partitioning Approach

### 3.1 Current Scale (No Partitioning Required)

Portfolio data volume projections at NFR-PERF-001 scale (100 sessions) and NFR-PERF-004 expansion (500 sessions):

| Table | Estimated Rows (100 sessions) | Estimated Rows (500 sessions) | Index Size Estimate | Partitioning Need |
|---|---|---|---|---|
| `portfolio.portfolios` | 2,000 | 10,000 | < 5 MB | None; single table with indexes is sufficient |
| `portfolio.portfolio_assets` | 20,000 | 100,000 | < 50 MB | None; partial indexes keep scans efficient |
| `portfolio.published_portfolio_views` | 500 | 2,500 | < 2 MB | None; PK lookup only |
| `portfolio.generated_drafts` | 50 (TTL reaps) | 200 (TTL reaps) | < 1 MB | None; expired rows continuously cleaned |

**Decision**: No table partitioning at current scale. The partial indexes (`WHERE status = 'PUBLISHED'`, `WHERE upload_status = 'PENDING'`) already provide partition-like scan efficiency.

### 3.2 Future Scale Triggers (Document Only per NFR-PERF-004)

| Trigger | Threshold | Recommended Action |
|---|---|---|
| `portfolio.portfolios` row count | > 100,000 | Evaluate range partitioning by `created_at` (cold/hot separation) |
| `portfolio.portfolio_assets` row count | > 1,000,000 | Evaluate hash partitioning by `portfolio_id` |
| Single-user portfolio count | > 100 (relaxed from INV-19) | If limit is raised, evaluate user-based sharding strategy |
| Public read query latency p95 | > 50ms at origin | Evaluate read replica for public queries |

**Pass criterion**: Document these triggers in the capacity model (NFR-PERF-004). No partitioning implementation required for current intent.

**Fail criterion**: Database query performance degrades below latency targets without documented mitigation path.

### 3.3 S3 Key Namespace Design

```
portfolio-assets/
  {userId}/
    {portfolioId}/
      {assetId}/{originalFilename}
```

**Scalability properties**:
- UUID prefix distributes across S3 partitions (no hot-prefix problem)
- Per-portfolio prefix enables efficient batch deletion on portfolio delete
- Per-user prefix enables ownership verification at infrastructure level

---

## 4. Queue-Based Decoupling

### 4.1 AI Generation Queue (SQS Standard)

| Aspect | Specification | Rationale |
|---|---|---|
| Queue type | Standard (not FIFO) | Generation order per user is not critical; FIFO adds latency and cost |
| Message format | JSON: `{ jobId, portfolioId, userId, sourceContent, sourceRevision, requestedSections }` | Self-contained; consumer does not need to query DB for generation input |
| Max message size | 256 KB | Portfolio content (all JSONB sections) fits within SQS limit |
| Visibility timeout | 300s | Generation processing may take 60-120s; 300s prevents premature redelivery |
| Dead letter queue | After 3 failed attempts | Isolate poison messages; alert on DLQ depth > 0 |
| Consumer concurrency | 1 message at a time per consumer instance | Bedrock concurrency limit; prevent throttling |
| Backpressure signal | DLQ depth > 5 OR message age > 600s | Trigger alert; consider pausing dispatch acceptance |

**Pass criterion**: Messages processed within visibility timeout. DLQ stays empty under normal operation. Message age in queue (time from send to first receive) stays below 30s at steady state.

**Fail criterion**: Messages expire without processing (retention exceeded). DLQ accumulates > 5 messages without alert. Queue depth grows unbounded.

### 4.2 S3 Cleanup Queue (SQS Standard)

| Aspect | Specification | Rationale |
|---|---|---|
| Trigger | Portfolio delete event emits cleanup message | Decouple delete response time from S3 batch delete |
| Message format | JSON: `{ userId, portfolioId, s3Prefix }` | Consumer lists and deletes all objects under prefix |
| Visibility timeout | 600s | Large portfolios may have many assets to delete |
| Max receive count | 5 | S3 operations are idempotent; aggressive retry |
| Consumer | Shared async worker or Lambda | Low-priority; can batch process |

**Pass criterion**: All S3 objects for deleted portfolios removed within 24 hours. Zero orphaned S3 objects after cleanup window.

**Fail criterion**: S3 objects persist beyond 48 hours after portfolio deletion.

### 4.3 Event-Driven Decoupling

| Event | Producer | Consumer (this unit) | Coupling Type |
|---|---|---|---|
| `UserHandleChanged` | Identity service (UoW-03) | Portfolio module updates all user's portfolio handles | Async (SNS/SQS or internal event bus) |
| `GenerationJobCompleted` | Job worker (SQS consumer) | Portfolio module applies result or marks conflict | Callback within same process boundary |
| `PortfolioDeleted` | Portfolio module | S3 cleanup worker | Async (event/queue) |
| `PortfolioPublished` / `PortfolioUnpublished` | Portfolio module | CDN invalidation handler | Fire-and-forget with retry |

---

## 5. Auto-Scaling Policies

### 5.1 ECS Service Auto-Scaling Policy

```yaml
# Pseudo-configuration (CDK implementation in infrastructure-design)
scaling:
  target:
    service: portfolio-publishing
    minCapacity: 2
    maxCapacity: 6

  policies:
    - name: cpu-tracking
      type: TargetTrackingScaling
      metric: ECSServiceAverageCPUUtilization
      targetValue: 60
      scaleInCooldown: 300
      scaleOutCooldown: 60

    - name: request-count-tracking
      type: TargetTrackingScaling
      metric: ALBRequestCountPerTarget
      targetValue: 200  # requests per minute per target
      scaleInCooldown: 300
      scaleOutCooldown: 60

    - name: emergency-scale-out
      type: StepScaling
      metric: ECSServiceAverageCPUUtilization
      steps:
        - lowerBound: 85
          adjustment: +2  # add 2 tasks immediately
      cooldown: 30
```

### 5.2 SQS Consumer Scaling

| Aspect | Specification |
|---|---|
| Consumer type | ECS task (same service, dedicated thread) or separate task |
| Scaling signal | `ApproximateNumberOfMessagesVisible` > 10 for 2 min |
| Scale-out action | Increase consumer concurrency (if separate task: +1 task) |
| Scale-in signal | Queue empty for 10 min |
| Max consumers | 3 (limited by Bedrock concurrent request quota) |

### 5.3 Database Scaling Path (NFR-PERF-004 Model)

| Current | 500-Session Trigger | Action |
|---|---|---|
| Single RDS instance (db.t4g.medium) | Connection count > 80% of max | Upgrade instance class OR add read replica for public queries |
| No read replica | Public read latency p95 > 50ms at origin | Add read replica; route `PublicPortfolioQuery` to replica |
| Single writer | Write throughput > 500 TPS on portfolio tables | Evaluate RDS Proxy for connection multiplexing |

**Pass criterion**: Capacity model documents each trigger threshold, remediation action, estimated cost delta, and lead time. No implementation required for NFR-PERF-001 (100 sessions).

**Fail criterion**: Service cannot sustain NFR-PERF-001 load (100 sessions) with 2-task minimum configuration.

---

## 6. Scalability Test Acceptance Matrix

| ID | Scenario | Target | Fail Threshold | Traces to |
|---|---|---|---|---|
| SCALE-PP-01 | Steady-state 100 sessions with 2 tasks | All latency targets met | Any PERF-PP target breached | NFR-PERF-001 |
| SCALE-PP-02 | Load ramp 0 to 200 sessions in 5 min | Auto-scale triggers within 2 min; no 5xx | Scale-out > 5 min or 5xx > 1% | NFR-PERF-001 |
| SCALE-PP-03 | Kill 1 of 2 tasks under load | Zero user-visible errors after drain | Any error outside drain window | NFR-REL-001 |
| SCALE-PP-04 | 50 concurrent AI generation dispatches | Queue depth handled; no message loss | DLQ depth > 0 or messages lost | NFR-PERF-005 |
| SCALE-PP-05 | Connection pool at 6 tasks (60 total connections) | No RDS connection errors | Any `too many connections` error | NFR-PERF-004 |
| SCALE-PP-06 | Scale-in after load drops | Tasks reduce to 2 within 10 min | Tasks stay at max beyond 15 min | Cost efficiency |

---

## Review

**Verdict**: READY
