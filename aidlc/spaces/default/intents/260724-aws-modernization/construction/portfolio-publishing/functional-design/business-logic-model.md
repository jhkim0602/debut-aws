# Business Logic Model — portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-06-portfolio-publishing.md` |
| Requirements | `inception/requirements-analysis/requirements.md` |
| Components | `inception/application-design/components.md` |
| Component Methods | `inception/application-design/component-methods.md` |
| Services | `inception/application-design/services.md` |

---

## Overview

Portfolio-publishing exposes commands: Create, Update sections, Publish, Unpublish, Delete, UploadAsset, DispatchGeneration, CancelGeneration, AcceptGenerationResult, createPortfolioDraft, applyGeneratedDraft, applyPatch. The public read path (`PublishedPortfolioView`) is served from a denormalized, allowlisted read model that is updated only on publish. AI draft flows use D2 bounded-stream operations that never auto-commit to the canonical document.

---

## Create Portfolio

```
COMMAND: CreatePortfolio(userId, handle, slug, title, visibility?)

1. VALIDATE slug: matches ^[a-z0-9-]{1,80}$; no leading/trailing/consecutive hyphens
2. VALIDATE handle: matches user's registered handle
3. CHECK slug uniqueness: portfolioStore.exists(userId, slug)
   IF exists: RETURN 409 (SLUG_CONFLICT)
4. CREATE Portfolio:
   { portfolioId=newUUID(), userId, handle, slug, title, status=DRAFT,
     visibility=visibility or PUBLIC, theme=SHOWCASE,
     hero=empty, about=empty, kpis=[], projects=[], experiences=[],
     educations=[], contact=empty,
     generationStatus=IDLE, publicationRevision=0,
     version=1, createdAt=now(), updatedAt=now() }
5. RETURN 201 Created
```

---

## Update Section Content

All section updates follow the same optimistic-lock CAS pattern.

```
COMMAND: UpdateHeroSection(userId, portfolioId, heroData, version)

1. LOAD portfolio, validate ownership, not deleted
2. VALIDATE heroData fields (headline 1–100 chars, avatarAssetId ownership, etc.)
3. CAS UPDATE:
   condition: version=portfolio.version
   set: { hero=heroData, updatedAt=now(), version++ }
4. RETURN 200 OK
```

Same pattern applies to: UpdateAboutSection, UpdateKpis, UpsertProject, RemoveProject, UpsertExperience, UpsertEducation, UpdateContactSection.

### UpsertProject (with featured limit enforcement)

```
COMMAND: UpsertProject(userId, portfolioId, projectData, version)

1. LOAD portfolio, validate
2. IF projectData.featured = true:
   currentFeaturedCount = count(p for p in portfolio.projects if p.featured)
   IF projectData is new AND currentFeaturedCount >= 3: RETURN 422 (FEATURED_LIMIT)
   IF projectData updates existing non-featured project AND currentFeaturedCount >= 3:
     RETURN 422 (FEATURED_LIMIT)
3. UPSERT project by projectId
4. CAS UPDATE, version++
5. RETURN 200 OK
```

---

## Asset Upload Flow

```
COMMAND: InitiateAssetUpload(userId, portfolioId, fileName, mimeType, fileSizeBytes)

1. VALIDATE mimeType in allowed set
2. VALIDATE fileSizeBytes <= limit for mimeType
3. CREATE PortfolioAsset record:
   assetId = newUUID()
   s3Key = portfolio-assets/{userId}/{portfolioId}/{assetId}/{sanitize(fileName)}
   { assetId, userId, portfolioId, kind, fileName, mimeType,
     fileSizeBytes, s3Key, cdnUrl=cdn_domain+'/'+s3Key,
     uploadedAt=now() }
4. GENERATE S3 pre-signed PUT URL (TTL: 300 s):
   presignedUrl = s3.generate_presigned_url(
     'put_object', Key=s3Key, ContentType=mimeType, Expires=300,
     Conditions=[['content-length-range', 0, fileSizeBytes]])
5. RETURN { assetId, uploadUrl=presignedUrl, cdnUrl }
   # Client uploads directly to S3 via presignedUrl
   # After upload, client calls ConfirmAssetUpload

COMMAND: ConfirmAssetUpload(userId, assetId, width?, height?)
  1. VALIDATE S3 object exists at assetId.s3Key (HEAD request)
  2. UPDATE asset: uploadedAt=now(), width=width, height=height (if image)
  3. RETURN 200 OK { assetId, cdnUrl }
```

---

## Publish Flow

```
COMMAND: PublishPortfolio(userId, portfolioId, version, publicFieldPolicyVersion, publicAssetIds)

1. LOAD portfolio, validate ownership
2. VALIDATE publish requirements:
   IF hero.headline is empty: RETURN 422 (MISSING_REQUIRED_CONTENT)
   IF visibility not set: use PUBLIC as default
3. VALIDATE publicFieldPolicyVersion: must be a known policy version string
4. VALIDATE publicAssetIds: each UUID must reference an existing PortfolioAsset
   owned by this portfolio (asset.portfolioId = portfolioId)

5. BUILD PublishedPortfolioView (allowlisted projection):
   a. LOAD field allowlist for publicFieldPolicyVersion
   b. FILTER portfolio fields: include ONLY fields in the allowlist
      EXCLUDE: generationJobId, generationStatus, pendingGenerationResult,
               cfDistributionInvalidationId, version, createdAt, updatedAt,
               any owner-only or draft-internal fields
   c. FILTER assets: include ONLY assets whose assetId is in publicAssetIds
      EXCLUDE: S3 keys, direct S3 URLs; serve CDN URLs only for included assets
   d. snapshot = serialize(filteredContent)

6. IF portfolio.status = PUBLISHED (re-publish): proceed (updates snapshot)

7. BEGIN TRANSACTION (or conditional writes):
   a. CAS UPDATE portfolio:
        condition: version=portfolio.version
        set: { status=PUBLISHED, publishedAt=now(),
               publicationRevision=portfolio.publicationRevision + 1, version++ }

   b. UPSERT PublishedPortfolioView:
        { queryKey=f"{portfolio.handle}/{portfolio.slug}",
          portfolioId, status=PUBLISHED,
          visibility=portfolio.visibility,
          publicFieldPolicyVersion=publicFieldPolicyVersion,
          publicAssetIds=publicAssetIds,
          snapshotData=snapshot,
          publicationRevision=portfolio.publicationRevision + 1,
          publishedAt=now(),
          seoTitle=portfolio.seoTitle, seoDescription=portfolio.seoDescription }

8. TRIGGER CloudFront invalidation:
   invalidationId = cloudfront.createInvalidation(
     DistributionId=CDN_DISTRIBUTION_ID,
     Paths=[f"/p/{portfolio.handle}/{portfolio.slug}*"]
   )
   UPDATE portfolio: cfDistributionInvalidationId=invalidationId

9. EMIT event: portfolio.published (portfolioId, userId, publicUrl, publicationRevision)
10. RETURN 200 OK { publicUrl: /p/{handle}/{slug}, publicationRevision }
```

---

## Unpublish Flow

```
COMMAND: UnpublishPortfolio(userId, portfolioId)

1. LOAD portfolio, validate ownership
2. IF portfolio.status != PUBLISHED: RETURN 200 OK (idempotent)

3. DELETE PublishedPortfolioView record for {handle}/{slug}

4. CAS UPDATE portfolio:
   set: { status=UNPUBLISHED, unpublishedAt=now(), version++ }

5. TRIGGER CloudFront invalidation:
   cloudfront.createInvalidation(Paths=[f"/p/{portfolio.handle}/{portfolio.slug}*"])

6. EMIT event: portfolio.unpublished (portfolioId, userId)
7. RETURN 200 OK
```

---

## AI Generation Dispatch Flow

```
COMMAND: DispatchGeneration(userId, portfolioId, options)

1. LOAD portfolio, validate ownership
2. IF portfolio.generationStatus = GENERATING: RETURN 409 (GENERATION_IN_FLIGHT)

3. RECORD startingSourceRevision = portfolio.version

4. CREATE AsyncJob via job-control:
   jobId = newUUID()
   jobControlClient.createJob({
     jobId, jobType=PORTFOLIO_GENERATION,
     payload={ portfolioId, userId, options, startingSourceRevision }
   })
   # startingSourceRevision is persisted with the job so that
   # OnGenerationJobCompleted can verify no concurrent edits occurred

5. UPDATE portfolio:
   { generationJobId=jobId, generationStatus=GENERATING, version++ }

6. RETURN 202 Accepted { jobId, startingSourceRevision }
```

---

## Generation Result Acceptance Flow

**Wiring**: `OnGenerationJobCompleted` is an in-process NestJS domain event emitted by `job-control`'s `JobExecutionPort.complete()` callback. The `PortfolioModule` registers a domain event handler (`@OnEvent('job.completed')`) that filters for `jobType = PORTFOLIO_GENERATION` and dispatches to this handler.

```
EVENT HANDLER: OnGenerationJobCompleted(jobId, result, startingSourceRevision)

1. FIND portfolio where generationJobId=jobId
   IF NOT FOUND: LOG warning, RETURN (orphaned job)

2. IF job status = CANCELLED:
   CLEAR generationJobId=null
   SET generationStatus=IDLE
   UPDATE portfolio: version++
   EMIT event: portfolio.generation_cancelled (portfolioId)
   RETURN

3. IF job status = FAILED:
   CLEAR generationJobId=null
   SET generationStatus=FAILED
   UPDATE portfolio: version++
   EMIT event: portfolio.generation_complete (portfolioId, status=FAILED)
   RETURN

4. IF job status = COMPLETED:
   a. SOURCE-REVISION CAS CHECK:
      IF startingSourceRevision != portfolio.version:
        # Portfolio was modified after generation was dispatched
        SET pendingGenerationResult = result
        SET generationStatus = COMPLETED_WITH_CONFLICT
        CLEAR generationJobId=null
        UPDATE portfolio: version++
        EMIT event: portfolio.generation_conflict (portfolioId, jobId,
          expectedRevision=startingSourceRevision, actualRevision=portfolio.version)
        NOTIFY user: "AI generation completed but your portfolio was modified
          since generation started. Review and apply manually."
        RETURN

   b. SOURCE-REVISION OK (startingSourceRevision == portfolio.version):
      Apply result fields to portfolio sections (hero, about, kpis, projects, etc.)
      SET generationStatus=GENERATED
      CLEAR generationJobId=null
      CLEAR pendingGenerationResult=null
      UPDATE portfolio: version++
      EMIT event: portfolio.generation_complete (portfolioId, status=GENERATED)
      # Portfolio remains DRAFT; user must explicitly publish
```

---

## Cancel Generation Flow

```
COMMAND: CancelGeneration(userId, portfolioId)

1. LOAD portfolio, validate ownership
2. IF portfolio.generationStatus != GENERATING: RETURN 409 (NO_ACTIVE_GENERATION)
3. CANCEL job via job-control:
   jobControlClient.cancelJob(portfolio.generationJobId)
   # The job-control module will emit a CANCELLED outcome which triggers
   # OnGenerationJobCompleted with status=CANCELLED
4. RETURN 202 Accepted
```

Note: The actual state cleanup (clearing `generationStatus` and `generationJobId`) happens in the `OnGenerationJobCompleted` handler when it receives the CANCELLED outcome. This ensures a single code path handles all terminal job states.

---

## AI Draft Flows (D2 Bounded-Stream Operations)

These are short AI draft/patch flows that allow the user to generate section drafts via bounded streaming and apply them explicitly. The stream never auto-commits to the canonical document.

### createPortfolioDraft

```
COMMAND: createPortfolioDraft(ctx: RequestContext, sectionType: SectionType)

1. VALIDATE sectionType is one of: HERO, ABOUT, KPIS, PROJECTS, EXPERIENCES, EDUCATIONS, CONTACT
2. LOAD portfolio from ctx, validate ownership
3. RECORD baseRevision = portfolio.version
4. COMPUTE inputHash = hash(portfolio.userId, portfolio.portfolioId, sectionType, relevantSectionData)
5. CREATE operationId = newUUID()
6. CREATE resourceRef = { portfolioId, sectionType }

7. STREAM partial PortfolioDraft chunks to caller:
   # Each chunk is a partial update to the draft object
   # Stream is bounded (max duration: 30s, max tokens: configured per section type)
   # Client accumulates chunks into a complete PortfolioDraft

8. ON STREAM COMPLETE:
   draftId = newUUID()
   STORE GeneratedDraft<PortfolioDraft>:
     { draftId, resourceRef, baseRevision, operationId, inputHash,
       content=accumulatedDraft, createdAt=now(), expiresAt=now()+1h }

9. RETURN GeneratedDraft<PortfolioDraft>:
   { draftId, resourceRef, baseRevision, operationId, inputHash }
   # The draft is stored server-side; the user reviews it in the UI
   # The draft is NOT applied to the portfolio until applyGeneratedDraft is called
```

### applyGeneratedDraft

```
COMMAND: applyGeneratedDraft(ctx: RequestContext, draftRef: AiDraftReference)

  AiDraftReference = { draftId: UUID, portfolioId: UUID, baseRevision: Long }

1. LOAD portfolio from ctx, validate ownership
2. LOAD draft by draftRef.draftId
   IF NOT FOUND or EXPIRED: RETURN 404 (DRAFT_NOT_FOUND)
   IF draft.resourceRef.portfolioId != draftRef.portfolioId: RETURN 403

3. REVISION CHECK:
   IF draftRef.baseRevision != portfolio.version:
     RETURN 409 (REVISION_CONFLICT)
     { message: "Portfolio was modified since this draft was generated.
       Regenerate the draft or discard.",
       currentVersion: portfolio.version,
       draftBaseVersion: draftRef.baseRevision }

4. APPLY draft content to the target section:
   sectionType = draft.resourceRef.sectionType
   portfolio[sectionType] = draft.content

5. CAS UPDATE portfolio:
   condition: version=portfolio.version
   set: { [sectionType]=draft.content, updatedAt=now(), version++ }

6. DELETE draft record (consumed, single-use)
7. EMIT event: portfolio.draft_applied (portfolioId, draftId, sectionType)
8. RETURN 200 OK { updatedPortfolio }
```

### applyPatch

```
COMMAND: applyPatch(ctx: RequestContext, patch: DraftPatchResult)

  DraftPatchResult = { draftId: UUID, portfolioId: UUID, baseRevision: Long,
                       sectionType: SectionType, fields: Record<string, any> }

1. LOAD portfolio from ctx, validate ownership
2. LOAD draft by patch.draftId (optional — patch may be user-edited)
   IF draft exists: validate draft.resourceRef.portfolioId == patch.portfolioId

3. REVISION CHECK:
   IF patch.baseRevision != portfolio.version:
     RETURN 409 (REVISION_CONFLICT)
     { message: "Portfolio was modified since this patch was prepared.",
       currentVersion: portfolio.version,
       patchBaseVersion: patch.baseRevision }

4. PARTIAL FIELD UPDATE:
   FOR EACH field in patch.fields:
     VALIDATE field belongs to patch.sectionType schema
     portfolio[sectionType][field] = patch.fields[field]

5. CAS UPDATE portfolio:
   condition: version=portfolio.version
   set: { [sectionType]=mergedSection, updatedAt=now(), version++ }

6. IF draft exists: DELETE draft record (consumed)
7. EMIT event: portfolio.patch_applied (portfolioId, sectionType, fieldCount)
8. RETURN 200 OK { updatedPortfolio }
```

---

## PublishedPortfolioView Read Flow

```
QUERY (public, no auth): GET /p/{handle}/{slug}

1. LOAD PublishedPortfolioView by queryKey={handle}/{slug}
2. IF NOT FOUND OR visibility=PRIVATE: RETURN 404
3. IF visibility=UNLISTED: serve normally (no auth required; URL is the secret)
4. RETURN snapshotData (pre-serialized allowlisted projection at publish time)
   # No DB joins at read time; snapshot serves the entire page
   # Only assets in publicAssetIds have their CDN URLs exposed
```

This read path is designed to be served directly from a CDN cache. The origin only handles cache misses. The CloudFront cache TTL is 300 s; invalidation on publish/unpublish ensures fresh content within the TTL window.

---

## Handle Sync Flow (triggered by identity service event)

```
EVENT HANDLER: OnUserHandleChanged(userId, oldHandle, newHandle)

1. FIND all portfolios for userId
2. FOR EACH portfolio:
   a. IF portfolio.status = PUBLISHED:
      DELETE old PublishedPortfolioView: {oldHandle}/{slug}
      UPSERT new PublishedPortfolioView: {newHandle}/{slug} with existing snapshot
      TRIGGER CloudFront invalidation for old and new paths
   b. UPDATE portfolio: handle=newHandle, version++
3. EMIT event: portfolio.handle_synced (userId, oldHandle, newHandle, count)
```

---

## Observability Events

| Event | Trigger |
|---|---|
| `portfolio.created` | Create command |
| `portfolio.updated` | Any section update |
| `portfolio.published` | Publish command |
| `portfolio.unpublished` | Unpublish command |
| `portfolio.deleted` | Delete command |
| `portfolio.generation_dispatched` | Generation job created |
| `portfolio.generation_complete` | Generation job completed/failed |
| `portfolio.generation_conflict` | Generation completed but source-revision mismatch detected |
| `portfolio.generation_cancelled` | Generation job cancelled by user |
| `portfolio.draft_applied` | AI-generated draft applied to portfolio section |
| `portfolio.patch_applied` | Partial field patch applied to portfolio section |
| `asset.upload_initiated` | Pre-signed URL generated |
| `asset.confirmed` | Upload confirmed |
| `cdn.invalidation_triggered` | CloudFront invalidation created |
| `portfolio.handle_synced` | User handle change propagated |

---

## Review

**Verdict**: READY (revision 2 — fixes for source-revision CAS, AI draft flows, publicationRevision field, publish allowlist)
