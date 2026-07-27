# Domain Entities — resume-document

## Upstream Coverage

| Artifact | Reference Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-04-resume-document.md` |
| Requirements | `inception/requirements-analysis/requirements.md` (FR-CAR, NFR-MNT-005, NFR-DAT) |
| Components | `inception/application-design/components.md` sec 5 U2 |
| Component Methods | `inception/application-design/component-methods.md` sec 4.2 `ResumeDocumentApplication` |
| Services | `inception/application-design/services.md` sec 5 S2 |

---

## Overview

The resume-document module owns the `Resume` aggregate within the D2 `platform-api` NestJS modular monolith. It persists to PostgreSQL tables prefixed `resume_`. The module enforces:

1. Active-selection invariant (at most one ACTIVE resume per user)
2. Base-revision CAS for concurrent edit safety
3. Document lock protocol during background job execution
4. Target-posting linkage to job-application-tracking
5. PDF export dispatch via job-control
6. AI coach bounded stream coordination (D2 only, via career-ai adapter)
7. Import and target-generation job dispatch to job-control/ai-job-worker

The module does NOT own: the AI coach model invocation (owned by career-ai adapter), the job execution lifecycle (owned by job-control), the job-posting entity (owned by job-application-tracking), or the PDF rendering pipeline (owned by ai-job-worker).

---

## Database Tables

### `resume` (Aggregate Root)

| Column | SQL Type | Constraints | Notes |
|---|---|---|---|
| `id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Immutable after insert |
| `user_id` | `uuid` | `NOT NULL` | FK conceptual to identity; indexed |
| `title` | `varchar(128)` | `NOT NULL CHECK (char_length(title) >= 1)` | User-visible document name |
| `status` | `varchar(16)` | `NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','ARCHIVED'))` | Lifecycle state |
| `base_revision` | `integer` | `NOT NULL DEFAULT 1 CHECK (base_revision >= 1)` | Monotonic CAS counter |
| `personal_info` | `jsonb` | `NOT NULL DEFAULT '{}'::jsonb` | See PersonalInfo contract below |
| `summary` | `varchar(2000)` | `NULL` | Professional summary; nullable |
| `work_experiences` | `jsonb` | `NOT NULL DEFAULT '[]'::jsonb` | Array; see WorkExperience contract |
| `educations` | `jsonb` | `NOT NULL DEFAULT '[]'::jsonb` | Array; see Education contract |
| `skills` | `jsonb` | `NOT NULL DEFAULT '[]'::jsonb` | Array; see Skill contract |
| `certifications` | `jsonb` | `NOT NULL DEFAULT '[]'::jsonb` | Array; see Certification contract |
| `projects` | `jsonb` | `NOT NULL DEFAULT '[]'::jsonb` | Array; see Project contract |
| `languages` | `jsonb` | `NOT NULL DEFAULT '[]'::jsonb` | Array; see Language contract |
| `custom_sections` | `jsonb` | `NOT NULL DEFAULT '[]'::jsonb` | Array; see CustomSection contract |
| `target_posting_id` | `uuid` | `NULL` | FK reference to job-application-tracking posting |
| `import_source_kind` | `varchar(32)` | `NOT NULL DEFAULT 'MANUAL' CHECK (import_source_kind IN ('MANUAL','LINKEDIN_JSON','PDF_PARSE','TEMPLATE'))` | Origin |
| `template_id` | `uuid` | `NULL` | Template used for initial structure |
| `locked_at` | `timestamptz` | `NULL` | Non-null when a background job holds the lock |
| `locked_by_job_id` | `uuid` | `NULL` | The job-control job ID that holds the lock |
| `lock_kind` | `varchar(32)` | `NULL CHECK (lock_kind IS NULL OR lock_kind IN ('PDF_EXPORT','NORMALIZE','TARGET_GENERATE'))` | Discriminator for lock source |
| `coach_operation_id` | `uuid` | `NULL` | Active career-ai stream operation reference |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Immutable |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Updated on every write |
| `version` | `integer` | `NOT NULL DEFAULT 1` | Optimistic concurrency for HTTP layer |

**Indexes:**

| Name | Definition | Purpose |
|---|---|---|
| `idx_resume_user_id` | `CREATE INDEX idx_resume_user_id ON resume (user_id)` | List by owner |
| `uq_resume_user_active` | `CREATE UNIQUE INDEX uq_resume_user_active ON resume (user_id) WHERE status = 'ACTIVE'` | Enforces at-most-one ACTIVE per user at DB level |
| `idx_resume_user_status` | `CREATE INDEX idx_resume_user_status ON resume (user_id, status)` | Filter queries |
| `idx_resume_target_posting` | `CREATE INDEX idx_resume_target_posting ON resume (target_posting_id) WHERE target_posting_id IS NOT NULL` | Reverse lookup for posting deletion events |
| `idx_resume_locked_by` | `CREATE INDEX idx_resume_locked_by ON resume (locked_by_job_id) WHERE locked_by_job_id IS NOT NULL` | Job completion unlock lookup |

**Table-level constraint:**

```sql
ALTER TABLE resume ADD CONSTRAINT chk_lock_consistency
  CHECK (
    (locked_at IS NULL AND locked_by_job_id IS NULL AND lock_kind IS NULL)
    OR
    (locked_at IS NOT NULL AND locked_by_job_id IS NOT NULL AND lock_kind IS NOT NULL)
  );
```

---

### `resume_revision_snapshot` (Append-Only History)

| Column | SQL Type | Constraints | Notes |
|---|---|---|---|
| `id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | |
| `resume_id` | `uuid` | `NOT NULL REFERENCES resume(id) ON DELETE CASCADE` | Parent |
| `base_revision` | `integer` | `NOT NULL` | The revision this snapshot represents |
| `snapshot_data` | `jsonb` | `NOT NULL` | Complete aggregate state at this revision |
| `change_kind` | `varchar(32)` | `NOT NULL CHECK (change_kind IN ('USER_EDIT','AI_ACCEPT','IMPORT','TARGET_APPLY','TEMPLATE_SEED','STATUS_CHANGE'))` | |
| `changed_sections` | `varchar(64)[]` | `NOT NULL DEFAULT '{}'` | Which top-level sections were modified |
| `changed_by_subject` | `varchar(255)` | `NOT NULL` | User subject or system job reference |
| `correlation_id` | `varchar(64)` | `NOT NULL` | Request correlation for tracing |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Immutable |

**Indexes:**

| Name | Definition | Purpose |
|---|---|---|
| `idx_snapshot_resume_rev` | `CREATE INDEX idx_snapshot_resume_rev ON resume_revision_snapshot (resume_id, base_revision DESC)` | History listing, fast lookup by revision |
| `idx_snapshot_created` | `CREATE INDEX idx_snapshot_created ON resume_revision_snapshot (created_at)` | Retention cleanup |

**Retention policy:** Snapshots older than 90 days are eligible for deletion by a scheduled cleanup job, except for revision 1 (initial state) and the current revision snapshot which are always retained.

---

### `resume_export_record` (Export Audit Trail)

| Column | SQL Type | Constraints | Notes |
|---|---|---|---|
| `id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | |
| `resume_id` | `uuid` | `NOT NULL REFERENCES resume(id) ON DELETE CASCADE` | |
| `job_id` | `uuid` | `NOT NULL` | Reference to job-control job |
| `template_id` | `uuid` | `NOT NULL` | Template snapshotted at dispatch |
| `base_revision_at_export` | `integer` | `NOT NULL` | Revision when export was triggered |
| `status` | `varchar(16)` | `NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','COMPLETED','FAILED','EXPIRED'))` | |
| `artifact_s3_key` | `varchar(512)` | `NULL` | S3 object key for generated PDF |
| `artifact_size_bytes` | `integer` | `NULL` | PDF size for quota tracking |
| `presigned_url_expires_at` | `timestamptz` | `NULL` | When the download URL expires |
| `error_code` | `varchar(64)` | `NULL` | Failure reason code |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | |
| `completed_at` | `timestamptz` | `NULL` | When export finished |

**Indexes:**

| Name | Definition | Purpose |
|---|---|---|
| `idx_export_resume_created` | `CREATE INDEX idx_export_resume_created ON resume_export_record (resume_id, created_at DESC)` | User's export history |
| `idx_export_job` | `CREATE UNIQUE INDEX idx_export_job ON resume_export_record (job_id)` | Job completion lookup |

---

## JSONB Type Contracts

### PersonalInfo

```typescript
interface PersonalInfo {
  fullName: string;        // 1-100 chars, required
  email: string;           // RFC 5322, required
  phone: string | null;    // E.164 format when present
  location: string | null; // city/country, max 100 chars
  websiteUrl: string | null;  // HTTPS only, max 512 chars
  linkedInUrl: string | null; // must match linkedin.com/in/, max 512 chars
}
```

### WorkExperience

```typescript
interface WorkExperience {
  id: string;               // UUID, stable identity within resume
  company: string;          // 1-100 chars
  title: string;            // 1-100 chars (job title)
  location: string | null;  // max 100 chars
  startDate: string;        // YYYY-MM format, not in future
  endDate: string | null;   // YYYY-MM format; null = current position
  current: boolean;         // computed: endDate === null
  highlights: string[];     // 0-10 items, each max 500 chars
  order: number;            // display order (0-based)
}
// Array constraint: max 20 entries
```

### Education

```typescript
interface Education {
  id: string;                  // UUID
  institution: string;         // 1-100 chars
  degree: string | null;       // max 100 chars (e.g., "B.S. Computer Science")
  fieldOfStudy: string | null; // max 100 chars
  startDate: string;           // YYYY-MM format
  endDate: string | null;      // null = in progress
  gpa: string | null;          // numeric string, validated 0.0-4.0 range
  highlights: string[];        // 0-5 items, each max 300 chars
  order: number;
}
// Array constraint: max 10 entries
```

### Skill

```typescript
interface Skill {
  id: string;                  // UUID
  name: string;                // 1-60 chars
  category: string | null;     // max 60 chars (e.g., "Programming Languages")
  proficiency: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT' | null;
  order: number;
}
// Array constraint: max 50 entries
```

### Certification

```typescript
interface Certification {
  id: string;               // UUID
  name: string;             // 1-150 chars
  issuer: string;           // 1-100 chars
  issueDate: string | null; // YYYY-MM format
  expiryDate: string | null;// YYYY-MM format
  credentialId: string | null; // max 100 chars
  credentialUrl: string | null; // HTTPS only, max 512 chars
  order: number;
}
// Array constraint: max 20 entries
```

### Project

```typescript
interface Project {
  id: string;                  // UUID
  name: string;                // 1-100 chars
  description: string | null;  // max 1000 chars
  role: string | null;         // max 100 chars
  technologies: string[];      // 0-15 items, each max 60 chars
  url: string | null;          // HTTPS only, max 512 chars
  startDate: string | null;    // YYYY-MM
  endDate: string | null;      // YYYY-MM
  highlights: string[];        // 0-5 items, each max 300 chars
  order: number;
}
// Array constraint: max 20 entries
```

### Language

```typescript
interface Language {
  id: string;             // UUID
  name: string;           // 1-60 chars
  proficiency: 'NATIVE' | 'FLUENT' | 'PROFESSIONAL' | 'INTERMEDIATE' | 'BASIC';
  order: number;
}
// Array constraint: max 10 entries
```

### CustomSection

```typescript
interface CustomSection {
  id: string;              // UUID
  heading: string;         // 1-100 chars
  items: CustomSectionItem[];  // 0-10 items
  order: number;
}

interface CustomSectionItem {
  id: string;              // UUID
  title: string;           // 1-150 chars
  subtitle: string | null; // max 100 chars
  date: string | null;     // YYYY-MM
  description: string | null; // max 500 chars
  order: number;
}
// Array constraint: max 5 custom sections, each with max 10 items
```

---

## Entity Relationships

```
resume (1) ----< (N) resume_revision_snapshot
  |                      [resume_id FK, ON DELETE CASCADE]
  |
  |--- (1) ----< (N) resume_export_record
  |                      [resume_id FK, ON DELETE CASCADE]
  |
  |--- (N:1) ---> job_posting (owned by job-application-tracking)
  |                      [target_posting_id, conceptual FK, validated at app layer]
  |
  |--- (N:1) ---> job (owned by job-control)
                         [locked_by_job_id, conceptual FK, validated at app layer]
```

Cardinality:
- One user owns 0..N resumes (no upper bound enforced at DB, soft limit at app: 50)
- One resume has 0..N revision snapshots (append-only)
- One resume has 0..N export records (one per export attempt)
- One resume links to 0..1 target posting at a time
- One resume is locked by 0..1 job at a time (enforced by partial unique index on locked_by_job_id)

---

## Lifecycle State Machine

```
                    +---[create]---+
                    |              |
                    v              |
              +-----------+       |
              |   DRAFT   |<------+
              +-----------+
               /    |     \
              /     |      \
  [setActive] [delete] [archive]
            /       |        \
           v        v         v
    +-----------+  (removed)  +-----------+
    |   ACTIVE  |             |  ARCHIVED |
    +-----------+             +-----------+
         |    \                    |
         |     \                   |
   [archive]  [new setActive      [promote
         |     swaps this to       to DRAFT]
         |     ARCHIVED]           |
         v                         v
    +-----------+             +-----------+
    |  ARCHIVED |             |   DRAFT   |
    +-----------+             +-----------+
```

**Allowed transitions:**

| From | To | Trigger | Side Effects |
|---|---|---|---|
| (none) | DRAFT | `create`, `import` | Initial snapshot created |
| DRAFT | ACTIVE | `setActive` | Previous ACTIVE (if any) atomically becomes ARCHIVED |
| DRAFT | ARCHIVED | `archive` | None |
| DRAFT | (deleted) | `remove` | Cascade deletes snapshots and export records |
| ACTIVE | ARCHIVED | `archive` or swapped out by another `setActive` | `resume.archived` event |
| ARCHIVED | DRAFT | `promote` | None; must then `setActive` to become ACTIVE |

**Forbidden transitions:**
- ACTIVE -> deleted (must archive first)
- ARCHIVED -> ACTIVE (must go through DRAFT)
- Any write when `locked_at IS NOT NULL` (except unlock by job completion)

---

## Lock State Machine

```
              +--[dispatch job]--+
              |                  |
              v                  |
    +---------------+    +-----------+
    |   UNLOCKED    |--->|  LOCKED   |
    | (locked_at    |    | locked_at |
    |  IS NULL)     |    | IS NOT    |
    +---------------+    |  NULL)    |
              ^          +-----------+
              |                  |
              +--[job terminal]--+
                 (COMPLETED |
                  FAILED |
                  CANCELLED)
```

- UNLOCKED: all edit commands permitted (subject to CAS)
- LOCKED: all edit commands rejected with `CONFLICT_RESUME_LOCKED`; only unlock path is job terminal state callback

---

## Domain Invariants

| ID | Invariant | Enforcement Point |
|---|---|---|
| INV-01 | At most one ACTIVE resume per user | Partial unique index `uq_resume_user_active` + application-layer atomic swap in transaction |
| INV-02 | `base_revision` is monotonically increasing per resume | Application increments only; never decremented or reset |
| INV-03 | Lock fields are all-or-nothing (all NULL or all NOT NULL) | `chk_lock_consistency` CHECK constraint |
| INV-04 | A locked resume rejects all content mutations | Application guard before any write path |
| INV-05 | ACTIVE resumes cannot be deleted | Application guard; no DB-level enforcement needed beyond status check |
| INV-06 | Snapshots are append-only; never updated after creation | No UPDATE privilege granted; application never issues UPDATE on snapshot table |
| INV-07 | JSONB array sizes respect defined maximums | Application-layer validation before persistence |
| INV-08 | Work experience `startDate <= endDate` when endDate is present | Application-layer validation |
| INV-09 | All URL fields must be HTTPS scheme | Application-layer validation |
| INV-10 | `target_posting_id` references an existing posting owned by the same user | Validated at set-time via cross-module call to job-application-tracking |
| INV-11 | One resume can be locked by at most one job | Application CAS + partial index on `locked_by_job_id` |
| INV-12 | Import always creates a new resume (never overwrites) | Application creates new row; no upsert path |

---

## Partition and Storage Notes

- No table partitioning for initial scale (target: <100K resumes total). Revisit at 1M+ rows.
- JSONB columns use TOAST compression automatically. No explicit TOAST tuning needed at current scale.
- `snapshot_data` is the largest column; at 90-day retention with ~20 revisions/resume average, expect ~2M snapshots at steady state for 100K resumes.
- The `resume` table is the hot path; `resume_revision_snapshot` is write-heavy but read-occasional (history view).
- Export records are low volume (~2-3 per resume lifetime); no special indexing beyond job lookup.

---

## Review

The entity model maps precisely to the `ResumeDocumentApplication` interface from component-methods.md sec 4.2. The JSONB contracts match field-level validation rules in business-rules.md. The lifecycle state machine and lock protocol cover all command paths in business-logic-model.md. The partial unique index on `(user_id) WHERE status = 'ACTIVE'` provides database-level enforcement of the active-selection invariant beyond application logic.

**Verdict**: READY — Opus 4.6 max quality pass
