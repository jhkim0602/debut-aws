# Reliability Design — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/nfr-requirements/reliability-requirements.md` §1 (availability SLO), §2 (circuit breakers), §3 (retry policy), §4 (health checks), §5 (degradation), §6 (backup/restore)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` §3.4 (connection resilience), §4.1 (ECS deployment circuit breaker)
- Consumes: `construction/platform-core/nfr-requirements/security-requirements.md` §1.2 (JWKS circuit breaker)
- Consumes: `construction/platform-core/functional-design/business-logic-model.md` §9 (health check logic)

---

## 1. Circuit Breaker Configuration

### 1.1 Circuit Breaker Implementation Pattern

All circuit breakers use a shared `CircuitBreakerService` with configurable thresholds:

```typescript
interface CircuitBreakerConfig {
  name: string;
  failureThreshold: number;     // Failures to trip
  failureWindowMs: number;      // Window to count failures
  openDurationMs: number;       // Time in OPEN before HALF-OPEN
  halfOpenMaxProbes: number;    // Probes before deciding recovery
  onOpen: () => void;           // Callback for metric emission
  onClose: () => void;          // Callback for recovery metric
}

enum CircuitState { CLOSED, OPEN, HALF_OPEN }
```

### 1.2 JWKS Endpoint Circuit Breaker

| Parameter | Value | Behavior |
|---|---|---|
| Name | `jwks-fetch` |  |
| Failure threshold | 3 consecutive failures | Within 30-second window |
| Trip → OPEN | Stop all JWKS fetch attempts | Serve cached keys only |
| OPEN duration | 60 seconds | Wait before probing recovery |
| HALF-OPEN probe | Single JWKS fetch attempt | Success → CLOSED; Failure → OPEN (reset 60s timer) |
| Grace period | 600 seconds (independent of CB) | Cached keys remain valid for 10min after last successful refresh |
| Grace exhausted behavior | If kid not in stale cache → `AUTH_TOKEN_INVALID` | Unknown kid = authentication outage for new key tokens |
| Metrics emitted | `jwks.circuit_breaker.state` (gauge: 0=CLOSED, 1=OPEN, 2=HALF_OPEN) | CloudWatch alarm on state=1 |

**Flow during OPEN state**:
```
JWT arrives with kid: "xyz"
  ├─ kid in stale cache? → YES → verify signature (continue normally)
  └─ kid in stale cache? → NO → return AUTH_TOKEN_INVALID (cannot verify)
```

### 1.3 PostgreSQL Connection Circuit Breaker

| Parameter | Value | Behavior |
|---|---|---|
| Name | `pg-connection` |  |
| Failure threshold | 5 connection acquire timeouts | Within 60-second window |
| Trip → OPEN | Reject ALL new DB requests immediately | Return HTTP 503 `SERVICE_TEMPORARILY_UNAVAILABLE` |
| OPEN duration | 10 seconds | Short: DB issues often transient |
| HALF-OPEN probe | Allow 1 request through | If query succeeds → CLOSED; failure → OPEN |
| Response during OPEN | `{ error: "SERVICE_TEMPORARILY_UNAVAILABLE", retryAfter: 5 }` | Client can retry |
| Metrics | `pg.circuit_breaker.state`, `pg.pool.acquire_timeout_count` | Alarm on state change |

**Rationale for fast OPEN**: PostgreSQL connection pool exhaustion cascades rapidly (all waiting requests pile up, event loop blocks). Fast-fail with 503 prevents memory pressure and allows surviving tasks to handle traffic.

### 1.4 Redis Circuit Breaker

| Parameter | Value | Behavior |
|---|---|---|
| Name | `redis-cache` |  |
| Failure threshold | 3 consecutive command timeouts | Within 15-second window |
| Trip → OPEN | All cache operations return MISS | Fall through to PostgreSQL |
| OPEN duration | 5 seconds | Redis typically recovers fast |
| HALF-OPEN probe | Single GET command (`PING` equivalent) | Success → CLOSED; failure → OPEN |
| Key guarantee | NEVER causes HTTP errors to clients | Degradation (latency) only |
| Metrics | `redis.circuit_breaker.state`, `redis.command.timeout_count` | Alarm on state=1 |

### 1.5 SQS Outbox Relay Circuit Breaker

| Parameter | Value | Behavior |
|---|---|---|
| Name | `sqs-outbox` |  |
| Failure threshold | 3 consecutive batch send failures | Within 60-second window |
| Trip → OPEN | Outbox relay paused | Events accumulate in PostgreSQL (durable) |
| OPEN duration | 30 seconds | SQS issues often regional/transient |
| HALF-OPEN probe | Single-message send | Success → CLOSED (relay resumes); failure → OPEN |
| Key guarantee | NEVER affects request processing | Notifications delayed, not lost |
| Backlog alarm | Outbox table > 1000 unpublished rows | Operator notification |

---

## 2. Retry Policy Design

### 2.1 Retry Configuration by Dependency

```
┌───────────────────────────────────────────────────────────────────┐
│                    Retry Policy Summary                             │
├─────────────┬──────────┬───────────────────┬──────────────────────┤
│ Dependency  │ Max      │ Backoff           │ Jitter               │
│             │ Retries  │ Formula           │                      │
├─────────────┼──────────┼───────────────────┼──────────────────────┤
│ PostgreSQL  │ 3        │ 100 * 2^attempt   │ +/- 25% of delay     │
│             │          │ (100, 200, 400ms) │                      │
├─────────────┼──────────┼───────────────────┼──────────────────────┤
│ Redis       │ 2        │ Fixed 50ms        │ +/- 10ms             │
├─────────────┼──────────┼───────────────────┼──────────────────────┤
│ SQS         │ 3        │ 200 * 2^attempt   │ +/- 50ms             │
│             │          │ (200, 400, 800ms) │                      │
├─────────────┼──────────┼───────────────────┼──────────────────────┤
│ JWKS fetch  │ 2        │ Fixed 500ms       │ None                 │
│             │          │ (3s timeout/req)  │                      │
└─────────────┴──────────┴───────────────────┴──────────────────────┘
```

### 2.2 Non-Retryable Error Classification

| Dependency | Non-Retryable Errors | Immediate Action |
|---|---|---|
| PostgreSQL | `23505` (unique violation), `23514` (check constraint), `40001` (serialization failure) | Return business error (CONFLICT_*, VALIDATION_*) immediately |
| Redis | `WRONGTYPE`, `OOM`, `NOSCRIPT` | Return cache MISS; fall through to PostgreSQL |
| SQS | `InvalidMessageContents`, `QueueDoesNotExist` | Mark event FAILED; emit operator alert; skip to next |
| JWKS | HTTP 404 (endpoint not found) | Critical misconfiguration; log CRITICAL; do not retry |

### 2.3 Idempotency Requirements for Retried Operations

| Operation | Idempotency Mechanism |
|---|---|
| Identity mapping upsert | `INSERT ... ON CONFLICT (cognito_sub) DO UPDATE` — safe to replay |
| Like toggle | `INSERT ... ON CONFLICT (post_id, user_id) DO NOTHING` — safe to replay |
| Counter update | Gated on `inserted.rowCount > 0` — only increments once per logical insert |
| Profile update | `version` CAS — retry with stale version fails with CONFLICT; caller must re-read |
| Outbox event insert | Same TX as business write — if TX commits, event exists; if TX rolls back, event doesn't |
| Notification mark-read | UPDATE is idempotent (already-read remains read) |

### 2.4 Jitter Implementation

```typescript
function calculateDelay(attempt: number, config: RetryConfig): number {
  const baseDelay = config.baseMs * Math.pow(2, attempt);
  const jitterRange = baseDelay * config.jitterFactor; // e.g., 0.25 for 25%
  const jitter = (Math.random() * 2 - 1) * jitterRange;
  return Math.min(baseDelay + jitter, config.maxDelayMs);
}
```

---

## 3. Health Check Endpoint Design

### 3.1 Liveness Probe — `/health/live`

**Purpose**: Is the Node.js process running and accepting HTTP connections?

**Checks**: None (simply responds if the HTTP server is alive).

**Response** (HTTP 200):
```json
{
  "status": "ok",
  "timestamp": "2026-07-27T12:00:00.000Z"
}
```

**Consumer**: ECS container health check (interval 10s, retries 3, timeout 5s).

**Failure behavior**: ECS kills and replaces the container.

### 3.2 Readiness Probe — `/health`

**Purpose**: Can this task process business requests correctly?

**Dependencies checked**:

| Check | Timeout | Critical? | Implementation |
|---|---|---|---|
| PostgreSQL | 500ms | YES | `pool.query('SELECT 1')` with 500ms timeout |
| Redis | 200ms | NO | `redis.ping()` with 200ms timeout |
| JWKS cache | 0ms (memory check) | CONDITIONAL | `lastRefresh < TTL + GRACE (4200s ago)?` |
| SQS | 500ms | NO | `sqs.getQueueUrl({ QueueName })` with 500ms timeout |

**Decision logic**:
```typescript
function computeOverallStatus(checks: CheckResult[]): HealthStatus {
  const pgDown = !checks.find(c => c.name === 'postgresql')?.ok;
  const jwksExpired = checks.find(c => c.name === 'jwks')?.status === 'expired';

  if (pgDown || jwksExpired) return { status: 'error', httpCode: 503 };
  return { status: 'ok', httpCode: 200 };
  // Redis DOWN or SQS DOWN = degraded but still 200
}
```

**Response format** (HTTP 200 — healthy/degraded):
```json
{
  "status": "ok",
  "timestamp": "2026-07-27T12:00:00.000Z",
  "checks": {
    "postgresql": { "status": "up", "responseTime": 12 },
    "redis": { "status": "up", "responseTime": 2 },
    "jwks": { "status": "up", "lastRefresh": "2026-07-27T11:30:00.000Z" },
    "sqs": { "status": "up", "responseTime": 45 }
  }
}
```

**Response format** (HTTP 503 — unhealthy):
```json
{
  "status": "error",
  "timestamp": "2026-07-27T12:00:00.000Z",
  "checks": {
    "postgresql": { "status": "down", "error": "Connection timeout", "responseTime": 500 },
    "redis": { "status": "up", "responseTime": 2 },
    "jwks": { "status": "up", "lastRefresh": "2026-07-27T11:30:00.000Z" },
    "sqs": { "status": "up", "responseTime": 45 }
  }
}
```

**Security**: Health check responses NEVER expose hostnames, IP addresses, credentials, connection strings, or stack traces.

### 3.3 ALB Health Check Behavior

| Scenario | ALB Response | Service Impact |
|---|---|---|
| `/health` returns 200 | Target stays in rotation | Normal |
| `/health` returns 503 (3 consecutive) | Target removed from rotation | Traffic routed to other healthy tasks |
| Task removed + ECS desired count > running | ECS launches replacement | Auto-healing |
| All tasks return 503 | ALB returns 503 to clients | Full outage (counted in SLI) |

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Mode Matrix

| Dependency | Status | Degraded Behavior | User Impact | Detection |
|---|---|---|---|---|
| Redis | DOWN | Identity cache bypass; rate limiting permissive | +30ms auth latency; rate limits not enforced | Circuit breaker state metric |
| SQS | DOWN | Outbox accumulates in PostgreSQL | Notifications delayed (not lost) | Outbox depth metric |
| JWKS endpoint | UNREACHABLE (grace active) | Serve stale cached keys | None for existing key tokens | JWKS fetch failure counter |
| JWKS endpoint | UNREACHABLE (grace expired) | Unknown kid tokens rejected; known kid tokens still work | Some new logins fail | Circuit breaker + grace expiry alarm |
| CloudWatch/ADOT | DOWN | Telemetry silently dropped | Zero (fire-and-forget) | ADOT health check metric |

### 4.2 Degradation Detection and Signaling

Internal response header (stripped before client):
```
X-Degradation-Mode: redis-fallback,sqs-buffering
X-Service-Version: 1.0.0-abc123
```

CloudWatch custom metric:
```
MetricName: platform-core/DegradationMode
Dimensions: Mode={redis-fallback|sqs-buffering|jwks-grace}
Value: 1 (active) or 0 (recovered)
```

### 4.3 Graceful Shutdown (SIGTERM)

When ECS sends SIGTERM (scale-in, deployment, or task replacement):

```typescript
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received; starting graceful shutdown');

  // 1. Stop accepting new connections
  httpServer.close();

  // 2. Flush outbox relay (attempt final batch send)
  await outboxRelay.flush({ timeoutMs: 5000 });

  // 3. Flush telemetry buffer
  await telemetryProvider.shutdown({ timeoutMs: 3000 });

  // 4. Drain PostgreSQL pool (wait for in-flight queries)
  await pgPool.end();

  // 5. Disconnect Redis
  await redis.quit();

  // 6. Exit
  process.exit(0);
});
```

ECS stop timeout: 30 seconds. If graceful shutdown exceeds 30s, SIGKILL terminates the process. The 5s + 3s + pool drain should complete well within budget.

---

## 5. Failover Strategy

### 5.1 ECS Task Failover

| Failure | Detection | Recovery | RTO |
|---|---|---|---|
| Single task crash | Container health check failure (10s interval x 3 retries = 30s) | ECS launches replacement; ALB routes to surviving tasks | < 60s |
| Task OOM kill | ECS event: `OOMKilled` | ECS auto-replaces; surviving tasks handle traffic | < 60s |
| AZ failure | Multiple tasks down simultaneously | ECS spreads replacement across available AZs | < 120s |
| Deployment failure | ECS deployment circuit breaker detects unhealthy new tasks | Automatic rollback to previous task definition revision | < 5 min |

### 5.2 RDS Multi-AZ Failover

| Parameter | Value |
|---|---|
| RDS deployment | Multi-AZ (synchronous standby in different AZ) |
| Failover detection | RDS internal health monitoring |
| Failover mechanism | DNS CNAME flip to standby |
| Application behavior | `pg` pool encounters connection reset; retries with exponential backoff reconnect to new primary |
| RTO | < 120 seconds (AWS documented: typically 60-120s) |
| Data loss | Zero (synchronous replication) |

### 5.3 ElastiCache Failover

| Parameter | Value |
|---|---|
| ElastiCache deployment | Serverless (managed failover) |
| Failover detection | ElastiCache internal |
| Application behavior | `ioredis` auto-reconnect with exponential backoff; cache-aside pattern serves from PostgreSQL during reconnect |
| RTO | < 30 seconds (ElastiCache Serverless SLA) |
| Data loss | Acceptable (cache only; no authoritative data in Redis) |

---

## 6. Backup and Restore Strategy

### 6.1 RDS Automated Backups

| Parameter | Value | Enforcement |
|---|---|---|
| Automated snapshots | Daily (AWS-managed schedule) | RDS configuration |
| Point-in-time recovery | 7-day window (continuous WAL archiving) | RDS configuration |
| Snapshot retention | 7 days | Aligns with NFR-REL-003 (RPO 24h) with safety margin |
| Cross-region | NOT required (single-region constraint) | Project decision |
| Encryption | Same KMS CMK as source RDS instance | Automatic with encrypted RDS |

### 6.2 Recovery Procedures

| Scenario | RPO | RTO | Procedure |
|---|---|---|---|
| Accidental data deletion (user error) | 5 minutes (PITR granularity) | < 4 hours | Restore to new RDS instance at target timestamp; validate data; swap connection config |
| Database corruption | 5 minutes | < 4 hours | Same as above; investigate root cause |
| Complete RDS failure (single-AZ) | 0 (Multi-AZ sync) | < 2 minutes | Automatic failover to standby |
| Schema migration failure | Pre-migration state | < 15 minutes | Execute reverse migration script; verify schema matches pre-migration |
| Application deployment failure | N/A (code, not data) | < 5 minutes | ECS deployment circuit breaker auto-rollback |
| Secret rotation failure | N/A | < 30 minutes | Rotate to new credential in Secrets Manager; task reconnects on next pool error |

### 6.3 Restore Rehearsal Schedule

| Rehearsal | Frequency | Evidence |
|---|---|---|
| RDS PITR restore to ephemeral instance | Quarterly | Restore log + data integrity queries + time measurement |
| ECS deployment rollback | Every deployment (automatic CB) | Deployment event logs |
| Schema migration reverse | Per-migration in CI | CI pipeline pass/fail |
| Full disaster recovery drill | Semi-annually | End-to-end timeline document |

### 6.4 Rollback Decision Matrix

| Trigger | Detection | Action | Approval |
|---|---|---|---|
| Health check failures during deployment | ECS deployment circuit breaker | Automatic rollback | None (automated) |
| p99 latency > 1000ms post-deploy for 5 min | CloudWatch alarm | Manual: revert task definition | Operator |
| 5xx rate > 5% post-deploy for 2 min | CloudWatch alarm | Manual: revert task definition | Operator |
| Data integrity violation post-migration | Smoke test assertions | Execute reverse migration | Project owner |
| Security vulnerability in new code | SAST/dependency scan | Revert and patch | Security reviewer |
