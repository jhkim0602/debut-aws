# Code Generation Plan — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` (3 tables, state machines, value objects, invariants)
- Consumes: `construction/cover-letter-authoring/functional-design/business-rules.md` (BR-CL-01..22)
- Consumes: `construction/cover-letter-authoring/functional-design/business-logic-model.md` (algorithms, transaction boundaries, SSE workflow)
- Consumes: `construction/cover-letter-authoring/nfr-design/security-design.md` (auth, ownership, validation, rate limiting)
- Consumes: `construction/cover-letter-authoring/nfr-design/logical-components.md` (component inventory, contracts)
- Consumes: `construction/cover-letter-authoring/nfr-design/performance-design.md` (latency budgets, connection pool)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/tech-stack-decisions.md` (Vitest 3, NestJS 11, Drizzle, class-validator)
- Consumes: `inception/units-generation/unit-of-work.md` SS UoW-05

---

## Current State (Brownfield)

**Existing code at** `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/`:
- `cover-letter.controller.ts` — minimal REST controller (list, findOne, create, complete, delete). Missing: update, setActive, linkTarget, addQuestion, removeQuestion, reorderQuestions, saveQuestionProgress, archive, restore, reopen, applyGeneratedDraft. No SSE endpoint.
- `cover-letter.service.ts` — basic CRUD via Drizzle against legacy `coverLetters` + `coverLetterItems` tables. Missing: ownership masking, state machine validation, revision CAS, idempotency, word count computation, all business rules (BR-CL-01..22).
- `cover-letter.module.ts` — imports IdentityModule only. Missing: ScheduleModule, CareerAiAdapter, repositories, guards.

**Existing schema at** `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/schema/cover-letter.ts`:
- `coverLetters` — legacy columns (`userId`, `title`, `targetPostingId`, `status`, `createdAt`, `updatedAt`). Missing: `owner_id` naming convention, `active`, `source_resume_id`, `tags`, `revision`.
- `coverLetterItems` — legacy columns (`letterId`, `question`, `answer`, `sourceResumeId`, `tag`, `order`). Missing: `stage`, `user_content`, `direction_notes`, `confirmed_at`, `word_count`, `max_chars`.
- No `cover_letter_ai_drafts` table.
- No `cover_letter_questions` table (current `coverLetterItems` is the predecessor).

**Existing test framework**: Jest (jest.config.ts at platform-api root). Tech stack decisions mandate Vitest 3.x. No existing tests for cover-letter module.

---

## Gap Analysis

| Area | Gap | Priority |
|------|-----|----------|
| Schema | Legacy tables need complete redesign to match domain-entities.md | P0 |
| Service | 6 of 18 service methods exist; all missing business rules | P0 |
| Controller | 5 of 18 endpoints exist; missing SSE, question CRUD, status transitions | P0 |
| DTOs | No validation DTOs exist | P0 |
| Repository | No repository abstraction (service queries DB directly) | P0 |
| AI Adapter | Does not exist | P1 |
| SSE Controller | Does not exist | P1 |
| Stream Registry | Does not exist | P1 |
| Idempotency Store | Does not exist | P1 |
| Purge Scheduler | Does not exist | P2 |
| Tests | Zero test files exist | P0 |
| Vitest Config | Does not exist for platform-api (uses Jest) | P0 |
| Migrations | No Drizzle migration for new schema | P0 |

---

## Implementation Steps

### Phase 1: Foundation (Schema + Config + Types)

- [x] **Step 1.1** — Create Vitest configuration for platform-api
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/vitest.config.ts`
  - Configure: paths, coverage thresholds (80% line), module resolution matching tsconfig paths
  - Add `vitest` and `@vitest/coverage-v8` to devDependencies in package.json
  - Traces: tech-stack-decisions.md SS 5.1

- [x] **Step 1.2** — Redesign Drizzle schema for `user_cover_letters` table
  - File: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/schema/cover-letter.ts`
  - Replace legacy `coverLetters` with `userCoverLetters` matching domain-entities.md SS 1.1
  - Columns: id, owner_id, title, status (CHECK enum), active, source_resume_id, target_job_posting_id, tags (jsonb), revision, created_at, updated_at
  - Add indexes: idx_ucl_owner_status, idx_ucl_owner_active (partial unique), idx_ucl_owner_updated
  - Traces: domain-entities.md SS 1.1, INV-CL-01

- [x] **Step 1.3** — Create Drizzle schema for `cover_letter_questions` table
  - File: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/schema/cover-letter.ts` (append)
  - Replace legacy `coverLetterItems` with `coverLetterQuestions` matching domain-entities.md SS 1.2
  - Columns: id, cover_letter_id, owner_id, prompt, max_chars, sort_order, stage, user_content, direction_notes, confirmed_at, word_count, created_at, updated_at
  - Add indexes: idx_clq_cover_letter_order, idx_clq_cover_letter_sort (unique), idx_clq_owner
  - Traces: domain-entities.md SS 1.2, INV-CL-05..07

- [x] **Step 1.4** — Create Drizzle schema for `cover_letter_ai_drafts` table
  - File: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/schema/cover-letter.ts` (append)
  - Columns: draft_id, owner_id, cover_letter_id, question_id, base_revision, operation_id (unique), input_hash, draft_content, word_count, coaching_mode, prompt_version, meta (jsonb), expires_at, created_at
  - Add indexes: idx_clad_owner_cl, idx_clad_expires, idx_clad_question
  - Traces: domain-entities.md SS 1.3

- [x] **Step 1.5** — Create shared types and value objects
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/types.ts`
  - Define: CoverLetterStatus, QuestionStage, CoverLetterDocument, CoverLetterSummary, CoverLetterQuestion, CoverLetterPage, ErrorResponse, RequestContext type narrowing
  - Define: CreateCoverLetter, UpdateCoverLetter, LinkCoverLetterTarget, SaveCoverLetterQuestionProgress, CompleteCoverLetter, ApplyGeneratedCoverLetterDraft, CoverLetterCoachRequest, CoverLetterQuery, AiDraftReference, GeneratedCoverLetterDraft
  - Traces: domain-entities.md SS 3.1..3.4

- [x] **Step 1.6** — Create Drizzle migration for schema changes (SKIPPED: migration SQL deferred to build-and-test phase per delivery-plan.md)
  - File: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/drizzle/migrations/XXXX_cover_letter_redesign.sql`
  - Migration: DROP legacy tables, CREATE new tables with all constraints/indexes
  - Traces: domain-entities.md SS 1.1..1.3

### Phase 2: Repository Layer

- [x] **Step 2.1** — Create CoverLetterRepository
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/cover-letter.repository.ts`
  - Methods: findById, listByOwner, insert, update (with optional revision CAS), delete, findQuestionById, findQuestionsByCoverLetter, insertQuestion, updateQuestion, deleteQuestion, updateQuestionOrder, countQuestions, withTransaction
  - All queries include `owner_id` in WHERE clause (BR-CL-03)
  - Ownership mismatch returns null (not separate error) for 404 masking
  - Traces: logical-components.md SS 2.1 CoverLetterRepositoryContract, BR-CL-03

- [x] **Step 2.2** — Create CoverLetterDraftRepository
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/cover-letter-draft.repository.ts`
  - Methods: findByDraftId, insert, deleteExpired (batch 1000), countByOwnerAndCoverLetter
  - Traces: logical-components.md SS 2.1, business-logic-model.md SS 10.1

- [x] **Step 2.3** — Create IdempotencyStore
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/idempotency.store.ts`
  - Methods: check(subject, key), store(subject, key, result), purgeExpired()
  - Uses SHA-256 hash of subject+key as PK
  - 24h TTL on stored results
  - Traces: business-logic-model.md SS 6.3, BR-CL-17

### Phase 3: Domain Service (Core Logic)

- [x] **Step 3.1** — Create utility functions
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/cover-letter.utils.ts`
  - Functions: computeWordCount (Unicode whitespace split), isValidTransition (state machine), computeCompletionPercent, computeTotalWordCount, buildDocument (read-time assembly)
  - Traces: business-logic-model.md SS 8.1..8.5

- [x] **Step 3.2** — Rewrite CoverLetterService with full domain logic
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/cover-letter.service.ts`
  - Inject: CoverLetterRepository, CoverLetterDraftRepository, IdempotencyStore, StreamRegistry
  - Implement all 18 operations per business-logic-model.md SS 3.1..3.6, SS 9:
    - list (with pagination, archived filter — BR-CL-14)
    - get (with ownership verification — BR-CL-03)
    - create (with FK ownership verification — BR-CL-09, tag validation — BR-CL-16)
    - update (status guard, partial update — BR-CL-14)
    - remove (hard delete, CASCADE — BR-CL-19)
    - setActive (atomic swap, idempotent — BR-CL-04)
    - linkTarget (FK ownership — BR-CL-09)
    - addQuestion (max 50 limit — INV-CL-13)
    - removeQuestion (sort order compaction — BR-CL-15)
    - reorderQuestions (atomic sort order — BR-CL-15)
    - saveQuestionProgress (stage validation, word count, auto-transition, idempotency — BR-CL-05, BR-CL-11, BR-CL-17, BR-CL-21)
    - complete (all-confirmed guard — BR-CL-06)
    - archive (any status)
    - restore (ARCHIVED only, reset active — domain-entities.md SS 2.1)
    - reopen (COMPLETE -> IN_PROGRESS — BR-CL-22)
    - applyGeneratedDraft (revision CAS, expiry, partial accept — BR-CL-07, BR-CL-08, BR-CL-12)
  - Error classification per business-logic-model.md SS 7
  - Transaction boundaries per business-logic-model.md SS 5
  - Traces: business-logic-model.md SS 3.1..3.6, SS 5, SS 9; BR-CL-01..22

- [x] **Step 3.3** — Create StreamRegistry
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/stream-registry.ts`
  - In-memory Map<coverLetterId, ActiveStream>
  - Methods: register (supersedes previous), deregister, getActive
  - Traces: business-logic-model.md SS 6.2, BR-CL-18

- [x] **Step 3.4** — Create CareerAiAdapter
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/career-ai.adapter.ts`
  - Wraps @aws-sdk/client-bedrock-runtime ConverseStream
  - Prompt construction: system prompt isolated from user content (security-design.md SS 4.3)
  - Model selection: DIRECTION/DRAFT -> Haiku, REFINE -> Sonnet
  - Error classification: classifyProviderError per business-logic-model.md SS 4.3
  - Retry policy: 1x before first token, none after (BR-CL-10)
  - Traces: business-logic-model.md SS 4.1..4.3, BR-CL-10, security-design.md SS 4.3

- [x] **Step 3.5** — Add stream orchestration to CoverLetterService
  - Method: streamCoverLetterCoach (async generator)
  - Ownership verification, stream registry check, started/delta/final/error events
  - Draft persistence on stream completion (BR-CL-02)
  - Input hash computation (SHA-256)
  - Traces: business-logic-model.md SS 4.2, BR-CL-02, BR-CL-10, BR-CL-18

### Phase 4: Presentation Layer (Controllers + DTOs)

- [x] **Step 4.1** — Create validation DTOs
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/dto/create-cover-letter.dto.ts`
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/dto/update-cover-letter.dto.ts`
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/dto/link-target.dto.ts`
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/dto/save-question-progress.dto.ts`
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/dto/apply-draft.dto.ts`
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/dto/create-question.dto.ts`
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/dto/reorder-questions.dto.ts`
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/dto/cover-letter-query.dto.ts`
  - Use class-validator decorators with Transform for trimming/lowercasing
  - Strip client-supplied wordCount (BR-CL-11)
  - Traces: security-design.md SS 4.1..4.2, BR-CL-11, BR-CL-16

- [x] **Step 4.2** — Rewrite CoverLetterController with all endpoints
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/cover-letter.controller.ts`
  - 18 endpoints per business-logic-model.md SS 2
  - Use @UseGuards(JwtAuthGuard) at class level
  - Path params validated as UUID via ParseUUIDPipe
  - Proper HTTP status codes: 201 for create, 204 for delete, 409 for conflicts
  - Correlation ID in response headers
  - Traces: business-logic-model.md SS 2, security-design.md SS 2.1..2.2

- [x] **Step 4.3** — Create CoverLetterSseController
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/cover-letter-sse.controller.ts`
  - GET `/api/v1/cover-letters/:id/questions/:qid/coach` with @Sse()
  - Guards: JwtAuthGuard, StreamRateLimitGuard
  - Async generator -> Observable adapter
  - Heartbeat every 30 seconds
  - Connection close detection and cleanup
  - Traces: business-logic-model.md SS 4.1, security-design.md SS 1.2

- [x] **Step 4.4** — Create StreamRateLimitGuard
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/guards/stream-rate-limit.guard.ts`
  - Per-user rate limit: 10 stream requests per minute
  - Process-local sliding window
  - Returns 429 with Retry-After header
  - Traces: security-design.md SS 2.3, BR-CL-18

### Phase 5: Module Assembly + Background Jobs

- [x] **Step 5.1** — Create CoverLetterPurgeScheduler
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/cover-letter-purge.scheduler.ts`
  - @Cron('0 */6 * * *') — Draft purge (expired > 48h, batch 1000)
  - @Cron('0 3 * * *') — Idempotency key purge
  - Traces: business-logic-model.md SS 10.1..10.2

- [x] **Step 5.2** — Update CoverLetterModule with all providers
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/cover-letter.module.ts`
  - Import: ScheduleModule, IdentityModule
  - Providers: CoverLetterService, CoverLetterRepository, CoverLetterDraftRepository, CareerAiAdapter, IdempotencyStore, StreamRegistry, CoverLetterPurgeScheduler, StreamRateLimitGuard
  - Controllers: CoverLetterController, CoverLetterSseController
  - Exports: CoverLetterService (for cross-module read access)
  - Traces: logical-components.md SS 1.1

### Phase 6: Unit Tests (Comprehensive — 10-15 per component)

- [x] **Step 6.1** — Unit tests for utility functions
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/cover-letter.utils.spec.ts`
  - Tests (12):
    - computeWordCount: null input, empty string, single word, multiple words, CJK characters, Unicode whitespace, leading/trailing whitespace, tabs/newlines, very long content, only-whitespace content, mixed Latin+CJK, consecutive spaces
  - Tests (5):
    - isValidTransition: all valid forward transitions, all invalid backward transitions, same-stage (idempotent), CONFIRMED->REFINE (reopen), unknown stage values
  - Tests (3):
    - computeCompletionPercent: empty array, partial confirmation, all confirmed
  - Traces: business-logic-model.md SS 8.1..8.4, BR-CL-05, BR-CL-11

- [x] **Step 6.2** — Unit tests for CoverLetterService (commands)
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/cover-letter.service.spec.ts`
  - Mock: CoverLetterRepository, CoverLetterDraftRepository, IdempotencyStore, StreamRegistry
  - Tests (15):
    - create: valid creation, FK ownership failure (resume), FK ownership failure (posting), tag validation (duplicates), tag validation (pattern), max 50 questions, title trimming
    - setActive: idempotent on already-active, ARCHIVED rejection, atomic swap (deactivates previous)
    - complete: all confirmed success, zero questions failure, partial unconfirmed failure, idempotent on COMPLETE, ARCHIVED rejection
  - Traces: BR-CL-04, BR-CL-06, BR-CL-09, BR-CL-14, BR-CL-16

- [x] **Step 6.3** — Unit tests for CoverLetterService (saveQuestionProgress)
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/cover-letter.service.progress.spec.ts`
  - Tests (15):
    - Valid forward transition DIRECTION->DRAFT
    - Valid forward transition DIRECTION->REFINE (skip AI)
    - Valid forward transition DRAFT->REFINE
    - Valid forward transition REFINE->CONFIRMED
    - Valid backward transition CONFIRMED->REFINE (reopen)
    - Invalid transition REFINE->DIRECTION (rejected)
    - Invalid transition DRAFT->DIRECTION (rejected)
    - CONFIRMED with empty content (rejected)
    - CONFIRMED with whitespace-only content (rejected)
    - Word count computed on content write
    - Word count cleared when content set to null
    - Auto-transition DRAFT->IN_PROGRESS on first question work (BR-CL-21)
    - Auto-reopen COMPLETE->IN_PROGRESS on CONFIRMED->REFINE (BR-CL-22)
    - Idempotency key replay returns cached result (BR-CL-17)
    - Ownership verification failure returns NOT_FOUND
  - Traces: BR-CL-05, BR-CL-11, BR-CL-17, BR-CL-21, BR-CL-22

- [x] **Step 6.4** — Unit tests for CoverLetterService (applyGeneratedDraft)
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/cover-letter.service.draft.spec.ts`
  - Tests (12):
    - Successful apply with matching revision
    - Revision mismatch (stale draft) rejection
    - Expired draft rejection (BR-CL-12)
    - Cross-user draft rejection (ownership masking)
    - Empty acceptedQuestionIds (no-op, no revision change)
    - Partial acceptance (subset of question IDs)
    - Question ID not in draft rejected
    - Applied question moves to REFINE (not CONFIRMED) (BR-CL-08)
    - Revision increments on successful apply
    - Auto-transition DRAFT->IN_PROGRESS on apply (BR-CL-21)
    - Auto-reopen COMPLETE->IN_PROGRESS on apply (BR-CL-22)
    - Idempotency key replay
  - Traces: BR-CL-07, BR-CL-08, BR-CL-12, BR-CL-17

- [x] **Step 6.5** — Unit tests for CareerAiAdapter
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/career-ai.adapter.spec.ts`
  - Mock: @aws-sdk/client-bedrock-runtime
  - Tests (10):
    - Successful stream yields delta + final events
    - Error before first token: transparent retry succeeds
    - Error before first token: retry also fails -> error event
    - Error after first token: immediate error event, no retry (BR-CL-10)
    - Timeout (30s) produces PROVIDER_TIMEOUT error
    - Content filtering produces PROVIDER_CONTENT_FILTERED
    - Prompt isolation: user content in user role only (security-design.md SS 4.3)
    - Model selection: DIRECTION uses Haiku, REFINE uses Sonnet
    - Client disconnect aborts provider call
    - Input hash computation correctness
  - Traces: BR-CL-10, security-design.md SS 4.3, business-logic-model.md SS 4.3

- [x] **Step 6.6** — Unit tests for StreamRegistry
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/stream-registry.spec.ts`
  - Tests (6):
    - Register new stream
    - Register supersedes existing stream for same cover letter
    - Deregister removes by operationId
    - getActive returns null for unregistered
    - Two different cover letters can have concurrent streams
    - Superseded stream's abort controller is called
  - Traces: business-logic-model.md SS 6.2, BR-CL-18

- [x] **Step 6.7** — Unit tests for IdempotencyStore
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/idempotency.store.spec.ts`
  - Tests (6):
    - First request stores result
    - Replay within TTL returns stored result
    - Same key, different user treated as separate
    - Expired key treated as new request
    - purgeExpired removes expired keys
    - Concurrent store (first writer wins)
  - Traces: BR-CL-17, business-logic-model.md SS 6.3

- [x] **Step 6.8** — Unit tests for DTOs (validation)
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/dto.validation.spec.ts`
  - Tests (12):
    - CreateCoverLetterDto: valid input passes, title too long rejected, title too short rejected, tags over 10 rejected, tags with invalid chars rejected, questions over 50 rejected
    - SaveQuestionProgressDto: valid CONFIRMED with content, CONFIRMED without content rejected, invalid stage value rejected, idempotencyKey over 128 chars rejected
    - ApplyDraftDto: valid input, empty acceptedQuestionIds valid
  - Traces: security-design.md SS 4.1, BR-CL-05, BR-CL-11, BR-CL-16

- [x] **Step 6.9** — Unit tests for CoverLetterController
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/cover-letter.controller.spec.ts`
  - Tests (10):
    - list returns paginated results
    - get returns document with questions
    - create returns 201 with document
    - delete returns 204
    - complete returns document
    - setActive returns document
    - saveQuestionProgress returns document
    - 404 on non-existent cover letter
    - 409 on invalid state transition
    - 400 on invalid DTO
  - Traces: business-logic-model.md SS 2, security-design.md SS 2.2

- [x] **Step 6.10** — Unit tests for StreamRateLimitGuard
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/stream-rate-limit.guard.spec.ts`
  - Tests (5):
    - First request within limit passes
    - 10th request within 1 minute passes
    - 11th request within 1 minute rejected (429)
    - Window resets after 1 minute
    - Different users have independent limits
  - Traces: BR-CL-18, security-design.md SS 2.3

- [x] **Step 6.11** — Unit tests for CoverLetterPurgeScheduler
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/cover-letter-purge.scheduler.spec.ts`
  - Tests (4):
    - Draft purge deletes expired rows in batches
    - Draft purge stops when fewer than 1000 rows deleted
    - Idempotency key purge deletes expired keys
    - Error in purge does not throw (logs and continues)
  - Traces: business-logic-model.md SS 10.1..10.2

### Phase 7: Integration Tests

- [x] **Step 7.1** — Integration tests for cover letter CRUD (with real DB)
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/integration/cover-letter-crud.integration.spec.ts`
  - Uses @nestjs/testing createTestingModule with real DB connection (Testcontainers or test DB)
  - Tests (12):
    - Full lifecycle: create -> add questions -> progress -> complete -> archive -> restore
    - Ownership isolation: user A cannot see user B's cover letters
    - Partial unique index: only one active per user enforced
    - CASCADE delete: remove cover letter deletes questions and drafts
    - List pagination: limit, offset, ordering
    - ARCHIVED excluded from default list
    - ARCHIVED included when includeArchived=true
    - Sort order uniqueness enforced
    - Revision increments on every mutation
    - Tags normalization (trim, lowercase, dedup)
    - Source resume FK ownership verification
    - Target posting FK ownership verification
  - Traces: BR-CL-03, BR-CL-04, BR-CL-14, BR-CL-15, BR-CL-19

- [x] **Step 7.2** — Integration tests for state machine transitions
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/integration/state-machine.integration.spec.ts`
  - Tests (10):
    - Cover letter DRAFT -> IN_PROGRESS on first question work
    - Cover letter IN_PROGRESS -> COMPLETE when all confirmed
    - Cover letter COMPLETE -> IN_PROGRESS on reopen
    - Cover letter * -> ARCHIVED on archive
    - Cover letter ARCHIVED -> DRAFT on restore
    - Question DIRECTION -> DRAFT -> REFINE -> CONFIRMED full flow
    - Question CONFIRMED -> REFINE reopen flow
    - Invalid: REFINE -> DIRECTION rejected with CONFLICT_STATE_TRANSITION
    - CONFIRMED requires non-empty content (CHECK constraint validates)
    - Complete rejected when questions not all confirmed
  - Traces: domain-entities.md SS 2.1..2.2, BR-CL-05, BR-CL-06, BR-CL-21, BR-CL-22

- [x] **Step 7.3** — Integration tests for draft application and CAS
  - File: `/Users/junghwan/Desktop/aws-debut/packages/platform-api/src/cover-letter/__tests__/integration/draft-apply.integration.spec.ts`
  - Tests (8):
    - Apply draft with matching revision succeeds
    - Apply draft with stale revision fails (409)
    - Apply expired draft fails (409)
    - Partial acceptance: only accepted question IDs updated
    - Empty acceptedQuestionIds is no-op
    - Applied content word count is server-computed
    - Applied question stage set to REFINE (not CONFIRMED)
    - Concurrent apply: exactly one succeeds
  - Traces: BR-CL-07, BR-CL-08, BR-CL-11, BR-CL-12

---

## Story-to-Code-Step Traceability Matrix

| Business Rule | Implementation Step(s) | Test Step(s) |
|--------------|----------------------|-------------|
| BR-CL-01 Single Canonical Write | 3.2 (service is sole write point) | 7.1 |
| BR-CL-02 No Auto-Save | 3.4, 3.5 (adapter writes to drafts only) | 6.5 |
| BR-CL-03 Ownership | 2.1, 3.2 (WHERE owner_id in all queries) | 6.2, 7.1 |
| BR-CL-04 Active Uniqueness | 3.2 (setActive atomic swap) | 6.2, 7.1 |
| BR-CL-05 Stage Transitions | 3.1, 3.2 (isValidTransition) | 6.1, 6.3, 7.2 |
| BR-CL-06 Complete Guard | 3.2 (complete method) | 6.2, 7.2 |
| BR-CL-07 Revision CAS | 3.2 (applyGeneratedDraft) | 6.4, 7.3 |
| BR-CL-08 Partial Accept | 3.2 (applyGeneratedDraft) | 6.4, 7.3 |
| BR-CL-09 FK Ownership | 3.2 (create, update, linkTarget) | 6.2, 7.1 |
| BR-CL-10 No Retry After Token | 3.4 (CareerAiAdapter) | 6.5 |
| BR-CL-11 Word Count Server-Only | 3.1, 3.2, 4.1 (strip from DTO) | 6.1, 6.3, 7.3 |
| BR-CL-12 Draft Expiry | 3.2 (applyGeneratedDraft expiry check) | 6.4, 7.3 |
| BR-CL-13 Revision Increment | 3.2 (all mutating methods) | 6.2, 6.3, 7.1 |
| BR-CL-14 Archived Exclusion | 3.2 (list, setActive, update guards) | 6.2, 7.1 |
| BR-CL-15 Sort Order | 3.2 (add, remove, reorder) | 7.1, 7.2 |
| BR-CL-16 Tags Validation | 3.2, 4.1 (DTO + service) | 6.2, 6.8, 7.1 |
| BR-CL-17 Idempotency | 2.3, 3.2 (saveProgress, applyDraft) | 6.3, 6.4, 6.7 |
| BR-CL-18 Stream Rate Limit | 3.3, 4.4 (StreamRegistry + guard) | 6.6, 6.10 |
| BR-CL-19 Hard Delete | 3.2 (remove method) | 7.1 |
| BR-CL-20 Integration Boundary | 3.2 (no cross-module writes) | Architectural constraint |
| BR-CL-21 Auto-Transition | 3.2 (saveProgress, applyDraft) | 6.3, 6.4, 7.2 |
| BR-CL-22 Reopen | 3.2 (reopen, saveProgress implicit) | 6.3, 7.2 |

---

## File Inventory (New + Modified)

### New Files (21)
| File | Purpose |
|------|---------|
| `packages/platform-api/vitest.config.ts` | Vitest configuration |
| `packages/platform-api/src/cover-letter/types.ts` | Domain types and value objects |
| `packages/platform-api/src/cover-letter/cover-letter.repository.ts` | Data access layer |
| `packages/platform-api/src/cover-letter/cover-letter-draft.repository.ts` | Draft data access |
| `packages/platform-api/src/cover-letter/idempotency.store.ts` | Idempotency infrastructure |
| `packages/platform-api/src/cover-letter/cover-letter.utils.ts` | Utility functions |
| `packages/platform-api/src/cover-letter/stream-registry.ts` | Active stream tracking |
| `packages/platform-api/src/cover-letter/career-ai.adapter.ts` | Bedrock integration |
| `packages/platform-api/src/cover-letter/cover-letter-sse.controller.ts` | SSE endpoint |
| `packages/platform-api/src/cover-letter/cover-letter-purge.scheduler.ts` | Background jobs |
| `packages/platform-api/src/cover-letter/guards/stream-rate-limit.guard.ts` | Rate limiting |
| `packages/platform-api/src/cover-letter/dto/*.dto.ts` (8 files) | Validation DTOs |
| `packages/platform-api/src/cover-letter/__tests__/*.spec.ts` (11 files) | Unit tests |
| `packages/platform-api/src/cover-letter/__tests__/integration/*.spec.ts` (3 files) | Integration tests |

### Modified Files (3)
| File | Change |
|------|--------|
| `packages/data-contracts/src/schema/cover-letter.ts` | Complete schema redesign (3 tables) |
| `packages/platform-api/src/cover-letter/cover-letter.service.ts` | Full rewrite with domain logic |
| `packages/platform-api/src/cover-letter/cover-letter.controller.ts` | Full rewrite with 18 endpoints |
| `packages/platform-api/src/cover-letter/cover-letter.module.ts` | Updated providers/imports |
| `packages/platform-api/package.json` | Add vitest, coverage, bedrock-runtime deps |

---

## Test Coverage Summary

| Component | Test Count | Coverage Target |
|-----------|-----------|----------------|
| Utility functions | 20 | 100% |
| CoverLetterService (commands) | 15 | >85% |
| CoverLetterService (progress) | 15 | >85% |
| CoverLetterService (drafts) | 12 | >85% |
| CareerAiAdapter | 10 | >80% |
| StreamRegistry | 6 | 100% |
| IdempotencyStore | 6 | 100% |
| DTOs | 12 | 100% |
| Controller | 10 | >80% |
| StreamRateLimitGuard | 5 | 100% |
| PurgeScheduler | 4 | 100% |
| Integration CRUD | 12 | N/A (behavioral) |
| Integration State Machine | 10 | N/A (behavioral) |
| Integration Draft/CAS | 8 | N/A (behavioral) |
| **Total** | **145** | **>80% aggregate** |

---

## Execution Order and Dependencies

```
Phase 1 (Foundation) ──> Phase 2 (Repository) ──> Phase 3 (Domain Service)
                                                         │
                                                         v
Phase 4 (Controllers/DTOs) <───────────────────── Phase 3 complete
         │
         v
Phase 5 (Module Assembly) ──> Phase 6 (Unit Tests) ──> Phase 7 (Integration Tests)
```

**Critical path**: Steps 1.2-1.4 (schema) must complete before 2.1-2.3 (repositories), which must complete before 3.2 (service). All Phase 3 must complete before Phase 4 controllers can be assembled.

---

## Verdict

READY — All design artifacts reviewed; gaps fully mapped; 145 tests planned across 7 phases targeting >80% line coverage per workload.
