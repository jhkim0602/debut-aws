# Code Generation Plan — interview-runtime

## Upstream Coverage

| Artifact | Path |
|---|---|
| Functional Design | `construction/interview-runtime/functional-design/` |
| NFR Requirements | `construction/interview-runtime/nfr-requirements/` |
| NFR Design | `construction/interview-runtime/nfr-design/` |
| Infrastructure Design | `construction/interview-runtime/infrastructure-design/` |
| Tech Stack | `construction/interview-runtime/nfr-requirements/tech-stack-decisions.md` |
| Unit of Work | `inception/units-generation/unit-of-work.md` (UoW-10) |
| Requirements | `inception/requirements-analysis/requirements.md` (FR-INT-001 through 008) |

---

## Gap Analysis Summary

### Current State

The existing codebase at `/Users/junghwan/Desktop/aws-debut/packages/interview-runtime` is a **POC** with:
- In-memory session (no database persistence)
- Synchronous boto3 Bedrock client (blocking calls in run_in_executor)
- Placeholder Transcribe streaming (returns empty results)
- No ticket-based auth-before-accept (uses query-param JWT only)
- No session lease, OCC, or reconnect support
- No structured logging or redaction
- No circuit breakers, rate limiting, or backpressure
- No PostgreSQL integration (no SQLAlchemy, no schema, no migrations)
- No S3 audio chunk storage (audio stays in memory)
- No LangGraph plan generation
- No D2 API client for report job submission
- Only 2 test files covering session state machine and Bedrock mock responses
- Missing dependencies: sqlalchemy, asyncpg, aioboto3, structlog, langgraph, alembic, psutil, cachetools

### Target State

A production-ready FastAPI service per the functional design and NFR design:
- PostgreSQL-backed domain entities with OCC
- Ticket-based auth-before-accept protocol on WebSocket
- Session lease management (single active connection)
- Turn pipeline: async STT -> LLM eval -> TTS with circuit breakers
- S3 audio chunk storage with checksums
- LangGraph plan generation with PostgreSQL checkpoint
- Structured logging with redaction
- Background tasks (abandon sweep, memory watchdog)
- Comprehensive test coverage (>=80% lines)

---

## Implementation Plan

### Phase 1: Foundation (Dependencies, Config, Domain Models)

- [x] **Step 1.1**: Update `pyproject.toml` with full dependency set
  - Add: `sqlalchemy[asyncio]>=2.0.35`, `asyncpg>=0.29.0`, `aioboto3>=13.0.0`, `structlog>=24.1.0`, `langgraph>=0.2.0`, `langgraph-checkpoint-postgres>=2.0.0`, `alembic>=1.13.0`, `cachetools>=5.4.0`, `psutil>=5.9.0`, `pydantic-settings>=2.5.0`, `amazon-transcribe-streaming-sdk>=0.6.0`
  - Add dev deps: `testcontainers[postgres]>=4.7.0`, `pytest-cov>=5.0.0`, `pytest-mock>=3.14.0`, `bandit>=1.7.9`, `pip-audit>=2.7.0`, `ruff>=0.5.0`, `mypy>=1.11.0`, `locust>=2.29.0`
  - Set `requires-python = ">=3.12,<3.13"`
  - Add `[tool.ruff]`, `[tool.mypy]` sections
  - **Traces**: Tech Stack Decisions (all sections)
  - **Test**: `pip install -e ".[dev]"` succeeds

- [x] **Step 1.2**: Rewrite `src/config.py` with full Settings model
  - File: `src/config.py`
  - Add: `database_url`, `s3_bucket_name`, `ticket_signing_key_arn`, `db_credentials_arn`, `d2_api_base_url`, `cognito_app_client_id`, `cors_origins`, `log_level`, all pool/timeout parameters per performance-design.md
  - Add validators (pydantic Field constraints)
  - **Traces**: Performance Design Section 3 (pool configs), Security Design Section 1.1 (JWKS URL)
  - **Test**: `tests/test_config.py` (10 tests: defaults, env override, validators, computed properties)

- [x] **Step 1.3**: Create domain entities and value objects
  - File: `src/domain/entities.py`
  - Implement: `InterviewSession`, `InterviewTurn`, `InterviewTicket`, `AudioChunkRef` as Pydantic models with state machine transitions and invariant checks
  - State enums: `SessionStatus` (INITIALIZING, ACTIVE, PAUSED, COMPLETED, ABANDONED), `TurnStatus` (PENDING, QUESTION_DELIVERED, AWAITING_RESPONSE, TRANSCRIBING, EVALUATING, TTS_GENERATING, COMPLETE, SKIPPED, FAILED)
  - Implement OCC via `version` field on session
  - **Traces**: Domain Entities (all 7 tables), Business Rules (BR-IR-10, 11, 12, 17)
  - **Test**: `tests/domain/test_entities.py` (15 tests: valid transitions, invalid transitions, terminal immutability, minimum turn completion, version increment)

- [x] **Step 1.4**: Create JSONB contract types
  - File: `src/domain/contracts.py`
  - Implement: `InterviewPlan`, `PlannedQuestion`, `LlmEvaluation` as strict Pydantic models matching the TypeScript interfaces in domain-entities.md
  - Implement validation bounds (questionCount 3-30, feedback 100-500 chars, score 0-10)
  - **Traces**: Domain Entities (JSONB contracts for `plan` and `evaluation` columns)
  - **Test**: `tests/domain/test_contracts.py` (12 tests: valid plan, bounds enforcement, evaluation score bounds, feedback length bounds, serialization round-trip)

---

### Phase 2: Data Access Layer (Repositories + Migrations)

- [x] **Step 2.1**: Create SQLAlchemy models
  - File: `src/infrastructure/db/models.py`
  - Map all 6 owned tables: `interview_sessions`, `interview_turns`, `interview_tickets`, `interview_audio_chunks`, `interview_nonce_log`, `interview_connection_events`
  - Use SQLAlchemy mapped columns with proper types (UUID, JSONB, TIMESTAMPTZ, BYTEA)
  - **Traces**: Domain Entities (all table DDL)

- [x] **Step 2.2**: Create database engine factory
  - File: `src/infrastructure/db/engine.py`
  - Async engine with pool_size=5, max_overflow=15, pool_timeout=5s, pool_recycle=1800s, pool_pre_ping=True, SSL require, statement_timeout=5000
  - Session factory with `async_sessionmaker`
  - **Traces**: Performance Design Section 3.1
  - **Test**: `tests/infrastructure/db/test_engine.py` (5 tests: config applied, ssl enabled, pool params, session creates)

- [x] **Step 2.3**: Implement Session Repository with OCC
  - File: `src/infrastructure/db/session_repository.py`
  - Methods: `create(session)`, `get_for_user(session_id, user_id)`, `get_active_for_user(user_id)`, `update_with_cas(session, expected_version)`, `acquire_lease(session_id, user_id, connection_id, expected_version)`, `release_lease(session_id, user_id)`, `extend_lease(session_id, user_id, lease_token)`, `find_abandoned_candidates()`
  - All methods include `user_id` predicate (BR-IR-05, Security Design Section 2.1)
  - CAS pattern: `WHERE version = $expected AND status = $expected_status` (BR-IR-12)
  - **Traces**: Security Design Section 2.1, Business Rules BR-IR-08, BR-IR-12
  - **Test**: `tests/infrastructure/db/test_session_repository.py` (15 tests: CRUD, CAS success, CAS conflict, lease acquire/release/extend, user_id isolation, abandoned scan)

- [x] **Step 2.4**: Implement Turn Repository
  - File: `src/infrastructure/db/turn_repository.py`
  - Methods: `create(turn)`, `get_by_session(session_id, user_id)`, `get_active(session_id, user_id)`, `update_status(turn_id, session_id, user_id, new_status, data)`, `count_completed(session_id, user_id)`
  - Enforce unique (session_id, turn_index)
  - **Traces**: Domain Entities Section 3 (interview_turns)
  - **Test**: `tests/infrastructure/db/test_turn_repository.py` (12 tests: create, list, update status transitions, unique constraint, completed count)

- [x] **Step 2.5**: Implement Ticket Repository + Nonce Log
  - File: `src/infrastructure/db/ticket_repository.py`
  - Methods: `create(ticket)`, `redeem_cas(ticket_id)` (atomic CAS), `record_nonce(nonce, ticket_id, session_id)`, `find_unexpired_for_user(user_id)`
  - Atomic redeem: `UPDATE ... SET redeemed=TRUE WHERE ticket_id=$1 AND redeemed=FALSE`
  - Nonce INSERT failure = replay (unique constraint)
  - **Traces**: Business Rules BR-IR-02, BR-IR-04; Domain Entities Section 1, 5
  - **Test**: `tests/infrastructure/db/test_ticket_repository.py` (12 tests: create, redeem success, double-redeem conflict, nonce replay detection, expiry check)

- [x] **Step 2.6**: Create Alembic migration for all tables
  - Directory: `alembic/` with `alembic.ini`, `env.py`, `versions/001_initial_schema.py`
  - All 6 tables with indexes, constraints, and partitioning setup per domain-entities.md
  - **Traces**: Domain Entities (full DDL for all tables)
  - **Test**: `alembic upgrade head` + `alembic downgrade base` succeeds against test PostgreSQL

---

### Phase 3: Infrastructure Adapters (Protocol Pattern)

- [x] **Step 3.1**: Define port interfaces (Protocol classes)
  - File: `src/domain/ports.py`
  - Protocols: `STTPort`, `LLMPort`, `TTSPort`, `AudioStoragePort`, `D2ApiPort`, `SecretsPort`
  - Each protocol defines typed async methods matching NFR Design logical-components.md
  - **Traces**: NFR Design Logical Components Section 1.2 (C10-C13 protocol pattern)

- [x] **Step 3.2**: Implement S3 Audio Storage Adapter
  - File: `src/infrastructure/adapters/audio_storage.py`
  - Implements `AudioStoragePort`
  - Methods: `upload_chunk(key, data, checksum)`, `delete_chunks(keys)`, `generate_presigned_url(key, ttl=300)`
  - SHA-256 checksum verification before upload (BR-IR-16)
  - S3 key pattern: `interviews/{session_id}/turns/{turn_id}/{chunk_id}.webm`
  - SSE-S3 encryption header on all PutObject calls
  - Uses aioboto3 async client
  - **Traces**: Business Rules BR-IR-16, Domain Entities Section 4, Tech Stack Section 3.2
  - **Test**: `tests/infrastructure/adapters/test_audio_storage.py` (10 tests: upload success, checksum mismatch rejection, presigned URL generation, delete, SSE header present; uses moto S3 mock)

- [x] **Step 3.3**: Implement Bedrock LLM Adapter
  - File: `src/infrastructure/adapters/bedrock_adapter.py`
  - Implements `LLMPort`
  - Methods: `generate_plan(input: PlanInput) -> InterviewPlan`, `evaluate_turn(input: EvalInput) -> LlmEvaluation`
  - Uses aioboto3 for async InvokeModel
  - Plan: Sonnet model; Eval: Haiku model (per tech-stack-decisions.md Section 4.3)
  - Data minimization: only 5 allowed fields in eval prompt (BR-IR-19)
  - Response parsed into typed Pydantic models
  - **Traces**: Business Rules BR-IR-19, BR-IR-20; Tech Stack Section 4.3
  - **Test**: `tests/infrastructure/adapters/test_bedrock_adapter.py` (12 tests: plan generation success, eval success, eval prompt contains only allowed fields, eval prompt excludes PII, response parsing, model ID selection, error handling)

- [x] **Step 3.4**: Implement Transcribe Streaming Adapter
  - File: `src/infrastructure/adapters/transcribe_adapter.py`
  - Implements `STTPort`
  - Method: `transcribe(audio_chunks: list[AudioChunkRef]) -> TranscriptResult`
  - Uses amazon-transcribe-streaming-sdk for async WebSocket streaming
  - Korean language (`ko-KR`), Opus codec, 48000 Hz
  - Returns transcript + confidence score
  - **Traces**: Tech Stack Section 4.4; Business Rules BR-IR-18
  - **Test**: `tests/infrastructure/adapters/test_transcribe_adapter.py` (10 tests: stream start/stop, partial results, final result with confidence, low confidence flag, error handling; mocked SDK)

- [x] **Step 3.5**: Implement Polly TTS Adapter
  - File: `src/infrastructure/adapters/polly_adapter.py`
  - Implements `TTSPort`
  - Method: `synthesize(text: str, voice: str = "Seoyeon") -> AudioData`
  - Uses aioboto3 async for SynthesizeSpeech
  - Neural engine, MP3 output, Korean
  - **Traces**: Tech Stack Section 4.5
  - **Test**: `tests/infrastructure/adapters/test_polly_adapter.py` (8 tests: synthesize success, empty text rejection, voice parameter, output format; mocked)

- [x] **Step 3.6**: Implement D2 API Client
  - File: `src/infrastructure/adapters/d2_client.py`
  - Implements `D2ApiPort`
  - Methods: `get_resume_summary(user_id, resume_id) -> ResumeSummary`, `submit_report_job(payload) -> JobId`
  - httpx async client with connection pool (max_connections=10, keepalive=5)
  - Timeouts: connect=5s, read=10s, write=5s
  - STS AssumeRole for service principal auth (scope `submit:interview-report`)
  - Cached credential (48 min per token TTL)
  - **Traces**: Business Rules BR-IR-25, BR-IR-26, BR-IR-27; Performance Design Section 3.2; Security Design Section 2.2
  - **Test**: `tests/infrastructure/adapters/test_d2_client.py` (10 tests: resume lookup success, 404 handling, report submission success, idempotent submission, auth header present, credential caching, timeout handling)

- [x] **Step 3.7**: Implement Secrets Provider
  - File: `src/infrastructure/adapters/secrets_provider.py`
  - Implements `SecretsPort`
  - Two-slot signing key cache (current + previous) with 120s grace period
  - DB credentials read at startup
  - Rotation detection via periodic poll (every 5 min)
  - **Traces**: Security Design Section 5; Performance Design Section 1.2
  - **Test**: `tests/infrastructure/adapters/test_secrets_provider.py` (10 tests: initial load, cache hit, rotation handling, 2-slot verify, grace period expiry; mocked Secrets Manager via moto)

---

### Phase 4: Cross-Cutting Concerns

- [x] **Step 4.1**: Implement Circuit Breaker Registry
  - File: `src/infrastructure/circuit_breaker.py`
  - Lightweight async circuit breaker with configurable thresholds per dependency
  - 6 instances: Bedrock-plan, Bedrock-eval, Transcribe, Polly, D2-API, RDS
  - States: CLOSED -> OPEN -> HALF_OPEN -> CLOSED
  - Probe jitter (prevents thundering herd)
  - Metrics emission on state change
  - **Traces**: Reliability Design Section 1 (full config table)
  - **Test**: `tests/infrastructure/test_circuit_breaker.py` (15 tests: closed passes, failure counting, threshold trips open, open fast-fails, half-open after delay, probe success closes, probe failure reopens, jitter non-zero, metrics emitted)

- [x] **Step 4.2**: Implement Structured Logging with Redaction
  - File: `src/infrastructure/logging.py`
  - structlog processor pipeline: add_log_level, TimeStamper, correlation_id, service_metadata, redact_sensitive_fields, JSONRenderer
  - Redaction patterns: ticket_id (first 8 chars), nonce/signature/jwt/authorization -> [REDACTED], audio_data -> [BINARY_REDACTED], transcript -> [REDACTED_PII]
  - **Traces**: Security Design Section 6.2, 6.3; Business Rules BR-IR-29, BR-IR-30
  - **Test**: `tests/infrastructure/test_logging.py` (10 tests: redaction of each pattern, correlation_id propagation, JSON output format, no raw ticket in output)

- [x] **Step 4.3**: Implement Rate Limiting
  - File: `src/infrastructure/rate_limiter.py`
  - Sliding window counter for HTTP endpoints (5 req/min/user on ticket endpoint)
  - Token bucket for WebSocket frame rate (10 fps, burst=10)
  - Memory-efficient with TTL cleanup
  - **Traces**: Security Design Section 7; Performance Design Section 4.2
  - **Test**: `tests/infrastructure/test_rate_limiter.py` (12 tests: within limit passes, exceeded limit rejects, window expiry resets, token bucket refill, backpressure after 3s sustained violation)

- [x] **Step 4.4**: Implement Metrics Emitter
  - File: `src/infrastructure/metrics.py`
  - CloudWatch EMF via structured JSON logs
  - Non-blocking emission (asyncio)
  - `measure_latency` async context manager for all operations
  - Key metrics: api_latency_ms, ws_operation_latency_ms, active_sessions, provider_latency_ms, frame_drop_rate, db_pool_wait_ms, error_rate
  - **Traces**: Performance Design Sections 2.3, 7.1
  - **Test**: `tests/infrastructure/test_metrics.py` (8 tests: latency measured, dimensions set, EMF format correct, non-blocking)

---

### Phase 5: Domain Services

- [x] **Step 5.1**: Implement Session Service
  - File: `src/domain/session_service.py`
  - Operations: `create_session(user_id, resume_id, interview_type)`, `resume_session(session_id, user_id)`, `complete_session(session_id, user_id)`, `abandon_session(session_id, user_id)`, `extend_lease(session_id, user_id, lease_token)`
  - State machine enforcement (BR-IR-10)
  - Minimum turn completion check for COMPLETED (BR-IR-11)
  - OCC retry (1 retry on version conflict) (BR-IR-12)
  - Report job idempotency (BR-IR-27)
  - Calls D2 for resume lookup and report submission (BR-IR-25, BR-IR-26)
  - **Traces**: Business Logic Model (Session Creation, Completion); Business Rules BR-IR-10, 11, 12, 25, 26, 27
  - **Test**: `tests/domain/test_session_service.py` (15 tests: create success, create with D2 failure, resume from paused, resume from abandoned fails, complete with turns, complete without turns -> abandoned, OCC retry, report idempotency, lease extension, concurrent access)

- [x] **Step 5.2**: Implement Turn Pipeline Service
  - File: `src/domain/turn_pipeline.py`
  - Operations: `start_turn(session, turn_index)`, `process_audio_chunk(session, turn, chunk, sequence, checksum)`, `commit_audio(session, turn_index)`, `process_turn(session_id, turn_index)` (async pipeline), `skip_turn(session, turn_index)`, `fail_turn(session, turn_index, reason)`
  - Sequential turn enforcement (BR-IR-17)
  - Audio chunk size limit 1 MiB (BR-IR-13)
  - Checksum verification (BR-IR-16)
  - Max duration 300s (BR-IR-15)
  - Low confidence handling (BR-IR-18)
  - TTS feedback length bounds 100-500 (BR-IR-20)
  - **Traces**: Business Logic Model (Turn Processing Pipeline); Business Rules BR-IR-13 through 20
  - **Test**: `tests/domain/test_turn_pipeline.py` (15 tests: start turn, chunk accepted, chunk too large rejected, checksum mismatch, max duration triggers commit, sequential enforcement, STT -> eval -> TTS pipeline, low confidence flag, feedback truncation, feedback padding, skip turn, fail turn, concurrent turn rejection)

- [x] **Step 5.3**: Implement Plan Generation Service (LangGraph)
  - File: `src/domain/plan_generation.py`
  - Operation: `generate_plan(session_id, resume_id, interview_type)` (background task)
  - LangGraph graph with AsyncPostgresSaver checkpoint
  - CAS update session: INITIALIZING -> ACTIVE with plan
  - Plan validated against InterviewPlan contract (3-30 questions)
  - **Traces**: Business Logic Model (LangGraph: Plan Generation); Tech Stack Section 2.7
  - **Test**: `tests/domain/test_plan_generation.py` (10 tests: plan generated with valid structure, question count bounds, CAS update success, CAS conflict handling, checkpoint written, resume focus areas used, model ID recorded)

- [x] **Step 5.4**: Implement Session Resume Handler
  - File: `src/domain/session_resume.py`
  - Operation: `handle_resume(session_id, user_id)` called after reconnect auth
  - Restore LangGraph state from checkpoint (BR-IR-24)
  - Partial turn restart: AWAITING_RESPONSE/TRANSCRIBING -> reset to QUESTION_DELIVERED (BR-IR-22)
  - Delete partial audio chunks from S3
  - No resume from ABANDONED (BR-IR-23)
  - **Traces**: Business Logic Model (Session Resume Flow); Business Rules BR-IR-21 through 24
  - **Test**: `tests/domain/test_session_resume.py` (12 tests: resume from paused, partial turn restart, S3 cleanup on restart, evaluating turn continues, abandoned session rejected, checkpoint restored, reconnect window timing)

---

### Phase 6: Presentation Layer (HTTP + WebSocket Controllers)

- [x] **Step 6.1**: Rewrite HTTP API Controller
  - File: `src/api/http_controller.py`
  - Routes: `POST /api/v1/interviews/ticket`, `POST /api/v1/interviews/sessions`, `GET /api/v1/interviews/sessions/{id}`, `GET /api/v1/interviews/sessions/{id}/turns`, `GET /health`, `GET /ready`
  - Pydantic v2 strict request/response models
  - JWT verify dependency on all authenticated routes
  - Rate limiting on ticket endpoint (5 req/min/user)
  - Strip x-user-id headers (Security Design Section 1.1)
  - **Traces**: NFR Design Logical Components C1; Security Design Section 1.1, 7; Business Rules BR-IR-05
  - **Test**: `tests/api/test_http_controller.py` (15 tests: ticket issuance success, invalid type rejected, rate limit exceeded, session read, turns list, health/ready, JWT required, x-user-id stripped, Pydantic validation errors, 404 on missing session)

- [x] **Step 6.2**: Implement WebSocket Controller with Auth-Before-Accept
  - File: `src/api/ws_controller.py`
  - Route: `WS /api/v1/interviews/ws`
  - Phase 1: Ticket validation during HTTP upgrade (before 101) (BR-IR-06)
  - Phase 2: Session init within 5s (BR-IR-07), lease acquisition (BR-IR-08)
  - Phase 3: Message routing by discriminated union type (heartbeat, start_turn, audio_chunk, end_response, skip_question, end_session)
  - Heartbeat every 15s, 3 missed = disconnect (BR-IR-09)
  - Frame rate limiter (10 fps token bucket) (BR-IR-14)
  - Frame size limit (1 MiB before buffering)
  - Backpressure signaling
  - Graceful disconnect handler -> PAUSED + abandon timer
  - **Traces**: Business Logic Model (WebSocket Lifecycle Flow); Business Rules BR-IR-06 through 09, 14; Security Design Section 1.2, 1.3
  - **Test**: `tests/api/test_ws_controller.py` (15 tests: valid ticket upgrades, expired ticket rejected before 101, redeemed ticket rejected, init timeout 5s, lease acquired, lease rejected when in use, heartbeat extends lease, missed heartbeat disconnects, audio chunk routed, backpressure signaled, graceful disconnect -> PAUSED, end_session -> COMPLETED, unknown message ignored, binary frame size limit, concurrent connection rejected)

- [x] **Step 6.3**: Implement Connection Event Logger
  - File: `src/api/connection_events.py`
  - Append-only writes to `interview_connection_events` table
  - All event types: UPGRADE_ATTEMPT, UPGRADE_REJECTED, AUTH_SUCCESS, AUTH_FAILED, LEASE_ACQUIRED, LEASE_REJECTED, HEARTBEAT_TIMEOUT, BACKPRESSURE_TRIGGERED, etc.
  - Best-effort (failure does not block WS operations)
  - Correlation ID propagation
  - **Traces**: Security Design Section 6.1; NFR Design Logical Components C18
  - **Test**: `tests/api/test_connection_events.py` (8 tests: event written, failure does not raise, correlation_id present, event_type validated)

---

### Phase 7: Application Bootstrap (main.py rewrite)

- [x] **Step 7.1**: Rewrite `src/main.py` as application factory
  - File: `src/main.py`
  - Startup: initialize DB engine, circuit breaker registry, secrets provider, metrics emitter, D2 client, background task manager
  - Middleware: CORS (restricted origins), x-user-id stripping middleware
  - Include HTTP and WebSocket routers
  - Lifespan handler for startup/shutdown
  - Health/ready endpoint wired to deep check (DB `SELECT 1`, S3 HeadBucket)
  - **Traces**: NFR Design Logical Components Section 6.2 (DI wiring); Performance Design Section 3
  - **Test**: `tests/test_app.py` (8 tests: app starts, health endpoint responds, ready endpoint checks DB, CORS headers, x-user-id stripped, graceful shutdown)

- [x] **Step 7.2**: Implement Background Task Manager
  - File: `src/infrastructure/background_tasks.py`
  - Tasks: abandon sweep (30s interval), memory watchdog (10s)
  - Abandon sweep: find PAUSED sessions with updated_at < now() - 120s, transition to ABANDONED
  - Memory watchdog: psutil RSS check, pause new sessions if > 80% of 2048 MB
  - **Traces**: NFR Design Logical Components C19; Performance Design Section 6.2; Business Rules BR-IR-21
  - **Test**: `tests/infrastructure/test_background_tasks.py` (10 tests: abandon sweep finds candidates, abandon sweep transitions, memory watchdog emits metric, memory high pauses accepts, memory low resumes, sweep does not affect active sessions)

---

### Phase 8: Auth Middleware Rewrite

- [x] **Step 8.1**: Rewrite JWT Verifier with JWKS cache
  - File: `src/auth/jwt_verifier.py`
  - PyJWT + jwcrypto for RS256 verification
  - JWKS cache: `cachetools.TTLCache(maxsize=10, ttl=3600)`
  - Force-refresh throttled (1 per 60s with asyncio.Lock)
  - Claims validation: exp (30s skew), iss (Cognito pool URL), aud/client_id, token_use=access
  - Returns `UserIdentity(sub, email)`
  - **Traces**: Security Design Section 1.1; Performance Design Section 1.2
  - **Test**: `tests/auth/test_jwt_verifier.py` (12 tests: valid token verified, expired rejected, wrong issuer rejected, wrong audience rejected, kid lookup, JWKS cache hit, JWKS cache miss fetches, force refresh throttled, clock skew tolerance)

- [x] **Step 8.2**: Implement Ticket Validator
  - File: `src/auth/ticket_validator.py`
  - Validate: found + not redeemed + not expired + audience matches Host + HMAC signature valid + nonce not replayed
  - CAS redeem (atomic single-use)
  - HMAC-SHA256 over canonical payload: `session_id || user_id || audience || nonce || expires_at_epoch || protocol_major`
  - 2-slot signing key verification (current + previous during rotation grace)
  - **Traces**: Security Design Section 1.2; Business Rules BR-IR-01 through 04
  - **Test**: `tests/auth/test_ticket_validator.py` (15 tests: valid ticket accepted, expired rejected, already redeemed rejected, audience mismatch rejected, signature mismatch rejected, nonce replay rejected, CAS concurrent redeem, rotation grace period, canonical payload construction)

- [x] **Step 8.3**: Implement Ticket Issuance Service
  - File: `src/auth/ticket_service.py`
  - `issue_ticket(user_id, session_id, audience, protocol_major=1) -> Ticket`
  - Generate 32-byte random nonce
  - Compute HMAC-SHA256 signature
  - Set expires_at = now() + 120s
  - Persist to DB via ticket repository
  - **Traces**: Business Logic Model (HTTP API: Ticket Issuance Flow); Business Rules BR-IR-01, 03, 05
  - **Test**: `tests/auth/test_ticket_service.py` (10 tests: ticket created with correct fields, nonce is 32 bytes, signature is 32 bytes, expiry is 120s, audience set, user_id from JWT sub)

---

### Phase 9: Integration Tests

- [x] **Step 9.1**: Create integration test fixtures
  - File: `tests/conftest.py`
  - testcontainers PostgreSQL 16 fixture (real DB)
  - Alembic migration fixture (apply schema to test DB)
  - moto fixtures for S3, Secrets Manager, STS
  - FastAPI TestClient fixture
  - Mock Bedrock/Transcribe/Polly responses fixture
  - **Traces**: Tech Stack Section 5.3, 5.2

- [x] **Step 9.2**: Session lifecycle integration tests
  - File: `tests/integration/test_session_lifecycle.py`
  - Tests: full session flow (create -> plan -> active -> turns -> complete), abandon timer, resume after disconnect, OCC conflict resolution
  - Uses real PostgreSQL via testcontainers
  - **Traces**: FR-INT-001, FR-INT-002, FR-INT-004
  - 12 tests

- [x] **Step 9.3**: WebSocket auth integration tests
  - File: `tests/integration/test_ws_auth.py`
  - Tests: ticket issuance -> WS upgrade -> session.init -> lease, expired ticket rejected, redeemed ticket rejected, nonce replay, concurrent connection rejected
  - **Traces**: FR-INT-006; Business Rules BR-IR-01 through 09
  - 12 tests

- [x] **Step 9.4**: Turn pipeline integration tests
  - File: `tests/integration/test_turn_pipeline.py`
  - Tests: audio chunk -> S3 upload -> STT -> eval -> TTS -> complete turn, chunk checksum failure, max duration, backpressure
  - **Traces**: FR-INT-002, FR-INT-004, FR-INT-005
  - 10 tests

- [x] **Step 9.5**: Report submission integration tests
  - File: `tests/integration/test_report_submission.py`
  - Tests: session complete -> D2 report job call, idempotent retry, D2 unavailable -> circuit breaker
  - **Traces**: FR-INT-003; Business Rules BR-IR-25, 26, 27
  - 8 tests

---

### Phase 10: Cleanup and Validation

- [x] **Step 10.1**: Remove legacy POC code
  - Delete: old `src/session.py` (replaced by domain entities)
  - Delete: old `src/auth.py` (replaced by auth/ package)
  - Delete: old `src/bedrock.py` (replaced by adapters)
  - Delete: old `src/polly.py` (replaced by adapters)
  - Delete: old `src/transcribe.py` (replaced by adapters)
  - Delete: old `src/ws_handler.py` (replaced by ws_controller.py)
  - Delete: old `tests/test_session.py` and `tests/test_bedrock_mock.py` (replaced by comprehensive tests)
  - Update `src/__init__.py` to export new app

- [x] **Step 10.2**: Add Dockerfile for production
  - File: `Dockerfile` (rewrite)
  - Base: `python:3.12.4-slim-bookworm`
  - Multi-stage build (builder + runtime)
  - Non-root user
  - Health check CMD
  - Single uvicorn worker (horizontal scale via ECS tasks)
  - **Traces**: Tech Stack Section 1 (Python 3.12), Section 2.2 (uvicorn), Section 4.1 (ECS)

- [x] **Step 10.3**: Add `pytest.ini` / `pyproject.toml` test config
  - Coverage target: 80% minimum
  - Test markers: unit, integration, e2e
  - Parallel execution config
  - **Traces**: Tech Stack Section 5.1

- [x] **Step 10.4**: Type checking and linting pass
  - `mypy --strict src/` passes with zero errors
  - `ruff check src/ tests/` passes with zero violations
  - `ruff format --check src/ tests/` passes
  - `bandit -r src/` returns zero High findings
  - **Traces**: Tech Stack Section 1 (mypy strict), Section 2.10 (Ruff)

---

## File Structure (Target)

```
packages/interview-runtime/
  pyproject.toml
  Dockerfile
  alembic.ini
  alembic/
    env.py
    versions/
      001_initial_schema.py
  src/
    __init__.py
    main.py
    config.py
    domain/
      __init__.py
      entities.py
      contracts.py
      ports.py
      session_service.py
      turn_pipeline.py
      plan_generation.py
      session_resume.py
    infrastructure/
      __init__.py
      db/
        __init__.py
        engine.py
        models.py
        session_repository.py
        turn_repository.py
        ticket_repository.py
      adapters/
        __init__.py
        audio_storage.py
        bedrock_adapter.py
        transcribe_adapter.py
        polly_adapter.py
        d2_client.py
        secrets_provider.py
      circuit_breaker.py
      logging.py
      rate_limiter.py
      metrics.py
      background_tasks.py
    auth/
      __init__.py
      jwt_verifier.py
      ticket_validator.py
      ticket_service.py
    api/
      __init__.py
      http_controller.py
      ws_controller.py
      connection_events.py
  tests/
    __init__.py
    conftest.py
    test_app.py
    test_config.py
    domain/
      __init__.py
      test_entities.py
      test_contracts.py
      test_session_service.py
      test_turn_pipeline.py
      test_plan_generation.py
      test_session_resume.py
    infrastructure/
      __init__.py
      db/
        __init__.py
        test_engine.py
        test_session_repository.py
        test_turn_repository.py
        test_ticket_repository.py
      adapters/
        __init__.py
        test_audio_storage.py
        test_bedrock_adapter.py
        test_transcribe_adapter.py
        test_polly_adapter.py
        test_d2_client.py
        test_secrets_provider.py
      test_circuit_breaker.py
      test_logging.py
      test_rate_limiter.py
      test_metrics.py
      test_background_tasks.py
    auth/
      __init__.py
      test_jwt_verifier.py
      test_ticket_validator.py
      test_ticket_service.py
    api/
      __init__.py
      test_http_controller.py
      test_ws_controller.py
      test_connection_events.py
    integration/
      __init__.py
      test_session_lifecycle.py
      test_ws_auth.py
      test_turn_pipeline.py
      test_report_submission.py
```

---

## Traceability Matrix

| Requirement | Steps |
|---|---|
| FR-INT-001 (session start) | 5.1, 5.3, 6.1, 9.2 |
| FR-INT-002 (turn tracking) | 1.3, 1.4, 5.2, 6.2, 9.4 |
| FR-INT-003 (report generation) | 5.1, 3.6, 9.5 |
| FR-INT-004 (failure preservation) | 4.1, 5.2, 5.4, 9.2 |
| FR-INT-005 (no silent failures) | 4.2, 5.2, 6.2 |
| FR-INT-006 (auth/no x-user-id) | 8.1, 8.2, 6.1, 6.2, 9.3 |
| FR-INT-007 (provider POC) | 3.3, 3.4, 3.5 |
| FR-INT-008 (audio retention) | 3.2, 7.2 |
| BR-IR-01 through 05 (tickets) | 8.2, 8.3, 2.5 |
| BR-IR-06 through 09 (WS auth) | 6.2, 8.2 |
| BR-IR-10 through 12 (state machine) | 1.3, 5.1, 2.3 |
| BR-IR-13 through 16 (audio pipeline) | 5.2, 3.2, 6.2 |
| BR-IR-17 through 20 (turn processing) | 5.2, 3.3 |
| BR-IR-21 through 24 (resume) | 5.4, 7.2 |
| BR-IR-25 through 28 (boundaries) | 3.6, 5.1 |
| BR-IR-29, 30 (security/redaction) | 4.2 |

---

## Test Count Summary

| Category | Files | Estimated Tests |
|---|---|---|
| Domain (entities, contracts, services) | 6 | 79 |
| Infrastructure (DB, adapters, cross-cutting) | 14 | 147 |
| Auth | 3 | 37 |
| API (HTTP + WS + events) | 3 | 38 |
| Integration | 4 | 42 |
| App-level | 2 | 18 |
| **Total** | **32** | **361** |

Target: >=80% line coverage across all source files.

---

## Execution Order and Dependencies

```
Phase 1 (foundation) -- no deps
    |
    v
Phase 2 (data access) -- depends on Phase 1 entities/config
    |
    v
Phase 3 (adapters) -- depends on Phase 1 ports
    |
    v
Phase 4 (cross-cutting) -- depends on Phase 1 config
    |
    v
Phase 5 (domain services) -- depends on Phase 2, 3, 4
    |
    v
Phase 6 (presentation) -- depends on Phase 5, 8
    |
    v
Phase 7 (bootstrap) -- depends on all above
    |
    v
Phase 8 (auth) -- depends on Phase 2 (ticket repo), Phase 3.7 (secrets)
    |
    v
Phase 9 (integration tests) -- depends on all above
    |
    v
Phase 10 (cleanup) -- after all code is in place
```

Note: Phases 3, 4, and 8 can be parallelized as they depend only on Phase 1/2.

---

## Review

**Verdict**: READY for Code Generation Part 2

All 30 business rules are traceable to implementation steps. All 8 FR-INT requirements map to specific tests. The plan respects: AWS-only target state, no EKS, adapter pattern for providers, OCC on sessions, auth-before-accept on WebSocket, structured logging with redaction, PostgreSQL as single schema authority, and comprehensive test coverage target of 80%+.
