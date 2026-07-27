# Scalability Design — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Scalability Requirements | `construction/interview-runtime/nfr-requirements/scalability-requirements.md` |
| Tech Stack Decisions | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |
| Performance Requirements | `construction/interview-runtime/nfr-requirements/performance-requirements.md` |
| Domain Entities | `construction/interview-runtime/functional-design/domain-entities.md` |

---

## 1. Horizontal Scaling Architecture

### 1.1 ECS Fargate Service Configuration

```
ECS Cluster: debut-shared
    |
    +-- Service: interview-runtime
            |
            +-- Task Definition:
            |       CPU: 1024 (1 vCPU)
            |       Memory: 2048 MiB
            |       Container: interview-runtime
            |           Image: {account}.dkr.ecr.{region}.amazonaws.com/interview-runtime:{version}
            |           Port: 8000
            |           Health Check: CMD ["curl", "-f", "http://localhost:8000/health"]
            |           ulimits: nofile 65535
            |       Network Mode: awsvpc
            |       Assign Public IP: false
            |       Subnets: private-subnet-a, private-subnet-b
            |
            +-- Desired Count: 2 (minimum for HA)
            +-- Min Capacity: 2
            +-- Max Capacity: 10
            +-- Deployment:
                    Type: Rolling Update
                    MinimumHealthyPercent: 50
                    MaximumPercent: 200
                    Circuit Breaker: enabled (rollback on failure)
                    Deregistration Delay: 120s
```

### 1.2 Auto-Scaling Policies

**Primary Policy: Target Tracking on Connection Density**

```
Policy Name: interview-runtime-session-density
Type: TargetTrackingScaling
Metric: Custom metric "interview_runtime.active_sessions" per task
Target Value: 25
Scale-Out Cooldown: 60 seconds
Scale-In Cooldown: 300 seconds

Behavior:
  - When average active_sessions/task > 25 for 2 min -> add 1 task
  - When average active_sessions/task < 10 for 10 min -> remove 1 task
  - New task takes ~90s to start (image pull + health check pass)
  - Total scale-out time: ~150s (60s cooldown + 90s task start)
```

**Secondary Policy: Step Scaling on CPU**

```
Policy Name: interview-runtime-cpu-step
Type: StepScaling
Metric: ECS CPUUtilization (service average)

Scale-Out Steps:
  60% - 75% CPU for 3 min: +1 task
  75% - 90% CPU for 2 min: +2 tasks
  > 90% CPU for 1 min:     +3 tasks (emergency burst)

Scale-In Steps:
  < 30% CPU for 10 min: -1 task
```

**Tertiary Policy: Memory Threshold**

```
Policy Name: interview-runtime-memory
Type: StepScaling
Metric: ECS MemoryUtilization (service average)

Scale-Out: > 70% for 3 min -> +1 task
Scale-In: < 40% for 10 min -> -1 task
```

### 1.3 Scaling Event Timeline

```
t=0:    Session count per task exceeds 25 sustained
t=2m:   CloudWatch alarm fires (2-minute evaluation period)
t=2m:   Auto-scaling decides to add 1 task
t=2m+60s: Cooldown expires; scaling action executes
t=3m:   New ECS task starts (image pull from ECR)
t=4m:   Container starts, uvicorn binds port 8000
t=4m+30s: First health check passes (ALB target healthy after 2 consecutive)
t=4m+30s: ALB registers target; new task receives connections
Total: ~4.5 minutes from trigger to accepting traffic
```

---

## 2. Stateless Design Confirmation

### 2.1 State Location Inventory

| State Item | Location | Scope | Loss Impact | Recovery |
|---|---|---|---|---|
| Session data (status, plan, turns) | PostgreSQL | Durable, shared | None on task loss | Any task can read |
| LangGraph checkpoint | PostgreSQL (langgraph_checkpoints) | Durable, shared | None on task loss | Resume from checkpoint |
| Audio chunk references | PostgreSQL + S3 | Durable, shared | None on task loss | S3 objects persist |
| Active WebSocket connection | In-memory (single task) | Ephemeral, per-task | Connection drops | Client reconnects to any task |
| Session lease (30s) | PostgreSQL (lease_expires_at) | Durable with short TTL | Lease expires naturally | New lease on reconnect |
| Heartbeat timer | In-memory (single task) | Ephemeral | Timer stops | Lease expires; reconnect |
| Frame rate counter | In-memory (single task) | Ephemeral | Counter resets | Fresh counter; no harm |
| JWKS cache | In-memory (single task) | Ephemeral | Cache cold | Re-fetch from Cognito (1 call) |
| Signing key cache | In-memory (single task) | Ephemeral | Cache cold | Re-fetch from Secrets Manager |

**Confirmation**: No server-side session state, no in-process cache that requires cross-task coordination, no shared filesystem (EFS), no sticky routing requirement for HTTP. WebSocket affinity is connection-level (inherent to TCP), not application-level.

### 2.2 HTTP Request Routing

```
Client HTTP Request -> ALB -> Round-Robin to any healthy task
    |
    No affinity needed: JWT verified locally, DB query uses session_id + user_id
    Any task can serve any authenticated HTTP request
```

### 2.3 WebSocket Reconnection (Cross-Task)

```
Client disconnects from Task A (network failure or task termination)
    |
    v
Session transitions to PAUSED (via lease expiry or explicit handler)
    |
    v
Client requests new ticket (HTTP to any task)
    |
    v
Client connects WebSocket to Task B (ALB routes to any healthy task)
    |
    v
Task B validates ticket, acquires lease (CAS on PostgreSQL)
    |
    v
Task B loads LangGraph checkpoint from PostgreSQL
    |
    v
Session resumes on Task B with zero data loss for completed turns
```

---

## 3. Data Partitioning Strategy

### 3.1 PostgreSQL Table Partitioning

**interview_nonce_log (RANGE by consumed_at, DAILY)**:

```sql
-- Parent table (defined in domain-entities.md)
CREATE TABLE interview_nonce_log (
    nonce BYTEA NOT NULL,
    consumed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ticket_id UUID NOT NULL,
    session_id UUID NOT NULL,
    CONSTRAINT pk_nonce_log PRIMARY KEY (nonce, consumed_at)
) PARTITION BY RANGE (consumed_at);

-- pg_cron: Create tomorrow's partition daily at 23:00 UTC
SELECT cron.schedule('create_nonce_partition', '0 23 * * *',
    $$SELECT create_nonce_partition_for_date(CURRENT_DATE + INTERVAL '1 day')$$
);

-- pg_cron: Drop partitions older than 48h daily at 01:00 UTC
SELECT cron.schedule('drop_old_nonce_partitions', '0 1 * * *',
    $$SELECT drop_nonce_partitions_before(CURRENT_DATE - INTERVAL '2 days')$$
);
```

**interview_connection_events (RANGE by occurred_at, WEEKLY)**:

```sql
CREATE TABLE interview_connection_events (
    event_id UUID NOT NULL DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL,
    connection_id VARCHAR(128) NOT NULL,
    event_type VARCHAR(32) NOT NULL,
    event_data JSONB,
    correlation_id VARCHAR(64) NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT pk_connection_events PRIMARY KEY (event_id, occurred_at)
) PARTITION BY RANGE (occurred_at);

-- pg_cron: Create next week's partition on Sunday 23:00 UTC
SELECT cron.schedule('create_events_partition', '0 23 * * 0',
    $$SELECT create_events_partition_for_week(CURRENT_DATE + INTERVAL '7 days')$$
);

-- pg_cron: Drop partitions older than 90 days on Monday 01:00 UTC
SELECT cron.schedule('drop_old_events_partitions', '0 1 * * 1',
    $$SELECT drop_events_partitions_before(CURRENT_DATE - INTERVAL '90 days')$$
);
```

**Non-partitioned tables** (low volume, indefinite retention):
- `interview_sessions`: ~50 rows/day; no partition benefit
- `interview_turns`: ~500 rows/day; no partition benefit
- `interview_tickets`: TTL via DELETE (24h cleanup); too small to partition
- `interview_audio_chunks`: indefinite DB rows; S3 lifecycle handles binary cleanup

### 3.2 S3 Key Distribution for Write Throughput

```
Key Pattern: interviews/{session_id}/turns/{turn_id}/{chunk_id}.webm
                         ^UUID prefix   ^UUID prefix  ^UUID prefix

Distribution: UUIDs ensure uniform distribution across S3's internal partitions.
At 50 sessions x 10 fps = 500 PUT/s, well within S3's 3,500 PUT/s per prefix limit.
The three-level UUID prefixing provides further distribution headroom for 500-session scale.
```

### 3.3 Partition Monitoring

| Metric | Alert | Action |
|---|---|---|
| Nonce partition exists for tomorrow | Missing at 23:30 UTC | Manual partition creation |
| Events partition exists for next week | Missing at Sunday 23:30 UTC | Manual partition creation |
| Partition row count (nonce_log) | > 1M rows/day (unexpected) | Investigate ticket issuance spike |
| INSERT failure on partitioned table | Any occurrence | Emergency partition creation |

---

## 4. Queue-Based Decoupling Design

### 4.1 In-Process Async Decoupling (No SQS per BR-IR-25)

D3 does not publish to SQS directly. All async decoupling is in-process via asyncio primitives:

```
[WebSocket Frame Handler]
    |
    | put_nowait()
    v
[asyncio.Queue(maxsize=5)] -- per-connection audio upload queue
    |
    | worker coroutine (long-running)
    v
[S3 Upload Worker]
    |
    +-- await s3.put_object(...)
    +-- INSERT audio_chunk row to DB
    +-- Emit upload_complete metric
```

**Queue Configuration**:

| Queue | Type | Max Size | Producer | Consumer | Overflow |
|---|---|---|---|---|---|
| Audio upload queue | `asyncio.Queue` | 5 items (5 MiB) | WS frame handler | S3 upload worker coroutine | Return backpressure signal to WS handler; pause frame acceptance |

**No inter-task queues**: Each task handles its own connections independently. No shared state or message passing between tasks.

### 4.2 Turn Pipeline Sequencing (Event-Driven, Not Queued)

```
[Audio Commit (end_response)]
    |
    v
[asyncio.create_task(process_turn(session_id, turn_index))]
    |
    +-- STT (await transcribe_streaming(...))
    |       |
    |       v (result callback)
    +-- LLM Eval (await bedrock_invoke(...))
    |       |
    |       v (result callback)
    +-- TTS (await polly_synthesize(...))
    |       |
    |       v (result callback)
    +-- Complete (send turn_complete to client)
```

No queue between pipeline stages because:
1. Stages are strictly sequential per turn (STT must finish before eval)
2. One turn processes at a time per session (next turn waits for completion)
3. Concurrency exists between sessions, not within a session's pipeline

### 4.3 Scale-Out Queue Architecture (500-Session Future Path)

When monitoring detects these thresholds, adopt external queues:

| Threshold | Queue to Adopt | Architecture Change |
|---|---|---|
| Bedrock throttling > 5% of evaluations | SQS FIFO queue + separate evaluation worker service | D3 enqueues eval request; worker pulls and calls Bedrock; result written to DB; D3 polls for completion |
| Polly P95 > 5s sustained | SQS standard queue + TTS worker fleet | D3 enqueues TTS request; worker generates audio; uploads to S3; D3 notified via DB status |
| S3 PUT approaching 3500/prefix/s | Kinesis Data Streams for ordered chunk processing | Audio chunks stream to Kinesis; consumer writes to S3 with partition-aware keys |

---

## 5. Connection Draining and Graceful Scale-In

### 5.1 Deregistration Sequence

```
t=0:    ECS decides to terminate task (scale-in or deployment)
    |
    v
t=0:    ALB deregistration begins (no new connections routed to this task)
    |
    v
t=0:    Application receives SIGTERM
    |
    v
[Graceful Shutdown Handler]:
    1. Set accepting_new_connections = False
    2. For each active WebSocket connection:
       a. Send { type: "server_drain", reconnect_after_ms: 5000 }
       b. Wait for client disconnect or timeout
    3. Flush all pending S3 uploads (await queue drain)
    4. Commit any pending DB transactions
    5. Close DB connection pool
    6. Log shutdown metrics (active_sessions at shutdown time)
    |
    v
t=120s: ALB deregistration delay expires (forceful deregistration)
    |
    v
t=150s: ECS stop timeout expires (SIGKILL if still running)
```

### 5.2 Client Reconnection During Scale-In

```
Client receives { type: "server_drain" }
    |
    v
Client transitions to "reconnecting" state (UI shows reconnecting indicator)
    |
    v
Client waits 5 seconds (allows new task to stabilize)
    |
    v
Client requests new ticket (HTTP to ALB -> routes to remaining tasks)
    |
    v
Client opens new WebSocket (ALB routes to healthy task, NOT the draining one)
    |
    v
Session resumes from checkpoint on new task
```

---

## 6. Capacity Planning Matrix

| Load Level | Concurrent Sessions | ECS Tasks | RDS Status | Action Required |
|---|---|---|---|---|
| Idle | 0-5 | 2 (minimum) | db.t4g.medium (100 conn) | None |
| Normal | 5-25 | 2-3 | db.t4g.medium | Auto-scale handles |
| Moderate | 25-50 | 3-5 | db.t4g.medium | Monitor RDS metrics |
| High | 50-100 | 5-8 | Evaluate upgrade | 1-week planning: RDS metrics review |
| Scaling | 100-250 | 10-15 | db.t4g.large + RDS Proxy | 2-week planning: raise task max, RDS upgrade |
| Peak design | 250-500 | 15-25 | db.t4g.large + RDS Proxy + provisioned IOPS | 4-week planning: full re-validation |

**CloudWatch Dashboard Indicators**:
- Current capacity position (session count vs. thresholds)
- Tasks running vs. max capacity
- RDS connection utilization percentage
- Bedrock/Transcribe quota utilization
