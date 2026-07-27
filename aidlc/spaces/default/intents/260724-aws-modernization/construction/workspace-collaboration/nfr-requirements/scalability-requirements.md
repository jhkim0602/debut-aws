# Scalability Requirements — workspace-collaboration

## Upstream Coverage

| Artifact | Section | Relevance |
|----------|---------|-----------|
| `inception/requirements-analysis/requirements.md` | NFR-PERF-001, NFR-PERF-004 | 20 WS connections mandatory; 500 sessions capacity model (non-mandatory) |
| `inception/requirements-analysis/requirements.md` | NFR-REL-001 | 99.5% availability; single point of failure implications |
| `construction/workspace-collaboration/functional-design/domain-entities.md` | PresenceStore, deployment invariant | Single-task constraint; in-memory state non-replicable |
| `construction/workspace-collaboration/functional-design/business-rules.md` | BR-WC-08 | Stop-before-start deployment; coordination POC gate |
| `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §3.2 Redis 7 (future) | Coordination infrastructure for scale-out |

---

## 1. Current Scaling Model (Phase 1: Single-Task)

### 1.1 Deployment Constraint

Per BR-WC-08 and the deployment invariant in domain-entities.md, workspace-collaboration operates as exactly one ECS Fargate task (`desiredCount=1`, `minimumHealthyPercent=0`, `maximumPercent=100`) until the coordination POC gate passes. This section defines the vertical scaling boundaries and the triggers that mandate the coordination POC.

### 1.2 Vertical Scaling Bounds (Single Task)

| Resource | Minimum | Initial | Maximum (vertical) | Scale Trigger |
|----------|---------|---------|---------------------|---------------|
| vCPU | 0.25 | 0.5 | 2.0 | CPU sustained > 70% for 5 minutes |
| Memory | 512 MB | 1024 MB | 4096 MB | Heap usage sustained > 70% of `--max-old-space-size` |
| Connections | 1 | 20 (load test) | 200 (estimated single-task ceiling) | Connection count approaching pool/event-loop saturation |
| DB connections (pg-pool max) | 2 | 10 | 20 | Pool wait queue > 5 for 30 seconds |

### 1.3 Coordination POC Gate Triggers

The following conditions mandate initiating the coordination POC (Redis-based multi-instance):

| Trigger | Threshold | Measurement |
|---------|-----------|-------------|
| Concurrent WebSocket connections | Sustained > 100 connections for 7 consecutive days | CloudWatch metric: `workspace_collaboration_active_connections` |
| CPU utilization | Sustained > 70% at current task size (2 vCPU) during normal operation | ECS task CPU metric |
| Memory utilization | Sustained > 75% at current task size (4096 MB) | ECS task memory metric |
| Event loop lag | P95 > 50 ms during normal operation (not load test) | Custom metric: `event_loop_lag_p95` |
| Availability impact | Single-task restart causing > 2 minutes downtime more than once per week | Synthetic monitor failure events |
| Business demand | Product decision to support concurrent workspaces > 50 | Capacity planning review |

### Acceptance Criteria (Phase 1)

- PASS: Single task handles 20 concurrent WS connections (NFR-PERF-001) with all P95 latency budgets met; vertical scaling (task size increase) is achievable without code changes; coordination POC triggers are instrumented and alerting.
- FAIL: 20 concurrent connections cause resource saturation at maximum vertical scale; no metrics exist to detect coordination POC trigger thresholds.

---

## 2. Stateless Design Requirements

### 2.1 State Classification

| State Type | Location | Replication Strategy | Loss Impact |
|------------|----------|---------------------|-------------|
| Authentication (RealtimePrincipal) | Socket context (in-memory) | Not replicated; client reconnects with fresh JWT | Client must reconnect; no data loss |
| Presence (PresenceStore) | In-process Map | Not replicated; ephemeral by design (BR-WC-09) | Momentary ghost/missing presence; self-heals on heartbeat |
| Document state (Yjs) | PostgreSQL (authoritative) + Hocuspocus in-memory (working copy) | DB is source of truth; in-memory rebuilt from DB on task start | Unpersisted edits since last debounce (max 2 seconds) lost on crash |
| Chat messages | PostgreSQL (authoritative) | Already durable at write time | None; all committed messages survive restart |
| Workspace/membership metadata | PostgreSQL (authoritative) | Queried on join; not cached long-term | None; always fresh from DB |

### 2.2 Stateless Readiness Checklist

| Requirement | Status | Notes |
|-------------|--------|-------|
| No local filesystem writes for application state | Ready | `readonlyRootFilesystem: true` on task definition |
| No in-memory state required for correctness (only performance) | Ready | Presence is ephemeral; documents rebuild from DB |
| Session affinity not required for single-task | Ready | Single task = all connections to same instance |
| Session affinity required for multi-task | Blocked on coordination POC | Redis adapter handles room-level broadcast; sticky sessions at ALB for Socket.IO polling fallback |
| Configuration via environment variables / Secrets Manager | Ready | No local config files |
| Logs emitted to stdout (structured JSON) | Ready | Pino logger; collected by CloudWatch Logs agent |

### Acceptance Criteria

- PASS: Task restart (stop-before-start) results in all clients reconnecting and rebuilding state from DB within 60 seconds; no data loss for committed writes; presence rebuilds from heartbeats within 30 seconds.
- FAIL: Task restart causes permanent data loss; clients unable to reconnect; presence never recovers.

---

## 3. Data Partitioning Approach

### 3.1 Table Partitioning (PostgreSQL)

| Table | Strategy | Partition Key | Retention |
|-------|----------|---------------|-----------|
| `workspace_document_persist_log` | Range partition by `persisted_at` (monthly) | `persisted_at` | Active: 3 months online; Archive: S3 Parquet after 90 days |
| `workspace_chat_messages` | Range partition by `created_at` (monthly) | `created_at` | All partitions online initially; archive policy at 100K messages/workspace |
| `workspaces` | No partitioning | N/A | Low row count (< 10K expected within this intent) |
| `workspace_memberships` | No partitioning | N/A | Low row count; composite PK efficient |
| `workspace_documents` | No partitioning | N/A | Low row count; partial index on status covers queries |

### 3.2 Data Isolation (Logical)

| Boundary | Mechanism |
|----------|-----------|
| Workspace isolation | All queries include `workspace_id` in WHERE clause; no cross-workspace joins |
| Document isolation | Document access gated by workspace membership; `workspace_documents.workspace_id` FK enforces ownership |
| User data isolation | Membership table as sole access control; no direct user-to-document FK bypass |
| Soft-delete isolation | Partial indexes exclude `status = DELETED`; application WHERE clauses enforce |

### 3.3 Sharding Readiness (Future — Not Implemented)

If the coordination POC passes and concurrent workspaces exceed single-DB capacity:

| Strategy | Approach | Trigger |
|----------|----------|---------|
| Workspace-level logical sharding | Route connections by `workspace_id` hash to specific task instances | > 500 concurrent connections across > 100 workspaces |
| Database read replicas | Chat message history and document list queries to replica | DB CPU sustained > 70% from read load |
| Separate chat database | Extract `workspace_chat_messages` to dedicated instance | Chat volume > 1M messages/month |

These are capacity model entries per NFR-PERF-004, not implementation requirements for this intent.

### Acceptance Criteria

- PASS: Monthly partitions for persist_log and chat_messages are auto-created; partition pruning verified in query plans; 90-day archive job executes without blocking real-time operations.
- FAIL: Queries scan all partitions (no pruning); archive job causes latency spikes; partition creation requires manual intervention.

---

## 4. Queue-Based Decoupling

### 4.1 Current Design (Single-Task, No External Queue)

In the single-task deployment, all event routing is in-process via Socket.IO rooms and Node.js EventEmitter patterns. No external message queue is required for:

| Flow | Mechanism | Rationale |
|------|-----------|-----------|
| Document update broadcast | Socket.IO `to(roomId).emit()` | Single task; all room members connected to same process |
| Membership revocation | In-process Observable (NestJS EventEmitter / RxJS Subject) | Single task; event visible to all handlers |
| Presence sync | Direct PresenceStore mutation + room broadcast | Single task; no cross-process sync needed |
| Chat broadcast | Socket.IO `to(roomId).emit()` after DB insert | Single task; immediate fan-out |

### 4.2 Queue Introduction Triggers (Phase 2)

| Trigger | Queue Technology | Purpose |
|---------|-----------------|---------|
| Multi-task deployment approved (coordination POC passes) | Redis Pub/Sub via `@socket.io/redis-adapter` | Cross-instance room event broadcast |
| Membership revocation must propagate to multiple tasks | Redis Streams | Durable revocation event delivery to all tasks |
| Document persistence backpressure | In-process bounded queue (custom, no external) | Rate-limit DB writes during burst edits; drop oldest if queue > 100 |
| Audit event emission | CloudWatch Logs (async, buffered) | Non-blocking audit trail; Pino transport handles buffering |

### 4.3 Backpressure Handling

| Scenario | Mechanism | Client Effect |
|----------|-----------|---------------|
| DB connection pool exhausted | pg-pool wait queue (max 10 waiters); timeout 5 seconds | `REALTIME_PERSISTENCE_FAILED` error; client retries |
| Yjs update burst (> 200/s) | Hocuspocus debounce (2s) absorbs burst for background persist; explicit persist still synchronous | No client effect for background persist; explicit persist may queue behind pool |
| Chat message burst | INSERT serialization by PostgreSQL | Slight latency increase; idempotency prevents duplicates on retry |
| Socket.IO send buffer overflow | Socket.IO internal buffer (default 10 events); excess dropped with disconnect | Client reconnects; resumes from DB state |

### Acceptance Criteria

- PASS: No external queue infrastructure required for Phase 1 (single-task); Redis adapter deployable with configuration change only (no code refactor) when coordination POC passes; backpressure does not cause silent data loss (errors are explicit).
- FAIL: Single-task operation requires external queue infrastructure; multi-task migration requires architectural rewrite; backpressure causes silent data loss or crashes.

---

## 5. Auto-Scaling Policies

### 5.1 Phase 1: No Auto-Scaling (Single-Task Fixed)

| Setting | Value | Rationale |
|---------|-------|-----------|
| ECS Service `desiredCount` | 1 | BR-WC-08 stop-before-start constraint |
| ECS Service `minimumHealthyPercent` | 0 | Allow stop-before-start deployment |
| ECS Service `maximumPercent` | 100 | Prevent second task launch |
| Auto-scaling | DISABLED | Single-task constraint; no scaling target |

### 5.2 Phase 2: Horizontal Scaling (Post-Coordination POC)

When the coordination POC gate passes, the following auto-scaling policy applies:

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Min tasks | 2 | Availability during deployment (rolling update) |
| Max tasks | 4 | Cost ceiling for 20-connection load test; expandable via parameter |
| Target tracking: CPU | 60% average | Scale out before event loop saturation |
| Target tracking: Memory | 70% average | Scale out before OOM risk |
| Custom metric: Active connections | 100 per task | Even distribution; prevents single-task overload |
| Scale-out cooldown | 60 seconds | Allow new task to register with ALB and accept connections |
| Scale-in cooldown | 300 seconds | Prevent flapping; allow connections to drain |
| Deployment strategy | Rolling update (`minimumHealthyPercent: 50`, `maximumPercent: 200`) | Zero-downtime with Redis coordination |

### 5.3 Scale-In Drain Protocol

| Step | Action | Duration |
|------|--------|----------|
| 1 | ECS sends SIGTERM to task | Immediate |
| 2 | Task stops accepting new connections (deregister from ALB target group) | 0-5 seconds |
| 3 | Task broadcasts `server.draining` to all connected sockets | Immediate |
| 4 | Clients initiate reconnection to remaining healthy tasks | Client-driven |
| 5 | Task persists all dirty Hocuspocus documents (force flush) | Up to 10 seconds |
| 6 | Task waits for graceful disconnect or timeout | Max 30 seconds |
| 7 | Task exits | At SIGTERM + 45 seconds (ECS `stopTimeout`) |

### Acceptance Criteria

- PASS: Phase 1 operates stably at fixed single-task; Phase 2 scaling policy is defined and deployable via IaC parameter change; drain protocol persists all dirty documents before task exit.
- FAIL: Phase 1 attempts to scale (violating BR-WC-08); Phase 2 scaling causes split-brain or data loss; dirty documents lost during scale-in.

---

## Review

All requirements trace to NFR-PERF-001 (20 WS connections), NFR-PERF-004 (500-session capacity model), NFR-REL-001 (99.5% availability), BR-WC-08 (stop-before-start), and BR-WC-09 (ephemeral presence). The two-phase approach (single-task now, multi-task after coordination POC) respects the deployment invariant while providing a clear, measurable path to horizontal scaling.

Verdict: READY
