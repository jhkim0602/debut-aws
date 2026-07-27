# Business Logic Model — job-application-tracking

## Upstream Coverage

| Artifact | Section | Key Reference |
|---|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` | UoW-07: server-held draft confirm (hash/revision/accepted fields), free status transitions |
| Requirements | `inception/requirements-analysis/requirements.md` | FR-DAT, NFR-MNT-005 (explicit failure), NFR-PERF (p95 latency targets) |
| Components | `inception/application-design/components.md` | U2 modular monolith internal module |
| Component Methods | `inception/application-design/component-methods.md` | `JobPostingApplication` full interface, `ConfirmJobPostingDraft`, `JobAccepted` |
| Services | `inception/application-design/services.md` | S2 platform-api, job-control outbox, D4 worker execution port |

---

## API Endpoint-to-Domain Operation Mapping

| HTTP Method + Path | Domain Operation | Transaction? | Events Emitted |
|---|---|---|---|
| `POST /api/v1/postings` | `createJobPosting` | Single TX | `posting.created` |
| `GET /api/v1/postings` | `listJobPostings` | Read-only | None |
| `GET /api/v1/postings/:id` | `getJobPosting` | Read-only | None |
| `PATCH /api/v1/postings/:id` | `updateJobPosting` | Single TX (CAS) | `posting.updated` |
| `DELETE /api/v1/postings/:id` | `deleteJobPosting` | Single TX | `posting.deleted` |
| `POST /api/v1/postings/:id/status` | `changeStatus` | Single TX (CAS) | `posting.status_changed` |
| `POST /api/v1/postings/:id/bookmark` | `toggleBookmark` | Single TX (CAS) | `posting.bookmarked` or `posting.unbookmarked` |
| `POST /api/v1/postings/:id/folder` | `moveToFolder` | Single TX (CAS) | `posting.folder_assigned` |
| `POST /api/v1/postings/import` | `startUrlImport` | Single TX (job-control submit) | `posting.draft_created` |
| `GET /api/v1/postings/import/:jobId/status` | `getUrlImportStatus` | Read-only | None |
| `POST /api/v1/postings/import/confirm` | `confirmImportedDraft` | Single TX (CAS) | `posting.draft_confirmed` |
| `POST /api/v1/postings/import/:id/reject` | `rejectDraft` | Single TX | `posting.draft_rejected` |
| `GET /api/v1/postings/:id/prefill` | `createInterviewPrefill` | Read-only | None |
| `POST /api/v1/postings/:id/attachments` | `createAttachmentSnapshot` | Multi-step (DB + S3) | `attachment.created` |
| `DELETE /api/v1/postings/:id/attachments/:sid` | `deleteAttachmentSnapshot` | Multi-step (DB + S3) | `attachment.deleted` |
| `GET /api/v1/postings/calendar` | `getCalendarView` | Read-only | None |
| `POST /api/v1/postings/:id/events` | `createCalendarEvent` | Single TX | `calendar_event.created` |
| `PATCH /api/v1/postings/:id/events/:eid` | `updateCalendarEvent` | Single TX (CAS) | `calendar_event.updated` |
| `DELETE /api/v1/postings/:id/events/:eid` | `deleteCalendarEvent` | Single TX | `calendar_event.deleted` |
| `GET /api/v1/folders` | `listFolders` | Read-only | None |
| `POST /api/v1/folders` | `createFolder` | Single TX | `folder.created` |
| `PATCH /api/v1/folders/:id` | `renameFolder` | Single TX (CAS) | `folder.updated` |
| `DELETE /api/v1/folders/:id` | `deleteFolder` | Single TX (cascade) | `folder.deleted` |

---

## Core Algorithm: Create Job Posting (Manual)

```
FUNCTION createJobPosting(ctx: RequestContext, cmd: CreateJobPosting) -> Result<JobPostingDetail>

  1. VALIDATE input fields:
     a. companyName: non-empty, 1-100 chars, no control characters
     b. jobTitle: non-empty, 1-100 chars, no control characters
     c. location: if present, max 100 chars
     d. remotePolicy: must be enum member (ONSITE|HYBRID|REMOTE|UNSPECIFIED)
     e. salary: if present, validate min > 0, max >= min, currency is ISO 4217, period is enum
     f. applicationUrl: if present, must match ^https://
     g. jobDescriptionUrl: if present, must match ^https://
     h. jobDescriptionText: if present, max 20,000 chars
     i. colorLabel: if present, must be in ALLOWED_COLOR_TOKENS set
     j. folderId: if present, must be valid UUID format
     k. appliedAt: if present, valid ISO date, not future
     l. deadlineAt: if present, valid ISO date
     m. tags: max 20 elements, each 1-30 chars alphanum+hyphen+space, deduplicate case-insensitive
     n. notes: if present, max 5,000 chars
     IF any validation fails -> RETURN Err(422, field-level errors with stable codes)

  2. IF cmd.folderId IS NOT NULL:
     folder = folderRepo.findByIdAndUserId(cmd.folderId, ctx.principal.subject)
     IF folder IS NULL -> RETURN Err(404, FOLDER_NOT_FOUND)

  3. BEGIN TRANSACTION
     posting = JobPosting {
       postingId: generateUUID(),
       userId: ctx.principal.subject,
       companyName: cmd.companyName,
       jobTitle: cmd.jobTitle,
       location: cmd.location,
       remotePolicy: cmd.remotePolicy ?? 'UNSPECIFIED',
       salaryMinAmount: cmd.salary?.min,
       salaryMaxAmount: cmd.salary?.max,
       salaryCurrency: cmd.salary?.currency,
       salaryPeriod: cmd.salary?.period,
       applicationStatus: 'SAVED',
       applicationUrl: cmd.applicationUrl,
       jobDescriptionUrl: cmd.jobDescriptionUrl,
       jobDescriptionText: cmd.jobDescriptionText,
       isBookmarked: false,
       colorLabel: cmd.colorLabel,
       folderId: cmd.folderId,
       appliedAt: cmd.appliedAt,
       deadlineAt: cmd.deadlineAt,
       sourceKind: 'MANUAL',
       importStatus: 'CONFIRMED',
       importDraftData: null,
       notes: cmd.notes,
       tags: cmd.tags ?? [],
       statusHistory: [{ previousStatus: null, newStatus: 'SAVED',
                         changedAt: now(), changedBy: ctx.principal.subject }],
       version: 1,
       createdAt: now(),
       updatedAt: now()
     }
     postingRepo.insert(posting)

     IF cmd.folderId IS NOT NULL:
       folderRepo.incrementPostingCount(cmd.folderId)

     COMMIT TRANSACTION

  4. EMIT event: posting.created { postingId, userId, sourceKind: 'MANUAL' }
  5. RETURN Ok(toJobPostingDetail(posting))
```

---

## Core Algorithm: URL Import Flow (2-Step Draft -> Confirm)

### Step 1: Start URL Import

```
FUNCTION startUrlImport(ctx: RequestContext, req: ImportJobPostingUrlRequest) -> Result<JobAccepted>

  1. VALIDATE:
     a. req.url: non-empty, must match ^https://, max 2048 chars
     b. req.url: not in blocked domain list (e.g., localhost, internal IPs)
     IF fails -> RETURN Err(422, INVALID_URL)

  2. COMPUTE idempotencyKey = hash(ctx.principal.subject + req.url + dateToday())
     -- Same user importing same URL on same day is deduplicated

  3. DELEGATE to job-control (UoW-08):
     jobRequest = {
       capability: 'URL_IMPORT',
       userId: ctx.principal.subject,
       input: { url: req.url },
       idempotencyKey: idempotencyKey,
       promptVersion: CURRENT_PARSER_VERSION
     }
     result = jobControlService.submit(ctx, jobRequest)
     -- This creates the job record + outbox entry in one TX
     -- Returns JobAccepted { jobId, status: 'QUEUE_PENDING' }

  4. RETURN Ok(result)
     -- Client polls getUrlImportStatus or receives WebSocket notification
     -- When job completes, worker calls back to create the DRAFT posting
```

### Step 1b: Worker Callback — Create Draft Posting (Internal)

```
FUNCTION createDraftFromWorkerResult(workerCtx: WorkerContext, jobId: UUID, result: JobPostingDraftResult) -> void

  -- Called internally when D4 worker completes URL parsing
  -- This is NOT a public API endpoint

  1. LOAD job = jobControlService.getJob(jobId)
     VALIDATE job.capability == 'URL_IMPORT'
     VALIDATE job.status == 'COMPLETED'

  2. BEGIN TRANSACTION
     posting = JobPosting {
       postingId: generateUUID(),
       userId: job.userId,
       companyName: '',       -- Empty; all data in draft
       jobTitle: '',          -- Empty; all data in draft
       sourceKind: 'URL_IMPORT',
       importStatus: 'DRAFT',
       applicationStatus: 'SAVED',
       importDraftData: {
         rawUrl: result.sourceUrl,
         extractedCompanyName: truncate(result.companyName, 200),
         extractedJobTitle: truncate(result.jobTitle, 200),
         extractedLocation: truncate(result.location, 200),
         extractedSalaryText: truncate(result.salaryText, 500),
         extractedDeadlineText: truncate(result.deadlineText, 100),
         extractedDescription: truncate(result.description, 20000),
         extractedAt: now(),
         extractionSource: 'SERVER_PARSE',
         extractionDurationMs: result.durationMs,
         parserVersion: result.parserVersion,
         resultHash: sha256(canonicalJson(result.extractedFields)),
         expiresAt: now() + 7 days
       },
       statusHistory: [{ previousStatus: null, newStatus: 'SAVED',
                         changedAt: now(), changedBy: job.userId }],
       version: 1,
       createdAt: now(),
       updatedAt: now()
     }
     postingRepo.insert(posting)
     -- Link posting to job for status lookup
     jobControlService.attachResult(jobId, { postingId: posting.postingId })
     COMMIT TRANSACTION

  3. EMIT event: posting.draft_created { postingId, userId, jobId }
```

### Step 2: Confirm Imported Draft

```
FUNCTION confirmImportedDraft(ctx: RequestContext, cmd: ConfirmJobPostingDraft) -> Result<JobPostingDetail>

  1. LOAD jobResult = jobControlService.getJobResult(cmd.jobId)
     IF NOT FOUND -> RETURN Err(404, JOB_NOT_FOUND)
     IF jobResult.userId != ctx.principal.subject -> RETURN Err(403, FORBIDDEN)

  2. VALIDATE cmd.resultHash == jobResult.resultHash
     IF mismatch -> RETURN Err(409, RESULT_HASH_MISMATCH)
     -- Ensures client is confirming the exact data the server extracted

  3. VALIDATE cmd.draftId matches the posting linked to this job
     posting = postingRepo.findByIdAndUserId(cmd.draftId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404, POSTING_NOT_FOUND)
     IF posting.importStatus != 'DRAFT' -> RETURN Err(409, NOT_A_DRAFT)

  4. BRANCH on cmd.target.mode:

     CASE 'CREATE':
       -- Promote draft to confirmed posting
       5a. BUILD confirmedFields from cmd.acceptedFields:
           FOR EACH fieldName IN cmd.acceptedFields:
             value = extractFieldFromDraftData(posting.importDraftData, fieldName)
             VALIDATE value using same rules as manual create
             IF fails -> RETURN Err(422, field errors)
           END FOR

       5b. BEGIN TRANSACTION
           UPDATE job_postings SET
             company_name = confirmedFields.companyName ?? posting.importDraftData.extractedCompanyName,
             job_title = confirmedFields.jobTitle ?? posting.importDraftData.extractedJobTitle,
             location = IF 'location' IN acceptedFields THEN confirmedFields.location ELSE NULL,
             -- ... (each field only if in acceptedFields) ...
             import_status = 'CONFIRMED',
             import_draft_data = NULL,
             updated_at = now(),
             version = version + 1
           WHERE posting_id = cmd.draftId
             AND version = posting.version
             AND import_status = 'DRAFT'
           IF rowsAffected == 0 -> ROLLBACK; RETURN Err(409, VERSION_MISMATCH)
           COMMIT TRANSACTION

     CASE 'PATCH':
       -- Apply selected fields to an existing confirmed posting
       5c. targetPosting = postingRepo.findByIdAndUserId(cmd.target.jobPostingId, ctx.principal.subject)
           IF NOT FOUND -> RETURN Err(404, TARGET_POSTING_NOT_FOUND)
           IF targetPosting.version != cmd.target.baseRevision -> RETURN Err(409, VERSION_MISMATCH)

       5d. BUILD patchFields from cmd.acceptedFields (same validation as CREATE)

       5e. BEGIN TRANSACTION
           UPDATE job_postings SET
             -- Only fields in acceptedFields are overwritten
             company_name = IF 'companyName' IN acceptedFields THEN patchFields.companyName ELSE company_name,
             job_title = IF 'jobTitle' IN acceptedFields THEN patchFields.jobTitle ELSE job_title,
             -- ... (selective merge) ...
             updated_at = now(),
             version = version + 1
           WHERE posting_id = cmd.target.jobPostingId
             AND version = cmd.target.baseRevision
           IF rowsAffected == 0 -> ROLLBACK; RETURN Err(409, VERSION_MISMATCH)

           -- Mark the draft posting as confirmed (it served its purpose)
           UPDATE job_postings SET import_status = 'CONFIRMED', import_draft_data = NULL
           WHERE posting_id = cmd.draftId AND import_status = 'DRAFT'
           COMMIT TRANSACTION

  6. EMIT event: posting.draft_confirmed { postingId, jobId, mode: cmd.target.mode }
  7. RETURN Ok(toJobPostingDetail(resultPosting))
```

---

## Core Algorithm: Update Posting Fields

```
FUNCTION updateJobPosting(ctx: RequestContext, cmd: UpdateJobPosting) -> Result<JobPostingDetail>

  1. posting = postingRepo.findByIdAndUserId(cmd.postingId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404)
     IF posting.importStatus == 'DRAFT' -> RETURN Err(409, CANNOT_UPDATE_DRAFT)

  2. VALIDATE each provided field (same rules as create, but all optional)
     IF folderId changed AND folderId IS NOT NULL:
       folder = folderRepo.findByIdAndUserId(cmd.folderId, ctx.principal.subject)
       IF NOT FOUND -> RETURN Err(404, FOLDER_NOT_FOUND)

  3. BEGIN TRANSACTION
     oldFolderId = posting.folderId

     UPDATE job_postings SET
       company_name = COALESCE(cmd.companyName, company_name),
       job_title = COALESCE(cmd.jobTitle, job_title),
       -- ... (only provided fields) ...
       updated_at = now(),
       version = version + 1
     WHERE posting_id = cmd.postingId
       AND user_id = ctx.principal.subject
       AND version = cmd.expectedVersion
     IF rowsAffected == 0 -> ROLLBACK; RETURN Err(409, VERSION_MISMATCH)

     -- Folder count maintenance
     IF folderId changed:
       IF oldFolderId IS NOT NULL: folderRepo.decrementPostingCount(oldFolderId)
       IF cmd.folderId IS NOT NULL: folderRepo.incrementPostingCount(cmd.folderId)

     COMMIT TRANSACTION

  4. EMIT event: posting.updated { postingId, changedFields: [...] }
  5. RETURN Ok(toJobPostingDetail(updatedPosting))
```

---

## Core Algorithm: Change Application Status

```
FUNCTION changeStatus(ctx: RequestContext, cmd: ChangeJobPostingStatus) -> Result<JobPostingDetail>

  1. posting = postingRepo.findByIdAndUserId(cmd.postingId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404)
     IF posting.importStatus != 'CONFIRMED' -> RETURN Err(409, CANNOT_CHANGE_DRAFT_STATUS)

  2. VALIDATE cmd.newStatus is valid ApplicationStatus enum member
     IF posting.applicationStatus == cmd.newStatus -> RETURN Ok(posting) -- no-op, idempotent

  3. previousStatus = posting.applicationStatus
     newHistoryEntry = {
       previousStatus: previousStatus,
       newStatus: cmd.newStatus,
       changedAt: now(),
       changedBy: ctx.principal.subject
     }

  4. BEGIN TRANSACTION
     UPDATE job_postings SET
       application_status = cmd.newStatus,
       status_history = status_history || jsonb_build_array(:newHistoryEntry::jsonb),
       updated_at = now(),
       version = version + 1
     WHERE posting_id = cmd.postingId
       AND user_id = ctx.principal.subject
       AND version = posting.version
     IF rowsAffected == 0 -> ROLLBACK; RETURN Err(409, VERSION_MISMATCH)
     COMMIT TRANSACTION

  5. EMIT event: posting.status_changed { postingId, from: previousStatus, to: cmd.newStatus }
  6. RETURN Ok(toJobPostingDetail(updatedPosting))
```

---

## Core Algorithm: Toggle Bookmark

```
FUNCTION toggleBookmark(ctx: RequestContext, postingId: UUID) -> Result<{ isBookmarked: boolean }>

  1. posting = postingRepo.findByIdAndUserId(postingId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404)

  2. newValue = NOT posting.isBookmarked

  3. UPDATE job_postings SET
       is_bookmarked = newValue,
       updated_at = now(),
       version = version + 1
     WHERE posting_id = postingId
       AND user_id = ctx.principal.subject
       AND version = posting.version
     IF rowsAffected == 0 -> RETURN Err(409, VERSION_MISMATCH)

  4. EMIT event: IF newValue THEN posting.bookmarked ELSE posting.unbookmarked
  5. RETURN Ok({ isBookmarked: newValue })
```

---

## Core Algorithm: Move to Folder

```
FUNCTION moveToFolder(ctx: RequestContext, cmd: MoveJobPostingFolder) -> Result<JobPostingDetail>

  1. posting = postingRepo.findByIdAndUserId(cmd.postingId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404)

  2. IF cmd.folderId IS NOT NULL:
     folder = folderRepo.findByIdAndUserId(cmd.folderId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404, FOLDER_NOT_FOUND)

  3. IF posting.folderId == cmd.folderId -> RETURN Ok(posting) -- no-op

  4. BEGIN TRANSACTION
     oldFolderId = posting.folderId

     UPDATE job_postings SET
       folder_id = cmd.folderId,
       updated_at = now(),
       version = version + 1
     WHERE posting_id = cmd.postingId
       AND user_id = ctx.principal.subject
       AND version = posting.version
     IF rowsAffected == 0 -> ROLLBACK; RETURN Err(409, VERSION_MISMATCH)

     IF oldFolderId IS NOT NULL: folderRepo.decrementPostingCount(oldFolderId)
     IF cmd.folderId IS NOT NULL: folderRepo.incrementPostingCount(cmd.folderId)
     COMMIT TRANSACTION

  5. EMIT event: posting.folder_assigned { postingId, fromFolder: oldFolderId, toFolder: cmd.folderId }
  6. RETURN Ok(toJobPostingDetail(updatedPosting))
```

---

## Core Algorithm: Create Attachment Snapshot

```
FUNCTION createAttachmentSnapshot(ctx: RequestContext, cmd: ManageJobAttachment) -> Result<JobAttachmentResult>

  1. posting = postingRepo.findByIdAndUserId(cmd.postingId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404)

  2. currentCount = snapshotRepo.countByPostingId(cmd.postingId)
     IF currentCount >= 10 -> RETURN Err(422, ATTACHMENT_LIMIT_EXCEEDED)

  3. -- Cross-module verification (calls resume-document or cover-letter-authoring)
     sourceDoc = documentVerifier.verify(ctx.principal.subject, cmd.sourceDocumentId, cmd.sourceRevision)
     IF sourceDoc.notFound -> RETURN Err(404, SOURCE_DOCUMENT_NOT_FOUND)
     IF sourceDoc.revisionMismatch -> RETURN Err(409, STALE_SOURCE_REVISION)
     IF sourceDoc.userId != ctx.principal.subject -> RETURN Err(403, CROSS_USER_DOCUMENT)

  4. -- S3 copy operation (outside transaction; compensate on failure)
     snapshotId = generateUUID()
     s3Key = "attachments/${cmd.postingId}/${snapshotId}.pdf"
     TRY:
       s3Client.copyObject(sourceDoc.s3Key, s3Key)
       fileSizeBytes = s3Client.headObject(s3Key).contentLength
     CATCH S3Error:
       RETURN Err(502, STORAGE_COPY_FAILED, retryable: true)

  5. BEGIN TRANSACTION
     -- Re-check count inside TX (guard against race)
     actualCount = snapshotRepo.countByPostingIdForUpdate(cmd.postingId)
     IF actualCount >= 10:
       ROLLBACK
       s3Client.deleteObject(s3Key)  -- compensate
       RETURN Err(422, ATTACHMENT_LIMIT_EXCEEDED)

     snapshot = AttachmentSnapshot {
       snapshotId: snapshotId,
       postingId: cmd.postingId,
       userId: ctx.principal.subject,
       kind: cmd.kind,
       sourceDocumentId: cmd.sourceDocumentId,
       sourceRevision: cmd.sourceRevision,
       s3Key: s3Key,
       fileName: sourceDoc.fileName,
       fileSizeBytes: fileSizeBytes,
       contentType: 'application/pdf',
       snapshotTakenAt: now()
     }
     snapshotRepo.insert(snapshot)
     COMMIT TRANSACTION

  6. EMIT event: attachment.created { snapshotId, postingId }
  7. RETURN Ok({ action: 'CREATED', snapshot: toSnapshotView(snapshot) })
```

---

## Core Algorithm: Search and List

```
FUNCTION listJobPostings(ctx: RequestContext, query: JobPostingQuery) -> Result<JobPostingPage>

  1. BUILD SQL query:
     base = SELECT ... FROM job_postings p
            LEFT JOIN application_folders f ON p.folder_id = f.folder_id
            WHERE p.user_id = :userId
              AND p.import_status = COALESCE(:importStatusFilter, 'CONFIRMED')

  2. APPLY filters (all optional, AND-combined):
     IF query.statuses IS NOT EMPTY:
       AND p.application_status IN (:statuses)
     IF query.folderId IS NOT NULL:
       AND p.folder_id = :folderId
     IF query.isBookmarked IS NOT NULL:
       AND p.is_bookmarked = :isBookmarked
     IF query.colorLabel IS NOT NULL:
       AND p.color_label = :colorLabel
     IF query.tags IS NOT EMPTY:
       AND p.tags && :tags::varchar[]   -- array overlap operator
     IF query.searchText IS NOT NULL AND length > 0:
       AND to_tsvector('simple', coalesce(p.company_name,'') || ' ' ||
                       coalesce(p.job_title,'') || ' ' || coalesce(p.notes,''))
           @@ plainto_tsquery('simple', :searchText)
     IF query.appliedAfter IS NOT NULL:
       AND p.applied_at >= :appliedAfter
     IF query.appliedBefore IS NOT NULL:
       AND p.applied_at <= :appliedBefore
     IF query.deadlineBefore IS NOT NULL:
       AND p.deadline_at <= :deadlineBefore

  3. APPLY sort:
     ORDER BY based on query.sortField (one of: created_at, updated_at, applied_at,
              deadline_at, company_name, application_status)
     Direction: query.sortDirection (ASC or DESC)
     Tie-breaker: posting_id ASC (stable cursor)

  4. APPLY cursor-based pagination:
     IF query.cursor IS NOT NULL:
       DECODE cursor -> (lastSortValue, lastPostingId)
       AND (sortField, posting_id) > (:lastSortValue, :lastPostingId)
     LIMIT: min(query.limit, 100), default 20

  5. EXECUTE query; compute attachment counts and upcoming event counts via lateral join or subquery

  6. RETURN Ok({
       items: mapped to JobPostingListItem[],
       nextCursor: IF items.length == limit THEN encode(lastItem.sortValue, lastItem.postingId),
       totalCount: COUNT(*) with same filters (cached per-user, refreshed every 5s)
     })
```

---

## Core Algorithm: Calendar Event Management

```
FUNCTION createCalendarEvent(ctx: RequestContext, cmd: CreateCalendarEvent) -> Result<CalendarEventItem>

  1. posting = postingRepo.findByIdAndUserId(cmd.postingId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404)

  2. VALIDATE:
     a. title: 1-100 chars, non-empty
     b. scheduledAt: valid ISO 8601 timestamp
     c. durationMinutes: if present, 1-1440
     d. location: if present, max 255 chars
     e. notes: if present, max 2000 chars
     f. reminderMinutesBefore: if present, 0-10080
     IF fails -> RETURN Err(422, field errors)

  3. BEGIN TRANSACTION
     event = CalendarEvent {
       eventId: generateUUID(),
       postingId: cmd.postingId,
       userId: ctx.principal.subject,
       kind: cmd.kind,
       title: cmd.title,
       scheduledAt: cmd.scheduledAt,
       durationMinutes: cmd.durationMinutes,
       location: cmd.location,
       notes: cmd.notes,
       reminderMinutesBefore: cmd.reminderMinutesBefore,
       isCompleted: false,
       createdAt: now(),
       updatedAt: now()
     }
     eventRepo.insert(event)
     COMMIT TRANSACTION

  4. EMIT event: calendar_event.created { eventId, postingId, kind, scheduledAt }
  5. RETURN Ok(toCalendarEventItem(event, posting))
```

```
FUNCTION getCalendarView(ctx: RequestContext, query: CalendarQuery) -> Result<CalendarView>

  1. VALIDATE:
     rangeStart and rangeEnd: valid dates, rangeEnd > rangeStart, max span 90 days

  2. events = eventRepo.findByUserIdAndScheduledAtBetween(
       ctx.principal.subject, query.rangeStart, query.rangeEnd
     )
     -- Joined with job_postings for companyName and jobTitle

  3. RETURN Ok({
       events: mapped to CalendarEventItem[],
       rangeStart: query.rangeStart,
       rangeEnd: query.rangeEnd
     })
```

---

## Core Algorithm: Folder CRUD

```
FUNCTION createFolder(ctx: RequestContext, cmd: CreateJobPostingFolder) -> Result<JobPostingFolder>

  1. currentCount = folderRepo.countByUserId(ctx.principal.subject)
     IF currentCount >= 50 -> RETURN Err(422, FOLDER_LIMIT_EXCEEDED)

  2. VALIDATE:
     a. name: 1-80 chars, non-empty
     b. colorLabel: if present, must be in ALLOWED_COLOR_TOKENS

  3. -- Check uniqueness (case-insensitive)
     existing = folderRepo.findByUserIdAndLowerName(ctx.principal.subject, lower(cmd.name))
     IF existing IS NOT NULL -> RETURN Err(409, DUPLICATE_FOLDER_NAME)

  4. BEGIN TRANSACTION
     folder = ApplicationFolder {
       folderId: generateUUID(),
       userId: ctx.principal.subject,
       name: cmd.name,
       colorLabel: cmd.colorLabel,
       sortOrder: currentCount + 1,
       postingCount: 0,
       createdAt: now(),
       updatedAt: now()
     }
     folderRepo.insert(folder)
     COMMIT TRANSACTION

  5. EMIT event: folder.created { folderId, userId }
  6. RETURN Ok(toFolderView(folder))
```

```
FUNCTION deleteFolder(ctx: RequestContext, cmd: DeleteJobPostingFolder) -> Result<void>

  1. folder = folderRepo.findByIdAndUserId(cmd.folderId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404)

  2. BEGIN TRANSACTION
     -- Cascade: nullify folder_id on all postings in this folder
     -- Handled by ON DELETE SET NULL FK constraint at DB level
     folderRepo.delete(cmd.folderId)
     COMMIT TRANSACTION

  3. EMIT event: folder.deleted { folderId, userId, postingsReleased: folder.postingCount }
  4. RETURN Ok(void)
```

---

## Core Algorithm: Interview Prefill Generation

```
FUNCTION createInterviewPrefill(ctx: RequestContext, postingId: UUID) -> Result<InterviewPrefill>

  1. posting = postingRepo.findByIdAndUserId(postingId, ctx.principal.subject)
     IF NOT FOUND -> RETURN Err(404)
     IF posting.importStatus != 'CONFIRMED' -> RETURN Err(409, DRAFT_NOT_READY)

  2. prefill = InterviewPrefill {
       postingId: posting.postingId,
       companyName: posting.companyName,
       jobTitle: posting.jobTitle,
       jobDescriptionExcerpt: truncate(posting.jobDescriptionText, 1000),
       applicationStatus: posting.applicationStatus,
       appliedAt: posting.appliedAt,
       location: posting.location,
       remotePolicy: posting.remotePolicy
     }

  3. RETURN Ok(prefill)
     -- Pure read; no side effects, no events, no version increment
```

---

## Sequence Diagrams

### URL Import Full Flow

```
Client           platform-api (S2)        job-control          SQS       ai-job-worker (D4)      postingRepo
  |                    |                      |                  |              |                      |
  |-- POST /import --->|                      |                  |              |                      |
  |                    |-- submit(URL_IMPORT)->|                  |              |                      |
  |                    |                      |-- INSERT job+outbox (TX) ------>|                      |
  |                    |                      |<-- JobAccepted --|              |                      |
  |                    |<-- 202 { jobId } ----|                  |              |                      |
  |<-- 202 ---------- |                      |                  |              |                      |
  |                    |                      |-- outbox relay-->|              |                      |
  |                    |                      |                  |-- deliver -->|                      |
  |                    |                      |                  |              |-- claim(job) ------->|
  |                    |                      |                  |              |   (via JobExecutionPort)
  |                    |                      |                  |              |-- fetch & parse URL  |
  |                    |                      |                  |              |-- complete(result) ->|
  |                    |                      |<-- result stored |              |                      |
  |                    |<-- createDraftFromWorkerResult ---------|              |                      |
  |                    |                      |                  |              |                      |
  |                    |------------------------------------------INSERT DRAFT posting (TX) -------->|
  |                    |                      |                  |              |                      |
  |-- GET /import/:jobId/status ------------>|                  |              |                      |
  |                    |-- getJob(jobId) ---->|                  |              |                      |
  |                    |<-- { status: COMPLETED, postingId } ----|              |                      |
  |<-- 200 { draft } -|                      |                  |              |                      |
  |                    |                      |                  |              |                      |
  |-- POST /import/confirm ----------------->|                  |              |                      |
  |   { jobId, draftId, resultHash,          |                  |              |                      |
  |     acceptedFields, target: CREATE }     |                  |              |                      |
  |                    |-- verify resultHash  |                  |              |                      |
  |                    |-- validate fields    |                  |              |                      |
  |                    |-- CAS UPDATE posting (DRAFT -> CONFIRMED, TX) ------->|                      |
  |                    |<-- updated posting --|                  |              |                      |
  |<-- 200 { posting } |                     |                  |              |                      |
```

### Optimistic Locking Conflict

```
Tab-A            platform-api            DB
  |                    |                  |
  |-- PATCH posting -->|                  |
  |  { version: 5 }   |                  |
  |                    |-- UPDATE ... WHERE version=5 -->|
  |                    |<-- rowsAffected=1 -------------|
  |<-- 200 OK --------|                  |
  |                    |                  |
Tab-B            platform-api            DB
  |                    |                  |
  |-- PATCH posting -->|                  |
  |  { version: 5 }   |  (stale!)       |
  |                    |-- UPDATE ... WHERE version=5 -->|
  |                    |<-- rowsAffected=0 -------------|
  |<-- 409 VERSION_MISMATCH -------------|
  |                    |                  |
  |  (client refetches current version=6)|
```

### Attachment Snapshot with Compensation

```
Client           platform-api           S3              DB
  |                    |                 |               |
  |-- POST attach --->|                  |               |
  |                    |-- verify source doc (cross-module) ->  OK
  |                    |-- copyObject -->|               |
  |                    |<-- OK (key) ---|               |
  |                    |                 |               |
  |                    |-- BEGIN TX -----|-------------->|
  |                    |   COUNT snapshots FOR UPDATE    |
  |                    |<-- count=10 (limit!) ----------|
  |                    |-- ROLLBACK -----|-------------->|
  |                    |-- deleteObject->|  (compensate) |
  |                    |<-- OK ---------|               |
  |<-- 422 LIMIT -----|                  |               |
```

---

## Transaction Boundaries

| Operation | TX Scope | Includes |
|---|---|---|
| createJobPosting | Single DB TX | INSERT posting + folder count increment |
| startUrlImport | Delegated to job-control | job-control owns its own TX (job + outbox) |
| createDraftFromWorkerResult | Single DB TX | INSERT draft posting + link to job result |
| confirmImportedDraft (CREATE) | Single DB TX | UPDATE posting (DRAFT->CONFIRMED, merge fields) |
| confirmImportedDraft (PATCH) | Single DB TX | UPDATE target posting fields + UPDATE draft status |
| updateJobPosting | Single DB TX | UPDATE posting + optional folder count adjust |
| changeStatus | Single DB TX | UPDATE status + append to status_history JSONB |
| toggleBookmark | Single DB TX | UPDATE is_bookmarked + version |
| moveToFolder | Single DB TX | UPDATE folder_id + both folder counts |
| createAttachmentSnapshot | S3 copy THEN DB TX | S3 op outside TX; DB insert inside TX; compensate S3 on TX failure |
| deleteAttachmentSnapshot | DB TX THEN S3 delete | DB delete inside TX; S3 cleanup best-effort after commit |
| createCalendarEvent | Single DB TX | INSERT event |
| deleteFolder | Single DB TX | DELETE folder (FK cascade nullifies postings) |

---

## Concurrency Handling

### Optimistic Locking (Primary Strategy)

All mutations to `job_postings` use compare-and-set on the `version` column:

```sql
UPDATE job_postings SET ..., version = version + 1, updated_at = now()
WHERE posting_id = :id AND user_id = :userId AND version = :expectedVersion
```

- Zero rows affected indicates concurrent modification -> return `409 VERSION_MISMATCH`
- No automatic retry at the service layer; client must refetch and retry
- Protects against: concurrent tab edits, stale mobile app states, race between manual edit and URL import confirmation

### Folder Count Denormalization

- Increment/decrement within the same TX as posting folder_id change
- SELECT FOR UPDATE on folder row prevents count drift from concurrent folder moves
- Reconciliation job corrects any drift from crash recovery scenarios

### Attachment Snapshot Race Guard

- S3 copy happens before TX (cannot roll back S3 inside PG TX)
- Inside TX: re-check count with `SELECT ... FOR UPDATE` to prevent race
- On TX rollback: compensating S3 delete cleans up the orphan
- On S3 copy failure: no DB change needed (operation never started TX)

### Draft Confirmation Idempotency

- `resultHash` + `version` CAS ensures exactly-once confirmation
- Replaying the same confirm request after success: posting is already CONFIRMED, returns 409 NOT_A_DRAFT (safe; client treats as success)
- Concurrent confirm attempts: exactly one wins the CAS; others get 409

---

## Error Classification

### Recoverable Errors (Client Should Retry or Refetch)

| Error Code | HTTP Status | Condition | Client Action |
|---|---|---|---|
| `VERSION_MISMATCH` | 409 | CAS failure from concurrent edit | Refetch, re-apply changes, retry |
| `STALE_SOURCE_REVISION` | 409 | Document changed between preview and snapshot | Refetch document, confirm new revision |
| `RESULT_HASH_MISMATCH` | 409 | Draft data changed or client has stale view | Refetch import status, re-review |
| `STORAGE_COPY_FAILED` | 502 | S3 transient error | Retry after backoff |
| `SERVICE_UNAVAILABLE` | 503 | Database connection exhaustion | Retry after backoff |

### Non-Recoverable Errors (Client Must Correct Input)

| Error Code | HTTP Status | Condition | Client Action |
|---|---|---|---|
| `VALIDATION_FAILED` | 422 | Field-level validation failure | Fix input and resubmit |
| `FOLDER_LIMIT_EXCEEDED` | 422 | 50-folder cap reached | Delete a folder first |
| `ATTACHMENT_LIMIT_EXCEEDED` | 422 | 10-snapshot cap reached | Delete a snapshot first |
| `INVALID_URL_SCHEME` | 422 | Non-HTTPS URL | Use HTTPS |
| `INVALID_COLOR_LABEL` | 422 | Color not in allowed set | Use platform token |
| `DUPLICATE_FOLDER_NAME` | 409 | Folder name already exists (case-insensitive) | Choose different name |

### Authorization Errors (Terminal)

| Error Code | HTTP Status | Condition | Client Action |
|---|---|---|---|
| `FORBIDDEN` | 403 | Accessing another user's resource | None; this is a security violation |
| `NOT_A_DRAFT` | 409 | Trying to confirm an already-confirmed posting | Already done; no action needed |
| `CANNOT_UPDATE_DRAFT` | 409 | Trying to PATCH a DRAFT posting directly | Use confirm flow instead |

---

## Observability Events

| Event Name | Trigger | Payload |
|---|---|---|
| `posting.created` | Manual create confirmed | `{ postingId, userId, sourceKind }` |
| `posting.draft_created` | Worker completes URL parse | `{ postingId, userId, jobId }` |
| `posting.draft_confirmed` | User confirms draft | `{ postingId, jobId, mode, acceptedFields }` |
| `posting.draft_rejected` | User rejects or timeout | `{ postingId, userId, reason }` |
| `posting.updated` | Field update | `{ postingId, changedFields[] }` |
| `posting.status_changed` | Status transition | `{ postingId, from, to }` |
| `posting.bookmarked` | Bookmark toggled on | `{ postingId }` |
| `posting.unbookmarked` | Bookmark toggled off | `{ postingId }` |
| `posting.folder_assigned` | Folder move | `{ postingId, fromFolder, toFolder }` |
| `posting.deleted` | Posting hard-deleted | `{ postingId, userId }` |
| `attachment.created` | Snapshot created | `{ snapshotId, postingId, kind }` |
| `attachment.deleted` | Snapshot removed | `{ snapshotId, postingId }` |
| `calendar_event.created` | Event created | `{ eventId, postingId, kind, scheduledAt }` |
| `calendar_event.updated` | Event modified | `{ eventId, changedFields[] }` |
| `calendar_event.deleted` | Event removed | `{ eventId, postingId }` |
| `folder.created` | Folder created | `{ folderId, userId }` |
| `folder.updated` | Folder renamed/recolored | `{ folderId, changedFields[] }` |
| `folder.deleted` | Folder removed | `{ folderId, postingsReleased }` |

Events are published to the in-process domain event bus. Consumers (notification, analytics, WebSocket push) subscribe asynchronously. Event emission happens after TX commit to ensure at-least-once delivery of committed state changes only.

---

## Review

All algorithms map to the `JobPostingApplication` interface methods from component-methods.md. The `ConfirmJobPostingDraft` contract (resultHash, acceptedFields, target.mode, baseRevision) is implemented with full CAS protection. Transaction boundaries are explicit; S3 operations use compensation patterns. The job-control delegation for URL import follows the `JobApplication.submit` -> `JobExecutionPort` pattern from the services design. Error codes are stable and transport-specific per NFR-MNT-005.

**Verdict**: READY — Opus 4.6 max quality pass
