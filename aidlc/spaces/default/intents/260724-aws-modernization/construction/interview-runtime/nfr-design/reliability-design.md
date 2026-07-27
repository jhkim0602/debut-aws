# Reliability Design — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Reliability Requirements | `construction/interview-runtime/nfr-requirements/reliability-requirements.md` |
| Tech Stack Decisions | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |
| Business Logic Model | `construction/interview-runtime/functional-design/business-logic-model.md` |
| Domain Entities | `construction/interview-runtime/functional-design/domain-entities.md` |

---

## 1. Circuit Breaker Configuration

### 1.1 Implementation Library

Custom lightweight implementation using asyncio (no external library required for 6 dependencies):

```python
import asyncio
import time
from enum import Enum
from dataclasses import dataclass, field

class CircuitState(Enum):
    CLOSED = "closed"
    OPEN = "open"
    HALF_OPEN = "half_open"

@dataclass
class CircuitBreakerConfig:
    failure_threshold: int          # Consecutive failures to trip
    failure_rate_threshold: float   # Failure rate in window to trip (0.0-1.0)
    failure_rate_window_s: float    # Window for rate calculation
    half_open_after_s: float        # Time in OPEN before probing
    success_threshold: int          # Consecutive successes to close
    probe_jitter_s: float = 2.0    # Random jitter on probe timing (prevents thundering herd)
```

### 1.2 Per-Dependency Configuration

| Dependency | failure_threshold | failure_rate_threshold | failure_rate_window_s | half_open_after_s | success_threshold |
|---|---|---|---|---|---|
| Bedrock (plan generation) | 3 | 0.50 | 60 | 30 | 2 |
| Bedrock (turn evaluation) | 3 | 0.50 | 60 | 30 | 2 |
| Transcribe Streaming | 3 | N/A (consecutive only) | 60 | 30 | 2 |
| Polly | 3 | 0.50 | 60 | 20 | 2 |
| D2 platform-api | 3 | N/A (consecutive 5xx only) | 60 | 60 | 2 |
| RDS PostgreSQL | 5 | N/A (consecutive conn failures) | 30 | 10 | 3 |

### 1.3 Circuit Breaker Behavior by State

```
CLOSED (normal operation):
    |
    [Request passes through to dependency]
    |
    +-- Success: reset consecutive failure counter
    +-- Failure: increment counter; check thresholds
            |
            +-- threshold reached -> transition to OPEN
    |
    v
OPEN (fast-fail mode):
    |
    [All requests immediately return PROVIDER_UNAVAILABLE]
    [No outbound calls to dependency]
    |
    [After half_open_after_s + random(0, probe_jitter_s)]:
    |
    v
HALF_OPEN (probing):
    |
    [Allow exactly 1 probe request through]
    |
    +-- Probe succeeds: increment success counter
    |       +-- success_threshold reached -> transition to CLOSED
    |       +-- else: allow next probe after half_open_after_s
    +-- Probe fails: immediately transition back to OPEN
```

### 1.4 Anti-Thundering-Herd Probe Jitter

When multiple ECS tasks have the same circuit tripped, their half-open probes must not fire simultaneously (would amplify load on a recovering dependency):

```python
async def _schedule_probe(self):
    """Schedule probe with jitter to prevent thundering herd across tasks."""
    jitter = random.uniform(0, self.config.probe_jitter_s)
    await asyncio.sleep(self.config.half_open_after_s + jitter)
    self._state = CircuitState.HALF_OPEN
```

### 1.5 Circuit Breaker Metrics

| Metric | Emission | Alarm |
|---|---|---|
| `circuit_breaker.state_change` | On every state transition | OPEN state for > 5 minutes on any dependency |
| `circuit_breaker.failure_count` | Per failure in CLOSED state | > 10 failures/5min for any dependency |
| `circuit_breaker.probe_result` | Per probe in HALF_OPEN | 3 consecutive probe failures (dependency not recovering) |
| `circuit_breaker.time_in_open_ms` | On transition OPEN -> HALF_OPEN | P95 > 120s (dependency recovery too slow) |

---

## 2. Retry Policy

### 2.1 Retry Configuration Table

| Operation | Max Retries | Backoff Strategy | Jitter | Per-Attempt Timeout | Non-Retryable Conditions |
|---|---|---|---|---|---|
| Bedrock InvokeModel (plan) | 1 | Fixed 2s | +/- 500ms | 30s | 400 Bad Request, 403 Forbidden, circuit OPEN |
| Bedrock InvokeModel (eval) | 1 | Fixed 1s | +/- 300ms | 15s | 400, 403, circuit OPEN |
| Transcribe stream creation | 2 | Exponential (1s, 2s) | +/- 500ms | 10s | 400, 403, circuit OPEN |
| Polly SynthesizeSpeech | 1 | Fixed 1s | +/- 300ms | 5s | 400, 403, circuit OPEN |
| S3 PutObject | 2 | Exponential (500ms, 1s) | +/- 200ms | 10s | 403, checksum mismatch (client error) |
| D2 report submission | 1 | Fixed 2s | +/- 500ms | 5s | 400, 403, 409, circuit OPEN |
| PostgreSQL query | 1 | Fixed 100ms | None | 5s | Constraint violation, auth failure |
| Secrets Manager read | 2 | Exponential (1s, 2s) | +/- 300ms | 5s | 403 (IAM issue, not transient) |

### 2.2 Retry Implementation

```python
import asyncio
import random
from typing import TypeVar, Callable, Awaitable

T = TypeVar("T")

async def retry_with_backoff(
    operation: Callable[[], Awaitable[T]],
    max_retries: int,
    backoff_base_s: float,
    backoff_strategy: Literal["fixed", "exponential"],
    jitter_s: float,
    timeout_s: float,
    non_retryable: set[type[Exception]],
    circuit_breaker: CircuitBreaker | None = None,
) -> T:
    last_exception: Exception | None = None

    for attempt in range(max_retries + 1):
        if circuit_breaker and circuit_breaker.state == CircuitState.OPEN:
            raise ProviderUnavailableError(circuit_breaker.dependency_name)

        try:
            result = await asyncio.wait_for(operation(), timeout=timeout_s)
            if circuit_breaker:
                circuit_breaker.record_success()
            return result
        except tuple(non_retryable) as e:
            raise  # Do not retry client errors
        except Exception as e:
            last_exception = e
            if circuit_breaker:
                circuit_breaker.record_failure()

            if attempt < max_retries:
                if backoff_strategy == "fixed":
                    delay = backoff_base_s
                else:  # exponential
                    delay = backoff_base_s * (2 ** attempt)
                jitter = random.uniform(-jitter_s, jitter_s)
                await asyncio.sleep(max(0, delay + jitter))

    raise RetryExhaustedError(last_exception)
```

### 2.3 Idempotency Guarantees

| Operation | Idempotency Key | Safe to Retry |
|---|---|---|
| Bedrock InvokeModel | Deterministic input (same prompt = same semantic request) | Yes (no side effects) |
| S3 PutObject | Same object key + checksum | Yes (overwrite is identical) |
| D2 report submission | `report_job_id` (BR-IR-27) | Yes (D2 deduplicates by job_id) |
| PostgreSQL CAS UPDATE | version guard | Yes (fails gracefully if already applied) |
| Nonce INSERT | UNIQUE constraint on nonce | Yes (fails if already exists = replay = correct) |

---

## 3. Health Check Endpoint Design

### 3.1 Liveness: GET /health

```python
@app.get("/health", response_model=HealthResponse)
async def health_check():
    """Lightweight liveness probe. Verifies event loop is responsive."""
    return HealthResponse(
        status="healthy",
        timestamp=datetime.utcnow().isoformat() + "Z",
        version=settings.app_version,
        uptime_seconds=int(time.monotonic() - app.state.start_time),
    )
```

**ALB Configuration**:
- Path: `/health`
- Interval: 30s
- Timeout: 5s
- Healthy threshold: 2 consecutive 200
- Unhealthy threshold: 3 consecutive non-200
- Detection time: 90s (3 x 30s)

**Event Loop Watchdog** (detects deadlocked coroutines):
```python
async def event_loop_watchdog():
    """If this coroutine cannot execute, the event loop is stalled."""
    while True:
        app.state.last_watchdog_tick = time.monotonic()
        await asyncio.sleep(1)

# In health check:
if time.monotonic() - app.state.last_watchdog_tick > 5:
    return JSONResponse(
        status_code=503,
        content={"status": "unhealthy", "reason": "event_loop_stalled"}
    )
```

### 3.2 Readiness: GET /ready

```python
@app.get("/ready", response_model=ReadinessResponse)
async def readiness_check():
    """Deep dependency check. Returns 503 if critical deps are unreachable."""
    checks = {}

    # Critical (must pass for readiness)
    checks["database"] = await check_database()
    checks["secrets"] = await check_secrets_cached()

    # Non-critical (degraded OK)
    checks["s3"] = await check_s3()

    all_critical_up = all(
        checks[k]["status"] == "up"
        for k in ["database", "secrets"]
    )

    return ReadinessResponse(
        status="ready" if all_critical_up else "not_ready",
        timestamp=datetime.utcnow().isoformat() + "Z",
        checks=checks,
    ), 200 if all_critical_up else 503
```

**Dependency checks**:
```python
async def check_database() -> dict:
    start = time.perf_counter_ns()
    try:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        latency = (time.perf_counter_ns() - start) / 1_000_000
        return {"status": "up", "latency_ms": round(latency, 1)}
    except Exception as e:
        return {"status": "down", "error": type(e).__name__}

async def check_secrets_cached() -> dict:
    """Secrets are cached in-memory; check cache validity."""
    if app.state.signing_key_cache.current is not None:
        return {"status": "up", "cached": True}
    return {"status": "down", "error": "signing_key_not_loaded"}

async def check_s3() -> dict:
    start = time.perf_counter_ns()
    try:
        async with aioboto3_session.client("s3") as s3:
            await s3.head_bucket(Bucket=settings.audio_bucket)
        latency = (time.perf_counter_ns() - start) / 1_000_000
        return {"status": "up", "latency_ms": round(latency, 1)}
    except Exception as e:
        return {"status": "degraded", "error": type(e).__name__}
```

### 3.3 Metrics: GET /metrics (VPC-only)

- Prometheus exposition format
- Protected by middleware checking `X-Forwarded-For` against VPC CIDR
- Includes: active sessions, connection count, circuit breaker states, pool utilization, retry counts

---

## 4. Graceful Degradation Behaviors

### 4.1 Degradation Matrix

| Dependency Failure | Impact Scope | Degraded Behavior | Client Protocol Message | Auto-Recovery |
|---|---|---|---|---|
| Bedrock (plan gen) | New sessions only | Return HTTP 503 with `retry_after_seconds: 30` | N/A (HTTP response) | Circuit breaker probe -> close |
| Bedrock (evaluation) | Active turn only | Mark turn FAILED; send text-only evaluation fallback; advance to next turn | `{ type: "turn.evaluation_failed", fallback_text: "..." }` | Retry on next turn; failed turn remains FAILED |
| Transcribe | Active turn only | Cannot transcribe; send error with skip option | `{ type: "turn.stt_unavailable", action: "SKIP_OR_RETRY" }` | Circuit breaker recovery |
| Polly | Feedback delivery | Deliver evaluation as text WS message instead of TTS audio | `{ type: "turn.tts_unavailable", text_feedback: "..." }` | Next turn attempts TTS again |
| S3 | Audio storage | Buffer chunks in-memory (max 5 MiB); if full, turn fails | `{ type: "storage.degraded" }` | Buffer drains on S3 recovery |
| RDS | All operations | WebSocket stays open but cannot progress; HTTP returns 503 | `{ type: "service.degraded" }` | Multi-AZ failover (30-60s) |
| D2 API | Report submission only | Session completes normally; report job deferred | No client impact | Retry on next ready check |

### 4.2 Degradation Priority Hierarchy

```
Priority 1 (NEVER sacrifice):
    Completed turn data (transcripts + evaluations in PostgreSQL)
    -> These are the user's confirmed work product

Priority 2 (Protect actively):
    Active WebSocket connections during transient failures
    -> Keep connection alive; send degradation notifications

Priority 3 (Best effort):
    Session progression (allow skipping failed steps)
    -> User can skip a failed turn and continue interview

Priority 4 (Acceptable loss):
    Audio recording completeness
    -> If S3 is down, audio for current turn may be lost
    -> User is informed; turn can be retried
```

### 4.3 Degradation State Machine (Per Session)

```
NORMAL -- [any dependency fails] --> DEGRADED
    |                                     |
    |                                     +-- Track which dependency is down
    |                                     +-- Apply degraded behavior from matrix
    |                                     +-- Continue session where possible
    |                                     |
    |   [dependency recovers]             |
    +<------------------------------------+
    |
    +-- NORMAL (circuit breaker closes; full functionality restored)
```

---

## 5. Failover Strategy

### 5.1 RDS Multi-AZ Failover

```
Primary RDS Instance (AZ-a)
    |
    [Synchronous replication]
    |
    v
Standby RDS Instance (AZ-b)

Failover Trigger:
    - Primary instance failure
    - AZ-a outage
    - Manual failover (maintenance)

Failover Timeline:
    t=0:     Primary failure detected (AWS automated)
    t=15-30s: DNS endpoint switches to standby
    t=30-60s: Applications reconnect via DNS
    
Application Behavior:
    - asyncpg pool detects connection failure
    - pool_pre_ping=True catches stale connections
    - New connection attempts resolve to new primary
    - In-flight transactions (uncommitted) are lost
    - All committed data is preserved (synchronous replication)
```

### 5.2 ECS Task Failover

```
Task A fails (crash, OOM, unresponsive)
    |
    v
ALB detects unhealthy (3 x 30s health checks = 90s)
    |
    v
ALB stops routing new requests to Task A
Active WebSocket connections on Task A drop immediately
    |
    v
ECS auto-scaling launches replacement task (~90s to healthy)
    |
    v
Affected sessions transition to PAUSED (lease expires in 30s)
    |
    v
Clients reconnect to remaining healthy tasks (Task B, C, ...)
    |
    v
Sessions resume from PostgreSQL checkpoint with zero data loss for completed turns
```

### 5.3 Whole-Service Recovery

| Scenario | Recovery Path | RTO |
|---|---|---|
| Single task crash | Surviving tasks serve all sessions; replacement launches automatically | 0s for healthy tasks; 90s for replacement |
| All tasks crash | Auto-scaling launches min=2 tasks from scratch | < 5 minutes |
| RDS primary failure | Multi-AZ automatic promotion | 30-60 seconds |
| Deployment failure | ECS circuit breaker rolls back to previous task definition | < 5 minutes |
| Region outage | Out of scope (single-region architecture per project constraint) | N/A |

---

## 6. Backup and Restore Strategy

### 6.1 RDS Automated Backups

| Parameter | Value |
|---|---|
| Automated backup | Enabled |
| Backup retention | 7 days |
| Backup window | 03:00-04:00 UTC |
| Point-in-time recovery | Enabled (5-minute granularity) |
| Multi-AZ | Enabled |
| Storage encryption | KMS (aws/rds) |
| Manual pre-deployment snapshot | Before every schema migration |

### 6.2 RPO/RTO Targets

| Scenario | RPO (max data loss) | RTO (max downtime) |
|---|---|---|
| RDS Multi-AZ failover | 0 (synchronous replication) | 30-60 seconds |
| RDS PITR restore | 5 minutes | < 2 hours |
| RDS snapshot restore | Up to 24 hours (depending on snapshot age) | < 1 hour |
| Application rollback | 0 (code only, data preserved) | < 15 minutes |
| Schema migration rollback | 0 (Alembic downgrade) | < 30 minutes |
| S3 object recovery | 0 (versioning enabled) | Immediate |

### 6.3 Restore Verification Schedule

| Test | Frequency | Procedure | Success Criteria |
|---|---|---|---|
| PITR restore drill | Monthly | Restore to ephemeral RDS instance; run schema validation + data integrity check + health check | All checks pass; row counts match; no data corruption |
| Snapshot restore drill | Quarterly | Restore full snapshot; verify application connects and serves traffic | Application healthy within 30 minutes |
| Application rollback drill | Before each deployment | Deploy previous task definition revision; verify health | Previous version healthy within 15 minutes |
| Migration rollback drill | Before each migration | Run `alembic downgrade -1`; verify app version N-1 works | No errors; smoke test passes |

---

## 7. Error Handling and Recovery Contracts

### 7.1 Error Response Format (HTTP)

```json
{
  "error": {
    "code": "PROVIDER_UNAVAILABLE",
    "message": "The interview plan generation service is temporarily unavailable. Please retry.",
    "correlation_id": "req-a1b2c3d4-e5f6g7h8",
    "timestamp": "2026-07-27T10:00:00.000Z",
    "retry_after_seconds": 30
  }
}
```

### 7.2 Error Response Format (WebSocket)

```json
{
  "type": "error",
  "payload": {
    "code": "EVALUATION_UNAVAILABLE",
    "message": "Turn evaluation could not complete. You may proceed to the next question.",
    "correlation_id": "ws-a1b2c3d4-e5f6g7h8",
    "recoverable": true,
    "action": "SKIP_OR_RETRY"
  }
}
```

### 7.3 Correlation ID Propagation

```
Client Request -> ALB (X-Amzn-Trace-Id) -> FastAPI
    |
    [Generate correlation_id = f"req-{uuid4().hex[:16]}"]
    |
    [Bind to structlog context variable]
    |
    +-- DB queries: logged with correlation_id
    +-- S3 calls: x-amz-request-id correlated in logs
    +-- Bedrock calls: X-Ray trace linked
    +-- D2 API calls: X-Correlation-Id header forwarded
    +-- Error responses: correlation_id included
    +-- CloudWatch logs: correlation_id in every log line
```

---

## 8. Session Recovery Design

### 8.1 Checkpoint Strategy

| Checkpoint Event | Data Persisted | Recovery Scope |
|---|---|---|
| Session creation | session row + langgraph_thread_id | Session identity |
| Plan generation complete | plan JSONB + LangGraph checkpoint | Full interview plan |
| Turn completion | turn row (transcript + evaluation + audio refs) | User's confirmed work |
| Turn audio commit | audio_chunk_count + S3 references | Audio provenance |
| Session status transition | status + timestamps + version | State machine position |

### 8.2 Recovery Scenarios

**Client network interruption**:
```
1. WebSocket drops (TCP reset or timeout)
2. Server detects: either explicit close or heartbeat timeout (45s)
3. Session transitions: ACTIVE -> PAUSED (lease expires)
4. 120s reconnect window starts
5. Client reconnects: new ticket + new WS + lease acquisition
6. Server loads checkpoint: plan + completed turns + current turn status
7. If current turn was mid-audio: discard partial chunks, restart turn
8. If current turn was evaluating: re-attach, wait for completion
9. Session resumes: PAUSED -> ACTIVE
```

**ECS task termination**:
```
1. Task receives SIGTERM (scale-in or deployment)
2. Graceful shutdown: drain connections, flush uploads
3. Sessions on that task: ACTIVE -> PAUSED
4. Clients receive server_drain message (if graceful) or TCP reset (if crash)
5. Clients reconnect to different task via ALB
6. New task loads checkpoint from PostgreSQL (shared durable store)
7. Sessions resume with zero loss for completed turns
```

**Guarantee**: Completed turns (status COMPLETE in PostgreSQL) are NEVER lost regardless of failure scenario. Only in-progress audio of the current turn (not yet committed) may need to be re-recorded.
