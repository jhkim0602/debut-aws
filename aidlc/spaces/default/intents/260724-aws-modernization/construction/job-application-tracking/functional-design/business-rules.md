# Business Rules — job-application-tracking

## Upstream Coverage

| Artifact | Section | Key Reference |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` | UoW-07: client extracted value distrust, draft-confirm protocol, hash/revision/accepted fields |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-DAT (data integrity), NFR-MNT-005 (explicit failure), NFR-SEC (boundary validation) |
| Components | `inception/application-design/components.md` | U2 modular monolith, module boundary contracts |
| Component Methods | `inception/application-design/component-methods.md` | `JobPostingApplication`, `ConfirmJobPostingDraft` (resultHash, acceptedFields, baseRevision) |
| Services | `inception/application-design/services.md` | S2 platform-api, job-control delegation, D4 worker execution |

---

## URL Import Draft Protocol

### BR-JAT-01 — URL Import Creates Server-Held Draft Only

**Statement**: Submitting a job posting URL creates a `job_postings` row with `import_status = 'DRAFT'` and all extracted values stored exclusively in `import_draft_data` JSONB. No extracted value is written to any primary aggregate column.

**Rationale**: Client-extracted and server-parsed values from external URLs are inherently unreliable (HTML changes, parser errors, adversarial content). The draft protocol forces human review before data enters the canonical record.

**Scope**: `JobPostingService.startUrlImport` (app layer); `job-control` submits the parsing job.

**Pass criterion**: After URL import completes, `SELECT company_name, job_title FROM job_postings WHERE posting_id = :id` returns empty/default values; `import_draft_data->'extractedCompanyName'` contains the parsed value.

**Fail criterion**: Any extracted value appears in a primary column before `confirmImportedDraft` is called.

---

### BR-JAT-02 — Client-Extracted Values Are Never Trusted

**Statement**: All values in `import_draft_data` regardless of `extractionSource` (SERVER_PARSE, CLIENT_PARSE, MANUAL) are treated as untrusted input. The confirmation step applies the same validation rules as manual posting creation to the user's accepted fields.

**Rationale**: Even server-parsed content may contain XSS payloads, excessively long strings, or semantically incorrect data. The trust boundary is the user confirmation action, not the extraction source.

**Scope**: `JobPostingService.confirmImportedDraft` validation logic.

**Pass criterion**: A `confirmImportedDraft` request with `extractedCompanyName` containing `<script>alert(1)</script>` is rejected with field validation error (exceeds allowed character set or length) before reaching the database.

**Fail criterion**: A draft confirmation succeeds without running the same validation applied to `createJobPosting` manual flow.

---

### BR-JAT-03 — Confirmation Requires Result Hash Match

**Statement**: `confirmImportedDraft` requires a `resultHash` (SHA-256 of the canonical JSON of extracted fields as stored in the job result) that matches the hash stored in `import_draft_data.resultHash`. If the hash does not match, the confirmation is rejected with `409 RESULT_HASH_MISMATCH`.

**Rationale**: Prevents confirming a stale or tampered draft. Ensures the user is reviewing exactly the data the server extracted, not a modified version injected by a compromised client.

**Scope**: `JobPostingService.confirmImportedDraft` pre-condition check.

**Pass criterion**: Confirmation with correct hash succeeds; confirmation with any altered hash returns 409.

**Fail criterion**: Confirmation proceeds without hash comparison, or accepts a mismatched hash.

---

### BR-JAT-04 — Confirmation Merges Only Accepted Fields

**Statement**: The `acceptedFields` array in `ConfirmJobPostingDraft` declares which draft fields the user wants to promote to the aggregate. Only listed fields are written to primary columns. Unlisted fields remain unset (null). The merge is atomic within a single transaction.

**Rationale**: Partial acceptance allows users to keep reliable fields (e.g., company name) while discarding unreliable ones (e.g., salary text that parsed incorrectly).

**Scope**: `JobPostingService.confirmImportedDraft` merge logic.

**Pass criterion**: Confirming with `acceptedFields: ['companyName', 'jobTitle']` writes those two fields and leaves `location`, `salary_*`, `deadline_at` as null even if `import_draft_data` had values for them.

**Fail criterion**: All extracted fields are written regardless of `acceptedFields` contents.

---

### BR-JAT-05 — Draft PATCH Mode Requires Base Revision CAS

**Statement**: When `ConfirmJobPostingDraft.target.mode = 'PATCH'`, the operation applies accepted fields to an existing confirmed posting. It requires `baseRevision` matching the posting's current `version`. If mismatched, returns `409 VERSION_MISMATCH`.

**Rationale**: PATCH mode allows re-importing a URL for an existing posting (e.g., job description updated). CAS prevents lost updates from concurrent edits.

**Scope**: `JobPostingService.confirmImportedDraft` PATCH path.

**Pass criterion**: PATCH with stale `baseRevision` returns 409 and does not modify the posting.

**Fail criterion**: PATCH overwrites concurrent changes silently.

---

### BR-JAT-06 — Draft Expiration After 7 Days

**Statement**: Draft postings (`import_status = 'DRAFT'`) whose `import_draft_data.expiresAt` has passed are transitioned to `import_status = 'REJECTED'` by a scheduled cleanup process. The cleanup runs at minimum once per hour.

**Rationale**: Prevents accumulation of abandoned drafts that consume storage and appear in draft management views.

**Scope**: Background scheduled task (EventBridge Scheduler triggering platform-api endpoint or direct DB operation).

**Pass criterion**: A draft created 8 days ago without confirmation has `import_status = 'REJECTED'` after cleanup runs.

**Fail criterion**: Expired drafts remain in DRAFT status indefinitely.

---

### BR-JAT-07 — Rejected Drafts Hard-Deleted After 30 Days

**Statement**: Postings with `import_status = 'REJECTED'` and `updated_at` older than 30 days are permanently deleted (hard DELETE) by the cleanup process. Associated S3 attachment keys (if any) are also purged.

**Rationale**: GDPR/data-minimization principle; rejected drafts have no user value and should not persist indefinitely.

**Scope**: Background scheduled cleanup.

**Pass criterion**: A rejected posting older than 30 days is absent from `job_postings` table after cleanup.

**Fail criterion**: Rejected postings accumulate without bound.

---

## Data Validation and Trust Boundary

### BR-JAT-08 — URL Fields Require HTTPS Scheme

**Statement**: `application_url` and `job_description_url` must use the `https://` scheme. HTTP, FTP, data:, javascript:, and all other schemes are rejected with `422 INVALID_URL_SCHEME`.

**Rationale**: Prevents open-redirect attacks, mixed-content warnings, and SSRF vectors. The API does not follow redirects or validate destination liveness.

**Scope**: Input validation layer for `createJobPosting`, `updateJobPosting`, `confirmImportedDraft`.

**Pass criterion**: `http://example.com/job` is rejected; `https://example.com/job` is accepted.

**Fail criterion**: A non-HTTPS URL is stored in the database.

---

### BR-JAT-09 — Color Label Restricted to Platform Token Set

**Statement**: `color_label` must be null or exactly one of the 16 platform-defined tokens: `red-500`, `red-300`, `orange-500`, `orange-300`, `amber-500`, `yellow-500`, `lime-500`, `green-500`, `emerald-500`, `teal-500`, `cyan-500`, `blue-500`, `indigo-500`, `violet-500`, `purple-500`, `pink-500`. Arbitrary values are rejected with `422 INVALID_COLOR_LABEL`.

**Rationale**: UI consistency; prevents CSS injection; allows frontend to map tokens to design system colors without sanitization.

**Scope**: Input validation + DB CHECK constraint.

**Pass criterion**: Sending `color_label: "#ff0000"` or `color_label: "my-custom"` returns 422.

**Fail criterion**: An arbitrary string is stored in `color_label`.

---

### BR-JAT-10 — Tags Array Constraints

**Statement**: The `tags` array must have at most 20 elements. Each element must be 1-30 characters, contain only alphanumeric characters, hyphens, and spaces (no HTML, no control characters). Duplicates (case-insensitive) are silently deduplicated.

**Rationale**: Prevents unbounded storage, injection payloads in tag values, and confusing duplicate tags.

**Scope**: Input validation for create/update operations.

**Pass criterion**: Submitting 21 tags returns 422; submitting `["React", "react"]` stores `["React"]`; submitting `["<script>"]` returns 422.

**Fail criterion**: Tags with special characters or exceeding limits are stored.

---

## Authorization and Ownership

### BR-JAT-11 — Strict User Ownership Isolation

**Statement**: Every query and mutation on `job_postings`, `application_folders`, `attachment_snapshots`, and `calendar_events` must include `user_id = :authenticatedUserId` in the WHERE clause. Cross-user access is never permitted regardless of role.

**Rationale**: Job application data is inherently private. There is no admin, manager, or shared-workspace access model for this data.

**Scope**: All repository methods; enforced at app-layer query construction.

**Pass criterion**: User A cannot read, update, or delete User B's posting even by guessing the UUID.

**Fail criterion**: A request without ownership filter returns another user's data.

---

### BR-JAT-12 — Folder Operations Require Same-User Ownership

**Statement**: When a posting is assigned to a folder (`folder_id`), the service verifies that both the posting and the folder belong to the same authenticated user. Cross-user folder assignment is rejected with `403 FORBIDDEN`.

**Rationale**: Prevents data leakage through folder sharing vectors.

**Scope**: `JobPostingService.update` and `moveFolder` operations.

**Pass criterion**: Assigning User A's posting to User B's folder returns 403.

**Fail criterion**: The assignment succeeds, creating a cross-user reference.

---

## Capacity and Resource Limits

### BR-JAT-13 — Maximum 50 Folders Per User

**Statement**: A user may own at most 50 `application_folders`. Attempting to create a 51st returns `422 FOLDER_LIMIT_EXCEEDED`.

**Rationale**: Prevents unbounded folder proliferation; keeps folder-related queries efficient. 50 folders is generous for any realistic job search workflow.

**Scope**: `JobPostingService.createFolder` pre-check.

**Pass criterion**: User with 50 folders receives 422 on folder creation; user with 49 succeeds.

**Fail criterion**: 51st folder is created.

---

### BR-JAT-14 — Maximum 10 Attachment Snapshots Per Posting

**Statement**: Each posting may have at most 10 `attachment_snapshots`. Attempting to create an 11th returns `422 ATTACHMENT_LIMIT_EXCEEDED`.

**Rationale**: Storage cost control; 10 snapshots per posting covers multiple resume versions and cover letters across interview rounds.

**Scope**: `JobPostingService.manageAttachment` (ADD operation) pre-check.

**Pass criterion**: Posting with 10 snapshots rejects new attachment creation with 422.

**Fail criterion**: 11th snapshot is created.

---

### BR-JAT-15 — Attachment Snapshot Immutability

**Statement**: Once created, an `attachment_snapshot` record and its corresponding S3 object are immutable. No update or in-place replacement operation exists. Deletion is the only removal path.

**Rationale**: Snapshots are historical records of what was submitted. Mutating them would break audit trail and potentially corrupt interview context that references them.

**Scope**: No UPDATE path exposed in the service or repository.

**Pass criterion**: No API endpoint or service method allows modifying snapshot metadata or replacing the S3 object.

**Fail criterion**: An UPDATE to `attachment_snapshots` row succeeds.

---

### BR-JAT-16 — Attachment Source Revision Validation

**Statement**: Creating an attachment snapshot requires that `source_document_id` exists, belongs to the same user, and that `source_revision` matches the document's current version. A stale revision returns `409 STALE_SOURCE_REVISION`.

**Rationale**: Ensures the snapshot captures exactly the version the user intended, preventing accidental snapshots of in-progress edits.

**Scope**: `JobPostingService.manageAttachment` cross-module validation (calls resume-document or cover-letter-authoring module).

**Pass criterion**: Snapshot creation with `source_revision: 3` when document is at revision 5 returns 409.

**Fail criterion**: Snapshot is created with a stale revision without error.

---

## Status Transitions

### BR-JAT-17 — Free Status Transitions (No State Machine Enforcement)

**Statement**: `application_status` may transition from any value to any other value in a single operation. There is no enforced state graph. The system records transitions but does not block them.

**Rationale**: Real-world job searches are non-linear. Rejections get reversed, withdrawn applications get re-opened, ghosted applications receive late responses. Enforcing a linear state machine would create constant friction.

**Scope**: `JobPostingService.changeStatus` — only validates the new value is a valid enum member.

**Pass criterion**: Transitioning from `REJECTED` to `INTERVIEW` succeeds.

**Fail criterion**: Any transition is rejected based on the current status value.

---

### BR-JAT-18 — Status Change Audit Trail

**Statement**: Every `application_status` change appends an entry to the `status_history` JSONB array with `previousStatus`, `newStatus`, `changedAt` (server timestamp), and `changedBy` (user_id). This append is atomic with the status field update within the same CAS operation.

**Rationale**: Enables analytics (time-in-stage, conversion funnel), undo UX, and audit compliance.

**Scope**: `JobPostingService.changeStatus` transaction boundary.

**Pass criterion**: After changing status from APPLIED to INTERVIEW, `status_history` contains a new entry with both values and a server-generated timestamp.

**Fail criterion**: Status changes without corresponding history entry; history contains client-supplied timestamp.

---

## Concurrency

### BR-JAT-19 — Optimistic Locking via Version Counter

**Statement**: Every mutation to `job_postings` uses compare-and-set on the `version` column. The UPDATE WHERE clause includes `version = :expectedVersion`. If zero rows are affected, the operation returns `409 VERSION_MISMATCH` without retry.

**Rationale**: Prevents lost updates when multiple browser tabs or devices modify the same posting concurrently.

**Scope**: All UPDATE operations on `job_postings` in the repository layer.

**Pass criterion**: Two concurrent updates with the same version — first succeeds, second returns 409.

**Fail criterion**: Both updates succeed, and one change is lost.

---

### BR-JAT-20 — Folder Posting Count Eventual Consistency

**Statement**: The `posting_count` on `application_folders` is maintained by a database trigger or application-layer increment/decrement. In the event of a crash between posting update and count update, a reconciliation query (`SELECT count(*) FROM job_postings WHERE folder_id = :folderId`) corrects the count. The count is advisory for UI display and never used for authorization decisions.

**Rationale**: Denormalized counts improve list query performance but must not create hard invariant violations on failure.

**Scope**: DB trigger or repository layer; reconciliation in background cleanup.

**Pass criterion**: After crash recovery, folder counts match actual posting counts within one cleanup cycle.

**Fail criterion**: Permanently incorrect counts that cause incorrect UI or authorization failures.

---

## Search and Query

### BR-JAT-21 — Default Query Excludes Drafts and Rejected

**Statement**: All list and search endpoints default to `WHERE import_status = 'CONFIRMED'` unless the caller explicitly requests `importStatus: 'DRAFT'` or `importStatus: 'REJECTED'`. This applies to both the REST list endpoint and full-text search.

**Rationale**: Unconfirmed drafts and rejected imports are noise for the primary job tracking workflow. They appear only in the dedicated "pending imports" or "rejected" views.

**Scope**: Repository query builder default filter.

**Pass criterion**: `GET /postings` without import_status filter returns only CONFIRMED postings.

**Fail criterion**: DRAFT or REJECTED postings appear in default listing.

---

### BR-JAT-22 — Full-Text Search is User-Scoped

**Statement**: Full-text search operates exclusively within the authenticated user's postings. The search index (GIN on tsvector) is always queried with `user_id = :userId` as a leading filter condition.

**Rationale**: No cross-user search exists; prevents information leakage even if the index structure is shared.

**Scope**: Search repository method.

**Pass criterion**: User A's search query never returns User B's postings regardless of matching text content.

**Fail criterion**: A search without user_id filter returns cross-user results.

---

## Integration Boundaries

### BR-JAT-23 — No Direct Job Table Write (Delegation to job-control)

**Statement**: URL import parsing is a long-running operation delegated to `job-control` (UoW-08). This unit submits a job request via the `JobApplication.submit` interface and polls or receives the result. It never writes to the `jobs` table directly.

**Rationale**: UoW-08 owns the job lifecycle (outbox, SQS relay, DLQ, idempotency). Bypassing it would create duplicate state and miss operational guarantees.

**Scope**: `JobPostingService.startUrlImport` — delegates to `JobApplication.submit`.

**Pass criterion**: URL import creates a record in the jobs table via job-control's submit interface, not via direct INSERT.

**Fail criterion**: `job-application-tracking` module INSERTs into `job_control.jobs` table.

---

### BR-JAT-24 — No Resume/Cover-Letter Content Ownership

**Statement**: This unit references resume and cover-letter documents by ID for attachment snapshots but never reads, modifies, or caches their content. Cross-module calls are limited to existence/revision verification.

**Rationale**: Content ownership belongs to `resume-document` (UoW-04) and `cover-letter-authoring` (UoW-05). Duplicating content would create sync issues.

**Scope**: `JobPostingService.manageAttachment` cross-module call.

**Pass criterion**: Attachment creation calls a read-only verification port on the source module; never calls update or content endpoints.

**Fail criterion**: This module stores resume/cover-letter content outside the immutable S3 snapshot.

---

### BR-JAT-25 — Interview Prefill is Read-Only Projection

**Statement**: `createInterviewPrefill` generates a computed view from posting data. It does not modify posting state, create side effects, or emit events. The interview-runtime unit (UoW-09) consumes this at session creation time.

**Rationale**: Prefill is a query, not a command. It must not create coupling that prevents independent evolution of either module.

**Scope**: `JobPostingService.createInterviewPrefill`.

**Pass criterion**: Calling the prefill endpoint 100 times produces identical results (idempotent read) with no posting version increment or event emission.

**Fail criterion**: Prefill call modifies posting state or emits domain events.

---

## Review

25 rules covering: URL import protocol (BR-JAT-01 through BR-JAT-07), data validation (BR-JAT-08 through BR-JAT-10), authorization (BR-JAT-11, BR-JAT-12), capacity limits (BR-JAT-13 through BR-JAT-16), status transitions (BR-JAT-17, BR-JAT-18), concurrency (BR-JAT-19, BR-JAT-20), search (BR-JAT-21, BR-JAT-22), and integration boundaries (BR-JAT-23 through BR-JAT-25). Each rule has statement, rationale, scope, and testable pass/fail criteria.

**Verdict**: READY — Opus 4.6 max quality pass
