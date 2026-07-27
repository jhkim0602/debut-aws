# Code Summary -- job-control

## Review Verdict
**Status**: READY -- Complete async job state machine module with 9-state FSM, transactional outbox, lease-based worker coordination, cooperative cancel protocol, background reconcilers, multi-layered auth, and 206 tests covering all BR-JC-01..32 business rules.

## Files Modified

| File | Change |
|------|--------|
| `packages/data-contracts/src/schema/index.ts` | Added `export * from './async-job.js'` re-export |
| `packages/data-contracts/src/index.ts` | Added `asyncJobs`, `jobOutbox`, `jobDlqRecords`, `jobEventLogs` to named exports |
| `packages/platform-api/src/app.module.ts` | Added `JobControlModule` and `ScheduleModule.forRoot()` imports |
| `packages/platform-api/package.json` | Added `@nestjs/schedule ^5.0.0` and `@aws-sdk/client-sqs ^3.650.0` |

## Files Created

### Schema (packages/data-contracts)
- `src/schema/async-job.ts` -- Drizzle schema for 4 tables (`asyncJobs`, `jobOutbox`, `jobDlqRecords`, `jobEventLogs`) with CHECK constraints, partial unique index, GIN index, 6 B-tree indexes

### Implementation (packages/platform-api/src/job-control/)

| Layer | File | Purpose |
|-------|------|---------|
| Types | `types/job-payload.types.ts` | Discriminated unions for 6 job types, result types, error info, outbox body, all enums/constants |
| Config | `config/job-type-config.ts` | Per-job-type operational parameters (max_attempts, lease_duration, retry delays, SQS queue suffix) |
| Domain | `domain/async-job.aggregate.ts` | 9-state machine with ALLOWED_TRANSITIONS map, invariant enforcement |
| Domain | `domain/idempotency.service.ts` | Duplicate jobId check + composite key deduplication |
| Domain | `domain/job-type-config.provider.ts` | Injectable config with OnModuleInit validation |
| Domain | `domain/retry-calculator.ts` | Exponential backoff with +/-20% jitter, per-type caps |
| Infra | `infrastructure/job.repository.ts` | Atomic create (job+outbox), CAS update, lease acquisition, cursor pagination |
| Infra | `infrastructure/outbox.repository.ts` | SKIP LOCKED batch claim, relay success/failure tracking |
| Infra | `infrastructure/event-log.repository.ts` | Append-only event log (INV-10) |
| Infra | `infrastructure/dlq-record.repository.ts` | DLQ record lifecycle (create, resolve, find unresolved) |
| Infra | `infrastructure/sqs.client.ts` | SQS FIFO send/receive/delete with per-queue circuit breaker |
| App | `application/job-submission.service.ts` | Submit with payload size check, deadline validation, idempotency, atomic create |
| App | `application/job-query.service.ts` | Projected snapshot (hides leaseToken, version) |
| App | `application/job-cancellation.service.ts` | Immediate cancel for pre-worker states, cooperative cancel for RUNNING |
| App | `application/job-execution.service.ts` | claim/progress/complete/fail/acknowledgeCancel with CAS and lease validation |
| App | `application/dlq-resolution.service.ts` | REQUEUED/ABANDONED/MANUAL_FIX; only TRANSIENT may be requeued |
| Background | `background/outbox-relay.service.ts` | @Cron 2s, batch 50, SQS FIFO send, QUEUE_FAILED escalation |
| Background | `background/lease-expiry-reconciler.service.ts` | @Cron 30s, expired RUNNING retry/fail, expired CANCEL_REQUESTED cancel |
| Background | `background/dlq-reconciler.service.ts` | @Cron 60s, SQS DLQ receive, dedup, record, transition FAILED |
| DTO | `dto/submit-job.dto.ts` | @IsUUID jobId, @IsIn jobType, @Matches idempotencyKey, priority enum |
| DTO | `dto/job-response.dto.ts` | Projected response excluding internal fields |
| DTO | `dto/claim-job.dto.ts` | Worker claim request |
| DTO | `dto/progress-job.dto.ts` | Heartbeat + progress |
| DTO | `dto/complete-job.dto.ts` | Worker completion report |
| DTO | `dto/fail-job.dto.ts` | Worker failure report |
| Guards | `guards/service-auth.guard.ts` | Service token validation (token_use, scope, 1h max, reject user JWT) |
| Controllers | `controllers/job-application.controller.ts` | POST/GET /async-jobs, POST /async-jobs/:id/cancel |
| Controllers | `controllers/job-execution.controller.ts` | POST /execution/{claim,progress,complete,fail,acknowledge-cancel} |
| Controllers | `controllers/job-admin.controller.ts` | GET/POST /admin/jobs/dlq |
| Cross-cut | `interceptors/correlation.interceptor.ts` | X-Correlation-ID propagation |
| Cross-cut | `filters/job-exception.filter.ts` | Domain exceptions to HTTP envelopes, never exposes internals |
| Cross-cut | `exceptions/job-control.exceptions.ts` | 10 domain exception classes |
| Module | `job-control.module.ts` | NestJS module wiring |

## Key Implementation Decisions

1. **Transactional outbox**: job + outbox INSERT in single DB transaction guarantees SQS delivery even if process crashes between INSERT and SendMessage.
2. **CAS-based optimistic concurrency**: Every state mutation uses `WHERE version = $expected` -- no pessimistic locks needed for horizontal scaling.
3. **Lease-based worker coordination**: Single worker acquires exclusive lease keyed on jobId; heartbeat renews; reconciler reclaims expired leases.
4. **Cooperative cancel**: CANCEL_REQUESTED intermediate state signals worker via heartbeat response; worker must acknowledge before CANCELLED terminal.
5. **Circuit breaker per SQS queue**: Prevents cascading failures when SQS is degraded; relay skips open circuits and retries later.
6. **9-state finite state machine** with explicit transition matrix enforced at domain layer -- invalid transitions throw before reaching DB.
7. **Dual auth ports**: User endpoints use JwtAuthGuard (Cognito); execution endpoints use ServiceAuthGuard (service tokens with scoped access).
8. **Append-only event log**: `job_event_log` is INSERT only (INV-10) for full audit trail.
9. **Exponential backoff with jitter**: `min(base * 2^N, max) * (1 + random(-0.2, 0.2))` prevents thundering herd on retry waves.
10. **New module path `src/job-control/`**: Avoids collision with existing `src/job-application/` (UoW-07 job postings) and `src/ai-job/` (deprecated predecessor).

## Test Coverage Summary

| Category | File | Tests |
|----------|------|-------|
| Domain | `domain/__tests__/async-job.aggregate.spec.ts` | 33 |
| Domain | `domain/__tests__/idempotency.service.spec.ts` | 12 |
| Domain | `domain/__tests__/retry-calculator.spec.ts` | 12 |
| Application | `application/__tests__/job-submission.service.spec.ts` | 23 |
| Application | `application/__tests__/job-cancellation.service.spec.ts` | 12 |
| Application | `application/__tests__/job-execution.service.spec.ts` | 23 |
| Background | `background/__tests__/outbox-relay.service.spec.ts` | 12 |
| Background | `background/__tests__/lease-expiry-reconciler.service.spec.ts` | 10 |
| Background | `background/__tests__/dlq-reconciler.service.spec.ts` | 10 |
| Guards | `guards/__tests__/service-auth.guard.spec.ts` | 10 |
| DTO | `dto/__tests__/submit-job.dto.spec.ts` | 14 |
| Integration | `__tests__/job-lifecycle.integration.spec.ts` | 15 |
| Integration | `__tests__/outbox-relay.integration.spec.ts` | 10 |
| Integration | `__tests__/concurrent-cas.integration.spec.ts` | 10 |
| **Total** | **14 test files** | **206** |

Coverage target: 80%+ line coverage per workload (enforced via Jest --coverage).

## Deviations from Plan

1. **Step 11.1 (Drizzle migration)**: Skipped. Migration generation requires `drizzle-kit generate` to be run in the CI/local environment with DB connection config. The schema file is complete and correct; migration SQL will be auto-generated when `npx drizzle-kit generate` is executed.
2. **Test counts exceeded plan minimums**: Several components have more tests than the plan minimum (e.g., aggregate has 33 vs planned 15, execution service has 23 vs planned 15) due to comprehensive coverage of edge cases and concurrent scenarios.
