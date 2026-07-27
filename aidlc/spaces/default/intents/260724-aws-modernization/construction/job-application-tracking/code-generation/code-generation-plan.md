# Code Generation Plan — job-application-tracking

## Gap Analysis

### Current State (Legacy)

The existing implementation at `packages/platform-api/src/job-application/` is a minimal scaffold:
- **job-application.service.ts**: 5 basic methods (listPostings, createPosting, updateStatus, apply, bookmark/removeBookmark) with no input validation, no CAS/optimistic locking, no folder system, no calendar events, no attachments, no URL import, no full-text search, no cursor pagination.
- **job-application.controller.ts**: Thin HTTP layer with no DTO validation, relies on IdentityService.resolveOrCreate for user resolution, untyped request bodies.
- **job-application.module.ts**: Imports IdentityModule only.
- **data-contracts schema (job.ts)**: Legacy schema with 3 tables (job_postings, job_applications, job_bookmarks) using different column names and a simplified status enum (bookmarked/applying/applied/interview/offered/rejected/accepted).

### Target State (From Design)

Per functional-design, nfr-design, and logical-components, the modernized module requires:
- 4 database tables in dedicated `job_tracking` schema: `job_postings` (expanded), `application_folders`, `attachment_snapshots`, `calendar_events`
- 5 controllers: JobPostingController, FolderController, CalendarEventController, AttachmentController, ImportController
- 5 services: JobPostingService, FolderService, CalendarEventService, AttachmentService, ImportService
- 4 repositories with user-scoped query builders
- DTOs with class-validator decorators
- Optimistic locking (CAS on version column)
- Cursor-based pagination
- Full-text search via GIN index
- Domain event emission
- SSRF-protected URL import with draft-confirm protocol
- Attachment snapshot lifecycle with S3 pre-signed URLs and compensation
- Calendar event management
- Background jobs (draft expiration, rejected cleanup, folder reconciliation)

### Gaps to Close

| # | Gap | Severity |
|---|---|---|
| 1 | Schema needs complete replacement (new tables, new columns, new constraints) | Critical |
| 2 | No DTOs or input validation exist | Critical |
| 3 | No optimistic locking / CAS pattern | Critical |
| 4 | No folder CRUD (new feature) | Critical |
| 5 | No calendar event management (new feature) | Critical |
| 6 | No attachment snapshot lifecycle (new feature) | Critical |
| 7 | No URL import / draft-confirm protocol (new feature) | Critical |
| 8 | No full-text search or cursor pagination | High |
| 9 | No domain event emission | High |
| 10 | No S3 integration for attachments | High |
| 11 | Service methods lack ownership validation returning 404 (not distinguishing exists vs. not-owned) | High |
| 12 | No error code classification or stable error responses | High |
| 13 | Zero test coverage for this module | Critical |
| 14 | No vitest/jest config targeting new module structure | Medium |

---

## Implementation Steps

### Phase 1: Data Contracts / Schema (data-contracts package)

- [x] **Step 1.1** — Create new Drizzle schema file `packages/data-contracts/src/schema/job-tracking.ts`
  - Define `jobTrackingPostings` table with all 22+ columns per domain-entities.md
  - Define `applicationFolders` table with all columns and unique constraint
  - Define `attachmentSnapshots` table with all columns
  - Define `calendarEvents` table with all columns
  - Add all CHECK constraints expressible in Drizzle (salary consistency, import source/status, URL scheme regex)
  - Define new enum types: `applicationStatusEnum` (9 values), `remotePolicyEnum` (4 values), `sourceKindEnum` (3 values), `importStatusEnum` (3 values), `attachmentKindEnum` (3 values), `calendarEventKindEnum` (4 values)
  - Add all indexes per domain-entities.md (10 on job_postings, 2 on folders, 2 on snapshots, 3 on events)
  - **Traceability**: domain-entities.md full table definitions, BR-JAT-09 (color tokens), BR-JAT-10 (tags)

- [x] **Step 1.2** — Update `packages/data-contracts/src/index.ts` to export new schema
  - Export all new tables and enum types
  - Keep legacy `job.ts` exports for backward compat (other modules may reference them during transition)

- [x] **Step 1.3** — Create migration SQL file `packages/data-contracts/src/migrations/YYYYMMDD_job_tracking_schema.sql`
  - CREATE SCHEMA job_tracking
  - CREATE TABLE statements with all constraints
  - CREATE INDEX statements
  - Database triggers for folder posting_count maintenance

### Phase 2: Domain Types and Enums (platform-api)

- [x] **Step 2.1** — Create `packages/platform-api/src/job-application/domain/enums.ts`
  - ApplicationStatus enum (SAVED, APPLIED, PHONE_SCREEN, INTERVIEW, OFFER, ACCEPTED, REJECTED, WITHDRAWN, GHOSTED)
  - RemotePolicy enum (ONSITE, HYBRID, REMOTE, UNSPECIFIED)
  - SourceKind enum (MANUAL, URL_IMPORT, EXTENSION)
  - ImportStatus enum (CONFIRMED, DRAFT, REJECTED)
  - AttachmentKind enum (RESUME, COVER_LETTER, OTHER)
  - CalendarEventKind enum (INTERVIEW, DEADLINE, FOLLOW_UP, OTHER)
  - ColorLabel const array (16 tokens from BR-JAT-09)
  - SalaryPeriod enum (ANNUAL, MONTHLY, HOURLY)
  - **Traceability**: domain-entities.md all CHECK constraints on enum columns

- [x] **Step 2.2** — Create `packages/platform-api/src/job-application/domain/error-codes.ts`
  - Stable error code constants per business-logic-model.md error classification
  - Error factory functions that produce typed error objects
  - Categories: VALIDATION, CONFLICT, NOT_FOUND, FORBIDDEN, STORAGE_FAILURE
  - **Traceability**: business-logic-model.md error classification table, NFR-MNT-005

- [x] **Step 2.3** — Create `packages/platform-api/src/job-application/domain/interfaces.ts`
  - ImportDraftData interface (from domain-entities.md JSONB contract)
  - StatusHistoryEntry type
  - InterviewPrefill interface
  - JobPostingListItem interface
  - CalendarView and CalendarEventItem interfaces
  - RequestContext interface
  - **Traceability**: domain-entities.md JSONB contracts and computed projections

### Phase 3: DTOs with Validation (platform-api)

- [x] **Step 3.1** — Create `packages/platform-api/src/job-application/dto/create-job-posting.dto.ts`
  - All fields from business-logic-model.md createJobPosting input
  - class-validator decorators: @Length(1,100), @Matches control char regex, @IsUrl https-only, @IsOptional, @IsEnum, @IsArray, @ArrayMaxSize(20), @IsUUID
  - Nested SalaryDto with @ValidateNested
  - **Traceability**: BR-JAT-08 (HTTPS), BR-JAT-09 (color), BR-JAT-10 (tags), security-design.md Section 4.3

- [x] **Step 3.2** — Create `packages/platform-api/src/job-application/dto/update-job-posting.dto.ts`
  - PartialType of create DTO + required `expectedVersion` field (@IsInt, @Min(1))
  - **Traceability**: BR-JAT-19 (optimistic locking), business-logic-model.md updateJobPosting

- [x] **Step 3.3** — Create `packages/platform-api/src/job-application/dto/change-status.dto.ts`
  - `newStatus` field with @IsEnum(ApplicationStatus)
  - **Traceability**: BR-JAT-17 (free transitions), BR-JAT-18 (audit trail)

- [x] **Step 3.4** — Create `packages/platform-api/src/job-application/dto/folder.dto.ts`
  - CreateFolderDto: name @Length(1,80), colorLabel @IsOptional @IsIn(COLOR_TOKENS)
  - UpdateFolderDto: same + expectedVersion
  - **Traceability**: BR-JAT-13 (50 max), business-logic-model.md folder CRUD

- [x] **Step 3.5** — Create `packages/platform-api/src/job-application/dto/calendar-event.dto.ts`
  - CreateCalendarEventDto: title, kind, scheduledAt, durationMinutes, location, notes, reminderMinutesBefore
  - UpdateCalendarEventDto: partial + expectedVersion
  - CalendarQueryDto: rangeStart, rangeEnd with max 90 day span validation
  - **Traceability**: domain-entities.md calendar_events table, business-logic-model.md calendar section

- [x] **Step 3.6** — Create `packages/platform-api/src/job-application/dto/import.dto.ts`
  - StartImportDto: url @IsUrl https-only, @MaxLength(2048)
  - ConfirmDraftDto: jobId, draftId, resultHash, acceptedFields string[], target (mode + optional baseRevision + jobPostingId)
  - **Traceability**: BR-JAT-01 through BR-JAT-05, business-logic-model.md URL import flow

- [x] **Step 3.7** — Create `packages/platform-api/src/job-application/dto/list-query.dto.ts`
  - JobPostingQueryDto: statuses, folderId, isBookmarked, colorLabel, tags, searchText, appliedAfter, appliedBefore, deadlineBefore, sortField, sortDirection, cursor, limit
  - All fields optional with appropriate validators
  - **Traceability**: business-logic-model.md listJobPostings algorithm

- [x] **Step 3.8** — Create `packages/platform-api/src/job-application/dto/attachment.dto.ts`
  - CreateAttachmentDto: sourceDocumentId @IsUUID, sourceRevision @IsInt @Min(1), kind @IsEnum(AttachmentKind)
  - **Traceability**: BR-JAT-14, BR-JAT-15, BR-JAT-16

### Phase 4: Repository Layer (platform-api)

- [x] **Step 4.1** — Create `packages/platform-api/src/job-application/repositories/job-posting.repository.ts`
  - All methods require userId parameter (security-design.md Section 2.2)
  - findByIdAndUserId: single posting lookup with ownership
  - insert: create new posting row
  - updateWithCas: UPDATE ... WHERE version = $expected, returns rows affected
  - delete: hard delete with user_id scope
  - listWithFilters: cursor pagination, full-text search, multi-filter, sort
  - countByUserId: total count for pagination
  - **Traceability**: BR-JAT-11 (ownership isolation), BR-JAT-19 (CAS), BR-JAT-21 (exclude drafts), BR-JAT-22 (user-scoped search)

- [x] **Step 4.2** — Create `packages/platform-api/src/job-application/repositories/folder.repository.ts`
  - findByIdAndUserId, findByUserIdAndLowerName, insert, updateWithCas, delete
  - countByUserId: for limit enforcement
  - incrementPostingCount / decrementPostingCount
  - listByUserId: ordered by sort_order
  - **Traceability**: BR-JAT-12, BR-JAT-13, INV-06 (case-insensitive uniqueness)

- [x] **Step 4.3** — Create `packages/platform-api/src/job-application/repositories/calendar-event.repository.ts`
  - findByIdAndUserId, insert, updateWithCas, delete
  - findByUserIdAndScheduledAtBetween: range query with posting join
  - **Traceability**: domain-entities.md calendar_events indexes

- [x] **Step 4.4** — Create `packages/platform-api/src/job-application/repositories/attachment-snapshot.repository.ts`
  - findByIdAndUserId, insert, deleteById
  - countByPostingId / countByPostingIdForUpdate (SELECT FOR UPDATE)
  - listByPostingId
  - **Traceability**: BR-JAT-14, BR-JAT-15, INV-07 (10 max), INV-08 (immutable)

### Phase 5: Service Layer (platform-api)

- [x] **Step 5.1** — Rewrite `packages/platform-api/src/job-application/job-application.service.ts` as `job-posting.service.ts`
  - Implement all operations from business-logic-model.md:
    - createJobPosting (full validation, folder check, initial status_history, event emission)
    - getJobPosting (ownership validated)
    - updateJobPosting (CAS, partial update, folder count maintenance)
    - deleteJobPosting (hard delete, folder count decrement)
    - changeStatus (CAS, status_history append, event)
    - toggleBookmark (CAS, event)
    - moveToFolder (CAS, cross-user folder check, count maintenance)
    - listJobPostings (cursor pagination, filters, search)
    - createInterviewPrefill (read-only projection)
  - **Traceability**: All BR-JAT rules, business-logic-model.md algorithms

- [x] **Step 5.2** — Create `packages/platform-api/src/job-application/services/folder.service.ts`
  - createFolder (50-limit check, case-insensitive uniqueness, event)
  - listFolders (user-scoped, sorted)
  - renameFolder (CAS, uniqueness re-check)
  - deleteFolder (cascade via FK, event)
  - **Traceability**: BR-JAT-12, BR-JAT-13, BR-JAT-20, business-logic-model.md folder CRUD

- [x] **Step 5.3** — Create `packages/platform-api/src/job-application/services/calendar-event.service.ts`
  - createCalendarEvent (posting ownership check, validation, event)
  - updateCalendarEvent (CAS, posting ownership)
  - deleteCalendarEvent (posting ownership)
  - getCalendarView (range query, posting join)
  - **Traceability**: business-logic-model.md calendar section

- [x] **Step 5.4** — Create `packages/platform-api/src/job-application/services/attachment.service.ts`
  - createAttachmentSnapshot: cross-module verification, S3 copy, transactional insert with count re-check, compensation on failure
  - deleteAttachmentSnapshot: DB delete then S3 cleanup
  - getDownloadUrl: pre-signed GET URL generation
  - **Traceability**: BR-JAT-14 through BR-JAT-16, BR-JAT-24, business-logic-model.md attachment algorithm

- [x] **Step 5.5** — Create `packages/platform-api/src/job-application/services/import.service.ts`
  - startUrlImport: SSRF validation, idempotency key, delegate to job-control
  - getUrlImportStatus: poll job status
  - confirmImportedDraft: hash verification, acceptedFields merge, CAS, CREATE/PATCH modes
  - rejectDraft: transition to REJECTED
  - createDraftFromWorkerResult: internal callback from worker
  - **Traceability**: BR-JAT-01 through BR-JAT-07, BR-JAT-23, business-logic-model.md URL import flow

### Phase 6: Infrastructure Services (platform-api)

- [x] **Step 6.1** — Create `packages/platform-api/src/job-application/infrastructure/s3-storage.service.ts`
  - Wrap @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner
  - Methods: copyObject, deleteObject, headObject, getSignedUrl (GET), getSignedUrl (PUT)
  - Pre-signed URL expiry: 15 minutes
  - **Traceability**: security-design.md Section 9, nfr-design performance-design.md

- [x] **Step 6.2** — Create `packages/platform-api/src/job-application/infrastructure/url-validator.ts`
  - SSRF protection: block localhost, private IPs (10.x, 172.16-31.x, 192.168.x, 169.254.x, ::1)
  - Enforce https:// scheme
  - Length cap at 2048
  - **Traceability**: security-design.md Section 4.4, BR-JAT-08

- [x] **Step 6.3** — Create `packages/platform-api/src/job-application/infrastructure/domain-event-emitter.ts`
  - Typed event emission using NestJS EventEmitter2
  - Events emitted after transaction commit only
  - All event types from business-logic-model.md observability events table
  - **Traceability**: business-logic-model.md observability events, logical-components.md DomainEventEmitter

### Phase 7: Controller Layer (platform-api)

- [x] **Step 7.1** — Rewrite `packages/platform-api/src/job-application/job-application.controller.ts` as `controllers/job-posting.controller.ts`
  - Route prefix: `api/v1/postings`
  - CRUD: GET /, GET /:id, POST /, PATCH /:id, DELETE /:id
  - Actions: POST /:id/status, POST /:id/bookmark, POST /:id/folder
  - ParseUUIDPipe on all path params
  - Use @CurrentUser() decorator (not resolveOrCreate pattern)
  - **Traceability**: business-logic-model.md API mapping table

- [x] **Step 7.2** — Create `packages/platform-api/src/job-application/controllers/folder.controller.ts`
  - Route prefix: `api/v1/folders`
  - CRUD: GET /, POST /, PATCH /:id, DELETE /:id
  - **Traceability**: business-logic-model.md folder CRUD

- [x] **Step 7.3** — Create `packages/platform-api/src/job-application/controllers/calendar-event.controller.ts`
  - Route prefix: nested under `api/v1/postings/:id/events` and `api/v1/postings/calendar`
  - CRUD + calendar view
  - **Traceability**: business-logic-model.md calendar section

- [x] **Step 7.4** — Create `packages/platform-api/src/job-application/controllers/attachment.controller.ts`
  - Route prefix: `api/v1/postings/:id/attachments`
  - POST (create snapshot), DELETE /:sid (delete snapshot)
  - **Traceability**: business-logic-model.md attachment algorithm

- [x] **Step 7.5** — Create `packages/platform-api/src/job-application/controllers/import.controller.ts`
  - POST /api/v1/postings/import (start)
  - GET /api/v1/postings/import/:jobId/status (poll)
  - POST /api/v1/postings/import/confirm (confirm)
  - POST /api/v1/postings/import/:id/reject (reject)
  - **Traceability**: business-logic-model.md URL import, BR-JAT-01 through BR-JAT-07

### Phase 8: Module Wiring (platform-api)

- [x] **Step 8.1** — Rewrite `packages/platform-api/src/job-application/job-application.module.ts`
  - Register all 5 controllers, 5 services, 4 repositories, infrastructure services
  - Import DrizzleModule, ConfigModule
  - Apply JwtAuthGuard as APP_GUARD for this module scope
  - Export JobPostingService for cross-module use (interview prefill)
  - **Traceability**: logical-components.md Section 1.1, security-design.md Section 1.3

### Phase 9: Unit Tests

Test framework: Jest (existing project convention — jest 29 + ts-jest + @nestjs/testing).
All test files use `.spec.ts` suffix per existing `jest.config.ts` pattern.

- [x] **Step 9.1** — Create `packages/platform-api/src/job-application/__tests__/job-posting.service.spec.ts`
  - 15 tests covering:
    - createJobPosting: valid input, validation failure (company name too long), folder not found, salary consistency violation, tags deduplication
    - getJobPosting: found, not found (returns 404)
    - updateJobPosting: success with CAS, version mismatch (409), cannot update draft
    - deleteJobPosting: success, not found
    - changeStatus: success with history append, already same status (no-op), draft rejection
    - toggleBookmark: toggle on, toggle off, version conflict
  - Mock: repository layer, domain event emitter
  - **Traceability**: BR-JAT-17, BR-JAT-18, BR-JAT-19, all CAS operations

- [x] **Step 9.2** — Create `packages/platform-api/src/job-application/__tests__/folder.service.spec.ts`
  - 12 tests covering:
    - createFolder: success, 50-limit exceeded (422), duplicate name case-insensitive (409)
    - renameFolder: success with CAS, version mismatch, duplicate name
    - deleteFolder: success, not found
    - listFolders: returns sorted, empty list
    - incrementPostingCount / decrementPostingCount: correctness
    - Cross-user folder check (BR-JAT-12)
  - **Traceability**: BR-JAT-12, BR-JAT-13, BR-JAT-20, INV-05, INV-06

- [x] **Step 9.3** — Create `packages/platform-api/src/job-application/__tests__/calendar-event.service.spec.ts`
  - 10 tests covering:
    - createCalendarEvent: success, posting not found, validation failures (title empty, duration > 1440)
    - updateCalendarEvent: success, version mismatch, posting ownership violation
    - deleteCalendarEvent: success, not found
    - getCalendarView: range with events, empty range, range > 90 days rejected
  - **Traceability**: domain-entities.md calendar_events constraints

- [x] **Step 9.4** — Create `packages/platform-api/src/job-application/__tests__/attachment.service.spec.ts`
  - 12 tests covering:
    - createAttachmentSnapshot: success (full flow), posting not found, 10-limit exceeded, source doc not found, stale revision (409), S3 copy failure (502 with compensation)
    - deleteAttachmentSnapshot: success, not found
    - Race condition: count re-check inside TX blocks concurrent create
    - Cross-user document verification
    - Pre-signed URL generation: correct expiry and params
  - **Traceability**: BR-JAT-14, BR-JAT-15, BR-JAT-16, BR-JAT-24, business-logic-model.md attachment with compensation

- [x] **Step 9.5** — Create `packages/platform-api/src/job-application/__tests__/import.service.spec.ts`
  - 15 tests covering:
    - startUrlImport: valid URL, HTTP-only rejected, private IP blocked (SSRF), localhost blocked, too long URL
    - confirmImportedDraft CREATE mode: success, hash mismatch (409), not a draft (409), version mismatch, partial acceptedFields
    - confirmImportedDraft PATCH mode: success, stale baseRevision (409), target posting not found
    - rejectDraft: success, not a draft
    - createDraftFromWorkerResult: creates DRAFT with correct import_draft_data structure
  - **Traceability**: BR-JAT-01 through BR-JAT-07, security-design.md Section 4.4

- [x] **Step 9.6** — Create `packages/platform-api/src/job-application/__tests__/url-validator.spec.ts`
  - 10 tests covering:
    - Valid HTTPS URL accepted
    - HTTP rejected
    - localhost variants rejected (127.0.0.1, localhost, [::1])
    - Private IP ranges rejected (10.x, 172.16-31.x, 192.168.x)
    - AWS IMDS (169.254.169.254) rejected
    - URL > 2048 chars rejected
    - Edge cases: 0.0.0.0, IPv6 private
  - **Traceability**: security-design.md Section 4.4

- [x] **Step 9.7** — Create `packages/platform-api/src/job-application/__tests__/dto-validation.spec.ts`
  - 12 tests covering:
    - CreateJobPostingDto: valid payload passes, control chars in companyName rejected, invalid URL scheme, invalid color label, tags > 20 rejected, tag with special chars rejected, salary without currency rejected
    - ConfirmDraftDto: valid, missing resultHash rejected
    - CalendarEventDto: valid, duration > 1440 rejected, reminderMinutesBefore > 10080 rejected
    - FolderDto: name empty rejected, name > 80 rejected
  - **Traceability**: security-design.md Section 4.3, all BR-JAT validation rules

- [x] **Step 9.8** — Create `packages/platform-api/src/job-application/__tests__/job-posting.controller.spec.ts`
  - 10 tests covering:
    - GET /postings: returns list from service
    - GET /postings/:id: returns single posting, 404 on missing
    - POST /postings: creates with validated body
    - PATCH /postings/:id: updates with CAS version
    - DELETE /postings/:id: deletes
    - POST /postings/:id/status: changes status
    - POST /postings/:id/bookmark: toggles
    - UUID validation on path params (400 on invalid)
    - Auth guard rejection (401 without token)
    - Global ValidationPipe rejects unknown fields
  - **Traceability**: business-logic-model.md API endpoint mapping

### Phase 10: Integration Test Stubs

- [x] **Step 10.1** — Create `packages/platform-api/src/job-application/__tests__/integration/job-posting.integration.spec.ts`
  - Scaffold with NestJS Test module using actual Drizzle + test database
  - End-to-end flow: create posting -> update -> change status -> verify status_history
  - Optimistic locking: concurrent updates, one wins one gets 409
  - List with filters and cursor pagination
  - Full-text search matches company_name and job_title
  - Mark as `describe.skip` if no test DB available (CI will enable)
  - **Traceability**: BR-JAT-19, BR-JAT-21, BR-JAT-22

- [x] **Step 10.2** — Create `packages/platform-api/src/job-application/__tests__/integration/import-flow.integration.spec.ts`
  - Full import flow: startUrlImport -> mock worker callback -> confirmImportedDraft
  - Draft expiration after 7 days (mocked time)
  - Rejected draft hard-delete after 30 days
  - **Traceability**: BR-JAT-01 through BR-JAT-07

---

## Traceability Matrix

| Design Artifact | Implementation Steps |
|---|---|
| domain-entities.md (schema) | 1.1, 1.2, 1.3 |
| business-rules.md BR-JAT-01 to BR-JAT-07 (import) | 3.6, 5.5, 7.5, 9.5, 10.2 |
| business-rules.md BR-JAT-08 to BR-JAT-10 (validation) | 2.1, 3.1, 3.2, 9.7 |
| business-rules.md BR-JAT-11 to BR-JAT-12 (auth/ownership) | 4.1, 4.2, 5.1, 9.1, 9.2 |
| business-rules.md BR-JAT-13 to BR-JAT-16 (capacity) | 4.4, 5.2, 5.4, 9.2, 9.4 |
| business-rules.md BR-JAT-17 to BR-JAT-18 (status) | 3.3, 5.1, 9.1 |
| business-rules.md BR-JAT-19 to BR-JAT-20 (concurrency) | 4.1, 4.2, 5.1, 5.2, 9.1, 10.1 |
| business-rules.md BR-JAT-21 to BR-JAT-22 (search) | 3.7, 4.1, 5.1, 10.1 |
| business-rules.md BR-JAT-23 to BR-JAT-25 (integration) | 5.4, 5.5, 6.1, 9.4, 9.5 |
| business-logic-model.md (all algorithms) | 5.1 through 5.5 |
| security-design.md Section 2 (ownership) | 4.1 through 4.4 (all repos user-scoped) |
| security-design.md Section 4 (validation) | 3.1 through 3.8 (DTOs) |
| security-design.md Section 4.4 (SSRF) | 6.2, 9.6 |
| security-design.md Section 9 (pre-signed URLs) | 6.1, 5.4 |
| logical-components.md (module structure) | 7.1 through 7.5, 8.1 |
| performance-design.md (latency budgets) | 4.1 (cursor pagination, prepared statements) |
| nfr-design/reliability-design.md | 6.1 (compensation), 5.4 (S3 compensation pattern) |

---

## File Structure (Target)

```
packages/platform-api/src/job-application/
  domain/
    enums.ts
    error-codes.ts
    interfaces.ts
  dto/
    create-job-posting.dto.ts
    update-job-posting.dto.ts
    change-status.dto.ts
    folder.dto.ts
    calendar-event.dto.ts
    import.dto.ts
    list-query.dto.ts
    attachment.dto.ts
  repositories/
    job-posting.repository.ts
    folder.repository.ts
    calendar-event.repository.ts
    attachment-snapshot.repository.ts
  services/
    job-posting.service.ts
    folder.service.ts
    calendar-event.service.ts
    attachment.service.ts
    import.service.ts
  infrastructure/
    s3-storage.service.ts
    url-validator.ts
    domain-event-emitter.ts
  controllers/
    job-posting.controller.ts
    folder.controller.ts
    calendar-event.controller.ts
    attachment.controller.ts
    import.controller.ts
  __tests__/
    job-posting.service.spec.ts
    folder.service.spec.ts
    calendar-event.service.spec.ts
    attachment.service.spec.ts
    import.service.spec.ts
    url-validator.spec.ts
    dto-validation.spec.ts
    job-posting.controller.spec.ts
    integration/
      job-posting.integration.spec.ts
      import-flow.integration.spec.ts
  job-application.module.ts (rewritten)

packages/data-contracts/src/
  schema/job-tracking.ts (NEW)
  migrations/YYYYMMDD_job_tracking_schema.sql (NEW)
```

---

## Notes

- Existing legacy files (`job-application.service.ts`, `job-application.controller.ts`) will be replaced in-place by the new structure. The old service is entirely superseded.
- The test framework is Jest (not vitest) per existing project config at `packages/platform-api/jest.config.ts`. No vitest setup needed.
- Cross-module dependencies (job-control, resume-document, cover-letter) are defined as interfaces/ports; actual implementations depend on those units completing. Service code uses injected abstractions.
- S3 SDK package (@aws-sdk/client-s3, @aws-sdk/s3-request-presigner) will need to be added to platform-api package.json dependencies.
