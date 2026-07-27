# Performance Requirements — workspace-collaboration

## Upstream Coverage

| Artifact | Section | Relevance |
|----------|---------|-----------|
| `inception/requirements-analysis/requirements.md` | NFR-PERF-001..005 | System-wide performance targets; collaboration concurrency (20 simultaneous WS connections) |
| `inception/requirements-analysis/requirements.md` | NFR-MNT-005 | Error envelopes with correlation IDs; no silent failures |
| `construction/workspace-collaboration/functional-design/domain-entities.md` | All entities, Socket.IO event schema | Defines operations that require latency budgets |
| `construction/workspace-collaboration/functional-design/business-rules.md` | BR-WC-05, BR-WC-08, BR-WC-09 | Durable ack ordering, single-task constraint, ephemeral presence |
| `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §2.4 Socket.IO, §3.1 PostgreSQL | Transport config, connection pool bounds |

---

## 1. Latency Budgets

All latencies measured server-side from event receipt to response emit (excluding network RTT). Measured under NFR-PERF-001 steady-state load (20 concurrent WebSocket connections, 100 web sessions).

| Operation | P50 | P95 | P99 | Notes |
|-----------|-----|-----|-----|-------|
| Socket.IO handshake + JWT verification | ≤ 80 ms | ≤ 150 ms | ≤ 300 ms | Includes JWKS cache hit; cache miss adds up to 200 ms (acceptable during key rotation) |
| `workspace.join` (membership check + room snapshot) | ≤ 50 ms | ≤ 120 ms | ≤ 250 ms | Includes DB membership query + presence snapshot + recent 50 chat messages |
| `document.load` (full Yjs state fetch) | ≤ 30 ms | ≤ 100 ms | ≤ 200 ms | For documents up to 1 MB; linearly proportional for larger docs up to 5 MB ceiling |
| `document.update` (persist + ack) | ≤ 40 ms | ≤ 100 ms | ≤ 200 ms | CAS write + idempotency check; includes DB round-trip |
| `document.update` broadcast to peers | ≤ 15 ms | ≤ 50 ms | ≤ 100 ms | After ack; in-process fan-out to room members (single-task) |
| `chat.send` (persist + broadcast) | ≤ 30 ms | ≤ 80 ms | ≤ 150 ms | Idempotent insert + room broadcast |
| `presence.update` broadcast | ≤ 5 ms | ≤ 15 ms | ≤ 30 ms | In-memory only; no DB I/O |
| `presence.heartbeat` processing | ≤ 2 ms | ≤ 5 ms | ≤ 10 ms | Timestamp update in PresenceStore map |
| Health check endpoint (`/health`) | ≤ 10 ms | ≤ 30 ms | ≤ 50 ms | DB connectivity probe + memory check |

### Acceptance Criteria

- PASS: All P95 targets met during a 30-minute steady-state load test with 20 concurrent WebSocket connections performing the approved operation mix.
- FAIL: Any P95 target exceeded for more than 3 consecutive 1-minute measurement windows.

---

## 2. Throughput Targets

| Metric | Target | Rationale |
|--------|--------|-----------|
| Concurrent WebSocket connections | 20 (NFR-PERF-001 mandatory), capacity headroom to 50 | Mandatory load test target from requirements |
| Yjs document updates per second (aggregate) | 200 updates/s sustained | 20 active editors at ~10 updates/s each (keystroke-level CRDT) |
| Chat messages per second (aggregate) | 20 msg/s sustained | Peak burst scenario across all active workspaces |
| Presence heartbeats per second | 20 heartbeats / 25s interval = ~1/s per connection | Fire-and-forget; minimal processing |
| Room join/leave operations per second | 10 ops/s sustained | Connection churn during active collaboration period |
| Handshake authentications per second | 5 auth/s sustained | New connections during peak usage |

### Acceptance Criteria

- PASS: All throughput targets sustained for 30 minutes without error rate exceeding 1% or latency P95 breach.
- FAIL: Throughput target not reached before resource saturation (CPU > 80%, memory > 85%, or connection pool exhaustion).

---

## 3. Caching Requirements

| Cache | Strategy | TTL | Invalidation | Storage |
|-------|----------|-----|--------------|---------|
| Cognito JWKS public keys | In-process LRU | 60 minutes | Immediate refresh on unknown `kid` during verification | jose library internal cache |
| Workspace membership grant | Per-socket context | Connection lifetime | Invalidated by `WorkspaceMembershipPort.observeRevocation` event; re-checked on reconnect | RealtimePrincipal.role field |
| Document list per workspace | Not cached (DB query) | N/A | Always fresh on `workspace.join` | PostgreSQL query result |
| Recent chat messages (room join) | Not cached (DB query) | N/A | Always fresh; latest 50 fetched on join | PostgreSQL query result |
| Presence state | In-process PresenceStore | Ephemeral (30s stale timeout) | Removed on disconnect or heartbeat timeout | PresenceStore Map |
| User display name + avatar (presence) | Per-connection denormalization | Connection lifetime | Stale until reconnect (acceptable for display-only) | PresenceState fields |

### Acceptance Criteria

- PASS: JWKS cache hit ratio > 99% under steady state; presence store lookup O(1); no DB queries for presence operations.
- FAIL: JWKS fetched on every handshake; presence operations hitting PostgreSQL.

---

## 4. Resource Bounds

| Resource | Limit | Enforcement |
|----------|-------|-------------|
| PostgreSQL connection pool | min: 2, max: 10 | pg-pool configuration; queue overflow returns `REALTIME_PERSISTENCE_FAILED` |
| Event loop lag | Warning at 100 ms, critical at 500 ms | pino-based metric emission; health check degrades |
| Heap memory | Warning at 384 MB, hard limit 512 MB (Fargate task: 1024 MB) | `--max-old-space-size=512`; OOM triggers ECS task restart |
| Socket.IO `maxHttpBufferSize` | 1 MB (1,048,576 bytes) | Rejects payloads exceeding limit with transport error |
| Maximum Yjs document size | 5 MB (yjs_state_size check) | Application rejects `persistDocumentUpdate` when resulting state > 5 MB |
| Maximum concurrent rooms (workspaces) per task | 50 | Application-level guard; returns `REALTIME_CAPACITY_EXCEEDED` |
| Maximum connections per workspace room | 50 (matches `workspaces.max_members`) | Enforced by membership capacity check |
| Stale presence timer interval | 10 seconds | setInterval; prunes entries with lastHeartbeatAt > 30s ago |
| Socket.IO ping interval / timeout | 25s / 20s | Transport-level keepalive; dead connections detected within 45s |
| Correlation ID propagation overhead | < 1 ms per operation | UUID generation + context attachment |

### Acceptance Criteria

- PASS: Under steady-state load, connection pool utilization < 70%, heap < 70% of limit, event loop lag P99 < 50 ms.
- FAIL: Connection pool exhaustion causing client errors; OOM restart during normal operation; event loop lag > 100 ms sustained.

---

## 5. Async Processing Requirements

| Process | Model | Behavior |
|---------|-------|----------|
| Yjs persistence (Hocuspocus `onStoreDocument`) | Debounced async (2-second debounce after last update) | Batches rapid edits; persists merged state; does NOT block real-time broadcast |
| Explicit `persistDocumentUpdate` (client-initiated) | Synchronous DB write with CAS | Blocks client until ack; guarantees durability before client proceeds (BR-WC-05) |
| Stale presence cleanup | Periodic timer (10s interval) | Non-blocking; runs in event loop idle phase |
| Membership revocation propagation | Event-driven (async observable) | `observeRevocation` emits; handler sets REVOKED + schedules disconnect |
| `workspace_document_persist_log` partition archival | Scheduled background job (monthly) | S3 upload of detached partitions; non-blocking to real-time operations |
| Chat message broadcast | Fire-and-forget after DB insert | Insert succeeds -> immediate broadcast to room; no delivery guarantee to offline members |

### Acceptance Criteria

- PASS: Debounced persistence does not block real-time event processing; explicit persist ack returned within P95 latency budget; stale presence purged within 40 seconds of disconnect.
- FAIL: Debounced persistence starves event loop; explicit persist blocks other socket events; ghost presence entries persist beyond 60 seconds.

---

## Review

All requirements trace to NFR-PERF-001 (20 concurrent WS connections), NFR-PERF-002 (P95 500ms application API), NFR-PERF-005 (internal vs external latency separation), NFR-REL-005 (collaboration persistence after reconnect), and NFR-MNT-005 (error envelopes). Targets are specific to the single-task deployment model (BR-WC-08) and Node.js 20 / Socket.IO 4.x / Hocuspocus 2.x stack decisions.

Verdict: READY
