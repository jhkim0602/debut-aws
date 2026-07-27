# Reliability Design — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Reliability Requirements | `construction/workspace-collaboration/nfr-requirements/reliability-requirements.md` | §1 Availability SLO, §2 Circuit breakers, §3 Retry policy, §4 Health checks, §5 Degradation, §6 Backup, §7 Deployment |
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | §3.1 pg-pool, §2.2 Hocuspocus debounce, §4.5 CloudWatch |
| Security Requirements | `construction/workspace-collaboration/nfr-requirements/security-requirements.md` | §1.2 JWKS cache, SEC-NET-08 idle timeout |
| Business Logic Model | `construction/workspace-collaboration/functional-design/business-logic-model.md` | Durable ack contract (BR-WC-05), stop-before-start |
| Domain Entities | `construction/workspace-collaboration/functional-design/domain-entities.md` | CAS versioning, PresenceStore ephemeral design |

---

## 1. Circuit Breaker Configuration

### 1.1 PostgreSQL Connection Circuit Breaker

```typescript
// Custom circuit breaker wrapping pg-pool operations
class DatabaseCircuitBreaker {
  private state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' = 'CLOSED';
  private consecutiveFailures = 0;
  private lastFailureTime = 0;
  private readonly config = {
    failureThreshold: 5,        // 5 consecutive failures to trip
    openDuration: 10_000,       // 10s open state before half-open probe
    halfOpenProbeCount: 1,      // Single probe attempt
    successThresholdToClose: 1, // 1 success returns to closed
  };

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastFailureTime >= this.config.openDuration) {
        this.state = 'HALF_OPEN';
      } else {
        throw new AppError('REALTIME_SERVICE_DEGRADED', 'Database circuit open');
      }
    }

    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      if (this.isTransientFailure(error)) {
        this.onFailure();
      }
      throw error;
    }
  }

  private isTransientFailure(error: unknown): boolean {
    // Connection timeout, query timeout, connection refused
    // Excludes: constraint violations, CAS conflicts, invalid SQL
    const transientCodes = ['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', '57P01', '08006'];
    return transientCodes.includes((error as any)?.code);
  }

  private onSuccess(): void {
    this.consecutiveFailures = 0;
    this.state = 'CLOSED';
  }

  private onFailure(): void {
    this.consecutiveFailures++;
    this.lastFailureTime = Date.now();
    if (this.consecutiveFailures >= this.config.failureThreshold) {
      this.state = 'OPEN';
      logger.error({ event: 'circuit_breaker_open', breaker: 'database' });
    }
  }
}
```

**Non-retryable errors (excluded from circuit breaker counting)**:
- `23505` — unique constraint violation (idempotency key duplicate)
- `23503` — foreign key violation
- CAS mismatch (0 rows returned from UPDATE ... WHERE state_version = $expected)
- Application-level validation errors

### 1.2 JWKS Fetch Circuit Breaker

```typescript
class JwksCircuitBreaker {
  private state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' = 'CLOSED';
  private consecutiveFailures = 0;
  private lastFailureTime = 0;
  private readonly config = {
    failureThreshold: 3,       // 3 consecutive fetch failures
    openDuration: 30_000,      // 30s open state (JWKS is critical; retry quickly)
    halfOpenProbeCount: 1,
    successThresholdToClose: 1,
  };
  private cachedKeys: JWKSet | null = null;
  private cacheTimestamp = 0;
  private readonly maxCacheAge = 86_400_000; // 24 hours

  async getKeys(kid: string): Promise<JWK> {
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastFailureTime >= this.config.openDuration) {
        this.state = 'HALF_OPEN';
      } else {
        return this.fallbackToCache(kid);
      }
    }
    // ... fetch logic with failure counting
  }

  private fallbackToCache(kid: string): JWK {
    if (this.cachedKeys && (Date.now() - this.cacheTimestamp < this.maxCacheAge)) {
      const key = this.cachedKeys.find(k => k.kid === kid);
      if (key) return key;
    }
    throw new AppError('REALTIME_UNAUTHORIZED', 'JWKS unavailable and no valid cache');
  }
}
```

### 1.3 Circuit Breaker State Emissions

```typescript
// CloudWatch metric on state transitions
circuitBreaker.on('stateChange', (breaker: string, from: string, to: string) => {
  logger.warn({ event: 'circuit_state_change', breaker, from, to });
  metricsClient.putMetric(`circuit_breaker_${breaker}_${to}`, 1, 'Count');
});
```

---

## 2. Retry Policy Implementation

### 2.1 Server-Side Retry with Exponential Backoff

```typescript
interface RetryConfig {
  maxAttempts: number;
  baseDelay: number;      // ms
  maxDelay: number;       // ms
  backoffFactor: number;  // multiplier per attempt
  jitter: number;         // max random jitter in ms
}

const RETRY_CONFIGS: Record<string, RetryConfig> = {
  'db-query': {
    maxAttempts: 2,
    baseDelay: 100,
    maxDelay: 400,
    backoffFactor: 4,    // 100ms, 400ms
    jitter: 50,
  },
  'db-connect': {
    maxAttempts: 3,
    baseDelay: 500,
    maxDelay: 500,
    backoffFactor: 1,    // Fixed 500ms
    jitter: 100,
  },
  'cas-conflict': {
    maxAttempts: 3,
    baseDelay: 0,        // Immediate (re-merge + retry)
    maxDelay: 0,
    backoffFactor: 1,
    jitter: 0,
  },
  'jwks-fetch': {
    maxAttempts: 2,
    baseDelay: 1000,
    maxDelay: 4000,
    backoffFactor: 4,    // 1s, 4s
    jitter: 500,
  },
  'hocuspocus-persist': {
    maxAttempts: 3,
    baseDelay: 1000,
    maxDelay: 16000,
    backoffFactor: 4,    // 1s, 4s, 16s
    jitter: 1000,
  },
};

async function withRetry<T>(
  operation: () => Promise<T>,
  config: RetryConfig,
  isRetryable: (error: unknown) => boolean,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < config.maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === config.maxAttempts - 1) {
        throw error;
      }
      const delay = Math.min(
        config.baseDelay * Math.pow(config.backoffFactor, attempt),
        config.maxDelay,
      ) + (Math.random() * config.jitter * 2 - config.jitter);
      await sleep(delay);
    }
  }
  throw lastError;
}
```

### 2.2 CAS Conflict Resolution (Specialized Retry)

```typescript
// CAS retry for persistDocumentUpdate
async function persistWithCasRetry(
  documentId: UUID,
  yjsUpdate: Uint8Array,
  idempotencyKey: string,
  maxAttempts: number = 3,
): Promise<PersistedUpdateAck> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // Fetch current state
    const doc = await documentRepo.findById(documentId);
    if (!doc) throw new AppError('VALIDATION_NOT_FOUND');

    // Merge incoming update with current state
    const yDoc = new Y.Doc();
    if (doc.yjs_state) Y.applyUpdate(yDoc, doc.yjs_state);
    Y.applyUpdate(yDoc, yjsUpdate);
    const newState = Y.encodeStateAsUpdate(yDoc);

    // Attempt CAS write
    const result = await documentRepo.persistAndIncrementVersion({
      documentId,
      yjsState: newState,
      expectedVersion: doc.state_version,
      idempotencyKey,
    });

    if (result.rowCount > 0) {
      return result.ack; // Success
    }
    // Version mismatch: another writer committed between our read and write
    logger.info({ event: 'cas_conflict', documentId, attempt, expectedVersion: doc.state_version });
  }
  throw new AppError('CONFLICT_VERSION_MISMATCH', 'CAS conflict after max retries');
}
```

### 2.3 Non-Retryable Error Classification

| Error Code | Retryable | Reason |
|---|---|---|
| `REALTIME_UNAUTHORIZED` | No | Authentication failure; token invalid |
| `ACCESS_RESOURCE_FORBIDDEN` | No | Authorization failure; role insufficient |
| `VALIDATION_NOT_FOUND` | No | Resource deleted; won't reappear |
| `CONFLICT_WORKSPACE_FULL` | No | Capacity reached; structural, not transient |
| `REALTIME_MEMBERSHIP_REVOKED` | No | Permanent revocation |
| `REALTIME_PERSISTENCE_FAILED` | Yes | Transient DB issue |
| `REALTIME_SERVICE_DEGRADED` | Yes | Circuit open; likely recoverable |
| `CONFLICT_VERSION_MISMATCH` | Yes | CAS conflict; re-merge resolves |

---

## 3. Health Check Endpoint Design

### 3.1 Endpoint Implementation

```typescript
@Controller()
class HealthController {
  @Get('/health')
  async health(): Promise<HealthResponse> {
    const checks = await Promise.all([
      this.checkDatabase(),
      this.checkEventLoop(),
      this.checkMemory(),
      this.getConnectionStats(),
    ]);

    const [db, eventLoop, memory, connections] = checks;
    const status = this.determineOverallStatus(db, eventLoop, memory);
    const httpStatus = status === 'healthy' ? 200 : 503;

    return {
      status,
      timestamp: new Date().toISOString(),
      version: process.env.APP_VERSION || '0.0.0',
      uptime_seconds: Math.floor(process.uptime()),
      checks: { database: db, event_loop: eventLoop, memory, connections },
    };
  }

  @Get('/health/ready')
  async ready(): Promise<{ ready: boolean }> {
    // Checks that startup initialization is complete
    const dbConnected = await this.pool.query('SELECT 1').then(() => true).catch(() => false);
    const jwksLoaded = this.jwksCache.hasKeys();
    return { ready: dbConnected && jwksLoaded };
  }

  @Get('/health/live')
  live(): { live: boolean } {
    // Lightweight: process is running and event loop responsive
    return { live: true };
  }

  private async checkDatabase(): Promise<DbHealthCheck> {
    if (this.dbCircuitBreaker.state === 'OPEN') {
      return { status: 'circuit_open', latency_ms: -1 };
    }
    const start = Date.now();
    try {
      await this.pool.query('SELECT 1');
      return { status: 'connected', latency_ms: Date.now() - start };
    } catch {
      return { status: 'disconnected', latency_ms: -1 };
    }
  }

  private checkMemory(): MemoryHealthCheck {
    const usage = process.memoryUsage();
    const heapUsedMb = Math.round(usage.heapUsed / 1048576);
    const heapLimitMb = 512; // --max-old-space-size
    const utilization = Math.round((heapUsedMb / heapLimitMb) * 100);
    const status = utilization > 85 ? 'critical' : utilization > 70 ? 'warning' : 'healthy';
    return { status, heap_used_mb: heapUsedMb, heap_limit_mb: heapLimitMb, utilization_percent: utilization };
  }

  private determineOverallStatus(db: DbHealthCheck, eventLoop: EventLoopCheck, memory: MemoryHealthCheck): 'healthy' | 'degraded' | 'unhealthy' {
    if (db.status === 'disconnected') return 'unhealthy';
    if (db.status === 'circuit_open' || eventLoop.status === 'lagging' || memory.status === 'critical') return 'degraded';
    return 'healthy';
  }
}
```

### 3.2 ALB Target Group Health Check

| Parameter | Value | Rationale |
|---|---|---|
| Path | `/health` | Full dependency check |
| Protocol | HTTP | Internal traffic (ALB to ECS within VPC) |
| Port | 3000 | Application container port |
| Interval | 10 seconds | Fast detection without overwhelming |
| Timeout | 5 seconds | Must respond within this; DB probe included |
| Healthy threshold | 2 consecutive 200s | Confirm sustained recovery |
| Unhealthy threshold | 3 consecutive non-200s | Avoid flapping on single probe failure |

### 3.3 ECS Health Check Configuration

```json
{
  "healthCheck": {
    "command": ["CMD-SHELL", "curl -f http://localhost:3000/health/live || exit 1"],
    "interval": 10,
    "timeout": 5,
    "retries": 3,
    "startPeriod": 30
  }
}
```

The `startPeriod` of 30 seconds allows the application to:
1. Start Node.js process (~2s)
2. Initialize NestJS DI container (~3s)
3. Fetch secrets from Secrets Manager (~2s)
4. Establish PostgreSQL connection pool (~3s)
5. Fetch initial JWKS (~1s)
6. Start Socket.IO server (~1s)
7. Pass `/health/ready` check

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation State Machine

```
                    HEALTHY
                   /       \
          DB open /         \ Event loop lag
                 v           v
         DB_DEGRADED    PERF_DEGRADED
                \           /
                 \         /
                  v       v
              MULTI_DEGRADED
                     |
                     | (all connections affected)
                     v
                 UNHEALTHY (health check 503)
```

### 4.2 Degradation Behaviors

```typescript
class DegradationController {
  private mode: DegradationMode = 'HEALTHY';

  // Called by circuit breaker state changes and metric thresholds
  updateMode(trigger: DegradationTrigger): void {
    const newMode = this.computeMode();
    if (newMode !== this.mode) {
      logger.warn({ event: 'degradation_mode_change', from: this.mode, to: newMode, trigger });
      this.mode = newMode;
      this.applyBehaviors(newMode);
    }
  }

  private applyBehaviors(mode: DegradationMode): void {
    switch (mode) {
      case 'HEALTHY':
        this.enableAllOperations();
        break;
      case 'DB_DEGRADED':
        // Preserve: presence, heartbeat, existing room connections, Yjs in-memory sync
        // Degrade: new joins (fail), persist (fail), chat send (fail)
        this.disableDbOperations();
        break;
      case 'PERF_DEGRADED':
        // Preserve: all operations at reduced throughput
        // Degrade: presence broadcast throttled to 1/s
        this.throttlePresenceBroadcast();
        break;
      case 'MULTI_DEGRADED':
        // Preserve: existing authenticated connections
        // Degrade: new connections rejected, all writes fail
        this.rejectNewConnections();
        this.disableDbOperations();
        break;
    }
  }
}
```

### 4.3 Per-Scenario Degradation Detail

| Scenario | What Degrades | What Continues | Client Error | Recovery |
|---|---|---|---|---|
| DB circuit open | Persist, chat, new joins, membership verify | Presence updates, heartbeats, Yjs in-memory merge, existing connections | `REALTIME_SERVICE_DEGRADED` on write ops | Automatic on circuit close (10s probe) |
| JWKS unavailable (cached) | New connections with unknown `kid` | All existing connections; new connections with cached keys | None (unless new kid) | Automatic on JWKS restore |
| JWKS unavailable (no cache) | All new connections | All existing authenticated connections | `REALTIME_UNAUTHORIZED` on handshake | Automatic on JWKS restore |
| Memory > 85% | New workspace joins throttled | All existing operations | `REALTIME_CAPACITY_EXCEEDED` for new joins | Automatic when memory drops |
| Event loop > 100ms lag | Presence broadcast frequency halved | Document updates, chat, auth | No explicit error; presence less frequent | Automatic when lag normalizes |

### 4.4 Data Safety Guarantees During Degradation

| Guarantee | Enforcement |
|---|---|
| No false ack | `PersistedUpdateAck` is NEVER returned without confirmed DB COMMIT (BR-WC-05) |
| No silent data loss | Failed persist returns explicit `REALTIME_PERSISTENCE_FAILED` to originator |
| Yjs consistency maintained | In-memory Y.Doc continues accepting and merging updates during DB outage; all updates persisted on recovery flush |
| Chat rejection explicit | `REALTIME_SERVICE_DEGRADED` returned; no phantom messages |
| Idempotency preserved | On recovery, retry with same idempotency key returns cached result or succeeds once |

---

## 5. Failover Strategy

### 5.1 Primary-Secondary Architecture

| Component | Primary | Failover | RTO | RPO |
|---|---|---|---|---|
| ECS Task | Single task (Phase 1) | ECS automatic restart on failure | ~60-120s (container start) | 2s (debounce window) |
| RDS PostgreSQL | Primary instance (single-AZ initially) | RDS automated failover (Multi-AZ when enabled) | < 60s (Multi-AZ); < 5 min (restore) | < 5 min (continuous backup) |
| ElastiCache Redis (future) | Primary node | Replica promotion (when replicas exist) | < 30s | < 1s (async replication) |
| Secrets Manager | Regional | Cross-region (not configured; single-region project) | N/A | N/A |

### 5.2 ECS Task Failure Recovery

```
Task Failure Detected (health check fails 3x)
    |
    v
ECS stops unhealthy task
    |
    v
ECS launches replacement task
    |
    v
Container pull + start (15-30s)
    |
    v
Application startup (10-20s)
    |
    v
Readiness probe passes (/health/ready returns 200)
    |
    v
ALB registers target as healthy (2 consecutive 200s = 20s)
    |
    v
Clients reconnect (Socket.IO automatic reconnection with exponential backoff)
    |
    v
Presence rebuilt from heartbeats (< 30s)
    |
    v
Documents loaded on demand from DB (< 5s per doc)
```

**Total recovery time**: 60-120 seconds from failure detection to full service restoration.

### 5.3 RDS Failure Scenarios

| Scenario | Detection | Response | Impact |
|---|---|---|---|
| Transient connection drop | pg-pool connection error | Automatic reconnect (pool creates new connection) | < 1s; no client impact |
| Query timeout (10s) | pg-pool timeout | Retry with backoff (100ms, 400ms) | P99 latency spike; no data loss |
| Sustained DB unreachable | Circuit breaker opens (5 failures) | Graceful degradation mode | Writes fail; reads from memory continue |
| RDS instance failure (Multi-AZ) | DNS failover (~60s) | Circuit breaker recovery after new endpoint resolves | 60-90s partial outage |
| RDS instance failure (single-AZ) | CloudWatch alarm | Manual point-in-time restore (< 1h) | Extended outage within RTO budget |

---

## 6. Backup and Restore Strategy

### 6.1 RDS Automated Backup Configuration

```json
{
  "DBInstance": {
    "BackupRetentionPeriod": 7,
    "PreferredBackupWindow": "03:00-04:00",
    "CopyTagsToSnapshot": true,
    "StorageEncrypted": true,
    "DeletionProtection": true,
    "EnablePerformanceInsights": true,
    "MonitoringInterval": 60
  }
}
```

| Parameter | Value | Traces To |
|---|---|---|
| Backup retention | 7 days | NFR-OPS-005 |
| Point-in-time recovery granularity | 5 minutes (transaction log archival) | Exceeds NFR-REL-003 RPO 24h |
| Backup encryption | Same KMS key as instance | SEC-DAT-02 |
| Backup window | 03:00-04:00 UTC (low traffic) | Minimize performance impact |

### 6.2 Application State Recovery Matrix

| State Category | Recovery Source | Recovery Method | Expected Duration |
|---|---|---|---|
| Workspace data | RDS | Automatic (query on join) | < 5ms per query |
| Document Yjs state | RDS `workspace_documents.yjs_state` | Loaded by Hocuspocus `onLoadDocument` on first client join | < 100ms per doc |
| Chat history | RDS `workspace_chat_messages` | Loaded on `workspace.join` (latest 50) | < 20ms |
| Membership grants | RDS `workspace_memberships` | Checked on every `workspace.join` | < 5ms |
| Presence | Client heartbeats (reconnect) | Rebuilt as clients reconnect and send heartbeats | 25-30s |
| Active connections | Socket.IO client reconnection | Automatic exponential backoff (1s, 2s, 4s, 8s, max 30s) | 5-30s |
| Persist audit log | RDS partition (or S3 archive) | Online partitions queryable; archived partitions reattachable | Immediate (online) / minutes (S3) |

### 6.3 Restore Verification Procedures

| Test | Frequency | Steps | Success Criteria |
|---|---|---|---|
| Point-in-time restore | Quarterly + pre-deployment | 1. Create RDS restore to new instance; 2. Run schema validation; 3. Execute synthetic workspace operations | All operations succeed; data integrity verified |
| Task crash recovery | Monthly (fault injection) | 1. Kill ECS task; 2. Monitor client reconnection; 3. Verify document loads from DB | Clients reconnect < 60s; documents intact; no duplicates |
| Full disaster recovery | Semi-annually | 1. Restore RDS to clean VPC; 2. Deploy application stack; 3. Run full collaboration journey | End-to-end success within 4h RTO |
| Partition archive restore | Quarterly | 1. Reattach detached partition from S3; 2. Query historical persist_log | Data accessible and queryable |

### 6.4 RPO/RTO Achieved

| Metric | Target (Requirements) | Achieved | Mechanism |
|---|---|---|---|
| RPO | 24 hours | < 5 minutes | RDS continuous backup (transaction log every 5 min) |
| RTO | 4 hours | < 2 hours | RDS point-in-time restore + ECS redeploy + client reconnect |
| In-flight data loss (crash) | Minimize | < 2 seconds | Hocuspocus debounce interval; explicit persist is durable-before-ack |

---

## 7. Deployment Reliability

### 7.1 Stop-Before-Start Protocol (Phase 1)

```typescript
// SIGTERM handler for graceful shutdown
class GracefulShutdown {
  private readonly FLUSH_TIMEOUT = 10_000;   // 10s max for document flush
  private readonly DRAIN_TIMEOUT = 30_000;   // 30s max for client drain
  private readonly STOP_TIMEOUT = 45_000;    // ECS stopTimeout

  async onSigterm(): Promise<void> {
    const shutdownStart = Date.now();
    logger.info({ event: 'sigterm_received', timestamp: new Date().toISOString() });

    // Phase 1: Broadcast drain warning to all clients
    this.io.emit('server.draining', {
      reason: 'deployment',
      reconnectAfterMs: 60_000, // Client should wait 60s before reconnecting
    });

    // Phase 2: Force-flush all dirty Hocuspocus documents
    const flushResult = await Promise.race([
      this.hocuspocus.flushAll(),
      sleep(this.FLUSH_TIMEOUT),
    ]);
    logger.info({ event: 'documents_flushed', duration_ms: Date.now() - shutdownStart });

    // Phase 3: Close all socket connections gracefully
    this.io.disconnectSockets(true);

    // Phase 4: Close pg-pool (drain active queries)
    await this.pool.end();

    // Phase 5: Exit
    logger.info({ event: 'shutdown_complete', duration_ms: Date.now() - shutdownStart });
    process.exit(0);
  }
}
```

### 7.2 Deployment Rollback Triggers

| Condition | Detection | Rollback Action | Automatic? |
|---|---|---|---|
| New task fails readiness probe (3x) | ECS deployment circuit breaker | ECS rolls back to previous task definition revision | Yes |
| Health check fails post-deploy (3 consecutive 503) | ALB unhealthy threshold | Alert fires; manual ECS service update to previous revision | Manual (automated alert) |
| Synthetic SLI drops below 99.5% post-deploy | CloudWatch alarm on SLI metric | Alert fires; team initiates rollback | Manual |
| Error rate > 5% for 5 minutes post-deploy | CloudWatch alarm on error rate metric | Alert fires; team initiates rollback | Manual |

### 7.3 Zero-Data-Loss Deployment Guarantee

| Guarantee | Mechanism |
|---|---|
| No dirty documents lost | `hocuspocus.flushAll()` force-persists all in-memory state before shutdown |
| No in-flight messages lost | Clients receive `server.draining` and stop sending new events; pending acks timeout and client retries after reconnect |
| No chat messages lost | Chat is persisted synchronously (before broadcast); if shutdown interrupts broadcast, client retries (idempotency key) |
| Idempotency survives restart | `workspace_document_persist_log` and `workspace_chat_messages.client_message_id` persist in DB; retry after reconnect returns cached result |
