# Business Rules — resume-document

## Upstream Coverage

| Artifact | Reference Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-04-resume-document.md` |
| Requirements | `inception/requirements-analysis/requirements.md` (FR-CAR, NFR-MNT-005, NFR-DAT) |
| Components | `inception/application-design/components.md` sec 5 U2 |
| Component Methods | `inception/application-design/component-methods.md` sec 4.2 `ResumeDocumentApplication` |
| Services | `inception/application-design/services.md` sec 5 S2 (resume-document module) |

---

## Active-Selection Invariant

**BR-RD-01 — At Most One ACTIVE Resume per User**

- **Statement**: A user may have at most one resume with `status = 'ACTIVE'` at any point in time. Setting a second resume to ACTIVE atomically archives the currently-active resume within the same database transaction.
- **Rationale**: The ACTIVE resume is the user's canonical document linked to applications and exports. Ambiguity over which resume is "primary" creates UX confusion and data integrity issues with downstream systems (job-application-tracking, portfolio).
- **Scope**: Enforced by the `ResumeDocumentService.setActive()` method within a serializable transaction AND the partial unique index `uq_resume_user_active` as a safety net.
- **Pass criterion**: After `setActive(resumeB)`, `SELECT count(*) FROM resume WHERE user_id = :uid AND status = 'ACTIVE'` returns exactly 1, and that row is `resumeB`.
- **Fail criterion**: Two rows with `status = 'ACTIVE'` for the same `user_id` exist simultaneously, or the transaction commits with the old ACTIVE resume still marked ACTIVE.

**BR-RD-02 — ACTIVE Resume Cannot Be Deleted**

- **Statement**: A `DELETE` command against a resume with `status = 'ACTIVE'` is rejected with error code `CONFLICT_ACTIVE_CANNOT_DELETE`. The user must first archive or swap the active designation.
- **Rationale**: Accidental deletion of the primary career document could cascade to broken job-application links and lost export history.
- **Scope**: Enforced by `ResumeDocumentService.remove()` pre-condition check.
- **Pass criterion**: `remove()` on an ACTIVE resume returns `Result.err` with code `CONFLICT_ACTIVE_CANNOT_DELETE` and no row is deleted.
- **Fail criterion**: An ACTIVE resume row is deleted from the database.

**BR-RD-03 — ARCHIVED Cannot Skip to ACTIVE**

- **Statement**: An ARCHIVED resume must first be promoted to DRAFT via an explicit `promote` command before it can be set to ACTIVE. Direct ARCHIVED-to-ACTIVE transition is forbidden.
- **Rationale**: Forces the user to consciously review archived content before making it their primary document again; prevents accidental activation of stale material.
- **Scope**: Enforced by `ResumeDocumentService.setActive()` pre-condition check.
- **Pass criterion**: `setActive()` on an ARCHIVED resume returns `Result.err` with code `CONFLICT_MUST_PROMOTE_FIRST`.
- **Fail criterion**: A resume transitions directly from ARCHIVED to ACTIVE without an intermediate DRAFT state.

---

## Base-Revision CAS

**BR-RD-04 — CAS Guard on Every Content Edit**

- **Statement**: Every mutation command that modifies resume content (personal info, work experiences, educations, skills, certifications, projects, languages, custom sections, summary) must supply the caller's known `baseRevision`. If `command.baseRevision !== resume.base_revision`, the command is rejected with `CONFLICT_STALE_REVISION`.
- **Rationale**: Prevents lost-update anomalies when two tabs or devices edit the same resume concurrently. The caller must reload and re-apply.
- **Scope**: Enforced by every content-mutating method in `ResumeDocumentService` before applying changes.
- **Pass criterion**: An edit with matching `baseRevision` succeeds; an edit with stale `baseRevision` returns `CONFLICT_STALE_REVISION` and the database row is unchanged.
- **Fail criterion**: A content edit succeeds despite `command.baseRevision < resume.base_revision`, silently overwriting concurrent changes.

**BR-RD-05 — Revision Increment Conditions**

- **Statement**: `base_revision` is incremented by exactly 1 only when: (a) the user explicitly saves a content change, (b) the user accepts an AI-generated draft via `applyGeneratedDraft`, or (c) a target-generation result is applied via `applyGeneratedDraft`. Receiving AI coach stream events, previewing drafts, linking/unlinking target postings, status changes, and lock/unlock operations do NOT increment `base_revision`.
- **Rationale**: Revision represents semantic content versions meaningful for diff, undo, and stale-draft detection. Administrative state changes are tracked by `version` (optimistic lock) separately.
- **Scope**: Application logic in every write path; `base_revision` column is only modified in content-mutating transactions.
- **Pass criterion**: After `setActive()`, `linkTarget()`, lock/unlock: `base_revision` is unchanged. After `update()`, `applyGeneratedDraft()`: `base_revision` incremented by 1.
- **Fail criterion**: `base_revision` changes on a non-content mutation, or fails to increment on a content mutation.

**BR-RD-06 — AI Draft Base-Revision Stale Detection**

- **Statement**: When applying an AI-generated draft (from normalize, target-generate, or coach), the system compares `draft.baseRevision` against the resume's current `base_revision`. If they differ, the draft is marked STALE and returned to the caller as advisory content without modifying the resume. The user must explicitly review and accept individual sections after reloading.
- **Rationale**: AI jobs and streams may complete minutes after dispatch. If the user edited in the interim, blindly applying AI output would discard human work.
- **Scope**: `ResumeDocumentService.applyGeneratedDraft()` checks `draft.baseRevision === resume.base_revision` before write.
- **Pass criterion**: Draft with matching baseRevision applies successfully. Draft with stale baseRevision returns `{ status: 'STALE', advisory: draft.payload }` without mutating the resume.
- **Fail criterion**: A stale draft modifies resume content, or a fresh draft is incorrectly rejected.

---

## Document Lock Protocol

**BR-RD-07 — Lock Acquisition on Job Dispatch**

- **Statement**: When a background job (PDF export, normalize-import, target-generation) is dispatched for a resume, the resume is atomically locked: `locked_at = now()`, `locked_by_job_id = jobId`, `lock_kind = <job-type>`. The lock is acquired via conditional update: `WHERE locked_at IS NULL AND version = :currentVersion`. If the condition fails, the dispatch is rejected with `CONFLICT_RESUME_LOCKED` or `CONFLICT_CONCURRENT_MODIFICATION`.
- **Rationale**: Background jobs read a snapshot of resume state. Concurrent edits would create inconsistency between the job's input and the resume's actual content.
- **Scope**: `ResumeDocumentService.export()`, `startImport()`, `startTargetGeneration()` — all paths that dispatch to job-control.
- **Pass criterion**: After successful dispatch, `resume.locked_at IS NOT NULL` and `resume.locked_by_job_id = dispatched_job_id`. All subsequent edit commands return `CONFLICT_RESUME_LOCKED`.
- **Fail criterion**: A resume is locked without a corresponding job dispatch, or an edit succeeds while the resume is locked.

**BR-RD-08 — Lock Release on Job Terminal State**

- **Statement**: When the job referenced by `locked_by_job_id` reaches a terminal state (COMPLETED, FAILED, CANCELLED), the resume lock is released: `locked_at = NULL`, `locked_by_job_id = NULL`, `lock_kind = NULL`. This is triggered by job-control's completion callback to the resume module.
- **Rationale**: A permanently locked resume blocks all user editing. The lock must be released regardless of job outcome.
- **Scope**: Internal event handler `onJobTerminal(jobId, terminalStatus)` in `ResumeDocumentService`.
- **Pass criterion**: After job completion callback, `resume.locked_at IS NULL` and edit commands are accepted again.
- **Fail criterion**: A resume remains locked after its job reaches terminal state (orphan lock), or the lock is released for a non-terminal job state.

**BR-RD-09 — At Most One Lock per Resume**

- **Statement**: A resume cannot be locked by two simultaneous jobs. Attempting to dispatch a second background job while the resume is already locked is rejected with `CONFLICT_RESUME_LOCKED`. The user must wait for the in-flight job to complete or cancel it.
- **Rationale**: Multiple concurrent jobs operating on the same resume snapshot create undefined merge semantics and user confusion about which result to accept.
- **Scope**: Conditional update in all job dispatch paths ensures `locked_at IS NULL` before locking.
- **Pass criterion**: Second dispatch attempt while locked returns `CONFLICT_RESUME_LOCKED` with `lockedByJobId` in error details.
- **Fail criterion**: Two jobs hold locks on the same resume simultaneously.

**BR-RD-10 — Lock Timeout Safety Net**

- **Statement**: If a resume has been locked for more than 30 minutes (configurable), a reconciliation process may force-unlock it, setting the lock fields to NULL and emitting an `resume.lock_expired` observability event. The orphaned job's result (if it later completes) is treated as advisory and not auto-applied.
- **Rationale**: Jobs can fail silently (worker crash, SQS visibility timeout). A permanently locked resume is unacceptable UX.
- **Scope**: Scheduled reconciler (cron or EventBridge) queries `SELECT * FROM resume WHERE locked_at < now() - interval '30 minutes'`.
- **Pass criterion**: A resume locked for >30 minutes is automatically unlocked. Late job completion does not auto-apply.
- **Fail criterion**: A resume remains locked indefinitely after worker failure.

---

## AI Coach Stream Rules

**BR-RD-11 — One Active Coach Operation per Resume**

- **Statement**: A new `streamResumeCoach` operation cannot start for a resume while `coach_operation_id` is non-null. The user must wait for the current stream to complete or error, which clears the field.
- **Rationale**: Concurrent coach streams for the same resume create conflicting suggestions and race conditions on draft acceptance.
- **Scope**: `CareerAiApplication.streamResumeCoach()` checks `resume.coach_operation_id IS NULL` before starting.
- **Pass criterion**: Second stream request while one is active returns `CONFLICT_COACH_ACTIVE`. After stream ends, new request succeeds.
- **Fail criterion**: Two concurrent coach streams operate on the same resume.

**BR-RD-12 — Coach Stream Output is Non-Persistent Until Accept**

- **Statement**: Text deltas and final draft from the coach stream are delivered to the client via SSE/NDJSON but do NOT modify the resume's persisted content or increment `base_revision`. Only when the user invokes `applyGeneratedDraft` with the `draftId` and `acceptedSections` does the content become part of the resume.
- **Rationale**: AI suggestions are advisory (per component-methods.md sec 4.3). The user is always the final author. Premature persistence would break CAS semantics for other concurrent editors.
- **Scope**: Career-ai adapter returns `GeneratedDraft<string>`; resume module only writes on explicit apply command.
- **Pass criterion**: During and after a coach stream, `resume.base_revision` and `resume.updated_at` are unchanged. Only `applyGeneratedDraft` modifies them.
- **Fail criterion**: Coach stream side-effects modify the resume row before user acceptance.

**BR-RD-13 — Coach Draft Expiry**

- **Statement**: A `GeneratedDraft` from the coach stream has an `expiresAt` timestamp (default: 1 hour from creation). An `applyGeneratedDraft` command with an expired draft is rejected with `VALIDATION_DRAFT_EXPIRED`.
- **Rationale**: Stale AI output may no longer be relevant if the user's resume or the target posting has changed. Forces fresh generation for old suggestions.
- **Scope**: `ResumeDocumentService.applyGeneratedDraft()` validates `now() < draft.expiresAt`.
- **Pass criterion**: Apply with non-expired draft succeeds. Apply with expired draft returns `VALIDATION_DRAFT_EXPIRED`.
- **Fail criterion**: An expired draft is successfully applied to the resume.

---

## Import Rules

**BR-RD-14 — Import Always Creates a New DRAFT Resume**

- **Statement**: Every import operation (LINKEDIN_JSON, PDF_PARSE, TEMPLATE) creates a new resume row in DRAFT status with a fresh `id`. It never overwrites or merges into an existing resume, regardless of `import_source_kind` or content similarity.
- **Rationale**: Merge semantics are ambiguous and risk data loss. The user explicitly chooses which resume to keep or activate.
- **Scope**: `ResumeDocumentService.startImport()` and the import job completion handler.
- **Pass criterion**: After import, a new resume row exists with `status = 'DRAFT'` and a unique `id`. Pre-existing resumes are unmodified.
- **Fail criterion**: An import modifies an existing resume's content.

**BR-RD-15 — Import Content Validation**

- **Statement**: Imported content passes through the same field-level validation as manual entry (max lengths, date ordering, URL schemes, array size limits). Fields that exceed length limits are truncated with a truncation marker in the validation report. Fields that fail structural validation (invalid dates, malformed URLs) are set to NULL with an error entry in the report. The import succeeds if at least `personalInfo.fullName` and one content section are valid; otherwise it fails with `VALIDATION_IMPORT_INSUFFICIENT_DATA`.
- **Rationale**: External sources (LinkedIn exports, PDF parsers) produce inconsistent data. Graceful degradation with explicit reporting is better than silent data loss or hard rejection.
- **Scope**: Import normalization pipeline (sync for LINKEDIN_JSON/TEMPLATE; async via ai-job-worker for PDF_PARSE).
- **Pass criterion**: Imported resume has all fields within defined constraints. Truncated fields are noted in the job result's `warnings` array.
- **Fail criterion**: Imported resume contains fields exceeding DB constraints (would cause a persistence error), or import silently drops data without reporting.

**BR-RD-16 — PDF_PARSE Import is Asynchronous**

- **Statement**: PDF file parsing is dispatched to ai-job-worker via job-control (job type: `RESUME_NORMALIZE`, capability: `RESUME_NORMALIZE`). The API returns `202 Accepted` with the `jobId`. LINKEDIN_JSON and TEMPLATE imports are synchronous and return `201 Created` directly.
- **Rationale**: PDF parsing involves AI model invocation for structure extraction, which exceeds acceptable HTTP response latency.
- **Scope**: `ResumeDocumentService.startImport()` routes by `importSourceKind`.
- **Pass criterion**: PDF import returns 202 with `jobId`; JSON/template import returns 201 with complete resume.
- **Fail criterion**: PDF import blocks the HTTP response until parsing completes, or JSON import is dispatched asynchronously.

---

## Target-Generation Rules

**BR-RD-17 — Target Posting Required for Generation**

- **Statement**: `startTargetGeneration` requires a valid `targetPostingId` either from the command payload or from `resume.target_posting_id`. If neither is available, the command fails with `VALIDATION_TARGET_POSTING_REQUIRED`. The referenced posting must exist and be owned by the same user (validated via cross-module call to job-application-tracking).
- **Rationale**: Target-generation tailors resume content to a specific job posting's requirements. Without a target, the AI has no optimization objective.
- **Scope**: `ResumeDocumentService.startTargetGeneration()` pre-condition.
- **Pass criterion**: Generation starts only with a valid, user-owned posting reference. Missing/invalid posting returns 422.
- **Fail criterion**: Generation dispatches without a target posting, or with a posting owned by a different user.

**BR-RD-18 — Generated Draft Apply is Section-Selective**

- **Statement**: When applying a target-generation result via `applyGeneratedDraft`, the user specifies `acceptedSections: ResumeSectionKey[]` choosing which sections to adopt. Only these sections are written to the resume. Unselected sections remain unchanged. Allowed section keys: `'summary' | 'workExperiences' | 'skills' | 'certifications' | 'projects'`. Attempts to apply to `personalInfo`, `educations`, or `languages` are silently ignored (these sections are not AI-modifiable).
- **Rationale**: AI-generated content is advisory per the system's design philosophy. The user cherry-picks improvements without losing manually curated content in other sections.
- **Scope**: `ResumeDocumentService.applyGeneratedDraft()` filters `acceptedSections` against the allowlist.
- **Pass criterion**: Only selected sections are modified; others retain their pre-apply values. `base_revision` increments by 1.
- **Fail criterion**: Non-selected sections are overwritten, or AI modifies a protected section (personalInfo, educations, languages).

---

## PDF Export Rules

**BR-RD-19 — Export Permitted from DRAFT or ACTIVE Only**

- **Statement**: PDF export can only be dispatched for resumes with `status IN ('DRAFT', 'ACTIVE')`. ARCHIVED resumes cannot trigger new exports; only historical export records are retrievable.
- **Rationale**: Archived content is frozen by intent. If the user wants to export it, they should promote to DRAFT first, ensuring conscious review.
- **Scope**: `ResumeDocumentService.export()` pre-condition check.
- **Pass criterion**: Export on DRAFT/ACTIVE returns 202. Export on ARCHIVED returns `CONFLICT_ARCHIVED_NO_EXPORT`.
- **Fail criterion**: Export dispatches for an ARCHIVED resume.

**BR-RD-20 — Export Presigned URL TTL**

- **Statement**: The S3 presigned download URL for a completed export has a TTL of 1 hour. After expiry, the user must request a fresh presigned URL (which re-signs the same S3 object if still within retention) or trigger a new export. The `presigned_url_expires_at` field in `resume_export_record` tracks this.
- **Rationale**: Short-lived URLs limit exposure of user documents if a link is shared or leaked.
- **Scope**: Export result delivery endpoint regenerates presigned URLs on request; does not cache beyond TTL.
- **Pass criterion**: URL accessed within TTL succeeds. URL accessed after TTL returns 403 from S3.
- **Fail criterion**: Presigned URLs remain valid indefinitely.

**BR-RD-21 — Export Template Snapshot Immutability**

- **Statement**: The PDF template used for export is determined and snapshotted at dispatch time. Subsequent changes to template definitions do not affect in-flight or completed exports. The `template_id` is recorded in `resume_export_record` for audit.
- **Rationale**: Reproducibility of export output. The user sees what they exported, not a retroactively-changed layout.
- **Scope**: Job payload includes the full template reference resolved at dispatch time.
- **Pass criterion**: Changing a template after dispatch does not alter the resulting PDF.
- **Fail criterion**: A template change mid-export causes rendering with the new template.

---

## Target Posting Link Rules

**BR-RD-22 — Posting Must Exist and Be Owned by Same User**

- **Statement**: Setting `target_posting_id` on a resume requires that the referenced posting exists in job-application-tracking and belongs to the same `user_id`. This is validated via a cross-module service call at the time of the `linkTarget` command. Invalid or cross-user posting references are rejected with `VALIDATION_POSTING_NOT_FOUND` or `ACCESS_RESOURCE_FORBIDDEN`.
- **Rationale**: Ensures referential integrity at the application layer without a hard FK (the tables are in different module boundaries).
- **Scope**: `ResumeDocumentService.linkTarget()`.
- **Pass criterion**: `linkTarget` with valid, same-user posting succeeds. Invalid or cross-user posting returns error.
- **Fail criterion**: A resume links to a non-existent or cross-user posting.

**BR-RD-23 — Posting Deletion Clears Link**

- **Statement**: When a job posting is deleted in job-application-tracking, that module emits a domain event. The resume-document module's event handler sets `target_posting_id = NULL` on all resumes that reference the deleted posting. This does NOT increment `base_revision` (it is an administrative link change, not a content edit).
- **Rationale**: Dangling references to deleted postings would cause errors on target-generation dispatch and confuse the UI.
- **Scope**: Internal event handler for `job_posting.deleted` event in resume-document module.
- **Pass criterion**: After posting deletion, all referencing resumes have `target_posting_id = NULL`. `base_revision` unchanged.
- **Fail criterion**: Resumes retain a reference to a deleted posting, or `base_revision` changes on link cleanup.

---

## Authorization and Ownership

**BR-RD-24 — Strict Owner-Only Access**

- **Statement**: All resume operations (read, write, delete, dispatch) require `ctx.principal.subject === resume.user_id`. There is no shared/collaborative access to resumes. There is no admin read path in the application layer (operational access uses direct DB queries with separate tooling and audit).
- **Rationale**: Resumes contain highly sensitive personal career data. The ownership model is simple and absolute.
- **Scope**: Every method in `ResumeDocumentService` validates ownership as the first check after loading the entity.
- **Pass criterion**: Any operation by a non-owner returns `ACCESS_RESOURCE_FORBIDDEN` and no data is leaked or modified.
- **Fail criterion**: A user can read or modify another user's resume through any application-layer path.

**BR-RD-25 — Resume Count Soft Limit**

- **Statement**: A user may have at most 50 resumes (across all statuses). Attempting to create or import a 51st resume is rejected with `VALIDATION_RESUME_LIMIT_REACHED`.
- **Rationale**: Prevents abuse and unbounded storage growth. 50 is generous for legitimate use.
- **Scope**: `ResumeDocumentService.create()` and import completion handler check `SELECT count(*) FROM resume WHERE user_id = :uid`.
- **Pass criterion**: 51st create attempt returns `VALIDATION_RESUME_LIMIT_REACHED`.
- **Fail criterion**: A user accumulates >50 resumes.

---

## Idempotency

**BR-RD-26 — Create and Import Idempotency**

- **Statement**: `create` and `startImport` commands include `ctx.idempotencyKey`. If a request with the same idempotency key has already been processed (lookup by user_id + idempotency_key in a deduplication window of 24 hours), the original result is returned without creating a duplicate resume or dispatching a duplicate job.
- **Rationale**: Network retries and client-side re-submissions must not create ghost resumes.
- **Scope**: Application-layer idempotency check in `ResumeDocumentService` before insert/dispatch.
- **Pass criterion**: Duplicate request with same idempotency key returns same resume/jobId without side effects.
- **Fail criterion**: Duplicate request creates a second resume or dispatches a second job.

---

## Integration Boundaries (What This Unit Must NOT Do)

**BR-RD-27 — Must Not Own Job Lifecycle**

- **Statement**: The resume-document module dispatches jobs to job-control and receives completion callbacks, but does NOT own the job table, manage retries, handle DLQ, or directly communicate with SQS. All job-related persistence is in job-control's domain.
- **Rationale**: Single job ownership authority per the architectural decision in services.md sec 5.
- **Scope**: Module boundary enforcement at code review and import analysis.
- **Pass criterion**: No `job` table or SQS client in resume-document module code.
- **Fail criterion**: Resume-document module writes to job tables or publishes to SQS directly.

**BR-RD-28 — Must Not Execute AI Model Invocations**

- **Statement**: The resume-document module does NOT call Bedrock or any AI provider directly. AI operations are either: (a) delegated to career-ai adapter for coach streaming (which returns a `GeneratedDraft`), or (b) dispatched to ai-job-worker via job-control for normalize/target-generate. The module only consumes AI results.
- **Rationale**: Separation of concerns; AI invocation has distinct scaling, error handling, and cost characteristics.
- **Scope**: Module boundary enforcement.
- **Pass criterion**: No Bedrock client, model ID, or prompt template in resume-document module code.
- **Fail criterion**: Resume-document module directly invokes an AI model.

**BR-RD-29 — Must Not Own Job Posting Data**

- **Statement**: The resume-document module stores only a `target_posting_id` reference. It does NOT read or cache job posting content (title, description, requirements). When AI operations need posting content, it is resolved by the job-control layer or the career-ai adapter at invocation time.
- **Rationale**: Single source of truth for posting data is job-application-tracking. Caching creates staleness issues.
- **Scope**: Module boundary enforcement.
- **Pass criterion**: No posting content fields in resume tables or DTOs beyond the UUID reference.
- **Fail criterion**: Resume-document module stores or returns job posting content.

---

## Review

All 29 rules map to specific operations in the `ResumeDocumentApplication` interface (component-methods.md sec 4.2) and the service design (services.md sec 5). Authorization rules align with U2 identity/resource-authorization patterns. Integration boundaries respect the architectural module ownership documented in components.md. Each rule has explicit testable pass/fail criteria suitable for unit and integration test derivation.

**Verdict**: READY — Opus 4.6 max quality pass
