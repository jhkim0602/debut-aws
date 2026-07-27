# Logical Components — interview-runtime

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Business Logic Model | `construction/interview-runtime/functional-design/business-logic-model.md` |
| Domain Entities | `construction/interview-runtime/functional-design/domain-entities.md` |
| Security Requirements | `construction/interview-runtime/nfr-requirements/security-requirements.md` |
| Performance Requirements | `construction/interview-runtime/nfr-requirements/performance-requirements.md` |
| Reliability Requirements | `construction/interview-runtime/nfr-requirements/reliability-requirements.md` |
| Scalability Requirements | `construction/interview-runtime/nfr-requirements/scalability-requirements.md` |
| Tech Stack Decisions | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |

---

## 1. Logical Component Inventory

### 1.1 Component Map

| # | Component | Layer | Responsibility |
|---|---|---|---|
| C1 | HTTP API Controller | Presentation | FastAPI HTTP routes for ticket issuance, session CRUD, health/readiness |
| C2 | WebSocket Controller | Presentation | FastAPI WebSocket endpoint; frame dispatch, protocol state machine |
| C3 | Auth Middleware | Cross-Cutting | JWT verification, ticket validation, session lease management |
| C4 | Session Service | Domain | Session lifecycle orchestration (create, resume, complete, abandon) |
| C5 | Turn Pipeline Service | Domain | Turn state machine (audio -> STT -> LLM -> TTS -> complete) |
| C6 | Plan Generation Service | Domain | LangGraph graph invocation for interview plan creation |
| C7 | Session Repository | Data Access | PostgreSQL CRUD for interview_sessions (OCC enforcement) |
| C8 | Turn Repository | Data Access | PostgreSQL CRUD for interview_turns |
| C9 | Ticket Repository | Data Access | PostgreSQL CRUD for interview_tickets + nonce_log |
| C10 | Audio Storage Adapter | Infrastructure | S3 operations (PutObject, GetObject, presigned URLs) |
| C11 | STT Adapter | Infrastructure | Amazon Transcribe Streaming client (Protocol interface) |
| C12 | LLM Adapter | Infrastructure | Amazon Bedrock InvokeModel client (Protocol interface) |
| C13 | TTS Adapter | Infrastructure | Amazon Polly SynthesizeSpeech client (Protocol interface) |
| C14 | D2 API Client | Infrastructure | httpx client for platform-api (report submission, resume lookup) |
| C15 | Secrets Provider | Infrastructure | AWS Secrets Manager client with rotation-aware caching |
| C16 | Circuit Breaker Registry | Cross-Cutting | Per-dependency circuit breaker instances and state |
| C17 | Metrics Emitter | Cross-Cutting | CloudWatch custom metrics and EMF-formatted log emission |
| C18 | Connection Event Logger | Cross-Cutting | Append-only audit trail to interview_connection_events |
| C19 | Background Task Manager | Infrastructure | asyncio-based scheduled tasks (abandon sweep, ticket cleanup) |

### 1.2 Component Details

**C1: HTTP API Controller**
- Routes: `POST /api/v1/interviews/ticket`, `POST /api/v1/interviews/sessions`, `GET /api/v1/interviews/sessions/{id}`, `GET /api/v1/interviews/sessions/{id}/turns`, `GET /health`, `GET /ready`
- Dependencies: C3 (auth), C4 (session service), C9 (ticket repo), C17 (metrics)
- NFR placement: Rate limiting middleware (5 req/min/user on ticket endpoint)

**C2: WebSocket Controller**
- Route: `WS /api/v1/interviews/ws`
- Responsibilities: Frame parsing (binary/text), message routing by discriminated union type, heartbeat loop, backpressure signaling, graceful close
- Dependencies: C3 (ticket auth + lease), C4 (session service), C5 (turn pipeline), C17 (metrics), C18 (event logger)
- NFR placement: Frame rate limiter (10 fps token bucket), 5s init timeout, 1 MiB frame size limit

**C3: Auth Middleware**
- Sub-components: JWTVerifier (JWKS cache + claim validation), TicketValidator (CAS redemption + nonce check + HMAC verify), LeaseManager (CAS acquire/release/extend)
- Dependencies: C9 (ticket repo), C7 (session repo for lease), C15 (secrets for signing key)
- NFR placement: JWKS cache (1h TTL), signing key 2-slot rotation cache

**C4: Session Service**
- Operations: createSession, resumeSession, completeSession, abandonSession, extendLease
- Enforces: State machine transitions, OCC version guards, single-active-connection invariant
- Dependencies: C7 (session repo), C6 (plan generation), C14 (D2 client for resume lookup), C16 (circuit breakers)
- NFR placement: OCC retry (1 retry on version conflict)

**C5: Turn Pipeline Service**
- Operations: startTurn, processAudioChunk, commitAudio, processTranscription, processEvaluation, processTTS, completeTurn, skipTurn, failTurn
- Orchestrates: Sequential async pipeline (STT -> LLM -> TTS) per turn
- Dependencies: C8 (turn repo), C10 (audio storage), C11 (STT), C12 (LLM), C13 (TTS), C16 (circuit breakers), C17 (metrics)
- NFR placement: Per-connection audio upload queue, circuit breakers on STT/LLM/TTS, retry policies per provider

**C6: Plan Generation Service**
- Operations: generatePlan(sessionId, resumeId, interviewType)
- Implementation: LangGraph graph with AsyncPostgresSaver checkpoint
- Dependencies: C12 (LLM adapter for Bedrock Sonnet), C7 (session repo for CAS update), C14 (D2 for resume data)
- NFR placement: 30s timeout, circuit breaker, background task execution

**C7-C9: Repository Layer**
- All repositories enforce user_id predicate (C7, C8) or nonce uniqueness (C9)
- All write operations use CAS pattern (version guard or redeemed=FALSE condition)
- Connection pool: shared SQLAlchemy async engine (5-20 connections)
- NFR placement: 5s query timeout, pool_pre_ping, connection recycling (30 min)

**C10-C13: Infrastructure Adapters (Protocol Pattern)**
```python
# Each adapter implements a typed Protocol interface (NFR-MNT-004)
class STTPort(Protocol):
    async def transcribe(self, audio_chunks: list[AudioChunkRef]) -> TranscriptResult: ...

class LLMPort(Protocol):
    async def generate_plan(self, input: PlanInput) -> InterviewPlan: ...
    async def evaluate_turn(self, input: EvalInput) -> LlmEvaluation: ...

class TTSPort(Protocol):
    async def synthesize(self, text: str, voice: str) -> AudioData: ...

class AudioStoragePort(Protocol):
    async def upload_chunk(self, key: str, data: bytes, checksum: str) -> None: ...
    async def generate_presigned_url(self, key: str, ttl: int) -> str: ...
```

**C14: D2 API Client**
- Operations: getResumeSummary(userId, resumeId), submitReportJob(payload)
- Authentication: STS AssumeRole -> short-lived token (cached 48 min)
- NFR placement: Circuit breaker (60s half-open), 1 retry on 5xx, 5s/10s timeouts

**C15: Secrets Provider**
- Manages: Ticket signing key (2-slot rotation), DB credentials reference
- NFR placement: In-process cache, rotation event handling, startup initialization

**C16: Circuit Breaker Registry**
- Holds: 6 circuit breaker instances (one per external dependency)
- Provides: `get(dependency_name) -> CircuitBreaker` for service/adapter use
- NFR placement: Metrics emission on state change, probe jitter

**C17: Metrics Emitter**
- Outputs: CloudWatch EMF via structured logs, custom PutMetricData for dashboard metrics
- Dimensions: operation, endpoint, provider, task_id, error_type
- NFR placement: Non-blocking emission (async), batch PutMetricData calls

**C18: Connection Event Logger**
- Target: interview_connection_events table (partitioned, append-only)
- NFR placement: Best-effort (failure does not block WS operations), correlation_id propagation

**C19: Background Task Manager**
- Tasks: Abandon sweep (30s interval), event loop watchdog (1s), memory watchdog (10s)
- pg_cron tasks (DB-side): Ticket cleanup (5 min), nonce partition rotation (daily), events partition rotation (weekly)
- NFR placement: Does not impact hot-path latency (isolated coroutines)

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Layer Boundaries

```
+------------------------------------------------------------------+
|  PRESENTATION LAYER                                               |
|  [C1: HTTP Controller] [C2: WebSocket Controller]                 |
+------------------------------------------------------------------+
        |                           |
        | Pydantic request models   | Pydantic WS messages
        v                           v
+------------------------------------------------------------------+
|  DOMAIN LAYER                                                     |
|  [C4: Session Service] [C5: Turn Pipeline] [C6: Plan Gen]         |
+------------------------------------------------------------------+
        |                           |
        | Domain entities           | Port interfaces (Protocol)
        v                           v
+------------------------------------------------------------------+
|  DATA ACCESS LAYER               INFRASTRUCTURE LAYER             |
|  [C7: Session Repo]             [C10: Audio Storage]              |
|  [C8: Turn Repo]                [C11: STT Adapter]                |
|  [C9: Ticket Repo]              [C12: LLM Adapter]                |
|                                  [C13: TTS Adapter]               |
|                                  [C14: D2 Client]                 |
|                                  [C15: Secrets Provider]          |
+------------------------------------------------------------------+
        |                           |
        v                           v
+------------------------------------------------------------------+
|  EXTERNAL SYSTEMS                                                 |
|  [PostgreSQL RDS] [S3] [Bedrock] [Transcribe] [Polly] [D2 API]   |
+------------------------------------------------------------------+

CROSS-CUTTING (injected via FastAPI DI):
  [C3: Auth Middleware] [C16: Circuit Breakers] [C17: Metrics] [C18: Events]
```

### 2.2 Inter-Component Contracts

| Caller | Callee | Contract | Data Format |
|---|---|---|---|
| C1 -> C4 | Session Service | `create_session(user_id, resume_id, type) -> Session` | Domain entity |
| C2 -> C3 | Auth Middleware | `validate_ticket(ticket_id) -> TicketClaims` | Value object |
| C2 -> C5 | Turn Pipeline | `process_audio_chunk(session, turn, chunk) -> None` | Domain entity + bytes |
| C4 -> C7 | Session Repo | `get_for_user(session_id, user_id) -> Session \| None` | SQLAlchemy model -> domain entity |
| C4 -> C6 | Plan Gen | `generate_plan(session_id, resume_id, type) -> None` (background) | Fire-and-forget task |
| C5 -> C11 | STT Adapter | `transcribe(chunks) -> TranscriptResult` | Protocol interface |
| C5 -> C12 | LLM Adapter | `evaluate_turn(input) -> LlmEvaluation` | Protocol interface |
| C5 -> C13 | TTS Adapter | `synthesize(text) -> AudioData` | Protocol interface |
| C5 -> C10 | Audio Storage | `upload_chunk(key, data, checksum) -> None` | Protocol interface |
| C4 -> C14 | D2 Client | `get_resume_summary(user_id, resume_id) -> ResumeSummary` | Pydantic model |
| C4 -> C14 | D2 Client | `submit_report_job(payload) -> JobId` | Pydantic model |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

| Domain | Components | Shared Fate | Isolation Boundary |
|---|---|---|---|
| FD-1: Single WebSocket Connection | C2 (one goroutine), C5 (one turn pipeline) | Audio frame loss for this connection; turn may restart | Per-connection error handling; other connections unaffected |
| FD-2: Single ECS Task | All components on that task (C1-C19 instance) | All sessions on that task lose their WS connection | Task-level: other tasks continue serving; sessions resume elsewhere |
| FD-3: PostgreSQL Database | C7, C8, C9 (all repository operations) | All operations fail; no state transitions possible | Multi-AZ failover (30-60s); circuit breaker on RDS (10s half-open) |
| FD-4: Amazon Bedrock | C6 (plan gen), C5 (evaluation via C12) | New sessions cannot start (plan); active turns cannot evaluate | Circuit breaker isolates; degraded mode (text fallback for eval) |
| FD-5: Amazon Transcribe | C5 (STT via C11) | Active turns cannot be transcribed | Circuit breaker; user can skip or retry turn |
| FD-6: Amazon Polly | C5 (TTS via C13) | Feedback audio unavailable | Circuit breaker; text feedback delivered instead |
| FD-7: Amazon S3 | C10 (audio upload + presigned URLs) | Audio cannot be stored; in-memory buffer fills | 5 MiB buffer before turn failure; sessions continue without audio |
| FD-8: D2 Platform API | C4 (resume lookup), C14 (report submission) | Cannot create sessions (no resume data); reports deferred | Circuit breaker; report submission retried later |
| FD-9: AWS Secrets Manager | C15 (signing key, credentials) | Cannot issue new tickets if cache is cold | In-process cache covers 90-day rotation; impact only on cold start |

### 3.2 Failure Domain Independence

- FD-1 is fully isolated: a bad audio frame or client protocol violation cannot affect other connections on the same task
- FD-4, FD-5, FD-6 are independent: Bedrock failure does not affect Transcribe or Polly (separate circuit breakers, separate AWS services)
- FD-3 (RDS) is the critical shared dependency: if RDS is down, the entire service is degraded (no state persistence possible)
- FD-7 (S3) is semi-independent: S3 failure does not prevent session state machine progression (only audio storage)

---

## 4. Blast Radius Mapping

### 4.1 Component Failure Impact

| Component Fails | Direct Impact | Indirect Impact | Blast Radius |
|---|---|---|---|
| C1 (HTTP Controller) | No ticket issuance, no session queries | No new WebSocket connections (tickets required) | HIGH — blocks new sessions |
| C2 (WS Controller) | Active session cannot progress | Turns cannot complete; sessions eventually timeout | HIGH — active users affected |
| C3 (Auth Middleware) | All authenticated operations fail | Both HTTP and WS blocked | CRITICAL — total auth failure |
| C4 (Session Service) | No session lifecycle management | Turns complete but session never transitions | HIGH |
| C5 (Turn Pipeline) | Turns cannot progress past audio commit | Sessions stall but data is preserved | MEDIUM — user waits, no data loss |
| C6 (Plan Gen) | New sessions cannot activate | Existing active sessions unaffected | LOW — only new sessions |
| C7 (Session Repo) | No session reads/writes | All session operations fail | CRITICAL — core state store |
| C8 (Turn Repo) | No turn reads/writes | Turn pipeline cannot persist results | HIGH |
| C9 (Ticket Repo) | No ticket issuance or validation | New WS connections impossible | HIGH — blocks reconnects too |
| C10 (Audio Storage) | Audio cannot be uploaded | Turn pipeline stalls at audio stage | MEDIUM — buffered for 5 MiB |
| C11 (STT Adapter) | Transcription fails | Turn cannot progress to evaluation | MEDIUM — turn fails, session continues |
| C12 (LLM Adapter) | Plan gen fails + evaluation fails | New sessions blocked + active turns degrade | HIGH — dual impact |
| C13 (TTS Adapter) | TTS fails | Text feedback delivered instead | LOW — graceful degradation |
| C14 (D2 Client) | Resume lookup + report submission fail | New sessions blocked; reports deferred | MEDIUM |
| C15 (Secrets Provider) | Cannot sign tickets (if cache expired) | New tickets blocked; existing sessions OK | LOW (cache covers 90 days) |
| C16 (Circuit Breakers) | Cascading failures not prevented | Dependency failures propagate | MEDIUM — correctness, not availability |
| C17 (Metrics) | No observability | Blind to issues; no alarms fire | LOW — no user impact |
| C18 (Event Logger) | No audit trail | Security compliance gap | LOW — no user impact |
| C19 (Background Tasks) | Abandon sweep stops | PAUSED sessions not cleaned up | LOW — manual intervention |

### 4.2 Critical Path Components

The minimum set of components required for a single interview session to progress:

```
C2 (WS) -> C3 (Auth) -> C4 (Session) -> C5 (Turn Pipeline)
    |                        |                |
    v                        v                v
C9 (Tickets)            C7 (Session Repo)  C8 (Turn Repo)
                            |                |
                            v                v
                        [PostgreSQL]      [PostgreSQL]
                                             |
                                             v
                                         C10 (S3), C11 (STT), C12 (LLM)
```

Failure of any component on this path degrades or blocks the active session.

---

## 5. Shared Resource Identification

### 5.1 Shared Resources

| Resource | Shared By | Contention Risk | Mitigation |
|---|---|---|---|
| PostgreSQL connection pool (20 max) | C7, C8, C9, C18, C19 | HIGH at >50 sessions | Pool timeout (5s) + monitoring; scale to RDS Proxy at 100+ sessions |
| RDS instance (db.t4g.medium, 100 conn) | All repositories across all tasks | MEDIUM at 5+ tasks (100 conn / 20 per task = 5 tasks max) | RDS upgrade path documented; RDS Proxy for 100-250 sessions |
| S3 bucket (debut-interview-audio-*) | C10 across all tasks | LOW (3500 PUT/s per prefix; UUID keys distribute) | Partition-aware keys already distributed |
| Bedrock model quota | C6 (plan), C12 (eval) across all tasks | MEDIUM at 50+ concurrent sessions | Provisioned throughput for Haiku; circuit breaker prevents amplification |
| Transcribe concurrent streams quota | C11 across all tasks (default: 25) | HIGH at 25+ concurrent recording turns | Quota increase request; graceful degradation |
| ECS cluster capacity | interview-runtime + other services | LOW (Fargate manages) | Service-level task limits (max=10) |
| NAT Gateway | All outbound AWS API calls | LOW (55k concurrent conns) | Well within limits at 500 sessions |
| ALB | All inbound traffic | LOW (100k concurrent conns) | Well within limits |

### 5.2 Resource Isolation Boundaries

```
Per-Connection Resources (not shared between connections):
    - WebSocket frame buffer (1 MiB max)
    - Audio upload queue (asyncio.Queue, 5 items)
    - Frame rate limiter (token bucket)
    - Heartbeat timer
    - STT stream (one per active turn)

Per-Task Resources (shared among connections on same task):
    - DB connection pool (5-20 connections)
    - JWKS cache (10 entries)
    - Signing key cache (2 slots)
    - Rate limit counters (200 users max)
    - Circuit breaker state (6 instances)
    - httpx connection pool (10 connections)
    - boto3 session (implicit HTTP pool)

Per-Service Resources (shared across all tasks):
    - RDS instance (single database)
    - S3 bucket (single bucket)
    - Secrets Manager secrets (3-4 secrets)
    - CloudWatch log group (single group)
    - ALB target group (single target group)
```

---

## 6. NFR Pattern Placement

### 6.1 Where Each NFR Pattern Lives

| Pattern | Placement | Implementation Component |
|---|---|---|
| JWT verification | C3 (Auth Middleware), invoked by C1 and C2 | FastAPI Dependency |
| Ticket HMAC + nonce validation | C3 (Auth Middleware), invoked by C2 only | FastAPI WebSocket Dependency |
| Session ownership (user_id predicate) | C7, C8 (Repository layer) | Every repository method signature |
| Rate limiting (HTTP) | C1 (HTTP Controller middleware) | Starlette middleware on ticket endpoint |
| Rate limiting (WS frames) | C2 (WebSocket Controller) | Per-connection FrameRateLimiter |
| Frame size validation | C2 (WebSocket Controller) | Before buffering: reject > 1 MiB |
| Circuit breakers | C16 (Registry), consumed by C5, C6, C14 | Wrap every external call |
| Retry with backoff | C5, C6, C14 (callers of external services) | retry_with_backoff() utility |
| OCC (version CAS) | C7 (Session Repo) | Every UPDATE includes `WHERE version = $n` |
| Connection pooling | Shared engine (C7-C9 consume) | SQLAlchemy async engine singleton |
| Async upload queue | C5 (Turn Pipeline) / C10 (Audio Storage) | asyncio.Queue per connection |
| Backpressure signaling | C2 (WS Controller) | On queue full or frame rate exceeded |
| Graceful degradation | C5 (Turn Pipeline) | Switch to text fallback on TTS/eval failure |
| Health checks | C1 (HTTP Controller) | /health (liveness), /ready (deep check) |
| Structured logging + redaction | C17 (Metrics Emitter) + structlog config | Global processor pipeline |
| Audit events | C18 (Connection Event Logger) | Called from C2, C3 on security-relevant events |
| Metrics emission | C17 (Metrics Emitter) | Called from all layers via context-bound helper |
| Memory watchdog | C19 (Background Tasks) | Periodic psutil check; pause new sessions if high |
| Abandon timer sweep | C19 (Background Tasks) | 30s asyncio loop scanning PAUSED sessions |
| Secrets rotation | C15 (Secrets Provider) | 2-slot cache + rotation event handler |
| TLS termination | ALB (external to application) | ACM certificate + security policy |
| WAF rules | ALB (external to application) | WAFv2 WebACL |
| VPC isolation | ECS task placement (CDK) | Private subnets, security groups, VPC endpoints |

### 6.2 Dependency Injection Wiring (FastAPI)

```python
# Simplified DI wiring showing NFR pattern injection points

app = FastAPI()

# Cross-cutting: created at startup, injected into routes
@app.on_event("startup")
async def startup():
    app.state.db_engine = create_async_engine(...)         # Pool config
    app.state.circuit_breakers = CircuitBreakerRegistry()   # 6 instances
    app.state.secrets = SecretsProvider(...)                 # Signing key + DB creds
    app.state.metrics = MetricsEmitter(...)                 # CloudWatch client
    app.state.d2_client = D2ApiClient(...)                  # httpx with circuit breaker
    app.state.background_tasks = BackgroundTaskManager(app.state)  # Abandon sweep

# Route with NFR patterns injected via dependencies
@app.post("/api/v1/interviews/ticket")
async def issue_ticket(
    request: TicketIssueRequest,                           # Pydantic validation
    user: UserIdentity = Depends(verify_jwt),              # C3: JWT auth
    session_svc: SessionService = Depends(get_session_service),  # C4
    rate_limit: None = Depends(ticket_rate_limiter),        # Rate limit check
):
    ...
```
