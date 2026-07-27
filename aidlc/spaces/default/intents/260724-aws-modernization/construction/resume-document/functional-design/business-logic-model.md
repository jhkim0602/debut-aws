# Business Logic Model — resume-document

## Upstream Coverage

| Artifact | Reference Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-04-resume-document.md` |
| Requirements | `inception/requirements-analysis/requirements.md` (FR-CAR, NFR-MNT-005, NFR-DAT) |
| Components | `inception/application-design/components.md` sec 5 U2 |
| Component Methods | `inception/application-design/component-methods.md` sec 4.2 `ResumeDocumentApplication`, sec 4.3 `CareerAiApplication`, sec 4.4 `JobApplication` |
| Services | `inception/application-design/services.md` sec 5 S2 (resume-document module, career-ai adapter, job-control) |

---

## API Endpoint-to-Domain-Operation Mapping

| HTTP Method | Path | Application Method | Domain Operation |
|---|---|---|---|
| GET | `/api/resumes` | `list(ctx, query)` | Query: list user's resumes |
| GET | `/api/resumes/:id` | `get(ctx, resumeId)` | Query: load full aggregate |
| POST | `/api/resumes` | `create(ctx, command)` | Command: create new resume |
| PATCH | `/api/resumes/:id` | `update(ctx, command)` | Command: CAS content edit |
| DELETE | `/api/resumes/:id` | `remove(ctx, resumeId)` | Command: delete DRAFT resume |
| POST | `/api/resumes/:id/activate` | `setActive(ctx, resumeId)` | Command: active-selection swap |
| POST | `/api/resumes/:id/archive` | (implicit via update) | Command: archive resume |
| POST | `/api/resumes/:id/promote` | (implicit via update) | Command: ARCHIVED to DRAFT |
| POST | `/api/resumes/:id/link-target` | `linkTarget(ctx, command)` | Command: set target posting |
| POST | `/api/resumes/:id/import` | `startImport(ctx, request)` | Command: dispatch import job |
| POST | `/api/resumes/:id/generate-target` | `startTargetGeneration(ctx, request)` | Command: dispatch AI generation |
| POST | `/api/resumes/:id/apply-draft` | `applyGeneratedDraft(ctx, command)` | Command: accept AI draft |
| POST | `/api/resumes/:id/export` | `export(ctx, command)` | Command: dispatch PDF export |
| GET | `/api/resumes/:id/revisions` | (query method) | Query: revision history |
| GET | `/api/resumes/:id/revisions/:rev` | (query method) | Query: specific snapshot |
| GET | `/api/resumes/:id/exports` | (query method) | Query: export history |
| POST | `/api/resumes/:id/coach` | `streamResumeCoach(ctx, request)` via career-ai | Command: start SSE coach stream |

---

## Core Algorithms

### Algorithm 1: Resume Creation

```
FUNCTION createResume(ctx: RequestContext, cmd: CreateResume) -> Result<ResumeDocument>

  INPUT:
    cmd.title: string (1-128 chars)
    cmd.importSourceKind: 'MANUAL' | 'TEMPLATE'
    cmd.templateId?: UUID
    cmd.personalInfo?: PersonalInfo (optional pre-fill)
    cmd.idempotencyKey: string

  STEPS:
    1. VALIDATE ctx.principal is authenticated
    2. CHECK idempotency:
       existing = idempotencyStore.find(ctx.principal.subject, cmd.idempotencyKey, 'resume.create')
       IF existing: RETURN Result.ok(existing.result)

    3. CHECK resume count:
       count = resumeRepo.countByUserId(ctx.principal.subject)
       IF count >= 50: RETURN Result.err(VALIDATION_RESUME_LIMIT_REACHED)

    4. VALIDATE cmd.title: length 1-128, no control characters
       IF invalid: RETURN Result.err(VALIDATION_BODY_INVALID, fieldErrors)

    5. GENERATE id = gen_random_uuid()

    6. BUILD initial state:
       resume = {
         id, userId: ctx.principal.subject,
         title: cmd.title, status: 'DRAFT', baseRevision: 1,
         personalInfo: cmd.personalInfo ?? EMPTY_PERSONAL_INFO,
         summary: null,
         workExperiences: [], educations: [], skills: [],
         certifications: [], projects: [], languages: [],
         customSections: [],
         importSourceKind: cmd.importSourceKind,
         templateId: cmd.templateId ?? null,
         targetPostingId: null,
         lockedAt: null, lockedByJobId: null, lockKind: null,
         coachOperationId: null,
         createdAt: now(), updatedAt: now(), version: 1
       }

    7. IF cmd.templateId:
       template = templateStore.load(cmd.templateId)
       IF NOT template: RETURN Result.err(VALIDATION_TEMPLATE_NOT_FOUND)
       APPLY template structure to resume (sections, ordering)
       NOTE: baseRevision stays 1 (template seeding is not a user edit)

    8. BEGIN TRANSACTION:
       resumeRepo.insert(resume)
       snapshotRepo.insert({
         id: gen_random_uuid(), resumeId: id, baseRevision: 1,
         snapshotData: serialize(resume),
         changeKind: 'USER_EDIT', changedSections: ['*'],
         changedBySubject: ctx.principal.subject,
         correlationId: ctx.correlationId, createdAt: now()
       })
       idempotencyStore.record(ctx.principal.subject, cmd.idempotencyKey, 'resume.create', resume)
    9. COMMIT TRANSACTION

   10. EMIT event: resume.created { resumeId: id, userId, correlationId }
   11. RETURN Result.ok(toResumeDocument(resume))
```

---

### Algorithm 2: Content Edit (Generic CAS Pattern)

```
FUNCTION updateResume(ctx: RequestContext, cmd: UpdateResume) -> Result<ResumeDocument>

  INPUT:
    cmd.resumeId: UUID
    cmd.baseRevision: integer (caller's known revision)
    cmd.sections: Map<ResumeSectionKey, SectionPayload>
      -- keys: 'personalInfo' | 'summary' | 'workExperiences' | 'educations'
      --       | 'skills' | 'certifications' | 'projects' | 'languages'
      --       | 'customSections'

  STEPS:
    1. LOAD resume = resumeRepo.findById(cmd.resumeId)
       IF NOT FOUND: RETURN Result.err(VALIDATION_RESOURCE_NOT_FOUND)

    2. AUTHORIZE: IF resume.userId !== ctx.principal.subject:
       RETURN Result.err(ACCESS_RESOURCE_FORBIDDEN)

    3. CHECK status: IF resume.status === 'ARCHIVED':
       RETURN Result.err(CONFLICT_ARCHIVED_IMMUTABLE)

    4. CHECK lock: IF resume.lockedAt IS NOT NULL:
       RETURN Result.err(CONFLICT_RESUME_LOCKED, { lockedByJobId: resume.lockedByJobId, lockKind: resume.lockKind })

    5. CAS CHECK: IF resume.baseRevision !== cmd.baseRevision:
       RETURN Result.err(CONFLICT_STALE_REVISION, { currentRevision: resume.baseRevision })

    6. VALIDATE each section in cmd.sections:
       errors = []
       FOR EACH (key, payload) IN cmd.sections:
         sectionErrors = validateSection(key, payload)
         IF sectionErrors: errors.push(...sectionErrors)
       IF errors.length > 0: RETURN Result.err(VALIDATION_BODY_INVALID, { fields: errors })

    7. APPLY changes in-memory:
       changedSections = []
       FOR EACH (key, payload) IN cmd.sections:
         resume[key] = applySection(key, resume[key], payload)
         changedSections.push(key)

    8. INCREMENT revision:
       newRevision = resume.baseRevision + 1
       resume.baseRevision = newRevision
       resume.updatedAt = now()
       resume.version = resume.version + 1

    9. CONDITIONAL UPDATE (database-level CAS):
       affected = resumeRepo.conditionalUpdate(
         WHERE: { id: cmd.resumeId, base_revision: cmd.baseRevision, version: resume.version - 1 },
         SET: { ...changedFields, base_revision: newRevision, updated_at: now(), version: resume.version }
       )
       IF affected === 0: RETURN Result.err(CONFLICT_STALE_REVISION)
         -- another transaction committed between our read and write

   10. WRITE snapshot (same transaction or immediately after):
       snapshotRepo.insert({
         id: gen_random_uuid(), resumeId: cmd.resumeId,
         baseRevision: newRevision,
         snapshotData: serialize(resume),
         changeKind: 'USER_EDIT', changedSections,
         changedBySubject: ctx.principal.subject,
         correlationId: ctx.correlationId, createdAt: now()
       })

   11. EMIT event: resume.updated { resumeId, userId, baseRevision: newRevision, changedSections, correlationId }
   12. RETURN Result.ok(toResumeDocument(resume))
```

---

### Algorithm 3: SetActive (Active-Selection Swap)

```
FUNCTION setActive(ctx: RequestContext, resumeId: UUID) -> Result<ResumeDocument>

  STEPS:
    1. LOAD target = resumeRepo.findById(resumeId)
       IF NOT FOUND: RETURN Result.err(VALIDATION_RESOURCE_NOT_FOUND)

    2. AUTHORIZE: owner check

    3. IF target.status === 'ACTIVE':
       RETURN Result.ok(toResumeDocument(target))  -- idempotent

    4. IF target.status === 'ARCHIVED':
       RETURN Result.err(CONFLICT_MUST_PROMOTE_FIRST)

    5. IF target.lockedAt IS NOT NULL:
       RETURN Result.err(CONFLICT_RESUME_LOCKED)

    6. BEGIN SERIALIZABLE TRANSACTION:
       -- Step 6a: find current active (if any)
       currentActive = resumeRepo.findByUserIdAndStatus(ctx.principal.subject, 'ACTIVE')

       -- Step 6b: archive the current active
       IF currentActive:
         resumeRepo.update(currentActive.id, {
           status: 'ARCHIVED', updatedAt: now(), version: currentActive.version + 1
         })
         snapshotRepo.insert({
           resumeId: currentActive.id, baseRevision: currentActive.baseRevision,
           snapshotData: serialize(currentActive with status='ARCHIVED'),
           changeKind: 'STATUS_CHANGE', changedSections: [],
           changedBySubject: ctx.principal.subject, correlationId: ctx.correlationId
         })

       -- Step 6c: activate the target
       resumeRepo.update(resumeId, {
         status: 'ACTIVE', updatedAt: now(), version: target.version + 1
       })
       snapshotRepo.insert({
         resumeId: resumeId, baseRevision: target.baseRevision,
         snapshotData: serialize(target with status='ACTIVE'),
         changeKind: 'STATUS_CHANGE', changedSections: [],
         changedBySubject: ctx.principal.subject, correlationId: ctx.correlationId
       })

    7. COMMIT TRANSACTION
       -- The partial unique index ensures no race condition:
       -- if two concurrent setActive requests exist, one will fail on commit

    8. EMIT events:
       IF currentActive: EMIT resume.archived { resumeId: currentActive.id, swappedBy: resumeId }
       EMIT resume.activated { resumeId, userId, correlationId }

    9. RETURN Result.ok(toResumeDocument(refreshed target))
```

---

### Algorithm 4: Dispatch Target-Generation Job

```
FUNCTION startTargetGeneration(ctx: RequestContext, req: GenerateTargetResumeRequest) -> Result<JobAccepted>

  INPUT:
    req.resumeId: UUID
    req.targetPostingId?: UUID (overrides resume.target_posting_id if provided)
    req.options?: GenerationOptions (tone, focus areas)

  STEPS:
    1. LOAD resume, authorize owner, check not ARCHIVED

    2. CHECK lock:
       IF resume.lockedAt IS NOT NULL:
       RETURN Result.err(CONFLICT_RESUME_LOCKED)

    3. RESOLVE target posting:
       postingId = req.targetPostingId ?? resume.targetPostingId
       IF postingId IS NULL: RETURN Result.err(VALIDATION_TARGET_POSTING_REQUIRED)

    4. VALIDATE posting exists and belongs to user:
       posting = jobPostingModule.getForValidation(ctx, postingId)
       IF NOT posting: RETURN Result.err(VALIDATION_POSTING_NOT_FOUND)
       IF posting.userId !== ctx.principal.subject: RETURN Result.err(ACCESS_RESOURCE_FORBIDDEN)

    5. SNAPSHOT resume for job input:
       inputSnapshot = serialize(resume)
       inputHash = sha256(inputSnapshot)
       snapshotRef = store input snapshot for job (S3 or inline in payload based on size)

    6. BUILD job request:
       jobRequest = GenerateTargetResumeRequest {
         type: 'GENERATE_TARGET_RESUME',
         resumeId: resume.id,
         baseRevision: resume.baseRevision,
         targetPostingId: postingId,
         userId: ctx.principal.subject,
         options: req.options ?? DEFAULT_GENERATION_OPTIONS
       }

    7. SUBMIT to job-control (same DB transaction as lock):
       BEGIN TRANSACTION:
         -- Submit job
         jobAccepted = jobApplication.submit(ctx, jobRequest)
           -- job-control creates job row + outbox in its tables

         -- Lock resume
         affected = resumeRepo.conditionalUpdate(
           WHERE: { id: resume.id, locked_at: NULL, version: resume.version },
           SET: {
             lockedAt: now(), lockedByJobId: jobAccepted.jobId,
             lockKind: 'TARGET_GENERATE',
             targetPostingId: postingId,  -- also persist the link
             updatedAt: now(), version: resume.version + 1
           }
         )
         IF affected === 0:
           ROLLBACK
           RETURN Result.err(CONFLICT_CONCURRENT_MODIFICATION)
       COMMIT TRANSACTION

    8. EMIT event: resume.generation_dispatched { resumeId, jobId, targetPostingId, correlationId }
    9. RETURN Result.ok(jobAccepted)
```

---

### Algorithm 5: Apply Generated Draft

```
FUNCTION applyGeneratedDraft(ctx: RequestContext, cmd: ApplyGeneratedResumeDraft) -> Result<ResumeDocument>

  INPUT:
    cmd.draft: AiDraftReference { draftId, resourceRef, baseRevision, operationId, inputHash }
    cmd.acceptedSections: ResumeSectionKey[]  -- subset of ['summary','workExperiences','skills','certifications','projects']
    cmd.idempotencyKey: string

  STEPS:
    1. CHECK idempotency:
       existing = idempotencyStore.find(ctx.principal.subject, cmd.idempotencyKey, 'resume.applyDraft')
       IF existing: RETURN Result.ok(existing.result)

    2. VALIDATE draft reference:
       -- resourceRef must point to a resume owned by ctx.principal.subject
       IF cmd.draft.resourceRef.type !== 'resume': RETURN Result.err(VALIDATION_BODY_INVALID)
       resumeId = cmd.draft.resourceRef.id

    3. LOAD resume, authorize owner

    4. CHECK lock (resume may or may not be locked depending on draft source):
       -- If draft came from target-generation job, resume IS locked; unlock as part of apply
       -- If draft came from coach stream, resume is NOT locked
       isJobDraft = resume.lockedByJobId IS NOT NULL
         AND resume.lockedByJobId matches a job whose result contains cmd.draft.draftId

    5. VALIDATE draft not expired:
       draftResult = loadDraftResult(cmd.draft)
       IF NOT draftResult: RETURN Result.err(VALIDATION_DRAFT_NOT_FOUND)
       IF now() > draftResult.expiresAt: RETURN Result.err(VALIDATION_DRAFT_EXPIRED)

    6. VALIDATE inputHash:
       IF draftResult.inputHash !== cmd.draft.inputHash:
       RETURN Result.err(VALIDATION_DRAFT_INTEGRITY_MISMATCH)

    7. CHECK base_revision stale:
       IF cmd.draft.baseRevision !== resume.baseRevision:
         RETURN Result.ok({
           status: 'STALE',
           advisory: draftResult.payload,
           currentRevision: resume.baseRevision,
           draftRevision: cmd.draft.baseRevision
         })
         -- caller must reload and decide whether to manually apply sections

    8. FILTER accepted sections to allowlist:
       ALLOWED = ['summary', 'workExperiences', 'skills', 'certifications', 'projects']
       effectiveSections = cmd.acceptedSections.filter(s => ALLOWED.includes(s))
       IF effectiveSections.length === 0: RETURN Result.err(VALIDATION_NO_APPLICABLE_SECTIONS)

    9. APPLY accepted sections from draft to resume:
       FOR EACH sectionKey IN effectiveSections:
         resume[sectionKey] = draftResult.payload[sectionKey]

   10. INCREMENT revision, update timestamp, version

   11. BEGIN TRANSACTION:
       -- CAS update
       resumeRepo.conditionalUpdate(
         WHERE: { id: resumeId, base_revision: cmd.draft.baseRevision, version: resume.version - 1 },
         SET: { ...applied sections, base_revision: newRevision, updated_at: now(), version: resume.version }
       )
       -- Clear lock if this was a job-based draft
       IF isJobDraft:
         resumeRepo.update(resumeId, { lockedAt: null, lockedByJobId: null, lockKind: null })
       -- Write snapshot
       snapshotRepo.insert({ changeKind: 'AI_ACCEPT', changedSections: effectiveSections, ... })
       -- Record idempotency
       idempotencyStore.record(...)
   12. COMMIT TRANSACTION

   13. EMIT events:
       resume.draft_applied { resumeId, draftId, acceptedSections, baseRevision: newRevision }
       IF isJobDraft: resume.unlocked { resumeId, jobId }

   14. RETURN Result.ok(toResumeDocument(resume))
```

---

### Algorithm 6: PDF Export Dispatch

```
FUNCTION export(ctx: RequestContext, cmd: ExportResume) -> Result<ExportReceipt>

  INPUT:
    cmd.resumeId: UUID
    cmd.templateId?: UUID (overrides default)

  STEPS:
    1. LOAD resume, authorize owner

    2. CHECK status:
       IF resume.status === 'ARCHIVED': RETURN Result.err(CONFLICT_ARCHIVED_NO_EXPORT)

    3. CHECK lock:
       IF resume.lockedAt IS NOT NULL: RETURN Result.err(CONFLICT_RESUME_LOCKED)

    4. RESOLVE template:
       templateId = cmd.templateId ?? resume.templateId ?? DEFAULT_PDF_TEMPLATE_ID
       template = templateStore.load(templateId)
       IF NOT template: RETURN Result.err(VALIDATION_TEMPLATE_NOT_FOUND)

    5. SNAPSHOT for export:
       exportSnapshot = serialize(resume)

    6. BUILD job request and submit:
       BEGIN TRANSACTION:
         jobAccepted = jobApplication.submit(ctx, {
           type: 'PDF_EXPORT',
           resumeId: resume.id,
           resumeSnapshot: exportSnapshot,
           templateId, userId: ctx.principal.subject
         })

         -- Lock resume
         resumeRepo.conditionalUpdate(
           WHERE: { id: resume.id, locked_at: NULL, version: resume.version },
           SET: { lockedAt: now(), lockedByJobId: jobAccepted.jobId, lockKind: 'PDF_EXPORT', version++ }
         )

         -- Create export record
         exportRecordRepo.insert({
           id: gen_random_uuid(), resumeId: resume.id,
           jobId: jobAccepted.jobId, templateId,
           baseRevisionAtExport: resume.baseRevision,
           status: 'PENDING', createdAt: now()
         })
       COMMIT TRANSACTION

    7. EMIT event: resume.export_dispatched { resumeId, jobId, templateId, correlationId }
    8. RETURN Result.ok({ jobId: jobAccepted.jobId, resumeId: resume.id, status: 'PENDING' })
```

---

### Algorithm 7: Job Completion Handler

```
FUNCTION onJobTerminal(jobId: UUID, terminalStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED', result?: JobResult)

  STEPS:
    1. FIND resume locked by this job:
       resume = resumeRepo.findByLockedByJobId(jobId)
       IF NOT FOUND:
         log.warn('job_terminal_no_locked_resume', { jobId, terminalStatus })
         RETURN  -- idempotent; may have been force-unlocked

    2. DETERMINE lock kind:
       lockKind = resume.lockKind

    3. UNLOCK resume:
       resumeRepo.update(resume.id, {
         lockedAt: null, lockedByJobId: null, lockKind: null,
         updatedAt: now(), version: resume.version + 1
       })

    4. UPDATE export record (if PDF_EXPORT):
       IF lockKind === 'PDF_EXPORT':
         IF terminalStatus === 'COMPLETED':
           exportRecordRepo.update(
             WHERE: { jobId },
             SET: { status: 'COMPLETED', artifactS3Key: result.s3Key,
                    artifactSizeBytes: result.sizeBytes,
                    presignedUrlExpiresAt: now() + 1h, completedAt: now() }
           )
         ELSE:
           exportRecordRepo.update(
             WHERE: { jobId },
             SET: { status: 'FAILED', errorCode: result?.errorCode ?? 'UNKNOWN', completedAt: now() }
           )

    5. EMIT events:
       resume.unlocked { resumeId, jobId, reason: terminalStatus }
       IF terminalStatus === 'FAILED':
         resume.job_failed { resumeId, jobId, lockKind, errorCode }

    6. LOG structured event with correlation
```

---

### Algorithm 8: Import Flow (Synchronous: LINKEDIN_JSON / TEMPLATE)

```
FUNCTION startImport_sync(ctx: RequestContext, req: NormalizeResumeRequest) -> Result<ResumeDocument>

  PRECONDITION: req.importSourceKind IN ('LINKEDIN_JSON', 'TEMPLATE')

  STEPS:
    1. CHECK resume count limit (same as create)

    2. PARSE input:
       IF LINKEDIN_JSON:
         parsed = linkedInParser.parse(req.payload)
       ELIF TEMPLATE:
         parsed = templateStore.loadAndExpand(req.templateId)

    3. VALIDATE parsed content:
       { validatedResume, warnings, truncations } = validateAndNormalize(parsed)
       IF validatedResume.personalInfo.fullName IS EMPTY AND no content sections:
         RETURN Result.err(VALIDATION_IMPORT_INSUFFICIENT_DATA)

    4. CREATE resume (same as createResume but with pre-filled content):
       resume = buildResumeFromImport(ctx, validatedResume, req.importSourceKind)

    5. PERSIST (transaction: resume + snapshot + idempotency)

    6. RETURN Result.ok(toResumeDocument(resume), { warnings, truncations })
```

### Algorithm 9: Import Flow (Asynchronous: PDF_PARSE)

```
FUNCTION startImport_async(ctx: RequestContext, req: NormalizeResumeRequest) -> Result<JobAccepted>

  PRECONDITION: req.importSourceKind === 'PDF_PARSE'

  STEPS:
    1. CHECK resume count limit

    2. VALIDATE file reference:
       IF NOT validUploadReference(req.fileRef): RETURN Result.err(VALIDATION_BODY_INVALID)

    3. CREATE placeholder resume (DRAFT, minimal content, locked immediately):
       resume = {
         id: gen_random_uuid(), userId: ctx.principal.subject,
         title: req.suggestedTitle ?? 'Imported Resume',
         status: 'DRAFT', baseRevision: 1,
         importSourceKind: 'PDF_PARSE',
         ... empty sections ...
       }

    4. SUBMIT job to job-control:
       BEGIN TRANSACTION:
         resumeRepo.insert(resume)
         jobAccepted = jobApplication.submit(ctx, {
           type: 'RESUME_NORMALIZE',
           resumeId: resume.id, fileRef: req.fileRef,
           userId: ctx.principal.subject
         })
         -- Lock the placeholder
         resumeRepo.update(resume.id, {
           lockedAt: now(), lockedByJobId: jobAccepted.jobId, lockKind: 'NORMALIZE'
         })
       COMMIT TRANSACTION

    5. RETURN Result.ok(jobAccepted)
       -- On job completion, the handler will populate the resume content and unlock
```

---

### Algorithm 10: Coach Stream Coordination

```
FUNCTION streamResumeCoach(ctx: RequestContext, req: ResumeCoachRequest) -> AsyncIterable<CareerAiStreamEvent>

  NOTE: This method is on CareerAiApplication, not ResumeDocumentApplication.
        Resume-document module participates by validating ownership and managing coachOperationId.

  STEPS:
    1. LOAD resume by req.resumeId, authorize owner

    2. CHECK coach conflict:
       IF resume.coachOperationId IS NOT NULL:
         -- check if previous operation is still alive (timeout: 5 minutes)
         IF operationStillAlive(resume.coachOperationId):
           RETURN Result.err(CONFLICT_COACH_ACTIVE)
         ELSE:
           -- stale operation; clear it
           resumeRepo.update(resume.id, { coachOperationId: null })

    3. GENERATE operationId = gen_random_uuid()

    4. SET coach operation:
       resumeRepo.update(resume.id, { coachOperationId: operationId, updatedAt: now() })
       -- NOTE: does NOT increment base_revision, does NOT lock

    5. BUILD prompt context from resume content + target posting (if linked)

    6. INVOKE career-ai adapter streaming:
       stream = bedrockAdapter.converseStream(promptContext)

    7. YIELD events to client:
       YIELD { type: 'started', operationId, sequence: 0 }
       seq = 1
       FOR EACH chunk IN stream:
         YIELD { type: 'delta', operationId, sequence: seq++, text: chunk }
       -- On stream completion:
       draftPayload = assembleFinalDraft(allChunks)
       generatedDraft = {
         draftId: gen_random_uuid(), resourceRef: { type: 'resume', id: resume.id },
         baseRevision: resume.baseRevision, operationId, inputHash: sha256(promptContext),
         expiresAt: now() + 1h, payload: draftPayload, meta: invocationMeta
       }
       YIELD { type: 'final', operationId, sequence: seq, draft: generatedDraft, meta }

    8. CLEAR coach operation:
       resumeRepo.update(resume.id, { coachOperationId: null })

    9. ON ERROR:
       YIELD { type: 'error', operationId, sequence: seq, error: mapToAppError(err) }
       resumeRepo.update(resume.id, { coachOperationId: null })
       -- stream terminates; client must start a new request if desired
```

---

## Primary Flow Sequence Diagrams

### Sequence: Content Edit with CAS

```
Client              ResumeService         ResumeRepo           SnapshotRepo
  |                      |                    |                     |
  |--PATCH /resumes/:id->|                    |                     |
  |  {baseRevision: 3,   |                    |                     |
  |   sections: {...}}   |                    |                     |
  |                      |--findById(id)----->|                     |
  |                      |<---resume(rev=3)---|                     |
  |                      |                    |                     |
  |                      |--[validate, apply]-|                     |
  |                      |                    |                     |
  |                      |--conditionalUpdate-|                     |
  |                      |  WHERE rev=3       |                     |
  |                      |<---affected=1------|                     |
  |                      |                    |                     |
  |                      |--insert(snapshot)--|------------------->|
  |                      |                    |                     |
  |<--200 {rev: 4}-------|                    |                     |
```

### Sequence: SetActive with Swap

```
Client         ResumeService        ResumeRepo              EventBus
  |                 |                    |                      |
  |--POST activate->|                    |                      |
  |                 |--findById(B)------>|                      |
  |                 |<--resume B(DRAFT)--|                      |
  |                 |                    |                      |
  |                 |--BEGIN SERIALIZABLE|                      |
  |                 |--findActive(user)->|                      |
  |                 |<--resume A(ACTIVE)-|                      |
  |                 |                    |                      |
  |                 |--update A: ARCHIVED|                      |
  |                 |--update B: ACTIVE  |                      |
  |                 |--COMMIT----------->|                      |
  |                 |                    |                      |
  |                 |--emit(archived A)--|------------------->  |
  |                 |--emit(activated B)-|------------------->  |
  |<--200 resume B--|                    |                      |
```

### Sequence: Target Generation Dispatch and Apply

```
Client        ResumeService      JobApplication     SQS/Worker     JobControl
  |                |                   |                |               |
  |--POST generate>|                   |                |               |
  |                |--validate+lock--->|                |               |
  |                |                   |--submit(job)-->|               |
  |                |                   |<-jobAccepted---|               |
  |                |<--lock resume-----|                |               |
  |<--202 {jobId}--|                   |                |               |
  |                |                   |                |               |
  |  ... time passes (worker executes) ...             |               |
  |                |                   |                |--complete---->|
  |                |                   |                |               |
  |                |<------onJobTerminal(jobId, COMPLETED, result)------|
  |                |--unlock resume----|                |               |
  |                |                   |                |               |
  |--GET job status|-->getStatus------>|                |               |
  |<--{COMPLETED, draftResult}---------|                |               |
  |                |                   |                |               |
  |--POST apply--->|                   |                |               |
  |  {draftRef,    |                   |                |               |
  |   sections}    |                   |                |               |
  |                |--CAS apply------->|                |               |
  |                |--write snapshot-->|                |               |
  |<--200 updated--|                   |                |               |
```

### Sequence: Coach Stream

```
Client(SSE)     CareerAiApp      ResumeService     BedrockAdapter
  |                 |                  |                  |
  |--POST /coach--->|                  |                  |
  |                 |--validate+lock-->|                  |
  |                 |  coachOpId       |                  |
  |                 |                  |                  |
  |                 |--converseStream--|----------------->|
  |<--SSE started---|                  |                  |
  |<--SSE delta-----|<-----------------|-chunk------------|
  |<--SSE delta-----|<-----------------|-chunk------------|
  |<--SSE delta-----|<-----------------|-chunk------------|
  |<--SSE final-----|  (draft built)   |                  |
  |                 |--clear coachOp-->|                  |
  |                 |                  |                  |
  | ... user reviews draft ...         |                  |
  |                 |                  |                  |
  |--POST apply---->|  (separate HTTP request)           |
  |   {draftRef}    |--applyDraft----->|                  |
  |<--200 updated---|                  |                  |
```

---

## Transaction Boundaries

| Operation | Transaction Scope | Isolation Level | Atomicity Guarantee |
|---|---|---|---|
| `create` | resume INSERT + snapshot INSERT + idempotency record | READ COMMITTED | All-or-nothing: resume and snapshot |
| `update` | conditional UPDATE + snapshot INSERT | READ COMMITTED | CAS ensures no lost updates |
| `setActive` | UPDATE old ACTIVE + UPDATE target + 2 snapshots | SERIALIZABLE | Both status changes or neither |
| `remove` | DELETE resume (cascades to snapshots and exports) | READ COMMITTED | Cascade is atomic |
| `startTargetGeneration` | job-control submit + resume lock | READ COMMITTED | Job exists iff lock acquired |
| `export` | job-control submit + resume lock + export record INSERT | READ COMMITTED | All three or none |
| `applyGeneratedDraft` | conditional UPDATE + snapshot + unlock (if job) + idempotency | READ COMMITTED | Content+unlock atomic |
| `onJobTerminal` | resume unlock + export record update | READ COMMITTED | Unlock even if export record update fails (separate step with retry) |

**Critical rule**: The `setActive` swap uses SERIALIZABLE isolation to prevent two concurrent `setActive` calls from both succeeding and creating two ACTIVE resumes. The partial unique index is the last-resort safety net, but the transaction prevents the attempt.

---

## Concurrency Handling

### Optimistic Locking (HTTP Layer)

The `version` column provides standard optimistic concurrency for the HTTP adapter layer:
- Every response includes the current `version`
- The NestJS interceptor can optionally check `If-Match` headers against `version`
- This prevents lost updates at the HTTP level independent of the domain CAS

### Domain CAS (Content Integrity)

The `base_revision` counter is the domain-level compare-and-set:
- Semantically represents "content version" (only incremented on real content changes)
- Used by AI jobs to detect stale drafts
- Used by clients to detect concurrent edits
- More meaningful than `version` for business logic

### Lock Protocol (Job Exclusion)

The lock fields (`locked_at`, `locked_by_job_id`, `lock_kind`) provide mutual exclusion:
- Acquired atomically via conditional update (prevents races between two dispatches)
- Released only by the job terminal callback or the timeout reconciler
- No deadlocks possible (single lock per resume, no lock ordering needed)

### Race Condition Analysis

| Race | Resolution |
|---|---|
| Two tabs edit same resume | CAS on `base_revision`: second tab gets STALE_REVISION |
| Two tabs call setActive on different resumes | SERIALIZABLE transaction: one succeeds, one retries |
| Edit during export job | Lock rejects the edit with RESUME_LOCKED |
| Job completes + user edits at same moment | Lock is held until callback; edit waits |
| Two coach streams start | `coachOperationId` check rejects second |
| Job callback arrives twice | Idempotent: second call finds no locked resume, logs warn |
| setActive during lock | Lock check in setActive rejects the transition |

---

## Error Classification

### Recoverable Errors (Client Can Retry or Take Action)

| Error Code | HTTP Status | Action |
|---|---|---|
| `CONFLICT_STALE_REVISION` | 409 | Reload resume, re-apply changes |
| `CONFLICT_RESUME_LOCKED` | 409 | Wait for job, check status, retry later |
| `CONFLICT_CONCURRENT_MODIFICATION` | 409 | Retry the operation |
| `CONFLICT_COACH_ACTIVE` | 409 | Wait for stream to finish |
| `VALIDATION_DRAFT_EXPIRED` | 422 | Request fresh AI generation |
| `DEPENDENCY_JOB_CONTROL_UNAVAILABLE` | 503 | Retry with backoff |

### Fatal Errors (No Automatic Retry)

| Error Code | HTTP Status | Meaning |
|---|---|---|
| `ACCESS_RESOURCE_FORBIDDEN` | 403 | Ownership violation; never retryable |
| `VALIDATION_RESOURCE_NOT_FOUND` | 404 | Resume does not exist |
| `CONFLICT_ACTIVE_CANNOT_DELETE` | 409 | Must archive first; not a retry |
| `CONFLICT_MUST_PROMOTE_FIRST` | 409 | Must promote to DRAFT first |
| `CONFLICT_ARCHIVED_IMMUTABLE` | 409 | Cannot edit archived resume |
| `VALIDATION_RESUME_LIMIT_REACHED` | 422 | Must delete a resume first |
| `VALIDATION_BODY_INVALID` | 422 | Fix input and resubmit |
| `VALIDATION_TEMPLATE_NOT_FOUND` | 422 | Invalid template reference |
| `VALIDATION_POSTING_NOT_FOUND` | 422 | Invalid posting reference |
| `VALIDATION_IMPORT_INSUFFICIENT_DATA` | 422 | Source data too sparse |
| `VALIDATION_DRAFT_INTEGRITY_MISMATCH` | 422 | Tampered draft reference |
| `VALIDATION_NO_APPLICABLE_SECTIONS` | 422 | No sections in allowlist |

### Internal Errors (Operational)

| Error Code | HTTP Status | Meaning |
|---|---|---|
| `INTERNAL_UNEXPECTED` | 500 | Unclassified; correlation logged |
| `INTERNAL_SNAPSHOT_WRITE_FAILED` | 500 | Snapshot persistence issue (non-blocking to primary write) |

---

## Observability Events

| Event | Trigger | Key Fields |
|---|---|---|
| `resume.created` | Successful creation | resumeId, userId, importSourceKind, templateId |
| `resume.updated` | Content edit committed | resumeId, userId, baseRevision, changedSections |
| `resume.activated` | Status set to ACTIVE | resumeId, userId, previousActiveId |
| `resume.archived` | Status set to ARCHIVED | resumeId, userId, reason (direct/swap) |
| `resume.deleted` | Resume removed | resumeId, userId |
| `resume.locked` | Lock acquired | resumeId, jobId, lockKind |
| `resume.unlocked` | Lock released | resumeId, jobId, reason |
| `resume.lock_expired` | Reconciler force-unlock | resumeId, jobId, lockedDurationSec |
| `resume.export_dispatched` | PDF export submitted | resumeId, jobId, templateId |
| `resume.export_completed` | Export finished | resumeId, jobId, artifactSizeBytes |
| `resume.generation_dispatched` | Target generation submitted | resumeId, jobId, targetPostingId |
| `resume.draft_applied` | AI draft accepted | resumeId, draftId, acceptedSections, baseRevision |
| `resume.draft_stale` | Stale draft detected | resumeId, draftRevision, currentRevision |
| `resume.import_completed` | Import finished (sync or async) | resumeId, importSourceKind, warningCount |
| `resume.coach_started` | Coach stream began | resumeId, operationId |
| `resume.coach_completed` | Coach stream finished | resumeId, operationId, draftId |
| `resume.coach_error` | Coach stream failed | resumeId, operationId, errorCode |
| `resume.job_failed` | Background job failed | resumeId, jobId, lockKind, errorCode |
| `resume.target_linked` | Target posting set | resumeId, targetPostingId |
| `resume.target_cleared` | Target posting cleared | resumeId, previousPostingId, reason |

All events include: `correlationId`, `timestamp`, `userId` (actor), and `baseRevision` (for content events).

---

## Review

This logic model covers all 11 operations in the `ResumeDocumentApplication` interface plus the `streamResumeCoach` interaction pattern from `CareerAiApplication`. Transaction boundaries are explicitly defined with isolation levels. Concurrency handling addresses all identified race conditions through three complementary mechanisms (optimistic version, domain CAS, lock protocol). The error taxonomy maps precisely to the stable error code families defined in component-methods.md sec 2.2. Sequence diagrams illustrate the four primary interaction patterns (edit, swap, job dispatch+apply, coach stream).

**Verdict**: READY — Opus 4.6 max quality pass
