# Domain Entities — interview-runtime

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` (UoW-10) |
| Requirements | `inception/requirements-analysis/requirements.md` (FR-INT, NFR-PER, NFR-SEC, NFR-RES) |
| Components | `inception/application-design/components.md` (U4) |
| Component Methods | `inception/application-design/component-methods.md` (Section 6) |
| Services | `inception/application-design/services.md` (S3) |

---

## Overview

The interview-runtime unit (D3) is a FastAPI service deployed on ECS Fargate. It owns the
real-time AI interview lifecycle: HTTP ticket issuance, WebSocket auth-before-accept,
audio-frame/STT/LLM/TTS state machine with backpressure, session and turn checkpoint to
PostgreSQL, and resume from LangGraph checkpoint. LangGraph orchestrates plan generation and
high-level session resume only; the hot audio path uses direct async state machine transitions.

All entities below map to PostgreSQL tables owned exclusively by D3. D3 does not write to
D2 (platform-api) tables. Report job submission flows through D2's `ReportJobSubmissionPort`.

---

## 1. interview_tickets (Table)

Short-lived, single-use authorization tokens issued over authenticated HTTPS before a
WebSocket upgrade is accepted. The ticket carries a cryptographic signature over
(session_id, user_id, audience, nonce, expires_at, protocol_major).

```sql
CREATE TABLE interview_tickets (
    ticket_id       UUID            NOT NULL DEFAULT gen_random_uuid(),
    session_id      UUID            NOT NULL,
    user_id         UUID            NOT NULL,
    nonce           BYTEA           NOT NULL,  -- 32-byte random; replay detection
    audience        VARCHAR(128)    NOT NULL,  -- expected WebSocket origin/host
    protocol_major  SMALLINT        NOT NULL DEFAULT 1,
    signature       BYTEA           NOT NULL,  -- HMAC-SHA256 over canonical payload
    issued_at       TIMESTAMPTZ     NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ     NOT NULL,  -- issued_at + interval '120 seconds'
    redeemed        BOOLEAN         NOT NULL DEFAULT FALSE,
    redeemed_at     TIMESTAMPTZ,
    redeemed_by_connection_id VARCHAR(128),
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT pk_interview_tickets PRIMARY KEY (ticket_id),
    CONSTRAINT fk_ticket_session FOREIGN KEY (session_id)
        REFERENCES interview_sessions(session_id) ON DELETE CASCADE,
    CONSTRAINT ck_ticket_expiry CHECK (expires_at > issued_at),
    CONSTRAINT ck_ticket_nonce_length CHECK (octet_length(nonce) = 32),
    CONSTRAINT ck_ticket_signature_length CHECK (octet_length(signature) = 32)
);

CREATE INDEX idx_tickets_session_id ON interview_tickets (session_id);
CREATE INDEX idx_tickets_user_unredeemed ON interview_tickets (user_id)
    WHERE redeemed = FALSE;
CREATE INDEX idx_tickets_expires_at ON interview_tickets (expires_at)
    WHERE redeemed = FALSE;  -- for TTL cleanup job
CREATE UNIQUE INDEX idx_tickets_nonce_unique ON interview_tickets (nonce);
```

**JSONB contract**: None (no JSONB columns).

**Lifecycle**:
```
ISSUED --> REDEEMED (single transition; terminal)
ISSUED --> EXPIRED  (TTL; no DB transition needed, checked at read time)
```

**Invariants**:
- A ticket expires exactly 120s after issuance; expired tickets are rejected at WS upgrade.
- A ticket is redeemable exactly once; concurrent redeem attempts are serialized by the
  `redeemed = FALSE` condition in the CAS UPDATE.
- Nonce uniqueness prevents replay; the UNIQUE index on nonce guarantees no two tickets
  share a nonce within the retention window.
- Tickets are hard-deleted by a scheduled cleanup (pg_cron) 24 hours after `issued_at`.

---

## 2. interview_sessions (Table — Aggregate Root)

The primary aggregate for an interview practice session. Tracks lifecycle state, the
LangGraph-generated plan, current progress, connection lease, and checkpoint reference.

```sql
CREATE TABLE interview_sessions (
    session_id              UUID            NOT NULL DEFAULT gen_random_uuid(),
    user_id                 UUID            NOT NULL,
    resume_id               UUID            NOT NULL,
    interview_type          VARCHAR(20)     NOT NULL,
    status                  VARCHAR(20)     NOT NULL DEFAULT 'INITIALIZING',
    plan                    JSONB,          -- InterviewPlan contract
    current_turn_index      SMALLINT        NOT NULL DEFAULT 0,
    started_at              TIMESTAMPTZ,
    completed_at            TIMESTAMPTZ,
    abandoned_at            TIMESTAMPTZ,
    last_checkpoint_at      TIMESTAMPTZ,
    connection_id           VARCHAR(128),
    lease_token             UUID,
    lease_expires_at        TIMESTAMPTZ,
    report_job_id           UUID,
    langgraph_thread_id     UUID,           -- LangGraph thread_id for checkpoint recovery
    langgraph_checkpoint_ns VARCHAR(128),   -- LangGraph checkpoint namespace
    version                 BIGINT          NOT NULL DEFAULT 1,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT pk_interview_sessions PRIMARY KEY (session_id),
    CONSTRAINT ck_session_type CHECK (
        interview_type IN ('BEHAVIORAL', 'TECHNICAL', 'CASE', 'MIXED')
    ),
    CONSTRAINT ck_session_status CHECK (
        status IN ('INITIALIZING', 'ACTIVE', 'PAUSED', 'COMPLETED', 'ABANDONED')
    ),
    CONSTRAINT ck_session_turn_index CHECK (current_turn_index >= 0),
    CONSTRAINT ck_session_version CHECK (version > 0)
);

CREATE INDEX idx_sessions_user_active ON interview_sessions (user_id)
    WHERE status IN ('INITIALIZING', 'ACTIVE', 'PAUSED');
CREATE INDEX idx_sessions_status ON interview_sessions (status)
    WHERE status NOT IN ('COMPLETED', 'ABANDONED');
CREATE INDEX idx_sessions_lease_expires ON interview_sessions (lease_expires_at)
    WHERE lease_token IS NOT NULL;
CREATE INDEX idx_sessions_abandoned_cleanup ON interview_sessions (updated_at)
    WHERE status = 'PAUSED';  -- for abandon-timer sweep
```

**JSONB contract for `plan` column** (InterviewPlan):

```typescript
interface InterviewPlan {
  questionCount: number;           // 3..30 inclusive
  questions: PlannedQuestion[];    // length === questionCount
  focusAreas: string[];            // 1..10 items, each max 100 chars
  generatedAt: string;             // ISO 8601
  modelId: string;                 // Bedrock model ID used for generation
  promptVersion: string;           // versioned prompt template identifier
}

interface PlannedQuestion {
  questionIndex: number;           // 0-based, matches turn index
  questionId: string;              // UUID, stable reference for checkpoint
  questionText: string;            // 10..2000 chars
  competency: string;              // max 100 chars
  followUpHints: string[];         // 0..5 items; not shown to user
  expectedDurationSeconds: number; // 30..600
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
}
```

**Lifecycle state machine**:

```
                         +---> COMPLETED (terminal)
                         |
INITIALIZING ---> ACTIVE ---+---> PAUSED --+---> ACTIVE (resume)
                         |                 |
                         +---> ABANDONED   +---> ABANDONED (terminal)
                               (terminal)        (terminal)
```

Valid transitions:
| From | To | Trigger |
|---|---|---|
| INITIALIZING | ACTIVE | LangGraph plan generated, first turn ready |
| ACTIVE | PAUSED | Client disconnects gracefully or abnormally |
| ACTIVE | COMPLETED | All turns complete OR user ends session (min 1 completed turn) |
| ACTIVE | ABANDONED | User cancels OR reconnect window expires |
| PAUSED | ACTIVE | Client reconnects within 120s window |
| PAUSED | ABANDONED | Reconnect window (120s) expires without reconnect |

**Invariants**:
- At most one active WebSocket connection per session, enforced by lease_token CAS.
- `current_turn_index` must not exceed `plan->'questionCount'` unless user requests extras.
- COMPLETED and ABANDONED are terminal; no further state transitions permitted.
- `version` is incremented on every write (optimistic concurrency control).
- A session may only transition to COMPLETED with at least one turn in COMPLETE status.
- `langgraph_thread_id` is set once during INITIALIZING and never changes.

---

## 3. interview_turns (Table)

One row per question-response cycle within a session. Child entity of interview_sessions.

```sql
CREATE TABLE interview_turns (
    turn_id                 UUID            NOT NULL DEFAULT gen_random_uuid(),
    session_id              UUID            NOT NULL,
    turn_index              SMALLINT        NOT NULL,
    status                  VARCHAR(24)     NOT NULL DEFAULT 'PENDING',
    question_id             UUID            NOT NULL,   -- references plan.questions[].questionId
    question_text           TEXT            NOT NULL,
    competency              VARCHAR(100)    NOT NULL,
    difficulty              VARCHAR(10)     NOT NULL DEFAULT 'MEDIUM',
    transcript              TEXT,
    transcript_confidence   REAL,           -- 0.0..1.0
    transcript_language     VARCHAR(10),    -- BCP-47 tag (e.g. 'ko-KR')
    evaluation              JSONB,          -- LlmEvaluation contract
    tts_feedback_s3_key     VARCHAR(512),
    tts_duration_ms         INTEGER,
    audio_chunk_count       SMALLINT        NOT NULL DEFAULT 0,
    total_audio_bytes       BIGINT          NOT NULL DEFAULT 0,
    total_audio_duration_ms INTEGER         NOT NULL DEFAULT 0,
    started_at              TIMESTAMPTZ,
    response_ended_at       TIMESTAMPTZ,
    transcript_completed_at TIMESTAMPTZ,
    evaluation_completed_at TIMESTAMPTZ,
    completed_at            TIMESTAMPTZ,
    skipped_at              TIMESTAMPTZ,
    created_at              TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT pk_interview_turns PRIMARY KEY (turn_id),
    CONSTRAINT fk_turn_session FOREIGN KEY (session_id)
        REFERENCES interview_sessions(session_id) ON DELETE CASCADE,
    CONSTRAINT uq_turn_session_index UNIQUE (session_id, turn_index),
    CONSTRAINT ck_turn_status CHECK (
        status IN ('PENDING', 'QUESTION_DELIVERED', 'AWAITING_RESPONSE',
                   'TRANSCRIBING', 'EVALUATING', 'TTS_GENERATING',
                   'COMPLETE', 'SKIPPED', 'FAILED')
    ),
    CONSTRAINT ck_turn_index CHECK (turn_index >= 0 AND turn_index < 30),
    CONSTRAINT ck_turn_confidence CHECK (
        transcript_confidence IS NULL OR
        (transcript_confidence >= 0.0 AND transcript_confidence <= 1.0)
    ),
    CONSTRAINT ck_turn_difficulty CHECK (difficulty IN ('EASY', 'MEDIUM', 'HARD'))
);

CREATE INDEX idx_turns_session_id ON interview_turns (session_id);
CREATE INDEX idx_turns_session_status ON interview_turns (session_id, status)
    WHERE status NOT IN ('COMPLETE', 'SKIPPED', 'FAILED');
```

**JSONB contract for `evaluation` column** (LlmEvaluation):

```typescript
interface LlmEvaluation {
  overallScore: number;            // 0..10 inclusive, integer
  strengths: string[];             // 1..3 items, each max 500 chars
  improvements: string[];          // 1..3 items, each max 500 chars
  competencyScores: Record<string, number>; // key: competency label, value: 0..10
  feedback: string;                // 100..500 chars; used as TTS script
  followUpQuestion: string | null; // optional; max 2000 chars
  modelId: string;                 // Bedrock model ID
  promptVersion: string;           // versioned prompt identifier
  inputHash: string;               // SHA-256 of (questionText + transcript + competency)
  latencyMs: number;               // inference latency
  usage: {
    inputTokens: number;
    outputTokens: number;
  };
  evaluatedAt: string;             // ISO 8601
  lowConfidenceFlag: boolean;      // true if transcript_confidence < 0.6
}
```

**Lifecycle state machine**:

```
PENDING --> QUESTION_DELIVERED --> AWAITING_RESPONSE --> TRANSCRIBING
    |                                                       |
    +--> SKIPPED (user skips)                               v
                                                       EVALUATING
                                                           |
                                                           v
                                                    TTS_GENERATING
                                                           |
                                                           v
                                                       COMPLETE
                                                           
Any non-terminal --> FAILED (unrecoverable pipeline error)
```

Valid transitions:
| From | To | Trigger |
|---|---|---|
| PENDING | QUESTION_DELIVERED | Question sent to client |
| PENDING | SKIPPED | User requests skip |
| QUESTION_DELIVERED | AWAITING_RESPONSE | Client acknowledges question receipt |
| AWAITING_RESPONSE | TRANSCRIBING | Client sends audio.commit |
| AWAITING_RESPONSE | PENDING | Session paused/resumed; turn restarted |
| TRANSCRIBING | EVALUATING | STT produces final transcript |
| EVALUATING | TTS_GENERATING | LLM evaluation complete |
| TTS_GENERATING | COMPLETE | TTS audio delivered to client |
| Any non-terminal | FAILED | Unrecoverable pipeline error |

**Invariants**:
- (session_id, turn_index) is unique; no duplicate turn positions.
- turn_index is strictly sequential within a session (0, 1, 2, ...).
- A turn in COMPLETE or SKIPPED status is immutable; no further updates allowed.
- `evaluation` is set exactly once during the EVALUATING -> TTS_GENERATING transition.
- `transcript` is set exactly once during the TRANSCRIBING -> EVALUATING transition.

---

## 4. interview_audio_chunks (Table)

References to individual audio chunks stored in S3. Audio binary data is NEVER stored in
the database. Each row is an S3 pointer with metadata for ordering and integrity.

```sql
CREATE TABLE interview_audio_chunks (
    chunk_id            UUID            NOT NULL DEFAULT gen_random_uuid(),
    turn_id             UUID            NOT NULL,
    session_id          UUID            NOT NULL,
    sequence_number     SMALLINT        NOT NULL,
    s3_bucket           VARCHAR(128)    NOT NULL,
    s3_key              VARCHAR(512)    NOT NULL,
    content_type        VARCHAR(64)     NOT NULL DEFAULT 'audio/webm;codecs=opus',
    byte_size           INTEGER         NOT NULL,
    duration_ms         INTEGER         NOT NULL,
    sample_rate_hz      INTEGER         NOT NULL DEFAULT 48000,
    channels            SMALLINT        NOT NULL DEFAULT 1,
    checksum_sha256     VARCHAR(64)     NOT NULL,
    uploaded_at         TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT pk_audio_chunks PRIMARY KEY (chunk_id),
    CONSTRAINT fk_chunk_turn FOREIGN KEY (turn_id)
        REFERENCES interview_turns(turn_id) ON DELETE CASCADE,
    CONSTRAINT fk_chunk_session FOREIGN KEY (session_id)
        REFERENCES interview_sessions(session_id) ON DELETE CASCADE,
    CONSTRAINT uq_chunk_turn_sequence UNIQUE (turn_id, sequence_number),
    CONSTRAINT ck_chunk_byte_size CHECK (byte_size > 0 AND byte_size <= 1048576),
    CONSTRAINT ck_chunk_duration CHECK (duration_ms > 0 AND duration_ms <= 30000),
    CONSTRAINT ck_chunk_sequence CHECK (sequence_number >= 0 AND sequence_number < 1000),
    CONSTRAINT ck_chunk_sample_rate CHECK (sample_rate_hz IN (16000, 24000, 44100, 48000)),
    CONSTRAINT ck_chunk_channels CHECK (channels IN (1, 2))
);

CREATE INDEX idx_chunks_turn_id ON interview_audio_chunks (turn_id);
CREATE INDEX idx_chunks_session_id ON interview_audio_chunks (session_id);
```

**S3 key pattern**: `interviews/{session_id}/turns/{turn_id}/{chunk_id}.webm`

**Invariants**:
- Chunk byte_size must not exceed 1 MiB (1,048,576 bytes).
- Sequence numbers are monotonically increasing within a turn (no gaps during active collection;
  gaps may exist after partial-turn discard on reconnect).
- S3 key is deterministic from IDs; no external key generation needed.
- Audio is encrypted at rest (SSE-S3 AES-256, enforced by bucket policy).

---

## 5. interview_nonce_log (Table)

Prevents ticket nonce replay. Stores consumed nonces for the ticket retention window.
Separate table to allow efficient bloom-filter or partition-based cleanup.

```sql
CREATE TABLE interview_nonce_log (
    nonce               BYTEA           NOT NULL,
    consumed_at         TIMESTAMPTZ     NOT NULL DEFAULT now(),
    ticket_id           UUID            NOT NULL,
    session_id          UUID            NOT NULL,

    CONSTRAINT pk_nonce_log PRIMARY KEY (nonce),
    CONSTRAINT ck_nonce_length CHECK (octet_length(nonce) = 32)
) PARTITION BY RANGE (consumed_at);

-- Partitions rotated daily; old partitions dropped after 48h
CREATE TABLE interview_nonce_log_current PARTITION OF interview_nonce_log
    FOR VALUES FROM (CURRENT_DATE) TO (CURRENT_DATE + INTERVAL '1 day');
```

**Partition strategy**: Range-partitioned by `consumed_at` with daily granularity. Partitions
older than 48 hours are dropped (tickets max lifetime is 24h, so 48h provides safety margin).
pg_cron handles partition creation and old partition drop.

**Invariants**:
- A nonce appearing in this table means the corresponding ticket has been consumed.
- INSERT fails with unique violation if nonce already exists (replay detection).

---

## 6. interview_connection_events (Table)

Audit log for WebSocket connection lifecycle events. Write-only append table for
observability and debugging. Not read on the hot path.

```sql
CREATE TABLE interview_connection_events (
    event_id            UUID            NOT NULL DEFAULT gen_random_uuid(),
    session_id          UUID            NOT NULL,
    connection_id       VARCHAR(128)    NOT NULL,
    event_type          VARCHAR(32)     NOT NULL,
    event_data          JSONB,
    correlation_id      VARCHAR(64)     NOT NULL,
    occurred_at         TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT pk_connection_events PRIMARY KEY (event_id),
    CONSTRAINT ck_event_type CHECK (
        event_type IN (
            'UPGRADE_ATTEMPT', 'UPGRADE_REJECTED', 'AUTH_SUCCESS', 'AUTH_FAILED',
            'LEASE_ACQUIRED', 'LEASE_REJECTED', 'LEASE_EXPIRED', 'LEASE_RELEASED',
            'SESSION_INIT', 'HEARTBEAT_TIMEOUT', 'CLIENT_DISCONNECT',
            'SERVER_DISCONNECT', 'RESUME_ATTEMPT', 'RESUME_SUCCESS', 'RESUME_FAILED',
            'BACKPRESSURE_TRIGGERED', 'DRAIN_STARTED'
        )
    )
) PARTITION BY RANGE (occurred_at);

CREATE INDEX idx_conn_events_session ON interview_connection_events (session_id, occurred_at);
CREATE INDEX idx_conn_events_connection ON interview_connection_events (connection_id);
```

**Partition strategy**: Range-partitioned by `occurred_at` with weekly granularity.
Partitions older than 90 days are dropped. Write-only; never queried on the hot path.

---

## 7. langgraph_checkpoints (Managed by LangGraph)

LangGraph's built-in PostgreSQL checkpoint saver manages this table. D3 does not write to
it directly; it uses LangGraph's `AsyncPostgresSaver` with the D3-owned database connection.

```sql
-- Schema managed by langgraph[postgres] library. Approximate structure:
CREATE TABLE langgraph_checkpoints (
    thread_id       UUID            NOT NULL,
    checkpoint_ns   VARCHAR(128)    NOT NULL DEFAULT '',
    checkpoint_id   UUID            NOT NULL,
    parent_id       UUID,
    checkpoint      JSONB           NOT NULL,
    metadata        JSONB,
    created_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),

    CONSTRAINT pk_lg_checkpoints PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);

CREATE INDEX idx_lg_checkpoints_thread ON langgraph_checkpoints (thread_id, created_at DESC);
```

**Relationship to interview_sessions**: `interview_sessions.langgraph_thread_id` references
the `thread_id` in this table. One session has exactly one LangGraph thread.

**Invariants**:
- LangGraph writes checkpoints at plan generation and at the start of each turn.
- Checkpoint data may contain the plan state and turn progress but NEVER contains raw audio.
- D3 application code reads checkpoints only through LangGraph's resumption API.

---

## Entity Relationship Diagram (Text)

```
interview_sessions (1) ----< (N) interview_turns
interview_sessions (1) ----< (N) interview_tickets
interview_sessions (1) ----< (N) interview_connection_events
interview_sessions (1) ----> (1) langgraph_checkpoints (via langgraph_thread_id)
interview_turns    (1) ----< (N) interview_audio_chunks
interview_tickets  (1) ----> (0..1) interview_nonce_log (via nonce)
```

Cardinalities:
- One session has 3..30 turns (bounded by plan.questionCount).
- One session has 1..N tickets over its lifetime (reconnects require new tickets).
- One turn has 0..999 audio chunks (bounded by max duration / min chunk duration).
- One session has 1..N connection events (audit trail).
- One session maps to exactly one LangGraph thread.

---

## Cross-Entity Invariants

1. **Session-Turn Consistency**: `interview_sessions.current_turn_index` must equal the
   count of turns in (COMPLETE | SKIPPED) status, unless a turn is actively in-progress.

2. **Lease Exclusivity**: At any moment, at most one connection_id holds a valid
   (non-expired) lease_token for a given session. Enforced by CAS on version + lease check.

3. **Audio Completeness**: A turn in TRANSCRIBING or later status must have
   `audio_chunk_count > 0`. A turn in PENDING/QUESTION_DELIVERED/AWAITING_RESPONSE must
   have either zero chunks or chunks from a previous attempt (to be discarded on restart).

4. **Checkpoint Freshness**: `interview_sessions.last_checkpoint_at` must be updated whenever
   the LangGraph checkpoint is written. Stale checkpoint (>30s behind current turn activity)
   triggers a forced checkpoint write.

5. **Report Idempotency**: `interview_sessions.report_job_id` is set exactly once during
   the ACTIVE -> COMPLETED transition. If already set, report submission is skipped.

6. **Nonce Uniqueness**: Every ticket nonce is globally unique within the nonce_log
   retention window (48h). Collision probability with 32-byte random is negligible but
   the UNIQUE constraint provides a hard guarantee.

7. **Terminal State Immutability**: Sessions in COMPLETED or ABANDONED status and turns
   in COMPLETE, SKIPPED, or FAILED status must not have their state-bearing columns modified.

---

## Index Strategy Summary

| Table | Hot-path queries | Index |
|---|---|---|
| interview_sessions | Find active session for user | idx_sessions_user_active |
| interview_sessions | Lease conflict detection | idx_sessions_lease_expires |
| interview_sessions | Abandon timer sweep | idx_sessions_abandoned_cleanup |
| interview_tickets | Validate unredeemed ticket | pk + idx_tickets_nonce_unique |
| interview_tickets | Cleanup expired tickets | idx_tickets_expires_at |
| interview_turns | Load all turns for session | idx_turns_session_id |
| interview_turns | Find active turn | idx_turns_session_status |
| interview_audio_chunks | Load chunks in order | uq_chunk_turn_sequence |
| interview_nonce_log | Replay detection | pk (nonce) |
| interview_connection_events | Debug session history | idx_conn_events_session |

---

## Data Retention & Cleanup

| Entity | Retention | Mechanism |
|---|---|---|
| interview_tickets | 24h after issued_at | pg_cron DELETE WHERE issued_at < now() - 24h |
| interview_nonce_log | 48h (partition drop) | pg_cron DROP old partitions |
| interview_audio_chunks (S3) | 30 days | S3 lifecycle rule on prefix `interviews/` |
| interview_audio_chunks (DB rows) | Indefinite | Retained for transcript provenance |
| interview_connection_events | 90 days (partition drop) | pg_cron DROP old partitions |
| interview_sessions | Indefinite | Required for report/history access |
| interview_turns | Indefinite | Required for report/history access |
| langgraph_checkpoints | 7 days after session terminal | pg_cron DELETE by thread_id join |

---

## Review

All entities map directly to the upstream component-methods.md Section 6 (U4 `interview-runtime`)
and services.md Section 6 (S3 `interview-runtime`). The PostgreSQL-first approach aligns with
the services.md requirement for "confirmed turn checkpoint" and "D3 ECS" deployment model.
LangGraph checkpoint integration uses the library's native PostgreSQL saver rather than a
custom implementation. The ticket/nonce/lease design satisfies the auth-before-accept protocol
described in component-methods.md Section 6.1. All JSONB contracts are explicitly typed with
TypeScript interfaces matching the upstream `InterviewModelPort` and evaluation contracts.

**Verdict**: READY — Opus 4.6 max quality pass
