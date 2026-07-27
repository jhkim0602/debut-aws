# Business Rules — interview-runtime

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` (UoW-10) |
| Requirements | `inception/requirements-analysis/requirements.md` (FR-INT, NFR-SEC, NFR-PER, NFR-RES) |
| Components | `inception/application-design/components.md` (U4) |
| Component Methods | `inception/application-design/component-methods.md` (Section 6) |
| Services | `inception/application-design/services.md` (S3) |

---

## Overview

Business rules for the interview-runtime unit govern seven domains: ticket issuance and
validation, WebSocket auth-before-accept protocol, session state machine transitions,
audio pipeline and backpressure, turn processing constraints, session resume/reconnect,
and boundary enforcement against other units. Each rule has a unique identifier, statement,
rationale, enforcement scope, and testable pass/fail criteria.

---

## Ticket Issuance and Validation

### BR-IR-01 — Ticket Audience Binding

**Statement**: A connection ticket must be signed over `(session_id, user_id, audience, nonce, expires_at, protocol_major)`. The audience field must match the expected WebSocket origin/host at upgrade time.

**Rationale**: Prevents ticket theft via cross-origin replay. A ticket issued for `wss://api.example.com` cannot be used against `wss://attacker.com`.

**Scope**: TicketService (issuance), WebSocketUpgradeHandler (validation).

**Pass criterion**: Ticket with audience `wss://api.debut.kr` accepted when upgrade request Host matches `api.debut.kr`.

**Fail criterion**: Ticket with audience `wss://api.debut.kr` rejected with HTTP 403 when upgrade request Host is `evil.example.com`.

---

### BR-IR-02 — Ticket Single-Use Enforcement

**Statement**: A ticket may be redeemed exactly once. The redeem operation is atomic: `UPDATE interview_tickets SET redeemed = TRUE, redeemed_at = now() WHERE ticket_id = $1 AND redeemed = FALSE` must affect exactly 1 row.

**Rationale**: Prevents connection multiplexing from a single ticket. Forces the client to acquire a new ticket for each connection attempt.

**Scope**: WebSocketUpgradeHandler.

**Pass criterion**: First upgrade with valid ticket_id succeeds, `redeemed_at` is set.

**Fail criterion**: Second concurrent upgrade with same ticket_id returns HTTP 401, connection is not established.

---

### BR-IR-03 — Ticket Expiry Window

**Statement**: Tickets expire exactly 120 seconds after issuance. An upgrade attempt with `now() > ticket.expires_at` must be rejected with HTTP 401.

**Rationale**: Limits the window in which a stolen ticket can be used. 120s provides sufficient time for normal client flow (page load, WebSocket creation) while limiting exposure.

**Scope**: WebSocketUpgradeHandler.

**Pass criterion**: Upgrade at issuance + 119s succeeds.

**Fail criterion**: Upgrade at issuance + 121s is rejected with HTTP 401 and body `{"code": "AUTH_TICKET_EXPIRED"}`.

---

### BR-IR-04 — Ticket Nonce Replay Prevention

**Statement**: Each ticket nonce is recorded in `interview_nonce_log` upon redemption. An upgrade attempt with a nonce already present in the log must be rejected, even if the ticket row is somehow not marked redeemed (defense in depth).

**Rationale**: Belt-and-suspenders defense against replay attacks that might bypass the single-use check through race conditions or DB inconsistency.

**Scope**: WebSocketUpgradeHandler, NonceLogRepository.

**Pass criterion**: Unique nonce passes validation and is recorded.

**Fail criterion**: Previously consumed nonce triggers INSERT conflict, upgrade rejected with HTTP 401.

---

### BR-IR-05 — Ticket Owner Verification

**Statement**: The `ticket.user_id` must equal the `sub` claim from the Cognito access token presented in the HTTP Authorization header of the ticket issuance request. The ticket issuance endpoint must not accept `x-user-id` headers or any other user identity source.

**Rationale**: Per upstream mandate (`component-methods.md` Section 6): "`x-user-id` 불신". Identity comes exclusively from the verified JWT.

**Scope**: TicketIssuanceEndpoint, JwtVerifier.

**Pass criterion**: `POST /api/v1/interviews/tickets` with valid JWT whose `sub` = user_id creates ticket with matching user_id.

**Fail criterion**: Request with mismatched JWT `sub` vs. session.user_id returns 403 `ACCESS_RESOURCE_FORBIDDEN`.

---

## WebSocket Auth-Before-Accept Protocol

### BR-IR-06 — Upgrade-Phase-Only Authentication

**Statement**: Ticket signature, audience, expiry, nonce, and session ownership must ALL be validated during the HTTP upgrade phase (before sending 101 Switching Protocols). A failed validation returns an HTTP error response (401 or 403); no WebSocket frame is ever sent to an unauthenticated client.

**Rationale**: Per `component-methods.md` Section 6.1: "실패는 HTTP 401/403으로 끝나며 application frame을 보내지 않는다."

**Scope**: WebSocketUpgradeHandler (FastAPI WebSocket dependency).

**Pass criterion**: Valid ticket + matching JWT + live session produces 101 upgrade.

**Fail criterion**: Invalid ticket produces HTTP 401 response body (not a WebSocket close frame).

---

### BR-IR-07 — Session Init Within 5 Seconds

**Statement**: After successful upgrade (101), the client must send a `session.init` message within 5 seconds. If no valid `session.init` is received within this window, the server closes the WebSocket with code 4003 (`PROTOCOL_INIT_TIMEOUT`).

**Rationale**: Prevents resource exhaustion from connections that upgrade but never initialize (slowloris variant for WebSocket).

**Scope**: WebSocketSessionHandler.

**Pass criterion**: `session.init` at upgrade + 4s is accepted.

**Fail criterion**: No message within 5s triggers close code 4003.

---

### BR-IR-08 — Session Lease Acquisition (Single Active Connection)

**Statement**: Upon successful `session.init`, the server acquires a session lease via CAS: `UPDATE interview_sessions SET lease_token = $new, lease_expires_at = now() + 30s, connection_id = $connId, version = version + 1 WHERE session_id = $sid AND (lease_token IS NULL OR lease_expires_at < now()) AND version = $expected`. If the CAS fails, the connection is closed with code 4004 (`SESSION_IN_USE`).

**Rationale**: Guarantees at most one active connection per session. The 30s lease allows heartbeat renewal; if a connection dies without cleanup, the lease naturally expires.

**Scope**: SessionLeaseManager.

**Pass criterion**: First connection acquires lease; version incremented.

**Fail criterion**: Second connection to same session (before lease expires) receives 4004 close.

---

### BR-IR-09 — Heartbeat and Lease Renewal

**Statement**: Client must send a heartbeat message at least every 15 seconds. Each heartbeat extends `lease_expires_at` by 30 seconds. Three consecutive missed heartbeats (45s without heartbeat) triggers server-side disconnect.

**Rationale**: Detects dead connections that the TCP stack has not yet reported. The 30s lease window ensures that a disconnected client's session becomes reclaimable within a bounded time.

**Scope**: WebSocketSessionHandler, SessionLeaseManager.

**Pass criterion**: Regular heartbeats keep lease_expires_at ahead of current time.

**Fail criterion**: 45s without heartbeat triggers server close code 4005 (`HEARTBEAT_TIMEOUT`), lease released.

---

## Session State Machine

### BR-IR-10 — Allowed State Transitions

**Statement**: Session status transitions are restricted to the state machine defined in domain-entities.md. Any attempt to perform a transition not in the allowed set must raise `CONFLICT_INVALID_TRANSITION` and leave the session unchanged.

**Rationale**: The state machine protects against invalid operations (e.g., adding turns to an abandoned session).

**Scope**: InterviewSessionAggregate (domain logic), SessionRepository (CAS write).

**Pass criterion**: ACTIVE -> PAUSED on disconnect succeeds.

**Fail criterion**: ABANDONED -> ACTIVE attempted via reconnect returns `CONFLICT_INVALID_TRANSITION`.

---

### BR-IR-11 — Minimum Turn Completion for COMPLETED Status

**Statement**: A session may transition to COMPLETED only if at least one turn has status COMPLETE. If a session with zero completed turns is ended by the user, it transitions to ABANDONED instead.

**Rationale**: An interview with zero completed turns has no meaningful data for report generation. Marking it COMPLETED would trigger a useless report job.

**Scope**: InterviewSessionAggregate.

**Pass criterion**: Session with 3 completed turns transitions to COMPLETED on user end-session.

**Fail criterion**: Session with 0 completed turns (all PENDING/SKIPPED) transitions to ABANDONED on user end-session.

---

### BR-IR-12 — Optimistic Concurrency on Session Writes

**Statement**: Every write to `interview_sessions` must include `AND version = $expected_version` in its WHERE clause. On conflict (0 rows affected), the operation must retry once after re-reading, then fail with `CONFLICT_VERSION_MISMATCH`.

**Rationale**: Prevents lost updates from concurrent operations (e.g., heartbeat renewal racing with turn completion).

**Scope**: SessionRepository.

**Pass criterion**: Concurrent updates: one succeeds, one retries and succeeds on second attempt.

**Fail criterion**: Three-way concurrent race: two succeed (sequentially), third fails with CONFLICT_VERSION_MISMATCH after retry.

---

## Audio Pipeline and Backpressure

### BR-IR-13 — Audio Chunk Size Limit

**Statement**: Each incoming audio chunk must not exceed 1 MiB (1,048,576 bytes). Chunks exceeding this limit are rejected with a `REALTIME_CHUNK_TOO_LARGE` error message and are NOT stored to S3.

**Rationale**: Prevents memory exhaustion on the server from oversized payloads. The 1 MiB limit accommodates ~10s of Opus audio at 128kbps.

**Scope**: AudioFrameHandler.

**Pass criterion**: 900 KiB chunk accepted, stored to S3, acknowledged.

**Fail criterion**: 1.1 MiB chunk rejected immediately, no S3 upload initiated, error sent to client.

---

### BR-IR-14 — Audio Frame Rate Backpressure

**Statement**: The server enforces a maximum inbound frame rate of 10 frames per second per connection. If the client exceeds this rate for 3 consecutive seconds, the server sends `REALTIME_BACKPRESSURE` and drops excess frames (does not store them). The connection is not closed.

**Rationale**: Prevents a misbehaving client from overwhelming the S3 upload pipeline and starving other connections.

**Scope**: AudioFrameHandler, BackpressureController.

**Pass criterion**: 8 frames/second steady state accepted without backpressure signal.

**Fail criterion**: 15 frames/second for 3s triggers REALTIME_BACKPRESSURE; only first 10/s are stored.

---

### BR-IR-15 — Maximum Turn Audio Duration

**Statement**: A single turn's audio collection must not exceed 300 seconds (5 minutes). At 300s elapsed since `turn.started_at`, the server sends `MAX_DURATION_REACHED` and treats the response as committed (triggers transcription pipeline). The connection remains open for the next turn.

**Rationale**: Bounds resource consumption per turn and prevents infinite audio streams from a stuck client.

**Scope**: AudioFrameHandler, TurnStateManager.

**Pass criterion**: User speaking for 290s completes normally after audio.commit.

**Fail criterion**: User speaking past 300s receives MAX_DURATION_REACHED; pipeline starts with collected audio.

---

### BR-IR-16 — Audio Chunk Integrity Verification

**Statement**: Each audio chunk must include a SHA-256 checksum in the frame metadata. The server computes the checksum of the received payload and compares it to the declared checksum. Mismatched chunks are rejected with `REALTIME_CHECKSUM_MISMATCH` and not persisted.

**Rationale**: Detects in-transit corruption. Audio data cannot be re-requested later, so corruption must be caught immediately.

**Scope**: AudioFrameHandler.

**Pass criterion**: Chunk with matching checksum is stored and acknowledged.

**Fail criterion**: Chunk with mismatched checksum is rejected; client should retransmit.

---

## Turn Processing

### BR-IR-17 — Sequential Turn Processing

**Statement**: Turns are processed strictly in session order. `current_turn_index` advances only after the current turn reaches COMPLETE or SKIPPED status. The server must not deliver the next question until the current turn's feedback (TTS) has been sent to the client.

**Rationale**: The interview experience is inherently sequential. Out-of-order evaluation would confuse the user and produce incoherent feedback.

**Scope**: TurnStateManager, InterviewSessionAggregate.

**Pass criterion**: After turn N completes, server sends next_turn_ready with index N+1.

**Fail criterion**: Client sending audio for turn N+1 while turn N is EVALUATING receives `CONFLICT_TURN_NOT_READY`.

---

### BR-IR-18 — STT Low-Confidence Handling

**Statement**: If `transcript_confidence < 0.6`, the turn is marked with `lowConfidenceFlag = true` in the evaluation payload. The turn is NOT abandoned; the LLM receives the transcript with the flag and adjusts scoring accordingly.

**Rationale**: Low-confidence transcripts still contain useful signal. Discarding them would force users to repeat answers unnecessarily.

**Scope**: TranscriptionPipeline, EvaluationPipeline.

**Pass criterion**: Transcript with confidence 0.45 proceeds to evaluation; `lowConfidenceFlag = true` in stored evaluation.

**Fail criterion**: None (there is no fail case for this rule; it specifies behavior, not rejection).

---

### BR-IR-19 — LLM Evaluation Data Minimization

**Statement**: The LLM evaluation prompt must contain ONLY: question_text, transcript, competency label, difficulty, and lowConfidenceFlag. It must NOT contain: full resume text, user name, email, any PII, previous turn transcripts, or audio data.

**Rationale**: Per upstream `component-methods.md` Section 6: "D3는 SQS에 직접 쓰지 않는다" and privacy-by-design. Minimizes data exposure to the LLM.

**Scope**: EvaluationPipeline (prompt construction).

**Pass criterion**: Evaluation prompt template contains only the five allowed fields.

**Fail criterion**: Any PII (name, email) or resume body text appearing in the prompt is a rule violation.

---

### BR-IR-20 — TTS Feedback Length Bounds

**Statement**: The `evaluation.feedback` field used as TTS script must be 100-500 characters. If LLM produces feedback < 100 chars, it is padded with a standard closing phrase. If > 500 chars, it is truncated at the last sentence boundary before 500 chars.

**Rationale**: Controls TTS cost and playback duration. Too short sounds abrupt; too long delays progression to the next turn.

**Scope**: EvaluationPipeline, TtsPipeline.

**Pass criterion**: 250-char feedback passes directly to TTS unchanged.

**Fail criterion**: 600-char feedback is truncated to 480 chars (last sentence boundary before 500).

---

## Session Resume and Reconnect

### BR-IR-21 — Reconnect Window

**Statement**: After disconnect, a session in PAUSED status has a 120-second reconnect window. If the client reconnects (new ticket + new WS upgrade + lease acquisition) within this window, the session resumes. If the window expires, the session transitions to ABANDONED.

**Rationale**: 120s accommodates brief network interruptions without holding server resources indefinitely.

**Scope**: AbandonTimerService, SessionLeaseManager.

**Pass criterion**: Reconnect at disconnect + 100s resumes session successfully.

**Fail criterion**: No reconnect within 120s; session auto-transitions to ABANDONED.

---

### BR-IR-22 — Partial Turn Restart on Resume

**Statement**: If disconnection occurred during a turn in AWAITING_RESPONSE or TRANSCRIBING status, that turn is restarted from QUESTION_DELIVERED on resume. Partially uploaded audio chunks for the interrupted turn are marked for deletion from S3. The client receives `turn_restart` message.

**Rationale**: A partial audio stream cannot be reliably transcribed. It is simpler and more reliable to restart the question than to attempt stitching partial audio.

**Scope**: SessionResumeHandler.

**Pass criterion**: Resume after disconnect during AWAITING_RESPONSE: turn reset to QUESTION_DELIVERED, old chunks deleted, client receives turn_restart.

**Fail criterion**: Resume attempts to continue TRANSCRIBING from partial audio (this would be a bug).

---

### BR-IR-23 — No Resume After Abandon

**Statement**: A session in ABANDONED status cannot be resumed. Any ticket issuance or connection attempt referencing an ABANDONED session must be rejected with `CONFLICT_SESSION_TERMINAL`.

**Rationale**: Terminal states are immutable. Allowing resume of ABANDONED sessions would create inconsistent report generation.

**Scope**: TicketIssuanceEndpoint, WebSocketUpgradeHandler.

**Pass criterion**: Ticket issuance for PAUSED session succeeds.

**Fail criterion**: Ticket issuance for ABANDONED session returns 409 `CONFLICT_SESSION_TERMINAL`.

---

### BR-IR-24 — Resume from LangGraph Checkpoint

**Statement**: On session resume, the LangGraph graph is restored from the checkpoint identified by `session.langgraph_thread_id`. The checkpoint is read-only during resume; a new checkpoint is written only when the resumed session progresses to the next turn.

**Rationale**: LangGraph checkpoints capture high-level session plan state. Restoring from checkpoint ensures the session continues with the correct plan context.

**Scope**: SessionResumeHandler, LangGraphService.

**Pass criterion**: Resumed session has the same plan.questions and current progress as before disconnect.

**Fail criterion**: Resumed session has a different plan (regenerated) than before disconnect.

---

## Boundary Enforcement and Integration

### BR-IR-25 — No Direct SQS Publishing

**Statement**: D3 must NOT publish messages directly to SQS queues. Report job submission must go through D2's `ReportJobSubmissionPort` (private REST API with service principal authentication).

**Rationale**: Per UoW-10 constraints: "report-job은 D2 port로 위임(SQS 직접 발행 금지)." D2 owns the job state machine; D3 is a client.

**Scope**: InterviewCompletionService.

**Pass criterion**: On session completion, D3 calls `POST /internal/v1/jobs/interview-report` on D2.

**Fail criterion**: Any SQS SendMessage call in D3 codebase is a rule violation.

---

### BR-IR-26 — Service Principal for Report Submission

**Statement**: D3 authenticates to D2's report job endpoint using a service principal with scope `submit:interview-report`. The request must include the actor's verified subject (from the session's user_id) and the session reference with completion evidence.

**Rationale**: Per `component-methods.md` Section 4.4: "`submitInterviewReport`는 D3 service principal의 `submit:interview-report` scope, D3가 검증한 actor subject, owned session reference와 completion sequence를 모두 요구한다."

**Scope**: ReportJobSubmissionAdapter.

**Pass criterion**: D3 presents valid service credential + actor subject + session_id + completion sequence; D2 returns JobAccepted.

**Fail criterion**: Missing scope or actor subject returns 403 from D2.

---

### BR-IR-27 — Report Job Idempotency

**Statement**: If `session.report_job_id` is already set when completion is attempted (duplicate event or retry), the report submission is skipped. The existing job_id is returned to the client.

**Rationale**: Prevents duplicate report generation. The check-then-act is safe because report_job_id is only set in the same CAS update that transitions to COMPLETED.

**Scope**: InterviewCompletionService.

**Pass criterion**: First completion sets report_job_id and submits job.

**Fail criterion**: Second completion attempt (retry) returns existing report_job_id without D2 call.

---

### BR-IR-28 — No Direct Database Access to D2 Tables

**Statement**: D3's database role must have zero permissions on tables owned by D2 (platform-api). Cross-service data access is exclusively through HTTP APIs.

**Rationale**: Per services.md architecture: each service owns its tables. Cross-service table access creates hidden coupling and breaks independent deployability.

**Scope**: Infrastructure (IAM/DB role configuration).

**Pass criterion**: D3 database role can SELECT/INSERT/UPDATE/DELETE only on `interview_*` and `langgraph_*` tables.

**Fail criterion**: D3 database role has any permission on `users`, `resumes`, `jobs`, or any D2-owned table.

---

## Security

### BR-IR-29 — Ticket and Query Redaction

**Statement**: Connection tickets, nonces, and signatures must be redacted from all access logs, application logs, and error messages. Log entries must replace ticket values with `[REDACTED]` or a truncated reference (first 8 chars of ticket_id only).

**Rationale**: Per `component-methods.md` Section 6.1: "ticket과 query는 access log에서 redaction한다." Prevents credential leakage through logs.

**Scope**: LoggingMiddleware, AccessLogFormatter.

**Pass criterion**: Access log for upgrade request shows `ticket=[REDACTED]`.

**Fail criterion**: Full ticket value or nonce appears in any log output.

---

### BR-IR-30 — Audio Never in Logs or Checkpoints

**Statement**: Raw audio binary data must NEVER appear in application logs, LangGraph checkpoints, error messages, or database columns other than S3 key references. Audio is stored exclusively in S3 with SSE-S3 encryption.

**Rationale**: Audio may contain sensitive personal information (voice biometrics). Logging or checkpointing audio data would violate data minimization principles.

**Scope**: All D3 components.

**Pass criterion**: LangGraph checkpoint for a turn contains turn_id and status but no audio bytes.

**Fail criterion**: Any base64 or binary audio data appearing in logs or checkpoint JSONB.

---

## Review

All 30 rules trace to upstream artifacts: UoW-10 constraints (BR-IR-25, 28), component-methods.md
Section 6 and 6.1 (BR-IR-01 through 09, 19, 26, 29, 30), services.md S3 section (BR-IR-10 through
24, 27), and cross-cutting requirements NFR-SEC and NFR-PER (BR-IR-13 through 16). Rules cover
authorization/ownership (01-05, 23, 26, 28), data validation (06-07, 13, 16, 20), state machine
transitions (10-12, 17, 21-22), concurrency (02, 04, 08, 12, 27), boundary enforcement (25-26, 28),
and security (29-30).

**Verdict**: READY — Opus 4.6 max quality pass
