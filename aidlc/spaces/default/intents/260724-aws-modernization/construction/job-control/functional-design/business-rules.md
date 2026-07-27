# Business Rules -- job-control

## Upstream Coverage

| Artifact | Section | Reference |
|---|---|---|
| Unit of Work | UoW-08 `job-control` | `inception/units-generation/unit-of-work.md` |
| Requirements | FR-INT-003~008, AI-05/08/10~11, US-03/11 | `inception/requirements-analysis/requirements.md` |
| Components | U2 `platform-domains` -- job-control module | `inception/application-design/components.md` |
| Component Methods | 4.4 `JobApplication`, `JobExecutionPort` | `inception/application-design/component-methods.md` |
| Services | D2 ECS Fargate (NestJS) | `inception/application-design/services.md` |

---

## Idempotency and Deduplication

**BR-JC-01 -- Caller-Generated Job ID**

- **Statement**: The caller provides `jobId` (UUID v7 or v4) as both the primary key and the SQS `MessageDeduplicationId`. Submitting a request with a `jobId` that already exists returns 409 Conflict containing the existing job's current status and does not create a second row.
- **Rationale**: Prevents duplicate work from network retries, client double-submits, and SQS at-least-once redelivery within the 5-minute FIFO deduplication window.
- **Scope**: `JobApplication.submit()`, `JobApplication.submitInterviewReport()`
- **Pass criterion**: Two sequential HTTP POSTs with identical `jobId` return 202 (first) then 409 (second) with the same `jobId` in the response body; DB shows exactly one `async_job` row.
- **Fail criterion**: Second POST creates a second row, returns 202, or returns a status code other than 409.

**BR-JC-02 -- Idempotency Key Scope**

- **Statement**: The composite key `(job_type, tenant_id, idempotency_key)` is unique among non-terminal jobs. A submission matching an existing non-terminal composite key returns the existing job (idempotent create). After the prior job reaches a terminal state, the same composite key is treated as a new request.
- **Rationale**: Enables business-semantic deduplication independent of technical job IDs (e.g., "generate resume X for posting Y" cannot be duplicated while in flight).
- **Scope**: `JobApplication.submit()` -- idempotency check runs before INSERT
- **Pass criterion**: Two submissions with identical `(job_type, tenant_id, idempotency_key)` while first job is RUNNING return the first job's snapshot without creating a second; after first reaches COMPLETED, the same key creates a new job.
- **Fail criterion**: Second submission during non-terminal state creates a new job or fails with an unrelated error.

**BR-JC-03 -- Idempotency Window Expiry**

- **Statement**: The partial unique index on `(job_type, tenant_id, idempotency_key)` excludes terminal-state rows. Once a job reaches a terminal state, the index constraint no longer applies, and the same idempotency_key may be reused for a new job after a safety window of 5 minutes (SQS deduplication window).
- **Rationale**: Balances re-submission safety with the ability to retry logically equivalent operations after prior completion.
- **Scope**: Partial unique index `uq_async_job_idempotency_live`
- **Pass criterion**: Insert with a previously-terminal idempotency key succeeds after the safety window.
- **Fail criterion**: Insert with a previously-terminal idempotency key is rejected by the unique constraint.

---

## State Machine Transitions

**BR-JC-04 -- Allowed Transitions Only**

- **Statement**: State transitions are limited to the exhaustive set defined in the state transition matrix (domain-entities.md section 3.3). Any transition not in that matrix is rejected with 422 Unprocessable Entity and reason `INVALID_TRANSITION`.
- **Rationale**: The state machine is the single serialization point for job lifecycle; undefined transitions would corrupt aggregate state.
- **Scope**: All state-mutating operations in `JobApplication` and `JobExecutionPort`
- **Pass criterion**: Attempting `QUEUED -> COMPLETED` (skipping RUNNING) returns 422; only `QUEUED -> RUNNING` via CAS succeeds.
- **Fail criterion**: Any undocumented transition succeeds, or rejection uses an incorrect HTTP status code.

**BR-JC-05 -- Terminal State Immutability**

- **Statement**: Once a job enters COMPLETED, FAILED, QUEUE_FAILED, or CANCELLED, all subsequent state-mutation requests are rejected with 409 Conflict and reason `TERMINAL_STATE`. The response body includes the final status so the caller can reconcile.
- **Rationale**: Terminal states are durable business facts. Reversing them would violate downstream consumers (event subscribers, idempotency lookups, user-facing status).
- **Scope**: Every CAS update path; first guard before any conditional write
- **Pass criterion**: `CompleteJob` on an already-FAILED job returns 409 with `{reason: "TERMINAL_STATE", status: "FAILED"}`.
- **Fail criterion**: A terminal job accepts a subsequent mutation or returns a non-409 status.

**BR-JC-06 -- Optimistic Concurrency via Version CAS**

- **Statement**: Every state-mutating write includes `WHERE version = :expected_version` as a CAS condition. On mismatch, the write affects zero rows and the caller receives 409 Conflict with reason `VERSION_MISMATCH`. The caller must reload and re-evaluate.
- **Rationale**: Serializes concurrent writers (multiple relay instances, multiple workers, cancel + complete race) without distributed locks or serializable isolation.
- **Scope**: All `conditionalUpdate` calls in repository layer
- **Pass criterion**: Two concurrent CAS updates with the same version; first succeeds (affected_rows=1), second fails (affected_rows=0) and returns VERSION_MISMATCH.
- **Fail criterion**: Both updates succeed, or the losing caller receives a success response.

---

## Lease Management

**BR-JC-07 -- CAS Lease Acquisition**

- **Statement**: A worker acquires the lease by performing a conditional UPDATE with condition `status = 'QUEUED' AND lease_token IS NULL AND version = :v`. On success, the row transitions to RUNNING with a freshly generated `lease_token`, computed `lease_expires_at`, incremented `attempt_count`, and incremented `version`. On failure, the caller must not proceed.
- **Rationale**: Guarantees exactly-one-active-worker per job without external coordination (advisory locks, Redis, etc.).
- **Scope**: `JobExecutionPort.claim()`
- **Pass criterion**: Two workers calling `claim()` concurrently on the same QUEUED job; exactly one receives a valid `JobLease`, the other receives 409.
- **Fail criterion**: Both workers receive a lease, or the job transitions to RUNNING with two distinct lease tokens.

**BR-JC-08 -- Lease Duration Per Job Type**

- **Statement**: Lease duration is determined by `job_type` configuration (see domain-entities.md section 6). The lease starts at `claim()` success and expires at `NOW() + lease_duration_s`. A worker that cannot finish within the lease must extend it via heartbeat.
- **Rationale**: Different job types have different expected execution times; a universal timeout either wastes resources (too long) or causes false expirations (too short).
- **Scope**: `JobExecutionPort.claim()` -- sets `lease_expires_at`
- **Pass criterion**: A GENERATE_TARGET_RESUME job's `lease_expires_at` is set to NOW() + 300s on claim.
- **Fail criterion**: Wrong duration applied for the job type.

**BR-JC-09 -- Heartbeat Lease Renewal**

- **Statement**: Workers send heartbeats every `lease_duration_s / 3` seconds. A successful heartbeat extends `lease_expires_at` by `lease_duration_s` from NOW(). The heartbeat CAS requires `leaseToken = :held_token AND version = :v`. If the heartbeat reveals `cancel_requested_at IS NOT NULL`, the response includes a `CANCEL_REQUESTED` signal.
- **Rationale**: Distinguishes live workers from crashed workers. The 1/3 cadence allows two missed heartbeats before lease expiry, providing resilience against transient network issues.
- **Scope**: `JobExecutionPort.progress()` (progress doubles as heartbeat)
- **Pass criterion**: Worker sends heartbeat at T+100s on a 300s lease; `lease_expires_at` extends to T+100s+300s. Cancel signal included when `cancel_requested_at` is set.
- **Fail criterion**: Heartbeat with wrong lease token succeeds, or cancel signal not surfaced.

**BR-JC-10 -- Expired Lease Reclamation**

- **Statement**: The lease-expiry reconciler scans for jobs where `status IN ('RUNNING','CANCEL_REQUESTED') AND lease_expires_at < NOW()`. For RUNNING jobs with `attempt_count < max_attempts`, it transitions to QUEUED with `next_retry_at` computed per BR-JC-22. For RUNNING jobs at max attempts, it transitions to FAILED with code `LEASE_EXPIRED_MAX_ATTEMPTS`. For CANCEL_REQUESTED jobs with expired leases, it transitions to CANCELLED (worker presumed dead).
- **Rationale**: Crashed or partitioned workers cannot hold a job indefinitely. The system must recover and either retry or fail definitively.
- **Scope**: `LeaseExpiryReconciler` background scheduler (30s interval)
- **Pass criterion**: A RUNNING job whose lease expired 35s ago with attempt_count=1, max_attempts=3 transitions to QUEUED with a valid `next_retry_at`.
- **Fail criterion**: Expired job remains RUNNING after reconciler executes, or attempt_count not incremented.

---

## Cancel Serialization

**BR-JC-11 -- Cancel Request Recording**

- **Statement**: A cancel request sets `cancel_requested_at` and `cancelled_by` on the job record. The operation is idempotent: repeated cancels on the same non-terminal job return success without further state change. Cancel on a terminal job returns 409 `TERMINAL_STATE`.
- **Rationale**: Decouples the cancel request from the cancel execution; allows the system to record intent even when immediate transition is not possible (RUNNING state).
- **Scope**: `JobApplication.cancel()`
- **Pass criterion**: Cancel on a RUNNING job sets `cancel_requested_at`, returns 202 with `CANCEL_ACCEPTED`; second cancel returns same 202 without changing timestamps.
- **Fail criterion**: Cancel on a terminal job succeeds, or repeated cancel throws an error.

**BR-JC-12 -- Immediate Cancel (Pre-Worker States)**

- **Statement**: If the job is in QUEUE_PENDING, QUEUE_RETRYING, or QUEUED at cancel time, it transitions immediately to CANCELLED via CAS. For QUEUE_PENDING/QUEUE_RETRYING, the outbox relay checks for CANCELLED status before sending and deletes the outbox entry without SQS delivery.
- **Rationale**: Jobs that have not yet been picked up by a worker can be cancelled instantly without coordination.
- **Scope**: `JobApplication.cancel()` + outbox relay cancellation check
- **Pass criterion**: Cancel on QUEUED job returns 200 with status=CANCELLED; the job's `cancelled_at` is set.
- **Fail criterion**: Job remains QUEUED after successful cancel, or outbox entry still sent to SQS.

**BR-JC-13 -- Cooperative Cancel During RUNNING**

- **Statement**: A RUNNING job cannot be forcibly terminated from outside. Cancel sets `cancel_requested_at` and transitions status to `CANCEL_REQUESTED`. The worker observes the cancel signal via heartbeat response or explicit `checkCancelRequested()` poll. The worker then performs cleanup and calls `acknowledgeCancel(jobId, leaseToken)` which transitions to CANCELLED.
- **Rationale**: Force-killing long-running AI operations mid-stream would leave partial/corrupt results and leaked provider resources. Cooperative cancellation ensures clean teardown.
- **Scope**: `JobApplication.cancel()` (records signal), worker heartbeat (surfaces signal), worker code (acknowledges)
- **Pass criterion**: Cancel on RUNNING job returns 202; worker's next heartbeat response includes CANCEL_REQUESTED; worker calls acknowledgeCancel and job reaches CANCELLED.
- **Fail criterion**: Job forced to CANCELLED without worker acknowledgement while worker is alive.

**BR-JC-14 -- Complete vs Cancel Race Resolution**

- **Statement**: If a `complete` call and the worker's cancel-acknowledgement race concurrently, the first successful CAS write wins. The losing call receives either `VERSION_MISMATCH` (stale version) or `TERMINAL_STATE` (winner already committed). Neither side retries after losing.
- **Rationale**: At most one terminal state can exist. The CAS guarantees serialized resolution without distributed coordination.
- **Scope**: `JobExecutionPort.complete()`, worker cancel acknowledgement path
- **Pass criterion**: Simulated concurrent complete + cancel on same job; exactly one succeeds; final status is either COMPLETED or CANCELLED, never both.
- **Fail criterion**: Both transitions succeed, or job enters an inconsistent state.

**BR-JC-15 -- Complete Rejected During CANCEL_REQUESTED**

- **Statement**: A `complete` call on a job in `CANCEL_REQUESTED` status is rejected with 409 and reason `CANCEL_IN_PROGRESS`. The worker must acknowledge the cancel instead. Zero aggregate mutations occur.
- **Rationale**: Once the system has committed to cancellation (user intent recorded, status transitioned), allowing completion would violate the user's expressed intent and downstream event consistency.
- **Scope**: `JobExecutionPort.complete()` -- status pre-check
- **Pass criterion**: Worker calls complete on CANCEL_REQUESTED job; receives 409 CANCEL_IN_PROGRESS; job status unchanged.
- **Fail criterion**: Complete succeeds on CANCEL_REQUESTED job.

---

## Outbox Relay

**BR-JC-16 -- Transactional Outbox Atomicity**

- **Statement**: `async_job` INSERT and `job_outbox` INSERT execute in the same database transaction. If either fails, neither is committed. This guarantees that every QUEUE_PENDING job has exactly one corresponding outbox entry.
- **Rationale**: Eliminates the dual-write problem (DB + SQS); SQS delivery is decoupled from the request path.
- **Scope**: `JobApplication.submit()` transaction boundary
- **Pass criterion**: Transaction rollback leaves zero rows in both tables; commit leaves exactly one row in each.
- **Fail criterion**: `async_job` row exists without corresponding `job_outbox` row, or vice versa.

**BR-JC-17 -- Relay Polling with Advisory Lock**

- **Statement**: The outbox relay polls every 2 seconds for unprocessed entries ordered by `(priority_weight DESC, created_at ASC)` with a batch limit of 50. Each entry is locked (`locked_until = NOW() + 30s, locked_by = relay_instance_id`) before processing to prevent duplicate sends by concurrent relay instances.
- **Rationale**: Advisory locking prevents thundering-herd on multi-instance relay while maintaining leader-agnostic horizontal scaling.
- **Scope**: `OutboxRelayService` background process
- **Pass criterion**: Two relay instances polling concurrently; each entry processed exactly once (no duplicate SQS messages observed).
- **Fail criterion**: Same entry processed by both instances, resulting in duplicate SQS messages.

**BR-JC-18 -- SQS FIFO Deduplication**

- **Statement**: `MessageDeduplicationId` is set to `jobId`. `MessageGroupId` is set to `job_type`. SQS FIFO deduplication window (5 minutes) provides secondary protection against relay retries within the window.
- **Rationale**: Even with advisory locking, relay crash-recovery can produce duplicate sends. SQS-level deduplication is the final safety net.
- **Scope**: `OutboxRelayService.sendToSqs()` call
- **Pass criterion**: Relay sends same jobId twice within 5 minutes; SQS accepts first, deduplicates second (returns same MessageId).
- **Fail criterion**: SQS delivers the same job message to consumers twice.

**BR-JC-19 -- Relay Failure Escalation**

- **Statement**: If SQS send fails, `relay_attempts` increments and `last_relay_error` is recorded. After `max_relay_attempts` (default 5) consecutive failures, the relay transitions the corresponding `async_job` to `QUEUE_FAILED` with error code `OUTBOX_RELAY_FAILURE` and deletes the outbox entry.
- **Rationale**: Unbounded relay retries would cause infinite outbox growth and mask systemic SQS failures. Terminal escalation makes the failure visible to the user.
- **Scope**: `OutboxRelayService` error handling path
- **Pass criterion**: After 5 failed relay attempts, job status = QUEUE_FAILED, outbox entry deleted, `job_event_log` records the failure.
- **Fail criterion**: Job remains QUEUE_PENDING forever, or outbox entry persists after max attempts.

---

## DLQ Reconciliation

**BR-JC-20 -- DLQ Message Ingestion**

- **Statement**: The DLQ reconciler reads messages from the SQS dead-letter queue (max 10 per batch, every 60s), extracts the `jobId`, and creates a `job_dlq_record` entry. It transitions the corresponding `async_job` to FAILED with code `DLQ_EXHAUSTED` unless the job is already in a terminal state.
- **Rationale**: Jobs on the DLQ have exhausted SQS-level retry and worker-level retry. The system must record this failure and surface it for operator resolution.
- **Scope**: `DlqReconcilerService` background process
- **Pass criterion**: DLQ message for job X arrives; `job_dlq_record` created; job X status = FAILED; SQS message deleted from DLQ.
- **Fail criterion**: DLQ message consumed but job remains in non-terminal state, or `job_dlq_record` not created.

**BR-JC-21 -- DLQ Reconciler Idempotency**

- **Statement**: Before creating a `job_dlq_record`, the reconciler checks for an existing record with the same `job_id`. Duplicate DLQ messages are deduplicated by `job_id` and the SQS message is deleted without further action.
- **Rationale**: SQS DLQ may redeliver the same message; the reconciler must be safe to run multiple times.
- **Scope**: `DlqReconcilerService` deduplication check
- **Pass criterion**: Same DLQ message received twice; only one `job_dlq_record` exists after both.
- **Fail criterion**: Duplicate `job_dlq_record` rows for same `job_id`.

**BR-JC-22 -- Operator DLQ Resolution**

- **Statement**: An operator can resolve a `job_dlq_record` as REQUEUED (creates a new `async_job` with fresh `jobId` but same payload and lineage reference), ABANDONED (marks original job FAILED with `DLQ_ABANDONED`), or MANUAL_FIX (records freeform notes). Only TRANSIENT-category failures may be auto-requeued; PERMANENT and POISON require operator decision.
- **Rationale**: Not all DLQ items are retryable. Operator judgment prevents infinite retry loops for fundamentally broken inputs.
- **Scope**: Operator API endpoint; `DlqResolutionService`
- **Pass criterion**: Operator marks TRANSIENT failure as REQUEUED; new job created with `requeue_job_id` linking to original; original DLQ record shows `resolved_at` and `resolution=REQUEUED`.
- **Fail criterion**: POISON failure auto-requeued without operator decision.

---

## Retry and Backoff

**BR-JC-23 -- Exponential Backoff with Jitter**

- **Statement**: Retry delay for attempt N (0-indexed): `delay = min(base_retry_delay_s * 2^N, max_retry_delay_s) * (1 + random(-0.2, +0.2))`. Parameters are per-job-type (see domain-entities.md section 6).
- **Rationale**: Exponential backoff prevents retry storms. Jitter decorrelates concurrent failures across jobs to avoid thundering-herd on downstream services.
- **Scope**: `FailJob` logic (when transitioning back to QUEUED), `LeaseExpiryReconciler`
- **Pass criterion**: Job with base=30s, attempt=2 gets delay in range [96s, 144s] (30*4 = 120, +/-20%).
- **Fail criterion**: Delay does not increase with attempt count, or jitter produces negative/zero delay.

**BR-JC-24 -- Deadline Enforcement**

- **Statement**: If `NOW() > deadline_at` and the job is in any non-terminal state, the next state-mutation attempt transitions to FAILED with code `DEADLINE_EXCEEDED`. Workers must check deadline before starting work and at each heartbeat.
- **Rationale**: Prevents indefinite resource consumption for jobs that can no longer deliver timely value to the user.
- **Scope**: Lease acquisition, heartbeat, retry scheduling
- **Pass criterion**: Job with deadline_at in the past; worker's claim attempt returns FAILED/DEADLINE_EXCEEDED; no lease granted.
- **Fail criterion**: Expired-deadline job enters RUNNING or continues processing.

---

## Authorization and Ownership

**BR-JC-25 -- Tenant Isolation**

- **Statement**: All queries and mutations are scoped to `tenant_id`. A user can only view, cancel, or retry jobs belonging to their own tenant. Cross-tenant access returns 404 (not 403) to prevent enumeration.
- **Rationale**: Multi-tenant isolation is a foundational security invariant; information leakage between tenants is unacceptable.
- **Scope**: All `JobApplication` methods; repository layer WHERE clause
- **Pass criterion**: User from tenant A queries job owned by tenant B; receives 404.
- **Fail criterion**: Cross-tenant job data returned, or 403 reveals existence.

**BR-JC-26 -- Service Principal Authentication for Execution Port**

- **Statement**: `JobExecutionPort` (claim, progress, complete, fail) requires a service principal with `execute:jobs` scope. User principals cannot call execution port methods directly.
- **Rationale**: Only the ai-jobs worker (U5) and interview-runtime (U4 for report submission) may drive job execution. User-facing operations go through `JobApplication`.
- **Scope**: `JobExecutionPort` middleware guard
- **Pass criterion**: Request with user JWT to `claim()` endpoint returns 403; request with service token bearing `execute:jobs` scope succeeds.
- **Fail criterion**: User JWT accepted for execution port calls.

**BR-JC-27 -- Actor Subject Immutability**

- **Statement**: The `actor_subject` field on `async_job` is set at creation and never modified. All subsequent mutations log the acting principal in `job_event_log` but do not alter the job's ownership.
- **Rationale**: The original requester is an audit fact. Changing it would break traceability and potentially bypass authorization checks.
- **Scope**: All UPDATE paths; no UPDATE statement modifies `actor_subject`
- **Pass criterion**: Admin cancel on behalf of user; job's `actor_subject` unchanged; event log shows admin as the cancel actor.
- **Fail criterion**: `actor_subject` modified by any operation.

---

## Data Validation

**BR-JC-28 -- Payload Schema Validation**

- **Statement**: `payload` JSONB is validated against the job-type-specific schema before INSERT. Invalid payloads are rejected with 422 and a structured validation error listing all violations.
- **Rationale**: Catching invalid input at submission prevents wasted worker cycles and opaque downstream failures.
- **Scope**: `JobApplication.submit()` validation step
- **Pass criterion**: Payload missing required `resumeId` field for NORMALIZE_RESUME type returns 422 with violation list.
- **Fail criterion**: Invalid payload accepted and persisted; worker receives malformed input.

**BR-JC-29 -- Payload Size Limit**

- **Statement**: Serialized `payload` JSONB must not exceed 256 KB. Payloads exceeding this limit are rejected with 413 Payload Too Large before any DB write.
- **Rationale**: Prevents unbounded storage growth and ensures SQS message body limits (256 KB) are respected for inline delivery.
- **Scope**: `JobApplication.submit()` size check
- **Pass criterion**: 300 KB payload returns 413; 200 KB payload accepted.
- **Fail criterion**: Oversized payload persisted; relay fails at SQS send due to message size.

---

## Boundary Enforcement (Integration Rules)

**BR-JC-30 -- Exclusive Job Table Write Authority**

- **Statement**: Only the job-control module issues INSERT, UPDATE, or DELETE against `async_job`, `job_outbox`, `job_dlq_record`, and `job_event_log`. No other module (U5 ai-jobs, U4 interview-runtime, U1 web-shell) may hold write permissions on these tables.
- **Rationale**: Single-writer principle prevents split-brain state corruption. Workers interact exclusively through the versioned `JobExecutionPort` API.
- **Scope**: DB role grants; deployment IAM; code review enforcement
- **Pass criterion**: U5 DB connection role has SELECT-only on job tables; any INSERT attempt from U5 role returns permission denied.
- **Fail criterion**: Non-job-control code successfully writes to job tables.

**BR-JC-31 -- No Direct SQS Write by Domain Modules**

- **Statement**: Domain modules (resume, portfolio, cover-letter, job-posting) must not send SQS messages directly. All async work is submitted through `JobApplication.submit()`, which handles outbox, deduplication, and relay.
- **Rationale**: Centralizing SQS interaction in job-control ensures idempotency, observability, and consistent error handling. Direct SQS writes would bypass these guarantees.
- **Scope**: Code-level architectural constraint; IAM policy excludes `sqs:SendMessage` from domain module roles
- **Pass criterion**: Portfolio module calls `JobApplication.submit({type: 'GENERATE_PORTFOLIO', ...})` rather than `sqs.sendMessage()`.
- **Fail criterion**: Any module other than job-control's outbox relay calls `sqs:SendMessage` for job dispatch.

**BR-JC-32 -- Interview Report Submission via Service Port**

- **Statement**: U4 (interview-runtime) submits report jobs exclusively through `JobApplication.submitInterviewReport()` using a service principal with `submit:interview-report` scope. U4 never writes to the job table or SQS queue directly. The submission must include the D3-verified actor subject, owned session reference, and completion sequence.
- **Rationale**: Interview-runtime operates in a separate deployable (D3). The service port boundary ensures job-control remains the single writer while allowing cross-service job submission.
- **Scope**: `JobApplication.submitInterviewReport()` + service auth guard
- **Pass criterion**: D3 service token with correct scope and valid session reference accepted; job created.
- **Fail criterion**: D3 submits without service token or with invalid session reference and succeeds.

---

## Review

Twenty-five primary rules (BR-JC-01 through BR-JC-32, with logical groupings) covering idempotency, state machine serialization, lease management, cancel/complete race, outbox relay, DLQ reconciliation, retry scheduling, authorization, data validation, and boundary enforcement. Each rule specifies statement, rationale, enforcement scope, and symmetric pass/fail test criteria.

**Verdict**: READY -- Opus 4.6 max quality pass
