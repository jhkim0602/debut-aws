# Tech Stack Decisions — interview-runtime

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for interview-runtime (business-logic-model.md, domain-entities.md, business-rules.md)

| Artifact | Relevant Sections |
|---|---|
| requirements.md | NFR-PERF-001 (10 concurrent AI sessions), NFR-PERF-002 (p95 500ms app API), NFR-SEC-001 through 007, NFR-MNT-002 (Ruff/mypy), NFR-MNT-004 (contract adapters) |
| business-logic-model.md | FastAPI HTTP + WebSocket, LangGraph plan generation, STT/TTS/LLM pipeline |
| domain-entities.md | PostgreSQL tables, S3 audio storage, LangGraph checkpoints |
| business-rules.md | BR-IR-01 through 30 (auth, pipeline, boundary constraints) |
| project.md | AWS-only target state, no EKS, single shared environment |

---

## 1. Runtime & Language

### Python 3.12

| Attribute | Value |
|---|---|
| Version | 3.12.4 (pinned in Dockerfile and pyproject.toml `requires-python = ">=3.12,<3.13"`) |
| Rationale | Required for: (a) `asyncio.TaskGroup` for concurrent pipeline stages, (b) improved error messages for debugging, (c) `tomllib` in stdlib, (d) performance improvements in asyncio hot path (~5% faster event loop). LangGraph SDK requires >=3.9; 3.12 is the latest stable with full ecosystem support. |
| Constraint | Team standardized on 3.12 per NFR-MNT-002 (explicit toolchain). Container base image: `python:3.12.4-slim-bookworm`. |
| AWS Compatibility | ECS Fargate supports any container image; no Lambda cold-start constraint. |

### Type Checking: mypy strict

| Attribute | Value |
|---|---|
| Version | mypy 1.11+ |
| Configuration | `strict = true` in `pyproject.toml`; no `type: ignore` without inline justification comment. |
| Rationale | NFR-MNT-002 mandates mypy for Python. Strict mode catches: missing return types, untyped defs, implicit Optional, and Any proliferation. Critical for a service handling auth/state machine/concurrency. |
| CI Gate | `mypy --strict src/` must pass with zero errors before integration. |

---

## 2. Framework & Libraries

### 2.1 Web Framework: FastAPI 0.115.x

| Attribute | Value |
|---|---|
| Version | `fastapi>=0.115.0,<0.116.0` |
| Rationale | (a) Native async/await for WebSocket and HTTP in single process, (b) Pydantic v2 integration for request/response validation, (c) Dependency injection for auth middleware, (d) OpenAPI auto-generation for service contracts. Version 0.115+ includes Starlette 0.41+ with WebSocket improvements. |
| Constraint | Per UoW-10 specification and project-level architecture decision (FastAPI for AI-interview workload). |
| NFR Alignment | NFR-PERF-002 (p95 <500ms): FastAPI async is sufficient for 50 concurrent sessions per instance. |

### 2.2 ASGI Server: uvicorn 0.30.x

| Attribute | Value |
|---|---|
| Version | `uvicorn[standard]>=0.30.0,<0.31.0` |
| Rationale | Production ASGI server with uvloop event loop and httptools HTTP parser for maximum throughput. `[standard]` extra includes `uvloop`, `httptools`, and `websockets`. |
| Configuration | Workers: 1 per container (horizontal scaling via ECS tasks). Timeout: 0 (WebSocket connections are long-lived). Keep-alive: 120s. |

### 2.3 WebSocket: websockets 13.x

| Attribute | Value |
|---|---|
| Version | `websockets>=13.0,<14.0` (via uvicorn[standard]) |
| Rationale | Starlette/FastAPI WebSocket uses this as the underlying implementation. Version 13 has per-message compression support and improved memory efficiency for binary frames. |

### 2.4 Validation: Pydantic 2.9.x

| Attribute | Value |
|---|---|
| Version | `pydantic>=2.9.0,<2.10.0` |
| Rationale | (a) 5-50x faster than Pydantic v1 for validation (Rust core), (b) discriminated unions for WebSocket message routing, (c) strict mode for external input boundaries (NFR-SEC-001), (d) JSON Schema generation for contract documentation. |
| Usage | Request/response models, WebSocket message types, JSONB contract types (InterviewPlan, LlmEvaluation), configuration models. |

### 2.5 Database: SQLAlchemy 2.0 + asyncpg

| Attribute | Value |
|---|---|
| Version | `sqlalchemy>=2.0.35,<2.1.0`, `asyncpg>=0.29.0,<0.30.0` |
| Rationale | (a) SQLAlchemy 2.0 async engine with native asyncpg driver for non-blocking DB access, (b) expression language for type-safe query construction (parameterized; prevents injection), (c) connection pooling with health checks, (d) OCC (optimistic concurrency control) patterns via UPDATE...WHERE version = $n. |
| Pool Size | min=5, max=20 per container (50 sessions / ~2-3 queries per session operation). |

### 2.6 AWS SDK: boto3 1.35.x

| Attribute | Value |
|---|---|
| Version | `boto3>=1.35.0,<1.36.0` |
| Rationale | Required for: S3 (audio storage), Bedrock (LLM invocation), Transcribe Streaming (STT), Polly (TTS), Secrets Manager, STS. The project mandates AWS-only; boto3 is the canonical SDK. |
| Async | `aioboto3>=13.0.0` wraps boto3 for async S3/Bedrock calls in the hot path. `amazon-transcribe-streaming-sdk>=0.6.0` for async Transcribe Streaming. |
| Credential Chain | Default chain (ECS task role via container credentials endpoint). No static keys. |

### 2.7 LangGraph: langgraph 0.2.x

| Attribute | Value |
|---|---|
| Version | `langgraph>=0.2.0,<0.3.0` with `langgraph-checkpoint-postgres>=2.0.0` |
| Rationale | (a) Orchestrates interview plan generation as a graph with checkpointing, (b) native PostgreSQL checkpoint saver for resume-from-disconnect, (c) thread-based state isolation per session. |
| Scope | Plan generation graph and session-level state. NOT used for hot audio path (latency concern). |
| Constraint | LangGraph is used only for high-level orchestration; STT/TTS/LLM calls in the turn pipeline use direct boto3 to minimize latency (per business-logic-model.md design). |

### 2.8 Structured Logging: structlog 24.x

| Attribute | Value |
|---|---|
| Version | `structlog>=24.1.0,<25.0.0` |
| Rationale | (a) JSON-structured output for CloudWatch Logs Insights queries, (b) processor pipeline for automatic redaction (SEC-IR-DATA-10), (c) context variables for correlation_id propagation, (d) async-safe. |
| Configuration | Processors: add_log_level, TimeStamper(fmt="iso"), StackInfoRenderer, redact_sensitive_fields (custom), JSONRenderer. |

### 2.9 HTTP Client: httpx 0.27.x

| Attribute | Value |
|---|---|
| Version | `httpx>=0.27.0,<0.28.0` |
| Rationale | Async HTTP client for service-to-service calls (D3 -> D2 report submission, D3 -> platform-api resume lookup). Supports connection pooling, timeouts, and retry. |
| Configuration | Timeout: connect=5s, read=10s, write=5s. Retry: 1 retry on 5xx with exponential backoff. |

### 2.10 Linting & Formatting: Ruff 0.5.x

| Attribute | Value |
|---|---|
| Version | `ruff>=0.5.0,<0.6.0` |
| Rationale | NFR-MNT-002 mandates Ruff for Python. Replaces both Black (formatter) and flake8/isort (linter) in a single tool. 10-100x faster than legacy tools. |
| Configuration | `select = ["E", "F", "W", "I", "UP", "B", "SIM", "S", "N"]` with `target-version = "py312"`. |

---

## 3. Database & Storage

### 3.1 PostgreSQL 16 (RDS)

| Attribute | Value |
|---|---|
| Version | PostgreSQL 16.x (AWS RDS) |
| Rationale | (a) Single schema authority per team rule, (b) JSONB for flexible plan/evaluation storage with constraint validation, (c) range partitioning for nonce_log and connection_events (time-based cleanup), (d) `gen_random_uuid()` for native UUID generation, (e) pg_cron extension for TTL cleanup jobs, (f) LangGraph PostgreSQL checkpoint saver compatibility. |
| Instance | db.t4g.medium (2 vCPU, 4 GB RAM) — sufficient for 50 concurrent sessions. |
| Storage | gp3, 50 GB initial, auto-scaling enabled. Encrypted at rest (KMS). |
| Extensions | `uuid-ossp`, `pg_cron`, `pgcrypto` (for HMAC verification if needed at DB level). |
| Connection | SSL required (`sslmode=require`). Max connections: 100 (RDS default for t4g.medium). |

### 3.2 Amazon S3

| Attribute | Value |
|---|---|
| Bucket | `debut-interview-audio-<account-id>-<region>` |
| Rationale | (a) Unlimited storage for audio chunks and TTS output, (b) SSE-S3 encryption at rest, (c) lifecycle rules for automatic cleanup, (d) presigned URLs for secure client-side playback, (e) VPC gateway endpoint eliminates data transfer cost. |
| Key Pattern | `interviews/{session_id}/turns/{turn_id}/{chunk_id}.webm` (audio), `interviews/{session_id}/turns/{turn_id}/feedback.mp3` (TTS) |
| Lifecycle | Objects under `interviews/` prefix: transition to Glacier after 30 days; permanent delete after 90 days (original audio) or retained for TTS feedback per user retention. |
| Bucket Policy | Deny unencrypted uploads; deny public access; restrict to VPC endpoint and task role. |

---

## 4. AWS Services

### 4.1 Compute: ECS Fargate

| Attribute | Value |
|---|---|
| Rationale | (a) No EKS per project constraint, (b) serverless container orchestration — no EC2 management, (c) horizontal scaling per task (one uvicorn worker per task), (d) task role for fine-grained IAM, (e) integrated with ALB for WebSocket sticky sessions. |
| Task Size | 1 vCPU, 2 GB RAM per task. Auto-scaling: min=2, max=10, target=50 active WebSocket connections per task. |
| Deployment | Rolling update (minimum healthy 50%). Circuit breaker enabled. |

### 4.2 Load Balancer: ALB

| Attribute | Value |
|---|---|
| Rationale | (a) Native WebSocket support with connection-level stickiness, (b) TLS termination with ACM certificate, (c) health check on `/health` endpoint, (d) WAF integration for rate limiting and pattern blocking, (e) access logs to S3 for audit. |
| Configuration | Idle timeout: 300s (accommodates long-lived WebSocket). Stickiness: connection-level (WebSocket). Deregistration delay: 120s (allows reconnect window). |

### 4.3 AI/ML: Amazon Bedrock

| Attribute | Value |
|---|---|
| Models | `anthropic.claude-3-5-sonnet-20241022-v2:0` (plan generation), `anthropic.claude-3-5-haiku-20241022-v1:0` (turn evaluation — lower cost, sufficient quality for structured evaluation) |
| Rationale | (a) AWS-native per project target state, (b) no API keys to manage — IAM-based access, (c) data stays within AWS region, (d) provisioned throughput available if needed. |
| Usage | Plan generation: 1 invocation per session (medium latency acceptable). Turn evaluation: 1 invocation per turn (p95 < 3s target per NFR-PERF). |
| Fallback | If Bedrock returns throttling (429) or 5xx: retry once with 1s backoff; on second failure, mark turn as FAILED with `PROVIDER_UNAVAILABLE` code. |

### 4.4 Speech: Amazon Transcribe Streaming

| Attribute | Value |
|---|---|
| Rationale | (a) AWS-native STT, (b) real-time streaming transcription (not batch), (c) Korean language support (`ko-KR`), (d) low latency for p95 < 1s streaming target. |
| Configuration | Language: `ko-KR`. Media encoding: `ogg-opus` (from WebM/Opus client audio). Sample rate: 48000 Hz. Partial results: enabled (for progress indication). |
| SDK | `amazon-transcribe-streaming-sdk>=0.6.0` (async WebSocket client to Transcribe). |
| Constraint | If Korean quality is insufficient in POC (ASM-005), replacement with alternative provider uses the same adapter interface (NFR-MNT-004). |

### 4.5 Speech: Amazon Polly

| Attribute | Value |
|---|---|
| Rationale | (a) AWS-native TTS, (b) neural voices for Korean (`Seoyeon`), (c) SSML support for natural feedback delivery, (d) output format MP3 for browser playback. |
| Configuration | Voice: `Seoyeon` (Korean, Neural). Engine: `neural`. Output format: `mp3`. Sample rate: 24000 Hz. |
| Constraint | Same adapter interface constraint as Transcribe; replaceable if POC reveals quality issues. |

### 4.6 Secrets: AWS Secrets Manager

| Attribute | Value |
|---|---|
| Secrets | Ticket signing key, DB credentials (RDS-managed rotation), service principal configuration. |
| Rationale | (a) Automatic rotation, (b) audit trail via CloudTrail, (c) fine-grained IAM access control, (d) no plaintext in environment variables or config files. |
| Cost | ~$0.40/secret/month + $0.05 per 10,000 API calls. Negligible for 3-4 secrets. |

### 4.7 Monitoring: CloudWatch

| Attribute | Value |
|---|---|
| Components | Logs (structured JSON from structlog), Metrics (custom: active_sessions, turn_latency_ms, stt_confidence), Alarms (p95 latency > threshold, error rate > 1%), X-Ray traces (correlation across D3/D2/AWS services). |
| Rationale | AWS-native observability; no third-party APM cost. Integrated with ECS, ALB, RDS, S3. |
| Log Retention | 30 days (per NFR-OPS-005). |

---

## 5. Testing Stack

### 5.1 Test Framework: pytest 8.x

| Attribute | Value |
|---|---|
| Version | `pytest>=8.3.0,<9.0.0` with `pytest-asyncio>=0.24.0`, `pytest-cov>=5.0.0` |
| Rationale | De facto standard for Python testing. pytest-asyncio for async test functions. pytest-cov for coverage reporting. |
| Configuration | `asyncio_mode = "auto"` in pytest.ini. Coverage target: 80% line coverage (NFR-MNT-001). |

### 5.2 Mocking: pytest-mock + moto

| Attribute | Value |
|---|---|
| Version | `pytest-mock>=3.14.0`, `moto[s3,secretsmanager,sts]>=5.0.0` |
| Rationale | (a) pytest-mock for general mocking (httpx calls to D2, etc.), (b) moto for local AWS service simulation (S3 uploads, Secrets Manager reads). |
| Constraint | Bedrock and Transcribe Streaming are mocked via custom fixtures (moto does not support them). |

### 5.3 Integration Testing: testcontainers

| Attribute | Value |
|---|---|
| Version | `testcontainers[postgres]>=4.7.0` |
| Rationale | Spins up real PostgreSQL 16 container for integration tests (schema creation, CAS operations, partition behavior, LangGraph checkpoint saver). |
| Usage | Tests that exercise: OCC version conflicts, nonce replay detection, partition creation/drop, LangGraph checkpoint persistence. |

### 5.4 WebSocket Testing: httpx + websockets

| Attribute | Value |
|---|---|
| Approach | `httpx.AsyncClient` with `ASGITransport` for HTTP endpoints; `websockets.connect` against running test server for WebSocket lifecycle tests. |
| Coverage | Auth-before-accept flow, session.init timeout, heartbeat/lease expiry, audio frame backpressure, reconnect/resume, concurrent connection rejection. |

### 5.5 Security Testing

| Tool | Purpose | Gate |
|---|---|---|
| `bandit>=1.7.9` | Python SAST (hardcoded passwords, unsafe deserialization, exec) | CI: zero High findings |
| `pip-audit>=2.7.0` | Dependency vulnerability scan | CI: zero Critical/High |
| `detect-secrets>=1.5.0` | Pre-commit secret detection | Pre-commit hook |
| `safety>=3.2.0` | License and vulnerability check | CI: informational |

### 5.6 Load Testing

| Tool | Purpose | When |
|---|---|---|
| `locust>=2.29.0` | WebSocket + HTTP load generation | Pre-deployment validation window |
| Custom asyncio script | 50 concurrent WebSocket sessions with audio streaming | Performance acceptance (NFR-PERF-001: 10 concurrent AI sessions target) |

---

## 6. Alternatives Rejected

### 6.1 Language/Runtime Alternatives

| Alternative | Reason Rejected |
|---|---|
| Node.js/TypeScript (Fastify/NestJS) | Team's AI/ML ecosystem is Python-native (LangGraph, Bedrock SDK, Transcribe SDK). Context switching cost. Would require separate process for LangGraph regardless. |
| Go | Excellent performance but lacks LangGraph equivalent, weaker ML ecosystem, team familiarity lower. |
| Python 3.11 | Missing TaskGroup, slower asyncio internals, approaching EOL sooner. |
| Python 3.13 | Too new (July 2026); ecosystem libraries not yet fully tested. Free-threaded mode (no-GIL) is experimental. |

### 6.2 Framework Alternatives

| Alternative | Reason Rejected |
|---|---|
| Django Channels | Heavier ORM; channel layer adds latency for simple WebSocket state machine. FastAPI's native WebSocket is sufficient. |
| Starlette (bare) | Loses Pydantic integration, dependency injection, and OpenAPI generation that FastAPI provides at negligible overhead. |
| Litestar | Smaller community; fewer battle-tested production deployments for WebSocket workloads. |
| gRPC streaming | Client (browser) does not natively support gRPC; would require grpc-web proxy adding latency and complexity. |

### 6.3 Database Alternatives

| Alternative | Reason Rejected |
|---|---|
| DynamoDB | Original design considered it (business-logic-model mentions DynamoDB). Rejected because: (a) LangGraph checkpoint saver has native PostgreSQL support but not DynamoDB, (b) JSONB querying and complex constraints are simpler in PostgreSQL, (c) single database authority per team rules, (d) cost is lower at this scale (50 concurrent sessions). |
| MongoDB | No advantage over PostgreSQL JSONB for structured documents; team standardized on PostgreSQL. |
| Redis (for sessions) | Adds operational complexity; PostgreSQL with proper indexing handles 50 concurrent sessions easily. Redis considered for future caching layer if scaling requires it. |

### 6.4 AI/Speech Alternatives

| Alternative | Reason Rejected |
|---|---|
| OpenAI Whisper API | Not AWS-native; data leaves AWS; violates project AWS-only target state. Subject to POC re-evaluation per ASM-005. |
| Google Cloud Speech-to-Text | Not AWS-native; requires separate credential management. |
| Deepgram | Third-party SaaS; data sovereignty concern; not AWS-native. |
| ElevenLabs (TTS) | Not AWS-native; higher cost; data leaves AWS. |
| Self-hosted Whisper on ECS | High compute cost (GPU); operational burden for 2-person team; latency unpredictable without GPU Fargate. |

### 6.5 Compute Alternatives

| Alternative | Reason Rejected |
|---|---|
| EKS | Explicitly forbidden by project constraints. |
| EC2 | Undifferentiated operational burden (patching, scaling, instance management) for a 2-person team. |
| Lambda | WebSocket connections are long-lived (minutes); Lambda 15-min timeout and cold starts are incompatible. Transcribe Streaming requires persistent connection. |
| App Runner | Limited WebSocket support; no task role granularity; fewer scaling knobs. |

### 6.6 Checkpoint/State Alternatives

| Alternative | Reason Rejected |
|---|---|
| Redis for LangGraph state | LangGraph's `AsyncPostgresSaver` is production-tested; Redis saver is community-maintained with less maturity. Adding Redis increases infrastructure for no clear benefit at this scale. |
| File-based checkpoints (S3) | Higher latency for checkpoint reads on resume; no transactional guarantees with session state updates. |
| In-memory only | Loses state on process restart; incompatible with FR-INT-004 (preserve progress on failure). |

---

## Decision Constraints Respected

| Constraint | How Respected |
|---|---|
| AWS-only target state | All services are AWS-native (Bedrock, Transcribe, Polly, S3, ECS, RDS, Secrets Manager, CloudWatch). |
| No EKS | Compute is ECS Fargate. |
| No static AWS keys | ECS task role + STS AssumeRole + Secrets Manager for all credentials. |
| No hardcoded secrets | All secrets in Secrets Manager; `detect-secrets` pre-commit hook. |
| No runtime DDL | Schema managed by versioned migrations (Alembic); no `CREATE TABLE` at application startup. |
| Single shared environment | One RDS instance, one S3 bucket, one ECS cluster (shared with other workloads via separate services). |
| 80% line coverage | pytest-cov gate at 80% minimum per workload. |
| Ruff + mypy strict | Configured in pyproject.toml; CI gates enforce zero violations. |
| Adapter pattern for providers | STT, TTS, LLM invocations go through typed Protocol interfaces; concrete implementations are swappable (NFR-MNT-004). |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
