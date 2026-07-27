# Performance Requirements — interview-runtime

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-REL, §NFR-MNT; functional-design artifacts for interview-runtime (domain-entities.md, business-rules.md, business-logic-model.md); tech-stack-decisions.md

| Artifact | Relevant Sections |
|---|---|
| requirements.md | NFR-PERF-001 (10 concurrent AI sessions), NFR-PERF-002 (p95 500ms app API), NFR-PERF-005 (external dependency separation) |
| requirements.md | NFR-MNT-004 (contract adapters), NFR-MNT-005 (error envelopes with correlation) |
| business-rules.md | BR-IR-13 (1 MiB chunk limit), BR-IR-14 (10 fps backpressure), BR-IR-15 (300s max turn audio) |
| domain-entities.md | interview_sessions, interview_turns, interview_audio_chunks, interview_tickets |
| tech-stack-decisions.md | ECS Fargate (1 vCPU, 2 GB), asyncpg pool (5-20), RDS db.t4g.medium |

---

## 1. Latency Budgets

### 1.1 HTTP API Endpoints

| Operation | P50 | P95 | P99 | Budget Breakdown |
|---|---|---|---|---|
| `POST /api/v1/interviews/tickets` (ticket issuance) | 30ms | 80ms | 150ms | JWT verify (10ms) + DB insert (15ms) + HMAC sign (5ms) |
| `GET /api/v1/interviews/sessions/{id}` (session read) | 15ms | 40ms | 80ms | JWT verify (10ms) + DB read (5ms) + serialize (2ms) |
| `POST /api/v1/interviews/sessions` (session create) | 40ms | 100ms | 200ms | JWT verify (10ms) + DB insert (20ms) + LangGraph init (10ms) |
| `GET /api/v1/interviews/sessions/{id}/turns` (turn list) | 20ms | 50ms | 100ms | JWT verify (10ms) + DB read (10ms) + serialize (5ms) |
| `GET /health` | 2ms | 5ms | 10ms | Local check only |
| `GET /ready` | 10ms | 30ms | 60ms | DB ping + S3 head |

**Acceptance Criteria (upstream: NFR-PERF-002)**:
- PASS: Under NFR-PERF-001 steady-state load (10 concurrent AI sessions), ALL HTTP API endpoints achieve p95 < 500ms excluding external provider processing time.
- FAIL: Any HTTP API endpoint p95 exceeds 500ms under steady-state load.

### 1.2 WebSocket Operations (Internal Processing Only)

| Operation | P50 | P95 | P99 | Notes |
|---|---|---|---|---|
| Ticket validation + upgrade | 40ms | 100ms | 200ms | CAS update + nonce log insert |
| `session.init` processing | 20ms | 50ms | 100ms | Lease acquisition CAS |
| Heartbeat renewal | 5ms | 15ms | 30ms | Single UPDATE with version CAS |
| Audio chunk receipt + S3 upload initiation | 30ms | 80ms | 150ms | Checksum verify + async S3 put |
| Audio chunk S3 upload completion | 50ms | 150ms | 300ms | S3 PutObject via VPC endpoint |
| Turn state transition | 10ms | 30ms | 60ms | Single UPDATE with status check |

**Acceptance Criteria**:
- PASS: WebSocket internal processing (excluding STT/LLM/TTS provider calls) achieves p95 < 200ms per operation under steady-state load.
- FAIL: Any WebSocket internal operation p95 exceeds 200ms.

### 1.3 External Provider Latency (Measured Separately per NFR-PERF-005)

| Provider | Expected P50 | Expected P95 | Timeout | Measured Separately |
|---|---|---|---|---|
| Amazon Transcribe Streaming (STT) | 500ms | 1500ms | 10s per utterance | Yes — streaming; first partial result latency |
| Amazon Bedrock — plan generation (Claude 3.5 Sonnet) | 3000ms | 8000ms | 30s | Yes — one-time per session |
| Amazon Bedrock — turn evaluation (Claude 3.5 Haiku) | 1000ms | 3000ms | 15s | Yes — once per turn |
| Amazon Polly (TTS) | 300ms | 800ms | 5s | Yes — once per turn |
| D2 platform-api (report submission) | 50ms | 150ms | 5s | Yes — once per session |

**Acceptance Criteria (upstream: NFR-PERF-005)**:
- PASS: External provider latency is measured independently via distributed tracing (X-Ray) with separate span per provider call; timeout/retry state is surfaced to client via protocol error codes.
- FAIL: Provider latency is conflated with internal processing in metrics, OR timeout/failure state is invisible to the client.

---

## 2. Throughput Targets

### 2.1 Concurrent Sessions (upstream: NFR-PERF-001)

| Metric | Target | Basis |
|---|---|---|
| Concurrent active WebSocket sessions (system) | 50 | NFR-PERF-001 specifies 10 as load test target; 50 is the design capacity (5x headroom) |
| Concurrent active WebSocket sessions per ECS task | 25 | Tech-stack-decisions: auto-scale target=50 per task (conservative to 25 for real production) |
| Concurrent plan generation (LangGraph) | 5 | One per session init; bounded by Bedrock concurrency |
| Concurrent STT streams | 10 | One per actively-recording turn; NFR-PERF-001 target |
| Concurrent TTS requests | 10 | One per evaluating turn; Polly concurrent request limit |
| Concurrent LLM evaluations | 10 | One per transcribed turn; Bedrock provisioned throughput |

**Acceptance Criteria**:
- PASS: System sustains 10 concurrent AI interview sessions (NFR-PERF-001 steady-state) with all latency budgets met for 30 minutes.
- FAIL: Any session experiences connection rejection, timeout, or data loss under 10 concurrent sessions.

### 2.2 Request Rates

| Endpoint / Channel | Sustained RPS | Burst RPS (10s window) |
|---|---|---|
| Ticket issuance (per user) | 0.08 (5/min rate limit, SEC-IR-NET-06) | 2 |
| Ticket issuance (system total) | 4 | 10 |
| Health/ready checks | 2 | 10 |
| WebSocket frames inbound (per connection) | 10 fps (BR-IR-14 limit) | 10 fps (hard cap) |
| WebSocket frames inbound (system total) | 500 (50 sessions x 10 fps max) | 500 |
| Audio chunks to S3 (system total) | 100 | 200 |
| Bedrock invocations (system total) | 2 (plan + eval concurrent) | 5 |

**Acceptance Criteria**:
- PASS: System handles sustained system-total frame rate of 500 fps without frame loss (for sessions within per-connection 10 fps limit) and without CPU saturation (< 80% per task).
- FAIL: Frame loss occurs for connections within rate limit, OR CPU exceeds 80% sustained.

---

## 3. Caching Requirements

### 3.1 In-Memory Caches

| Cache | Content | TTL | Invalidation | Max Size |
|---|---|---|---|---|
| JWKS cache | Cognito public keys | 1 hour | Force refresh on signature failure (max once/60s, SEC-IR-AUTH-04) | 10 entries |
| Ticket signing key cache | HMAC key from Secrets Manager | Key validity period (90 days) | Rotation event from Secrets Manager triggers refresh | 2 entries (current + previous) |
| Session lease local cache | Active session lease_token for connected sessions | 30s (lease duration) | Lease release or heartbeat timeout | 50 entries (max sessions per task) |
| Rate limit counters | Per-user sliding window for ticket issuance | 60s window | Automatic expiry | 200 entries |

**Acceptance Criteria**:
- PASS: JWKS cache hit rate > 99.9% in steady state. Signing key cache prevents Secrets Manager calls on every ticket issuance. Rate limit counters are accurate within 1-second precision.
- FAIL: JWKS is fetched on every request, OR signing key is fetched on every ticket issuance, OR rate limit allows > 6 requests in any 60s window per user.

### 3.2 No Application-Level Response Cache

| Decision | Rationale |
|---|---|
| Session data: NOT cached | Session state is mutable on every turn; OCC version ensures freshness. Caching would risk stale reads during active interviews. |
| Turn data: NOT cached | Turn state transitions rapidly (PENDING through COMPLETE in seconds); stale cache would break pipeline. |
| Audio chunks: NOT cached | Write-once, read-rarely (only for retry); S3 is the source of truth. |
| LangGraph checkpoints: NOT cached | Read only on resume; LangGraph saver handles its own read path. |

**Acceptance Criteria**:
- PASS: No stale-read bugs due to caching of mutable session/turn state. All session reads reflect the latest committed version.
- FAIL: A client observes stale session status after a state transition has been committed.

---

## 4. Resource Bounds

### 4.1 ECS Task Resources

| Resource | Limit | Rationale |
|---|---|---|
| CPU | 1 vCPU (1024 CPU units) | Single uvicorn worker; async I/O bound workload |
| Memory | 2 GB (2048 MiB) | Python runtime (~200 MB) + 50 concurrent session state (~20 MB) + asyncio buffers + S3 upload buffers |
| Ephemeral storage | 20 GB (default) | Not used for persistent data; temp space for audio processing if needed |
| Open file descriptors | 65535 (Fargate default) | WebSocket connections + S3 connections + DB pool |

**Acceptance Criteria**:
- PASS: Under 50 concurrent sessions, memory usage stays below 80% (1.6 GB) and CPU stays below 80% sustained.
- FAIL: OOM kill occurs, OR CPU throttling causes latency violations at design capacity.

### 4.2 Connection Pool Sizes

| Pool | Min | Max | Rationale |
|---|---|---|---|
| asyncpg (PostgreSQL) | 5 | 20 | 50 concurrent sessions, ~2-3 DB queries per session operation; CAS updates are short-lived |
| httpx (D2 API client) | 2 | 10 | Report submission is infrequent (once per session completion) |
| aioboto3 S3 client | implicit | 50 | One upload per audio chunk; botocore manages HTTP pool internally |
| Transcribe Streaming | 0 | 10 | One stream per actively-recording turn; created on demand, closed on turn complete |

**Acceptance Criteria**:
- PASS: Connection pool exhaustion never occurs under design capacity (50 concurrent sessions). Pool wait time p95 < 50ms.
- FAIL: Any request blocks waiting for a pool connection for > 500ms, OR pool exhaustion causes request failure.

### 4.3 Memory Budgets per Session

| Component | Budget | Enforcement |
|---|---|---|
| WebSocket receive buffer | 1 MiB max per frame (BR-IR-13) | Reject oversized frames before buffering |
| Audio chunk in-flight | 1 MiB max (one chunk at a time per connection) | Back-pressure prevents queuing multiple un-acked chunks |
| Session state object | ~10 KB | Pydantic model with bounded fields (plan max 30 questions) |
| LangGraph state | ~50 KB | Checkpoint includes plan + progress; no audio data (BR-IR-30) |
| STT stream buffer | ~100 KB | Transcribe SDK internal buffer for partial results |

**Acceptance Criteria**:
- PASS: Total per-session memory footprint < 2 MB. 50 sessions x 2 MB = 100 MB session memory; well within 2 GB task limit.
- FAIL: Single session exceeds 5 MB memory, OR aggregate session memory causes garbage collection pressure (GC pause > 100ms).

---

## 5. Async Processing Requirements

### 5.1 Turn Processing Pipeline

The turn processing pipeline is inherently sequential per turn but must not block the WebSocket event loop or other sessions.

| Stage | Async Strategy | Concurrency Model |
|---|---|---|
| Audio chunk receipt | `asyncio` — non-blocking frame read | Per-connection coroutine |
| S3 upload | `aioboto3` async PutObject | Fire-and-forget with ack tracking; max 3 concurrent uploads per turn |
| STT streaming | `amazon-transcribe-streaming-sdk` async WebSocket | Dedicated coroutine per active turn; closed on commit |
| LLM evaluation | `aioboto3` Bedrock InvokeModel | Single async call; no streaming needed for evaluation |
| TTS generation | `aioboto3` Polly SynthesizeSpeech | Single async call; result stored to S3 |
| Report submission (on completion) | `httpx` async POST to D2 | Single async call; fire once per session |

**Acceptance Criteria**:
- PASS: Turn pipeline stages execute concurrently across different sessions without blocking. A slow LLM evaluation for session A does not delay audio chunk processing for session B.
- FAIL: A blocking call in one session's pipeline causes latency spikes in another session's WebSocket frame handling.

### 5.2 Background Tasks

| Task | Trigger | SLA | Failure Handling |
|---|---|---|---|
| Expired ticket cleanup | pg_cron every 5 minutes | Best-effort; no user impact | Log failure; retry on next cycle |
| Nonce log partition rotation | pg_cron daily | Must complete before 48h partition fills | Alert if partition not created; manual intervention |
| Abandon timer sweep | Application-level asyncio task, every 30s | Sessions in PAUSED > 120s must transition to ABANDONED within 150s | If sweep fails, next cycle catches it; max 30s additional delay |
| Lease expiry check | Application-level, piggy-backed on heartbeat timer | Lease must expire within 30s of last heartbeat | Natural expiry via `lease_expires_at` column; no active cleanup needed |
| S3 audio lifecycle | S3 lifecycle rule (AWS-managed) | 30-day transition; 90-day delete | AWS SLA; no application code needed |

**Acceptance Criteria**:
- PASS: Background tasks run without impacting hot-path latency. Abandon timer sweep detects and transitions stale PAUSED sessions within 150s of disconnect.
- FAIL: Background task execution causes p95 latency increase > 20ms on hot path, OR abandoned sessions persist beyond 150s after disconnect.

### 5.3 Backpressure and Flow Control

| Mechanism | Trigger | Action | Recovery |
|---|---|---|---|
| Audio frame rate limiter (BR-IR-14) | > 10 fps for 3 consecutive seconds | Send REALTIME_BACKPRESSURE; drop excess frames | Client slows down; normal processing resumes |
| S3 upload queue depth | > 5 pending uploads per session | Pause audio frame acceptance for that session | Queue drains; acceptance resumes |
| DB connection pool saturation | All 20 connections busy | Enqueue with 500ms timeout | Pool frees; dequeued operation proceeds |
| Bedrock throttling (429) | Provider returns 429 | Retry once after 1s; fail on second 429 | Backoff prevents amplification |

**Acceptance Criteria**:
- PASS: Backpressure mechanisms activate correctly under overload and recover within 5 seconds of load reduction. No data loss for compliant clients (within rate limits).
- FAIL: Backpressure causes data loss for a client operating within rate limits, OR system does not recover within 10 seconds after overload subsides.

---

## 6. Performance Monitoring and Alerting

### 6.1 Key Performance Metrics (CloudWatch Custom Metrics)

| Metric | Dimensions | Alarm Threshold |
|---|---|---|
| `interview_runtime.api_latency_ms` | endpoint, method, status_code | p95 > 400ms for 3 consecutive minutes |
| `interview_runtime.ws_operation_latency_ms` | operation_type | p95 > 150ms for 3 consecutive minutes |
| `interview_runtime.active_sessions` | task_id | > 40 per task for 2 consecutive minutes |
| `interview_runtime.provider_latency_ms` | provider (bedrock/transcribe/polly/d2) | p95 > 2x expected P95 for 5 minutes |
| `interview_runtime.frame_drop_rate` | task_id | > 0.1% over 5 minutes |
| `interview_runtime.db_pool_wait_ms` | — | p95 > 100ms for 2 minutes |
| `interview_runtime.error_rate` | error_type | > 1% of requests over 5 minutes |

**Acceptance Criteria**:
- PASS: All metrics are emitted, dashboards are functional, and alarms fire within 5 minutes of threshold breach.
- FAIL: Missing metrics, stale dashboards, or alarms that do not fire during synthetic fault injection.

---

## Review

All performance requirements trace to upstream NFR-PERF-001 through 005. Latency budgets are testable with explicit P50/P95/P99 targets and budget breakdowns. Resource bounds are derived from the tech-stack-decisions.md capacity model (ECS Fargate 1 vCPU/2GB, asyncpg 5-20 pool, 50 design-capacity sessions). Async processing requirements ensure non-blocking pipeline execution per BR-IR-14 and BR-IR-15. External provider latency is explicitly separated per NFR-PERF-005. Caching decisions justify non-caching of mutable state to prevent stale reads in a high-frequency state-machine workload.

**Verdict**: READY
