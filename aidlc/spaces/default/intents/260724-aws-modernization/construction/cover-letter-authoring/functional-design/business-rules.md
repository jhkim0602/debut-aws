# Business Rules — cover-letter-authoring

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` SS UoW-05 (cover-letter aggregate, question progress/complete, career-ai stream adapter, no auto-save before confirm, `user_cover_letters` single canonical write)
- Consumes: `inception/application-design/components.md` SS U2 `cover-letter-authoring`, SS 5.1
- Consumes: `inception/application-design/component-methods.md` SS 4.2 CoverLetterApplication, SS 4.3 CareerAiApplication (stream contract, GeneratedDraft, AiDraftReference, CareerAiStreamEvent)
- Consumes: `inception/requirements-analysis/requirements.md` SS FR-CAR, SS US-03
- Consumes: `inception/application-design/services.md` SS S2 platform-api
- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` (tables, invariants, state machines)

---

## Business Rules

### BR-CL-01 — Single Canonical Write Surface

**Statement**: All cover-letter data writes must pass through `user_cover_letters` and `cover_letter_questions` tables via the `CoverLetterService`. No legacy JSON column, no duplicate write surface, no trigger, no external migration job, and no other module may write cover-letter aggregate content.

**Rationale**: Eliminates data duplication and inconsistency that existed in the legacy system where the same document was written to both a JSON column and a normalized table.

**Scope**: `CoverLetterService` (enforces); all other D2 modules (must respect).

| Criterion | Pass | Fail |
|-----------|------|------|
| Every cover-letter write routes through `CoverLetterService` methods | Correct | Direct repository call from another module |
| No SQL trigger writes cover letter data to any other table | Correct | Trigger-based replication exists |
| Legacy JSON column is not present in schema | Correct | Legacy column remains |
| Integration tests confirm no write path outside `CoverLetterService` | Tests green | Undiscovered write path |

---

### BR-CL-02 — No Auto-Save of AI Drafts Before User Confirmation

**Statement**: The AI coaching stream must never write generated content to `cover_letter_questions.user_content`. The stream's `final` event persists the draft exclusively to `cover_letter_ai_drafts`. Only the user's explicit `applyGeneratedDraft` command transfers content to the canonical question. No background process, SSE event handler, stream completion callback, or scheduled job may bridge this gap.

**Rationale**: Users must retain full control over their cover letter content. AI-generated text is a suggestion, not an authoritative write. Premature persistence could overwrite user edits or produce content the user has not reviewed.

**Scope**: `CoverLetterService.applyGeneratedDraft` (sole bridge); `CareerAiAdapter.streamCoverLetterCoach` (write to drafts table only).

| Criterion | Pass | Fail |
|-----------|------|------|
| `final` SSE event stores draft to `cover_letter_ai_drafts` only | Draft row created; `user_content` unchanged | Direct write to `user_content` on stream completion |
| `applyGeneratedDraft` is the sole command that copies draft content to `user_content` | Explicit user command required | Any other path writes draft content to canonical |
| No background worker or cron references `cover_letter_ai_drafts` for auto-apply | Purge job only deletes expired rows | Worker applies expired or active drafts |
| `saveQuestionProgress` and `applyGeneratedDraft` are the only two commands writing `user_content` | Exactly two paths exist | Additional undocumented write path |

---

### BR-CL-03 — Owner Verification on Every Mutation and Read

**Statement**: Every command and query method must verify that `RequestContext.principal.subject` matches the `owner_id` of the target cover letter. For question-level operations, the question's `cover_letter_id` must reference a cover letter owned by the principal. Ownership mismatch and not-found must return the same HTTP status (404) to prevent enumeration.

**Rationale**: Multi-tenant isolation; prevent any user from reading, modifying, or deleting another user's cover letter data.

**Scope**: `CoverLetterService` (all public methods); `CoverLetterController` (parameter binding).

| Criterion | Pass | Fail |
|-----------|------|------|
| `owner_id == principal.subject` for the target cover letter | Operation proceeds | `VALIDATION_NOT_FOUND` returned (masks ownership) |
| Cover letter does not exist | `VALIDATION_NOT_FOUND` | Different error revealing existence |
| Question belongs to another user's cover letter | `VALIDATION_NOT_FOUND` | Leaks that question exists under another user |
| Query methods filter by `owner_id` in the WHERE clause | Only own data returned | Data from other owners visible |

---

### BR-CL-04 — Active Cover Letter Uniqueness

**Statement**: At most one cover letter per user may have `active = true` at any point in time. The `setActive` command must atomically deactivate any currently-active cover letter and activate the target, using a single database transaction backed by the partial unique index. `setActive` on an already-active cover letter is idempotent (returns existing document, no revision increment). `setActive` on an ARCHIVED cover letter is rejected.

**Rationale**: The "active" cover letter is used as the default document in external integrations (job application flows). Multiple active documents would create ambiguity.

**Scope**: `CoverLetterService.setActive`; partial unique index `idx_ucl_owner_active`.

| Criterion | Pass | Fail |
|-----------|------|------|
| After `setActive`, exactly 0 or 1 cover letters have `active = true` for the user | Invariant satisfied | >1 active (constraint violation or race) |
| `setActive` on already-active cover letter | No-op; same revision returned | Spurious revision increment |
| `setActive` on ARCHIVED cover letter | `CONFLICT_STATE_TRANSITION` error | ARCHIVED letter made active |
| Concurrent `setActive` for different cover letters by same user | Exactly one active after both complete | Both active (partial unique index prevents this) |
| User has no active cover letter (all deactivated/archived) | Valid state; `active = false` for all | System forces one to be active |

---

### BR-CL-05 — Question Stage Transition Validation

**Statement**: Question stages follow a defined state machine. The server validates every transition; clients cannot set arbitrary stage values. Invalid transitions are rejected with `CONFLICT_STATE_TRANSITION`. Same-stage writes are permitted (idempotent content update) except for CONFIRMED which is a no-op return.

**Rationale**: The stage machine represents a coaching workflow (direction -> draft -> refine -> confirm). Enforcing transitions server-side prevents UI bugs from corrupting question state.

**Scope**: `CoverLetterService.saveQuestionProgress` (validates); state machine defined in domain-entities.md SS 2.2.

| From | Allowed To | Notes |
|------|-----------|-------|
| DIRECTION | DIRECTION (same), DRAFT, REFINE | User may skip to REFINE if writing directly |
| DRAFT | DRAFT (same), REFINE | After direction notes or AI coaching started |
| REFINE | REFINE (same), CONFIRMED | User confirms finalized content |
| CONFIRMED | REFINE | User re-opens; clears `confirmed_at` |

| Criterion | Pass | Fail |
|-----------|------|------|
| Valid forward transition accepted | Stage updated | Rejection of valid transition |
| Invalid backward transition rejected | `CONFLICT_STATE_TRANSITION` | e.g., REFINE -> DIRECTION succeeds |
| `stage = CONFIRMED` with empty `userContent` | `VALIDATION_BODY_INVALID` | Empty content confirmed |
| `stage = CONFIRMED` with whitespace-only `userContent` | `VALIDATION_BODY_INVALID` | Whitespace passes as content |
| Client sends unknown stage value | DTO validation rejects before service | Unknown stage persisted |

---

### BR-CL-06 — Complete Requires All Questions Confirmed and Minimum Count

**Statement**: The `complete` command transitions a cover letter to `COMPLETE` status only when (a) the cover letter has at least 1 question and (b) every question has `stage = CONFIRMED`. This is checked atomically in the command transaction. `complete` on an already-COMPLETE cover letter is idempotent.

**Rationale**: A "complete" cover letter represents a fully authored document ready for use. Allowing completion with unconfirmed questions would produce an incomplete deliverable.

**Scope**: `CoverLetterService.complete`.

| Criterion | Pass | Fail |
|-----------|------|------|
| All questions `CONFIRMED`, count >= 1 | Status transitions to COMPLETE | Incomplete letter marked COMPLETE |
| Zero questions present | `CONFLICT_COVER_LETTER_INCOMPLETE` | Empty cover letter completed |
| 3 of 5 questions CONFIRMED | `CONFLICT_COVER_LETTER_INCOMPLETE` with detail (2 remaining) | Partial completion allowed |
| `complete` on already-COMPLETE cover letter | Idempotent; returns existing document | Error on valid retry |
| `complete` on ARCHIVED cover letter | `CONFLICT_STATE_TRANSITION` | Archived letter completed |
| Concurrent question confirmation and complete | Transaction serializes correctly | Race produces COMPLETE with unconfirmed question |

---

### BR-CL-07 — AI Draft Apply: Revision Compare-and-Set

**Statement**: When applying an AI draft via `applyGeneratedDraft`, the `baseRevision` in the `AiDraftReference` must exactly match the current `user_cover_letters.revision`. If the cover letter has been modified since the draft was generated (revision advanced), the draft is stale and apply is rejected. The WHERE clause includes `revision = $baseRevision` to atomically enforce this.

**Rationale**: Prevents lost updates. If a user edits a question in one tab while an AI draft from another tab is applied, the draft was generated against stale context and may produce inappropriate content.

**Scope**: `CoverLetterService.applyGeneratedDraft`.

| Criterion | Pass | Fail |
|-----------|------|------|
| `baseRevision == current revision` | Apply proceeds; revision incremented | Apply succeeds on stale revision |
| `baseRevision < current revision` (stale) | `CONFLICT_VERSION_MISMATCH` with both revisions in detail | Silent overwrite of newer content |
| `baseRevision > current revision` (impossible unless bug) | `INTERNAL_UNEXPECTED` logged and returned | Silently accepted |
| Draft `expires_at < now()` | `CONFLICT_DRAFT_EXPIRED` (checked before revision) | Expired draft applied |
| Draft `owner_id != principal.subject` | `VALIDATION_NOT_FOUND` (masks ownership) | Cross-user draft applied |
| Two concurrent applies with same `baseRevision` | Exactly one succeeds; other gets `CONFLICT_VERSION_MISMATCH` | Both succeed (lost update) |

---

### BR-CL-08 — Partial Draft Acceptance

**Statement**: The user may accept a subset of question drafts from a generated multi-question coaching session. Only question IDs listed in `acceptedQuestionIds` have their `user_content` updated. Unaccepted question IDs retain their existing content and stage unchanged. Empty `acceptedQuestionIds` is a valid no-op (not an error).

**Rationale**: Users may find some AI suggestions helpful and others not. Forcing all-or-nothing acceptance degrades the user experience and wastes useful partial results.

**Scope**: `CoverLetterService.applyGeneratedDraft`.

| Criterion | Pass | Fail |
|-----------|------|------|
| `acceptedQuestionIds` is a subset of draft's question IDs | Selective apply | Question ID not in draft returns `VALIDATION_BODY_INVALID` |
| Empty `acceptedQuestionIds` | No-op; revision NOT incremented | Error returned or revision incremented for nothing |
| Question ID in `acceptedQuestionIds` not belonging to this cover letter | `VALIDATION_BODY_INVALID` | Cross-cover-letter question updated |
| Accepted question's content updated, unaccepted question's content unchanged | Selective update confirmed | Unaccepted content cleared or overwritten |
| Applied questions move to `REFINE` stage (not CONFIRMED) | Stage = REFINE after apply | Auto-confirmed without user review |

---

### BR-CL-09 — Source Resume and Target Posting Ownership Verification

**Statement**: When linking a source resume or target job posting to a cover letter, the referenced entity must (a) exist and (b) be owned by the same user (`owner_id` matches `principal.subject`). Cross-user references are rejected. Unlinking (setting to null) requires no verification.

**Rationale**: Prevents data leakage where a user could reference another user's resume to gain AI coaching context from their data.

**Scope**: `CoverLetterService.create`, `CoverLetterService.update`, `CoverLetterService.linkTarget`.

| Criterion | Pass | Fail |
|-----------|------|------|
| `source_resume_id` references a resume owned by the principal | Link established | Cross-user resume linked |
| `target_job_posting_id` references a posting owned by the principal | Link established | Cross-user posting linked |
| Referenced resume does not exist | `VALIDATION_NOT_FOUND` | Dangling reference persisted |
| Referenced posting does not exist | `VALIDATION_NOT_FOUND` | Dangling reference persisted |
| Setting `sourceResumeId = null` (unlink) | Cleared; no ownership check needed | Error on unlink |
| Linked resume is later deleted by user | FK SET NULL clears reference automatically | Orphaned reference or error on cover letter read |

---

### BR-CL-10 — AI Coaching Stream: No Retry After First Token

**Statement**: The `streamCoverLetterCoach` SSE stream must not transparently retry the Bedrock ConverseStream call after the first `delta` token has been emitted to the client. If a provider error occurs mid-stream, a versioned `error` event is emitted and the stream terminates. Before the first token, one transparent retry is permitted. The stream must always terminate with either a `final` or `error` event; hanging streams are not acceptable.

**Rationale**: Retrying after content emission would produce duplicate or inconsistent text fragments that the client cannot reconcile. The client must re-request explicitly if it wants another attempt.

**Scope**: `CareerAiAdapter.streamCoverLetterCoach`; SSE transport layer.

| Criterion | Pass | Fail |
|-----------|------|------|
| Error before first token: transparent retry (1 attempt) | Retry is safe; user sees no interruption | Retry fails silently, stream hangs |
| Error after first token: `error` event emitted, stream ends | Client receives error with operation_id | Transparent retry produces duplicate content |
| Stream completes successfully: `final` event emitted | Client receives draft reference | Stream ends without terminal event |
| Bedrock timeout (no response in 30s): error event | Timeout classified as provider error | Stream hangs indefinitely |
| Client disconnects mid-stream | Server detects disconnect, aborts provider call | Provider call continues wasting resources |
| Concurrent streams for same question | Each gets independent operation_id | Streams interfere with each other |

---

### BR-CL-11 — Word Count is Server-Computed Only

**Statement**: The `word_count` field on `cover_letter_questions` is always computed server-side by splitting `user_content` on Unicode whitespace (`/\s+/u`), filtering empty tokens, and counting the remaining tokens. Client-supplied `wordCount` values are stripped by DTO validation (whitelist pattern). The count is recomputed on every write of `user_content` (both `saveQuestionProgress` and `applyGeneratedDraft`).

**Rationale**: Word count must be authoritative for any downstream feature (e.g., character/word limits, completion progress). Client-computed counts may vary by locale, library, or manipulation.

**Scope**: `CoverLetterService` (all methods that write `user_content`); DTO validation layer (strips client-supplied value).

| Criterion | Pass | Fail |
|-----------|------|------|
| Client includes `wordCount` in request body | Field stripped by DTO whitelist; not persisted | Client-supplied count persisted |
| `user_content` written via `saveQuestionProgress` | `word_count` recomputed from content | Stale count from previous content |
| `user_content` written via `applyGeneratedDraft` | `word_count` recomputed from draft content | Count from generation-time not recalculated |
| `user_content` set to null (cleared) | `word_count` set to null | Stale count remains |
| Content with CJK characters (no spaces between words) | Each CJK character cluster counted as word by whitespace split | Incorrect multi-byte handling |
| Empty string `""` user_content | `word_count = 0` | Null or negative |

---

### BR-CL-12 — Draft Expiry Enforcement

**Statement**: Drafts in `cover_letter_ai_drafts` expire 24 hours after creation (`expires_at = created_at + interval '24 hours'`). The `applyGeneratedDraft` command must reject any draft where `expires_at < now()` at the time of execution. The background purge job deletes rows where `expires_at < now() - interval '48 hours'` (48-hour buffer for audit/debugging). Expired but not yet purged drafts are still rejected at apply time.

**Rationale**: AI-generated content becomes stale over time as the user's context (resume, job posting, direction notes) may change. A 24-hour window provides reasonable opportunity to review and accept without allowing indefinitely stale suggestions.

**Scope**: `CoverLetterService.applyGeneratedDraft` (expiry gate); background purge job (cleanup); `cover_letter_ai_drafts.expires_at` column.

| Criterion | Pass | Fail |
|-----------|------|------|
| `expires_at >= now()` at apply time | Apply proceeds | Expired draft applied |
| `expires_at < now()` at apply time | `CONFLICT_DRAFT_EXPIRED` | Expired draft accepted |
| Draft row already purged (not found) | `VALIDATION_NOT_FOUND` | Ambiguous error |
| Purge job runs: rows with `expires_at < now() - 48h` deleted | Rows removed in batches of 1000 | Purge removes non-expired rows or runs unbounded |
| Clock skew between app server and DB | `expires_at` comparison uses DB `now()` in query | App-side time comparison mismatches DB |

---

### BR-CL-13 — Revision Increment on Every Aggregate Mutation

**Statement**: Every command that mutates the `user_cover_letters` row increments `revision` by exactly 1 in the same database transaction. This includes: `create` (starts at 1), `update`, `setActive` (on the activated row), `complete`, `archive`, `restore`, `reopen`, `applyGeneratedDraft`, and `saveQuestionProgress` (which increments parent revision). Read-only operations (list, get) must not increment revision.

**Rationale**: The monotonically-increasing revision enables optimistic concurrency control (CAS) for `applyGeneratedDraft` and provides a change-detection mechanism for clients caching cover letter state.

**Scope**: `CoverLetterService` (all mutating methods); `CoverLetterRepository` (SQL UPDATE statements).

| Criterion | Pass | Fail |
|-----------|------|------|
| Every mutation increments `revision` by 1 | `revision = previous + 1` | Missed increment or increment > 1 |
| `list` and `get` queries | `revision` unchanged | Spurious increment on read |
| `saveQuestionProgress` increments parent cover letter revision | Parent revision +1 | Question updated but parent stale |
| `setActive` idempotent (already active) | No revision change | Spurious increment |
| Concurrent mutations: only one CAS succeeds | Winner: +1; loser: `CONFLICT_VERSION_MISMATCH` | Both succeed (lost update) |
| Transaction rollback: revision not visible | Rolled-back revision never exposed | Phantom revision gap visible |

---

### BR-CL-14 — Archived Cover Letters Excluded from Default Queries

**Statement**: `list` queries exclude ARCHIVED cover letters unless `includeArchived = true` is explicitly passed. `setActive` and `update` reject ARCHIVED cover letters with `CONFLICT_STATE_TRANSITION`. `get` (by ID) returns ARCHIVED cover letters with their current status (not hidden). `remove` (hard delete) is permitted on ARCHIVED cover letters.

**Rationale**: Archived items represent soft-deleted or retired content that should not clutter the default view but must remain retrievable by direct reference for historical purposes.

**Scope**: `CoverLetterService.list`, `.setActive`, `.update`, `.get`, `.remove`.

| Criterion | Pass | Fail |
|-----------|------|------|
| `list` without `includeArchived` excludes ARCHIVED | Correct filter applied | ARCHIVED appears in default list |
| `list` with `includeArchived=true` includes ARCHIVED | All statuses returned | ARCHIVED still hidden |
| `get` by ID on ARCHIVED cover letter | Full document returned with status=ARCHIVED | 404 or hidden |
| `setActive` on ARCHIVED | `CONFLICT_STATE_TRANSITION` | ARCHIVED made active |
| `update` on ARCHIVED | `CONFLICT_STATE_TRANSITION` | Metadata updated on archived |
| `remove` on ARCHIVED | Successful hard delete (CASCADE) | Blocked removal |

---

### BR-CL-15 — Question Sort Order Integrity

**Statement**: `sort_order` values within a cover letter must be unique, contiguous starting from 0, and within bounds `[0, 49]` (max 50 questions). Reordering must update all affected `sort_order` values atomically. Adding a question appends with `sort_order = current_count`. Removing a question compacts remaining orders.

**Rationale**: The sort order determines display sequence. Gaps or duplicates would produce unpredictable UI ordering. The unique index prevents database-level duplicates.

**Scope**: `CoverLetterService.addQuestion`, `.removeQuestion`, `.reorderQuestions`.

| Criterion | Pass | Fail |
|-----------|------|------|
| New question gets `sort_order = question_count` | Sequential assignment | Gap or duplicate |
| Remove question compacts remaining | Orders re-assigned 0..n-1 in transaction | Gap left at removed position |
| Reorder request with valid permutation | All `sort_order` updated atomically | Partial update leaves duplicates |
| `sort_order >= 50` rejected | `VALIDATION_BODY_INVALID` (max 50 questions) | >50 questions persisted |
| Concurrent add and reorder | Transaction isolation prevents invalid state | Duplicate sort_order |

---

### BR-CL-16 — Tags Validation

**Statement**: The `tags` array on `user_cover_letters` must contain at most 10 unique elements. Each tag must be 1..50 characters, trimmed, lowercased, matching pattern `^[a-z0-9\-_ ]+$`. Duplicate tags (after normalization) are rejected. The entire array is replaced on update (not patched).

**Rationale**: Tags enable lightweight user-defined categorization. Normalization ensures consistent filtering. Limiting count and size prevents abuse.

**Scope**: `CoverLetterService.create`, `.update` (tag validation); DTO validation layer.

| Criterion | Pass | Fail |
|-----------|------|------|
| Tags within limits (count <= 10, each 1..50 chars) | Persisted | Over-limit tags accepted |
| Tag with uppercase letters | Lowercased before persistence | Case-sensitive duplicate |
| Duplicate tags after normalization | `VALIDATION_BODY_INVALID` | Duplicates persisted |
| Tag with special characters (e.g., `@#$`) | `VALIDATION_BODY_INVALID` | Invalid chars in tag |
| Tags = `[]` (empty) | Valid; stored as empty array | Error on empty tags |
| Tags = `null` in update | Field not modified (partial update) | Tags cleared to null |

---

### BR-CL-17 — Idempotency Key Enforcement

**Statement**: `saveQuestionProgress` and `applyGeneratedDraft` accept an `idempotencyKey` (client-generated, max 128 chars). The key is scoped to the user and the specific command. Replaying a request with the same key returns the previously-stored result without re-executing the command. Keys expire after 24 hours.

**Rationale**: Network retries and client-side retry logic must not produce duplicate side effects (double-writes, double revision increments).

**Scope**: `CoverLetterService.saveQuestionProgress`, `.applyGeneratedDraft`; `IdempotencyStore` (shared infrastructure).

| Criterion | Pass | Fail |
|-----------|------|------|
| First request with key: command executes, result stored | Normal execution | Key ignored |
| Replay with same key within 24h: stored result returned | No re-execution; same response | Command re-executes (double write) |
| Same key, different user | Treated as separate (key scoped to user) | Cross-user collision |
| Key > 128 chars | `VALIDATION_BODY_INVALID` | Truncated or accepted |
| Key after 24h expiry | Treated as new request (re-executes) | Permanent idempotency (storage leak) |

---

### BR-CL-18 — Coaching Stream Rate Limiting

**Statement**: A user may have at most 1 active coaching stream per cover letter at any time. Starting a new stream for the same cover letter while one is active must abort the previous stream (emit `error` event with code `STREAM_SUPERSEDED`) before starting the new one. Global per-user rate: max 10 stream requests per minute.

**Rationale**: Prevents resource exhaustion from multiple concurrent Bedrock calls for the same document. Aborting the old stream rather than rejecting the new one provides better UX (user's latest intent wins).

**Scope**: `CareerAiAdapter` (stream lifecycle); rate-limiter middleware.

| Criterion | Pass | Fail |
|-----------|------|------|
| Second stream request for same cover letter | Previous stream aborted with `STREAM_SUPERSEDED`; new stream starts | Two concurrent streams for same document |
| Second stream for different cover letter | Both active concurrently | Second blocked unnecessarily |
| >10 stream requests/minute from same user | `RATE_LIMITED` error (HTTP 429) | Unlimited stream creation |
| Client disconnects: stream resources released | Provider call cancelled within 5s | Orphaned provider call |

---

### BR-CL-19 — Cover Letter Removal (Hard Delete)

**Statement**: The `remove` command permanently deletes a cover letter and all its questions and drafts (CASCADE). Removal is permitted on any status. If the removed cover letter was `active = true`, no other cover letter is auto-activated (user may have zero active). Removal is irreversible.

**Rationale**: Users must be able to permanently delete their data. Soft-delete (ARCHIVED) exists as a separate mechanism for recoverable removal.

**Scope**: `CoverLetterService.remove`.

| Criterion | Pass | Fail |
|-----------|------|------|
| Remove on any status | Cover letter + questions + drafts deleted | Status restricts removal |
| Removed active cover letter | No auto-activation of another | Random cover letter made active |
| CASCADE deletes questions | All child rows removed | Orphaned questions |
| CASCADE deletes ai_drafts | All draft rows removed | Orphaned drafts |
| Remove returns void (not the deleted document) | `Result<void>` | Returns deleted data |
| Remove on non-existent ID | `VALIDATION_NOT_FOUND` | 500 error |

---

### BR-CL-20 — Integration Boundary: What This Unit Must NOT Do

**Statement**: The `cover-letter-authoring` unit must not:
1. Write to `user_resumes` or `user_job_postings` tables (read-only FK references)
2. Manage AI job queue submissions (that belongs to `job-control`)
3. Manage Bedrock model selection or prompt versioning (that belongs to `ai-foundation`)
4. Handle file/attachment uploads (that belongs to `asset-management`)
5. Manage user authentication or session tokens (that belongs to `auth-session`)
6. Emit domain events to other modules (event sourcing is not in scope for this unit)
7. Access other users' data for "coaching context from similar letters" features
8. Cache cover letter content in Redis or external stores (single DB source of truth)

**Rationale**: Clear module boundaries prevent coupling. Each responsibility has a designated owner per the units-generation decomposition.

**Scope**: `cover-letter-authoring` module boundary; all internal services.

| Criterion | Pass | Fail |
|-----------|------|------|
| No INSERT/UPDATE to `user_resumes` | Only SELECT for ownership verification | Write to resume table |
| No INSERT/UPDATE to `user_job_postings` | Only SELECT for ownership verification | Write to posting table |
| No SQS/SNS publish from this module | Stream is SSE only; no async messaging | Queue message emitted |
| No cross-user data access in coaching context | Only owner's own resume/posting used | Other users' data in prompt |
| No Redis/cache write of cover letter content | DB is sole source | Cache write of mutable content |

---

### BR-CL-21 — Cover Letter Status Auto-Transition on Question Progress

**Statement**: When `saveQuestionProgress` advances a question from DIRECTION to any other stage, and the parent cover letter is in DRAFT status, the cover letter automatically transitions to IN_PROGRESS within the same transaction. When `applyGeneratedDraft` sets a question to REFINE, the same auto-transition applies. This transition is unidirectional (DRAFT -> IN_PROGRESS only); the cover letter never auto-reverts to DRAFT.

**Rationale**: DRAFT represents a cover letter where no question authoring has begun. Once work starts on any question, IN_PROGRESS more accurately reflects the document's state without requiring an explicit user action.

**Scope**: `CoverLetterService.saveQuestionProgress`, `.applyGeneratedDraft` (same transaction as question update).

| Criterion | Pass | Fail |
|-----------|------|------|
| Question leaves DIRECTION while cover letter is DRAFT | Cover letter becomes IN_PROGRESS in same txn | DRAFT persists after question work begins |
| Question saved in DIRECTION stage (same-stage update) | Cover letter remains DRAFT | Spurious transition |
| Cover letter already IN_PROGRESS or COMPLETE | No status change | Regression to DRAFT |
| Transaction rolls back (question update fails) | Status change also rolled back | Orphaned status change |

---

### BR-CL-22 — Cover Letter Reopen from COMPLETE

**Statement**: A COMPLETE cover letter can be reopened to IN_PROGRESS via the `reopen` command or implicitly when a question's stage reverts from CONFIRMED to REFINE (via `saveQuestionProgress`). Reopening increments revision. The user is not required to re-complete; the cover letter may remain IN_PROGRESS indefinitely.

**Rationale**: Users may need to revise a completed cover letter after initial confirmation. The one-way COMPLETE status would lock them out of edits.

**Scope**: `CoverLetterService.reopen`, `.saveQuestionProgress` (implicit reopen on CONFIRMED->REFINE).

| Criterion | Pass | Fail |
|-----------|------|------|
| Explicit `reopen` on COMPLETE cover letter | Status -> IN_PROGRESS, revision +1 | Reopen rejected |
| `saveQuestionProgress` with CONFIRMED->REFINE on a COMPLETE cover letter | Status -> IN_PROGRESS implicitly | COMPLETE status retained with non-CONFIRMED question |
| `reopen` on non-COMPLETE cover letter | `CONFLICT_STATE_TRANSITION` | IN_PROGRESS or DRAFT reopened (no-op) |
| `reopen` on ARCHIVED | `CONFLICT_STATE_TRANSITION` | Archived reopened |

---

## Review

This specification defines 22 business rules covering: canonical write surface (BR-CL-01), no auto-save (BR-CL-02), ownership (BR-CL-03), active uniqueness (BR-CL-04), stage transitions (BR-CL-05), completion guards (BR-CL-06), revision CAS (BR-CL-07), partial acceptance (BR-CL-08), FK ownership (BR-CL-09), stream retry policy (BR-CL-10), word count (BR-CL-11), draft expiry (BR-CL-12), revision semantics (BR-CL-13), archive behavior (BR-CL-14), sort order (BR-CL-15), tags (BR-CL-16), idempotency (BR-CL-17), stream rate limiting (BR-CL-18), hard delete (BR-CL-19), integration boundaries (BR-CL-20), auto-transition (BR-CL-21), and reopen (BR-CL-22). Each rule includes statement, rationale, scope, and testable pass/fail criteria.

**Verdict**: READY — Opus 4.6 max quality pass
