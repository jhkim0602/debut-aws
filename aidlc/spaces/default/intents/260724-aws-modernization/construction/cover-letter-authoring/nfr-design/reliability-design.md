# Reliability Design — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/nfr-requirements/reliability-requirements.md` (99.5% SLO, circuit breakers, retry policies, health checks, graceful degradation, backup/restore, failure modes, chaos tests)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` (RDS Multi-AZ, Bedrock fallback strategy, Secrets Manager rotation)
- Consumes: `construction/cover-letter-authoring/functional-design/business-logic-model.md` (error classification, idempotency store, stream lifecycle)
- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` (CASCADE constraints, revision invariants)

---

## 1. Circuit Breaker Configuration

### 1.1 Bedrock Circuit Breaker (Per-Model)

Two independent circuit breakers — one for Haiku, one for Sonnet — since model-specific outages should not affect the other model:

```typescript
// Circuit breaker configuration
interface BedrockCircuitBreakerConfig {
  model: 'haiku' | 'sonnet';
  
  // CLOSED → OPEN trigger
  failureThreshold: 5;              // 5 consecutive failures trips immediately
  failureRateThreshold: 0.50;      // OR 50% failure rate in window
  failureRateMinCalls: 10;         // minimum 10 calls before rate applies
  failureRateWindow: 60_000;       // 60 second sliding window
  
  // OPEN state
  openDuration: 30_000;            // 30 seconds open before probing
  
  // HALF-OPEN state
  halfOpenProbeInterval: 10_000;   // 1 probe request every 10 seconds
  halfOpenSuccessThreshold: 3;     // 3 consecutive successes to close
  
  // Failure classification
  failureCodes: [
    'TIMEOUT',                     // Bedrock did not respond within 30s
    'SERVICE_UNAVAILABLE',         // HTTP 503 from Bedrock
    'INTERNAL_SERVER_ERROR',       // HTTP 500 from Bedrock
    'CONNECTION_REFUSED',          // Network unreachable
    'TLS_ERROR',                   // TLS handshake failure
  ];
  // NOT failures (do not trip circuit):
  // - THROTTLED (429): handled by backoff, not circuit break
  // - CONTENT_FILTERED: client input issue
  // - CONTEXT_LENGTH_EXCEEDED: client input issue
  // - VALIDATION_ERROR (400): programming error
}
```

**State machine**:

```
        5 consecutive failures
        OR 50% rate (10+ calls)
CLOSED ─────────────────────────▶ OPEN
   ▲                                │
   │   3 consecutive                │  30s timer expires
   │   probe successes              ▼
   └──────────────────────────── HALF-OPEN
                                    │
                                    │  probe fails
                                    ▼
                                  OPEN (reset 30s timer)
```

### 1.2 Database Circuit Breaker

```typescript
interface DatabaseCircuitBreakerConfig {
  // CLOSED → OPEN trigger
  failureThreshold: 3;              // 3 consecutive connection failures
  failureRateThreshold: 0.30;      // OR 30% failure rate (pool acquire failures)
  failureRateWindow: 30_000;       // 30 second window
  failureRateMinCalls: 5;
  
  // OPEN state
  openDuration: 10_000;            // 10 seconds (DB issues are often brief)
  
  // HALF-OPEN state
  halfOpenProbeInterval: 5_000;    // Probe every 5 seconds
  halfOpenProbeQuery: 'SELECT 1';  // Lightweight health check
  halfOpenSuccessThreshold: 2;     // 2 successes to close
  
  // Failure classification
  failureCodes: [
    'CONNECTION_REFUSED',
    'CONNECTION_RESET',
    'POOL_ACQUIRE_TIMEOUT',       // 5s acquire timeout exceeded
    'AUTH_FAILURE',               // Credential rotation issue
  ];
  // NOT failures:
  // - STATEMENT_TIMEOUT: query-specific, not systemic
  // - CONSTRAINT_VIOLATION: programming error, not DB issue
  // - DEADLOCK (40P01): handled by retry, not circuit break
}
```

### 1.3 Circuit Breaker Impact Matrix

| Circuit State | CRUD Endpoints | AI Coaching (affected model) | AI Coaching (other model) |
|--------------|---------------|------------------------------|--------------------------|
| Bedrock Haiku OPEN | Normal operation | Immediate `AI_PROVIDER_UNAVAILABLE` error SSE event | Unaffected |
| Bedrock Sonnet OPEN | Normal operation | REFINE mode falls back to Haiku (if Haiku closed) | DIRECTION/DRAFT unaffected |
| Bedrock BOTH OPEN | Normal operation | Immediate error SSE event for all coaching | N/A |
| Database OPEN | 503 `SERVICE_UNAVAILABLE` with `Retry-After: 10` | 503 (cannot verify ownership without DB) | Same |

### 1.4 Circuit Breaker Observability

```typescript
// Metrics emitted on state transitions
metrics.gauge('cover_letter.circuit.bedrock_haiku.state', stateToNumber(state));
metrics.gauge('cover_letter.circuit.bedrock_sonnet.state', stateToNumber(state));
metrics.gauge('cover_letter.circuit.db.state', stateToNumber(state));

// Counters for trip events
metrics.counter('cover_letter.circuit.bedrock_haiku.trips');
metrics.counter('cover_letter.circuit.bedrock_sonnet.trips');
metrics.counter('cover_letter.circuit.db.trips');

// State values: CLOSED=0, HALF_OPEN=1, OPEN=2
```

---

## 2. Retry Policy

### 2.1 Bedrock ConverseStream Retry

```typescript
class BedrockRetryPolicy {
  // Per BR-CL-10: one transparent retry BEFORE first token only
  readonly maxRetries = 1;
  readonly initialBackoff = 1_000;  // 1 second
  readonly maxBackoff = 3_000;      // 3 seconds
  readonly jitter = 500;            // +/- 500ms

  shouldRetry(error: BedrockError, context: RetryContext): boolean {
    // NEVER retry after first token sent to client
    if (context.firstTokenSent) return false;
    
    // NEVER retry if already retried once
    if (context.attemptCount >= this.maxRetries) return false;
    
    // Only retry transient errors
    return ['TIMEOUT', 'SERVICE_UNAVAILABLE', 'THROTTLED'].includes(error.code);
  }

  getDelay(attemptCount: number): number {
    const base = Math.min(
      this.initialBackoff * Math.pow(2, attemptCount),
      this.maxBackoff
    );
    const jitter = (Math.random() - 0.5) * 2 * this.jitter;
    return base + jitter;
  }
}
```

**Total time budget**: 30s (first attempt) + 3s (backoff) + 30s (retry) + 3s (overhead) = 66s max before client sees error.

### 2.2 Database Retry

```typescript
class DatabaseRetryPolicy {
  readonly maxRetries = 2;
  readonly delays = [100, 500];     // Fixed delays: 100ms, then 500ms
  readonly jitter = 50;             // +/- 50ms

  shouldRetry(error: PgError, context: RetryContext): boolean {
    if (context.attemptCount >= this.maxRetries) return false;
    
    const retryableCodes = [
      'CONNECTION_REFUSED',
      'CONNECTION_RESET', 
      '40P01',              // Deadlock detected
      '57P01',              // Admin shutdown (during failover)
    ];
    
    return retryableCodes.includes(error.code);
  }

  // NON-retryable (fail immediately):
  // - 23505: Unique constraint violation
  // - 23503: FK constraint violation  
  // - 23514: CHECK constraint violation
  // - 42601: Syntax error (programming bug)
  // - 28P01: Authentication failure (after credential re-fetch)
}
```

### 2.3 Secrets Manager Retry

```typescript
class SecretsManagerRetryPolicy {
  readonly maxRetries = 3;
  readonly baseBackoff = 500;   // 500ms
  readonly maxBackoff = 5_000;  // 5 seconds
  
  // Startup behavior: retry aggressively; crash if all fail
  // Runtime rotation: force re-fetch once on auth failure; crash if second fetch fails
}
```

### 2.4 Retry Metrics

| Metric | Type | Labels |
|--------|------|--------|
| `cover_letter.retry.bedrock.attempts` | Counter | `model`, `error_code` |
| `cover_letter.retry.bedrock.exhausted` | Counter | `model`, `error_code` |
| `cover_letter.retry.db.attempts` | Counter | `error_code` |
| `cover_letter.retry.db.exhausted` | Counter | `error_code` |
| `cover_letter.retry.secrets.attempts` | Counter | - |

---

## 3. Health Check Endpoint Design

### 3.1 Endpoint Specification

| Endpoint | Path | Purpose | Auth | Exposed Via |
|----------|------|---------|------|-------------|
| Liveness | `GET /health/live` | Process is running | None | ALB (not used for traffic routing) |
| Readiness | `GET /health/ready` | Can serve traffic | None | ALB target group health check |
| Module Health | `GET /health/modules/cover-letter-authoring` | Module-specific diagnostics | None | Internal only (not routed by ALB) |

### 3.2 Readiness Check Implementation

```typescript
@Controller('health')
export class HealthController {
  @Get('live')
  liveness(): { status: string } {
    return { status: 'UP' }; // If this responds, process is alive
  }

  @Get('ready')
  async readiness(): Promise<HealthResponse> {
    const dbCheck = await this.checkDatabase();
    const bedrockHaikuCheck = this.checkBedrockCircuit('haiku');
    const bedrockSonnetCheck = this.checkBedrockCircuit('sonnet');

    const overall = this.computeOverallStatus(dbCheck, bedrockHaikuCheck, bedrockSonnetCheck);

    return {
      status: overall,
      timestamp: new Date().toISOString(),
      version: process.env.APP_VERSION ?? 'unknown',
      checks: {
        database: dbCheck,
        bedrock_haiku: bedrockHaikuCheck,
        bedrock_sonnet: bedrockSonnetCheck,
      },
    };
  }

  private async checkDatabase(): Promise<CheckResult> {
    const start = Date.now();
    try {
      await db.execute(sql`SELECT 1`);
      const latency = Date.now() - start;
      if (latency > 5000) return { status: 'DOWN', latency_ms: latency };
      if (latency > 1000) return { status: 'DEGRADED', latency_ms: latency };
      return { status: 'UP', latency_ms: latency };
    } catch {
      return { status: 'DOWN', latency_ms: Date.now() - start };
    }
  }

  private checkBedrockCircuit(model: string): CheckResult {
    const state = this.circuitBreaker.getState(model);
    switch (state) {
      case 'CLOSED': return { status: 'UP' };
      case 'HALF_OPEN': return { status: 'DEGRADED' };
      case 'OPEN': return { status: 'DOWN' };
    }
  }

  private computeOverallStatus(...checks: CheckResult[]): OverallStatus {
    const dbCheck = checks[0]; // Database is always first
    if (dbCheck.status === 'DOWN') return 'DOWN';  // DB down = unready
    if (checks.some(c => c.status === 'DEGRADED')) return 'DEGRADED';
    if (checks.some(c => c.status === 'DOWN')) return 'DEGRADED'; // AI down = degraded (not unready)
    return 'UP';
  }
}
```

### 3.3 ALB Health Check Configuration

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Path | `/health/ready` | Verifies DB connectivity before routing traffic |
| Protocol | HTTP | Internal traffic; TLS terminated at ALB |
| Port | 3000 | Application listen port |
| Interval | 15 seconds | Balance detection speed vs health check load |
| Timeout | 5 seconds | Allows DB probe to complete |
| Healthy threshold | 2 consecutive passes | Avoid premature registration |
| Unhealthy threshold | 3 consecutive failures | Tolerate brief blips (e.g., DB connection cycling) |
| Success codes | 200 | Only fully ready (status=UP or DEGRADED) serves traffic |

**Key decision**: `DEGRADED` status (AI provider down, DB slow) returns HTTP 200 — the instance still serves CRUD traffic. Only `DOWN` status (DB unreachable) returns non-200, causing ALB deregistration.

### 3.4 Response Format

```json
{
  "status": "DEGRADED",
  "timestamp": "2026-07-27T12:00:00.000Z",
  "version": "1.2.3",
  "checks": {
    "database": { "status": "UP", "latency_ms": 3 },
    "bedrock_haiku": { "status": "UP" },
    "bedrock_sonnet": { "status": "DOWN" }
  }
}
```

HTTP status codes: `UP` or `DEGRADED` → 200; `DOWN` → 503.

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Hierarchy

```
                    Full Service (all components UP)
                              │
                    Bedrock Sonnet DOWN
                              │
                              ▼
                    REFINE coaching falls back to Haiku
                    (quality trade-off; DIRECTION/DRAFT unaffected)
                              │
                    Bedrock Haiku DOWN
                              │
                              ▼
                    ALL AI coaching unavailable
                    CRUD fully operational
                    Users can still write manually
                              │
                    Database connection degraded (slow)
                              │
                              ▼
                    Elevated latency; requests still succeed
                    Background jobs paused
                              │
                    Database DOWN
                              │
                              ▼
                    TOTAL SERVICE UNAVAILABLE (503)
```

### 4.2 Degradation Behaviors by Component

| Failed Component | What Still Works | What Degrades | User Experience |
|-----------------|-----------------|---------------|----------------|
| Bedrock Sonnet only | CRUD, DIRECTION coaching, DRAFT coaching | REFINE coaching quality (falls back to Haiku) | Slightly lower quality AI refinement suggestions |
| Bedrock both models | All CRUD, manual writing, question progress, complete flow | AI coaching entirely | User writes manually; no AI suggestions; can still complete cover letters |
| Single ECS instance | Full service via surviving instance | Reduced capacity (single instance handles all traffic) | Slightly elevated latency under peak; auto-scaling replaces |
| DB connection pool pressure | Read operations (cached plans) | Write latency; new connection creation | Brief delays on writes; 503 if acquire timeout hit |
| Secrets Manager unavailable | Running process (cached credentials) | New process starts fail | Zero impact on running instances; new tasks fail to launch |

### 4.3 Degradation Communication

Every degraded response includes actionable guidance:

```json
// AI coaching unavailable
{
  "type": "error",
  "operationId": "...",
  "error": {
    "code": "AI_PROVIDER_UNAVAILABLE",
    "message": "AI coaching is temporarily unavailable. You can continue writing your cover letter manually. AI coaching will be restored automatically.",
    "retryable": true,
    "retryAfter": 30
  }
}

// Service temporarily unavailable (DB down)
{
  "code": "SERVICE_TEMPORARILY_UNAVAILABLE",
  "message": "The service is temporarily unavailable. Please try again in a few seconds. Your data is safe.",
  "correlationId": "...",
  "retryable": true
}
```

---

## 5. Failover Strategy

### 5.1 Compute Failover (ECS)

| Scenario | Detection | Recovery | RTO |
|----------|-----------|----------|-----|
| Single task crash | ALB health check fails (3 x 15s = 45s) | ALB deregisters task; routes to healthy task; ECS launches replacement | <60s to route away; <90s for replacement |
| Single AZ failure | All tasks in AZ fail health checks | Traffic routes to surviving AZ; ECS launches replacements in healthy AZ | <60s |
| Task OOM kill | ECS task exits with OOM exit code | ECS auto-replaces; monitoring alerts on repeated OOM | <90s per replacement |

### 5.2 Database Failover (RDS Multi-AZ)

```
Normal Operation:
  App (AZ-a, AZ-b) ──write/read──▶ RDS Primary (AZ-a)
                                           │
                                    sync replication
                                           │
                                           ▼
                                    RDS Standby (AZ-b)

During Failover:
  App ──connection error──▶ [RDS DNS update: 30-120s]
  App ──retry (DB circuit half-open)──▶ RDS New Primary (AZ-b, promoted)
```

| Phase | Duration | Application Behavior |
|-------|----------|---------------------|
| Failure detection | <30s | Connection errors; DB circuit breaker trips |
| DNS propagation | 30-60s | All new connections fail; circuit stays open |
| Standby promotion | 60-120s | New connections succeed; circuit enters half-open |
| Full recovery | <120s total | Circuit closes after 2 successful health probes |

**Application handling during failover**:
- Connection pool marks dead connections as invalid
- `maxLifetimeMillis: 1800000` ensures stale connections rotate within 30 min
- On `CONNECTION_RESET`: immediate pool invalidation of that connection
- DB circuit breaker opens after 3 connection failures → 503 responses
- After DNS propagates: half-open probes succeed → circuit closes → normal operation

### 5.3 Bedrock Failover

| Scenario | Behavior |
|----------|----------|
| Single model unavailable | Circuit opens for that model; other model unaffected |
| Sonnet unavailable | REFINE mode falls back to Haiku (degraded quality, not failure) |
| Haiku unavailable | DIRECTION/DRAFT mode fails; Sonnet still available for REFINE |
| Both models unavailable | All AI coaching returns immediate error; CRUD unaffected |
| Region-level Bedrock outage | Same as both models; cross-region inference profile available as future upgrade |

---

## 6. Backup and Restore Strategy

### 6.1 RDS Automated Backups

| Parameter | Configuration | Rationale |
|-----------|--------------|-----------|
| Backup window | 03:00-04:00 UTC daily | Lowest traffic period |
| Retention period | 7 days | Multiple restore points; exceeds 24h RPO |
| PITR granularity | 5 minutes | WAL archiving every 5 min; supports precise recovery |
| Snapshot encryption | AWS KMS (same key as storage encryption) | Encrypted backups for compliance |
| Cross-AZ | Automatic (Multi-AZ replication) | Standby has full copy |

### 6.2 RPO and RTO Targets

| Scenario | RPO (max data loss) | RTO (time to restore) | Method |
|----------|--------------------|-----------------------|--------|
| Instance failure | 0 (no data loss) | <90s | ECS auto-replacement |
| AZ failure | 0 (synchronous Multi-AZ) | <120s | Automatic RDS failover |
| Logical corruption (bad data) | ≤5 min (PITR) | <4h (NFR-REL-002) | PITR to pre-corruption timestamp |
| Accidental deletion (user) | ≤5 min (PITR) | <1h | PITR + selective SQL restore |
| Full database loss | ≤24h (daily snapshot) | <4h (NFR-REL-002) | Restore from latest snapshot + PITR |

### 6.3 Recovery Priority by Data Type

| Data | Priority | Recovery Notes |
|------|----------|---------------|
| `user_cover_letters` | CRITICAL | Must restore with correct `revision` for CAS integrity |
| `cover_letter_questions` | CRITICAL | Must be consistent with parent (same transaction boundary) |
| `cover_letter_ai_drafts` | LOW | Ephemeral (24h TTL); acceptable to lose; users regenerate |
| `idempotency_keys` | LOW | Loss means brief non-idempotent window (24h TTL); acceptable |
| SSE stream state | N/A | Process memory; clients reconnect |

### 6.4 Restore Validation Procedure

```
Monthly Backup Restore Rehearsal:
1. Restore latest snapshot to isolated RDS instance
2. Run data integrity checks:
   a. FK constraint validation (pg_catalog query)
   b. CHECK constraint validation
   c. Partial unique index consistency (active flag)
   d. Revision monotonicity check (no gaps)
3. Connect application to restored instance
4. Run synthetic CRUD journey (create → add questions → save progress → complete)
5. Verify AI coaching stream initiates (Bedrock connectivity from test env)
6. Document: time-to-restore, data consistency, application functionality
7. Destroy test instance

Success Criteria:
- Restore completes within 4h (NFR-REL-002 RTO)
- All integrity checks pass
- Application serves traffic on restored data
- Zero data inconsistencies found
```

### 6.5 Rollback Strategy

| Scenario | Rollback Method | Validation |
|----------|----------------|-----------|
| Bad code deployment | ECS service: update to previous task definition revision | Health checks pass; synthetic journey succeeds within 5 min |
| Bad schema migration | Execute down migration (`drizzle-kit down`); verify schema state | `drizzle-kit check` passes; application starts and serves traffic |
| Bad background job (data corruption) | PITR to pre-job timestamp; replay only correct operations | Row counts match pre-job state; affected data manually verified |
| Infrastructure change (IaC) | CDK rollback to previous stack version | All resources operational; application health checks pass |

---

## 7. Failure Mode Summary

| Failure Mode | Probability | Impact | MTTR | Auto-Recovery |
|-------------|-------------|--------|------|---------------|
| Single ECS task crash | Medium | Low | <90s | YES (ECS auto-replace) |
| RDS Multi-AZ failover | Low | Medium | <120s | YES (automatic promotion) |
| Bedrock degradation (throttle) | Medium | Low | <30s | YES (circuit breaker) |
| Bedrock outage (prolonged) | Low | Low | Variable | YES (circuit; CRUD unaffected) |
| Connection pool exhaustion | Low | High | <30s | YES (timeout + recycle) |
| Secrets rotation failure | Very Low | High | <5 min | PARTIAL (auto re-fetch; may need restart) |
| Memory leak (OOM) | Low | Medium | <90s | YES (ECS replaces; investigation needed) |
| Network partition (app-DB) | Very Low | High | Variable | YES if transient (circuit + retry) |

---

## 8. Chaos Engineering Test Plan

| Test | Injection Method | Expected Behavior | Pass Criteria |
|------|-----------------|-------------------|--------------|
| Instance kill | `aws ecs stop-task --reason "chaos-test"` | ALB deregisters; traffic shifts; zero data loss | Zero 5xx after 30s deregistration |
| DB connection drop | `SELECT pg_terminate_backend(pid) FROM pg_stat_activity` | Pool reconnects; brief 503 burst (<5s) | Error rate returns to 0% within 30s |
| Bedrock latency injection | Mock adapter with 25s delay | Streams timeout; circuit opens; CRUD unaffected | CRUD P95 unchanged; streams emit error event |
| Memory pressure | Allocate arrays until 90% heap | GC pressure; latency increase; no crash | No OOM below 1024 MB limit; recovers after release |
| Full DB unavailability (30s) | Security group deny rule on port 5432 | Circuit opens; 503 for all requests; auto-recovery | 503 during outage; recovery within 30s of SG restore |
| Secrets Manager unavailable | Deny IAM permission temporarily | Running instance unaffected (cached); new tasks fail | Running instance continues; alert fires for new task failures |

**Frequency**: Quarterly in isolated validation environment. Results documented with timestamps, metrics snapshots, and remediation actions for any unexpected behaviors.
