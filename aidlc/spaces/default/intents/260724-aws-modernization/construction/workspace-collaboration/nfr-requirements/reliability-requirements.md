# Reliability Requirements — workspace-collaboration

## Upstream Coverage

| Artifact | Section | Relevance |
|----------|---------|-----------|
| `inception/requirements-analysis/requirements.md` | NFR-REL-001..005 | 99.5% availability, RTO 4h, RPO 24h, rollback evidence, collaboration recovery |
| `inception/requirements-analysis/requirements.md` | NFR-PERF-002 | HTTP 5xx / protocol failure rate < 1% |
| `inception/requirements-analysis/requirements.md` | NFR-MNT-005 | Stable error codes, envelopes, correlation IDs |
| `construction/workspace-collaboration/functional-design/domain-entities.md` | All entities, RealtimeErrorMessage | Error envelope contract, CAS persistence |
| `construction/workspace-collaboration/functional-design/business-rules.md` | BR-WC-05, BR-WC-08, BR-WC-09 | Durable ack before broadcast, single-task, ephemeral presence |
| `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §3.1 PostgreSQL, §2.2 Hocuspocus | Debounced persistence, connection pooling |

---

## 1. Availability Target

### 1.1 Service-Level Objective

| Metric | Target | Measurement Window |
|--------|--------|-------------------|
| Availability | 99.5% per 30-day rolling window | Per NFR-REL-001 SLI definition |
| Allowed downtime | ≤ 3.6 hours per 30 days | Includes deployments (stop-before-start) and unplanned outages |
| SLI definition | Fraction of synthetic collaboration-journey checkpoints (run every 5 minutes) that succeed within timeout | Numerator: successful checks; Denominator: total scheduled checks |

### 1.2 SLI Probe Definition

| Property | Specification |
|----------|--------------|
| Probe type | Synthetic WebSocket client connecting to `/collaboration` namespace |
| Probe interval | Every 5 minutes |
| Probe actions | (1) WSS handshake with valid JWT, (2) `workspace.join` a synthetic workspace, (3) `document.load` a synthetic document, (4) `presence.heartbeat`, (5) graceful disconnect |
| Success criteria | All 5 steps complete within 10 seconds total |
| Failure criteria | Connection refused, handshake timeout (5s), any step returns error code, total duration > 10s |
| Exclusions | Only pre-approved fault-injection training windows (labeled in advance) are excluded from SLI calculation |

### 1.3 Error Budget Allocation

| Cause | Budget Allocation | Notes |
|-------|-------------------|-------|
| Planned deployments (stop-before-start) | ≤ 1.5 hours/month | ~90 seconds per deployment, budget for ~60 deployments/month |
| Unplanned failures | ≤ 2.1 hours/month | Remaining error budget |
| Dependency failures (RDS, network) | Counted against total | No separate carve-out |

### Acceptance Criteria

- PASS: 30-day rolling SLI ≥ 99.5%; synthetic probe operational and emitting metrics; error budget burn rate alerting configured.
- FAIL: SLI below 99.5% for any 30-day window; no synthetic monitoring; error budget consumed without alerting.

---

## 2. Circuit Breaker Settings

### 2.1 PostgreSQL Connection Circuit Breaker

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Failure threshold (consecutive) | 5 consecutive connection failures or timeouts | Rapid detection without false positives from transient network blips |
| Open state duration | 10 seconds | Short; allows fast recovery when DB recovers |
| Half-open: probe count | 1 connection attempt | Single probe to test recovery |
| Half-open: success threshold | 1 success | Return to closed state immediately on recovery |
| Failure definition | Connection timeout (5s), query timeout (10s), or connection refused | Excludes application-level errors (constraint violations, CAS conflicts) |
| Open state behavior | All DB-dependent operations return `REALTIME_SERVICE_DEGRADED`; read-only operations (presence, heartbeat) continue | Graceful degradation per §5 |

### 2.2 JWKS Fetch Circuit Breaker

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Failure threshold | 3 consecutive JWKS fetch failures | Key rotation is infrequent; 3 failures indicate sustained issue |
| Open state duration | 30 seconds | JWKS is critical; retry quickly |
| Half-open: probe count | 1 fetch attempt | Single probe |
| Open state behavior | Use cached JWKS (if available and < 24 hours old); reject new connections if no cached keys available | Degrade gracefully with stale cache |

### 2.3 Health Check Integration

| Circuit State | Health Check Response | ALB Action |
|---------------|----------------------|------------|
| All circuits closed | `200 OK` with `{"status":"healthy","db":"connected","circuits":"closed"}` | Target healthy |
| DB circuit open | `503 Service Unavailable` with `{"status":"degraded","db":"circuit_open","circuits":"db_open"}` | Target unhealthy after 3 consecutive 503s |
| JWKS circuit open (cached keys available) | `200 OK` with `{"status":"degraded","jwks":"circuit_open_cached"}` | Target healthy (existing connections served) |

### Acceptance Criteria

- PASS: Circuit opens within 5 failures (< 30 seconds of sustained failure); half-open probe fires after open duration; circuit closes on first successful probe; health check accurately reflects circuit state.
- FAIL: Circuit never opens (unbounded retries); circuit stays open permanently after recovery; health check reports healthy when DB is unreachable.

---

## 3. Retry Policy

### 3.1 Client-Facing Retry Guidance (via RealtimeErrorMessage)

| Error Code | `retryable` | `recoverableAction` | Client Retry Guidance |
|------------|-------------|---------------------|----------------------|
| `REALTIME_UNAUTHORIZED` | false | `REAUTHENTICATE` | Obtain new JWT; reconnect |
| `REALTIME_PERSISTENCE_FAILED` | true | `RETRY` | Retry with same idempotency key |
| `REALTIME_SERVICE_DEGRADED` | true | `RESUME_LATER` | Wait 5-10 seconds; retry or reconnect |
| `ACCESS_RESOURCE_FORBIDDEN` | false | (none) | Do not retry; user lacks permission |
| `VALIDATION_NOT_FOUND` | false | (none) | Resource deleted; do not retry |
| `CONFLICT_VERSION_MISMATCH` | true | `RETRY` | Re-fetch state vector; merge and retry |
| `CONFLICT_WORKSPACE_FULL` | false | (none) | Capacity reached; do not retry |
| `REALTIME_MEMBERSHIP_REVOKED` | false | `RECONNECT` | Membership revoked; reconnect to re-evaluate |

### 3.2 Server-Side Retry Policy (Internal Operations)

| Operation | Max Retries | Backoff | Jitter | Timeout per Attempt |
|-----------|-------------|---------|--------|---------------------|
| PostgreSQL query (transient failure) | 2 | Exponential: 100ms, 400ms | ±50ms random | 10 seconds |
| PostgreSQL connection acquire | 3 | Fixed: 500ms | ±100ms random | 5 seconds (pg-pool `connectionTimeoutMillis`) |
| CAS conflict (`state_version` mismatch) | 3 | Immediate (re-merge + retry) | None | 10 seconds total |
| JWKS fetch | 2 | Exponential: 1s, 4s | ±500ms random | 5 seconds per attempt |
| Hocuspocus `onStoreDocument` (debounced persist) | 3 | Exponential: 1s, 4s, 16s | ±1s random | 10 seconds per attempt |

### 3.3 Idempotency Guarantees

| Operation | Idempotency Key | Behavior on Retry |
|-----------|-----------------|-------------------|
| `persistDocumentUpdate` | `DurableDocumentUpdate.idempotencyKey` | Returns existing `PersistedUpdateAck` without re-applying |
| `chat.send` | `PostChatCommand.client_message_id` | Returns existing message without duplicate insert |
| `workspace.join` | N/A (idempotent by nature) | Returns current `RoomSnapshot`; no side effects |
| `presence.update` | N/A (last-write-wins) | Overwrites previous state; no conflict |

### Acceptance Criteria

- PASS: Retries resolve transient DB failures within P99 latency budget; CAS conflicts resolved within 3 attempts; idempotency keys prevent duplicate side effects; client receives correct `retryable` and `recoverableAction` for all error codes.
- FAIL: Retries exhaust without recovery notification; CAS conflicts cause infinite retry loops; duplicate messages or document updates created by retry; incorrect retry guidance to clients.

---

## 4. Health Check Endpoints

### 4.1 Endpoint Specification

| Endpoint | Method | Purpose | Response Time Target |
|----------|--------|---------|---------------------|
| `/health` | GET | ALB target group health check | ≤ 50 ms (P99) |
| `/health/ready` | GET | Startup readiness probe (ECS) | ≤ 100 ms |
| `/health/live` | GET | Liveness probe (ECS) | ≤ 10 ms |

### 4.2 `/health` Response Contract

```json
{
  "status": "healthy | degraded | unhealthy",
  "timestamp": "2026-07-27T10:00:00.000Z",
  "version": "1.0.0",
  "uptime_seconds": 3600,
  "checks": {
    "database": {
      "status": "connected | disconnected | circuit_open",
      "latency_ms": 5
    },
    "event_loop": {
      "status": "healthy | lagging",
      "lag_ms": 2
    },
    "memory": {
      "status": "healthy | warning | critical",
      "heap_used_mb": 256,
      "heap_limit_mb": 512,
      "utilization_percent": 50
    },
    "connections": {
      "active_websockets": 15,
      "active_rooms": 8
    }
  }
}
```

### 4.3 Health Check Decision Matrix

| Condition | `/health` Status | HTTP Code | ALB Action |
|-----------|-----------------|-----------|------------|
| All checks pass | `healthy` | 200 | Target healthy |
| DB latency > 100ms but connected | `healthy` | 200 | Target healthy (latency is performance, not health) |
| DB circuit open | `degraded` | 503 | Unhealthy after 3 consecutive |
| Event loop lag > 500ms | `degraded` | 503 | Unhealthy after 3 consecutive |
| Memory > 85% utilization | `degraded` | 503 | Unhealthy after 3 consecutive |
| DB disconnected + circuit closed (transient) | `unhealthy` | 503 | Unhealthy after 2 consecutive |
| Process starting (not yet connected to DB) | Not ready | 503 on `/health/ready` | ECS waits; does not route traffic |

### 4.4 ALB Health Check Configuration

| Parameter | Value |
|-----------|-------|
| Path | `/health` |
| Protocol | HTTP |
| Port | 3000 (application port) |
| Interval | 10 seconds |
| Timeout | 5 seconds |
| Healthy threshold | 2 consecutive 200s |
| Unhealthy threshold | 3 consecutive non-200s |

### Acceptance Criteria

- PASS: Health endpoint responds within 50ms; accurately reflects DB, memory, and event loop state; ALB deregisters unhealthy task within 30 seconds of sustained failure; readiness probe prevents traffic before DB connection established.
- FAIL: Health endpoint exceeds timeout causing false unhealthy; reports healthy when DB unreachable; no readiness gating (traffic before ready).

---

## 5. Graceful Degradation Behaviors

### 5.1 Degradation Modes

| Failure Scenario | Degraded Capability | Preserved Capability | Client Notification |
|------------------|--------------------|--------------------|---------------------|
| PostgreSQL unreachable (circuit open) | Document persistence, chat persistence, membership verification for new joins | Presence updates/heartbeats, existing room memberships (cached in principal), Yjs real-time sync (in-memory) | `REALTIME_SERVICE_DEGRADED` with `recoverableAction: RESUME_LATER` on write operations |
| JWKS endpoint unreachable (cached keys available) | New connections with unknown `kid` | Existing connections, new connections verifiable with cached keys | No client impact if keys cached |
| JWKS endpoint unreachable (no cached keys) | All new connections rejected | Existing authenticated connections continue | `REALTIME_UNAUTHORIZED` on new handshake attempts |
| High memory pressure (warning threshold) | New workspace joins throttled | Existing sessions continue normally | `REALTIME_CAPACITY_EXCEEDED` for new joins |
| Event loop saturation (lag > 100ms) | Presence broadcast frequency reduced (throttled to 1/s) | Document updates, chat, authentication | No explicit notification; presence updates less frequent |
| Single document persistence failure | That document's explicit persist | All other documents and operations | `REALTIME_PERSISTENCE_FAILED` for affected document only |

### 5.2 Degradation Recovery

| Recovery Trigger | Action | Client Effect |
|------------------|--------|---------------|
| DB circuit closes (half-open probe succeeds) | Resume all DB operations; flush queued Hocuspocus debounced writes | Pending writes succeed; no client action needed |
| JWKS cache refreshed | Resume normal key validation | New connections accepted again |
| Memory drops below warning | Resume accepting new joins | Throttle lifted |
| Event loop lag normalizes | Resume full-frequency presence | Presence updates resume normal rate |

### 5.3 Data Safety During Degradation

| Guarantee | Mechanism |
|-----------|-----------|
| No silent data loss | All failed persist operations return explicit error to originator |
| No false ack | `PersistedUpdateAck` is NEVER sent without confirmed DB commit (BR-WC-05) |
| Yjs state consistency | In-memory Yjs document continues merging updates during DB outage; persisted on recovery |
| Chat messages | Rejected during DB outage with `REALTIME_SERVICE_DEGRADED`; client retries after recovery |
| Membership changes | Not processed during DB outage; existing grants honored from cached principal |

### Acceptance Criteria

- PASS: Service continues accepting WebSocket connections and processing real-time events during transient DB outage (< 30s); no false acks; explicit error codes for all degraded operations; full recovery within 10 seconds of dependency restoration.
- FAIL: Service crashes on DB outage; false acks sent during degradation; silent data loss; no recovery after dependency restoration.

---

## 6. Backup and Restore Requirements

### 6.1 Database Backup

| Parameter | Specification | Traces To |
|-----------|---------------|-----------|
| Backup method | RDS automated snapshots + continuous backup (point-in-time recovery) | NFR-REL-003 (RPO ≤ 24h) |
| Backup frequency | Continuous (transaction log archival every 5 minutes to S3) | Exceeds 24h RPO requirement |
| Retention period | 7 days (per NFR-OPS-005) | Operational log and backup retention |
| RPO achieved | ≤ 5 minutes (point-in-time recovery granularity) | Significantly exceeds 24h requirement |
| RTO for database restore | ≤ 1 hour (RDS point-in-time restore to new instance) | Within NFR-REL-002 4-hour RTO budget |
| Cross-region backup | Not required (single region per project constraints) | Project constraint: one AWS account, one primary Region |

### 6.2 Application State Recovery

| State | Recovery Method | Recovery Time | Data Loss Window |
|-------|----------------|---------------|------------------|
| Yjs document state | Load from PostgreSQL `workspace_documents.yjs_state` on task start | < 5 seconds per document (loaded on demand) | Up to 2 seconds (Hocuspocus debounce interval) |
| Chat messages | Already persisted synchronously; no recovery needed | 0 | 0 (synchronous write) |
| Workspace/membership | Already in PostgreSQL; no recovery needed | 0 | 0 |
| Presence state | Rebuilt from client heartbeats after reconnection | ≤ 30 seconds (heartbeat + stale timeout) | All presence lost (ephemeral by design) |
| Active connections | Clients reconnect automatically (Socket.IO reconnection with backoff) | ≤ 30 seconds (client reconnection) | In-flight events during crash |

### 6.3 Restore Verification

| Test Scenario | Frequency | Success Criteria |
|---------------|-----------|------------------|
| Point-in-time restore to clean RDS instance | Quarterly (minimum); before each shared-environment deployment | Restored DB passes schema validation; synthetic workspace operations succeed |
| Task crash + restart recovery | Monthly fault injection | All clients reconnect within 60s; documents load correctly from DB; no duplicate messages |
| Full disaster recovery (new VPC + RDS restore) | Semi-annually | End-to-end collaboration journey passes within 4-hour RTO window |
| Partition archive restore (persist_log from S3) | Quarterly | Archived partition reattaches; historical data queryable |

### Acceptance Criteria

- PASS: RPO ≤ 5 minutes demonstrated via point-in-time restore test; RTO ≤ 1 hour demonstrated via restore drill; task restart causes ≤ 2 seconds of unpersisted edit loss; all restore tests documented with evidence.
- FAIL: Backup not configured or not verified; restore exceeds 4-hour RTO; more than 2 seconds of committed edits lost on crash; no restore drill evidence.

---

## 7. Deployment Reliability

### 7.1 Stop-Before-Start Deployment (Phase 1)

| Step | Duration | Client Impact |
|------|----------|---------------|
| ECS initiates new deployment | 0s | None yet |
| Running task receives SIGTERM | 0s | Drain begins |
| Task broadcasts `server.draining` | < 1s | Clients know to expect disconnect |
| Task force-flushes all dirty Hocuspocus documents | ≤ 10s | Persists unsaved edits |
| Task closes all sockets | ≤ 30s after SIGTERM | Clients disconnected; begin reconnection attempts |
| Old task terminated | 45s (ECS `stopTimeout`) | Old task gone |
| New task starts | Variable (container pull + startup) | No service available |
| New task passes readiness probe | ≤ 30s after start | ALB routes traffic |
| Clients reconnect | ≤ 30s after readiness | Service restored |

**Total expected downtime per deployment**: 60-120 seconds

### 7.2 Deployment Rollback

| Trigger | Action | Duration |
|---------|--------|----------|
| New task fails readiness probe (3 consecutive) | ECS rolls back to previous task definition | ≤ 3 minutes |
| Health check fails after deployment (unhealthy threshold) | Manual or automated rollback via ECS service update | ≤ 5 minutes |
| Synthetic probe SLI drops below threshold post-deploy | Alert + manual rollback decision | Human-dependent |

### 7.3 Database Migration Rollback

| Type | Strategy |
|------|----------|
| Additive migration (new column, new table) | No rollback needed; backward-compatible |
| Destructive migration (column removal, type change) | Two-phase: deploy code that handles both schemas, then migrate, then remove old-schema code in next deploy |
| Data migration (backfill, partition) | Reverse migration script tested in isolated validation window before shared-environment execution |

### Acceptance Criteria

- PASS: Deployment downtime ≤ 120 seconds; no data loss during deployment (dirty documents flushed); rollback achievable within 5 minutes; database migrations reversible or backward-compatible.
- FAIL: Deployment causes > 3 minutes downtime; dirty documents lost during deployment; rollback not possible or takes > 15 minutes; irreversible migration deployed without evidence of validation.

---

## Review

All requirements trace to NFR-REL-001 (99.5% availability SLI), NFR-REL-002 (RTO 4h), NFR-REL-003 (RPO 24h), NFR-REL-004 (rollback verification), NFR-REL-005 (collaboration recovery after reconnect), NFR-PERF-002 (< 1% failure rate), and NFR-MNT-005 (stable error codes). The reliability design respects the single-task constraint (BR-WC-08) while providing measurable availability targets, explicit degradation behaviors, and tested recovery paths.

Verdict: READY
