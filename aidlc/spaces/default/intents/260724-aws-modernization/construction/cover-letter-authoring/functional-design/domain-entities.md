# Domain Entities — cover-letter-authoring

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` SS UoW-05 (cover-letter aggregate, question progress/complete, career-ai stream adapter, no auto-save before confirm, `user_cover_letters` single canonical write)
- Consumes: `inception/application-design/components.md` SS U2 `cover-letter-authoring`, SS 5.1, SS 5.2
- Consumes: `inception/application-design/component-methods.md` SS 4.2 CoverLetterApplication (list, get, create, update, remove, setActive, linkTarget, saveQuestionProgress, complete, applyGeneratedDraft), SS 4.3 CareerAiApplication (streamCoverLetterCoach, GeneratedDraft, AiDraftReference, ApplyGeneratedCoverLetterDraft, CareerAiStreamEvent)
- Consumes: `inception/requirements-analysis/requirements.md` SS FR-CAR, SS US-03
- Consumes: `inception/application-design/services.md` SS S2 platform-api
- Consumes: `construction/data-contracts/functional-design/domain-entities.md` (shared types: ResourceRef, AppError, RequestContext, Result, CorrelationId, IdempotencyKey)

---

## 1. Database Tables

### 1.1 `user_cover_letters` — Aggregate Root

The canonical cover-letter aggregate root. Sole write surface for all cover-letter metadata; no other table, JSON column, or legacy path stores this data. All writes route through `CoverLetterService`; direct repository access from other modules is forbidden.

```sql
CREATE TABLE user_cover_letters (
  id              uuid            NOT NULL DEFAULT gen_random_uuid(),
  owner_id        uuid            NOT NULL,
  title           varchar(200)    NOT NULL,
  status          varchar(20)     NOT NULL DEFAULT 'DRAFT'
                                  CHECK (status IN ('DRAFT','IN_PROGRESS','COMPLETE','ARCHIVED')),
  active          boolean         NOT NULL DEFAULT false,
  source_resume_id      uuid      NULL,
  target_job_posting_id uuid      NULL,
  tags            jsonb           NOT NULL DEFAULT '[]'::jsonb,
  revision        integer         NOT NULL DEFAULT 1
                                  CHECK (revision > 0),
  created_at      timestamptz     NOT NULL DEFAULT now(),
  updated_at      timestamptz     NULL,

  CONSTRAINT pk_user_cover_letters PRIMARY KEY (id),
  CONSTRAINT fk_ucl_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_ucl_source_resume FOREIGN KEY (source_resume_id) REFERENCES user_resumes(id) ON DELETE SET NULL,
  CONSTRAINT fk_ucl_target_posting FOREIGN KEY (target_job_posting_id) REFERENCES user_job_postings(id) ON DELETE SET NULL
);
```

**Indexes**:

```sql
CREATE INDEX idx_ucl_owner_status ON user_cover_letters (owner_id, status)
  WHERE status != 'ARCHIVED';
-- Covers default list query (exclude ARCHIVED).

CREATE UNIQUE INDEX idx_ucl_owner_active ON user_cover_letters (owner_id)
  WHERE active = true;
-- Partial unique index enforces at-most-one active per owner at the DB level.
-- Replaces application-level transaction-based uniqueness with a hard constraint.

CREATE INDEX idx_ucl_owner_updated ON user_cover_letters (owner_id, updated_at DESC NULLS LAST);
-- Supports ORDER BY updated_at DESC pagination.
```

**JSONB Contract for `tags`**:

```typescript
// TypeScript interface for the tags column
type CoverLetterTags = string[];  // max 10 elements, each max 50 chars, trimmed, lowercase
```

Validation: maximum 10 elements; each element is a trimmed, lowercased string of 1..50 characters matching `^[a-z0-9\-_ ]+$`. Duplicates are rejected.

---

### 1.2 `cover_letter_questions` — Question Items

Ordered question items within a cover letter. Each question tracks its own coaching stage machine and content lifecycle.

```sql
CREATE TABLE cover_letter_questions (
  id              uuid            NOT NULL DEFAULT gen_random_uuid(),
  cover_letter_id uuid            NOT NULL,
  owner_id        uuid            NOT NULL,
  prompt          text            NOT NULL
                                  CHECK (char_length(prompt) BETWEEN 1 AND 2000),
  max_chars       integer         NULL
                                  CHECK (max_chars IS NULL OR max_chars BETWEEN 10 AND 50000),
  sort_order      smallint        NOT NULL DEFAULT 0
                                  CHECK (sort_order >= 0 AND sort_order < 50),
  stage           varchar(20)     NOT NULL DEFAULT 'DIRECTION'
                                  CHECK (stage IN ('DIRECTION','DRAFT','REFINE','CONFIRMED')),
  user_content    text            NULL
                                  CHECK (user_content IS NULL OR char_length(user_content) <= 50000),
  direction_notes text            NULL
                                  CHECK (direction_notes IS NULL OR char_length(direction_notes) <= 5000),
  confirmed_at    timestamptz     NULL,
  word_count      integer         NULL
                                  CHECK (word_count IS NULL OR word_count >= 0),
  created_at      timestamptz     NOT NULL DEFAULT now(),
  updated_at      timestamptz     NULL,

  CONSTRAINT pk_cover_letter_questions PRIMARY KEY (id),
  CONSTRAINT fk_clq_cover_letter FOREIGN KEY (cover_letter_id)
    REFERENCES user_cover_letters(id) ON DELETE CASCADE,
  CONSTRAINT fk_clq_owner FOREIGN KEY (owner_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT chk_clq_confirmed_content
    CHECK (stage != 'CONFIRMED' OR (user_content IS NOT NULL AND char_length(trim(user_content)) > 0)),
  CONSTRAINT chk_clq_confirmed_at
    CHECK ((stage = 'CONFIRMED') = (confirmed_at IS NOT NULL))
);
```

**Indexes**:

```sql
CREATE INDEX idx_clq_cover_letter_order ON cover_letter_questions (cover_letter_id, sort_order ASC);
-- Primary query path: load all questions for a cover letter in order.

CREATE UNIQUE INDEX idx_clq_cover_letter_sort ON cover_letter_questions (cover_letter_id, sort_order);
-- Uniqueness of sort_order within a cover letter enforced at DB level.

CREATE INDEX idx_clq_owner ON cover_letter_questions (owner_id);
-- Supports orphan detection and owner-scoped administrative queries.
```

---

### 1.3 `cover_letter_ai_drafts` — Ephemeral AI Draft Store

Stores AI-generated draft payloads temporarily. These rows are never automatically applied to canonical content. They exist solely for the user's explicit `applyGeneratedDraft` command. Background purge removes expired rows.

```sql
CREATE TABLE cover_letter_ai_drafts (
  draft_id        uuid            NOT NULL,
  owner_id        uuid            NOT NULL,
  cover_letter_id uuid            NOT NULL,
  question_id     uuid            NOT NULL,
  base_revision   integer         NOT NULL
                                  CHECK (base_revision > 0),
  operation_id    uuid            NOT NULL,
  input_hash      char(64)        NOT NULL,
  draft_content   text            NOT NULL
                                  CHECK (char_length(draft_content) BETWEEN 1 AND 100000),
  word_count      integer         NOT NULL DEFAULT 0
                                  CHECK (word_count >= 0),
  coaching_mode   varchar(20)     NOT NULL
                                  CHECK (coaching_mode IN ('DIRECTION','DRAFT','REFINE')),
  prompt_version  varchar(20)     NOT NULL,
  meta            jsonb           NOT NULL DEFAULT '{}'::jsonb,
  expires_at      timestamptz     NOT NULL,
  created_at      timestamptz     NOT NULL DEFAULT now(),

  CONSTRAINT pk_cover_letter_ai_drafts PRIMARY KEY (draft_id),
  CONSTRAINT fk_clad_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_clad_cover_letter FOREIGN KEY (cover_letter_id)
    REFERENCES user_cover_letters(id) ON DELETE CASCADE,
  CONSTRAINT fk_clad_question FOREIGN KEY (question_id)
    REFERENCES cover_letter_questions(id) ON DELETE CASCADE,
  CONSTRAINT uq_clad_operation UNIQUE (operation_id)
);
```

**Indexes**:

```sql
CREATE INDEX idx_clad_owner_cl ON cover_letter_ai_drafts (owner_id, cover_letter_id);
-- List pending drafts for a cover letter.

CREATE INDEX idx_clad_expires ON cover_letter_ai_drafts (expires_at ASC)
  WHERE expires_at < now() + interval '48 hours';
-- Background purge job uses this to find expired rows.

CREATE INDEX idx_clad_question ON cover_letter_ai_drafts (question_id, created_at DESC);
-- Retrieve latest draft for a specific question.
```

**JSONB Contract for `meta`**:

```typescript
// Maps to AiInvocationMeta from component-methods.md SS 2.4
interface CoverLetterDraftMeta {
  capability: 'COVER_LETTER_COACH';
  provider: string;              // e.g. "bedrock"
  model: string;                 // e.g. "anthropic.claude-sonnet-4-20250514"
  inferenceProfile?: string;
  promptVersion: string;         // e.g. "cl-coach-v2"
  schemaVersion: string;         // e.g. "1"
  inputHash: string;             // SHA-256 of coaching input
  latencyMs: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
  fallbackReason?: string;
}
```

---

## 2. Lifecycle State Machines

### 2.1 Cover Letter Status (`user_cover_letters.status`)

```
                     +-------(archive)-------+
                     |                       |
                     v                       |
  +-------+   start questions   +-------------+   all confirmed   +----------+
  | DRAFT | -----------------> | IN_PROGRESS | -----------------> | COMPLETE |
  +-------+                    +-------------+                    +----------+
     |                              ^    |                            |
     |                              |    |                            |
     |                         re-open   +-------(archive)-------+   |
     |                              |                            |   |
     +-------(archive)-------+     +------- (re-open) ----------+   |
                             |                                      |
                             v                                      |
                        +---------+                                 |
                        | ARCHIVED| <-------(archive)---------------+
                        +---------+
                             |
                        (restore)
                             |
                             v
                        +-------+
                        | DRAFT |
                        +-------+
```

**Transition Table**:

| From | To | Trigger | Guard |
|------|-----|---------|-------|
| DRAFT | IN_PROGRESS | First question leaves DIRECTION stage | Automatic in `saveQuestionProgress` txn |
| IN_PROGRESS | COMPLETE | `complete` command | All questions have `stage = CONFIRMED` AND question count >= 1 |
| COMPLETE | IN_PROGRESS | `reopen` command or question stage reverts to REFINE | Explicit user action |
| DRAFT | ARCHIVED | `archive` command | None |
| IN_PROGRESS | ARCHIVED | `archive` command | None |
| COMPLETE | ARCHIVED | `archive` command | None |
| ARCHIVED | DRAFT | `restore` command | None; revision incremented, `active` forced `false` |

**Invalid transitions** (rejected with `CONFLICT_STATE_TRANSITION`):
- ARCHIVED to any state except DRAFT (via restore)
- DRAFT to COMPLETE (must go through IN_PROGRESS)
- Any state to the same state (except idempotent `complete` on COMPLETE which is a no-op)

---

### 2.2 Question Stage (`cover_letter_questions.stage`)

```
  +------------+     provide direction     +-------+     AI streams/     +--------+     user confirms     +-----------+
  | DIRECTION  | -----------------------> | DRAFT | --- user writes ---> | REFINE | ------------------>  | CONFIRMED |
  +------------+                          +-------+                     +--------+                      +-----------+
       |                                                                    ^                                |
       |                                                                    |                                |
       +------- user writes directly (skip AI) ----------------------------+        (re-open for edit)       |
                                                                            +--------------------------------+
```

**Transition Table**:

| From | To | Trigger | Guard |
|------|-----|---------|-------|
| DIRECTION | DRAFT | User saves `direction_notes` or requests AI coaching | `direction_notes` provided or coaching started |
| DIRECTION | REFINE | User writes `user_content` directly (skip AI) | `user_content` is non-empty |
| DRAFT | REFINE | AI draft applied or user writes content | `user_content` set (from apply or manual write) |
| REFINE | CONFIRMED | User explicitly confirms | `user_content` is non-null AND `trim(user_content).length > 0` |
| CONFIRMED | REFINE | User re-opens for editing | Explicit user action; clears `confirmed_at` |

**Same-stage writes**: allowed for DIRECTION (updating notes), DRAFT (updating notes), REFINE (editing content). Same-stage on CONFIRMED is a no-op return.

---

## 3. Application-Layer Value Objects and View Models

### 3.1 `CoverLetterDocument` (API response view model)

Assembled from `user_cover_letters` JOIN `cover_letter_questions` at read time; never persisted.

```typescript
interface CoverLetterDocument {
  id: UUID;
  ownerId: UUID;
  title: string;
  status: CoverLetterStatus;
  active: boolean;
  sourceResumeId: UUID | null;
  targetJobPostingId: UUID | null;
  tags: string[];
  revision: number;
  questions: CoverLetterQuestion[];
  completionPercent: number;            // floor(confirmed_count / total_count * 100), 0 if no questions
  totalWordCount: number;               // sum of all question word_counts (null treated as 0)
  createdAt: ISO8601;
  updatedAt: ISO8601 | null;
}

interface CoverLetterQuestion {
  id: UUID;
  prompt: string;
  maxChars: number | null;
  sortOrder: number;
  stage: QuestionStage;
  userContent: string | null;
  directionNotes: string | null;
  confirmedAt: ISO8601 | null;
  wordCount: number | null;
  createdAt: ISO8601;
  updatedAt: ISO8601 | null;
}

type CoverLetterStatus = 'DRAFT' | 'IN_PROGRESS' | 'COMPLETE' | 'ARCHIVED';
type QuestionStage = 'DIRECTION' | 'DRAFT' | 'REFINE' | 'CONFIRMED';
```

### 3.2 `CoverLetterSummary` (List endpoint view)

Lightweight projection for paginated list; does not include full question content.

```typescript
interface CoverLetterSummary {
  id: UUID;
  title: string;
  status: CoverLetterStatus;
  active: boolean;
  sourceResumeId: UUID | null;
  targetJobPostingId: UUID | null;
  tags: string[];
  revision: number;
  questionCount: number;
  confirmedCount: number;
  completionPercent: number;
  totalWordCount: number;
  createdAt: ISO8601;
  updatedAt: ISO8601 | null;
}
```

### 3.3 Command Value Objects

```typescript
interface CreateCoverLetter {
  title: string;                          // 1..200 chars, trimmed
  sourceResumeId?: UUID;
  targetJobPostingId?: UUID;
  tags?: string[];                        // max 10, each 1..50 chars
  questions?: CreateQuestionItem[];       // max 50 items
}

interface CreateQuestionItem {
  prompt: string;                         // 1..2000 chars
  maxChars?: number;                      // 10..50000
}

interface UpdateCoverLetter {
  coverLetterId: UUID;
  title?: string;                         // 1..200 chars if provided
  tags?: string[];                        // replaces all tags if provided
  sourceResumeId?: UUID | null;           // null explicitly unlinks
  targetJobPostingId?: UUID | null;       // null explicitly unlinks
}

interface LinkCoverLetterTarget {
  coverLetterId: UUID;
  sourceResumeId?: UUID | null;
  targetJobPostingId?: UUID | null;
}

interface SaveCoverLetterQuestionProgress {
  coverLetterId: UUID;
  questionId: UUID;
  userContent: string | null;             // null clears content (only if stage != CONFIRMED)
  directionNotes?: string | null;
  stage: QuestionStage;                   // must follow valid transition
  idempotencyKey: string;                 // client-generated, max 128 chars
}

interface CompleteCoverLetter {
  coverLetterId: UUID;
}

interface ApplyGeneratedCoverLetterDraft {
  draft: AiDraftReference;
  acceptedQuestionIds: UUID[];            // subset of draft's question IDs
  idempotencyKey: string;
}

// From component-methods.md SS 4.3
interface AiDraftReference {
  draftId: UUID;
  resourceRef: ResourceRef;
  baseRevision: number;
  operationId: UUID;
  inputHash: string;
}

interface CoverLetterCoachRequest {
  coverLetterId: UUID;
  questionId: UUID;
  directionNotes?: string;
  coachingMode: 'DIRECTION' | 'DRAFT' | 'REFINE';
  promptVersion?: string;                 // defaults to latest stable
}

interface CoverLetterQuery {
  includeArchived?: boolean;              // default false
  status?: CoverLetterStatus;
  limit?: number;                         // 1..50, default 20
  offset?: number;                        // >= 0, default 0
  orderBy?: 'updated_at' | 'created_at' | 'title';  // default updated_at DESC
}
```

### 3.4 `GeneratedCoverLetterDraft` (stream result value object)

```typescript
// Specialization of GeneratedDraft<string> for cover letter coaching
interface GeneratedCoverLetterDraft {
  draftId: UUID;
  resourceRef: ResourceRef;               // { type: 'COVER_LETTER', id: <cover_letter_id> }
  baseRevision: number;                   // revision at stream start
  operationId: UUID;                      // unique per stream invocation
  inputHash: string;                      // SHA-256 of coaching input
  expiresAt: ISO8601;                     // created_at + 24 hours
  questionId: UUID;                       // which question this draft targets
  content: string;                        // the generated text
  wordCount: number;                      // server-computed word count of content
  meta: AiInvocationMeta;
}
```

---

## 4. Entity Relationship Diagram

```
+----------+       +---------------------+       +-------------------------+
|  users   | 1---* | user_cover_letters  | 1---* | cover_letter_questions  |
|----------|       |---------------------|       |-------------------------|
| id (PK)  |       | id (PK)             |       | id (PK)                 |
|          |       | owner_id (FK->users) |       | cover_letter_id (FK)    |
|          |       | source_resume_id(FK) |       | owner_id (FK->users)    |
|          |       | target_job_post(FK)  |       | prompt                  |
|          |       | title, status, active|       | stage, user_content     |
|          |       | tags, revision       |       | word_count, sort_order  |
+----------+       +---------------------+       +-------------------------+
     |                      |
     |                      | 1---*
     |                      v
     |             +-------------------------+
     |             | cover_letter_ai_drafts  |
     +-----1---*---| (ephemeral, TTL=24h)    |
                   |-------------------------|
                   | draft_id (PK)           |
                   | owner_id (FK->users)    |
                   | cover_letter_id (FK)    |
                   | question_id (FK)        |
                   | base_revision           |
                   | operation_id (UQ)       |
                   | draft_content           |
                   | expires_at              |
                   +-------------------------+

  +---------------+                +--------------------+
  | user_resumes  | <---0..1---* | user_cover_letters  |
  |---------------|  source_resume_id   (FK, nullable)  |
  | id (PK)       |                                     |
  +---------------+                +--------------------+
                                   | user_job_postings  | <---0..1---*
                                   | id (PK)            |  target_job_posting_id
                                   +--------------------+     (FK, nullable)
```

**Cardinality Summary**:

| Relationship | Cardinality | FK Column | Delete Behavior |
|-------------|-------------|-----------|-----------------|
| users -> user_cover_letters | 1:0..* | owner_id | CASCADE |
| user_cover_letters -> cover_letter_questions | 1:0..* | cover_letter_id | CASCADE |
| user_cover_letters -> cover_letter_ai_drafts | 1:0..* | cover_letter_id | CASCADE |
| users -> cover_letter_questions | 1:0..* | owner_id (denormalized) | CASCADE |
| users -> cover_letter_ai_drafts | 1:0..* | owner_id | CASCADE |
| user_resumes -> user_cover_letters | 0..1:0..* | source_resume_id | SET NULL |
| user_job_postings -> user_cover_letters | 0..1:0..* | target_job_posting_id | SET NULL |
| cover_letter_questions -> cover_letter_ai_drafts | 1:0..* | question_id | CASCADE |

---

## 5. Invariants

### 5.1 Data Integrity Invariants

| ID | Invariant | Enforcement |
|----|-----------|-------------|
| INV-CL-01 | At most one cover letter per user has `active = true` | Partial unique index `idx_ucl_owner_active` + transaction in `setActive` |
| INV-CL-02 | `source_resume_id` must reference a resume owned by same `owner_id` | Application-layer check before write; FK ensures referential integrity |
| INV-CL-03 | `target_job_posting_id` must reference a posting owned by same `owner_id` | Application-layer check before write; FK ensures referential integrity |
| INV-CL-04 | `revision` strictly increments by 1 on every aggregate mutation | Application-layer; verified by CAS in applyGeneratedDraft |
| INV-CL-05 | `sort_order` is unique within a `cover_letter_id` | Unique index `idx_clq_cover_letter_sort` |
| INV-CL-06 | `stage = CONFIRMED` requires non-null, non-empty `user_content` | CHECK constraint `chk_clq_confirmed_content` |
| INV-CL-07 | `confirmed_at` is non-null iff `stage = CONFIRMED` | CHECK constraint `chk_clq_confirmed_at` |
| INV-CL-08 | `word_count` is always computed server-side from `user_content` | Application-layer; never accepted from client input |
| INV-CL-09 | A cover letter cannot reach COMPLETE unless question_count >= 1 and all stages are CONFIRMED | Application-layer check in `complete` command |
| INV-CL-10 | ARCHIVED cover letters cannot be set active or updated (except restore) | Application-layer status guard |
| INV-CL-11 | AI draft content never reaches `user_content` without explicit `applyGeneratedDraft` | Architectural constraint; stream writes only to `cover_letter_ai_drafts` |
| INV-CL-12 | Expired drafts (`expires_at < now()`) are rejected at apply time | Application-layer expiry check |
| INV-CL-13 | Maximum 50 questions per cover letter | Application-layer count check before `addQuestion` |
| INV-CL-14 | `tags` array contains max 10 unique elements | Application-layer validation |
| INV-CL-15 | `owner_id` on `cover_letter_questions` always matches parent `user_cover_letters.owner_id` | Set on creation from parent; never independently mutable |

### 5.2 Concurrency Invariants

| ID | Invariant | Enforcement |
|----|-----------|-------------|
| INV-CC-01 | `applyGeneratedDraft` uses compare-and-set: `draft.baseRevision == cover_letter.revision` | Explicit check + WHERE clause with revision match |
| INV-CC-02 | `setActive` atomically deactivates previous and activates target in one transaction | DB transaction; partial unique index prevents concurrent double-active |
| INV-CC-03 | Concurrent `saveQuestionProgress` on the same question: last writer wins (no CAS on question) | Acceptable by design; cover letter `revision` still increments |
| INV-CC-04 | Two concurrent `applyGeneratedDraft` with same `baseRevision`: exactly one succeeds | WHERE revision = $base ensures at most one UPDATE matches |

---

## 6. Partition and Retention Strategy

| Table | Partition Strategy | Retention | Purge Mechanism |
|-------|-------------------|-----------|-----------------|
| user_cover_letters | None (owner_id index sufficient at scale) | Indefinite (user data) | User account deletion cascades |
| cover_letter_questions | None (cover_letter_id index sufficient) | Follows parent | CASCADE from parent |
| cover_letter_ai_drafts | None at current scale; consider range partition by `expires_at` at >1M rows | 24h active + 48h buffer | Background job: `DELETE FROM cover_letter_ai_drafts WHERE expires_at < now() - interval '48 hours'` with batch limit 1000, run every 6 hours |

---

## Review

This specification defines three PostgreSQL tables with exact SQL types, CHECK constraints, foreign keys, unique/partial indexes, and JSONB type contracts. State machines are fully specified with transition tables and guards. All 15 data integrity invariants and 4 concurrency invariants are enumerated with enforcement mechanisms. Application-layer value objects match the upstream `CoverLetterApplication` interface contract from component-methods.md.

**Verdict**: READY — Opus 4.6 max quality pass
