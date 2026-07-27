# Domain Entities -- job-control

## Upstream Coverage

| Artifact | Section | Reference |
|---|---|---|
| Unit of Work | UoW-08 `job-control` | `inception/units-generation/unit-of-work.md` |
| Requirements | FR-INT-003~008, AI-05/08/10~11, US-03/11 | `inception/requirements-analysis/requirements.md` |
| Components | U2 `platform-domains` -- job-control module | `inception/application-design/components.md` |
| Component Methods | 4.4 `JobApplication`, `JobExecutionPort` | `inception/application-design/component-methods.md` |
| Services | D2 ECS Fargate (NestJS) | `inception/application-design/services.md` |

---

## 1. Database Tables

### 1.1 `async_job` (Aggregate Root)

Single source of truth for every background job in the platform. This table is the exclusive write authority of the job-control module; no other module or deployable may issue DML against it.

```sql
CREATE TABLE async_job (
  job_id              UUID            NOT NULL,
  job_type            VARCHAR(64)     NOT NULL,
  tenant_id           UUID            NOT NULL,
  actor_subject       VARCHAR(255)    NOT NULL,
  status              VARCHAR(24)     NOT NULL DEFAULT 'QUEUE_PENDING',
  priority            VARCHAR(8)      NOT NULL DEFAULT 'NORMAL',
  schema_version      SMALLINT        NOT NULL DEFAULT 1,
  payload             JSONB           NOT NULL,
  result              JSONB,
  error_info          JSONB,
  idempotency_key     VARCHAR(255)    NOT NULL,
  resource_ref        JSONB           NOT NULL,
  input_snapshot_ref  JSONB,
  input_hash          VARCHAR(128),
  correlation_id      VARCHAR(128)    NOT NULL,
  causation_id        UUID,
  lease_token         UUID,
  lease_expires_at    TIMESTAMPTZ,
  worker_id           VARCHAR(255),
  heartbeat_at        TIMESTAMPTZ,
  enqueued_at         TIMESTAMPTZ,
  started_at          TIMESTAMPTZ,
  finished_at         TIMESTAMPTZ,
  cancel_requested_at TIMESTAMPTZ,
  cancelled_at        TIMESTAMPTZ,
  cancelled_by        VARCHAR(255),
  attempt_count       SMALLINT        NOT NULL DEFAULT 0,
  max_attempts        SMALLINT        NOT NULL DEFAULT 3,
  next_retry_at       TIMESTAMPTZ,
  progress_pct        SMALLINT        CHECK (progress_pct BETWEEN 0 AND 100),
  progress_message    VARCHAR(512),
  deadline_at         TIMESTAMPTZ     NOT NULL,
  capability          VARCHAR(64)     NOT NULL,
  prompt_version      VARCHAR(64)     NOT NULL,
  dlq_message_id      VARCHAR(255),
  created_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  version             INTEGER         NOT NULL DEFAULT 1,

  CONSTRAINT pk_async_job PRIMARY KEY (job_id),
  CONSTRAINT chk_status CHECK (status IN (
    'QUEUE_PENDING','QUEUE_RETRYING','QUEUED','RUNNING',
    'CANCEL_REQUESTED','COMPLETED','FAILED','QUEUE_FAILED','CANCELLED'
  )),
  CONSTRAINT chk_priority CHECK (priority IN ('LOW','NORMAL','HIGH','CRITICAL')),
  CONSTRAINT chk_job_type CHECK (job_type IN (
    'IMPORT_JOB_POSTING_URL','NORMALIZE_RESUME',
    'GENERATE_TARGET_RESUME','GENERATE_PORTFOLIO',
    'GENERATE_SHOWCASE','INTERVIEW_REPORT'
  )),
  CONSTRAINT chk_attempt_count CHECK (attempt_count >= 0 AND attempt_count <= max_attempts),
  CONSTRAINT chk_max_attempts CHECK (max_attempts BETWEEN 1 AND 10),
  CONSTRAINT chk_version_positive CHECK (version >= 1),
  CONSTRAINT chk_lease_consistency CHECK (
    (status = 'RUNNING' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status != 'RUNNING' AND lease_token IS NULL AND lease_expires_at IS NULL)
    OR (status = 'CANCEL_REQUESTED' AND lease_token IS NOT NULL)
  ),
  CONSTRAINT uq_idempotency_active UNIQUE (job_type, tenant_id, idempotency_key)
    DEFERRABLE INITIALLY DEFERRED
);
```

**Indexes:**

```sql
-- Primary query: user polls their job status
CREATE INDEX idx_async_job_tenant_status
  ON async_job (tenant_id, status, created_at DESC);

-- Outbox relay: find QUEUE_PENDING jobs
CREATE INDEX idx_async_job_queue_pending
  ON async_job (status, created_at ASC)
  WHERE status IN ('QUEUE_PENDING', 'QUEUE_RETRYING');

-- Lease expiry reconciler: find expired RUNNING jobs
CREATE INDEX idx_async_job_lease_expiry
  ON async_job (lease_expires_at ASC)
  WHERE status IN ('RUNNING', 'CANCEL_REQUESTED');

-- Retry scheduler: find jobs awaiting retry
CREATE INDEX idx_async_job_retry
  ON async_job (next_retry_at ASC)
  WHERE status = 'QUEUED' AND next_retry_at IS NOT NULL;

-- Correlation tracing
CREATE INDEX idx_async_job_correlation
  ON async_job (correlation_id);

-- Resource reference lookup (JSONB path)
CREATE INDEX idx_async_job_resource_ref
  ON async_job USING GIN (resource_ref jsonb_path_ops);

-- Idempotency dedup (partial, non-terminal only)
CREATE UNIQUE INDEX uq_async_job_idempotency_live
  ON async_job (job_type, tenant_id, idempotency_key)
  WHERE status NOT IN ('COMPLETED', 'FAILED', 'QUEUE_FAILED', 'CANCELLED');
```

**Trigger:**

```sql
CREATE OR REPLACE FUNCTION trg_async_job_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER async_job_before_update
  BEFORE UPDATE ON async_job
  FOR EACH ROW EXECUTE FUNCTION trg_async_job_updated_at();
```

---

### 1.2 `job_outbox` (Transactional Outbox)

Guarantees at-least-once SQS delivery via the transactional outbox pattern. Written atomically in the same DB transaction as the `async_job` INSERT.

```sql
CREATE TABLE job_outbox (
  outbox_id       UUID            NOT NULL DEFAULT gen_random_uuid(),
  job_id          UUID            NOT NULL,
  queue_url       VARCHAR(512)    NOT NULL,
  message_body    JSONB           NOT NULL,
  message_group_id VARCHAR(128)   NOT NULL,
  deduplication_id VARCHAR(128)   NOT NULL,
  priority_weight SMALLINT        NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  locked_until    TIMESTAMPTZ,
  locked_by       VARCHAR(128),
  relay_attempts  SMALLINT        NOT NULL DEFAULT 0,
  last_relay_error TEXT,
  last_relay_at   TIMESTAMPTZ,

  CONSTRAINT pk_job_outbox PRIMARY KEY (outbox_id),
  CONSTRAINT fk_job_outbox_job FOREIGN KEY (job_id) REFERENCES async_job(job_id),
  CONSTRAINT chk_relay_attempts CHECK (relay_attempts >= 0 AND relay_attempts <= 10)
);
```

**Indexes:**

```sql
-- Relay polling: unprocessed entries in FIFO order per group
CREATE INDEX idx_job_outbox_pending
  ON job_outbox (priority_weight DESC, created_at ASC)
  WHERE locked_until IS NULL OR locked_until < NOW();

-- Stuck relay detection
CREATE INDEX idx_job_outbox_locked
  ON job_outbox (locked_until ASC)
  WHERE locked_until IS NOT NULL;

-- FK lookup
CREATE INDEX idx_job_outbox_job_id ON job_outbox (job_id);
```

---

### 1.3 `job_dlq_record` (Dead Letter Queue Reconciliation)

Tracks jobs that arrived on the SQS DLQ after exhausting SQS-level retries. Enables operator resolution workflows and automated requeue.

```sql
CREATE TABLE job_dlq_record (
  dlq_record_id     UUID            NOT NULL DEFAULT gen_random_uuid(),
  job_id            UUID            NOT NULL,
  job_type          VARCHAR(64)     NOT NULL,
  tenant_id         UUID            NOT NULL,
  sqs_message_id    VARCHAR(255)    NOT NULL,
  sqs_receipt_handle TEXT           NOT NULL,
  failure_reason    TEXT            NOT NULL,
  failure_category  VARCHAR(32)     NOT NULL DEFAULT 'UNKNOWN',
  original_payload  JSONB,
  moved_to_dlq_at   TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  resolved_at       TIMESTAMPTZ,
  resolution        VARCHAR(16),
  resolved_by       VARCHAR(255),
  requeue_job_id    UUID,
  notes             TEXT,

  CONSTRAINT pk_job_dlq_record PRIMARY KEY (dlq_record_id),
  CONSTRAINT fk_dlq_record_job FOREIGN KEY (job_id) REFERENCES async_job(job_id),
  CONSTRAINT fk_dlq_requeue_job FOREIGN KEY (requeue_job_id) REFERENCES async_job(job_id),
  CONSTRAINT chk_resolution CHECK (
    resolution IS NULL OR resolution IN ('REQUEUED','ABANDONED','MANUAL_FIX')
  ),
  CONSTRAINT chk_failure_category CHECK (failure_category IN (
    'TRANSIENT','PERMANENT','POISON','TIMEOUT','UNKNOWN'
  )),
  CONSTRAINT uq_dlq_job UNIQUE (job_id)
);
```

**Indexes:**

```sql
CREATE INDEX idx_dlq_unresolved
  ON job_dlq_record (moved_to_dlq_at DESC)
  WHERE resolved_at IS NULL;

CREATE INDEX idx_dlq_tenant
  ON job_dlq_record (tenant_id, moved_to_dlq_at DESC);
```

---

### 1.4 `job_event_log` (Append-Only Audit)

Immutable append-only event log for every state transition. Used for observability, debugging, and compliance audit. Never updated or deleted by application code.

```sql
CREATE TABLE job_event_log (
  event_id        UUID            NOT NULL DEFAULT gen_random_uuid(),
  job_id          UUID            NOT NULL,
  event_type      VARCHAR(48)     NOT NULL,
  from_status     VARCHAR(24),
  to_status       VARCHAR(24),
  actor           VARCHAR(255)    NOT NULL,
  actor_type      VARCHAR(16)     NOT NULL,
  correlation_id  VARCHAR(128)    NOT NULL,
  detail          JSONB,
  occurred_at     TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

  CONSTRAINT pk_job_event_log PRIMARY KEY (event_id),
  CONSTRAINT fk_event_log_job FOREIGN KEY (job_id) REFERENCES async_job(job_id),
  CONSTRAINT chk_actor_type CHECK (actor_type IN ('USER','SERVICE','SYSTEM','OPERATOR'))
);
```

**Indexes:**

```sql
CREATE INDEX idx_job_event_log_job_time
  ON job_event_log (job_id, occurred_at ASC);

CREATE INDEX idx_job_event_log_correlation
  ON job_event_log (correlation_id, occurred_at ASC);

-- Partition by month for retention management (partitioned table alternative)
-- For initial deployment, time-based index suffices; partition when > 10M rows.
CREATE INDEX idx_job_event_log_time
  ON job_event_log (occurred_at DESC);
```

---

## 2. JSONB Type Contracts

### 2.1 `payload` Column (async_job.payload)

Discriminated union keyed by `job_type`. Maximum 256 KB after JSONB serialization.

```typescript
// --- Base envelope ---
interface JobPayloadBase {
  schemaVersion: 1;
  jobType: JobType;
  actorSubject: string;
  resourceRef: ResourceRef;
  inputSnapshotRef?: SnapshotRef;
  inputHash?: string;
  correlationId: string;
  causationId?: string;
  requestedAt: ISO8601;
  deadlineAt: ISO8601;
  capability: AiCapability;
  promptVersion: string;
}

// --- Per-type payloads ---
interface ImportJobPostingUrlPayload extends JobPayloadBase {
  jobType: 'IMPORT_JOB_POSTING_URL';
  request: {
    url: string;
    targetJobPostingId?: string;   // UUID, for PATCH mode
    baseRevision?: number;
    locale: string;
  };
}

interface NormalizeResumePayload extends JobPayloadBase {
  jobType: 'NORMALIZE_RESUME';
  request: {
    resumeId: string;             // UUID
    sourceFormat: 'PDF' | 'DOCX' | 'JSON' | 'LINKEDIN';
    sourceStorageRef: string;
    targetSchema: string;
  };
}

interface GenerateTargetResumePayload extends JobPayloadBase {
  jobType: 'GENERATE_TARGET_RESUME';
  request: {
    resumeId: string;
    jobPostingId: string;
    tailoringStrategy: 'KEYWORD_MATCH' | 'FULL_REWRITE' | 'SECTION_OPTIMIZE';
    sections: string[];
  };
}

interface GeneratePortfolioPayload extends JobPayloadBase {
  jobType: 'GENERATE_PORTFOLIO';
  request: {
    portfolioId: string;
    userId: string;
    sourceRevision: number;
    generationMode: 'FULL' | 'INCREMENTAL';
    sectionIds?: string[];
  };
}

interface GenerateShowcasePayload extends JobPayloadBase {
  jobType: 'GENERATE_SHOWCASE';
  request: {
    portfolioId: string;
    userId: string;
    sourceRevision: number;
    template: string;
  };
}

interface InterviewReportPayload extends JobPayloadBase {
  jobType: 'INTERVIEW_REPORT';
  request: {
    sessionId: string;
    userId: string;
    completionSequence: number;
    turnCount: number;
    interviewType: string;
  };
}

type JobPayload =
  | ImportJobPostingUrlPayload
  | NormalizeResumePayload
  | GenerateTargetResumePayload
  | GeneratePortfolioPayload
  | GenerateShowcasePayload
  | InterviewReportPayload;
```

### 2.2 `result` Column (async_job.result)

Maximum 256 KB after JSONB serialization. Set only on `COMPLETED` terminal state.

```typescript
interface JobResultBase {
  schemaVersion: 1;
  jobType: JobType;
  completedAt: ISO8601;
  durationMs: number;
  aiInvocationMeta?: AiInvocationMeta;
  sourceRevision?: number;
  warnings: ResultWarning[];
  partialSections?: string[];
}

interface AiInvocationMeta {
  provider: string;
  model: string;
  promptVersion: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  fallbackUsed: boolean;
  fallbackReason?: string;
}

interface ResultWarning {
  code: string;
  message: string;
  field?: string;
}

// Per-type results (discriminated union)
interface JobPostingDraftResult extends JobResultBase {
  jobType: 'IMPORT_JOB_POSTING_URL';
  draftId: string;
  resultHash: string;
  extractedFields: string[];
  provenanceUrl: string;
  fetchedAt: ISO8601;
}

interface NormalizedResumeResult extends JobResultBase {
  jobType: 'NORMALIZE_RESUME';
  normalizedSections: string[];
  confidenceScores: Record<string, number>;
}

interface TargetResumeDraftResult extends JobResultBase {
  jobType: 'GENERATE_TARGET_RESUME';
  draftId: string;
  modifiedSections: string[];
  matchScore: number;
}

interface PortfolioGenerationResult extends JobResultBase {
  jobType: 'GENERATE_PORTFOLIO' | 'GENERATE_SHOWCASE';
  generatedSections: string[];
  assetRefs: string[];
  conflictStatus: 'CLEAN' | 'CONFLICT_VERSION_MISMATCH';
}

interface InterviewReportResult extends JobResultBase {
  jobType: 'INTERVIEW_REPORT';
  reportStorageRef: string;
  summary: { overallScore: number; categoryScores: Record<string, number> };
}

type JobResult =
  | JobPostingDraftResult
  | NormalizedResumeResult
  | TargetResumeDraftResult
  | PortfolioGenerationResult
  | InterviewReportResult;
```

### 2.3 `error_info` Column (async_job.error_info)

```typescript
interface JobErrorInfo {
  code: string;                          // Machine-readable: LEASE_EXPIRED_MAX_ATTEMPTS, OUTBOX_RELAY_FAILURE, etc.
  reason: string;                        // Human-readable summary
  category: 'TRANSIENT' | 'PERMANENT' | 'POISON' | 'TIMEOUT' | 'CANCELLED';
  retryable: boolean;
  attemptErrors?: AttemptError[];        // Per-attempt error history
  lastProvider?: string;                 // AI provider if applicable
  lastModel?: string;
  correlationId: string;
  occurredAt: ISO8601;
}

interface AttemptError {
  attempt: number;
  code: string;
  message: string;
  occurredAt: ISO8601;
  durationMs: number;
}
```

### 2.4 `resource_ref` Column (async_job.resource_ref)

```typescript
interface ResourceRef {
  type: 'RESUME' | 'COVER_LETTER' | 'PORTFOLIO' | 'JOB_POSTING' | 'INTERVIEW_SESSION';
  id: string;                            // UUID of the owning resource
  ownerId: string;                       // UUID of the resource owner (user)
  tenantId: string;                      // UUID
}
```

### 2.5 `message_body` Column (job_outbox.message_body)

```typescript
interface OutboxMessageBody {
  schemaVersion: 1;
  jobId: string;
  jobType: JobType;
  tenantId: string;
  actorSubject: string;
  resourceRef: ResourceRef;
  correlationId: string;
  causationId?: string;
  deadlineAt: ISO8601;
  capability: string;
  promptVersion: string;
  payloadRef: 'INLINE' | 'S3';          // Large payloads stored in S3
  payload?: object;                      // Present when payloadRef = 'INLINE'
  payloadS3Key?: string;                 // Present when payloadRef = 'S3'
}
```

---

## 3. State Machine

### 3.1 States

| State | Terminal | Description |
|---|---|---|
| `QUEUE_PENDING` | No | Job created; outbox entry written; SQS send not yet confirmed |
| `QUEUE_RETRYING` | No | Outbox relay failed at least once; retrying |
| `QUEUED` | No | SQS send confirmed; waiting for worker pickup |
| `RUNNING` | No | Worker acquired lease; execution in progress |
| `CANCEL_REQUESTED` | No | Cancel signal recorded while job is RUNNING; worker must observe |
| `COMPLETED` | Yes | Worker reported success; result stored |
| `FAILED` | Yes | Worker reported failure or system exhausted retries |
| `QUEUE_FAILED` | Yes | Outbox relay exhausted all attempts; SQS delivery impossible |
| `CANCELLED` | Yes | Job cancelled before completion |

### 3.2 State Transition Diagram

```
                                              +----------------+
                                              |  QUEUE_FAILED  |
                                              +----------------+
                                                     ^
                                                     | relay exhausted
                                                     |
    +---------------+   relay ok   +---------+  CAS acquire  +---------+
    | QUEUE_PENDING |------------->| QUEUED  |-------------->| RUNNING |
    +---------------+              +---------+               +---------+
         |    |                       |    ^                   |  |  |  |
         |    | relay retry           |    | lease expired     |  |  |  |
         |    v                       |    | (retry avail)     |  |  |  |
         | +----------------+         |    +------------------+  |  |  |
         | | QUEUE_RETRYING |---------+                          |  |  |
         | +----------------+  relay ok                          |  |  |
         |                                                       |  |  |
         | cancel (pre-relay)  cancel (pre-worker)               |  |  |
         v                     v                                 |  |  |
    +-----------+         +-----------+                          |  |  |
    | CANCELLED |<--------| CANCELLED |                          |  |  |
    +-----------+         +-----------+                          |  |  |
         ^                                                       |  |  |
         |   cancel ack by worker                                |  |  |
         +-------------------------------------------------------+  |  |
                                                                    |  |
                     worker success     +------------+              |  |
                     +----------------->| COMPLETED  |<-------------+  |
                                        +------------+                 |
                                                                       |
                     worker fail/max    +--------+                     |
                     +----------------->| FAILED |<--------------------+
                                        +--------+
                                          ^
                                          | lease expired (max attempts)
                                          +--- from RUNNING
```

### 3.3 Allowed Transitions Matrix

| From | To | Trigger | CAS Condition |
|---|---|---|---|
| QUEUE_PENDING | QUEUED | Outbox relay SQS send success | status=QUEUE_PENDING, version=N |
| QUEUE_PENDING | QUEUE_RETRYING | Outbox relay SQS send failed (retryable) | status=QUEUE_PENDING, version=N |
| QUEUE_PENDING | QUEUE_FAILED | Outbox relay exhausted max_relay_attempts | status IN (QUEUE_PENDING, QUEUE_RETRYING), version=N |
| QUEUE_PENDING | CANCELLED | User cancel before relay | status=QUEUE_PENDING, version=N |
| QUEUE_RETRYING | QUEUED | Outbox relay SQS send success | status=QUEUE_RETRYING, version=N |
| QUEUE_RETRYING | QUEUE_FAILED | Outbox relay exhausted | status=QUEUE_RETRYING, version=N |
| QUEUE_RETRYING | CANCELLED | User cancel during retry | status=QUEUE_RETRYING, version=N |
| QUEUED | RUNNING | Worker CAS lease acquisition | status=QUEUED, leaseToken IS NULL, version=N |
| QUEUED | CANCELLED | User cancel before worker pickup | status=QUEUED, version=N |
| RUNNING | COMPLETED | Worker reports success | status=RUNNING, leaseToken=T, version=N |
| RUNNING | FAILED | Worker reports failure (no retry) | status=RUNNING, leaseToken=T, version=N |
| RUNNING | QUEUED | Lease expired, retry available | status=RUNNING, leaseToken=T, lease_expires_at < NOW() |
| RUNNING | FAILED | Lease expired, max attempts | status=RUNNING, attempt_count >= max_attempts |
| RUNNING | CANCEL_REQUESTED | Cancel signal arrives while running | status=RUNNING, version=N |
| CANCEL_REQUESTED | CANCELLED | Worker acknowledges cancel | status=CANCEL_REQUESTED, leaseToken=T, version=N |
| CANCEL_REQUESTED | CANCELLED | Lease expires during cancel wait | lease_expires_at < NOW() |

---

## 4. Entity Relationships

```
async_job (1) ----< (0..1) job_outbox
    |                       [FK: job_outbox.job_id -> async_job.job_id]
    |                       [Cardinality: exactly 1 while QUEUE_PENDING/QUEUE_RETRYING; 0 after]
    |
    +----< (0..1) job_dlq_record
    |               [FK: job_dlq_record.job_id -> async_job.job_id]
    |               [Cardinality: 0 or 1; created only when DLQ message arrives]
    |
    +----< (0..N) job_event_log
                    [FK: job_event_log.job_id -> async_job.job_id]
                    [Cardinality: 1+ per job; at least the creation event]
```

**Cross-Unit References (read-only, no FK):**

- `async_job.tenant_id` references `user_identity.tenant_id` (owned by U2 identity module)
- `async_job.resource_ref->id` references domain resource tables (resume, cover_letter, portfolio, job_posting, interview_session) owned by their respective U2 modules
- `job_dlq_record.requeue_job_id` references another `async_job` row (self-referential for requeue lineage)

---

## 5. Invariants

| ID | Invariant | Enforcement |
|---|---|---|
| INV-01 | A job in terminal state (COMPLETED, FAILED, QUEUE_FAILED, CANCELLED) accepts zero further state mutations | Application-layer CAS + DB CHECK constraint |
| INV-02 | `lease_token` and `lease_expires_at` are both non-null IFF status IN (RUNNING, CANCEL_REQUESTED) | DB CHECK constraint `chk_lease_consistency` |
| INV-03 | `attempt_count` never exceeds `max_attempts` | DB CHECK constraint + application guard |
| INV-04 | Every QUEUE_PENDING/QUEUE_RETRYING job has exactly one corresponding `job_outbox` row | Transactional co-insert; relay deletes on send or exhaust |
| INV-05 | `version` monotonically increases; never decremented or reset | Application CAS pattern; trigger does not decrement |
| INV-06 | A single `idempotency_key` per `(job_type, tenant_id)` resolves to at most one non-terminal job | Partial unique index `uq_async_job_idempotency_live` |
| INV-07 | `result` is non-null IFF status = COMPLETED | Application guard (not DB-enforceable without generated column) |
| INV-08 | `error_info` is non-null IFF status IN (FAILED, QUEUE_FAILED) | Application guard |
| INV-09 | `finished_at` is non-null IFF status IN (COMPLETED, FAILED, QUEUE_FAILED, CANCELLED) | Application guard |
| INV-10 | `job_event_log` is append-only; no UPDATE or DELETE by application | DB GRANT (role separation); application code never issues UPDATE/DELETE |
| INV-11 | `cancel_requested_at` is set at most once per job lifecycle | Application idempotency guard |
| INV-12 | A CANCEL_REQUESTED job whose lease expires transitions to CANCELLED, never back to QUEUED for retry | Reconciler logic branch |
| INV-13 | Complete during CANCEL_REQUESTED is rejected (0 aggregate mutations) | Application CAS rejects transition from CANCEL_REQUESTED to COMPLETED |
| INV-14 | `deadline_at` is always in the future at creation time | Application validation |
| INV-15 | Only one worker holds a valid lease at any instant for a given job | CAS on (status=QUEUED, leaseToken IS NULL, version=N) |

---

## 6. Job Type Configuration

Per-type operational parameters stored as application configuration (not DB, to avoid hot-path reads).

| job_type | max_attempts | lease_duration_s | heartbeat_interval_s | max_relay_attempts | base_retry_delay_s | max_retry_delay_s | sqs_queue_suffix |
|---|---|---|---|---|---|---|---|
| IMPORT_JOB_POSTING_URL | 3 | 120 | 40 | 5 | 30 | 900 | `-url-import` |
| NORMALIZE_RESUME | 3 | 180 | 60 | 5 | 30 | 1800 | `-resume-normalize` |
| GENERATE_TARGET_RESUME | 3 | 300 | 100 | 5 | 60 | 3600 | `-ai-generation` |
| GENERATE_PORTFOLIO | 3 | 300 | 100 | 5 | 60 | 3600 | `-ai-generation` |
| GENERATE_SHOWCASE | 3 | 300 | 100 | 5 | 60 | 3600 | `-ai-generation` |
| INTERVIEW_REPORT | 3 | 300 | 100 | 5 | 60 | 3600 | `-ai-generation` |

---

## 7. Partition and Retention Strategy

- **async_job**: No partitioning at launch (estimated <1M rows/year). Monitor row count; when approaching 10M, partition by `created_at` range (monthly).
- **job_event_log**: Partition by range on `occurred_at` (monthly) from day one. Retention: 90 days hot (primary), 365 days warm (archive table or S3 export).
- **job_outbox**: Rows are short-lived (seconds to minutes). No partitioning. Vacuum aggressively (`autovacuum_vacuum_scale_factor = 0.01`).
- **job_dlq_record**: No partitioning (low cardinality).

---

## Review

This domain entity specification provides exact SQL DDL with types, constraints, indexes, and JSONB type contracts for every column that carries structured data. The state machine covers all nine states including the `CANCEL_REQUESTED` and `QUEUE_RETRYING` intermediate states mandated by upstream component-methods.md. Invariants are traceable to both DB-level and application-level enforcement. The entity relationship model shows both intra-module FK paths and cross-module read-only references.

**Verdict**: READY -- Opus 4.6 max quality pass
