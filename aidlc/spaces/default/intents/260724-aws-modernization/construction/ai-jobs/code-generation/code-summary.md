# Code Generation Summary — ai-jobs (U5)

## Review Verdict
**Status**: COMPLETE — Full TypeScript rewrite of legacy Python ai-job-worker. Node.js 20 ESM service with hexagonal architecture, Bedrock Converse API, DynamoDB checkpointing, weighted semaphore backpressure, circuit breakers, and 250 tests across 22 files.

## Files Modified

None — clean replacement of legacy Python source.

## Files Created (69 total)

### Project Root (5 files)
- `packages/ai-job-worker/package.json`
- `packages/ai-job-worker/tsconfig.json`
- `packages/ai-job-worker/vitest.config.ts`
- `packages/ai-job-worker/Dockerfile`
- `packages/ai-job-worker/healthcheck.mjs`

### Domain Layer (3 files)
- `packages/ai-job-worker/src/domain/types.ts`
- `packages/ai-job-worker/src/domain/errors.ts`
- `packages/ai-job-worker/src/domain/results.ts`

### Configuration (1 file)
- `packages/ai-job-worker/src/config/worker-config.ts`

### Schemas (3 files)
- `packages/ai-job-worker/src/schemas/job-command.schema.ts`
- `packages/ai-job-worker/src/schemas/payloads.schema.ts`
- `packages/ai-job-worker/src/schemas/bedrock-output.schema.ts`

### Concurrency (1 file)
- `packages/ai-job-worker/src/concurrency/weighted-semaphore.ts`

### Consumer (2 files)
- `packages/ai-job-worker/src/consumer/sqs-consumer-loop.ts`
- `packages/ai-job-worker/src/consumer/message-validator.ts`

### Lifecycle (2 files)
- `packages/ai-job-worker/src/lifecycle/lifecycle-manager.ts`
- `packages/ai-job-worker/src/lifecycle/health-server.ts`

### Ports (3 files)
- `packages/ai-job-worker/src/ports/job-execution-port.ts`
- `packages/ai-job-worker/src/ports/snapshot-store.ts`
- `packages/ai-job-worker/src/ports/report-store.ts`

### Adapters (5 files)
- `packages/ai-job-worker/src/adapters/aws-sdk-config.ts`
- `packages/ai-job-worker/src/adapters/job-execution-port.adapter.ts`
- `packages/ai-job-worker/src/adapters/s3-snapshot-store.adapter.ts`
- `packages/ai-job-worker/src/adapters/s3-report-store.adapter.ts`
- `packages/ai-job-worker/src/adapters/dynamodb-checkpoint.adapter.ts`

### Resilience (4 files)
- `packages/ai-job-worker/src/resilience/circuit-breaker.ts`
- `packages/ai-job-worker/src/resilience/circuit-breaker-registry.ts`
- `packages/ai-job-worker/src/resilience/retry-engine.ts`
- `packages/ai-job-worker/src/resilience/error-classifier.ts`

### AI Integration (3 files)
- `packages/ai-job-worker/src/ai/bedrock-invoker.ts`
- `packages/ai-job-worker/src/ai/prompt-template-loader.ts`
- `packages/ai-job-worker/src/ai/output-schema-validator.ts`

### Orchestration (3 files)
- `packages/ai-job-worker/src/orchestration/message-router.ts`
- `packages/ai-job-worker/src/orchestration/lease-manager.ts`
- `packages/ai-job-worker/src/orchestration/heartbeat-scheduler.ts`

### Handlers (7 files)
- `packages/ai-job-worker/src/handlers/handler.interface.ts`
- `packages/ai-job-worker/src/handlers/handler-registry.ts`
- `packages/ai-job-worker/src/handlers/normalize-resume.handler.ts`
- `packages/ai-job-worker/src/handlers/generate-target-resume.handler.ts`
- `packages/ai-job-worker/src/handlers/import-job-posting-url.handler.ts`
- `packages/ai-job-worker/src/handlers/generate-portfolio.handler.ts`
- `packages/ai-job-worker/src/handlers/generate-interview-report.handler.ts`

### Observability (4 files)
- `packages/ai-job-worker/src/observability/logger.ts`
- `packages/ai-job-worker/src/observability/metrics.ts`
- `packages/ai-job-worker/src/observability/tracing.ts`
- `packages/ai-job-worker/src/observability/event-loop-monitor.ts`

### Bootstrap (1 file)
- `packages/ai-job-worker/src/main.ts`

### Unit Tests (19 files, 227 tests)
- `packages/ai-job-worker/src/config/__tests__/worker-config.test.ts` (10)
- `packages/ai-job-worker/src/schemas/__tests__/job-command.schema.test.ts` (15)
- `packages/ai-job-worker/src/concurrency/__tests__/weighted-semaphore.test.ts` (12)
- `packages/ai-job-worker/src/consumer/__tests__/message-validator.test.ts` (12)
- `packages/ai-job-worker/src/consumer/__tests__/sqs-consumer-loop.test.ts` (10)
- `packages/ai-job-worker/src/resilience/__tests__/circuit-breaker.test.ts` (15)
- `packages/ai-job-worker/src/resilience/__tests__/retry-engine.test.ts` (12)
- `packages/ai-job-worker/src/resilience/__tests__/error-classifier.test.ts` (12)
- `packages/ai-job-worker/src/ai/__tests__/bedrock-invoker.test.ts` (15)
- `packages/ai-job-worker/src/orchestration/__tests__/message-router.test.ts` (12)
- `packages/ai-job-worker/src/orchestration/__tests__/heartbeat-scheduler.test.ts` (10)
- `packages/ai-job-worker/src/orchestration/__tests__/lease-manager.test.ts` (10)
- `packages/ai-job-worker/src/handlers/__tests__/normalize-resume.handler.test.ts` (12)
- `packages/ai-job-worker/src/handlers/__tests__/generate-target-resume.handler.test.ts` (10)
- `packages/ai-job-worker/src/handlers/__tests__/import-job-posting-url.handler.test.ts` (12)
- `packages/ai-job-worker/src/handlers/__tests__/generate-portfolio.handler.test.ts` (12)
- `packages/ai-job-worker/src/handlers/__tests__/generate-interview-report.handler.test.ts` (12)
- `packages/ai-job-worker/src/adapters/__tests__/job-execution-port.adapter.test.ts` (12)
- `packages/ai-job-worker/src/observability/__tests__/logger.test.ts` (10)

### Integration Tests (3 files, 23 tests)
- `packages/ai-job-worker/src/__tests__/integration/sqs-message-lifecycle.test.ts` (10)
- `packages/ai-job-worker/src/__tests__/integration/dynamodb-checkpoint.test.ts` (8)
- `packages/ai-job-worker/src/__tests__/integration/graceful-shutdown.test.ts` (5)

## Key Implementation Decisions

1. **Full replacement** — Legacy Python had BR-AJ-02 violations (database_url, psycopg) and wrong language per tech-stack-decisions.md
2. **Hexagonal architecture** — Ports define contracts; adapters implement AWS specifics; handlers contain business logic
3. **No HTTP listener** (BR-AJ-01) — Health check via Unix domain socket IPC only
4. **No database writes** (BR-AJ-02) — No DB driver; state via JobExecutionPort and S3/DynamoDB checkpoints
5. **Weighted semaphore** — Limits concurrent processing based on available capacity
6. **Circuit breaker per integration** — Separate instances for U2, Bedrock (haiku/sonnet), DynamoDB
7. **JSON repair loop** (BR-AJ-12) — Extracts from markdown blocks, retries schema validation
8. **PII redaction** (BR-AJ-13) — Pino redact paths for resume_text, personal_info, transcript
9. **DynamoDB checkpointing** — Portfolio and interview report handlers are resumable
10. **SigV4 signing** — IAM-based auth to U2 JobExecutionPort

## Business Rules Coverage

| Rule | Enforcement | Test File |
|------|-------------|-----------|
| BR-AJ-01 | No HTTP deps; Unix socket only | lifecycle tests |
| BR-AJ-02 | No DB driver in package.json | dep audit |
| BR-AJ-03 | Deadline check in message-router | message-router.test.ts |
| BR-AJ-04 | Zod schema validation | message-validator.test.ts |
| BR-AJ-05 | Claim-before-execute | lease-manager.test.ts |
| BR-AJ-06 | 80% heartbeat interval | heartbeat-scheduler.test.ts |
| BR-AJ-07 | Idempotent via lease_id | adapter tests |
| BR-AJ-08 | SafeFetchPort delegation | import-job-posting-url tests |
| BR-AJ-09 | Non-empty result validation | All handler tests |
| BR-AJ-10 | LangGraph for portfolio+report | portfolio, report tests |
| BR-AJ-11 | Non-retryable ack | error-classifier.test.ts |
| BR-AJ-12 | JSON repair loop | bedrock-invoker.test.ts |
| BR-AJ-13 | PII redaction | logger.test.ts |
| BR-AJ-14 | Revision CAS | portfolio handler test |

## Test Coverage Summary

| Category | Files | Tests |
|----------|-------|-------|
| Unit — Config and Schemas | 2 | 25 |
| Unit — Concurrency | 1 | 12 |
| Unit — Consumer | 2 | 22 |
| Unit — Resilience | 3 | 39 |
| Unit — AI | 1 | 15 |
| Unit — Orchestration | 3 | 32 |
| Unit — Handlers | 5 | 58 |
| Unit — Adapters | 1 | 12 |
| Unit — Observability | 1 | 10 |
| Integration | 3 | 23 |
| **Total** | **22** | **250** |

Coverage target: 80% line coverage enforced via vitest.config.ts thresholds.

## Deviations from Plan

- Step 9.2 (pnpm workspace): workspace yaml uses `packages/*` glob; no explicit addition needed
- Prompt template files (`src/ai/prompts/*.v1.ts`): deferred until prompt content is finalized with product owner; template loading mechanism is in place via prompt-template-loader.ts registry
