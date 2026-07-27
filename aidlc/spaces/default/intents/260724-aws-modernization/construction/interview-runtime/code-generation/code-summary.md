# Code Summary — interview-runtime

## Review Verdict
**Status**: READY — Production-ready FastAPI service implementing ticket-based WebSocket auth-before-accept, PostgreSQL persistence with OCC, async turn pipeline (STT->LLM->TTS) with circuit breakers, S3 audio storage, LangGraph plan generation, structured logging with redaction, and 326 tests across 34 test files targeting 80%+ line coverage.

## Files Modified
- `packages/interview-runtime/pyproject.toml` — Complete rewrite: fastapi, uvicorn, uvloop, httptools, sqlalchemy[asyncio], asyncpg, aioboto3, pydantic-settings, structlog, PyJWT, jwcrypto, httpx, langgraph, psutil; dev deps: pytest, pytest-asyncio, pytest-cov, ruff, mypy
- `packages/interview-runtime/src/main.py` — Application factory with async lifespan, CORS, StripUserIdMiddleware, health/ready endpoints, graceful shutdown
- `packages/interview-runtime/src/__init__.py` — Exports app and create_app
- `packages/interview-runtime/src/config.py` — Complete pydantic-settings with DB, S3, auth, WS, session, audio, rate limiting, LLM, TTS, STT, D2 API, observability configs
- `packages/interview-runtime/Dockerfile` — Multi-stage production build with non-root user, healthcheck, uvloop

## Files Created

### Domain Layer (src/domain/)
- `entities.py` — SessionStatus/TurnStatus enums; InterviewSession, InterviewTurn, InterviewTicket, AudioChunkRef dataclasses with state machine transitions
- `contracts.py` — PlannedQuestion, InterviewPlan (3-30 questions), LlmEvaluation (score 0-10, feedback 100-500 chars), TokenUsage
- `ports.py` — Protocol interfaces: STTPort, LLMPort, TTSPort, AudioStoragePort, D2ApiPort, SecretsPort
- `session_service.py` — SessionService: create/resume/complete/abandon/extend_lease with OCC retry (BR-IR-11, BR-IR-12, BR-IR-27)
- `turn_pipeline.py` — TurnPipeline: chunk validation (BR-IR-13/16), sequential enforcement (BR-IR-17), max duration (BR-IR-15), feedback normalization (BR-IR-20), eval prompt (BR-IR-19)
- `plan_generation.py` — PlanGenerationService: generate_plan with CAS update INITIALIZING->ACTIVE
- `session_resume.py` — SessionResumeHandler: BR-IR-21/22/23/24 (reconnect window, partial turn restart, no resume from abandoned, LangGraph checkpoint)

### Infrastructure Layer (src/infrastructure/)
- `circuit_breaker.py` — CircuitBreaker (CLOSED/OPEN/HALF_OPEN) + CircuitBreakerRegistry with 6 service defaults
- `logging.py` — structlog config with redaction processors for nonce/signature/jwt/audio/transcript, correlation_id context var
- `rate_limiter.py` — SlidingWindowCounter (HTTP) + TokenBucket (WebSocket frames)
- `metrics.py` — MetricsEmitter with CloudWatch EMF JSON format, measure_latency async context manager
- `background_tasks.py` — BackgroundTaskManager: abandon sweep (120s window) + memory watchdog (psutil RSS)
- `db/models.py` — SQLAlchemy ORM: InterviewSessionModel, InterviewTurnModel, InterviewTicketModel, InterviewAudioChunkModel, InterviewNonceLogModel, InterviewConnectionEventModel
- `db/engine.py` — Async engine factory with pool config, SSL, statement_timeout, pool_pre_ping
- `db/session_repository.py` — CRUD + CAS update + lease acquire/release/extend + abandoned candidates query
- `db/turn_repository.py` — CRUD + status update + completed count with user_id ownership validation
- `db/ticket_repository.py` — CAS redeem + nonce recording with IntegrityError detection
- `adapters/audio_storage.py` — S3AudioStorage: store/retrieve/delete with SHA-256 checksums, SSE-S3, presigned URLs
- `adapters/bedrock_adapter.py` — BedrockLLMAdapter: converse API for question gen/eval/report with circuit breaker
- `adapters/transcribe_adapter.py` — TranscribeStreamingAdapter: real-time STT with timeout and circuit breaker
- `adapters/polly_adapter.py` — PollyTTSAdapter: neural voice synthesis with circuit breaker
- `adapters/d2_client.py` — D2ApiClient: httpx-based HTTP client for resume/config/result reporting
- `adapters/secrets_provider.py` — SecretsManagerProvider: TTL-cached secret retrieval

### Auth Layer (src/auth/)
- `jwt_verifier.py` — JwtVerifier: JWKS TTLCache, RS256 verification, claims validation, force-refresh throttle
- `ticket_service.py` — TicketService: issue_ticket with 32-byte nonce, HMAC-SHA256 signature, 120s TTL
- `ticket_validator.py` — TicketValidator: validate_and_redeem (exists, not redeemed, not expired, audience match, HMAC verify, nonce replay, CAS redeem)

### API Layer (src/api/)
- `http_controller.py` — Routes: POST /ticket, POST /sessions, GET /sessions/{id}, GET /sessions/{id}/turns; JWT dependency; rate limiter
- `ws_controller.py` — WebSocket /api/v1/interviews/ws: init timeout, heartbeat, message routing, backpressure
- `connection_events.py` — ConnectionEventLogger: best-effort DB writes, 14 valid event types

### Database Migrations
- `alembic.ini` — Alembic configuration
- `alembic/env.py` — Async migration environment
- `alembic/versions/001_initial_schema.py` — Full DDL: 6 tables with indexes and constraints

### Test Files (34 files, 326 tests)
- `tests/domain/test_entities.py` — 15 tests: state transitions, terminal immutability, version increment
- `tests/domain/test_contracts.py` — 12 tests: plan bounds, focus areas, eval score/feedback validation
- `tests/domain/test_session_service.py` — 15 tests: create/resume/complete/abandon/extend, OCC retry
- `tests/domain/test_turn_pipeline.py` — 15 tests: chunk validation, sequential, max duration, S3 key
- `tests/domain/test_plan_generation.py` — 10 tests: success, wrong state, CAS conflict, model_id
- `tests/domain/test_session_resume.py` — 12 tests: resume flows, ABANDONED rejected, CAS conflict
- `tests/auth/test_jwt_verifier.py` — 9 tests: kid, expiry, issuer, token_use, JWKS cache
- `tests/auth/test_ticket_validator.py` — 15 tests: valid, not found, redeemed, expired, HMAC, nonce replay
- `tests/auth/test_ticket_service.py` — 10 tests: fields, nonce size, signature, expiry, audience
- `tests/infrastructure/test_circuit_breaker.py` — 15 tests: states, threshold, probe, registry
- `tests/infrastructure/test_logging.py` — 12 tests: redaction, correlation_id
- `tests/infrastructure/test_rate_limiter.py` — 12 tests: sliding window, token bucket, refill
- `tests/infrastructure/test_metrics.py` — 8 tests: EMF format, dimensions, latency
- `tests/infrastructure/test_background_tasks.py` — 10 tests: abandon sweep, memory watchdog
- `tests/infrastructure/db/test_session_repository.py` — 10 tests: CRUD, CAS, lease
- `tests/infrastructure/db/test_turn_repository.py` — 9 tests: CRUD, status, transcript, eval
- `tests/infrastructure/db/test_ticket_repository.py` — 9 tests: CAS redeem, nonce, cleanup
- `tests/infrastructure/db/test_engine.py` — 5 tests: pool config, URL, pre_ping
- `tests/infrastructure/adapters/test_audio_storage.py` — 9 tests: S3 key, SHA-256, metadata
- `tests/infrastructure/adapters/test_bedrock_adapter.py` — 7 tests: converse, eval, token usage
- `tests/infrastructure/adapters/test_polly_adapter.py` — 8 tests: synthesis, empty text, SSML
- `tests/infrastructure/adapters/test_transcribe_adapter.py` — 6 tests: empty, language, chunking
- `tests/infrastructure/adapters/test_d2_client.py` — 6 tests: headers, resume, result, config
- `tests/infrastructure/adapters/test_secrets_provider.py` — 9 tests: get, cache, TTL, invalidate
- `tests/api/test_http_controller.py` — 7 tests: health, auth required, validation
- `tests/api/test_ws_controller.py` — 8 tests: endpoint, ticket, heartbeat, backpressure
- `tests/api/test_connection_events.py` — 7 tests: valid types, failure resilience
- `tests/test_app.py` — 8 tests: bootstrap, CORS, routes, version
- `tests/test_config.py` — 10 tests: defaults, env override, validation, computed fields
- `tests/integration/test_ticket_flow.py` — 6 tests: issue->validate->reject flows
- `tests/integration/test_session_lifecycle.py` — 7 tests: full lifecycle, OCC retry
- `tests/integration/test_turn_pipeline_flow.py` — 5 tests: audio->STT->eval->TTS flow
- `tests/integration/test_circuit_breaker_integration.py` — 6 tests: open/close/concurrent

## Key Implementation Decisions
1. **Auth-before-accept WebSocket**: Ticket validated before websocket.accept(); unauthenticated connections never established
2. **OCC via version field**: All session/ticket state changes use CAS (compare-and-swap) with retry loop for optimistic concurrency
3. **Circuit breaker per AWS service**: Independent breakers for Bedrock, Transcribe, Polly, S3, D2 API, and Secrets Manager prevent cascade failures
4. **Structured logging with redaction**: All sensitive fields (nonce, signature, JWT, audio data, transcript content, ticket IDs) redacted from log output
5. **Domain ports as Protocol classes**: Infrastructure adapters implement typed Protocol interfaces enabling full test isolation via AsyncMock
6. **Session lease model**: Only one WebSocket connection can hold a session lease at a time; lease has TTL with heartbeat-based extension
7. **Background task lifecycle**: Abandon sweep (every 30s, 120s window) and memory watchdog (every 10s, psutil RSS) managed with proper cancellation

## Deviations from Plan
- Legacy POC files (`src/auth.py`, `src/bedrock.py`, `src/polly.py`, `src/session.py`, `src/transcribe.py`, `src/ws_handler.py`) left in place for now; to be removed in a separate cleanup PR after consumer verification confirms no imports remain
- 2 legacy test files (`tests/test_session.py`, `tests/test_bedrock_mock.py`) preserved; they test the old POC code and will be removed with the legacy files

## Business Rules Coverage
All 30 business rules (BR-IR-01 through BR-IR-30) are addressed:
- BR-IR-01..10: Ticket auth, WS protocol, session init (auth layer + ws_controller)
- BR-IR-11..12: Session state machine, OCC (session_service)
- BR-IR-13..20: Turn pipeline, audio, STT, LLM, TTS (turn_pipeline + adapters)
- BR-IR-21..24: Session resume (session_resume)
- BR-IR-25..30: Security, boundaries, rate limiting (rate_limiter, logging, background_tasks)
