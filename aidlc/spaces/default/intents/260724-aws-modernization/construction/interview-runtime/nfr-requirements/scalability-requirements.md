# Scalability Requirements — interview-runtime

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT; functional-design artifacts for interview-runtime (domain-entities.md, business-rules.md); tech-stack-decisions.md

| Artifact | Relevant Sections |
|---|---|
| requirements.md | NFR-PERF-001 (10 concurrent AI sessions load test), NFR-PERF-004 (500-session capacity model) |
| requirements.md | NFR-REL-001 (99.5% availability), NFR-REL-005 (interview progress preserved) |
| requirements.md | NFR-MNT-004 (contract adapters), NFR-MNT-006 (no circular dependencies) |
| business-rules.md | BR-IR-08 (session lease CAS), BR-IR-12 (OCC version), BR-IR-14 (backpressure) |
| domain-entities.md | Partitioned tables (nonce_log, connection_events), session state machine |
| tech-stack-decisions.md | ECS Fargate min=2/max=10, ALB sticky sessions, asyncpg pool 5-20, RDS db.t4g.medium |

---

## 1. Horizontal Scaling Requirements

### 1.1 ECS Service Auto-Scaling Policies

| Policy | Metric | Target | Scale-Out Trigger | Scale-In Trigger | Cooldown |
|---|---|---|---|---|---|
| Primary: Connection density | `interview_runtime.active_sessions` per task | 25 sessions/task | > 25 for 2 consecutive minutes | < 10 for 10 consecutive minutes | Out: 60s, In: 300s |
| Secondary: CPU utilization | ECS CPUUtilization | 60% | > 60% for 3 consecutive minutes | < 30% for 10 consecutive minutes | Out: 60s, In: 300s |
| Tertiary: Memory utilization | ECS MemoryUtilization | 70% | > 70% for 3 consecutive minutes | < 40% for 10 consecutive minutes | Out: 60s, In: 300s |

| Parameter | Value | Rationale |
|---|---|---|
| Minimum tasks | 2 | High availability — survive single task failure (NFR-REL-001: 99.5%) |
| Maximum tasks | 10 | Design capacity 50 sessions / 25 per task = 2 needed; 10 provides 5x burst headroom |
| Desired tasks (steady state) | 2 | Normal load is well below 10 concurrent sessions |
| Scale-out step | +1 task | Gradual scaling prevents over-provisioning |
| Scale-in step | -1 task | Gradual scale-in with long cooldown protects active sessions |
| Scale-in protection | Tasks with active WebSocket connections are not terminated until connections drain | Deregistration delay: 120s (matches reconnect window BR-IR-21) |

**Acceptance Criteria**:
- PASS: Auto-scaling adds a task within 3 minutes of sustained > 25 sessions/task. New task registers with ALB and accepts new connections within 60 seconds of launch. Scale-in does not terminate tasks with active sessions.
- FAIL: Scale-out takes > 5 minutes, OR new task takes > 90 seconds to become healthy, OR scale-in drops active WebSocket connections.

### 1.2 Scaling Limits and Bottleneck Analysis (upstream: NFR-PERF-004)

| Component | Limit at 10 tasks (max) | Bottleneck at 500 sessions | Mitigation for 500 sessions |
|---|---|---|---|
| ECS tasks | 10 tasks x 25 sessions = 250 sessions | Insufficient — need 20 tasks | Raise max to 25; request Fargate quota increase |
| RDS connections | 100 (db.t4g.medium) | 20 tasks x 20 pool = 400 needed | Upgrade to db.t4g.large (200 conn) + RDS Proxy (pooling) |
| RDS IOPS | 3000 baseline gp3 | ~2000 IOPS at 500 sessions (estimated) | Provision 5000 IOPS on gp3 |
| ALB connections | 100,000 concurrent (AWS limit) | 500 WebSocket + HTTP = well within | No change needed |
| Bedrock concurrency | Default quota varies | 500 sessions x 1 plan + 1 eval/turn | Request provisioned throughput for Haiku model |
| Transcribe Streaming | 25 concurrent streams (default) | 500 concurrent possible | Request quota increase to 100 |
| S3 PUT rate | 3500 PUT/s per prefix | 500 x 10 fps = 5000 PUT/s | Partition key pattern already distributes across prefixes |
| NAT Gateway | 55,000 concurrent connections | ~2000 (AWS API calls) | Well within; no change |

**Acceptance Criteria (upstream: NFR-PERF-004)**:
- PASS: Capacity model document records explicit bottleneck, required quota/instance changes, estimated cost delta, and the RPS/session threshold at which re-testing is required for the 500-session scenario.
- FAIL: Capacity model is absent or does not identify the top-3 bottlenecks with quantified mitigation costs.

---

## 2. Stateless Design Requirements

### 2.1 Task-Level Statelessness

| Requirement | Enforcement | Rationale |
|---|---|---|
| No session state persisted in task memory beyond the active WebSocket connection lifetime | Session state is always written to PostgreSQL before any state transition is acknowledged | If a task is terminated, another task can resume the session from its DB state + LangGraph checkpoint |
| No shared filesystem between tasks | ECS Fargate tasks have isolated ephemeral storage; no EFS mount | Eliminates shared-state coupling |
| No task-affinity requirement for HTTP requests | ALB distributes HTTP requests round-robin; any task can serve any authenticated request | Session ownership is validated via DB, not task-local state |
| WebSocket affinity is connection-level only | ALB uses connection-level stickiness (not cookie); reconnections route to any available task | Reconnect flow: new ticket -> new WS upgrade -> new task -> session resume from checkpoint |

**Acceptance Criteria**:
- PASS: A session survives task termination — after the 120s reconnect window (BR-IR-21), the user can reconnect to a different task and resume from the last checkpoint with no data loss (completed turns preserved).
- FAIL: Task termination causes unrecoverable session loss for a session that was in PAUSED or ACTIVE status with completed turns.

### 2.2 In-Memory State Scope

| In-Memory Item | Scope | Loss Impact | Recovery |
|---|---|---|---|
| Active WebSocket connection object | Single task, single connection | Connection drops; client reconnects | New ticket + new connection to any task |
| Audio frame rate counter | Single task, single connection | Counter resets; backpressure resets | No harm — fresh counter on new connection |
| Heartbeat timer | Single task, single connection | Lease expires naturally after 30s | Client reconnects; acquires new lease |
| JWKS cache | Single task | Next request re-fetches JWKS | 1 additional HTTP call to Cognito |
| Signing key cache | Single task | Next ticket issuance fetches from Secrets Manager | 1 additional Secrets Manager call |

**Acceptance Criteria**:
- PASS: All in-memory state is per-connection or per-task and reconstructible from durable stores (PostgreSQL, Secrets Manager, Cognito JWKS). No cross-task state coordination exists.
- FAIL: Any in-memory state requires cross-task synchronization or causes data inconsistency when lost.

---

## 3. Data Partitioning Approach

### 3.1 PostgreSQL Table Partitioning

| Table | Partition Strategy | Partition Key | Granularity | Retention |
|---|---|---|---|---|
| interview_nonce_log | RANGE by `consumed_at` | consumed_at (TIMESTAMPTZ) | Daily | 48 hours (drop old partitions) |
| interview_connection_events | RANGE by `occurred_at` | occurred_at (TIMESTAMPTZ) | Weekly | 90 days (drop old partitions) |
| interview_sessions | NOT partitioned | — | — | Indefinite (low volume: ~50/day max) |
| interview_turns | NOT partitioned | — | — | Indefinite (low volume: ~500/day max) |
| interview_tickets | NOT partitioned | — | — | 24h TTL cleanup (DELETE, not partition drop) |
| interview_audio_chunks | NOT partitioned | — | — | Indefinite DB rows; S3 lifecycle handles binary |

**Partition Management (pg_cron)**:

| Job | Schedule | Action |
|---|---|---|
| Create tomorrow's nonce_log partition | Daily 23:00 UTC | `CREATE TABLE interview_nonce_log_YYYYMMDD PARTITION OF ...` |
| Drop 48h-old nonce_log partitions | Daily 01:00 UTC | `DROP TABLE interview_nonce_log_YYYYMMDD` for partitions > 48h old |
| Create next week's connection_events partition | Weekly Sunday 23:00 UTC | `CREATE TABLE interview_connection_events_YYYYWW PARTITION OF ...` |
| Drop 90-day-old connection_events partitions | Weekly Monday 01:00 UTC | `DROP TABLE` for partitions > 90 days old |

**Acceptance Criteria**:
- PASS: Partition creation runs before the partition is needed (no INSERT failures). Partition drops execute without locking active partitions. Nonce replay detection works correctly across partition boundaries.
- FAIL: INSERT to nonce_log fails because the target partition does not exist, OR partition drop blocks concurrent writes for > 1 second.

### 3.2 S3 Key Distribution

| Pattern | Example | Distribution Benefit |
|---|---|---|
| `interviews/{session_id}/turns/{turn_id}/{chunk_id}.webm` | `interviews/a1b2c3d4-.../turns/e5f6.../chunk-001.webm` | UUID-prefixed keys distribute evenly across S3 partitions (>3500 PUT/s per prefix) |

**Acceptance Criteria**:
- PASS: S3 PUT throttling (503 SlowDown) does not occur under design capacity (500 PUT/s at 50 sessions x 10 fps).
- FAIL: S3 returns 503 SlowDown responses under normal load.

---

## 4. Queue-Based Decoupling

### 4.1 Design Decision: No SQS in D3

Per BR-IR-25, D3 must NOT publish directly to SQS. The report job submission goes through D2's HTTP API. Therefore, D3 does not use any message queue for its internal processing.

### 4.2 Internal Async Decoupling (In-Process)

| Decoupling Point | Mechanism | Buffer Size | Overflow Policy |
|---|---|---|---|
| Audio chunk -> S3 upload | asyncio.Queue per connection | 5 chunks (5 MiB max) | Block audio frame acceptance until queue drains (backpressure) |
| STT result -> evaluation trigger | Direct async callback | N/A (event-driven) | Single evaluation per turn; no queue needed |
| Evaluation result -> TTS trigger | Direct async callback | N/A (event-driven) | Single TTS per turn; no queue needed |
| Abandon timer sweep | asyncio periodic task | N/A (sweep all PAUSED sessions) | Next sweep cycle handles missed sessions |

**Acceptance Criteria**:
- PASS: In-process decoupling prevents audio frame processing from blocking on slow S3 uploads. Queue depth metric is observable via CloudWatch.
- FAIL: A slow S3 upload blocks WebSocket frame processing for other operations on the same connection.

### 4.3 Future Queue Considerations (500-Session Scale)

| Scenario | Queue Solution | When to Adopt |
|---|---|---|
| Evaluation backlog during Bedrock throttling | SQS FIFO queue between D3 and a separate evaluation worker | When Bedrock throttling occurs > 5% of evaluations |
| TTS generation backlog | SQS standard queue with TTS worker fleet | When Polly latency p95 > 5s sustained |
| Audio processing at > 5000 chunks/s | Kinesis Data Streams for ordered chunk processing | When S3 PUT rate approaches 3500/prefix/s |

**Acceptance Criteria**:
- PASS: Capacity model documents the specific thresholds (metrics + values) that trigger adoption of external queues for the 500-session scenario.
- FAIL: Queue adoption thresholds are not quantified in the capacity model.

---

## 5. Auto-Scaling Policies (Detailed)

### 5.1 ECS Service Scaling

```
Scaling Policy: Target Tracking
  Primary Metric: interview_runtime.active_sessions (custom metric per task)
  Target Value: 25
  Scale-Out Cooldown: 60 seconds
  Scale-In Cooldown: 300 seconds
  Disable Scale-In: false (but protected by deregistration delay)

Scaling Policy: Step Scaling (secondary, CPU-based)
  Metric: ECS CPUUtilization
  Steps:
    60-75%: +1 task
    75-90%: +2 tasks
    >90%: +3 tasks (emergency)
  Scale-In:
    <30% for 10 min: -1 task
```

### 5.2 RDS Scaling (Vertical — Manual with Planned Path)

| Current | Trigger for Upgrade | Target |
|---|---|---|
| db.t4g.medium (2 vCPU, 4 GB, 100 conn) | Connection count > 80% sustained OR CPU > 70% for 30 min | db.t4g.large (2 vCPU, 8 GB, 200 conn) |
| gp3 50 GB, 3000 IOPS | IOPS usage > 80% sustained for 1 hour | gp3 100 GB, 5000 provisioned IOPS |

**Acceptance Criteria**:
- PASS: RDS scaling triggers are documented with CloudWatch alarms. Upgrade procedure is tested (< 30 minutes downtime, within RTO budget of 4 hours per NFR-REL-002).
- FAIL: RDS scaling trigger is undefined, OR upgrade procedure is untested.

### 5.3 Connection Draining on Scale-In

| Parameter | Value | Rationale |
|---|---|---|
| ALB deregistration delay | 120 seconds | Matches BR-IR-21 reconnect window; active sessions PAUSE and can reconnect to new task |
| ECS stop timeout | 150 seconds | 120s drain + 30s for graceful shutdown |
| Graceful shutdown behavior | Stop accepting new connections; wait for active sessions to disconnect or PAUSE; flush pending S3 uploads; close DB connections | No data loss during scale-in |

**Acceptance Criteria**:
- PASS: Scale-in event causes zero data loss. Active sessions transition to PAUSED. Users successfully reconnect to a different task within the 120s window.
- FAIL: Scale-in causes abrupt connection termination without PAUSED transition, OR users cannot reconnect within the window.

---

## 6. Capacity Planning Thresholds

### 6.1 Scaling Decision Matrix

| Current Load | Action Required | Lead Time |
|---|---|---|
| 0-10 concurrent sessions | Normal operation (2 tasks) | None |
| 10-25 concurrent sessions | Monitor; auto-scale to 2-3 tasks | Automatic (60s cooldown) |
| 25-50 concurrent sessions | Auto-scale to 3-5 tasks; review RDS metrics | Automatic + 1-day review |
| 50-100 concurrent sessions | Manual: evaluate RDS upgrade, Bedrock quotas | 1 week planning |
| 100-250 concurrent sessions | Manual: RDS upgrade + RDS Proxy, quota increases, task max raise | 2 weeks planning |
| 250-500 concurrent sessions | Major: all mitigations from §1.2, load test validation | 4 weeks planning + testing |

**Acceptance Criteria**:
- PASS: Capacity decision matrix is published and reviewed. CloudWatch dashboard shows current position in the matrix. Alarms fire at each threshold transition.
- FAIL: Team is unaware of capacity position, OR alarms do not exist for threshold transitions.

---

## Review

Scalability requirements trace to NFR-PERF-001 (10 concurrent sessions as test target), NFR-PERF-004 (500-session capacity model), and NFR-REL-001 (99.5% availability requiring multi-task redundancy). Horizontal scaling uses ECS auto-scaling with connection-density as the primary metric, matching the WebSocket-heavy workload. Stateless design ensures task-level independence with PostgreSQL + LangGraph checkpoint as the durable state layer, enabling seamless reconnection across tasks (BR-IR-21, BR-IR-24). Data partitioning is applied to high-volume, time-bounded tables (nonce_log, connection_events) per domain-entities.md design. Queue-based decoupling respects BR-IR-25 (no SQS in D3) while providing in-process async buffering for the audio pipeline. The 500-session capacity model identifies quantified bottlenecks per NFR-PERF-004.

**Verdict**: READY
