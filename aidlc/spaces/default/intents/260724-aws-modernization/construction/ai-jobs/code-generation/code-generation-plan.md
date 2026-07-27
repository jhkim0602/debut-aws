# Code Generation Plan — ai-jobs (U5)

## Upstream Coverage

- Consumes: `construction/ai-jobs/functional-design/` (domain-entities, business-rules, business-logic-model)
- Consumes: `construction/ai-jobs/nfr-design/` (logical-components, security-design, performance-design, reliability-design, scalability-design)
- Consumes: `construction/ai-jobs/nfr-requirements/tech-stack-decisions.md`
- Consumes: `construction/ai-jobs/infrastructure-design/deployment-architecture.md`
- Consumes: `inception/units-generation/unit-of-work.md` §UoW-11

## Gap Analysis

### Current State (Legacy Python)

The existing code at `/packages/ai-job-worker` is a minimal Python prototype with:
- `pyproject.toml` — Python 3.12, boto3, pydantic, structlog, psycopg (violates BR-AJ-02)
- `src/main.py` — basic asyncio entrypoint with signal handling
- `src/config.py` — pydantic-settings with database_url (violates BR-AJ-02)
- `src/consumer.py` — basic SQS polling with `asyncio.to_thread` wrapper around sync boto3
- `src/bedrock.py` — basic invoke_model call (legacy API, not Converse)
- `src/handlers/router.py` — routes to 4 handlers by string key
- `src/handlers/resume_tailor.py` — inline prompt, raw text output
- `src/handlers/cover_letter_generate.py` — inline prompt, no schema validation
- `src/handlers/interview_feedback.py` — inline prompt, unvalidated JSON
- `src/handlers/portfolio_generate.py` — inline prompt, unvalidated JSON
- `Dockerfile` — Python-based container

### Target State (TypeScript per tech-stack-decisions.md)

Complete TypeScript rewrite as Node.js 20 ESM service with:
- Typed SQS consumer with weighted semaphore backpressure
- Zod-validated message envelope and per-type payloads
- JobExecutionPort adapter with IAM SigV4 (claim/progress/complete/fail)
- Heartbeat scheduler
- Bedrock Converse API invoker with JSON repair loop
- LangGraph integration for report and portfolio workflows
- DynamoDB checkpoint adapter
- S3 snapshot/report adapters
- Circuit breaker registry
- Structured pino logging with PII redaction
- OpenTelemetry tracing
- Health check via IPC (no HTTP listener)
- Graceful shutdown with visibility extension

### Critical Gaps

1. **Language mismatch** — Existing Python must be fully replaced by TypeScript (tech-stack-decisions.md §1)
2. **Architecture violations** — `database_url` in config (BR-AJ-02); `psycopg` dependency
3. **No lease/claim pattern** — Existing code processes directly without JobExecutionPort interaction
4. **No heartbeat** — Missing entirely
5. **No input validation** — Raw `json.loads` without Zod/schema validation
6. **No error classification** — Generic exception catch; no AppError taxonomy
7. **No circuit breakers** — Direct calls without resilience patterns
8. **No observability** — Basic structlog without PII redaction, no OTEL
9. **No tests** — Zero test files exist
10. **Missing job types** — Design specifies NORMALIZE_RESUME, GENERATE_TARGET_RESUME, IMPORT_JOB_POSTING_URL, GENERATE_PORTFOLIO, GENERATE_INTERVIEW_REPORT; legacy has different types
11. **No LangGraph** — Required for report and portfolio generation
12. **No SafeFetchPort** — SSRF prevention missing entirely
13. **No health check** — No IPC or process health mechanism

---

## Implementation Plan

### Phase 1: Project Scaffolding & Core Infrastructure

- [x] **Step 1.1** — Replace `pyproject.toml` and Python source with TypeScript project structure
  - Create `package.json` with name `@aws-debut/ai-job-worker`, type `module`, dependencies per tech-stack-decisions.md §2.1
  - Create `tsconfig.json` with strict mode, ESM, ES2022 target
  - Create `vitest.config.ts` with V8 coverage, 80% threshold
  - Remove `pyproject.toml`, `Dockerfile` (Python), `src/` (Python files)
  - **Traceability**: tech-stack-decisions.md §1, §2; NFR-MNT-002, NFR-MNT-004

- [x] **Step 1.2** — Create configuration loader (C27)
  - File: `src/config/worker-config.ts`
  - Zod schema for WorkerConfig and JobTypeConfig from domain-entities.md §7
  - Load from environment variables
  - Immutable frozen config object
  - **Traceability**: domain-entities.md §7; logical-components.md C27

- [x] **Step 1.3** — Create domain types and enums
  - File: `src/domain/types.ts` — JobType enum, ResourceRef, SnapshotRef, JobCommand, JobLease, AppError
  - File: `src/domain/errors.ts` — Error code catalog, AppError factory, error classification function
  - File: `src/domain/results.ts` — JobResultEnvelope, NormalizedResumeResult, TargetResumeDraftResult, JobPostingDraftResult, PortfolioGenerationResult, InterviewReportResult, AiInvocationMeta
  - **Traceability**: domain-entities.md §3-§5; business-rules.md BR-AJ-11

- [x] **Step 1.4** — Create Zod validation schemas (C4, C15)
  - File: `src/schemas/job-command.schema.ts` — Envelope + discriminated union per JobType
  - File: `src/schemas/payloads.schema.ts` — Per-type payload schemas (5 types)
  - File: `src/schemas/bedrock-output.schema.ts` — Output validation schemas per handler
  - **Traceability**: security-design.md §4; business-rules.md BR-AJ-04, BR-AJ-09

### Phase 2: Core Service Lifecycle

- [x] **Step 2.1** — Create weighted semaphore (C22)
  - File: `src/concurrency/weighted-semaphore.ts`
  - Acquire/release with weight parameter; FIFO wait queue
  - **Traceability**: performance-design.md §4.2; logical-components.md C22

- [x] **Step 2.2** — Create SQS consumer loop (C3)
  - File: `src/consumer/sqs-consumer-loop.ts`
  - Long-poll with backpressure (semaphore-gated batch fetch)
  - Adaptive batch size based on memory pressure and event loop lag
  - Poll timestamp touch for health check
  - **Traceability**: business-logic-model.md §2; performance-design.md §4.1; logical-components.md C3

- [x] **Step 2.3** — Create message validator (C4)
  - File: `src/consumer/message-validator.ts`
  - JSON parse, envelope Zod validation, payload Zod validation by type
  - **Traceability**: security-design.md §4.1; logical-components.md C4

- [x] **Step 2.4** — Create lifecycle manager (C2)
  - File: `src/lifecycle/lifecycle-manager.ts`
  - SIGTERM handler; stop polling; wait for in-flight; extend visibility
  - Graceful shutdown with configurable timeout (default 60s)
  - **Traceability**: performance-design.md §4.3; logical-components.md C2

- [x] **Step 2.5** — Create health server IPC (C28)
  - File: `src/lifecycle/health-server.ts`
  - Unix domain socket for ping/pong
  - Poll timestamp file touch
  - File: `healthcheck.mjs` — ECS container health script
  - **Traceability**: reliability-design.md §3; logical-components.md C28

- [x] **Step 2.6** — Create main bootstrap (C1)
  - File: `src/main.ts`
  - Initialize config, SDK clients, register handlers, start consumer, start health server
  - **Traceability**: logical-components.md C1

### Phase 3: External Adapters

- [x] **Step 3.1** — Create AWS SDK shared configuration
  - File: `src/adapters/aws-sdk-config.ts`
  - Shared HTTPS agent with connection pooling (50 max sockets, keep-alive 5s)
  - SQS, Bedrock, DynamoDB, S3 client instances
  - **Traceability**: performance-design.md §1.3, §3

- [x] **Step 3.2** — Create JobExecutionPort HTTP adapter (C16)
  - File: `src/adapters/job-execution-port.adapter.ts`
  - Interface: `src/ports/job-execution-port.ts`
  - Methods: claim, progress, complete, fail
  - IAM SigV4 request signing
  - **Traceability**: domain-entities.md §3.1; business-rules.md BR-AJ-05, BR-AJ-06; security-design.md §1.2; logical-components.md C16

- [x] **Step 3.3** — Create DynamoDB checkpoint adapter (C17)
  - File: `src/adapters/dynamodb-checkpoint.adapter.ts`
  - LangGraph DynamoDBSaver configuration
  - **Traceability**: domain-entities.md §2; logical-components.md C17

- [x] **Step 3.4** — Create S3 snapshot store adapter (C18)
  - File: `src/adapters/s3-snapshot-store.adapter.ts`
  - Interface: `src/ports/snapshot-store.ts`
  - GetObject with version_id verification, content_hash validation
  - **Traceability**: domain-entities.md §3.3; logical-components.md C18

- [x] **Step 3.5** — Create S3 report store adapter (C19)
  - File: `src/adapters/s3-report-store.adapter.ts`
  - Interface: `src/ports/report-store.ts`
  - PutObject with SSE-KMS encryption
  - **Traceability**: logical-components.md C19; security-design.md §3.1

### Phase 4: Resilience Layer

- [x] **Step 4.1** — Create circuit breaker implementation (C20)
  - File: `src/resilience/circuit-breaker.ts`
  - State machine: CLOSED -> OPEN -> HALF_OPEN -> CLOSED
  - Configurable failure threshold, rate window, half-open probe count
  - File: `src/resilience/circuit-breaker-registry.ts`
  - Instances: u2, bedrock-haiku, bedrock-sonnet, dynamodb
  - **Traceability**: reliability-design.md §1; logical-components.md C20

- [x] **Step 4.2** — Create retry engine (C21)
  - File: `src/resilience/retry-engine.ts`
  - Exponential backoff with full jitter
  - Per-strategy configs: bedrock-api, job-execution-port, bedrock-repair
  - **Traceability**: reliability-design.md §2; logical-components.md C21

- [x] **Step 4.3** — Create error classifier (C26)
  - File: `src/resilience/error-classifier.ts`
  - Map exceptions to AppError codes; determine retryability
  - Complete error code catalog per domain-entities.md §5.2
  - **Traceability**: business-logic-model.md §7; domain-entities.md §5; logical-components.md C26

### Phase 5: AI Integration

- [x] **Step 5.1** — Create Bedrock invoker with JSON repair (C13)
  - File: `src/ai/bedrock-invoker.ts`
  - Converse API invocation
  - JSON repair loop (max attempts per BR-AJ-12)
  - AiInvocationMeta tracking (tokens, latency, model)
  - Circuit breaker and retry integration
  - **Traceability**: business-logic-model.md §6; business-rules.md BR-AJ-09, BR-AJ-12; logical-components.md C13

- [x] **Step 5.2** — Create prompt template loader (C14)
  - File: `src/ai/prompt-template-loader.ts`
  - Directory: `src/ai/prompts/` — versioned prompt templates per capability
  - Template isolation: system instructions + `<document>` boundary
  - **Traceability**: security-design.md §8; logical-components.md C14

- [x] **Step 5.3** — Create output schema validator (C15)
  - File: `src/ai/output-schema-validator.ts`
  - Validates Bedrock JSON output against Zod schemas
  - Reports repair needs on validation failure
  - **Traceability**: security-design.md §4.3; logical-components.md C15

### Phase 6: Job Orchestration

- [x] **Step 6.1** — Create message router (C5)
  - File: `src/orchestration/message-router.ts`
  - Deadline check (BR-AJ-03), schema version check (BR-AJ-04)
  - Dispatch to claim -> handler -> result delivery
  - **Traceability**: business-logic-model.md §3; business-rules.md BR-AJ-03, BR-AJ-04

- [x] **Step 6.2** — Create lease manager (C6)
  - File: `src/orchestration/lease-manager.ts`
  - Call claim via C16; handle ALREADY_TERMINAL, ALREADY_CLAIMED responses
  - **Traceability**: business-rules.md BR-AJ-05, BR-AJ-07; logical-components.md C6

- [x] **Step 6.3** — Create heartbeat scheduler (C7)
  - File: `src/orchestration/heartbeat-scheduler.ts`
  - Periodic progress() at 80% of heartbeat interval
  - Cancellation on job completion
  - Lease expiry detection
  - **Traceability**: business-rules.md BR-AJ-06; business-logic-model.md §4; logical-components.md C7

### Phase 7: Handler Implementations

- [x] **Step 7.1** — Create handler interface and registry
  - File: `src/handlers/handler.interface.ts` — JobHandler interface
  - File: `src/handlers/handler-registry.ts` — Registry mapping JobType to handler
  - **Traceability**: logical-components.md §3.2

- [x] **Step 7.2** — Create Resume Normalisation Handler (C8)
  - File: `src/handlers/normalize-resume.handler.ts`
  - Fetch document via SafeFetchPort (s3_signed_url policy)
  - Extract text (delegate to content-ingestion)
  - Invoke Bedrock for structured extraction
  - Return NormalizedResumeResult
  - **Traceability**: business-logic-model.md §5.1; business-rules.md BR-AJ-08; domain-entities.md §4.2

- [x] **Step 7.3** — Create Target Resume Generation Handler (C9)
  - File: `src/handlers/generate-target-resume.handler.ts`
  - Load source resume and job posting snapshots from S3
  - Invoke Bedrock for tailored resume generation
  - Return TargetResumeDraftResult with match_score, key_matches, gaps
  - **Traceability**: domain-entities.md §4.3; logical-components.md C9

- [x] **Step 7.4** — Create Job Posting URL Import Handler (C10)
  - File: `src/handlers/import-job-posting-url.handler.ts`
  - Delegate to content-ingestion SafeFetchPort (BR-AJ-08)
  - SSRF error classification (BR-AJ-11)
  - Return JobPostingDraftResult
  - **Traceability**: business-logic-model.md §5.2; business-rules.md BR-AJ-08; domain-entities.md §4.4

- [x] **Step 7.5** — Create Portfolio Generation Handler (C11) — LangGraph
  - File: `src/handlers/generate-portfolio.handler.ts`
  - Build LangGraph portfolio graph
  - DynamoDB checkpointing with thread_id = `portfolio:{job_id}`
  - Validate non-empty sections (BR-AJ-09)
  - Return PortfolioGenerationResult with CAS operation_id
  - **Traceability**: business-logic-model.md §5.4; business-rules.md BR-AJ-10, BR-AJ-14; domain-entities.md §4.5

- [x] **Step 7.6** — Create Interview Report Handler (C12) — LangGraph
  - File: `src/handlers/generate-interview-report.handler.ts`
  - Load session data + interview config from S3 snapshots
  - Build LangGraph report graph (turn analysis -> scoring -> summary -> assembly)
  - Validate non-zero scores (BR-AJ-09)
  - Store full report to S3
  - Return InterviewReportResult
  - **Traceability**: business-logic-model.md §5.3; business-rules.md BR-AJ-10; domain-entities.md §4.6

### Phase 8: Observability

- [x] **Step 8.1** — Create structured logger (C23)
  - File: `src/observability/logger.ts`
  - Pino JSON logger with PII redaction paths
  - Structured serializers for JobCommand (no payload, no URLs with credentials)
  - Audit event taxonomy per security-design.md §6.2
  - **Traceability**: security-design.md §6; business-rules.md BR-AJ-13; logical-components.md C23

- [x] **Step 8.2** — Create metrics emitter (C24)
  - File: `src/observability/metrics.ts`
  - OpenTelemetry histograms: job duration, internal overhead, Bedrock latency
  - Counters: jobs processed, jobs failed, circuit state
  - **Traceability**: performance-design.md §2.2; logical-components.md C24

- [x] **Step 8.3** — Create trace context propagator (C25)
  - File: `src/observability/tracing.ts`
  - OpenTelemetry SDK setup; X-Ray compatible propagation
  - correlation_id threading through all operations
  - **Traceability**: logical-components.md C25

- [x] **Step 8.4** — Create event loop monitor
  - File: `src/observability/event-loop-monitor.ts`
  - `monitorEventLoopDelay` with 10ms resolution
  - Log warnings at P95 > 100ms; errors at P99 > 500ms
  - Feed into backpressure decision
  - **Traceability**: performance-design.md §6

### Phase 9: Container & Deployment

- [x] **Step 9.1** — Create Dockerfile (Node.js 20 Alpine ARM64)
  - File: `Dockerfile`
  - Multi-stage build: deps -> build -> runtime
  - `node:20-alpine` base; `NODE_OPTIONS="--max-old-space-size=1536 --enable-source-maps"`
  - No secrets baked in; environment-only configuration
  - Include `healthcheck.mjs` in image
  - **Traceability**: performance-design.md §7; scalability-design.md; deployment-architecture.md

- [x] **Step 9.2** — Add package to pnpm workspace
  - Update `/packages/pnpm-workspace.yaml` to include `ai-job-worker`
  - **Traceability**: tech-stack-decisions.md §1 (monorepo consistency)

### Phase 10: Unit Tests

- [x] **Step 10.1** — Unit tests for configuration loader
  - File: `src/config/__tests__/worker-config.test.ts`
  - Tests: valid env parsing, missing required vars, type coercion, frozen object
  - Count: 10 tests

- [x] **Step 10.2** — Unit tests for Zod schemas
  - File: `src/schemas/__tests__/job-command.schema.test.ts`
  - Tests: valid envelope, schema_version mismatch, missing fields, each payload type valid/invalid
  - Count: 15 tests

- [x] **Step 10.3** — Unit tests for weighted semaphore
  - File: `src/concurrency/__tests__/weighted-semaphore.test.ts`
  - Tests: acquire/release basic, weight-based blocking, FIFO ordering, concurrent acquire, release wakes waiters
  - Count: 12 tests

- [x] **Step 10.4** — Unit tests for message validator
  - File: `src/consumer/__tests__/message-validator.test.ts`
  - Tests: valid message, malformed JSON, envelope validation failure, each payload type
  - Count: 12 tests

- [x] **Step 10.5** — Unit tests for circuit breaker
  - File: `src/resilience/__tests__/circuit-breaker.test.ts`
  - Tests: CLOSED->OPEN transition, OPEN->HALF_OPEN after timeout, HALF_OPEN->CLOSED after probes, failure rate window, non-failure errors ignored, metric emission
  - Count: 15 tests

- [x] **Step 10.6** — Unit tests for retry engine
  - File: `src/resilience/__tests__/retry-engine.test.ts`
  - Tests: success on first attempt, success after retry, exhausts budget, non-retryable immediate fail, backoff calculation, jitter bounds
  - Count: 12 tests

- [x] **Step 10.7** — Unit tests for error classifier
  - File: `src/resilience/__tests__/error-classifier.test.ts`
  - Tests: each error code in catalog mapped correctly, retryable/non-retryable classification, unknown error -> INTERNAL_UNEXPECTED
  - Count: 12 tests

- [x] **Step 10.8** — Unit tests for Bedrock invoker
  - File: `src/ai/__tests__/bedrock-invoker.test.ts`
  - Tests: successful invocation, JSON repair on invalid output, repair budget exhausted, throttling -> retryable, 5xx -> retryable, access denied -> non-retryable, empty result rejection, meta tracking
  - Count: 15 tests

- [x] **Step 10.9** — Unit tests for message router
  - File: `src/orchestration/__tests__/message-router.test.ts`
  - Tests: deadline expired -> fail, schema version mismatch -> dead-letter, claim success -> handler dispatch, claim ALREADY_TERMINAL -> ack, claim ALREADY_CLAIMED -> ack, claim retryable error -> nack, unknown job type
  - Count: 12 tests

- [x] **Step 10.10** — Unit tests for heartbeat scheduler
  - File: `src/orchestration/__tests__/heartbeat-scheduler.test.ts`
  - Tests: fires at 80% interval, cancels on job completion, handles lease expired, handles progress failure gracefully
  - Count: 10 tests

- [x] **Step 10.11** — Unit tests for lease manager
  - File: `src/orchestration/__tests__/lease-manager.test.ts`
  - Tests: successful claim, ALREADY_TERMINAL, ALREADY_CLAIMED, retryable network error, cancel_requested at claim
  - Count: 10 tests

- [x] **Step 10.12** — Unit tests for Resume Normalisation Handler
  - File: `src/handlers/__tests__/normalize-resume.handler.test.ts`
  - Tests: successful PDF extraction + Bedrock invocation, document fetch failure, Bedrock output invalid after repairs, confidence < 0.6 adds warning, empty result rejection
  - Count: 12 tests

- [x] **Step 10.13** — Unit tests for Target Resume Generation Handler
  - File: `src/handlers/__tests__/generate-target-resume.handler.test.ts`
  - Tests: successful generation, snapshot load failure, match_score computation, gaps identification, draft_id deterministic
  - Count: 10 tests

- [x] **Step 10.14** — Unit tests for Job Posting URL Import Handler
  - File: `src/handlers/__tests__/import-job-posting-url.handler.test.ts`
  - Tests: successful extraction, SSRF blocked (private IP), domain not allowed, fetch timeout retryable, parse failure non-retryable
  - Count: 12 tests

- [x] **Step 10.15** — Unit tests for Portfolio Generation Handler
  - File: `src/handlers/__tests__/generate-portfolio.handler.test.ts`
  - Tests: successful LangGraph execution, empty sections rejection (BR-AJ-09), checkpoint resume from DynamoDB, operation_id generation, source_revision in result
  - Count: 12 tests

- [x] **Step 10.16** — Unit tests for Interview Report Handler
  - File: `src/handlers/__tests__/generate-interview-report.handler.test.ts`
  - Tests: successful report generation, zero-score rejection (BR-AJ-09), S3 report storage, LangGraph checkpoint resume, dimension scores validation
  - Count: 12 tests

- [x] **Step 10.17** — Unit tests for SQS consumer loop
  - File: `src/consumer/__tests__/sqs-consumer-loop.test.ts`
  - Tests: polls when semaphore available, waits when full, adaptive batch size on memory pressure, graceful shutdown stops polling, message dispatch to router
  - Count: 12 tests

- [x] **Step 10.18** — Unit tests for JobExecutionPort adapter
  - File: `src/adapters/__tests__/job-execution-port.adapter.test.ts`
  - Tests: claim success/failure, progress call, complete call, fail call, SigV4 signing, circuit breaker integration, timeout handling
  - Count: 12 tests

- [x] **Step 10.19** — Unit tests for logger PII redaction
  - File: `src/observability/__tests__/logger.test.ts`
  - Tests: resume_text redacted, personal_info redacted, transcript redacted, correlation_id preserved, job_id preserved, error codes logged
  - Count: 10 tests

### Phase 11: Integration Tests

- [x] **Step 11.1** — Integration test: SQS message end-to-end
  - File: `src/__tests__/integration/sqs-message-lifecycle.test.ts`
  - Tests: message received -> validated -> claimed -> handler executed -> completed -> ack; retryable error -> nack; non-retryable -> ack + fail
  - Uses: LocalStack (testcontainers) for SQS; nock for U2 mock
  - Count: 10 tests

- [x] **Step 11.2** — Integration test: DynamoDB checkpoint
  - File: `src/__tests__/integration/dynamodb-checkpoint.test.ts`
  - Tests: write checkpoint, read checkpoint, TTL expiry, resume from checkpoint
  - Uses: LocalStack DynamoDB
  - Count: 8 tests

- [x] **Step 11.3** — Integration test: graceful shutdown
  - File: `src/__tests__/integration/graceful-shutdown.test.ts`
  - Tests: SIGTERM stops polling, in-flight completes, visibility extended for incomplete
  - Count: 5 tests

---

## File Structure (Target)

```
packages/ai-job-worker/
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── Dockerfile
├── healthcheck.mjs
├── src/
│   ├── main.ts                              (C1)
│   ├── config/
│   │   ├── worker-config.ts                 (C27)
│   │   └── __tests__/
│   │       └── worker-config.test.ts
│   ├── domain/
│   │   ├── types.ts
│   │   ├── errors.ts
│   │   └── results.ts
│   ├── schemas/
│   │   ├── job-command.schema.ts
│   │   ├── payloads.schema.ts
│   │   ├── bedrock-output.schema.ts
│   │   └── __tests__/
│   │       └── job-command.schema.test.ts
│   ├── concurrency/
│   │   ├── weighted-semaphore.ts            (C22)
│   │   └── __tests__/
│   │       └── weighted-semaphore.test.ts
│   ├── consumer/
│   │   ├── sqs-consumer-loop.ts             (C3)
│   │   ├── message-validator.ts             (C4)
│   │   └── __tests__/
│   │       ├── sqs-consumer-loop.test.ts
│   │       └── message-validator.test.ts
│   ├── lifecycle/
│   │   ├── lifecycle-manager.ts             (C2)
│   │   └── health-server.ts                 (C28)
│   ├── adapters/
│   │   ├── aws-sdk-config.ts
│   │   ├── job-execution-port.adapter.ts    (C16)
│   │   ├── dynamodb-checkpoint.adapter.ts   (C17)
│   │   ├── s3-snapshot-store.adapter.ts     (C18)
│   │   ├── s3-report-store.adapter.ts       (C19)
│   │   └── __tests__/
│   │       └── job-execution-port.adapter.test.ts
│   ├── ports/
│   │   ├── job-execution-port.ts
│   │   ├── snapshot-store.ts
│   │   └── report-store.ts
│   ├── resilience/
│   │   ├── circuit-breaker.ts               (C20)
│   │   ├── circuit-breaker-registry.ts
│   │   ├── retry-engine.ts                  (C21)
│   │   ├── error-classifier.ts             (C26)
│   │   └── __tests__/
│   │       ├── circuit-breaker.test.ts
│   │       ├── retry-engine.test.ts
│   │       └── error-classifier.test.ts
│   ├── ai/
│   │   ├── bedrock-invoker.ts               (C13)
│   │   ├── prompt-template-loader.ts        (C14)
│   │   ├── output-schema-validator.ts       (C15)
│   │   ├── prompts/
│   │   │   ├── normalize-resume.v1.ts
│   │   │   ├── generate-target-resume.v1.ts
│   │   │   ├── generate-portfolio.v1.ts
│   │   │   └── generate-interview-report.v1.ts
│   │   └── __tests__/
│   │       └── bedrock-invoker.test.ts
│   ├── orchestration/
│   │   ├── message-router.ts                (C5)
│   │   ├── lease-manager.ts                 (C6)
│   │   ├── heartbeat-scheduler.ts           (C7)
│   │   └── __tests__/
│   │       ├── message-router.test.ts
│   │       ├── lease-manager.test.ts
│   │       └── heartbeat-scheduler.test.ts
│   ├── handlers/
│   │   ├── handler.interface.ts
│   │   ├── handler-registry.ts
│   │   ├── normalize-resume.handler.ts      (C8)
│   │   ├── generate-target-resume.handler.ts (C9)
│   │   ├── import-job-posting-url.handler.ts (C10)
│   │   ├── generate-portfolio.handler.ts    (C11)
│   │   ├── generate-interview-report.handler.ts (C12)
│   │   └── __tests__/
│   │       ├── normalize-resume.handler.test.ts
│   │       ├── generate-target-resume.handler.test.ts
│   │       ├── import-job-posting-url.handler.test.ts
│   │       ├── generate-portfolio.handler.test.ts
│   │       └── generate-interview-report.handler.test.ts
│   ├── observability/
│   │   ├── logger.ts                        (C23)
│   │   ├── metrics.ts                       (C24)
│   │   ├── tracing.ts                       (C25)
│   │   ├── event-loop-monitor.ts
│   │   └── __tests__/
│   │       └── logger.test.ts
│   └── __tests__/
│       └── integration/
│           ├── sqs-message-lifecycle.test.ts
│           ├── dynamodb-checkpoint.test.ts
│           └── graceful-shutdown.test.ts
```

---

## Execution Order and Dependencies

```
Phase 1 (scaffolding) → no dependency
Phase 2 (lifecycle) → depends on Phase 1
Phase 3 (adapters) → depends on Phase 1
Phase 4 (resilience) → depends on Phase 1
Phase 5 (AI) → depends on Phase 1, Phase 4
Phase 6 (orchestration) → depends on Phase 2, Phase 3, Phase 4
Phase 7 (handlers) → depends on Phase 3, Phase 5, Phase 6
Phase 8 (observability) → depends on Phase 1
Phase 9 (container) → depends on Phase 2, Phase 6
Phase 10 (unit tests) → depends on Phase 1-8
Phase 11 (integration) → depends on Phase 2, Phase 3, Phase 10
```

Phases 1, 3, 4, 5, 8 can run in parallel after Phase 1 completes.

---

## Test Summary

| Category | Test Files | Total Tests |
|---|---|---|
| Unit — Config & Schemas | 2 | 25 |
| Unit — Concurrency | 1 | 12 |
| Unit — Consumer | 2 | 24 |
| Unit — Resilience | 3 | 39 |
| Unit — AI | 1 | 15 |
| Unit — Orchestration | 3 | 32 |
| Unit — Handlers | 5 | 58 |
| Unit — Observability | 1 | 10 |
| Unit — Adapters | 1 | 12 |
| Integration | 3 | 23 |
| **Total** | **22** | **250** |

---

## vitest.config.ts

```typescript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/__tests__/**',
        'src/**/*.test.ts',
        'src/main.ts',
      ],
      thresholds: {
        lines: 80,
        branches: 75,
        functions: 80,
        statements: 80,
      },
    },
    testTimeout: 30000,
    hookTimeout: 30000,
    passWithNoTests: true,
  },
});
```

---

## Business Rules Enforcement Matrix

| Rule | Enforcement Mechanism | Test Coverage |
|---|---|---|
| BR-AJ-01 (No HTTP) | No web framework dep; ESLint rule; security group | CI lint + container scan |
| BR-AJ-02 (No DB write) | No DB driver dep; IAM deny | Dep audit + IAM policy test |
| BR-AJ-03 (Deadline) | message-router.ts pre-check | message-router.test.ts |
| BR-AJ-04 (Schema version) | message-validator.ts | message-validator.test.ts |
| BR-AJ-05 (Claim first) | lease-manager.ts | lease-manager.test.ts |
| BR-AJ-06 (Heartbeat) | heartbeat-scheduler.ts | heartbeat-scheduler.test.ts |
| BR-AJ-07 (Idempotent) | idempotency_key in result | adapter + handler tests |
| BR-AJ-08 (Domain fetch) | SafeFetchPort only | import-job-posting-url.handler.test.ts |
| BR-AJ-09 (No silent success) | Output validation in each handler | All handler tests |
| BR-AJ-10 (LangGraph scope) | Only C11, C12 import LangGraph | Dep graph + lint |
| BR-AJ-11 (Non-retryable ack) | error-classifier.ts | error-classifier.test.ts |
| BR-AJ-12 (Retry budget) | bedrock-invoker.ts repair loop | bedrock-invoker.test.ts |
| BR-AJ-13 (No PII logs) | pino redaction config | logger.test.ts |
| BR-AJ-14 (Revision CAS) | source_revision in result envelope | portfolio handler test |
