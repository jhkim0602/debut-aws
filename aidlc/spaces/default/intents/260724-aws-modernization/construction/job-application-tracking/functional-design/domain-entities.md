# Domain Entities — job-application-tracking

## Upstream Coverage

| Artifact | Section | Key Reference |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` | UoW-07 definition, kind=service, D2 NestJS module |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-DAT (data management), NFR-MNT-005 (explicit failure) |
| Components | `inception/application-design/components.md` | U2 platform-api modular monolith |
| Component Methods | `inception/application-design/component-methods.md` | `JobPostingApplication` interface (lines 360-404), `ConfirmJobPostingDraft` (lines 622-631) |
| Services | `inception/application-design/services.md` | S2 platform-api responsibility, D2 ECS Fargate |

---

## Database Schema

All tables reside in the `job_tracking` PostgreSQL schema owned exclusively by UoW-07 within the D2 modular monolith. No other unit may issue DDL or DML against these tables.

### Table: `job_tracking.job_postings`

The aggregate root. One row per job application tracked by a user.

| Column | SQL Type | Constraints | Notes |
|---|---|---|---|
| `posting_id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Immutable after insert |
| `user_id` | `uuid NOT NULL` | `REFERENCES identity.users(user_id)` | Owning user; never reassignable |
| `company_name` | `varchar(100) NOT NULL` | `CHECK (char_length(company_name) >= 1)` | |
| `job_title` | `varchar(100) NOT NULL` | `CHECK (char_length(job_title) >= 1)` | |
| `location` | `varchar(100)` | | Free-text; nullable |
| `remote_policy` | `varchar(20) NOT NULL DEFAULT 'UNSPECIFIED'` | `CHECK (remote_policy IN ('ONSITE','HYBRID','REMOTE','UNSPECIFIED'))` | |
| `salary_min_amount` | `integer` | `CHECK (salary_min_amount > 0)` | Null when salary unknown |
| `salary_max_amount` | `integer` | `CHECK (salary_max_amount >= salary_min_amount)` | |
| `salary_currency` | `varchar(3)` | `CHECK (salary_currency ~ '^[A-Z]{3}$')` | ISO 4217 |
| `salary_period` | `varchar(10)` | `CHECK (salary_period IN ('ANNUAL','MONTHLY','HOURLY'))` | |
| `application_status` | `varchar(20) NOT NULL DEFAULT 'SAVED'` | `CHECK (application_status IN ('SAVED','APPLIED','PHONE_SCREEN','INTERVIEW','OFFER','ACCEPTED','REJECTED','WITHDRAWN','GHOSTED'))` | Free transitions |
| `application_url` | `varchar(2048)` | `CHECK (application_url ~ '^https://')` | HTTPS-only |
| `job_description_url` | `varchar(2048)` | `CHECK (job_description_url ~ '^https://')` | HTTPS-only |
| `job_description_text` | `text` | `CHECK (char_length(job_description_text) <= 20000)` | Pasted or extracted |
| `is_bookmarked` | `boolean NOT NULL DEFAULT false` | | |
| `color_label` | `varchar(30)` | `CHECK (color_label IS NULL OR color_label IN ('red-500','red-300','orange-500','orange-300','amber-500','yellow-500','lime-500','green-500','emerald-500','teal-500','cyan-500','blue-500','indigo-500','violet-500','purple-500','pink-500'))` | 16-token platform set |
| `folder_id` | `uuid` | `REFERENCES job_tracking.application_folders(folder_id) ON DELETE SET NULL` | |
| `applied_at` | `date` | | Calendar date, not timestamp |
| `deadline_at` | `date` | | Calendar date |
| `source_kind` | `varchar(20) NOT NULL` | `CHECK (source_kind IN ('MANUAL','URL_IMPORT','EXTENSION'))` | |
| `import_status` | `varchar(20) NOT NULL DEFAULT 'CONFIRMED'` | `CHECK (import_status IN ('CONFIRMED','DRAFT','REJECTED'))` | DRAFT only for URL_IMPORT |
| `import_draft_data` | `jsonb` | | Non-null only when import_status='DRAFT'; see JSONB contract below |
| `notes` | `text` | `CHECK (char_length(notes) <= 5000)` | Private user notes |
| `tags` | `varchar(30)[] NOT NULL DEFAULT '{}'` | `CHECK (array_length(tags, 1) IS NULL OR array_length(tags, 1) <= 20)` | Each element 1-30 chars |
| `status_history` | `jsonb NOT NULL DEFAULT '[]'` | | Append-only; see JSONB contract below |
| `version` | `integer NOT NULL DEFAULT 1` | `CHECK (version >= 1)` | Optimistic lock counter |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | | Immutable |
| `updated_at` | `timestamptz NOT NULL DEFAULT now()` | | Updated on every mutation |

**Indexes:**

| Name | Columns | Type | Predicate |
|---|---|---|---|
| `idx_job_postings_user_id` | `(user_id)` | B-tree | |
| `idx_job_postings_user_status` | `(user_id, application_status)` | B-tree | |
| `idx_job_postings_user_folder` | `(user_id, folder_id)` | B-tree | `WHERE folder_id IS NOT NULL` |
| `idx_job_postings_user_bookmarked` | `(user_id, is_bookmarked)` | B-tree | `WHERE is_bookmarked = true` |
| `idx_job_postings_user_import_draft` | `(user_id, import_status)` | B-tree | `WHERE import_status = 'DRAFT'` |
| `idx_job_postings_user_created` | `(user_id, created_at DESC)` | B-tree | |
| `idx_job_postings_user_updated` | `(user_id, updated_at DESC)` | B-tree | |
| `idx_job_postings_user_applied` | `(user_id, applied_at DESC NULLS LAST)` | B-tree | |
| `idx_job_postings_user_deadline` | `(user_id, deadline_at ASC NULLS LAST)` | B-tree | |
| `idx_job_postings_fts` | `(user_id, to_tsvector('simple', coalesce(company_name,'') \|\| ' ' \|\| coalesce(job_title,'') \|\| ' ' \|\| coalesce(notes,'')))` | GIN | Full-text search |

**CHECK Constraints (multi-column):**

```sql
-- import_draft_data must be non-null only when DRAFT
CONSTRAINT chk_draft_data_presence CHECK (
  (import_status = 'DRAFT' AND import_draft_data IS NOT NULL) OR
  (import_status != 'DRAFT' AND import_draft_data IS NULL)
)

-- salary fields must be all-null or currency+period+at-least-one-amount
CONSTRAINT chk_salary_consistency CHECK (
  (salary_min_amount IS NULL AND salary_max_amount IS NULL AND salary_currency IS NULL AND salary_period IS NULL) OR
  (salary_currency IS NOT NULL AND salary_period IS NOT NULL AND (salary_min_amount IS NOT NULL OR salary_max_amount IS NOT NULL))
)

-- source_kind=URL_IMPORT requires import_status in (DRAFT, CONFIRMED, REJECTED)
-- source_kind=MANUAL or EXTENSION requires import_status=CONFIRMED
CONSTRAINT chk_import_source_status CHECK (
  (source_kind = 'URL_IMPORT') OR
  (source_kind IN ('MANUAL','EXTENSION') AND import_status = 'CONFIRMED')
)
```

---

### Table: `job_tracking.application_folders`

User-defined collections for organizing postings.

| Column | SQL Type | Constraints | Notes |
|---|---|---|---|
| `folder_id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | |
| `user_id` | `uuid NOT NULL` | `REFERENCES identity.users(user_id)` | |
| `name` | `varchar(80) NOT NULL` | `CHECK (char_length(name) >= 1)` | |
| `color_label` | `varchar(30)` | Same CHECK as job_postings.color_label | |
| `sort_order` | `smallint NOT NULL DEFAULT 0` | | User-defined ordering |
| `posting_count` | `integer NOT NULL DEFAULT 0` | `CHECK (posting_count >= 0)` | Denormalized; maintained by triggers |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | | |
| `updated_at` | `timestamptz NOT NULL DEFAULT now()` | | |

**Indexes:**

| Name | Columns | Type | Predicate |
|---|---|---|---|
| `idx_folders_user_id` | `(user_id)` | B-tree | |
| `uq_folders_user_name` | `(user_id, lower(name))` | UNIQUE | Case-insensitive uniqueness |

---

### Table: `job_tracking.attachment_snapshots`

Immutable point-in-time copies of documents attached to a posting.

| Column | SQL Type | Constraints | Notes |
|---|---|---|---|
| `snapshot_id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | |
| `posting_id` | `uuid NOT NULL` | `REFERENCES job_tracking.job_postings(posting_id) ON DELETE CASCADE` | |
| `user_id` | `uuid NOT NULL` | | Denormalized for ownership queries |
| `kind` | `varchar(20) NOT NULL` | `CHECK (kind IN ('RESUME','COVER_LETTER','OTHER'))` | |
| `source_document_id` | `uuid NOT NULL` | | FK not enforced cross-module; validated at app layer |
| `source_revision` | `integer NOT NULL` | `CHECK (source_revision >= 1)` | Revision at snapshot time |
| `s3_key` | `varchar(512) NOT NULL` | | Pattern: `attachments/{posting_id}/{snapshot_id}.pdf` |
| `file_name` | `varchar(255) NOT NULL` | | Display name |
| `file_size_bytes` | `integer NOT NULL` | `CHECK (file_size_bytes > 0 AND file_size_bytes <= 20971520)` | Max 20 MB |
| `content_type` | `varchar(100) NOT NULL DEFAULT 'application/pdf'` | | MIME type |
| `snapshot_taken_at` | `timestamptz NOT NULL DEFAULT now()` | | Immutable |

**Indexes:**

| Name | Columns | Type |
|---|---|---|
| `idx_snapshots_posting_id` | `(posting_id)` | B-tree |
| `idx_snapshots_user_id` | `(user_id)` | B-tree |

---

### Table: `job_tracking.calendar_events`

Scheduled events (interviews, deadlines, follow-ups) linked to postings.

| Column | SQL Type | Constraints | Notes |
|---|---|---|---|
| `event_id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | |
| `posting_id` | `uuid NOT NULL` | `REFERENCES job_tracking.job_postings(posting_id) ON DELETE CASCADE` | |
| `user_id` | `uuid NOT NULL` | | Denormalized for calendar queries |
| `kind` | `varchar(20) NOT NULL` | `CHECK (kind IN ('INTERVIEW','DEADLINE','FOLLOW_UP','OTHER'))` | |
| `title` | `varchar(100) NOT NULL` | `CHECK (char_length(title) >= 1)` | |
| `scheduled_at` | `timestamptz NOT NULL` | | |
| `duration_minutes` | `smallint` | `CHECK (duration_minutes > 0 AND duration_minutes <= 1440)` | Max 24h |
| `location` | `varchar(255)` | | Physical address or video URL |
| `notes` | `text` | `CHECK (char_length(notes) <= 2000)` | |
| `reminder_minutes_before` | `smallint` | `CHECK (reminder_minutes_before >= 0 AND reminder_minutes_before <= 10080)` | Max 7 days |
| `is_completed` | `boolean NOT NULL DEFAULT false` | | Soft completion marker |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` | | |
| `updated_at` | `timestamptz NOT NULL DEFAULT now()` | | |

**Indexes:**

| Name | Columns | Type |
|---|---|---|
| `idx_events_posting_id` | `(posting_id)` | B-tree |
| `idx_events_user_scheduled` | `(user_id, scheduled_at)` | B-tree |
| `idx_events_user_kind_scheduled` | `(user_id, kind, scheduled_at)` | B-tree |

---

## JSONB Type Contracts

### `import_draft_data` (column on `job_postings`)

```typescript
interface ImportDraftData {
  rawUrl: string;                          // Original URL submitted; HTTPS scheme
  extractedCompanyName: string | null;     // Max 200 chars (raw extraction, pre-validation)
  extractedJobTitle: string | null;        // Max 200 chars
  extractedLocation: string | null;        // Max 200 chars
  extractedSalaryText: string | null;      // Raw salary text, max 500 chars
  extractedDeadlineText: string | null;    // Raw date text, max 100 chars
  extractedDescription: string | null;     // Truncated at 20,000 chars
  extractedAt: string;                     // ISO 8601 timestamp
  extractionSource: 'SERVER_PARSE' | 'CLIENT_PARSE' | 'MANUAL';
  extractionDurationMs: number;            // How long the extraction took
  parserVersion: string;                   // Semver of the parser that produced this
  resultHash: string;                      // SHA-256 hex of canonical JSON of extracted fields
  expiresAt: string;                       // ISO 8601; draft is eligible for cleanup after this
}
```

### `status_history` (column on `job_postings`)

```typescript
type StatusHistoryEntry = {
  previousStatus: ApplicationStatus | null; // null for initial entry
  newStatus: ApplicationStatus;
  changedAt: string;                        // ISO 8601 timestamp
  changedBy: string;                        // user_id UUID string
};

// The column value is StatusHistoryEntry[]
// Append-only: entries are never removed or mutated
// Maximum 500 entries (oldest entries are rotated to cold storage if exceeded)
```

---

## Entity Relationships

```
application_folders 1 ----< 0..* job_postings
                                  (folder_id FK, ON DELETE SET NULL)

job_postings 1 ----< 0..10 attachment_snapshots
                           (posting_id FK, ON DELETE CASCADE)

job_postings 1 ----< 0..* calendar_events
                           (posting_id FK, ON DELETE CASCADE)

identity.users 1 ----< 0..* job_postings        (user_id)
identity.users 1 ----< 0..50 application_folders (user_id)
```

Cross-module references (validated at app layer, not FK-enforced):
- `attachment_snapshots.source_document_id` references `resume_documents.document_id` or `cover_letters.letter_id` in sibling modules
- `job_postings.posting_id` is referenced by `interview_sessions.posting_id` in UoW-09 interview-runtime

---

## Lifecycle State Machines

### JobPosting Import Lifecycle

```
                    URL submitted
                         |
                         v
                    +--------+
                    | DRAFT  |
                    +--------+
                   /    |     \
          user     user  7-day
         confirms rejects timeout
                /    |       \
               v     v        v
        +-----------+  +----------+
        | CONFIRMED |  | REJECTED |
        +-----------+  +----------+
              |              |
              |         (soft-deleted;
              |          purged after 30d)
              v
        [Normal CRUD lifecycle]
```

State: `import_status` column.
- `DRAFT`: Extracted data awaiting user review. The posting fields (company_name, job_title, etc.) remain empty/default. All meaningful data is in `import_draft_data`.
- `CONFIRMED`: User confirmed or posting was created manually. Normal lifecycle.
- `REJECTED`: User explicitly rejected or system timed out. Excluded from all queries. Eligible for hard delete after 30 days.

### ApplicationStatus Lifecycle (No Enforced Transitions)

```
    SAVED <----> APPLIED <----> PHONE_SCREEN <----> INTERVIEW
      ^             ^                ^                   ^
      |             |                |                   |
      v             v                v                   v
    OFFER <----> ACCEPTED       REJECTED           WITHDRAWN
      ^                              ^                   ^
      |                              |                   |
      +------------------------------+----> GHOSTED <---+
```

All transitions are bidirectional and free. The arrows above are common paths but not constraints. Any status can move to any other status in a single operation. The status_history JSONB column records every transition for analytics and undo capability.

---

## Invariants

| ID | Invariant | Enforcement Layer |
|---|---|---|
| INV-01 | A posting is owned by exactly one user; ownership never transfers | DB NOT NULL + app layer reject |
| INV-02 | `import_draft_data` is non-null if and only if `import_status = 'DRAFT'` | DB CHECK constraint |
| INV-03 | `source_kind != 'URL_IMPORT'` implies `import_status = 'CONFIRMED'` | DB CHECK constraint |
| INV-04 | `color_label` is null or one of the 16 platform tokens | DB CHECK constraint |
| INV-05 | A user has at most 50 folders | App layer pre-check + advisory trigger |
| INV-06 | Folder names are unique per user (case-insensitive) | DB UNIQUE index on (user_id, lower(name)) |
| INV-07 | A posting has at most 10 attachment snapshots | App layer pre-check before INSERT |
| INV-08 | Attachment snapshots are immutable after creation | No UPDATE path exposed; app layer enforces |
| INV-09 | `salary_min_amount <= salary_max_amount` when both present | DB CHECK constraint |
| INV-10 | `version` increments by exactly 1 on every successful mutation | App layer CAS pattern |
| INV-11 | `status_history` is append-only; entries never deleted or mutated | App layer enforces; no history UPDATE path |
| INV-12 | `tags` array has at most 20 elements, each 1-30 chars | App layer validation pre-INSERT/UPDATE |
| INV-13 | `application_url` and `job_description_url` use HTTPS scheme | DB CHECK constraint (regex) |
| INV-14 | `folder_posting_count` equals actual count of postings referencing that folder | DB trigger or eventual reconciliation |
| INV-15 | Draft postings expire after 7 days if unconfirmed | Background cleanup job (not DB constraint) |
| INV-16 | `reminder_minutes_before` is in range [0, 10080] | DB CHECK constraint |
| INV-17 | Deleting a folder nullifies folder_id on all contained postings (never deletes postings) | DB ON DELETE SET NULL |

---

## Computed / Virtual Projections

### InterviewPrefill (read-only, not persisted)

```typescript
interface InterviewPrefill {
  postingId: string;              // UUID
  companyName: string;
  jobTitle: string;
  jobDescriptionExcerpt: string | null;  // First 1000 chars of job_description_text
  applicationStatus: ApplicationStatus;
  appliedAt: string | null;       // ISO date
  location: string | null;
  remotePolicy: RemotePolicy;
}
```

Generated on demand by `createInterviewPrefill`. No storage; no cache. The interview-runtime unit (UoW-09) consumes this at session creation time.

### JobPostingListItem (query projection)

```typescript
interface JobPostingListItem {
  postingId: string;
  companyName: string;
  jobTitle: string;
  location: string | null;
  remotePolicy: RemotePolicy;
  applicationStatus: ApplicationStatus;
  isBookmarked: boolean;
  colorLabel: string | null;
  folderId: string | null;
  folderName: string | null;       // Joined from application_folders
  appliedAt: string | null;
  deadlineAt: string | null;
  tags: string[];
  attachmentCount: number;         // COUNT from attachment_snapshots
  upcomingEventCount: number;      // COUNT from calendar_events where scheduled_at > now()
  createdAt: string;
  updatedAt: string;
}
```

### CalendarView (query projection)

```typescript
interface CalendarView {
  events: CalendarEventItem[];
  rangeStart: string;              // ISO date
  rangeEnd: string;                // ISO date
}

interface CalendarEventItem {
  eventId: string;
  postingId: string;
  companyName: string;             // Joined from job_postings
  jobTitle: string;                // Joined from job_postings
  kind: EventKind;
  title: string;
  scheduledAt: string;             // ISO 8601 timestamp
  durationMinutes: number | null;
  location: string | null;
  isCompleted: boolean;
}
```

---

## Partition and Storage Strategy

- **No table partitioning** at current scale (target < 10K postings per user, < 100K total rows).
- **JSONB columns** (`import_draft_data`, `status_history`) use TOAST compression automatically.
- **status_history rotation**: When array exceeds 500 entries (extreme edge case), oldest entries beyond the most recent 200 are archived to a separate `status_history_archive` table and removed from the JSONB column. This is a background maintenance operation.
- **Soft-delete for REJECTED drafts**: `import_status = 'REJECTED'` postings are excluded from all default queries via partial index and app-layer default filter. Hard delete runs as a scheduled cleanup after 30 days.
- **S3 lifecycle**: Attachment snapshot PDFs in `attachments/` prefix have no automatic expiration. Orphaned keys (posting hard-deleted) are cleaned by a reconciliation job comparing S3 inventory against DB.

---

## Review

All entities map directly to the `JobPostingApplication` interface from component-methods.md (lines 360-404). The `ConfirmJobPostingDraft` contract (lines 622-631) is supported by the `import_draft_data` JSONB structure including `resultHash` for integrity verification. Cross-module references (resume documents, interview sessions) are documented as app-layer validated references without hard FK enforcement, matching the modular monolith boundary strategy from services.md.

**Verdict**: READY — Opus 4.6 max quality pass
