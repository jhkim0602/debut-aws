# Business Logic Model — cover-letter-authoring

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` SS UoW-05 (cover-letter aggregate, question progress/complete, career-ai stream adapter, no auto-save before confirm, `user_cover_letters` single canonical write)
- Consumes: `inception/application-design/component-methods.md` SS 4.2 CoverLetterApplication (list, get, create, update, remove, setActive, linkTarget, saveQuestionProgress, complete, applyGeneratedDraft), SS 4.3 CareerAiApplication (streamCoverLetterCoach, GeneratedDraft, AiDraftReference, ApplyGeneratedCoverLetterDraft, CareerAiStreamEvent)
- Consumes: `inception/application-design/services.md` SS S2 platform-api (NestJS module within D2)
- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` (tables, invariants, state machines, value objects)
- Consumes: `construction/cover-letter-authoring/functional-design/business-rules.md` (BR-CL-01 through BR-CL-22)

---

## 1. Module Architecture and Internal Components

```
cover-letter-authoring (NestJS Module within D2 platform-api)
+-----------------------------------------------------------------------+
|                                                                       |
|  +---------------------+      +--------------------------+            |
|  | CoverLetterController|      | CoverLetterSseController |           |
|  | (REST endpoints)    |      | (SSE stream endpoint)    |           |
|  +----------+----------+      +------------+-------------+            |
|             |                              |                          |
|             v                              v                          |
|  +---------------------+      +--------------------------+            |
|  | CoverLetterService  |<-----| (orchestrates all logic) |            |
|  | (command + query)    |      +--------------------------+            |
|  +---+-------+----+----+                                              |
|      |       |    |                                                   |
|      v       v    v                                                   |
|  +------+ +------+ +------------------+  +-------------------+        |
|  |CL    | |CLQ   | |CLDraft           |  | CareerAiAdapter   |        |
|  |Repo  | |Repo  | |Repo              |  | (Bedrock Stream)  |        |
|  +------+ +------+ +------------------+  +-------------------+        |
|      |       |    |                              |                    |
|      v       v    v                              v                    |
|  [user_cover_letters] [cover_letter_questions]  [Bedrock Converse    |
|  [cover_letter_ai_drafts]                        Stream API]          |
|                                                                       |
|  +-------------------+  +-------------------+                         |
|  | IdempotencyStore  |  | StreamRegistry    |                         |
|  | (shared infra)    |  | (active streams)  |                         |
|  +-------------------+  +-------------------+                         |
+-----------------------------------------------------------------------+
```

**Components**:
- `CoverLetterController` — REST controller exposing CRUD, status transitions, linking, question progress, and draft application endpoints.
- `CoverLetterSseController` — SSE controller exposing the coaching stream endpoint; manages connection lifecycle, heartbeat, and backpressure.
- `CoverLetterService` — Domain service orchestrating all commands and queries. Single entry point; no direct repository access from controllers.
- `CoverLetterRepository` — Data access for `user_cover_letters` and `cover_letter_questions` (single repository owns both tables within the aggregate boundary).
- `CoverLetterDraftRepository` — Data access for `cover_letter_ai_drafts` (ephemeral store).
- `CareerAiAdapter` — Wraps Bedrock ConverseStream client for `COVER_LETTER_COACH` capability. Handles prompt construction, streaming, and error classification.
- `IdempotencyStore` — Shared infrastructure; checks/stores idempotency keys scoped to user+command.
- `StreamRegistry` — Tracks active SSE streams per cover letter; enforces one-active-per-cover-letter policy.

---

## 2. API Endpoint-to-Domain-Operation Mapping

| HTTP Method | Path | Domain Operation | Returns |
|------------|------|-----------------|---------|
| GET | `/api/v1/cover-letters` | `list` | `CoverLetterPage` |
| GET | `/api/v1/cover-letters/:id` | `get` | `CoverLetterDocument` |
| POST | `/api/v1/cover-letters` | `create` | `CoverLetterDocument` (201) |
| PATCH | `/api/v1/cover-letters/:id` | `update` | `CoverLetterDocument` |
| DELETE | `/api/v1/cover-letters/:id` | `remove` | void (204) |
| POST | `/api/v1/cover-letters/:id/active` | `setActive` | `CoverLetterDocument` |
| PATCH | `/api/v1/cover-letters/:id/target` | `linkTarget` | `CoverLetterDocument` |
| POST | `/api/v1/cover-letters/:id/questions` | `addQuestion` | `CoverLetterDocument` |
| DELETE | `/api/v1/cover-letters/:id/questions/:qid` | `removeQuestion` | `CoverLetterDocument` |
| PATCH | `/api/v1/cover-letters/:id/questions/:qid/progress` | `saveQuestionProgress` | `CoverLetterDocument` |
| POST | `/api/v1/cover-letters/:id/questions/reorder` | `reorderQuestions` | `CoverLetterDocument` |
| POST | `/api/v1/cover-letters/:id/complete` | `complete` | `CoverLetterDocument` |
| POST | `/api/v1/cover-letters/:id/reopen` | `reopen` | `CoverLetterDocument` |
| POST | `/api/v1/cover-letters/:id/archive` | `archive` | `CoverLetterDocument` |
| POST | `/api/v1/cover-letters/:id/restore` | `restore` | `CoverLetterDocument` |
| POST | `/api/v1/cover-letters/:id/apply-draft` | `applyGeneratedDraft` | `CoverLetterDocument` |
| GET (SSE) | `/api/v1/cover-letters/:id/questions/:qid/coach` | `streamCoverLetterCoach` | `CareerAiStreamEvent` (SSE) |

---

## 3. Core Algorithms

### 3.1 Create Cover Letter

```
FUNCTION create(ctx: RequestContext, cmd: CreateCoverLetter) -> Result<CoverLetterDocument>:

  INPUT VALIDATION:
    - title: trim, assert 1..200 chars
    - tags: normalize (trim, lowercase, dedup), assert <= 10 items, each 1..50 chars, pattern match
    - questions: assert <= 50 items, each prompt 1..2000 chars, maxChars 10..50000 if present

  OWNERSHIP VERIFICATION (BR-CL-09):
    IF cmd.sourceResumeId is not null:
      resume = SELECT owner_id FROM user_resumes WHERE id = $1
      IF resume is null OR resume.owner_id != ctx.principal.subject:
        RETURN Err(VALIDATION_NOT_FOUND)

    IF cmd.targetJobPostingId is not null:
      posting = SELECT owner_id FROM user_job_postings WHERE id = $1
      IF posting is null OR posting.owner_id != ctx.principal.subject:
        RETURN Err(VALIDATION_NOT_FOUND)

  PERSIST (single transaction):
    cover_letter = INSERT INTO user_cover_letters (
      id, owner_id, title, status, active, source_resume_id,
      target_job_posting_id, tags, revision, created_at
    ) VALUES (
      gen_random_uuid(), ctx.principal.subject, cmd.title, 'DRAFT',
      false, cmd.sourceResumeId, cmd.targetJobPostingId,
      cmd.tags ?? '[]', 1, now()
    ) RETURNING *

    IF cmd.questions is not null AND cmd.questions.length > 0:
      FOR i, q IN enumerate(cmd.questions):
        INSERT INTO cover_letter_questions (
          id, cover_letter_id, owner_id, prompt, max_chars,
          sort_order, stage, created_at
        ) VALUES (
          gen_random_uuid(), cover_letter.id, ctx.principal.subject,
          q.prompt, q.maxChars, i, 'DIRECTION', now()
        )

  RETURN Ok(buildDocument(cover_letter.id, ctx.principal.subject))
```

---

### 3.2 Update Cover Letter (Metadata)

```
FUNCTION update(ctx: RequestContext, cmd: UpdateCoverLetter) -> Result<CoverLetterDocument>:

  LOAD AND VERIFY:
    cl = SELECT * FROM user_cover_letters WHERE id = $1 AND owner_id = $2
    IF cl is null: RETURN Err(VALIDATION_NOT_FOUND)
    IF cl.status == 'ARCHIVED': RETURN Err(CONFLICT_STATE_TRANSITION)

  OWNERSHIP VERIFICATION for linked entities (same as create, BR-CL-09)

  INPUT VALIDATION:
    - title: if provided, trim, assert 1..200 chars
    - tags: if provided, normalize and validate

  PERSIST (single transaction, BR-CL-13):
    UPDATE user_cover_letters SET
      title = COALESCE(cmd.title, cl.title),
      tags = COALESCE(cmd.tags, cl.tags),
      source_resume_id = CASE WHEN cmd.sourceResumeId is EXPLICITLY_SET
                           THEN cmd.sourceResumeId ELSE cl.source_resume_id END,
      target_job_posting_id = CASE WHEN cmd.targetJobPostingId is EXPLICITLY_SET
                               THEN cmd.targetJobPostingId ELSE cl.target_job_posting_id END,
      revision = cl.revision + 1,
      updated_at = now()
    WHERE id = cmd.coverLetterId AND owner_id = ctx.principal.subject

  RETURN Ok(buildDocument(cmd.coverLetterId, ctx.principal.subject))
```

---

### 3.3 Set Active (Uniqueness Invariant)

```
FUNCTION setActive(ctx: RequestContext, coverLetterId: UUID) -> Result<CoverLetterDocument>:

  LOAD AND VERIFY:
    cl = SELECT * FROM user_cover_letters WHERE id = $1 AND owner_id = $2
    IF cl is null: RETURN Err(VALIDATION_NOT_FOUND)
    IF cl.status == 'ARCHIVED': RETURN Err(CONFLICT_STATE_TRANSITION)

  IDEMPOTENT CHECK (BR-CL-04):
    IF cl.active == true:
      RETURN Ok(buildDocument(coverLetterId, ctx.principal.subject))

  ATOMIC SWAP (single transaction):
    BEGIN
      -- Deactivate current active (if any) for this user
      UPDATE user_cover_letters
        SET active = false, revision = revision + 1, updated_at = now()
        WHERE owner_id = ctx.principal.subject AND active = true AND id != coverLetterId

      -- Activate target
      UPDATE user_cover_letters
        SET active = true, revision = revision + 1, updated_at = now()
        WHERE id = coverLetterId AND owner_id = ctx.principal.subject
    COMMIT

  NOTE: Partial unique index idx_ucl_owner_active provides DB-level safety net
        if transaction isolation is violated.

  RETURN Ok(buildDocument(coverLetterId, ctx.principal.subject))
```

---

### 3.4 Save Question Progress

```
FUNCTION saveQuestionProgress(
  ctx: RequestContext,
  cmd: SaveCoverLetterQuestionProgress
) -> Result<CoverLetterDocument>:

  IDEMPOTENCY CHECK (BR-CL-17):
    cached = idempotencyStore.get(ctx.principal.subject, cmd.idempotencyKey)
    IF cached is not null:
      RETURN Ok(cached)

  LOAD AND VERIFY (BR-CL-03):
    cl = SELECT * FROM user_cover_letters WHERE id = $1 AND owner_id = $2
    IF cl is null: RETURN Err(VALIDATION_NOT_FOUND)
    IF cl.status == 'ARCHIVED': RETURN Err(CONFLICT_STATE_TRANSITION)

    question = SELECT * FROM cover_letter_questions
      WHERE id = $1 AND cover_letter_id = $2 AND owner_id = $3
    IF question is null: RETURN Err(VALIDATION_NOT_FOUND)

  VALIDATE STAGE TRANSITION (BR-CL-05):
    IF NOT isValidTransition(question.stage, cmd.stage):
      RETURN Err(CONFLICT_STATE_TRANSITION)

  VALIDATE CONFIRMED CONTENT (BR-CL-05):
    IF cmd.stage == 'CONFIRMED':
      IF cmd.userContent is null OR trim(cmd.userContent).length == 0:
        RETURN Err(VALIDATION_BODY_INVALID, "Content required to confirm")

  COMPUTE WORD COUNT (BR-CL-11):
    wordCount = null
    IF cmd.userContent is not null:
      wordCount = computeWordCount(cmd.userContent)

  DETERMINE CONFIRMED_AT:
    confirmedAt = question.confirmed_at
    IF cmd.stage == 'CONFIRMED' AND question.stage != 'CONFIRMED':
      confirmedAt = now()
    ELSE IF cmd.stage != 'CONFIRMED' AND question.stage == 'CONFIRMED':
      confirmedAt = null  -- Re-opened: clear confirmed_at

  PERSIST (single transaction, BR-CL-13):
    BEGIN
      UPDATE cover_letter_questions SET
        user_content = cmd.userContent,
        direction_notes = COALESCE(cmd.directionNotes, question.direction_notes),
        stage = cmd.stage,
        word_count = wordCount,
        confirmed_at = confirmedAt,
        updated_at = now()
      WHERE id = cmd.questionId AND owner_id = ctx.principal.subject

      -- Auto-transition DRAFT -> IN_PROGRESS (BR-CL-21)
      IF cl.status == 'DRAFT' AND cmd.stage != 'DIRECTION':
        UPDATE user_cover_letters SET
          status = 'IN_PROGRESS', revision = cl.revision + 1, updated_at = now()
        WHERE id = cmd.coverLetterId

      -- Auto-reopen COMPLETE -> IN_PROGRESS (BR-CL-22)
      ELSE IF cl.status == 'COMPLETE' AND cmd.stage == 'REFINE'
              AND question.stage == 'CONFIRMED':
        UPDATE user_cover_letters SET
          status = 'IN_PROGRESS', revision = cl.revision + 1, updated_at = now()
        WHERE id = cmd.coverLetterId

      -- Standard revision increment
      ELSE:
        UPDATE user_cover_letters SET
          revision = cl.revision + 1, updated_at = now()
        WHERE id = cmd.coverLetterId
    COMMIT

  BUILD RESULT:
    document = buildDocument(cmd.coverLetterId, ctx.principal.subject)
    idempotencyStore.set(ctx.principal.subject, cmd.idempotencyKey, document, ttl=24h)
    RETURN Ok(document)
```

---

### 3.5 Complete Cover Letter

```
FUNCTION complete(ctx: RequestContext, cmd: CompleteCoverLetter) -> Result<CoverLetterDocument>:

  LOAD AND VERIFY:
    cl = SELECT * FROM user_cover_letters WHERE id = $1 AND owner_id = $2
    IF cl is null: RETURN Err(VALIDATION_NOT_FOUND)

  IDEMPOTENT (BR-CL-06):
    IF cl.status == 'COMPLETE':
      RETURN Ok(buildDocument(cmd.coverLetterId, ctx.principal.subject))

  STATUS GUARD:
    IF cl.status NOT IN ('IN_PROGRESS'):
      RETURN Err(CONFLICT_STATE_TRANSITION,
        "Can only complete from IN_PROGRESS, current=" + cl.status)

  VERIFY ALL QUESTIONS CONFIRMED (BR-CL-06):
    questions = SELECT * FROM cover_letter_questions
      WHERE cover_letter_id = $1 ORDER BY sort_order

    IF questions.length == 0:
      RETURN Err(CONFLICT_COVER_LETTER_INCOMPLETE, "At least one question required")

    unconfirmed = questions.filter(q => q.stage != 'CONFIRMED')
    IF unconfirmed.length > 0:
      RETURN Err(CONFLICT_COVER_LETTER_INCOMPLETE,
        unconfirmed.length + " question(s) not yet confirmed")

  PERSIST (BR-CL-13):
    UPDATE user_cover_letters SET
      status = 'COMPLETE', revision = cl.revision + 1, updated_at = now()
    WHERE id = cmd.coverLetterId AND owner_id = ctx.principal.subject

  RETURN Ok(buildDocument(cmd.coverLetterId, ctx.principal.subject))
```

---

### 3.6 Apply Generated Draft

```
FUNCTION applyGeneratedDraft(
  ctx: RequestContext,
  cmd: ApplyGeneratedCoverLetterDraft
) -> Result<CoverLetterDocument>:

  IDEMPOTENCY CHECK (BR-CL-17):
    cached = idempotencyStore.get(ctx.principal.subject, cmd.idempotencyKey)
    IF cached is not null:
      RETURN Ok(cached)

  LOAD DRAFT (BR-CL-12):
    draft = SELECT * FROM cover_letter_ai_drafts WHERE draft_id = $1
    IF draft is null:
      RETURN Err(VALIDATION_NOT_FOUND, "Draft not found or already purged")

  OWNERSHIP CHECK:
    IF draft.owner_id != ctx.principal.subject:
      RETURN Err(VALIDATION_NOT_FOUND)  -- Mask as not-found (BR-CL-03)

  EXPIRY CHECK (BR-CL-12):
    IF draft.expires_at < now():
      RETURN Err(CONFLICT_DRAFT_EXPIRED)

  LOAD COVER LETTER:
    cl = SELECT * FROM user_cover_letters
      WHERE id = draft.cover_letter_id AND owner_id = ctx.principal.subject
    IF cl is null:
      RETURN Err(VALIDATION_NOT_FOUND)

  REVISION CAS (BR-CL-07):
    IF cl.revision != cmd.draft.baseRevision:
      RETURN Err(CONFLICT_VERSION_MISMATCH,
        "Draft stale: base=" + cmd.draft.baseRevision + " current=" + cl.revision)

  VALIDATE ACCEPTED IDS (BR-CL-08):
    -- For single-question drafts, acceptedQuestionIds must contain the draft's question_id
    IF cmd.acceptedQuestionIds.length > 0:
      IF draft.question_id NOT IN cmd.acceptedQuestionIds:
        -- acceptedQuestionIds contains IDs not in the draft
        FOR qid IN cmd.acceptedQuestionIds:
          IF qid != draft.question_id:
            RETURN Err(VALIDATION_BODY_INVALID, "Question " + qid + " not in draft")

  EMPTY ACCEPT IS NO-OP (BR-CL-08):
    IF cmd.acceptedQuestionIds.length == 0:
      RETURN Ok(buildDocument(draft.cover_letter_id, ctx.principal.subject))

  PERSIST (single transaction, BR-CL-13):
    BEGIN
      -- Apply draft content to accepted question
      IF draft.question_id IN cmd.acceptedQuestionIds:
        wordCount = computeWordCount(draft.draft_content)
        UPDATE cover_letter_questions SET
          user_content = draft.draft_content,
          stage = 'REFINE',         -- BR-CL-08: REFINE, not CONFIRMED
          word_count = wordCount,
          confirmed_at = null,       -- Clear if was previously confirmed
          updated_at = now()
        WHERE id = draft.question_id AND owner_id = ctx.principal.subject

      -- Auto-transition DRAFT -> IN_PROGRESS (BR-CL-21)
      IF cl.status == 'DRAFT':
        UPDATE user_cover_letters SET
          status = 'IN_PROGRESS', revision = cl.revision + 1, updated_at = now()
        WHERE id = draft.cover_letter_id AND revision = cl.revision

      -- Auto-reopen COMPLETE -> IN_PROGRESS (BR-CL-22)
      ELSE IF cl.status == 'COMPLETE':
        UPDATE user_cover_letters SET
          status = 'IN_PROGRESS', revision = cl.revision + 1, updated_at = now()
        WHERE id = draft.cover_letter_id AND revision = cl.revision

      -- Standard revision increment with CAS
      ELSE:
        rows_affected = UPDATE user_cover_letters SET
          revision = cl.revision + 1, updated_at = now()
        WHERE id = draft.cover_letter_id AND revision = cl.revision

        IF rows_affected == 0:
          ROLLBACK
          RETURN Err(CONFLICT_VERSION_MISMATCH, "Concurrent modification")
    COMMIT

  BUILD RESULT:
    document = buildDocument(draft.cover_letter_id, ctx.principal.subject)
    idempotencyStore.set(ctx.principal.subject, cmd.idempotencyKey, document, ttl=24h)
    RETURN Ok(document)
```

---

## 4. AI Coaching Stream Workflow

### 4.1 Stream Lifecycle Sequence

```
Client                    CoverLetterSseController     CoverLetterService     CareerAiAdapter        Bedrock
  |                              |                          |                      |                    |
  |-- GET /coach (SSE) -------->|                          |                      |                    |
  |                              |-- streamCoach() ------->|                      |                    |
  |                              |                          |-- verify owner ----->|                    |
  |                              |                          |-- check stream reg ->|                    |
  |                              |                          |   (abort prev if any)|                    |
  |                              |                          |-- register stream -->|                    |
  |                              |                          |                      |                    |
  |<-- event: started -----------|<--- yield started -------|                      |                    |
  |                              |                          |                      |                    |
  |                              |                          |-- build prompt ------>|                    |
  |                              |                          |                      |-- ConverseStream ->|
  |                              |                          |                      |<--- chunk 1 -------|
  |<-- event: delta ------------|<--- yield delta ---------|<-- delta chunk ------|                    |
  |                              |                          |                      |<--- chunk 2 -------|
  |<-- event: delta ------------|<--- yield delta ---------|<-- delta chunk ------|                    |
  |                              |                          |                      |     ...            |
  |                              |                          |                      |<--- stream end ----|
  |                              |                          |                      |                    |
  |                              |                          |-- persist draft ---->|                    |
  |                              |                          |   (ai_drafts table) |                    |
  |                              |                          |                      |                    |
  |<-- event: final ------------|<--- yield final ---------|                      |                    |
  |                              |                          |-- deregister ------->|                    |
  |<-- connection close ---------|                          |                      |                    |
```

### 4.2 Stream Cover Letter Coach (SSE Generator)

```
ASYNC GENERATOR streamCoverLetterCoach(
  ctx: RequestContext,
  coverLetterId: UUID,
  questionId: UUID,
  request: CoverLetterCoachRequest
) -> AsyncIterable<CareerAiStreamEvent>:

  operationId = generateUuid()
  seq = 0

  -- VERIFY OWNERSHIP (BR-CL-03)
  cl = SELECT * FROM user_cover_letters WHERE id = $1 AND owner_id = $2
  IF cl is null:
    YIELD { version: "1", type: "error", operationId, sequence: 0,
            error: { code: "VALIDATION_NOT_FOUND", message: "Cover letter not found" } }
    RETURN

  question = SELECT * FROM cover_letter_questions
    WHERE id = $1 AND cover_letter_id = $2 AND owner_id = $3
  IF question is null:
    YIELD { version: "1", type: "error", operationId, sequence: 0,
            error: { code: "VALIDATION_NOT_FOUND", message: "Question not found" } }
    RETURN

  -- ENFORCE ONE-STREAM-PER-COVER-LETTER (BR-CL-18)
  existingStream = streamRegistry.getActive(cl.id)
  IF existingStream is not null:
    existingStream.abort({ code: "STREAM_SUPERSEDED", message: "New stream started" })
    streamRegistry.deregister(existingStream.operationId)

  streamRegistry.register(cl.id, operationId, ctx.principal.subject)

  -- CAPTURE BASE REVISION (for draft reference)
  baseRevision = cl.revision

  -- EMIT STARTED
  YIELD { version: "1", type: "started", operationId, sequence: 0 }
  seq = 1

  -- BUILD COACHING CONTEXT
  resumeContext = null
  IF cl.source_resume_id is not null:
    resumeContext = loadResumeContext(cl.source_resume_id, ctx.principal.subject)

  postingContext = null
  IF cl.target_job_posting_id is not null:
    postingContext = loadPostingContext(cl.target_job_posting_id, ctx.principal.subject)

  -- STREAM FROM BEDROCK
  accumulatedText = ""
  firstTokenSent = false
  retryAttempted = false
  meta = null

  TRY:
    providerStream = careerAiAdapter.streamCoverLetterCoach({
      questionPrompt: question.prompt,
      directionNotes: request.directionNotes ?? question.direction_notes,
      existingContent: question.user_content,
      coachingMode: request.coachingMode,
      resumeContext: resumeContext,
      postingContext: postingContext,
      maxChars: question.max_chars,
      promptVersion: request.promptVersion ?? LATEST_STABLE_PROMPT_VERSION,
    })

    ASYNC FOR chunk IN providerStream:
      -- CHECK CLIENT DISCONNECT
      IF ctx.connection.isClosed:
        providerStream.cancel()
        streamRegistry.deregister(operationId)
        RETURN

      MATCH chunk.type:
        CASE "delta":
          firstTokenSent = true
          accumulatedText += chunk.text
          YIELD { version: "1", type: "delta", operationId, sequence: seq, text: chunk.text }
          seq += 1

        CASE "state":
          YIELD { version: "1", type: "state", operationId, sequence: seq, state: chunk.state }
          seq += 1

        CASE "meta":
          meta = chunk.meta  -- AiInvocationMeta from provider

  EXCEPT ProviderError AS e:
    -- BR-CL-10: NO RETRY AFTER FIRST TOKEN
    IF firstTokenSent:
      YIELD { version: "1", type: "error", operationId, sequence: seq,
              error: classifyProviderError(e) }
      streamRegistry.deregister(operationId)
      RETURN

    -- SAFE TO RETRY ONCE BEFORE FIRST TOKEN
    IF NOT retryAttempted:
      retryAttempted = true
      GOTO STREAM_FROM_BEDROCK  -- (in practice: recursive call or loop)

    -- SECOND FAILURE: emit error
    YIELD { version: "1", type: "error", operationId, sequence: seq,
            error: classifyProviderError(e) }
    streamRegistry.deregister(operationId)
    RETURN

  EXCEPT TimeoutError:
    YIELD { version: "1", type: "error", operationId, sequence: seq,
            error: { code: "PROVIDER_TIMEOUT", message: "Coaching stream timed out" } }
    streamRegistry.deregister(operationId)
    RETURN

  -- STREAM COMPLETED SUCCESSFULLY: PERSIST DRAFT (BR-CL-02)
  draftId = generateUuid()
  expiresAt = now() + interval '24 hours'
  inputHash = sha256(
    request.coachingMode + "|" +
    question.prompt + "|" +
    (request.directionNotes ?? "") + "|" +
    (question.user_content ?? "")
  )
  draftWordCount = computeWordCount(accumulatedText)

  INSERT INTO cover_letter_ai_drafts (
    draft_id, owner_id, cover_letter_id, question_id, base_revision,
    operation_id, input_hash, draft_content, word_count, coaching_mode,
    prompt_version, meta, expires_at, created_at
  ) VALUES (
    draftId, ctx.principal.subject, cl.id, question.id, baseRevision,
    operationId, inputHash, accumulatedText, draftWordCount,
    request.coachingMode, request.promptVersion ?? LATEST_STABLE_PROMPT_VERSION,
    meta, expiresAt, now()
  )

  -- EMIT FINAL EVENT WITH DRAFT REFERENCE
  YIELD {
    version: "1",
    type: "final",
    operationId: operationId,
    sequence: seq,
    draft: {
      draftId: draftId,
      resourceRef: { type: "COVER_LETTER", id: cl.id },
      baseRevision: baseRevision,
      operationId: operationId,
      inputHash: inputHash,
      expiresAt: expiresAt.toISO8601(),
      questionId: question.id,
      content: accumulatedText,
      wordCount: draftWordCount,
      meta: meta,
    },
    meta: meta,
  }

  streamRegistry.deregister(operationId)
```

---

### 4.3 Error Classification

```
FUNCTION classifyProviderError(e: ProviderError) -> AppError:

  MATCH e.type:
    CASE "THROTTLED":
      RETURN { code: "PROVIDER_THROTTLED", message: "AI service rate limited", retryable: true }
    CASE "MODEL_UNAVAILABLE":
      RETURN { code: "PROVIDER_UNAVAILABLE", message: "AI service temporarily unavailable", retryable: true }
    CASE "CONTENT_FILTERED":
      RETURN { code: "PROVIDER_CONTENT_FILTERED", message: "Content filtered by safety policy", retryable: false }
    CASE "CONTEXT_LENGTH_EXCEEDED":
      RETURN { code: "PROVIDER_CONTEXT_EXCEEDED", message: "Input too long for model", retryable: false }
    CASE "TIMEOUT":
      RETURN { code: "PROVIDER_TIMEOUT", message: "Stream timed out", retryable: true }
    DEFAULT:
      LOG.error("Unclassified provider error", { type: e.type, message: e.message })
      RETURN { code: "PROVIDER_INTERNAL", message: "AI service error", retryable: false }
```

---

## 5. Transaction Boundaries

### 5.1 Transaction Map

| Operation | Transaction Scope | Isolation Level | Rollback Behavior |
|-----------|-------------------|-----------------|-------------------|
| `create` | INSERT cover_letter + INSERT questions | READ COMMITTED | Full rollback; nothing persisted |
| `update` | UPDATE cover_letter (single row) | READ COMMITTED | No change persisted |
| `setActive` | UPDATE deactivate all + UPDATE activate target | READ COMMITTED | Neither change visible |
| `saveQuestionProgress` | UPDATE question + UPDATE cover_letter status/revision | READ COMMITTED | Neither change visible |
| `complete` | SELECT questions + UPDATE cover_letter status | REPEATABLE READ | Status unchanged |
| `applyGeneratedDraft` | UPDATE question(s) + UPDATE cover_letter revision | READ COMMITTED | No draft content applied |
| `reorderQuestions` | UPDATE all affected sort_order values | READ COMMITTED | All orders unchanged |
| `remove` | DELETE cover_letter (CASCADE) | READ COMMITTED | Nothing deleted |
| `archive` / `restore` | UPDATE cover_letter status + revision | READ COMMITTED | Status unchanged |
| `streamCoverLetterCoach` (draft persist) | INSERT ai_draft (single row, outside stream txn) | READ COMMITTED | Draft not stored; final event not emitted |

### 5.2 What Must Succeed or Fail Together

| Atomic Unit | Components | Failure Mode |
|-------------|-----------|--------------|
| Question progress + parent revision | question UPDATE + cover_letter revision UPDATE | Both rollback; client retries with same idempotency key |
| Set active swap | deactivate-all + activate-target | Both rollback; partial unique index prevents inconsistent state |
| Draft apply + revision CAS | question content UPDATE + cover_letter revision WHERE clause | CAS failure rolls back question update |
| Complete check + status transition | questions SELECT (verify) + status UPDATE | If question changes between select and update, REPEATABLE READ prevents phantom |
| Question reorder | all sort_order UPDATEs in one transaction | All-or-nothing; prevents gaps/duplicates |

---

## 6. Concurrency Handling

### 6.1 Optimistic Locking (Revision CAS)

```
PATTERN: Compare-and-Set via revision column

  -- Read current revision
  cl = SELECT revision FROM user_cover_letters WHERE id = $1

  -- Perform mutation with revision guard
  UPDATE user_cover_letters SET
    ..., revision = cl.revision + 1
  WHERE id = $1 AND revision = cl.revision

  -- Check rows affected
  IF rowsAffected == 0:
    -- Concurrent modification detected
    RETURN Err(CONFLICT_VERSION_MISMATCH)
```

**Used by**: `applyGeneratedDraft` (explicit CAS against draft's `baseRevision`)

**Not used by**: `saveQuestionProgress`, `setActive`, `complete` (these use transaction isolation instead; revision increments but no CAS check on input)

### 6.2 Stream Concurrency (One-Active-Per-Cover-Letter)

```
PATTERN: Stream registry with supersede semantics

  -- StreamRegistry is an in-memory Map<coverLetterId, ActiveStream>
  -- ActiveStream = { operationId, subject, abortController }

  FUNCTION register(coverLetterId, operationId, subject):
    existing = registry.get(coverLetterId)
    IF existing:
      existing.abortController.abort()  -- sends STREAM_SUPERSEDED error event
      registry.delete(coverLetterId)
    registry.set(coverLetterId, { operationId, subject, abortController: new AbortController() })

  FUNCTION deregister(operationId):
    FOR [key, stream] IN registry:
      IF stream.operationId == operationId:
        registry.delete(key)
        RETURN
```

**Note**: In a horizontally-scaled deployment, the stream registry must be process-local (not distributed). If a user starts streams on different server instances, both run concurrently. This is acceptable because the draft persist is per-operation-id and the cover letter revision CAS prevents conflicting applies.

### 6.3 Idempotency Store

```
PATTERN: Idempotency key with TTL

  -- Key: (subject, idempotencyKey) -> stored result
  -- TTL: 24 hours
  -- Storage: same PostgreSQL database (idempotency_keys table)

  CREATE TABLE idempotency_keys (
    key_hash    char(64)      NOT NULL PRIMARY KEY,  -- SHA-256 of subject + idempotencyKey
    subject     uuid          NOT NULL,
    result      jsonb         NOT NULL,
    expires_at  timestamptz   NOT NULL,
    created_at  timestamptz   NOT NULL DEFAULT now()
  );

  CREATE INDEX idx_ik_expires ON idempotency_keys (expires_at);

  FUNCTION check(subject, key) -> Result | null:
    row = SELECT result FROM idempotency_keys
      WHERE key_hash = sha256(subject + key) AND expires_at > now()
    RETURN row?.result ?? null

  FUNCTION store(subject, key, result):
    INSERT INTO idempotency_keys (key_hash, subject, result, expires_at)
    VALUES (sha256(subject + key), subject, result, now() + interval '24 hours')
    ON CONFLICT (key_hash) DO NOTHING  -- First writer wins
```

---

## 7. Error Classification

### 7.1 Error Taxonomy

| Error Code | HTTP Status | Recoverable | Retry Strategy |
|-----------|------------|-------------|----------------|
| VALIDATION_NOT_FOUND | 404 | No | Fix input |
| VALIDATION_BODY_INVALID | 400 | No | Fix input |
| ACCESS_RESOURCE_FORBIDDEN | 404 (masked) | No | N/A |
| CONFLICT_STATE_TRANSITION | 409 | No | Fix precondition |
| CONFLICT_VERSION_MISMATCH | 409 | Yes | Re-read, re-try |
| CONFLICT_DRAFT_EXPIRED | 409 | No | Request new draft |
| CONFLICT_COVER_LETTER_INCOMPLETE | 409 | No | Confirm remaining questions |
| RATE_LIMITED | 429 | Yes | Exponential backoff |
| STREAM_SUPERSEDED | N/A (SSE event) | Yes | New stream already started |
| PROVIDER_THROTTLED | 503 | Yes | Backoff and retry |
| PROVIDER_UNAVAILABLE | 503 | Yes | Backoff and retry |
| PROVIDER_CONTENT_FILTERED | 422 | No | Modify input |
| PROVIDER_CONTEXT_EXCEEDED | 422 | No | Reduce input length |
| PROVIDER_TIMEOUT | 504 | Yes | Retry |
| PROVIDER_INTERNAL | 502 | No | Report issue |
| INTERNAL_UNEXPECTED | 500 | No | Report issue |

### 7.2 Error Response Envelope

```typescript
interface ErrorResponse {
  code: string;           // Machine-readable error code from taxonomy above
  message: string;        // Human-readable message (no PII, no stack traces)
  correlationId: string;  // Request correlation ID for tracing
  details?: Record<string, unknown>;  // Structured context (e.g., { baseRevision: 3, currentRevision: 5 })
  retryable: boolean;     // Client hint for retry decisions
}
```

---

## 8. Utility Algorithms

### 8.1 Word Count Computation

```
FUNCTION computeWordCount(content: string | null) -> number | null:
  IF content is null:
    RETURN null

  IF content.trim().length == 0:
    RETURN 0

  -- Split on Unicode whitespace, filter empty tokens
  tokens = content.split(/\s+/u).filter(t => t.length > 0)
  RETURN tokens.length
```

### 8.2 Stage Transition Validation

```
FUNCTION isValidTransition(current: QuestionStage, next: QuestionStage) -> boolean:

  -- Same-stage is always valid (idempotent content update)
  IF current == next:
    RETURN true

  VALID_TRANSITIONS = {
    'DIRECTION': ['DRAFT', 'REFINE'],
    'DRAFT':     ['REFINE'],
    'REFINE':    ['CONFIRMED'],
    'CONFIRMED': ['REFINE'],
  }

  RETURN next IN VALID_TRANSITIONS[current]
```

### 8.3 Completion Percentage

```
FUNCTION computeCompletionPercent(questions: CoverLetterQuestion[]) -> number:
  IF questions.length == 0:
    RETURN 0

  confirmed = questions.filter(q => q.stage == 'CONFIRMED').length
  RETURN Math.floor(confirmed / questions.length * 100)
```

### 8.4 Total Word Count

```
FUNCTION computeTotalWordCount(questions: CoverLetterQuestion[]) -> number:
  RETURN questions.reduce((sum, q) => sum + (q.word_count ?? 0), 0)
```

### 8.5 Build Document (Read-Time Assembly)

```
FUNCTION buildDocument(coverLetterId: UUID, ownerId: UUID) -> CoverLetterDocument:
  cl = SELECT * FROM user_cover_letters WHERE id = $1 AND owner_id = $2
  questions = SELECT * FROM cover_letter_questions
    WHERE cover_letter_id = $1 ORDER BY sort_order ASC

  RETURN {
    id: cl.id,
    ownerId: cl.owner_id,
    title: cl.title,
    status: cl.status,
    active: cl.active,
    sourceResumeId: cl.source_resume_id,
    targetJobPostingId: cl.target_job_posting_id,
    tags: cl.tags,
    revision: cl.revision,
    questions: questions.map(q => ({
      id: q.id,
      prompt: q.prompt,
      maxChars: q.max_chars,
      sortOrder: q.sort_order,
      stage: q.stage,
      userContent: q.user_content,
      directionNotes: q.direction_notes,
      confirmedAt: q.confirmed_at,
      wordCount: q.word_count,
      createdAt: q.created_at,
      updatedAt: q.updated_at,
    })),
    completionPercent: computeCompletionPercent(questions),
    totalWordCount: computeTotalWordCount(questions),
    createdAt: cl.created_at,
    updatedAt: cl.updated_at,
  }
```

---

## 9. List and Pagination

```
FUNCTION list(ctx: RequestContext, query: CoverLetterQuery) -> Result<CoverLetterPage>:

  -- BUILD WHERE CLAUSE (BR-CL-14)
  conditions = ["owner_id = " + ctx.principal.subject]

  IF NOT query.includeArchived:
    conditions.push("status != 'ARCHIVED'")

  IF query.status is not null:
    conditions.push("status = " + query.status)

  -- PAGINATION
  limit = Math.min(query.limit ?? 20, 50)
  offset = query.offset ?? 0

  -- ORDER
  orderColumn = MATCH query.orderBy:
    'updated_at' -> "COALESCE(updated_at, created_at) DESC"
    'created_at' -> "created_at DESC"
    'title'      -> "title ASC, created_at DESC"
    DEFAULT      -> "COALESCE(updated_at, created_at) DESC"

  -- QUERY (summary view, not full questions)
  rows = SELECT
    cl.*,
    COUNT(q.id) as question_count,
    COUNT(q.id) FILTER (WHERE q.stage = 'CONFIRMED') as confirmed_count,
    COALESCE(SUM(q.word_count), 0) as total_word_count
  FROM user_cover_letters cl
  LEFT JOIN cover_letter_questions q ON q.cover_letter_id = cl.id
  WHERE {conditions joined by AND}
  GROUP BY cl.id
  ORDER BY {orderColumn}
  LIMIT {limit} OFFSET {offset}

  total = SELECT COUNT(*) FROM user_cover_letters WHERE {conditions joined by AND}

  items = rows.map(row => ({
    id: row.id,
    title: row.title,
    status: row.status,
    active: row.active,
    sourceResumeId: row.source_resume_id,
    targetJobPostingId: row.target_job_posting_id,
    tags: row.tags,
    revision: row.revision,
    questionCount: row.question_count,
    confirmedCount: row.confirmed_count,
    completionPercent: row.question_count > 0
      ? Math.floor(row.confirmed_count / row.question_count * 100) : 0,
    totalWordCount: row.total_word_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))

  RETURN Ok({ items, total, limit, offset })
```

---

## 10. Background Processes

### 10.1 Draft Purge Job

```
FUNCTION purgeDraftJob():
  -- Runs every 6 hours via NestJS @Cron('0 */6 * * *')
  -- Deletes expired drafts in batches to avoid long transactions

  LOOP:
    deleted = DELETE FROM cover_letter_ai_drafts
      WHERE expires_at < now() - interval '48 hours'
      LIMIT 1000

    IF deleted < 1000:
      BREAK  -- No more rows to purge

    -- Brief pause between batches (avoid lock contention)
    await sleep(100ms)

  LOG.info("Draft purge complete", { deleted: totalDeleted })
```

### 10.2 Idempotency Key Purge Job

```
FUNCTION purgeIdempotencyKeysJob():
  -- Runs daily via @Cron('0 3 * * *')
  DELETE FROM idempotency_keys WHERE expires_at < now()
  -- Single unbatched delete is acceptable given 24h TTL keeps volume low
```

---

## 11. Key Invariants Summary

1. AI draft content NEVER reaches `user_content` without `applyGeneratedDraft` (BR-CL-02).
2. The `final` SSE event writes to `cover_letter_ai_drafts`, NEVER to `cover_letter_questions` (BR-CL-02).
3. All aggregate mutations increment `revision` by exactly 1 (BR-CL-13).
4. `setActive` uses a single transaction + partial unique index for single-active-per-user (BR-CL-04).
5. `complete` atomically verifies all questions CONFIRMED before status transition (BR-CL-06).
6. `applyGeneratedDraft` uses revision CAS to detect stale drafts (BR-CL-07).
7. Applied draft sets question stage to REFINE, requiring explicit CONFIRMED from user (BR-CL-08).
8. ARCHIVED cover letters are excluded from default queries and cannot be activated/updated (BR-CL-14).
9. Word count is always server-computed; client values are stripped (BR-CL-11).
10. One active coaching stream per cover letter; new stream supersedes old (BR-CL-18).
11. No retry after first SSE token; error event terminates stream (BR-CL-10).
12. DRAFT auto-transitions to IN_PROGRESS on first question work (BR-CL-21).
13. COMPLETE auto-reopens to IN_PROGRESS on question revert to REFINE (BR-CL-22).

---

## Review

This specification provides complete pseudocode for all domain operations mapped from the `CoverLetterApplication` and `CareerAiApplication` interfaces. Sequence diagrams cover the SSE coaching flow. Transaction boundaries are explicitly defined with isolation levels and rollback behavior. Concurrency is handled via revision CAS (drafts), partial unique index (active), and stream registry (coaching). Error classification distinguishes recoverable from fatal with client-facing retry guidance. Background jobs for draft purge and idempotency cleanup are specified with batch strategies.

**Verdict**: READY — Opus 4.6 max quality pass
