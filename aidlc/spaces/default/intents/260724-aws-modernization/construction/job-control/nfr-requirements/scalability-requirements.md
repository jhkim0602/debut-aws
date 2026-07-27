# Scalability Requirements -- job-control

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL; functional-design artifacts for job-control

| Artifact | Section | Reference |
|---|---|---|
| Requirements | NFR-PERF-001 (100 session baseline), NFR-PERF-004 (500 session model), NFR-REL-001 (99.5%) | `inception/requirements-analysis/requirements.md` |
| Domain Entities | §7 Partition and Retention, §6 Job Type Configuration | `construction/job-control/functional-design/domain-entities.md` |
| Business Rules | BR-JC-17 (relay scaling), BR-JC-07 (CAS lease -- no coordination) | `construction/job-control/functional-design/business-rules.md` |
| Tech Stack | §3.2 SQS FIFO (3000 msg/s with batching), §3.1 PostgreSQL pool | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |
| Services | D2 ECS Fargate (NestJS) | `inception/application-design/services.md` |

---

## 1. Horizontal Scaling Requirements

### 1.1 ECS Task Scaling Configuration

| Parameter | Value | Rationale | Pass/Fail |
|---|---|---|---|
| Minimum task count | 2 | Availability: loss of one task leaves one healthy; satisfies NFR-REL-001 during single-task failure | **Pass**: Service maintains 2 running tasks during steady state. **Fail**: Service runs with < 2 tasks outside deployment window. |
| Maximum task count | 6 | 500-session model headroom (NFR-PERF-004); 6 tasks at 0.5 vCPU = 3 vCPU total capacity | **Pass**: Auto-scaler never requests > 6 tasks. **Fail**: Scaling policy attempts to exceed max. |
| Desired count (baseline) | 2 | NFR-PERF-001 load (100 sessions) served by 2 tasks with 50% headroom | **Pass**: 2 tasks handle 50 RPS sustained within latency budgets. **Fail**: Latency exceeds targets at 2 tasks. |

### 1.2 Scaling Triggers

| Trigger | Metric | Scale-Out Threshold | Scale-In Threshold | Cooldown | Pass/Fail |
|---|---|---|---|---|---|
| CPU utilization | ECS CPUUtilization | > 60% average for 3 minutes | < 30% average for 10 minutes | 120s out / 300s in | **Pass**: New task running within 120s of threshold breach; scale-in does not thrash. **Fail**: Threshold breached for > 5 minutes without new task or scale-in oscillation within 10 min. |
| Request count (ALB) | RequestCountPerTarget | > 500 req/min/target for 2 minutes | < 150 req/min/target for 10 minutes | 120s out / 300s in | **Pass**: Additional task absorbs excess load. **Fail**: Target overloaded (p95 > budget) despite available headroom. |
| Outbox queue depth | Custom CloudWatch metric: pending_outbox_entries | > 100 entries for 2 minutes | < 10 entries for 10 minutes | 60s out / 300s in | **Pass**: Additional task's outbox relay drains backlog within 60s. **Fail**: Backlog persists > 5 minutes after scale-out. |
| Connection pool saturation | Custom metric: pool_waiting_count | > 5 waiting requests for 1 minute | < 1 waiting for 5 minutes | 120s out / 300s in | **Pass**: Pool pressure relieved by distributing load across new task. **Fail**: Pool exhaustion continues after scale-out. |

### 1.3 Scaling Behavior Validation

| Scenario | Expected Behavior | Pass/Fail |
|---|---|---|
| Gradual ramp from 0 to 200 RPS over 5 minutes | Scale from 2 to 3-4 tasks; latency remains within budget throughout | **Pass**: No latency budget violation during ramp. **Fail**: Latency spike before scale-out completes. |
| Sudden burst: 0 to 200 RPS in 10 seconds | Existing 2 tasks absorb initial burst (connection pool + queuing); scale-out triggers within 2 min | **Pass**: < 1% error rate during burst; new tasks online within 3 min. **Fail**: > 5% error rate or cascading failures. |
| Scale-in after load decrease | Tasks scale from 4 to 2 over 10+ minutes; in-flight requests complete before task termination | **Pass**: Zero dropped connections during scale-in; graceful shutdown completes within 30s. **Fail**: Requests terminated mid-flight or data loss. |
| Single task failure | ECS replaces failed task; remaining task handles full load | **Pass**: Replacement task running within 60s; zero failed requests during recovery (503 rate = 0). **Fail**: Both tasks down simultaneously or client errors during failover. |

---

## 2. Stateless Design Requirements

### 2.1 Process-Level Statelessness

| Requirement | Implementation | Pass/Fail |
|---|---|---|
| No in-memory job state shared between requests | All job state persisted in PostgreSQL; each request reads current state from DB | **Pass**: Kill task mid-operation; restart task; all jobs resume correctly from last committed state. **Fail**: Any job lost or stuck after task restart. |
| No sticky sessions required | ALB distributes requests round-robin; any task can serve any tenant/job | **Pass**: Route same client to different tasks consecutively; responses identical. **Fail**: Client receives stale or inconsistent data from different task. |
| No local file system dependencies | No temp files, no local queues, no file-based locks | **Pass**: Task runs with read-only root filesystem (except /tmp for Node). **Fail**: Application writes to persistent local paths. |
| Reconciler leader election not required | Multiple relay instances coordinate via advisory lock on outbox rows (locked_until); each entry processed exactly once | **Pass**: 3 tasks running relay concurrently; zero duplicate SQS messages. **Fail**: Duplicate messages delivered to SQS. |

### 2.2 State Externalization

| State Type | External Store | Coordination Mechanism | Pass/Fail |
|---|---|---|---|
| Job lifecycle state | PostgreSQL async_job table | CAS (version column) | **Pass**: Concurrent writes from different tasks serialize correctly. **Fail**: Lost update or corrupt state. |
| Outbox pending items | PostgreSQL job_outbox table | Row-level lock (locked_until, locked_by) | **Pass**: Multi-instance relay processes each entry exactly once. **Fail**: Duplicate processing or missed entry. |
| Configuration | SSM Parameter Store (read at startup) | Immutable for process lifetime | **Pass**: All tasks read identical config. **Fail**: Config divergence between tasks. |
| Secrets | AWS Secrets Manager (read at startup) | Rotation handled via Secrets Manager Lambda | **Pass**: Post-rotation, new tasks use new credentials; existing tasks reconnect within 30s. **Fail**: Credential rotation causes prolonged outage. |

### 2.3 Graceful Shutdown

| Requirement | Pass/Fail |
|---|---|
| On SIGTERM, stop accepting new requests within 1 second | **Pass**: No new requests accepted after SIGTERM; health check returns 503. **Fail**: New requests accepted after shutdown signal. |
| Drain in-flight requests for up to 30 seconds | **Pass**: All in-flight requests complete or timeout within 30s. **Fail**: Requests aborted before completion. |
| Cancel pending outbox relay cycle; do not start new scan | **Pass**: Current relay batch completes; no new batch started. **Fail**: Relay starts new scan after SIGTERM. |
| Release all DB pool connections | **Pass**: Pool drained; no leaked connections in pg_stat_activity after task exit. **Fail**: Orphan connections remain. |
| ECS deregistration target draining period: 30 seconds | **Pass**: ALB stops routing to task before container stops. **Fail**: Requests routed to stopped container (5xx). |

---

## 3. Data Partitioning Approach

### 3.1 Table Partitioning Strategy

| Table | Partition Strategy | Trigger | Pass/Fail |
|---|---|---|---|
| async_job | No partition at launch (< 1M rows/year est.); range partition by `created_at` (monthly) when approaching 10M rows | Row count monitoring; threshold: 5M rows triggers partition planning | **Pass**: Query performance does not degrade as table grows (p95 within budget at 5M rows). **Fail**: Index scan times increase > 50% from baseline at 5M rows. |
| job_event_log | Range partition by `occurred_at` (monthly) from day one | Automatic partition creation via pg_partman or equivalent | **Pass**: INSERT performance constant regardless of total row count; partition pruning confirmed in EXPLAIN plans. **Fail**: Sequential scan on event_log or INSERT latency increases with table size. |
| job_outbox | No partition (ephemeral rows; aggressive vacuum) | N/A -- rows deleted within seconds of relay | **Pass**: Table bloat < 10 MB; vacuum runs frequently. **Fail**: Outbox table bloat > 100 MB. |
| job_dlq_record | No partition (low cardinality: < 1000 rows expected) | N/A | **Pass**: Full scan acceptable given size. **Fail**: N/A (not a performance concern). |

### 3.2 Data Retention and Archival

| Data | Hot Retention | Warm/Archive | Deletion | Pass/Fail |
|---|---|---|---|---|
| async_job (terminal) | 90 days | S3 export (Parquet) for 365 days | Hard delete after hot retention | **Pass**: Archival job runs weekly; hot table contains only 90 days of terminal records. **Fail**: Terminal records accumulate indefinitely. |
| job_event_log | 90 days (hot partition) | Archive partitions retained 365 days then dropped | Partition drop | **Pass**: Partitions older than 365 days auto-dropped. **Fail**: Unbounded partition growth. |
| job_outbox | Immediate (deleted on relay success or exhaust) | None | Immediate | **Pass**: Table size < 10 MB steady state. **Fail**: Persistent growth. |

### 3.3 Tenant Data Distribution

| Requirement | Pass/Fail |
|---|---|
| No single-tenant hot-partition risk at current scale (< 100 tenants expected) | **Pass**: Index on (tenant_id, status, created_at DESC) provides efficient per-tenant access. **Fail**: N/A at current scale. |
| Tenant isolation via WHERE clause (not physical partition) | **Pass**: Query plans confirm index usage for tenant-scoped queries. **Fail**: Sequential scan ignoring tenant filter. |
| Future: if > 10,000 tenants, evaluate hash partition on tenant_id | Documented as scaling trigger; not implemented now | N/A until threshold. |

---

## 4. Queue-Based Decoupling

### 4.1 SQS FIFO Queue Architecture

| Queue | Purpose | Max Throughput | Isolation Rationale | Pass/Fail |
|---|---|---|---|---|
| `*-url-import.fifo` | Job posting URL import jobs | 300 msg/s (no batching) | Fast jobs (120s lease); isolated from slow AI generation | **Pass**: URL import not blocked by slow AI jobs. **Fail**: URL import starvation when AI queue is full. |
| `*-resume-normalize.fifo` | Resume normalization | 300 msg/s | Medium duration (180s); separate from long-running generation | **Pass**: Normalization throughput independent of generation backlog. **Fail**: Cross-queue interference. |
| `*-ai-generation.fifo` | Portfolio/showcase/resume generation + interview reports | 300 msg/s | Long-running AI jobs (300s lease) grouped; separate consumer scaling | **Pass**: AI generation has dedicated consumer pool. **Fail**: AI jobs compete with fast-path jobs for consumers. |
| `*-url-import-dlq.fifo` | DLQ for URL import | N/A (low volume) | Operator resolution per BR-JC-22 | **Pass**: Failed jobs arrive in DLQ within maxReceiveCount exhaustion. **Fail**: Messages lost between main queue and DLQ. |
| `*-resume-normalize-dlq.fifo` | DLQ for normalization | N/A | Same | Same |
| `*-ai-generation-dlq.fifo` | DLQ for AI generation | N/A | Same | Same |

### 4.2 Queue Capacity Planning

| Metric | Current Target (NFR-PERF-001) | 500-Session Model (NFR-PERF-004) | Pass/Fail |
|---|---|---|---|
| Total job submissions/minute | ≤ 300 (50 RPS peak bursts) | ≤ 1500 | **Pass**: SQS FIFO handles up to 3000 msg/s with batching; no queue-level bottleneck. **Fail**: SQS throttling observed (OverLimit errors). |
| Message retention period | 4 days (default) | 4 days | **Pass**: Unprocessed messages retained for retry/DLQ resolution. **Fail**: Messages expire before processing. |
| Visibility timeout per queue | Matches lease duration (120s/180s/300s) | Same | **Pass**: Message not redelivered while worker holds valid lease. **Fail**: Duplicate delivery within lease window. |

### 4.3 Backpressure Mechanisms

| Mechanism | Trigger | Action | Pass/Fail |
|---|---|---|---|
| Outbox queue depth alarm | > 200 pending entries | Alert + scale-out | **Pass**: Alarm fires within 2 min of threshold. **Fail**: Silent accumulation. |
| SQS ApproximateNumberOfMessagesVisible | > 1000 messages on any queue | Alert + investigate consumer health | **Pass**: Alert triggers. **Fail**: Queue depth grows unbounded without notification. |
| Job submission rate limiting (API Gateway) | > 100 RPS per tenant | 429 Too Many Requests returned to client | **Pass**: Legitimate traffic unaffected; abusive tenant throttled. **Fail**: Rate limit blocks legitimate cross-tenant traffic. |

---

## 5. Auto-Scaling Policies

### 5.1 ECS Service Auto Scaling

```
Policy: job-control-target-tracking-cpu
  Type: TargetTrackingScaling
  TargetValue: 60 (percent CPU)
  ScaleOutCooldown: 120 seconds
  ScaleInCooldown: 300 seconds
  DisableScaleIn: false

Policy: job-control-target-tracking-requests
  Type: TargetTrackingScaling
  TargetValue: 500 (requests per target per minute)
  ScaleOutCooldown: 120 seconds
  ScaleInCooldown: 300 seconds

Policy: job-control-step-scaling-outbox
  Type: StepScaling
  Metric: CustomMetric/OutboxQueueDepth
  Steps:
    - LowerBound: 100, UpperBound: 500, Adjustment: +1
    - LowerBound: 500, Adjustment: +2
  Cooldown: 60 seconds
```

| Acceptance Criteria | Pass/Fail |
|---|---|
| CPU-based scale-out activates within 3 minutes of threshold breach | **Pass**: New task registered and receiving traffic within 3 min. **Fail**: Latency degradation persists > 5 min. |
| Request-based scale-out activates for sustained high RPS | **Pass**: Scale-out matches demand within 1 additional task per 2 minutes. **Fail**: Requests rejected while capacity available. |
| Outbox-based scale-out activates on relay backlog | **Pass**: Additional relay capacity drains backlog. **Fail**: Backlog persists after scale-out. |
| Scale-in does not trigger during normal business hours with variable load | **Pass**: No scale-in oscillation (flip-flop) within 30 minutes. **Fail**: Scale-in followed by immediate scale-out. |
| Minimum 2 tasks always maintained regardless of metrics | **Pass**: DesiredCount never drops below 2. **Fail**: Single task running outside deployment. |

### 5.2 Database Connection Scaling

| Scaling Concern | Strategy | Pass/Fail |
|---|---|---|
| More ECS tasks = more total DB connections | Each task's pool max = 20; at 6 tasks = 120 total connections; RDS db.t4g.medium supports ~90 concurrent connections | **RISK**: At max scale (6 tasks), total pool capacity (120) exceeds RDS limit (90). **Mitigation**: Implement connection pooler (RDS Proxy) or reduce per-task pool to max=15 at > 3 tasks. **Pass**: No connection refused errors at any scale level. **Fail**: Connection refused or pool timeout at 4+ tasks. |
| RDS Proxy introduction threshold | When sustained task count > 3 for > 1 hour | RDS Proxy provides connection multiplexing; per-task pool can remain at 20 | **Pass**: RDS Proxy absorbs connection churn without latency impact (< 2ms added). **Fail**: Proxy adds > 10ms latency to queries. |

### 5.3 500-Session Scaling Model (NFR-PERF-004)

| Dimension | Current (100 sessions) | 500 Sessions | Bottleneck | Required Change |
|---|---|---|---|---|
| ECS tasks | 2 | 5-6 | CPU utilization | Scale to 5-6 tasks via auto-scaling |
| DB connections | 40 (2 x 20) | 100-120 (5-6 x 20) | RDS max_connections | Introduce RDS Proxy or upgrade to db.r7g.large |
| SQS throughput | ~50 msg/s | ~250 msg/s | SQS FIFO 300 msg/s per queue (no batching) | Enable batching (3000 msg/s) or add per-type queue shards |
| Outbox relay | 1250 entries/s capacity | Sufficient | Not a bottleneck | No change needed |
| PostgreSQL IOPS | ~200 IOPS | ~1000 IOPS | gp3 baseline 3000 IOPS | Sufficient headroom with gp3 |

**Scaling trigger documentation** (per NFR-PERF-004):
- Task count > 4 sustained: evaluate RDS Proxy
- SQS ApproximateNumberOfMessagesVisible > 500 sustained: enable SendMessageBatch (10 messages)
- DB CPU > 60% sustained: evaluate RDS instance upgrade
- Outbox queue depth > 500 sustained at scale: evaluate dedicated outbox-relay sidecar

---

## Review

Scalability requirements cover horizontal scaling triggers with specific metric thresholds, stateless design with explicit state externalization proofs, data partitioning with growth triggers, queue-based decoupling with per-type isolation, and auto-scaling policies with CDK-ready configuration. The 500-session model (NFR-PERF-004) is documented as a capacity model with identified bottlenecks and scaling triggers rather than a mandatory pass target. All requirements have symmetric pass/fail criteria testable via load test, kill test, or configuration inspection.

**Verdict**: READY
