# Performance Design — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Performance Requirements | `construction/workspace-collaboration/nfr-requirements/performance-requirements.md` | §1 Latency budgets, §2 Throughput, §3 Caching, §4 Resource bounds, §5 Async processing |
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §2.4 Socket.IO config, §3.1 pg-pool, §2.2 Hocuspocus debounce |
| Domain Entities | `construction/workspace-collaboration/functional-design/domain-entities.md` | PresenceStore O(1) operations, CAS persistence pattern |
| Business Logic Model | `construction/workspace-collaboration/functional-design/business-logic-model.md` | Debounced vs explicit persistence, broadcast patterns |

---

## 1. Caching Architecture

### 1.1 Cache Tier Inventory

| Cache | Tier | Technology | Location | TTL | Max Size |
|---|---|---|---|---|---|
| Cognito JWKS | L1 (in-process) | `jose` `createRemoteJWKSet` internal | Node.js heap | 60 minutes | ~10KB (key set) |
| Membership grant (per-socket) | L1 (socket context) | `RealtimePrincipal.role` field | Socket.data | Connection lifetime | Per-connection (negligible) |
| Presence state | L1 (in-process) | `PresenceStore` Map structures | Node.js heap | Ephemeral (30s stale) | ~200 entries max (connections * workspaces) |
| User display name/avatar | L1 (per-connection) | `PresenceState` denormalized fields | Node.js heap | Connection lifetime | Per-connection |
| Hocuspocus document (working copy) | L1 (in-process) | Yjs Y.Doc in Hocuspocus server | Node.js heap | Until last client disconnects + debounce flush | 5MB per document ceiling |

### 1.2 JWKS Cache Design

```typescript
// jose createRemoteJWKSet manages caching internally
const jwks = createRemoteJWKSet(
  new URL(`https://cognito-idp.${region}.amazonaws.com/${userPoolId}/.well-known/jwks.json`),
  {
    cooldownDuration: 30_000,  // 30s cooldown between refetch attempts on unknown kid
    cacheMaxAge: 3_600_000,    // 60 min cache TTL
  }
);
```

**Invalidation triggers**:
- Unknown `kid` in incoming JWT forces immediate cache refresh (one attempt, then cooldown)
- JWKS circuit breaker opens after 3 consecutive fetch failures
- Stale cache (< 24 hours) continues serving during circuit-open state

**Performance impact**: Cache hit avoids 50-200ms network round-trip to Cognito JWKS endpoint. Expected cache hit ratio > 99.9% (key rotation is monthly).

### 1.3 Hocuspocus Document Cache (In-Memory Working Copy)

```
Client A update --> Hocuspocus Y.Doc (in-memory) --> immediate broadcast to room
                                     |
                            debounce timer (2s)
                                     |
                                     v
                          PostgreSQL persist (background)
```

| Parameter | Value | Rationale |
|---|---|---|
| Debounce interval | 2000ms | Batches rapid keystrokes; reduces DB writes from ~10/s/editor to ~0.5/s/editor |
| Max dirty duration | 30s | Safety net; force-flush if debounce never settles (continuous typing) |
| Memory ceiling per doc | 5MB (yjs_state_size check) | Prevents single document from consuming excessive heap |
| Eviction | On last client disconnect (after debounce flush completes) | Hocuspocus destroys Y.Doc after all connections leave |

### 1.4 Cache Miss Costs

| Cache | Miss Cost | Frequency |
|---|---|---|
| JWKS | +50-200ms on handshake | ~1 per key rotation (monthly) + cold start |
| Hocuspocus document | +30-100ms (DB fetch via `onLoadDocument`) | Once per document per task lifetime (loaded on first join) |
| Presence | N/A (no miss; presence is created, not cached) | N/A |

---

## 2. Latency Budget Allocation

### 2.1 Operation-Level Budget Breakdown

#### `workspace.join` (P95 target: 120ms)

| Step | Budget | Implementation |
|---|---|---|
| Extract principal from socket context | < 1ms | In-memory read |
| Workspace existence check (DB) | 10-20ms | `SELECT id, status FROM workspaces WHERE id=$1` (PK lookup) |
| Membership check (DB) | 10-20ms | `SELECT role, status FROM workspace_memberships WHERE workspace_id=$1 AND user_id=$2` (composite PK) |
| Socket.IO room join | < 1ms | In-process Map operation |
| Start revocation observer | < 1ms | RxJS subscription setup |
| Fetch recent chat (DB) | 20-40ms | `SELECT ... FROM workspace_chat_messages WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 50` (index scan) |
| Build RoomSnapshot | 5-10ms | Object construction + presence snapshot |
| **Total P95** | **~120ms** | Within budget |

#### `document.update` (persist + ack) (P95 target: 100ms)

| Step | Budget | Implementation |
|---|---|---|
| Zod validation | < 2ms | Schema validation of DurableDocumentUpdate |
| Role authorization check | < 1ms | In-memory principal.role check |
| Idempotency lookup (DB) | 10-15ms | `SELECT ... FROM workspace_document_persist_log WHERE idempotency_key=$1` (unique index) |
| Document ownership verification (DB) | 10-15ms | `SELECT workspace_id FROM workspace_documents WHERE id=$1` (PK) |
| Yjs merge + encode | 5-20ms | CPU-bound Y.applyUpdate + Y.encodeStateAsUpdate |
| CAS persist (DB) | 20-40ms | `UPDATE workspace_documents SET yjs_state=$1, state_version=state_version+1 WHERE id=$2 AND state_version=$3 RETURNING state_version` |
| Persist log insert | 5-10ms | Concurrent with or after UPDATE (within same transaction) |
| **Total P95** | **~100ms** | Within budget |

#### `document.update` broadcast (P95 target: 50ms)

| Step | Budget | Implementation |
|---|---|---|
| Socket.IO room broadcast | 5-15ms | `server.to(roomId).except(originSocket).emit(...)` |
| Binary frame serialization | 2-5ms | Socket.IO binary encoding of Uint8Array |
| **Total P95** | **~20ms** | Well within 50ms budget |

### 2.2 Measurement Strategy

```typescript
// Pino-based latency measurement at operation boundaries
const measureOperation = (operationName: string) => {
  const start = process.hrtime.bigint();
  return {
    end: (outcome: 'success' | 'error') => {
      const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
      logger.info({
        metric: 'operation_latency',
        operation: operationName,
        duration_ms: durationMs,
        outcome,
      });
      // Emit CloudWatch metric
      metricsClient.putMetricData({
        MetricName: `${operationName}_latency_ms`,
        Value: durationMs,
        Unit: 'Milliseconds',
        Dimensions: [{ Name: 'Percentile', Value: 'raw' }],
      });
    },
  };
};
```

CloudWatch metric math computes P50/P95/P99 from raw values using extended statistics.

---

## 3. Connection Pooling Configuration

### 3.1 PostgreSQL (pg-pool)

```typescript
const poolConfig: PoolConfig = {
  min: 2,                          // Keep 2 warm connections for baseline operations
  max: 10,                         // Ceiling for single-task (20 WS connections * 0.5 concurrency factor)
  idleTimeoutMillis: 30_000,       // Release idle connections after 30s
  connectionTimeoutMillis: 5_000,  // Fail fast if pool exhausted and no connection within 5s
  allowExitOnIdle: false,          // Keep min connections alive (NestJS long-running process)
  maxUses: 7500,                   // Recycle connection after 7500 queries (prevent memory leaks)
  ssl: {
    rejectUnauthorized: true,
    ca: fs.readFileSync('/app/certs/rds-ca-bundle.pem'),
  },
};
```

### 3.2 Pool Sizing Rationale

| Factor | Value | Calculation |
|---|---|---|
| Concurrent WebSocket connections | 20 (load test target) | NFR-PERF-001 |
| DB operations per WS event (average) | 1.5 | Join: 3 queries; update: 2 queries; chat: 1 query; presence: 0 |
| Average DB operation duration | 15ms | P50 for simple PK lookups |
| Peak concurrent DB operations | 6 | 20 connections * 0.3 concurrent event probability |
| Pool headroom | 40% | Safety margin for burst |
| **Required max pool** | 10 | ceil(6 * 1.4) = 9, rounded to 10 |

### 3.3 Overflow Strategy

When all 10 connections are in use and a new query arrives:
1. Request enters pg-pool internal wait queue (max 10 waiters implied by `connectionTimeoutMillis`)
2. If no connection available within 5000ms: `REALTIME_PERSISTENCE_FAILED` returned to client
3. Circuit breaker monitors consecutive pool exhaustion timeouts (threshold: 5)
4. CloudWatch alarm fires if pool utilization > 70% sustained 5 minutes

### 3.4 Connection Health Monitoring

```typescript
// Periodic pool health check (every 30s)
setInterval(async () => {
  const { totalCount, idleCount, waitingCount } = pool;
  logger.info({
    metric: 'db_pool_status',
    total: totalCount,
    idle: idleCount,
    waiting: waitingCount,
    utilization: (totalCount - idleCount) / poolConfig.max,
  });
}, 30_000);
```

---

## 4. Async Processing Design

### 4.1 Hocuspocus Debounced Persistence

```
Edit 1 ─┐
Edit 2 ─┤  (rapid edits within 2s window)
Edit 3 ─┤
         └──> debounce timer starts (2000ms)
                    |
              No new edits for 2s
                    |
                    v
         onStoreDocument fires:
           1. Y.encodeStateAsUpdate(doc)  [CPU: 5-20ms]
           2. DB persist (full snapshot)   [I/O: 20-40ms]
           3. Update state_version         [atomic]
```

**Back-pressure handling for debounced persistence**:
- Hocuspocus internally queues one pending persist per document
- If a new debounce fires while the previous persist is still writing, the newer state supersedes (last-write-wins at document level)
- DB write failure: logged, retried with exponential backoff (1s, 4s, 16s); max 3 retries
- After 3 failures: document marked as "dirty" in metrics; alert fires; manual intervention needed

### 4.2 Explicit Persist (Synchronous Path)

```
Client emit('document.update', payload)
    |
    v
Zod validate --> authz check --> idempotency check
    |                                    |
    | (new)                    (duplicate) --> return cached ack
    v
Y.applyUpdate + Y.encodeStateAsUpdate
    |
    v
BEGIN TRANSACTION
  UPDATE workspace_documents ... WHERE state_version = $expected
  INSERT INTO workspace_document_persist_log ...
COMMIT
    |
    v
Return PersistedUpdateAck to client (only after COMMIT)
    |
    v
Broadcast to room peers (fire-and-forget after ack)
```

### 4.3 Stale Presence Cleanup (Background Timer)

```typescript
// Non-blocking periodic task; runs in event loop idle phase
private readonly CLEANUP_INTERVAL = 10_000; // 10s
private readonly STALE_THRESHOLD = 30_000;  // 30s

onModuleInit() {
  this.cleanupTimer = setInterval(() => {
    const threshold = Date.now() - this.STALE_THRESHOLD;
    const stale = this.presenceStore.findOlderThan(threshold);
    for (const entry of stale) {
      this.presenceStore.remove(entry.connectionId);
      this.broadcastPresence(entry.workspaceId);
    }
  }, this.CLEANUP_INTERVAL);
}
```

### 4.4 Membership Revocation Propagation (Event-Driven)

```typescript
// RxJS Subject for in-process event bus
private readonly revocationSubject = new Subject<RevocationEvent>();

// Observer per connection (started on joinWorkspace)
this.revocationSubject.pipe(
  filter(event => event.workspaceId === principal.workspaceId && event.userId === principal.subject),
  take(1), // Only need one revocation event per connection
).subscribe(async (event) => {
  principal.role = 'REVOKED';
  socket.emit('error', buildRevocationError(event));
  await delay(5000);
  socket.disconnect(true);
});
```

---

## 5. Query Optimization Strategy

### 5.1 Critical Query Index Coverage

| Query Pattern | Table | Index Used | Expected Cost |
|---|---|---|---|
| Membership check (join) | `workspace_memberships` | `pk_workspace_memberships (workspace_id, user_id)` | Index-only scan; < 0.1ms |
| Active member count | `workspace_memberships` | `ix_wm_workspace_active` (partial) | Index-only count; < 1ms |
| Document by ID | `workspace_documents` | `pk_workspace_documents (id)` | PK lookup; < 0.1ms |
| Documents by workspace | `workspace_documents` | `ix_wd_workspace_status` (partial, ACTIVE) | Partial index scan; < 5ms |
| Recent chat (50) | `workspace_chat_messages` | `ix_wcm_workspace_created (workspace_id, created_at DESC)` | Index scan + LIMIT 50; < 10ms |
| Idempotency lookup | `workspace_document_persist_log` | `ux_wd_persist_idempotency (idempotency_key)` | Unique index lookup; < 0.1ms |
| Chat idempotency | `workspace_chat_messages` | `ux_wcm_client_message_id` | Unique index lookup; < 0.1ms |

### 5.2 Batch Query Strategy (Room Join)

The `workspace.join` operation requires multiple data fetches. These are parallelized where dependencies allow:

```typescript
async buildRoomSnapshot(workspaceId: UUID, principal: RealtimePrincipal): Promise<RoomSnapshot> {
  // Parallel fetch: no data dependencies between these queries
  const [memberCount, recentChat, documents] = await Promise.all([
    this.membershipRepo.countActive(workspaceId),          // ~5ms
    this.chatRepo.recent(workspaceId, 50),                 // ~15ms
    this.documentRepo.findActiveByWorkspace(workspaceId),  // ~10ms
  ]);
  
  // In-memory (no DB): presence snapshot
  const presence = this.presenceStore.getForWorkspace(workspaceId);
  
  return { workspaceId, role: principal.role, memberCount, presence, documents, recentChat, serverTime: new Date().toISOString() };
}
```

### 5.3 Pagination Strategy

| Data Type | Strategy | Page Size | Cursor |
|---|---|---|---|
| Chat messages (initial load) | Fixed limit, newest first | 50 | N/A (always latest 50 on join) |
| Chat messages (history scroll) | Cursor-based (keyset) | 50 | `created_at < $cursor_timestamp` |
| Document list | No pagination (< 100 docs/workspace expected) | All active | N/A |
| Persist log (admin/audit) | Cursor-based (keyset) | 100 | `id < $last_id` |

### 5.4 Large Document Handling

Documents approaching the 5MB ceiling require special handling:

| Document Size | Strategy |
|---|---|
| < 1MB | Standard persist; within all latency budgets |
| 1-3MB | Acceptable; P99 latency may reach 200ms (per budget) |
| 3-5MB | Warning metric emitted; suggest document splitting to user |
| > 5MB | Rejected at application layer (`yjs_state_size` check); `VALIDATION_BODY_INVALID` |

---

## 6. Event Loop Protection

### 6.1 CPU-Bound Operation Management

| Operation | CPU Cost | Mitigation |
|---|---|---|
| `Y.encodeStateAsUpdate` (large doc) | 5-50ms | Acceptable for single-task; monitor via event loop lag |
| `Y.applyUpdate` (merge) | 2-20ms | Same; bounded by 1MB max update size |
| Presence store iteration (cleanup) | < 1ms for 200 entries | O(n) but n bounded |
| JSON.stringify for logging | < 1ms per event | Pino async transport offloads serialization |

### 6.2 Event Loop Lag Monitoring

```typescript
// Measures event loop delay using monitorEventLoopDelay (Node.js perf_hooks)
import { monitorEventLoopDelay } from 'node:perf_hooks';

const histogram = monitorEventLoopDelay({ resolution: 20 });
histogram.enable();

setInterval(() => {
  const p50 = histogram.percentile(50) / 1_000_000; // ns to ms
  const p99 = histogram.percentile(99) / 1_000_000;
  logger.info({ metric: 'event_loop_lag', p50_ms: p50, p99_ms: p99 });
  
  if (p99 > 50) {
    logger.warn({ alert: 'event_loop_lag_warning', p99_ms: p99 });
  }
  if (p99 > 500) {
    // Health check degrades; presence throttling activates
    this.degradationController.activatePresenceThrottle();
  }
  
  histogram.reset();
}, 10_000);
```
