# Performance Design — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Performance Requirements | `construction/interview-runtime/nfr-requirements/performance-requirements.md` |
| Tech Stack Decisions | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |
| Business Logic Model | `construction/interview-runtime/functional-design/business-logic-model.md` |
| Domain Entities | `construction/interview-runtime/functional-design/domain-entities.md` |

---

## 1. Caching Architecture

### 1.1 Cache Tier Summary

| Cache | Tier | Implementation | Scope | Justification |
|---|---|---|---|---|
| JWKS public keys | L1 (in-process) | `cachetools.TTLCache(maxsize=10, ttl=3600)` | Per-task | Eliminates HTTP call to Cognito on every request; SEC-IR-AUTH-04 |
| Ticket signing key | L1 (in-process) | Custom 2-slot cache (current + previous) | Per-task | Eliminates Secrets Manager call on every ticket issuance |
| Rate limit counters | L1 (in-process) | `dict[str, SlidingWindowCounter]` with TTL cleanup | Per-task | Per-user sliding window; no shared state needed at current scale |
| Session lease (local ref) | L1 (in-process) | WeakValueDictionary keyed by session_id | Per-connection | Avoids DB read for heartbeat renewal within same connection |

**No external cache tier (Redis/ElastiCache)**: At design capacity (50 concurrent sessions), PostgreSQL with proper indexing handles all queries within latency budgets. Session/turn data is highly mutable (state transitions every few seconds); caching mutable data risks stale reads that break the state machine. Redis is a documented scale-out option for the 500-session scenario.

### 1.2 Cache Configuration Details

**JWKS Cache**:
```python
import cachetools
import asyncio

class JWKSCache:
    def __init__(self):
        self._cache = cachetools.TTLCache(maxsize=10, ttl=3600)
        self._refresh_lock = asyncio.Lock()
        self._last_forced_refresh: float = 0

    async def get_key(self, kid: str) -> JWK:
        if kid in self._cache:
            return self._cache[kid]
        return await self._fetch_and_cache(kid)

    async def force_refresh(self, kid: str) -> JWK:
        now = time.monotonic()
        if now - self._last_forced_refresh < 60:
            raise JWKSRefreshThrottled()
        async with self._refresh_lock:
            self._last_forced_refresh = now
            self._cache.clear()
            return await self._fetch_and_cache(kid)
```

**Signing Key Cache**:
```python
class SigningKeyCache:
    """Two-slot cache supporting key rotation with 120s grace period."""
    def __init__(self):
        self.current: SigningKey | None = None
        self.previous: SigningKey | None = None
        self.rotated_at: float | None = None

    def verify(self, payload: bytes, signature: bytes) -> bool:
        if self.current and hmac.compare_digest(
            self.current.sign(payload), signature
        ):
            return True
        # Grace period: try previous key for 120s after rotation
        if (self.previous and self.rotated_at and
            time.time() - self.rotated_at < 120):
            return hmac.compare_digest(
                self.previous.sign(payload), signature
            )
        return False
```

### 1.3 Invalidation Triggers

| Cache | Invalidation Event | Action |
|---|---|---|
| JWKS | JWT signature verification failure | Force refresh (throttled to 1/60s) |
| JWKS | 1-hour TTL expiry | Automatic eviction by cachetools |
| Signing key | Secrets Manager rotation event | Load new AWSCURRENT; demote old to `previous` slot |
| Rate limit counters | 60s window expiry | Automatic removal by sliding window logic |
| Session lease local | WebSocket disconnect | WeakRef garbage collection |

---

## 2. Latency Budgets and Measurement Strategy

### 2.1 HTTP API Latency Budgets

| Operation | P50 Target | P95 Target | P99 Target | Budget Decomposition |
|---|---|---|---|---|
| Ticket issuance | 30ms | 80ms | 150ms | JWT verify (10ms) + DB insert (15ms) + HMAC sign (5ms) |
| Session read | 15ms | 40ms | 80ms | JWT verify (10ms) + indexed DB read (5ms) + Pydantic serialize (2ms) |
| Session create | 40ms | 100ms | 200ms | JWT verify (10ms) + DB insert (20ms) + LangGraph thread init (10ms) |
| Turn list | 20ms | 50ms | 100ms | JWT verify (10ms) + indexed DB read (10ms) + serialize (5ms) |
| Health check | 2ms | 5ms | 10ms | Dict construction only |
| Readiness check | 10ms | 30ms | 60ms | DB `SELECT 1` (3ms) + S3 HeadBucket (15ms) |

### 2.2 WebSocket Operation Latency Budgets

| Operation | P50 Target | P95 Target | P99 Target | Notes |
|---|---|---|---|---|
| Ticket validation + upgrade | 40ms | 100ms | 200ms | CAS UPDATE + nonce INSERT (single txn) |
| session.init processing | 20ms | 50ms | 100ms | Lease CAS UPDATE |
| Heartbeat renewal | 5ms | 15ms | 30ms | Single UPDATE with version CAS |
| Audio chunk receipt + S3 initiation | 30ms | 80ms | 150ms | SHA-256 verify + async S3 PutObject fire |
| S3 upload completion | 50ms | 150ms | 300ms | S3 PutObject via VPC Gateway Endpoint |
| Turn state transition | 10ms | 30ms | 60ms | Single UPDATE with status constraint |

### 2.3 Measurement Implementation

```python
import time
from contextlib import asynccontextmanager
from structlog import get_logger

logger = get_logger()

@asynccontextmanager
async def measure_latency(operation: str, dimensions: dict[str, str] | None = None):
    """Context manager that emits latency metric to CloudWatch."""
    start = time.perf_counter_ns()
    try:
        yield
    finally:
        elapsed_ms = (time.perf_counter_ns() - start) / 1_000_000
        await cloudwatch.put_metric(
            namespace="interview-runtime",
            metric_name="operation_latency_ms",
            value=elapsed_ms,
            dimensions={"operation": operation, **(dimensions or {})},
            unit="Milliseconds",
        )
        logger.info("operation_complete", operation=operation, latency_ms=elapsed_ms)
```

**CloudWatch EMF (Embedded Metric Format)** for high-resolution metrics:
- All latency metrics emitted via structured JSON logs with EMF headers
- CloudWatch Logs Insights extracts percentiles without custom PutMetricData calls
- Dashboard: pre-built with P50/P95/P99 per operation, 1-minute resolution

### 2.4 X-Ray Distributed Tracing

| Span | Parent | What It Measures |
|---|---|---|
| `interview-runtime.http.{method}.{path}` | Root | Full HTTP request lifecycle |
| `interview-runtime.ws.operation.{type}` | Root (per WS frame) | Per-message processing |
| `interview-runtime.db.{query_name}` | HTTP/WS span | Database query execution |
| `interview-runtime.s3.put_object` | WS span | S3 upload latency |
| `interview-runtime.bedrock.invoke` | WS span | LLM invocation (separated per NFR-PERF-005) |
| `interview-runtime.transcribe.stream` | WS span | STT streaming session |
| `interview-runtime.polly.synthesize` | WS span | TTS generation |
| `interview-runtime.d2.report_submit` | WS span | Cross-service HTTP call |

---

## 3. Connection Pooling Configuration

### 3.1 PostgreSQL Connection Pool (asyncpg via SQLAlchemy)

```python
from sqlalchemy.ext.asyncio import create_async_engine

engine = create_async_engine(
    url=database_url,
    pool_size=5,          # Minimum idle connections maintained
    max_overflow=15,      # Additional connections on demand (total max = 20)
    pool_timeout=5.0,     # Wait up to 5s for available connection
    pool_recycle=1800,    # Recycle connections after 30 minutes
    pool_pre_ping=True,   # Verify connection health before checkout
    connect_args={
        "ssl": "require",
        "server_settings": {
            "statement_timeout": "5000",       # 5s query timeout
            "idle_in_transaction_session_timeout": "10000",  # 10s idle-in-txn
        },
    },
)
```

**Rationale**: 50 concurrent sessions with ~2-3 DB queries per session operation. Peak concurrent DB usage: ~20 connections. Pool of 5 + 15 overflow covers peak with headroom.

**Overflow strategy**: When all 20 connections are busy, the next request waits up to 5 seconds (`pool_timeout`). If timeout expires, raises `PoolExhausted` error -> HTTP 503 with `retry_after_seconds: 1`.

**Monitoring**: Custom metric `interview_runtime.db_pool_wait_ms` emitted on every checkout. Alarm at P95 > 100ms.

### 3.2 httpx Connection Pool (D2 API Client)

```python
import httpx

d2_client = httpx.AsyncClient(
    base_url=settings.d2_api_base_url,
    limits=httpx.Limits(
        max_connections=10,
        max_keepalive_connections=5,
        keepalive_expiry=30.0,
    ),
    timeout=httpx.Timeout(
        connect=5.0,
        read=10.0,
        write=5.0,
        pool=5.0,
    ),
    transport=httpx.AsyncHTTPTransport(retries=0),  # Retries handled at app layer
)
```

### 3.3 aioboto3 Session Management

```python
# Single session per task; manages internal HTTP connection pools
session = aioboto3.Session()

# S3 client: created per-operation group (upload batch), not per-chunk
# botocore internally manages HTTP/1.1 connection pool (default max=50)
async with session.client("s3", config=Config(max_pool_connections=50)) as s3:
    await s3.put_object(...)
```

---

## 4. Async Processing Design

### 4.1 Turn Processing Pipeline (Non-Blocking Architecture)

```
WebSocket Event Loop (per connection)
    |
    |-- [Audio Frame Handler] -- receives binary frames, validates, fires S3 upload
    |       |
    |       +-- asyncio.Queue(maxsize=5) --> [S3 Upload Worker] (per-connection coroutine)
    |                                            |
    |                                            +-- aioboto3 PutObject (async)
    |                                            +-- DB INSERT audio_chunk row
    |
    |-- [End Response Handler] -- triggers async pipeline
    |       |
    |       +-- asyncio.create_task(process_turn(...))
    |               |
    |               +-- [STT Stage] -- Transcribe Streaming (dedicated coroutine)
    |               |       +-- On final result: UPDATE turn status=EVALUATING
    |               |
    |               +-- [LLM Eval Stage] -- Bedrock InvokeModel (async)
    |               |       +-- On result: UPDATE turn evaluation JSONB
    |               |
    |               +-- [TTS Stage] -- Polly SynthesizeSpeech (async)
    |               |       +-- On result: S3 PUT feedback.mp3
    |               |
    |               +-- [Complete] -- UPDATE turn status=COMPLETE
    |                       +-- Send turn_complete WS message
    |
    |-- [Heartbeat Handler] -- lightweight lease renewal
    |-- [Control Message Handler] -- start_turn, skip, end_session
```

**Key design principle**: The WebSocket event loop (asyncio) handles frame dispatch only. All I/O-bound work (S3, Bedrock, Transcribe, Polly, DB) runs as separate coroutines that do not block the event loop. A slow LLM evaluation for session A cannot delay audio frame processing for session B because they run in independent coroutines on the shared event loop.

### 4.2 Backpressure Mechanisms

**Audio Frame Rate Limiter (Token Bucket)**:
```python
class FrameRateLimiter:
    def __init__(self, max_fps: int = 10, burst: int = 10):
        self.tokens = burst
        self.max_tokens = burst
        self.refill_rate = max_fps  # tokens per second
        self.last_refill = time.monotonic()
        self.violation_start: float | None = None

    def try_consume(self) -> bool:
        self._refill()
        if self.tokens >= 1:
            self.tokens -= 1
            self.violation_start = None
            return True
        # Track sustained violation
        if self.violation_start is None:
            self.violation_start = time.monotonic()
        elif time.monotonic() - self.violation_start >= 3.0:
            # 3 consecutive seconds: trigger backpressure
            return False  # Caller sends REALTIME_BACKPRESSURE
        return False  # Drop frame silently for < 3s
```

**S3 Upload Queue Backpressure**:
```python
class AudioUploadQueue:
    def __init__(self, max_pending: int = 5):
        self._queue: asyncio.Queue[AudioChunk] = asyncio.Queue(maxsize=max_pending)

    async def enqueue(self, chunk: AudioChunk) -> bool:
        try:
            self._queue.put_nowait(chunk)
            return True
        except asyncio.QueueFull:
            # Signal backpressure to WebSocket handler
            return False  # Caller pauses audio frame acceptance

    async def worker(self):
        while True:
            chunk = await self._queue.get()
            await self._upload_to_s3(chunk)
            self._queue.task_done()
```

### 4.3 Background Task Scheduling

| Task | Implementation | Interval | Impact on Hot Path |
|---|---|---|---|
| Abandon timer sweep | `asyncio.create_task` with `asyncio.sleep(30)` loop | Every 30s | Minimal: single indexed query `WHERE status='PAUSED' AND updated_at < now()-120s` |
| Expired ticket cleanup | pg_cron (database-side) | Every 5 min | Zero: runs in DB process |
| Nonce partition rotation | pg_cron (database-side) | Daily | Zero: runs in DB process |
| JWKS cache refresh | Triggered on miss/failure only | On-demand | Minimal: single HTTP call to Cognito |
| Signing key rotation check | Periodic poll or CloudWatch Events | Every 5 min | Minimal: single Secrets Manager read (cached) |

---

## 5. Query Optimization Strategy

### 5.1 Index Usage by Hot-Path Query

| Query (Hot Path) | Index Used | Expected Rows Scanned | Target Latency |
|---|---|---|---|
| Find active session for user | `idx_sessions_user_active` (partial) | 0-1 | <5ms |
| Validate ticket (by ticket_id + redeemed=FALSE) | `pk_interview_tickets` + filter | 0-1 | <3ms |
| Check nonce replay | `pk_nonce_log` (partition-pruned) | 0-1 | <2ms |
| Load turns for session | `idx_turns_session_id` | 3-30 | <5ms |
| CAS UPDATE session (by session_id + version) | `pk_interview_sessions` | 1 | <5ms |
| Heartbeat lease renewal | `pk_interview_sessions` | 1 | <3ms |
| Abandon timer sweep | `idx_sessions_abandoned_cleanup` (partial) | 0-few | <10ms |

### 5.2 Query Patterns

**CAS (Compare-And-Swap) for OCC**:
```sql
-- Atomic state transition with version guard
UPDATE interview_sessions
SET status = $new_status,
    version = version + 1,
    updated_at = now()
WHERE session_id = $session_id
  AND user_id = $user_id
  AND version = $expected_version
  AND status = $expected_status
RETURNING version;
-- rows_affected == 0 means conflict -> retry or error
```

**Batch audio chunk insert** (after turn commit):
```sql
-- Single INSERT for chunk metadata (individual S3 PUTs already completed)
INSERT INTO interview_audio_chunks (turn_id, session_id, sequence_number, s3_bucket, s3_key, content_type, byte_size, duration_ms, checksum_sha256)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
-- No batch needed: chunks are inserted one-at-a-time as they arrive
```

### 5.3 Pagination Strategy

| Endpoint | Strategy | Page Size | Cursor |
|---|---|---|---|
| List sessions (user history) | Keyset pagination on `created_at DESC, session_id` | 20 | `?after=<created_at>,<session_id>` |
| List turns for session | No pagination needed (max 30 turns) | N/A | N/A |
| Connection events (debug) | Keyset pagination on `occurred_at DESC, event_id` | 50 | `?after=<occurred_at>,<event_id>` |

---

## 6. Memory Budget Enforcement

### 6.1 Per-Session Memory Allocation

| Component | Budget | Enforcement |
|---|---|---|
| WebSocket receive buffer | 1 MiB max per frame | `websockets` library `max_size=1048576` |
| Audio upload queue | 5 MiB max (5 x 1 MiB chunks) | `asyncio.Queue(maxsize=5)` |
| Session state object | ~10 KB | Pydantic model with bounded fields |
| Turn pipeline state | ~50 KB | Intermediate results (transcript, eval) held briefly |
| STT stream buffer | ~100 KB | SDK internal buffer for partial results |
| **Total per session** | **< 2 MB** | Monitored via custom metric |

### 6.2 Task-Level Memory Guard

```python
import psutil
import asyncio

async def memory_watchdog():
    """Periodic check; emit metric and reject new sessions if approaching limit."""
    while True:
        process = psutil.Process()
        mem_mb = process.memory_info().rss / (1024 * 1024)
        await cloudwatch.put_metric("memory_usage_mb", mem_mb)
        if mem_mb > 1600:  # 80% of 2048 MB
            logger.warning("memory_high", usage_mb=mem_mb)
            # Stop accepting new WebSocket connections until memory drops
            app.state.accepting_new_sessions = False
        elif mem_mb < 1400:
            app.state.accepting_new_sessions = True
        await asyncio.sleep(10)
```

---

## 7. Performance Monitoring Dashboard

### 7.1 Key Metrics (CloudWatch Custom Namespace: `interview-runtime`)

| Metric | Alarm Threshold | Action |
|---|---|---|
| `api_latency_ms` (per endpoint) | P95 > 400ms for 3 min | Page on-call; investigate DB or auth service |
| `ws_operation_latency_ms` (per operation) | P95 > 150ms for 3 min | Page on-call; check pool wait / S3 latency |
| `active_sessions` (per task) | > 40 for 2 min | Auto-scale triggers (informational alarm) |
| `provider_latency_ms` (per provider) | P95 > 2x expected P95 for 5 min | Investigate provider; check circuit breaker state |
| `frame_drop_rate` (per task) | > 0.1% over 5 min | Investigate CPU/memory pressure |
| `db_pool_wait_ms` | P95 > 100ms for 2 min | Consider pool size increase or RDS upgrade |
| `error_rate` (per error_type) | > 1% over 5 min | Investigate root cause by error code |
| `s3_upload_latency_ms` | P95 > 500ms for 5 min | Check VPC endpoint health |
