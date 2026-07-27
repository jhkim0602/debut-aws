# Code Generation Plan -- job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Domain Entities | `construction/job-control/functional-design/domain-entities.md` |
| Business Rules | `construction/job-control/functional-design/business-rules.md` |
| Business Logic Model | `construction/job-control/functional-design/business-logic-model.md` |
| Logical Components | `construction/job-control/nfr-design/logical-components.md` |
| Security Design | `construction/job-control/nfr-design/security-design.md` |
| Performance Design | `construction/job-control/nfr-design/performance-design.md` |
| Tech Stack Decisions | `construction/job-control/nfr-requirements/tech-stack-decisions.md` |

---

## Gap Analysis

### Existing Code (Legacy -- To Replace)

The current implementation at `packages/platform-api/src/job-application/` and `packages/platform-api/src/ai-job/` contains a simplified job posting tracker and a rudimentary AI job runner. These are legacy modules that:

1. **job-application/**: Manages job *postings* (company, position, URL, bookmarks) -- NOT the async job state machine. This module is part of UoW-07 (job-posting-management), not UoW-08 (job-control).
2. **ai-job/**: A simplified job runner with basic status (pending/cancelled), no outbox, no lease, no CAS, no state machine. This is the code to be replaced by the job-control module.

### What Must Be Built (New Module: `src/job-control/`)

The existing `ai-job` module is the predecessor. The new `job-control` module completely supersedes it with:
- Full 9-state state machine with CAS enforcement
- Transactional outbox pattern for SQS delivery
- Lease-based worker coordination
- Cooperative cancel protocol
- Background reconcilers (outbox relay, lease expiry, DLQ)
- Multi-layered auth (user JWT + service token)
- Comprehensive observability (event log, structured logs, metrics)

---

## Implementation Steps

### Phase 1: Schema and Types

- [x] **Step 1.1** -- Create Drizzle schema for `async_job` table
  - File: `packages/data-contracts/src/schema/async-job.ts`
  - Define `asyncJob` table with all columns from domain-entities.md section 1.1
  - Include all CHECK constraints expressible in Drizzle (status enum, priority enum, job_type enum, version >= 1, attempt bounds, progress_pct bounds)
  - Define indexes: `idx_async_job_tenant_status`, `idx_async_job_queue_pending`, `idx_async_job_lease_expiry`, `idx_async_job_retry`, `idx_async_job_correlation`, `idx_async_job_resource_ref` (GIN)
  - Define partial unique index `uq_async_job_idempotency_live`
  - Traceability: domain-entities.md section 1.1, BR-JC-06 (version CAS), INV-01~15

- [x] **Step 1.2** -- Create Drizzle schema for `job_outbox` table
  - File: `packages/data-contracts/src/schema/async-job.ts` (same file, co-located)
  - Define `jobOutbox` table with all columns from domain-entities.md section 1.2
  - Include indexes: `idx_job_outbox_pending`, `idx_job_outbox_locked`, `idx_job_outbox_job_id`
  - Traceability: domain-entities.md section 1.2, BR-JC-16~19

- [x] **Step 1.3** -- Create Drizzle schema for `job_dlq_record` table
  - File: `packages/data-contracts/src/schema/async-job.ts` (same file)
  - Define `jobDlqRecord` table with all columns from domain-entities.md section 1.3
  - Include indexes: `idx_dlq_unresolved`, `idx_dlq_tenant`
  - Traceability: domain-entities.md section 1.3, BR-JC-20~22

- [x] **Step 1.4** -- Create Drizzle schema for `job_event_log` table
  - File: `packages/data-contracts/src/schema/async-job.ts` (same file)
  - Define `jobEventLog` table with all columns from domain-entities.md section 1.4
  - Include indexes: `idx_job_event_log_job_time`, `idx_job_event_log_correlation`, `idx_job_event_log_time`
  - Traceability: domain-entities.md section 1.4, INV-10

- [x] **Step 1.5** -- Export new schemas from data-contracts index
  - File: `packages/data-contracts/src/schema/index.ts`
  - Add re-export of `async-job.ts`
  - File: `packages/data-contracts/src/index.ts`
  - Ensure re-exports include new tables

- [x] **Step 1.6** -- Create TypeScript type definitions for JSONB contracts
  - File: `packages/platform-api/src/job-control/types/job-payload.types.ts`
  - Define discriminated union `JobPayload` (6 job types) from domain-entities.md section 2.1
  - Define `JobResult` discriminated union from section 2.2
  - Define `JobErrorInfo` and `AttemptError` from section 2.3
  - Define `ResourceRef` from section 2.4
  - Define `OutboxMessageBody` from section 2.5
  - Traceability: domain-entities.md sections 2.1~2.5

- [x] **Step 1.7** -- Create job type configuration constants
  - File: `packages/platform-api/src/job-control/config/job-type-config.ts`
  - Define `JobType` enum, `Priority` enum, `JobStatus` enum
  - Define `JobTypeConfig` interface and immutable config map per domain-entities.md section 6
  - Traceability: domain-entities.md section 6, performance-design.md section 1.2

### Phase 2: Domain Layer

- [x] **Step 2.1** -- Create AsyncJob aggregate (state machine + invariant enforcement)
  - File: `packages/platform-api/src/job-control/domain/async-job.aggregate.ts`
  - Implement state transition validation (allowed transitions matrix from domain-entities.md section 3.3)
  - Implement terminal state immutability check (INV-01, BR-JC-05)
  - Implement CAS condition generation for each transition type
  - Implement lease consistency validation (INV-02)
  - Implement attempt count guard (INV-03)
  - Implement deadline enforcement (BR-JC-24)
  - Traceability: BR-JC-04~06, BR-JC-14~15, INV-01~15

- [x] **Step 2.2** -- Create IdempotencyService
  - File: `packages/platform-api/src/job-control/domain/idempotency.service.ts`
  - Implement duplicate jobId check (BR-JC-01)
  - Implement composite key deduplication for non-terminal jobs (BR-JC-02)
  - Implement idempotency window awareness (BR-JC-03)
  - Traceability: BR-JC-01~03

- [x] **Step 2.3** -- Create JobTypeConfigProvider (injectable)
  - File: `packages/platform-api/src/job-control/domain/job-type-config.provider.ts`
  - Injectable NestJS service wrapping the immutable config map
  - Implements `OnModuleInit` for validation at startup
  - Zero-cost in-memory lookup via Map
  - Traceability: performance-design.md section 1.2

- [x] **Step 2.4** -- Create retry delay calculator
  - File: `packages/platform-api/src/job-control/domain/retry-calculator.ts`
  - Implement exponential backoff with jitter: `min(base * 2^N, max) * (1 + random(-0.2, 0.2))`
  - Per-job-type parameters from config
  - Traceability: BR-JC-23

### Phase 3: Infrastructure Layer (Repositories)

- [x] **Step 3.1** -- Create JobRepository
  - File: `packages/platform-api/src/job-control/infrastructure/job.repository.ts`
  - Implement `create(job, outbox)` -- atomic transaction with both INSERTs (BR-JC-16)
  - Implement `findByIdForTenant(jobId, tenantId)` -- tenant-scoped read (BR-JC-25)
  - Implement `listForTenant(tenantId, cursor, pageSize)` -- cursor-based pagination
  - Implement `casUpdate(jobId, expectedVersion, updates)` -- CAS UPDATE with version check (BR-JC-06)
  - Implement `casAcquireLease(jobId, expectedVersion, leaseToken, leaseExpiresAt, workerId)` -- QUEUED->RUNNING (BR-JC-07)
  - Implement `findExpiredLeases(limit)` -- for reconciler (BR-JC-10)
  - Implement `findByCorrelationId(correlationId)` -- tracing support
  - All queries include tenant_id WHERE clause for isolation
  - Traceability: BR-JC-06, BR-JC-07, BR-JC-16, BR-JC-25, logical-components.md section 2.1

- [x] **Step 3.2** -- Create OutboxRepository
  - File: `packages/platform-api/src/job-control/infrastructure/outbox.repository.ts`
  - Implement `claimPendingBatch(taskId, limit)` -- SELECT FOR UPDATE SKIP LOCKED (BR-JC-17)
  - Implement `markRelay(outboxId, success, error?)` -- increment attempts or delete
  - Implement `deleteByJobId(jobId)` -- for cancel cleanup
  - Traceability: BR-JC-17~19

- [x] **Step 3.3** -- Create EventLogRepository
  - File: `packages/platform-api/src/job-control/infrastructure/event-log.repository.ts`
  - Implement `append(event)` -- INSERT only, never UPDATE or DELETE (INV-10)
  - Implement `findByJobId(jobId)` -- ordered by occurred_at
  - Implement `findByCorrelationId(correlationId)` -- for debugging
  - Traceability: INV-10, security-design.md section 5.1

- [x] **Step 3.4** -- Create DlqRecordRepository
  - File: `packages/platform-api/src/job-control/infrastructure/dlq-record.repository.ts`
  - Implement `create(record)` -- insert DLQ record
  - Implement `existsByJobId(jobId)` -- idempotency check (BR-JC-21)
  - Implement `findUnresolved()` -- for operator dashboard
  - Implement `resolve(dlqRecordId, resolution, resolvedBy, notes?)` -- operator resolution
  - Traceability: BR-JC-20~22

- [x] **Step 3.5** -- Create SqsClient wrapper
  - File: `packages/platform-api/src/job-control/infrastructure/sqs.client.ts`
  - Wrap `@aws-sdk/client-sqs` SendMessage with FIFO parameters (MessageDeduplicationId, MessageGroupId)
  - Implement per-queue circuit breaker state tracking
  - Implement ReceiveMessage for DLQ polling
  - Implement DeleteMessage for DLQ cleanup
  - Traceability: BR-JC-18, logical-components.md section 1.1

### Phase 4: Application Layer (Services)

- [x] **Step 4.1** -- Create JobSubmissionService
  - File: `packages/platform-api/src/job-control/application/job-submission.service.ts`
  - Implement `submit(dto, authenticatedUser)`:
    1. Validate payload schema against job type (BR-JC-28)
    2. Check payload size <= 256 KB (BR-JC-29)
    3. Check idempotency (BR-JC-01, BR-JC-02)
    4. Check deadline is future (INV-14)
    5. Atomic INSERT async_job + job_outbox in single transaction (BR-JC-16)
    6. Append creation event to event log
    7. Return job snapshot (202 Accepted)
  - Implement `submitInterviewReport(dto, servicePrincipal)` -- for U4 (BR-JC-32)
  - Traceability: BR-JC-01~03, BR-JC-16, BR-JC-28~29, BR-JC-32, INV-14

- [x] **Step 4.2** -- Create JobQueryService
  - File: `packages/platform-api/src/job-control/application/job-query.service.ts`
  - Implement `getStatus(jobId, tenantId)` -- return projected snapshot (hide internal fields)
  - Implement `listJobs(tenantId, cursor?, filters?)` -- cursor-based pagination
  - Never expose: leaseToken, payload, internal version to external callers
  - Traceability: business-logic-model.md Query Flow, BR-JC-25

- [x] **Step 4.3** -- Create JobCancellationService
  - File: `packages/platform-api/src/job-control/application/job-cancellation.service.ts`
  - Implement `cancel(jobId, tenantId, requesterId)`:
    1. Load job and verify ownership (BR-JC-25)
    2. Check terminal state (BR-JC-05)
    3. If QUEUE_PENDING/QUEUE_RETRYING/QUEUED: immediate cancel via CAS (BR-JC-12)
    4. If RUNNING: set cancel_requested_at, transition to CANCEL_REQUESTED (BR-JC-13)
    5. Idempotent: repeated cancel returns success (BR-JC-11)
  - Traceability: BR-JC-11~13, INV-11

- [x] **Step 4.4** -- Create JobExecutionService
  - File: `packages/platform-api/src/job-control/application/job-execution.service.ts`
  - Implement `claim(jobId, workerId)` -- CAS lease acquisition (BR-JC-07, BR-JC-08)
  - Implement `progress(jobId, leaseToken, progressPct?, message?)` -- heartbeat + progress (BR-JC-09)
  - Implement `complete(jobId, leaseToken, result)` -- transition to COMPLETED (BR-JC-14~15)
  - Implement `fail(jobId, leaseToken, errorInfo)` -- transition to FAILED or retry (BR-JC-23)
  - Implement `acknowledgeCancel(jobId, leaseToken)` -- worker cancel ack
  - All operations validate lease token match, reject on mismatch (403)
  - Traceability: BR-JC-07~10, BR-JC-14~15, BR-JC-23~24, BR-JC-26

- [x] **Step 4.5** -- Create DlqResolutionService
  - File: `packages/platform-api/src/job-control/application/dlq-resolution.service.ts`
  - Implement `resolve(dlqRecordId, resolution, resolvedBy, notes?)`:
    - REQUEUED: create new async_job with fresh jobId, link requeue_job_id
    - ABANDONED: mark FAILED with DLQ_ABANDONED
    - MANUAL_FIX: record notes
  - Only TRANSIENT failures may be requeued; PERMANENT/POISON require operator (BR-JC-22)
  - Traceability: BR-JC-22

### Phase 5: Background Processes

- [x] **Step 5.1** -- Create OutboxRelayService
  - File: `packages/platform-api/src/job-control/background/outbox-relay.service.ts`
  - @Cron('*/2 * * * * *') -- 2-second polling interval
  - Claim batch of 50 via SKIP LOCKED (BR-JC-17)
  - Check for cancelled jobs before sending (BR-JC-12)
  - Send to SQS with FIFO parameters (BR-JC-18)
  - On success: update job to QUEUED, delete outbox entry
  - On failure: increment relay_attempts; if max reached, transition to QUEUE_FAILED (BR-JC-19)
  - Wrap in try/catch to isolate from HTTP domain
  - Traceability: BR-JC-16~19, performance-design.md section 4.1

- [x] **Step 5.2** -- Create LeaseExpiryReconciler
  - File: `packages/platform-api/src/job-control/background/lease-expiry-reconciler.service.ts`
  - @Cron('*/30 * * * * *') -- 30-second scan interval
  - Find RUNNING/CANCEL_REQUESTED jobs with expired lease_expires_at
  - RUNNING + retries available: transition to QUEUED with computed next_retry_at (BR-JC-10, BR-JC-23)
  - RUNNING + max attempts: transition to FAILED with LEASE_EXPIRED_MAX_ATTEMPTS
  - CANCEL_REQUESTED + expired: transition to CANCELLED (INV-12)
  - Traceability: BR-JC-10, BR-JC-23, INV-12

- [x] **Step 5.3** -- Create DlqReconciler
  - File: `packages/platform-api/src/job-control/background/dlq-reconciler.service.ts`
  - @Cron('0 * * * * *') -- 60-second polling interval
  - Receive max 10 messages from SQS DLQ
  - Deduplicate by job_id (BR-JC-21)
  - Create job_dlq_record entry (BR-JC-20)
  - Transition async_job to FAILED with DLQ_EXHAUSTED
  - Delete SQS message after successful processing
  - Traceability: BR-JC-20~21

### Phase 6: HTTP Layer (Controllers + DTOs + Guards)

- [x] **Step 6.1** -- Create SubmitJobDto and response DTOs
  - File: `packages/platform-api/src/job-control/dto/submit-job.dto.ts`
  - @IsUUID for jobId, @IsIn for jobType, @MaxLength(255) + @Matches for idempotencyKey
  - Nested payload validation per job type (class-transformer discriminator)
  - PayloadSizeValidator custom decorator (256 KB limit)
  - File: `packages/platform-api/src/job-control/dto/job-response.dto.ts`
  - Projected response (excludes leaseToken, internal version, raw payload)
  - Traceability: BR-JC-28~29, security-design.md section 3

- [x] **Step 6.2** -- Create execution port DTOs
  - File: `packages/platform-api/src/job-control/dto/claim-job.dto.ts`
  - File: `packages/platform-api/src/job-control/dto/progress-job.dto.ts`
  - File: `packages/platform-api/src/job-control/dto/complete-job.dto.ts`
  - File: `packages/platform-api/src/job-control/dto/fail-job.dto.ts`
  - Traceability: component-methods.md section 4.4

- [x] **Step 6.3** -- Create ServiceAuthGuard
  - File: `packages/platform-api/src/job-control/guards/service-auth.guard.ts`
  - Validate service token (token_use === 'access', required scope present, max 1h lifetime)
  - Reject user JWTs on execution port endpoints
  - Traceability: BR-JC-26, security-design.md section 1.2

- [x] **Step 6.4** -- Create JobApplicationController (user-facing)
  - File: `packages/platform-api/src/job-control/controllers/job-application.controller.ts`
  - POST /async-jobs -- submit job (BR-JC-01)
  - GET /async-jobs -- list jobs with cursor pagination
  - GET /async-jobs/:id -- get job status
  - POST /async-jobs/:id/cancel -- cancel job (BR-JC-11)
  - POST /async-jobs/interview-report -- submit interview report (BR-JC-32)
  - @UseGuards(JwtAuthGuard) on all endpoints
  - Traceability: logical-components.md section 1.1

- [x] **Step 6.5** -- Create JobExecutionController (service-facing)
  - File: `packages/platform-api/src/job-control/controllers/job-execution.controller.ts`
  - POST /execution/claim -- worker claims job
  - POST /execution/progress -- heartbeat + progress update
  - POST /execution/complete -- worker reports success
  - POST /execution/fail -- worker reports failure
  - POST /execution/acknowledge-cancel -- worker cancel acknowledgement
  - @UseGuards(ServiceAuthGuard) on all endpoints
  - Traceability: BR-JC-26, security-design.md section 1.2

- [x] **Step 6.6** -- Create JobAdminController (operator)
  - File: `packages/platform-api/src/job-control/controllers/job-admin.controller.ts`
  - GET /admin/jobs/dlq -- list unresolved DLQ records
  - POST /admin/jobs/dlq/:id/resolve -- resolve DLQ record (BR-JC-22)
  - @UseGuards(JwtAuthGuard) with operator:jobs scope
  - Traceability: BR-JC-22

### Phase 7: Cross-Cutting Concerns

- [x] **Step 7.1** -- Create CorrelationInterceptor
  - File: `packages/platform-api/src/job-control/interceptors/correlation.interceptor.ts`
  - Generate or propagate X-Correlation-ID header
  - Set on request context for downstream logging/tracing
  - Traceability: logical-components.md section 6.2

- [x] **Step 7.2** -- Create GlobalExceptionFilter for job-control
  - File: `packages/platform-api/src/job-control/filters/job-exception.filter.ts`
  - Map domain exceptions to HTTP error envelopes
  - Never expose: stack traces, SQL errors, internal paths
  - Include correlation ID in every error response
  - Error code catalog per security-design.md section 8.2
  - Traceability: security-design.md section 8

- [x] **Step 7.3** -- Create domain exception classes
  - File: `packages/platform-api/src/job-control/exceptions/job-control.exceptions.ts`
  - VersionMismatchException, TerminalStateException, WrongStateException
  - LeaseTokenMismatchException, PayloadTooLargeException, DeadlineExceededException
  - InvalidTransitionException, DuplicateJobIdException
  - Traceability: security-design.md section 8.2

### Phase 8: Module Wiring

- [x] **Step 8.1** -- Create JobControlModule
  - File: `packages/platform-api/src/job-control/job-control.module.ts`
  - Import: ScheduleModule.forRoot(), ConfigModule
  - Providers: all services, repositories, guards, interceptors, filters
  - Controllers: JobApplicationController, JobExecutionController, JobAdminController
  - Exports: JobSubmissionService (for cross-module submit if needed)
  - Traceability: logical-components.md section 1.1

- [x] **Step 8.2** -- Register JobControlModule in AppModule
  - File: `packages/platform-api/src/app.module.ts`
  - Add `ScheduleModule.forRoot()` import
  - Add `JobControlModule` import
  - Add `@nestjs/schedule` to package.json dependencies
  - Add `@aws-sdk/client-sqs` to package.json dependencies
  - Traceability: N/A (wiring)

- [x] **Step 8.3** -- Add @nestjs/schedule and @aws-sdk/client-sqs dependencies
  - File: `packages/platform-api/package.json`
  - Add: `"@nestjs/schedule": "^5.0.0"`, `"@aws-sdk/client-sqs": "^3.650.0"`
  - Traceability: tech-stack-decisions.md sections 2.3, 2.4

### Phase 9: Unit Tests

- [x] **Step 9.1** -- AsyncJobAggregate unit tests
  - File: `packages/platform-api/src/job-control/domain/__tests__/async-job.aggregate.spec.ts`
  - Test: All valid state transitions succeed (14 transition tests)
  - Test: Invalid transitions throw InvalidTransitionException (test QUEUED->COMPLETED skip)
  - Test: Terminal state mutations rejected (BR-JC-05)
  - Test: Lease consistency invariant (INV-02)
  - Test: Attempt count overflow rejected (INV-03)
  - Test: Deadline enforcement (BR-JC-24)
  - Test: CANCEL_REQUESTED->COMPLETED rejected (BR-JC-15)
  - **Count**: 15 tests minimum
  - Traceability: BR-JC-04~06, BR-JC-14~15, BR-JC-24, INV-01~03

- [x] **Step 9.2** -- IdempotencyService unit tests
  - File: `packages/platform-api/src/job-control/domain/__tests__/idempotency.service.spec.ts`
  - Test: Duplicate jobId returns 409 (BR-JC-01)
  - Test: Matching composite key during non-terminal returns existing job (BR-JC-02)
  - Test: Same composite key after terminal state creates new job (BR-JC-03)
  - Test: Concurrent duplicate submissions (mock DB unique constraint)
  - **Count**: 10 tests minimum
  - Traceability: BR-JC-01~03

- [x] **Step 9.3** -- RetryCalculator unit tests
  - File: `packages/platform-api/src/job-control/domain/__tests__/retry-calculator.spec.ts`
  - Test: Exponential growth with correct base per job type
  - Test: Jitter stays within +/-20% bounds
  - Test: Delay capped at max_retry_delay_s
  - Test: Zero and edge attempt numbers
  - **Count**: 10 tests minimum
  - Traceability: BR-JC-23

- [x] **Step 9.4** -- JobSubmissionService unit tests
  - File: `packages/platform-api/src/job-control/application/__tests__/job-submission.service.spec.ts`
  - Test: Successful submission creates job + outbox atomically
  - Test: Payload exceeding 256 KB rejected with 413 (BR-JC-29)
  - Test: Invalid payload schema rejected with 422 (BR-JC-28)
  - Test: Duplicate jobId returns 409 (BR-JC-01)
  - Test: Idempotent response for matching composite key (BR-JC-02)
  - Test: Deadline in past rejected (INV-14)
  - Test: Transaction rollback leaves zero rows
  - Test: submitInterviewReport validates service principal scope (BR-JC-32)
  - **Count**: 12 tests minimum
  - Traceability: BR-JC-01~03, BR-JC-16, BR-JC-28~29, BR-JC-32

- [x] **Step 9.5** -- JobCancellationService unit tests
  - File: `packages/platform-api/src/job-control/application/__tests__/job-cancellation.service.spec.ts`
  - Test: Cancel QUEUE_PENDING -> CANCELLED immediately (BR-JC-12)
  - Test: Cancel QUEUED -> CANCELLED immediately (BR-JC-12)
  - Test: Cancel RUNNING -> CANCEL_REQUESTED (BR-JC-13)
  - Test: Cancel terminal job returns 409 (BR-JC-05)
  - Test: Repeated cancel is idempotent (BR-JC-11)
  - Test: Cross-tenant cancel returns 404 (BR-JC-25)
  - Test: Version mismatch triggers reload and re-evaluate
  - **Count**: 12 tests minimum
  - Traceability: BR-JC-05, BR-JC-11~13, BR-JC-25

- [x] **Step 9.6** -- JobExecutionService unit tests
  - File: `packages/platform-api/src/job-control/application/__tests__/job-execution.service.spec.ts`
  - Test: Successful lease acquisition (QUEUED->RUNNING) (BR-JC-07)
  - Test: Lease duration matches job type config (BR-JC-08)
  - Test: CAS conflict on concurrent claim returns 409 (BR-JC-07)
  - Test: Heartbeat extends lease_expires_at (BR-JC-09)
  - Test: Heartbeat surfaces CANCEL_REQUESTED signal (BR-JC-09)
  - Test: Complete transitions to COMPLETED + sets result (BR-JC-14)
  - Test: Complete on CANCEL_REQUESTED rejected (BR-JC-15)
  - Test: Fail with retries available transitions to QUEUED (BR-JC-23)
  - Test: Fail at max attempts transitions to FAILED
  - Test: Wrong lease token returns 403
  - Test: Expired lease returns 409
  - Test: acknowledgeCancel transitions CANCEL_REQUESTED->CANCELLED
  - **Count**: 15 tests minimum
  - Traceability: BR-JC-07~10, BR-JC-14~15, BR-JC-23~24

- [x] **Step 9.7** -- OutboxRelayService unit tests
  - File: `packages/platform-api/src/job-control/background/__tests__/outbox-relay.service.spec.ts`
  - Test: Claims batch via SKIP LOCKED
  - Test: Skips cancelled jobs before SQS send (BR-JC-12)
  - Test: Successful send transitions job to QUEUED and deletes outbox
  - Test: Failed send increments relay_attempts
  - Test: Max relay attempts transitions to QUEUE_FAILED (BR-JC-19)
  - Test: SQS FIFO params set correctly (dedup=jobId, group=jobType) (BR-JC-18)
  - Test: Circuit breaker OPEN skips that queue
  - Test: try/catch isolates errors from next cycle
  - **Count**: 12 tests minimum
  - Traceability: BR-JC-16~19

- [x] **Step 9.8** -- LeaseExpiryReconciler unit tests
  - File: `packages/platform-api/src/job-control/background/__tests__/lease-expiry-reconciler.service.spec.ts`
  - Test: Expired RUNNING + retries available -> QUEUED with next_retry_at (BR-JC-10)
  - Test: Expired RUNNING + max attempts -> FAILED (BR-JC-10)
  - Test: Expired CANCEL_REQUESTED -> CANCELLED (INV-12)
  - Test: CAS conflict (worker completed between scan and update) is safe
  - Test: Attempt count incremented on reclamation
  - Test: next_retry_at uses exponential backoff (BR-JC-23)
  - **Count**: 10 tests minimum
  - Traceability: BR-JC-10, BR-JC-23, INV-12

- [x] **Step 9.9** -- DlqReconciler unit tests
  - File: `packages/platform-api/src/job-control/background/__tests__/dlq-reconciler.service.spec.ts`
  - Test: DLQ message creates dlq_record + transitions job to FAILED (BR-JC-20)
  - Test: Duplicate message is deduplicated (BR-JC-21)
  - Test: Terminal-state job not re-transitioned
  - Test: SQS message deleted after successful processing
  - Test: SQS receive failure does not crash process
  - **Count**: 10 tests minimum
  - Traceability: BR-JC-20~21

- [x] **Step 9.10** -- ServiceAuthGuard unit tests
  - File: `packages/platform-api/src/job-control/guards/__tests__/service-auth.guard.spec.ts`
  - Test: Valid service token with correct scope passes
  - Test: User JWT rejected on execution port (BR-JC-26)
  - Test: Missing scope rejected with 403
  - Test: Expired service token rejected
  - Test: Token older than 1 hour rejected
  - **Count**: 10 tests minimum
  - Traceability: BR-JC-26, security-design.md section 1.2

- [x] **Step 9.11** -- DTO validation tests
  - File: `packages/platform-api/src/job-control/dto/__tests__/submit-job.dto.spec.ts`
  - Test: Valid payload passes validation
  - Test: Missing required fields rejected
  - Test: Invalid jobId format rejected
  - Test: Unknown jobType rejected
  - Test: Oversized payload rejected
  - Test: idempotencyKey format validation
  - Test: Nested payload validated per job type discriminator
  - **Count**: 12 tests minimum
  - Traceability: BR-JC-28~29, security-design.md section 3

### Phase 10: Integration Tests

- [x] **Step 10.1** -- Job lifecycle integration test (controller level)
  - File: `packages/platform-api/src/job-control/__tests__/job-lifecycle.integration.spec.ts`
  - Test: Full lifecycle submit -> claim -> progress -> complete (happy path)
  - Test: Full lifecycle submit -> claim -> cancel -> acknowledge (cancel path)
  - Test: Submit -> duplicate submit returns 409
  - Test: Cross-tenant access returns 404 (not 403)
  - Test: Service token on user endpoint rejected; user JWT on execution port rejected
  - Uses: @nestjs/testing TestingModule with mocked DB and SQS
  - **Count**: 12 tests minimum
  - Traceability: End-to-end business rule verification

- [x] **Step 10.2** -- Outbox relay integration test
  - File: `packages/platform-api/src/job-control/__tests__/outbox-relay.integration.spec.ts`
  - Test: Submit creates outbox entry; relay picks it up and sends to SQS (mocked)
  - Test: Cancelled job's outbox entry cleaned up without SQS send
  - Test: Relay failure escalation to QUEUE_FAILED after max attempts
  - **Count**: 10 tests minimum
  - Traceability: BR-JC-16~19

- [x] **Step 10.3** -- Concurrent CAS test
  - File: `packages/platform-api/src/job-control/__tests__/concurrent-cas.integration.spec.ts`
  - Test: Two workers claiming same job; exactly one succeeds (BR-JC-07)
  - Test: Concurrent complete + cancel race; exactly one wins (BR-JC-14)
  - Test: Concurrent heartbeat + lease expiry reconciler
  - Uses: Promise.all with mocked repository returning conflict
  - **Count**: 10 tests minimum
  - Traceability: BR-JC-06~07, BR-JC-14

### Phase 11: Migration

- [x] **Step 11.1** -- Create Drizzle migration for async job tables (SKIPPED: requires `drizzle-kit generate` with DB config; schema is complete)
  - File: `packages/data-contracts/drizzle/<timestamp>_create_async_job_tables.sql`
  - Full DDL from domain-entities.md: async_job, job_outbox, job_dlq_record, job_event_log
  - All indexes, constraints, triggers
  - Run: `npx drizzle-kit generate` after schema is defined
  - Traceability: domain-entities.md sections 1.1~1.4

---

## File Summary

### New Files (packages/data-contracts)
- `src/schema/async-job.ts` -- Drizzle schema for 4 tables + indexes
- `drizzle/<timestamp>_create_async_job_tables.sql` -- Migration

### New Files (packages/platform-api/src/job-control/)
- `types/job-payload.types.ts` -- JSONB type contracts
- `config/job-type-config.ts` -- Constants and enums
- `domain/async-job.aggregate.ts` -- State machine
- `domain/idempotency.service.ts` -- Dedup logic
- `domain/job-type-config.provider.ts` -- Injectable config
- `domain/retry-calculator.ts` -- Backoff with jitter
- `infrastructure/job.repository.ts` -- async_job CRUD + CAS
- `infrastructure/outbox.repository.ts` -- job_outbox operations
- `infrastructure/event-log.repository.ts` -- Append-only event log
- `infrastructure/dlq-record.repository.ts` -- DLQ record lifecycle
- `infrastructure/sqs.client.ts` -- SQS FIFO wrapper
- `application/job-submission.service.ts` -- Create job orchestration
- `application/job-query.service.ts` -- Read operations
- `application/job-cancellation.service.ts` -- Cancel orchestration
- `application/job-execution.service.ts` -- Worker lease management
- `application/dlq-resolution.service.ts` -- Operator DLQ workflows
- `background/outbox-relay.service.ts` -- 2s relay process
- `background/lease-expiry-reconciler.service.ts` -- 30s lease scan
- `background/dlq-reconciler.service.ts` -- 60s DLQ poll
- `dto/submit-job.dto.ts` -- Input validation DTOs
- `dto/job-response.dto.ts` -- Response projections
- `dto/claim-job.dto.ts` -- Execution port DTOs
- `dto/progress-job.dto.ts`
- `dto/complete-job.dto.ts`
- `dto/fail-job.dto.ts`
- `guards/service-auth.guard.ts` -- Service token validation
- `controllers/job-application.controller.ts` -- User API
- `controllers/job-execution.controller.ts` -- Worker API
- `controllers/job-admin.controller.ts` -- Operator API
- `interceptors/correlation.interceptor.ts` -- Correlation ID
- `filters/job-exception.filter.ts` -- Error sanitization
- `exceptions/job-control.exceptions.ts` -- Domain exceptions
- `job-control.module.ts` -- NestJS module definition

### New Test Files
- `domain/__tests__/async-job.aggregate.spec.ts` (15 tests)
- `domain/__tests__/idempotency.service.spec.ts` (10 tests)
- `domain/__tests__/retry-calculator.spec.ts` (10 tests)
- `application/__tests__/job-submission.service.spec.ts` (12 tests)
- `application/__tests__/job-cancellation.service.spec.ts` (12 tests)
- `application/__tests__/job-execution.service.spec.ts` (15 tests)
- `background/__tests__/outbox-relay.service.spec.ts` (12 tests)
- `background/__tests__/lease-expiry-reconciler.service.spec.ts` (10 tests)
- `background/__tests__/dlq-reconciler.service.spec.ts` (10 tests)
- `guards/__tests__/service-auth.guard.spec.ts` (10 tests)
- `dto/__tests__/submit-job.dto.spec.ts` (12 tests)
- `__tests__/job-lifecycle.integration.spec.ts` (12 tests)
- `__tests__/outbox-relay.integration.spec.ts` (10 tests)
- `__tests__/concurrent-cas.integration.spec.ts` (10 tests)

### Modified Files
- `packages/data-contracts/src/schema/index.ts` -- Add async-job export
- `packages/data-contracts/src/index.ts` -- Add async-job re-export
- `packages/platform-api/src/app.module.ts` -- Add JobControlModule + ScheduleModule
- `packages/platform-api/package.json` -- Add @nestjs/schedule, @aws-sdk/client-sqs

---

## Test Strategy Summary

| Category | Test Count | Coverage Target |
|---|---|---|
| Unit tests (domain) | 35 | State machine, idempotency, retry logic |
| Unit tests (application) | 39 | Submission, cancel, execution, outbox |
| Unit tests (guards/dto) | 22 | Auth enforcement, input validation |
| Integration tests | 32 | Lifecycle, relay, concurrency |
| **Total** | **128** | **>= 80% line coverage** |

Test runner: Jest (existing configuration at `packages/platform-api/jest.config.ts`). No vitest.config.ts needed -- project already uses Jest.

---

## Dependency Order

```
Phase 1 (Schema + Types) -- no dependencies
  |
Phase 2 (Domain Layer) -- depends on Phase 1 types
  |
Phase 3 (Infrastructure) -- depends on Phase 1 schema + Phase 2 aggregate
  |
Phase 4 (Application) -- depends on Phases 2 + 3
  |
Phase 5 (Background) -- depends on Phases 3 + 4
  |
Phase 6 (HTTP Layer) -- depends on Phase 4
  |
Phase 7 (Cross-Cutting) -- depends on Phase 6
  |
Phase 8 (Module Wiring) -- depends on all above
  |
Phase 9 (Unit Tests) -- depends on implementation phases
  |
Phase 10 (Integration Tests) -- depends on Phase 8
  |
Phase 11 (Migration) -- depends on Phase 1
```

---

## Notes

- The existing `ai-job` module at `src/ai-job/` remains untouched in this implementation. It will be deprecated and removed in a separate cleanup Bolt after consumers are migrated to use the new `job-control` module endpoints.
- The existing `job-application` module at `src/job-application/` is unrelated (it manages job postings, not async jobs). It belongs to UoW-07 and remains unchanged.
- The new module uses the path `src/job-control/` to avoid namespace collision with the existing modules.
