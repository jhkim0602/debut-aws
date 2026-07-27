# Scalability Requirements — ai-jobs (U5)

## Upstream Coverage

Consumes: requirements.md §NFR-PERF-001, §NFR-PERF-004, §NFR-REL-001; tech-stack-decisions.md §4.1 (ECS Fargate auto-scaling); business-rules.md BR-AJ-07 (idempotency); domain-entities.md §7 (WorkerConfig)

---

## 1. Horizontal Scaling Requirements

### 1.1 ECS Service Auto-Scaling Policy

| Parameter | Value | Justification |
|---|---|---|
| Minimum tasks | 2 | Availability: survive single-task failure without message loss |
| Maximum tasks | 10 | Cost-bounded; reviewed at capacity planning per NFR-PERF-004 |
| Desired tasks (steady state) | 2 | Sufficient for 100 jobs/min sustained throughput |
| Scaling metric (primary) | SQS `ApproximateNumberOfMessagesVisible` | Direct measure of work backlog |
| Scale-out threshold | > 50 messages visible for 2 consecutive 1-min periods | ~50 messages = 1-2 min backlog at 5 concurrency/task |
| Scale-in threshold | < 10 messages visible for 5 consecutive 1-min periods | Conservative to avoid thrashing |
| Scale-out cooldown | 60 seconds | Fast response to burst |
| Scale-in cooldown | 300 seconds | Avoid premature removal during intermittent load |
| Scale-out step | +2 tasks per evaluation | Rapid capacity addition |
| Scale-in step | -1 task per evaluation | Gradual capacity reduction |

### 1.2 Secondary Scaling Triggers

| Metric | Threshold | Action |
|---|---|---|
| `ApproximateAgeOfOldestMessage` > 120s | 2 consecutive periods | Scale-out +2 tasks (message aging = processing falling behind) |
| Average CPU utilization > 70% across tasks | 3 consecutive 1-min periods | Scale-out +1 task |
| Average memory utilization > 80% across tasks | 2 consecutive 1-min periods | Scale-out +1 task (potential document size spike) |

### 1.3 Scale-to-Zero Policy

ai-jobs does NOT scale to zero. Rationale:
- Minimum 2 tasks ensures SQS messages are consumed within visibility timeout.
- Zero-task state would cause message aging beyond deadline_at, triggering cascading JOB_DEADLINE_EXCEEDED failures.
- The 2-task minimum cost ($0.05/hour approximate) is acceptable for guaranteed availability.

**Acceptance Criteria**:
- Auto-scaling responds to a 200 jobs/min burst (2x sustained) within 3 minutes by adding capacity.
- After burst subsides, cluster scales back to minimum within 10 minutes.
- During scale-out, no existing task is disrupted (ECS rolling update with no in-flight message loss).
- No message exceeds `ApproximateAgeOfOldestMessage` of 120s during normal operation (non-burst).

---

## 2. Stateless Design Requirements

### 2.1 Process-Level Statelessness

| Requirement | Implementation | Verification |
|---|---|---|
| No in-process persistent state | All durable state in DynamoDB (checkpoints) or U2 (job state) | Task replacement loses zero committed work |
| No local filesystem state | Ephemeral storage used only for tmp during document extraction; cleared per-message | New task can serve any message from any time |
| No inter-task communication | Tasks are independent SQS consumers; no cluster membership protocol | Any task can be removed/replaced independently |
| No sticky sessions | SQS delivers to any available consumer; no message affinity | Load distributes evenly across tasks |
| Configuration immutable at boot | WorkerConfig loaded from environment variables at startup; no runtime config fetch | All tasks have identical configuration at same deployment version |

### 2.2 Stateless Invariants

| Invariant | Consequence of Violation |
|---|---|
| Task restart loses zero committed work | LangGraph checkpoint persists to DynamoDB after each graph step; U2 records terminal outcomes |
| Any task can process any message | No task-local routing or session affinity; SQS standard queue distributes freely |
| Scaling events require zero coordination | New task starts polling immediately; retiring task finishes in-flight then drains |
| Deployment produces identical tasks | Same container image, same config; no per-task state differentiation |

**Acceptance Criteria**:
- Kill any single ECS task during active processing: in-flight LangGraph jobs resume on another task from last checkpoint with zero data loss.
- Replace all tasks simultaneously (rolling deploy): cluster continues processing within 60s with zero permanent message loss.
- New task starts processing messages within 10 seconds of reaching RUNNING state.

---

## 3. Data Partitioning Approach

### 3.1 DynamoDB Partition Strategy (LangGraph Checkpoints)

| Aspect | Design | Justification |
|---|---|---|
| Partition key | `thread_id` = `{graph_name}:{job_id}` | Even distribution; UUID-based job_id prevents hot partitions |
| Sort key | `checkpoint_ns` | LangGraph internal namespace; typically single value per thread |
| Write pattern | Single writer per thread_id (lease exclusivity from U2) | No write contention; no conditional writes needed |
| Read pattern | Point reads on resume; Query for checkpoint listing | Efficient single-item access |
| Hot partition risk | Low — each job produces 1-10 checkpoints over its lifetime; UUID-based keys ensure even distribution | No throttling expected at 100 jobs/min |

### 3.2 SQS Message Distribution

| Aspect | Design | Justification |
|---|---|---|
| Queue type | Standard (not FIFO) | Order is irrelevant; each job is independent |
| Message routing | None — all tasks poll the same queue | SQS distributes across consumers automatically |
| Partitioning | Not needed — single queue handles all job types | 100 jobs/min is well within single-queue capacity (3000 msg/sec standard) |
| Job-type separation | Not partitioned by type — single queue, handler dispatch by `type` field | Simplicity; avoids managing multiple queues for 5 types |

### 3.3 S3 Object Key Strategy

| Bucket | Key Pattern | Distribution |
|---|---|---|
| Snapshots | `snapshots/{job_id}/{timestamp}.json` | UUID prefix ensures even S3 partition distribution |
| Reports | `reports/{job_type}/{job_id}/{timestamp}.json` | Job type prefix for organizational grouping; UUID ensures distribution within prefix |

### 3.4 No Sharding Required at Current Scale

At the target throughput of 100 jobs/min:
- DynamoDB on-demand handles this without pre-provisioning (auto-partitions at > 1000 WCU).
- SQS standard queue supports up to 120,000 in-flight messages and 3,000 ReceiveMessage calls/sec.
- S3 supports 5,500 GET and 3,500 PUT requests per second per prefix.

**Acceptance Criteria**:
- Zero DynamoDB throttling events during sustained 100 jobs/min load for 30 minutes.
- Zero SQS `OverLimit` errors during burst to 200 jobs/min.
- S3 request latency remains below 200ms P99 at sustained throughput.
- No hot partition alerts from DynamoDB contributor insights.

---

## 4. Queue-Based Decoupling

### 4.1 Primary Decoupling: SQS Between U2 and ai-jobs

| Aspect | Specification |
|---|---|
| Producer | U2 (job-control) submits job commands to `ai-jobs-queue` |
| Consumer | ai-jobs (this service) polls and processes |
| Coupling level | Temporal decoupling — U2 does not wait for ai-jobs to process |
| Schema contract | Envelope schema versioned (`schema_version: "1"`); forward-compatible evolution |
| Backpressure signal | Queue depth visible to both sides; U2 can throttle submission if needed |
| Failure isolation | ai-jobs failure does not crash U2; messages accumulate in queue |
| Recovery | ai-jobs restart resumes from where it left off; no message loss |

### 4.2 Dead Letter Queue (DLQ) Decoupling

| Aspect | Specification |
|---|---|
| Queue | `ai-jobs-dlq` (Standard) |
| Trigger | SQS maxReceiveCount exceeded (3 for most types, 2 for URL import) |
| Consumer | U2 DLQ reconciliation process (not ai-jobs) |
| Retention | 14 days |
| Purpose | Isolate poison messages from healthy processing; enable investigation without blocking main queue |

### 4.3 Decoupling Benefits for Scalability

| Benefit | Mechanism |
|---|---|
| Independent scaling | U2 and ai-jobs scale independently; queue buffers rate differences |
| Burst absorption | Queue absorbs submission spikes without overwhelming ai-jobs |
| Deploy independence | ai-jobs can be redeployed without U2 downtime; queue holds messages |
| Failure containment | ai-jobs crash accumulates messages (up to 14 days retention) without data loss |
| Load leveling | Uneven submission rate smoothed to even processing rate by consumer pull model |

**Acceptance Criteria**:
- ai-jobs offline for 5 minutes: all messages submitted during downtime are processed within 10 minutes of recovery.
- Burst of 1000 messages submitted in 30 seconds: queue absorbs without loss; ai-jobs processes all within 15 minutes at min scale.
- DLQ messages never re-enter main queue without explicit operator intervention.
- Queue depth returns to < 10 within 5 minutes of burst completion at adequate scale.

---

## 5. Auto-Scaling Policies

### 5.1 Target Tracking Policy (Primary)

```
Metric: SQS ApproximateNumberOfMessagesVisible / Number of Running Tasks
Target Value: 10 messages per task
Scale-out cooldown: 60 seconds
Scale-in cooldown: 300 seconds
```

This target tracking ensures each task has approximately 10 messages of backlog — equivalent to 2 polling cycles at batch size 5, giving each task ~40 seconds of buffered work.

### 5.2 Step Scaling Policy (Secondary — Age-Based)

| Step | Condition | Adjustment |
|---|---|---|
| Alarm: MessageAge > 60s for 2 min | Warning | +1 task |
| Alarm: MessageAge > 120s for 2 min | Urgent | +2 tasks |
| Alarm: MessageAge > 240s for 2 min | Critical | Scale to max (10 tasks) |

### 5.3 Scaling Decision Matrix

| Current Tasks | Queue Depth | Message Age | Action |
|---|---|---|---|
| 2 (min) | < 10 | < 30s | No action (healthy) |
| 2 | 50-100 | 30-60s | Scale to 4 tasks |
| 4 | 100-200 | 60-120s | Scale to 6 tasks |
| 6 | 200-500 | 120-240s | Scale to 8 tasks |
| 8+ | > 500 | > 240s | Scale to 10 (max); alert operator |
| Any | < 10 (sustained 5 min) | < 10s | Scale toward minimum (-1 per period) |

### 5.4 Capacity Planning Thresholds (NFR-PERF-004)

Per NFR-PERF-004, the 500-session expansion model requires capacity analysis:

| Load Level | Estimated Jobs/Min | Required Tasks | Bottleneck |
|---|---|---|---|
| Current target (100 sessions) | 100 jobs/min | 2-4 tasks | None at steady state |
| 2x (200 sessions) | 200 jobs/min | 4-6 tasks | None |
| 5x (500 sessions) | 500 jobs/min | 10 tasks (max) | Bedrock on-demand throughput limits |
| Trigger for re-architecture | > 500 jobs/min sustained | > 10 tasks | Max task limit; consider provisioned Bedrock |

### 5.5 Scaling Constraints

| Constraint | Limit | Mitigation if Exceeded |
|---|---|---|
| ECS max tasks | 10 | Operator alert; request limit increase or evaluate provisioned Bedrock throughput |
| Bedrock on-demand TPS | ~10 TPS per model (region-dependent) | Provisioned throughput or cross-region routing |
| DynamoDB on-demand burst | 4,000 WCU initial burst | Auto-adapts within 30 min; pre-warm for predicted spike |
| NAT Gateway bandwidth | 100 Gbps | Not a practical concern at this scale |
| VPC endpoint bandwidth | 10 Gbps per endpoint | Not a practical concern at this scale |

**Acceptance Criteria**:
- Auto-scaling adds capacity within 3 minutes of queue depth exceeding 50 messages.
- Auto-scaling removes excess capacity within 10 minutes of queue depth dropping below 10.
- At max scale (10 tasks), cluster processes 500+ jobs/min without message loss.
- No flapping: task count does not oscillate more than 2 changes in any 10-minute window during steady load.
- Scaling events produce zero in-flight message loss (tasks drain gracefully before termination).

---

## 6. Scaling Test Acceptance Criteria

### 6.1 Load Ramp Test

| Phase | Duration | Load | Pass Criteria |
|---|---|---|---|
| Baseline | 5 min | 50 jobs/min | 2 tasks; queue depth < 10; latency within P95 targets |
| Ramp | 5 min | 50 → 200 jobs/min linear | Scaling events observed; new tasks reach RUNNING |
| Sustained peak | 15 min | 200 jobs/min | All messages processed; queue age < 60s; no errors |
| Burst | 2 min | 500 jobs/min | Queue absorbs; scaling to max; no message loss |
| Recovery | 10 min | 0 jobs/min (drain) | Queue empties; scale-in begins after cooldown |
| Steady state | 10 min | 100 jobs/min | Returns to 2-4 tasks; all metrics nominal |

### 6.2 Chaos Scaling Test

| Scenario | Expected Behavior | Pass Criteria |
|---|---|---|
| Kill 50% of tasks during peak | Remaining tasks continue; auto-scaling replaces | Queue age spike < 120s; zero message loss |
| Scale from 2 to 10 rapidly | All new tasks start processing within 10s of RUNNING | Total throughput increases linearly with task count |
| Scale from 10 to 2 (forced) | Graceful drain; in-flight complete before task exit | Zero `JOB_EXECUTION_TIMEOUT` from forced termination |
| DynamoDB throttle during scale-out | Checkpoint writes retry with backoff; handlers continue | No permanent failures from transient throttle |

---

## Review

**Reviewer**: aidlc-quality-agent
**Verdict**: READY — Scalability requirements leverage SQS's native elasticity and ECS auto-scaling with explicit thresholds. Stateless design verified against LangGraph checkpoint recovery. Partitioning strategy is appropriate for current scale (100 jobs/min) with clear capacity planning triggers for 500-session model per NFR-PERF-004. All criteria are testable with concrete pass/fail conditions.
