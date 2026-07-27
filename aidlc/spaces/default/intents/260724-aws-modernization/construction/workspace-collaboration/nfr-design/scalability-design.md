# Scalability Design — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Scalability Requirements | `construction/workspace-collaboration/nfr-requirements/scalability-requirements.md` | §1 Single-task model, §2 Stateless design, §3 Data partitioning, §4 Queue decoupling, §5 Auto-scaling |
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §4.1 ECS Fargate, §3.2 Redis 7 (future), §2.4 Socket.IO Redis adapter |
| Business Logic Model | `construction/workspace-collaboration/functional-design/business-logic-model.md` | Single-task constraint (BR-WC-08), PresenceStore in-memory |
| Domain Entities | `construction/workspace-collaboration/functional-design/domain-entities.md` | Deployment invariant, state classification |

---

## 1. Horizontal Scaling Architecture

### 1.1 Phase 1: Single-Task Deployment (Current)

```
                        Internet
                           |
                     CloudFront (WSS)
                           |
                    ALB (WebSocket support)
                           |
                   +-------+-------+
                   | ECS Fargate   |
                   | Task (1 of 1) |
                   |               |
                   | workspace-    |
                   | collaboration |
                   | (D2 module)   |
                   +-------+-------+
                           |
              +------------+------------+
              |                         |
         RDS PostgreSQL          (future: ElastiCache)
```

**ECS Task Definition (Phase 1)**:

```json
{
  "family": "d2-platform-api",
  "cpu": "512",
  "memory": "1024",
  "runtimePlatform": {
    "cpuArchitecture": "ARM64",
    "operatingSystemFamily": "LINUX"
  },
  "containerDefinitions": [{
    "name": "d2-api",
    "image": "${ECR_REPO}:${VERSION}",
    "portMappings": [{ "containerPort": 3000, "protocol": "tcp" }],
    "readonlyRootFilesystem": true,
    "environment": [
      { "name": "NODE_OPTIONS", "value": "--max-old-space-size=512" }
    ],
    "secrets": [
      { "name": "DB_SECRET_ARN", "valueFrom": "arn:aws:secretsmanager:..." }
    ],
    "healthCheck": {
      "command": ["CMD-SHELL", "curl -f http://localhost:3000/health || exit 1"],
      "interval": 10,
      "timeout": 5,
      "retries": 3,
      "startPeriod": 30
    },
    "stopTimeout": 45
  }]
}
```

**ECS Service Configuration (Phase 1)**:

```json
{
  "serviceName": "d2-platform-api",
  "desiredCount": 1,
  "deploymentConfiguration": {
    "minimumHealthyPercent": 0,
    "maximumPercent": 100
  },
  "deploymentController": { "type": "ECS" }
}
```

### 1.2 Phase 2: Multi-Task Architecture (Post-Coordination POC)

```
                        Internet
                           |
                     CloudFront (WSS)
                           |
                    ALB (WebSocket, sticky sessions for polling fallback)
                           |
              +------------+------------+
              |            |            |
        +-----+----+ +----+-----+ +----+-----+
        | Task 1   | | Task 2   | | Task 3   |
        | (D2)     | | (D2)     | | (D2)     |
        +-----+----+ +----+-----+ +----+-----+
              |            |            |
              +-----+------+------+-----+
                    |             |
             ElastiCache     RDS PostgreSQL
             Redis 7         (shared)
             (pub-sub)
```

**ECS Service Configuration (Phase 2)**:

```json
{
  "serviceName": "d2-platform-api",
  "desiredCount": 2,
  "deploymentConfiguration": {
    "minimumHealthyPercent": 50,
    "maximumPercent": 200
  },
  "deploymentController": { "type": "ECS" }
}
```

### 1.3 Vertical Scaling Steps (Phase 1)

Before multi-task, vertical scaling via task size increase:

| Step | CPU | Memory | Node.js Heap | Expected Connection Ceiling |
|---|---|---|---|---|
| Initial | 0.5 vCPU | 1024 MB | 512 MB | 50 connections |
| Step 1 | 1.0 vCPU | 2048 MB | 1024 MB | 100 connections |
| Step 2 | 2.0 vCPU | 4096 MB | 2048 MB | 200 connections |
| Maximum (vertical) | 4.0 vCPU | 8192 MB | 4096 MB | 400 connections (estimated) |

Each step requires only a task definition update and service redeployment (no code changes).

---

## 2. Scaling Triggers and Auto-Scaling Policy

### 2.1 Phase 1 Monitoring (Triggers for Coordination POC)

| Metric | Source | Threshold | Action |
|---|---|---|---|
| `workspace_collaboration_active_connections` | Custom CloudWatch | > 100 sustained 7 days | Initiate coordination POC |
| ECS Task CPU | CloudWatch Container Insights | > 70% at 2 vCPU, sustained 5 min | Vertical scale OR initiate POC |
| ECS Task Memory | CloudWatch Container Insights | > 75% at 4096 MB, sustained 5 min | Initiate coordination POC |
| `event_loop_lag_p95` | Custom CloudWatch | > 50ms during normal operation | Investigate; potential POC trigger |
| Synthetic probe failure | CloudWatch Synthetics | > 2 min downtime per restart, > 1/week | Initiate coordination POC |

### 2.2 Phase 2 Auto-Scaling Policy

```json
{
  "ScalableTarget": {
    "ServiceNamespace": "ecs",
    "ResourceId": "service/d2-cluster/d2-platform-api",
    "ScalableDimension": "ecs:service:DesiredCount",
    "MinCapacity": 2,
    "MaxCapacity": 4
  },
  "ScalingPolicies": [
    {
      "PolicyName": "cpu-target-tracking",
      "PolicyType": "TargetTrackingScaling",
      "TargetTrackingScalingPolicyConfiguration": {
        "TargetValue": 60.0,
        "PredefinedMetricSpecification": {
          "PredefinedMetricType": "ECSServiceAverageCPUUtilization"
        },
        "ScaleOutCooldown": 60,
        "ScaleInCooldown": 300
      }
    },
    {
      "PolicyName": "memory-target-tracking",
      "PolicyType": "TargetTrackingScaling",
      "TargetTrackingScalingPolicyConfiguration": {
        "TargetValue": 70.0,
        "PredefinedMetricSpecification": {
          "PredefinedMetricType": "ECSServiceAverageMemoryUtilization"
        },
        "ScaleOutCooldown": 60,
        "ScaleInCooldown": 300
      }
    },
    {
      "PolicyName": "connections-step-scaling",
      "PolicyType": "StepScaling",
      "StepScalingPolicyConfiguration": {
        "AdjustmentType": "ChangeInCapacity",
        "StepAdjustments": [
          { "MetricIntervalLowerBound": 0, "ScalingAdjustment": 1 }
        ],
        "Cooldown": 60
      },
      "CustomMetricAlarm": {
        "MetricName": "workspace_collaboration_connections_per_task",
        "Threshold": 100,
        "ComparisonOperator": "GreaterThanThreshold"
      }
    }
  ]
}
```

---

## 3. Stateless Design Confirmation

### 3.1 State Inventory and Replication Strategy

| State | Location | Authoritative Source | Rebuildable? | Loss on Task Restart |
|---|---|---|---|---|
| `RealtimePrincipal` | Socket context (memory) | JWT token (client re-presents on reconnect) | Yes (client reconnects) | None (client has token) |
| `PresenceStore` | In-process Map | Client heartbeats | Yes (rebuilds from heartbeats within 30s) | Momentary ghost/absence; self-heals |
| Hocuspocus Y.Doc (working copy) | In-process memory | PostgreSQL `workspace_documents.yjs_state` | Yes (loaded on demand from DB) | Max 2s unpersisted edits (debounce window) |
| Socket.IO room memberships | In-process Map | Client re-joins on reconnect | Yes (client re-emits `workspace.join`) | None (client-driven) |
| Revocation observer subscriptions | In-process RxJS | N/A (restarted on reconnect) | Yes | None (restarted per connection) |

### 3.2 No Server-Side Session Guarantee

- **No session store**: No express-session, no redis-session, no cookie-based session
- **No sticky sessions required (Phase 1)**: Single task; all connections go to same instance
- **Sticky sessions for Phase 2 polling fallback only**: Socket.IO HTTP long-polling fallback requires affinity; WebSocket transport does not. ALB cookie-based stickiness enabled only if polling fallback is active.
- **No in-process cache for correctness**: All caches are performance optimizations; their loss does not cause incorrect behavior, only temporary latency increase

### 3.3 Multi-Task Readiness Checklist

| Requirement | Phase 1 Status | Phase 2 Requirement |
|---|---|---|
| No local filesystem state | READY (readonlyRootFilesystem) | Same |
| Presence coordination | Not needed (single task) | Redis pub-sub via `@socket.io/redis-adapter` |
| Room broadcast coordination | Not needed (single task) | Redis adapter handles cross-task emit |
| Document persistence | Single writer (no conflict) | CAS (state_version) handles concurrent writers |
| Membership revocation | In-process Subject | Redis Streams for cross-task propagation |
| Config via env/secrets | READY | Same |
| Structured logs to stdout | READY | Same |

---

## 4. Data Partitioning Strategy

### 4.1 PostgreSQL Table Partitioning

#### `workspace_document_persist_log` (Range by `persisted_at`, Monthly)

```sql
-- Parent table
CREATE TABLE workspace_document_persist_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY,
  document_id UUID NOT NULL REFERENCES workspace_documents(id) ON DELETE CASCADE,
  idempotency_key VARCHAR(128) NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  state_version BIGINT NOT NULL,
  update_size_bytes INTEGER NOT NULL,
  persisted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, persisted_at)  -- partition key must be in PK
) PARTITION BY RANGE (persisted_at);

-- Monthly partitions (auto-created by scheduled job)
CREATE TABLE workspace_document_persist_log_2026_07
  PARTITION OF workspace_document_persist_log
  FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');

CREATE TABLE workspace_document_persist_log_2026_08
  PARTITION OF workspace_document_persist_log
  FOR VALUES FROM ('2026-08-01') TO ('2026-09-01');
```

**Partition Management**:
- Auto-creation: Scheduled Lambda (monthly) creates next month's partition 7 days in advance
- Archive: Partitions > 90 days are detached and exported to S3 as Parquet via `pg_dump` + conversion
- Query pruning: All queries include `persisted_at` in WHERE clause; PostgreSQL prunes irrelevant partitions automatically

#### `workspace_chat_messages` (Range by `created_at`, Monthly)

```sql
CREATE TABLE workspace_chat_messages (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  content TEXT NOT NULL,
  content_type VARCHAR(16) NOT NULL DEFAULT 'PLAIN',
  client_message_id VARCHAR(128) NOT NULL,
  reply_to_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);
```

### 4.2 Logical Data Isolation

All queries enforce workspace-level isolation:

```sql
-- Every query pattern includes workspace_id
SELECT * FROM workspace_documents 
  WHERE workspace_id = $1 AND status = 'ACTIVE';

SELECT * FROM workspace_chat_messages 
  WHERE workspace_id = $1 AND created_at > $2 
  ORDER BY created_at DESC LIMIT 50;

-- No cross-workspace joins exist in the codebase
-- Application layer enforces: doc.workspace_id == principal.workspaceId
```

---

## 5. Queue-Based Decoupling Design

### 5.1 Phase 1: In-Process Event Routing (No External Queue)

| Flow | Mechanism | Back-pressure |
|---|---|---|
| Document update broadcast | `server.to(roomId).emit()` | Socket.IO internal buffer (10 events); excess triggers disconnect + reconnect |
| Membership revocation | RxJS Subject (in-process) | No backpressure needed (single event per connection) |
| Presence broadcast | `server.to(roomId).except(sender).emit()` | Throttled to 1/s per sender at event loop saturation |
| Chat broadcast | `server.to(roomId).emit()` after DB commit | DB insert serialization provides natural rate limiting |
| Debounced persistence | Hocuspocus internal debounce timer | One pending persist per document; newest state supersedes |
| Audit event emission | Pino async transport (buffered) | Pino buffer: 4096 entries; drops on overflow (non-blocking) |

### 5.2 Phase 2: Redis-Based Coordination

```typescript
// Socket.IO Redis Adapter configuration (Phase 2)
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'ioredis';

const pubClient = new Redis(redisConfig);
const subClient = pubClient.duplicate();

const io = new Server(httpServer, { /* ... */ });
io.adapter(createAdapter(pubClient, subClient));
```

**Redis channel topology (Phase 2)**:

| Channel | Purpose | Message Type |
|---|---|---|
| `socket.io#/collaboration#` | Cross-task room broadcast (Socket.IO internal) | Binary (Socket.IO protocol) |
| `wc:revocation:{workspaceId}:{userId}` | Membership revocation propagation | JSON `{ workspaceId, userId, reason, timestamp }` |
| `wc:workspace:{workspaceId}:event` | Workspace lifecycle events (archive, delete) | JSON `{ type, workspaceId, timestamp }` |

### 5.3 Persistence Back-Pressure Handling

```typescript
// In-process bounded queue for explicit persist operations
class PersistenceQueue {
  private readonly maxConcurrent = 5;   // Max concurrent DB write transactions
  private readonly maxWaiting = 20;     // Max queued persist requests
  private active = 0;
  private readonly queue: PersistRequest[] = [];

  async enqueue(request: PersistRequest): Promise<PersistedUpdateAck> {
    if (this.queue.length >= this.maxWaiting) {
      throw new AppError('REALTIME_PERSISTENCE_FAILED', 'Persistence queue full; retry later');
    }
    if (this.active < this.maxConcurrent) {
      return this.execute(request);
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ ...request, resolve, reject });
    });
  }

  private async execute(request: PersistRequest): Promise<PersistedUpdateAck> {
    this.active++;
    try {
      return await this.documentRepo.persistAndIncrementVersion(request);
    } finally {
      this.active--;
      this.processNext();
    }
  }
}
```

---

## 6. Scaling Transition Protocol

### 6.1 Phase 1 to Phase 2 Migration Steps

| Step | Action | Verification |
|---|---|---|
| 1 | Deploy ElastiCache Redis (Serverless or single-node) | Connection test from ECS task |
| 2 | Add Socket.IO Redis adapter to codebase (feature flag: off) | Unit tests pass; no behavioral change |
| 3 | Enable Redis adapter via environment variable | Integration test: multi-instance broadcast verified |
| 4 | Add Redis-based revocation propagation | Revocation test across 2 tasks |
| 5 | Change ECS service `desiredCount` to 2 | Both tasks healthy; rooms accessible from either |
| 6 | Enable ALB sticky sessions (for polling fallback) | Polling fallback clients maintain session |
| 7 | Enable auto-scaling policies | Load test triggers scale-out/in correctly |
| 8 | Disable single-task deployment constraint in IaC | Deployment uses rolling update (minimumHealthyPercent: 50) |

### 6.2 Scale-In Drain Protocol (Phase 2)

```typescript
// Graceful shutdown handler
process.on('SIGTERM', async () => {
  logger.info({ event: 'shutdown_initiated' });
  
  // Step 1: Stop accepting new connections
  server.close();
  
  // Step 2: Notify connected clients
  io.emit('server.draining', { reason: 'scale-in', reconnectAfterMs: 5000 });
  
  // Step 3: Force-flush all dirty Hocuspocus documents
  await hocuspocus.flushAll(); // max 10 seconds
  
  // Step 4: Wait for graceful disconnects or timeout
  const drainTimeout = setTimeout(() => {
    logger.warn({ event: 'drain_timeout_forcing_exit' });
    process.exit(0);
  }, 30_000);
  
  // Step 5: Close remaining connections
  io.disconnectSockets(true);
  clearTimeout(drainTimeout);
  
  process.exit(0);
});
```
