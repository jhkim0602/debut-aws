# Business Logic Model — job-control

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-08-job-control.md` |
| Requirements | `inception/requirements-analysis/requirements.md` |
| Components | `inception/application-design/components.md` |
| Component Methods | `inception/application-design/component-methods.md` |
| Services | `inception/application-design/services.md` |

---

## Overview

Job-control exposes two interaction surfaces: a command API (create job, cancel job, complete job, fail job, heartbeat) and a query API (get job status). All mutating commands go through the `AsyncJob` aggregate, enforced by a single state machine. Concurrency is serialized via optimistic locking (`version` field CAS) and per-job leases.

---

## Job Creation Flow

```
COMMAND: CreateJob(jobId, jobType, tenantId, requesterId, idempotencyKey, payload, priority?)

1. IDEMPOTENCY CHECK:
   record = idempotencyStore.get(key=f"{jobType}#{tenantId}#{idempotencyKey}")
   IF record EXISTS AND record.status = IN_FLIGHT:
     existing = jobStore.get(record.jobId)
     RETURN existing  # idempotent response

2. DUPLICATE JOB ID CHECK:
   IF jobStore.exists(jobId):
     RETURN 409 Conflict (jobId already exists)

3. VALIDATE payload against jobType schema:
   IF invalid: RETURN 422 with validation errors

4. BEGIN TRANSACTION:
   a. INSERT AsyncJob:
        { jobId, jobType, tenantId, requesterId, idempotencyKey,
          payload, priority=priority or NORMAL,
          status=QUEUE_PENDING, attemptCount=0, maxAttempts=typeDefaults[jobType],
          version=1, createdAt=now(), updatedAt=now() }

   b. INSERT JobOutboxEntry:
        { outboxId=newUUID(), jobId, queueUrl=queueUrlFor(jobType),
          messageBody=serialize(jobId, jobType, tenantId, payload),
          messageGroupId=jobType, deduplicationId=jobId,
          createdAt=now(), relayAttempts=0 }

   c. INSERT IdempotencyRecord:
        { idempotencyKey=f"{jobType}#{tenantId}#{idempotencyKey}",
          jobId, status=IN_FLIGHT }

5. COMMIT TRANSACTION

6. RETURN 202 Accepted with AsyncJob snapshot
```

The transaction is atomic. If any part fails, no record is persisted and the caller receives a 500 (retriable).

---

## Outbox Relay Flow

```
BACKGROUND PROCESS: OutboxRelay (runs every 2 s)

1. QUERY unprocessed entries:
   entries = outboxStore.query(processedAt=null, orderBy=createdAt ASC, limit=50)

2. FOR EACH entry:
   a. RELOAD AsyncJob to check for cancellation:
      job = jobStore.get(entry.jobId)
      IF job.status = CANCELLED:
        DELETE outboxEntry
        CONTINUE

   b. SEND to SQS:
      result = sqs.sendMessage(
        QueueUrl=entry.queueUrl,
        MessageBody=entry.messageBody,
        MessageGroupId=entry.messageGroupId,
        MessageDeduplicationId=entry.deduplicationId
      )

   c. IF success:
        UPDATE AsyncJob: status=QUEUED, enqueuedAt=now(), version++
          (conditional: status=QUEUE_PENDING)
        SET outboxEntry.processedAt=now()
        DELETE outboxEntry (or soft-delete for audit)

   d. IF failure:
        outboxEntry.relayAttempts++
        outboxEntry.lastRelayError = error.message
        IF relayAttempts >= MAX_RELAY_ATTEMPTS(5):
          UPDATE AsyncJob: status=FAILED, errorInfo={reason:OUTBOX_RELAY_FAILURE}, version++
          DELETE outboxEntry
        ELSE:
          LOG relay_failure; continue to next entry
```

---

## Worker Lease Acquisition Flow

```
COMMAND: AcquireJobLease(jobId, workerId)

1. LOAD job = jobStore.get(jobId)
   IF job NOT FOUND: RETURN 404
   IF job.status != QUEUED: RETURN 409 (WRONG_STATE)

2. CAS UPDATE:
   newLeaseToken = newUUID()
   leaseDuration = LEASE_DURATIONS[job.jobType]
   result = jobStore.conditionalUpdate(
     pk=jobId,
     condition: status=QUEUED AND version=job.version,
     set: {
       status=RUNNING,
       leaseToken=newLeaseToken,
       leaseExpiresAt=now()+leaseDuration,
       startedAt=now(),
       attemptCount=job.attemptCount+1,
       version=job.version+1
     }
   )
   IF result.conditionFailed: RETURN 409 (VERSION_MISMATCH — another worker won)

3. RETURN { jobId, leaseToken, leaseExpiresAt, payload }
```

---

## Heartbeat Flow

```
COMMAND: HeartbeatJob(jobId, leaseToken)

1. LOAD job = jobStore.get(jobId)
   IF job.status != RUNNING: RETURN 409 (NOT_RUNNING)
   IF job.leaseToken != leaseToken: RETURN 403 (LEASE_TOKEN_MISMATCH)
   IF job.leaseExpiresAt < now(): RETURN 409 (LEASE_EXPIRED)

2. UPDATE:
   jobStore.conditionalUpdate(
     pk=jobId,
     condition: leaseToken=leaseToken AND version=job.version,
     set: {
       leaseExpiresAt=now()+LEASE_DURATIONS[job.jobType],
       heartbeatAt=now(),
       version=job.version+1
     }
   )
   IF conditionFailed: RETURN 409 (VERSION_MISMATCH)

3. CHECK cancel signal:
   IF job.cancelRequestedAt IS NOT NULL:
     RETURN { status: CANCEL_REQUESTED }  # Worker should stop and call CancelJob
   RETURN { status: OK, newLeaseExpiresAt }
```

---

## Complete Job Flow

```
COMMAND: CompleteJob(jobId, leaseToken, result)

1. LOAD job = jobStore.get(jobId)
   IF job.status = CANCELLED: RETURN 409 (TERMINAL_STATE: CANCELLED)
   IF job.status = FAILED:    RETURN 409 (TERMINAL_STATE: FAILED)
   IF job.status != RUNNING:  RETURN 409 (WRONG_STATE)
   IF job.leaseToken != leaseToken: RETURN 403 (LEASE_TOKEN_MISMATCH)

2. CAS UPDATE:
   jobStore.conditionalUpdate(
     pk=jobId,
     condition: leaseToken=leaseToken AND version=job.version,
     set: {
       status=COMPLETED,
       result=result,
       finishedAt=now(),
       leaseToken=null,
       leaseExpiresAt=null,
       version=job.version+1
     }
   )
   IF conditionFailed: RETURN 409 (VERSION_MISMATCH)

3. UPDATE IdempotencyRecord:
   idempotencyStore.update(job.compositeKey, {
     status=COMPLETE,
     responseSnapshot=serialize(job.snapshot),
     expiresAt=now()+86400
   })

4. EMIT event: job.completed (jobId, jobType, tenantId, durationMs)
5. RETURN 200 OK
```

---

## Fail Job Flow

```
COMMAND: FailJob(jobId, leaseToken, errorInfo)

1. LOAD and validate (same as CompleteJob steps 1)

2. DETERMINE retry eligibility:
   IF job.attemptCount < job.maxAttempts:
     nextDelay = min(30 * 2^(job.attemptCount-1), 3600)
     jitter = random(-0.2*nextDelay, 0.2*nextDelay)
     retryAt = now() + nextDelay + jitter
     newStatus = QUEUED  # back to QUEUED for retry
   ELSE:
     newStatus = FAILED

3. CAS UPDATE:
   IF newStatus = QUEUED:
     jobStore.conditionalUpdate(pk=jobId, condition: leaseToken=..., version=...,
       set: { status=QUEUED, leaseToken=null, leaseExpiresAt=null,
              nextRetryAt=retryAt, errorInfo=errorInfo, version++ })
   ELSE:
     jobStore.conditionalUpdate(pk=jobId, condition: ...,
       set: { status=FAILED, leaseToken=null, finishedAt=now(),
              errorInfo=errorInfo, version++ })

4. IF conditionFailed: RETURN 409 (VERSION_MISMATCH)
5. IF newStatus = FAILED: EMIT event: job.failed (jobId, reason, attemptCount)
6. RETURN 200 OK
```

---

## Cancel Job Flow

```
COMMAND: CancelJob(jobId, requesterId)

1. LOAD job = jobStore.get(jobId)
   IF NOT FOUND: RETURN 404
   IF job.status IN [COMPLETED, FAILED, CANCELLED]: RETURN 409 (TERMINAL_STATE)
   IF job.tenantId does not match requesterId's tenant: RETURN 403

2. SET cancelRequestedAt = now(), cancelledBy = requesterId (always, idempotent)

3. IF job.status IN [QUEUE_PENDING, QUEUED]:
   CAS UPDATE: status=CANCELLED, cancelledAt=now(), version++
     (condition: status IN [QUEUE_PENDING, QUEUED] AND version=job.version)
   IF conditionFailed: reload and re-evaluate (handle RUNNING race)

4. IF job.status = RUNNING:
   # Do not force-cancel; record cancel request and wait for worker
   UPDATE: cancelRequestedAt=now(), cancelledBy=requesterId, version++
   RETURN 202 Accepted { message: "Cancel requested; worker will acknowledge" }

5. EMIT event: job.cancel_requested (jobId, requesterId)
6. RETURN 200 OK
```

---

## Lease Expiry Reconciliation Flow

```
BACKGROUND PROCESS: LeaseExpiryReconciler (runs every 30 s)

1. QUERY: jobs where status=RUNNING AND leaseExpiresAt < now()

2. FOR EACH expired job:
   IF job.attemptCount < job.maxAttempts:
     CAS UPDATE: status=QUEUED, leaseToken=null, leaseExpiresAt=null,
                  nextRetryAt=now()+retryDelay(job.attemptCount),
                  attemptCount++, version++
     (condition: leaseToken=job.leaseToken AND version=job.version)
     IF success: EMIT event: job.lease_expired_requeued
   ELSE:
     CAS UPDATE: status=FAILED, errorInfo={reason:LEASE_EXPIRED_MAX_ATTEMPTS},
                  finishedAt=now(), version++
     IF success: EMIT event: job.failed (reason=LEASE_EXPIRED_MAX_ATTEMPTS)
```

---

## DLQ Reconciliation Flow

```
BACKGROUND PROCESS: DlqReconciler (runs every 60 s)

1. RECEIVE messages from SQS DLQ (max 10 per batch)

2. FOR EACH message:
   a. PARSE jobId from message body
   b. CHECK IF JobDlqRecord exists for jobId: IF YES, skip (delete message)
   c. LOAD AsyncJob
   d. CREATE JobDlqRecord: { dlqRecordId=newUUID(), jobId, jobType,
       tenantId, sqsMessageId, sqsReceiptHandle, failureReason,
       movedToDlqAt=now() }
   e. UPDATE AsyncJob: status=FAILED, errorInfo={reason:DLQ_EXHAUSTED}, version++
      (condition: status != COMPLETED)
   f. DELETE SQS message after successful record creation

3. EMIT alert: dlq.record.created if new records found
```

---

## Query Flow

```
QUERY: GetJobStatus(jobId, requesterId)

1. LOAD job = jobStore.get(jobId)
   IF NOT FOUND: RETURN 404
   IF job.tenantId != requesterId.tenantId: RETURN 403

2. RETURN {
     jobId, jobType, status, priority,
     attemptCount, maxAttempts, nextRetryAt,
     enqueuedAt, startedAt, finishedAt,
     result (only if COMPLETED),
     errorInfo (only if FAILED)
   }
   # Never expose leaseToken, payload, or internal version to external callers
```

---

## Observability Events

| Event | Trigger |
|---|---|
| `job.created` | Successful CreateJob |
| `job.queued` | Outbox relay confirms SQS send |
| `job.running` | Worker acquires lease |
| `job.completed` | Worker reports success |
| `job.failed` | Worker reports failure OR max attempts |
| `job.cancelled` | Cancel confirmed |
| `job.cancel_requested` | Cancel during RUNNING |
| `job.lease_expired_requeued` | Reconciler requeues expired lease |
| `job.lease_expired_failed` | Reconciler exhausts attempts |
| `dlq.record.created` | DLQ reconciler creates record |
| `outbox.relay_failure` | Relay cannot send after N attempts |

All events include `jobId`, `jobType`, `tenantId`, `timestamp`, and `durationMs` where applicable. Events are emitted to structured CloudWatch Logs and fan-out via EventBridge for downstream consumption.

---

## Review

**Verdict**: READY (gate: false — per-unit iteration, no gate at this step)
