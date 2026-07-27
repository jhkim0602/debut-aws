# Code Generation Plan -- portfolio-publishing

## Gap Analysis

### Current State
The existing implementation at `packages/platform-api/src/portfolio/` is a minimal CRUD scaffold:
- **portfolio.controller.ts**: Single controller with basic list/find/create/publish/unpublish/delete endpoints. Uses `IdentityService.resolveOrCreate` for user resolution. No input validation (Zod), no ownership guard, no rate limiting.
- **portfolio.service.ts**: Flat service with direct Drizzle queries against the legacy schema (`portfolios`, `portfolioSections`, `portfolioAssets`). No domain aggregate, no CAS versioning, no event emission. Uses `isPublished` boolean instead of status state machine.
- **portfolio.module.ts**: Minimal module with only one controller and one service.
- **data-contracts schema**: Legacy flat schema (`portfolios` table with `isPublished` boolean, `portfolioSections` with section-type enum, `portfolioAssets` with minimal fields). Does NOT match the target domain-entities schema.

### Target State (from design artifacts)
- Complete layered architecture: 7 controllers, 7 application services, 4 domain components, 9 infrastructure adapters, 3 workers, and cross-cutting concerns.
- New schema with `portfolio.portfolios` (status state machine, generation fields, version CAS), `portfolio.portfolio_assets`, `portfolio.published_portfolio_views`, `portfolio.generated_drafts`.
- Zod validation at all API boundaries.
- Circuit breakers for CloudFront, Bedrock, Identity.
- S3 pre-signed upload flow.
- SQS-based AI generation with consumer worker.
- CloudFront invalidation on publish/unpublish.
- Event-driven architecture with domain events.
- Comprehensive test coverage (unit + integration).

### Key Gaps
1. **Schema mismatch**: Legacy schema vs. target schema (schema migration owned by UoW-01 data-contracts -- this unit produces Drizzle ORM definitions that consume the target schema)
2. **No domain layer**: No aggregate, no business rules enforcement
3. **No input validation**: No Zod schemas
4. **No asset upload flow**: No S3 pre-signed URL generation
5. **No AI generation flow**: No SQS dispatch, no consumer worker
6. **No publish allowlist**: No snapshot projection
7. **No CDN invalidation**: No CloudFront integration
8. **No optimistic concurrency**: No version CAS
9. **No tests**: Zero test files exist
10. **Missing infrastructure adapters**: S3, SQS, CloudFront, Bedrock
11. **Missing dependencies**: zod, opossum, @nestjs/throttler, @nestjs/event-emitter, @nestjs/schedule, @aws-sdk/client-s3, @aws-sdk/client-sqs, @aws-sdk/client-cloudfront, @aws-sdk/client-bedrock-runtime, lru-cache

---

## Implementation Plan

### Phase 1: Foundation (Dependencies, Types, Schemas)

- [x] **Step 1.1** -- Add required npm dependencies to `packages/platform-api/package.json`
  - Runtime: `zod`, `@nestjs/throttler`, `@nestjs/event-emitter`, `@nestjs/schedule`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@aws-sdk/client-sqs`, `@aws-sdk/client-cloudfront`, `@aws-sdk/client-bedrock-runtime`, `opossum`, `lru-cache`
  - Dev: `vitest`, `@vitest/coverage-v8`, `@types/opossum`
  - Traceability: NFR tech-stack-decisions.md (Zod, nestjs-throttler, opossum, AWS SDK v3)

- [x] **Step 1.2** -- Create `packages/platform-api/vitest.config.ts`
  - Configure vitest with TypeScript, path aliases matching tsconfig
  - Coverage: v8 provider, thresholds at 80% lines/branches/functions/statements
  - Test include pattern: `src/**/*.spec.ts`
  - Traceability: Testing Posture (team.md -- 80% line coverage per workload)

- [x] **Step 1.3** -- Create domain type definitions at `packages/platform-api/src/portfolio/domain/types.ts`
  - All TypeScript interfaces from domain-entities.md section 2 (HeroSection, AboutSection, KpiItem, ProjectItem, ExperienceItem, EducationItem, ContactSection, PendingGenerationResult, PublishedSnapshotData)
  - Portfolio status enum (`DRAFT`, `PUBLISHED`, `UNPUBLISHED`)
  - Generation status enum (`IDLE`, `GENERATING`, `GENERATED`, `FAILED`, `COMPLETED_WITH_CONFLICT`)
  - Asset upload status enum (`PENDING`, `CONFIRMED`, `ORPHANED`)
  - Asset kind enum (`IMAGE`, `PDF`)
  - Section type enum for drafts
  - Traceability: domain-entities.md section 2

- [x] **Step 1.4** -- Create Zod validation schemas at `packages/platform-api/src/portfolio/validation/schemas.ts`
  - `slugSchema`, `httpsUrlSchema`, `heroSectionSchema`, `aboutSectionSchema`, `kpiItemSchema`, `projectItemSchema`, `experienceItemSchema`, `educationItemSchema`, `contactSectionSchema`
  - `createPortfolioSchema`, `updateHeroSchema`, `updateAboutSchema`, `upsertProjectSchema`, `upsertExperienceSchema`, `upsertEducationSchema`, `updateContactSchema`, `updateKpisSchema`
  - `publishPortfolioSchema`, `initiateUploadSchema`, `confirmUploadSchema`, `dispatchGenerationSchema`
  - Traceability: security-design.md section 4; BR-PP-03, BR-PP-12, BR-PP-13

- [x] **Step 1.5** -- Create `ZodValidationPipe` at `packages/platform-api/src/portfolio/validation/zod-validation.pipe.ts`
  - NestJS pipe that accepts a Zod schema and validates incoming request bodies
  - Returns 422 with field-level error details on failure
  - Traceability: security-design.md section 4.2

---

### Phase 2: Domain Layer

- [x] **Step 2.1** -- Create portfolio aggregate at `packages/platform-api/src/portfolio/domain/portfolio.aggregate.ts`
  - `PortfolioAggregate` class enforcing all 20 invariants (INV-01 through INV-20)
  - Methods: `create()`, `updateHero()`, `updateAbout()`, `updateKpis()`, `upsertProject()`, `removeProject()`, `upsertExperience()`, `removeExperience()`, `upsertEducation()`, `removeEducation()`, `updateContact()`, `publish()`, `unpublish()`, `dispatchGeneration()`, `completeGeneration()`, `cancelGeneration()`, `discardConflict()`, `delete()`
  - All mutations increment `version` (CAS pattern)
  - Emits domain event objects (collected, not dispatched)
  - Traceability: business-logic-model.md; business-rules.md BR-PP-01 through BR-PP-25; domain-entities.md section 5

- [x] **Step 2.2** -- Create publish policy at `packages/platform-api/src/portfolio/domain/publish-policy.ts`
  - `PublishPolicy` class implementing `buildSnapshot()` method
  - Allowlist projection per `publicFieldPolicyVersion`
  - Asset URL resolution (assetId to CDN URL) for items in `publicAssetIds`
  - Contact email consent gate (BR-PP-16)
  - Excludes internal fields per BR-PP-06
  - Traceability: BR-PP-05, BR-PP-06, BR-PP-09, BR-PP-14, BR-PP-16

- [x] **Step 2.3** -- Create asset ownership policy at `packages/platform-api/src/portfolio/domain/asset-ownership-policy.ts`
  - Validates all asset references belong to the portfolio and user
  - Validates assets are in `CONFIRMED` status
  - Traceability: BR-PP-11, security-design.md section 2.3

- [x] **Step 2.4** -- Create generation CAS policy at `packages/platform-api/src/portfolio/domain/generation-cas-policy.ts`
  - Source-revision compare-and-set check for generation completion
  - Determines `GENERATED` vs `COMPLETED_WITH_CONFLICT` outcome
  - Traceability: BR-PP-19

---

### Phase 3: Port Interfaces

- [x] **Step 3.1** -- Create port interfaces at `packages/platform-api/src/portfolio/ports/index.ts`
  - `AssetStorage` interface (generatePresignedUploadUrl, headObject, deleteObjects)
  - `GenerationQueue` interface (send, receive, acknowledge)
  - `CdnInvalidation` interface (invalidate)
  - `AiGenerator` interface (generate, streamGenerate)
  - `IdentityClient` interface (getHandle)
  - Traceability: logical-components.md section 2.3

---

### Phase 4: Infrastructure Adapters

- [x] **Step 4.1** -- Create S3 asset storage adapter at `packages/platform-api/src/portfolio/adapters/s3-asset-storage.adapter.ts`
  - Implements `AssetStorage` port
  - Pre-signed URL generation with content-length-range condition
  - HEAD object verification
  - Batch delete by prefix
  - S3 key construction: `portfolio-assets/{userId}/{portfolioId}/{assetId}/{sanitizedFileName}`
  - Traceability: security-design.md section 2.4; BR-PP-10, BR-PP-13

- [x] **Step 4.2** -- Create SQS generation queue adapter at `packages/platform-api/src/portfolio/adapters/sqs-generation-queue.adapter.ts`
  - Implements `GenerationQueue` port
  - Send with message deduplication
  - Long-poll receive
  - Acknowledge (delete message)
  - Traceability: logical-components.md, infrastructure-services.md section 4

- [x] **Step 4.3** -- Create CloudFront invalidation adapter at `packages/platform-api/src/portfolio/adapters/cloudfront-invalidation.adapter.ts`
  - Implements `CdnInvalidation` port
  - Wrapped with opossum circuit breaker (5 failures/50% threshold, 30s reset)
  - Fire-and-forget with fallback logging on circuit open
  - Traceability: reliability-design.md section 1.2; BR-PP-07

- [x] **Step 4.4** -- Create Bedrock generation adapter at `packages/platform-api/src/portfolio/adapters/bedrock-generation.adapter.ts`
  - Implements `AiGenerator` port
  - InvokeModel for complete generation
  - InvokeModelWithResponseStream for bounded-stream drafts
  - Circuit breaker (3 failures, 60s reset)
  - Traceability: logical-components.md section 5.1

- [x] **Step 4.5** -- Create Identity client adapter at `packages/platform-api/src/portfolio/adapters/identity-client.adapter.ts`
  - Implements `IdentityClient` port
  - LRU cache (100 entries, 300s TTL) wrapping handle lookup
  - Circuit breaker
  - Traceability: performance-design.md section 1.4; logical-components.md section 5.2

---

### Phase 5: Repository Layer

- [x] **Step 5.1** -- Create portfolio repository at `packages/platform-api/src/portfolio/repositories/portfolio.repository.ts`
  - All queries scoped by `userId` (tenant isolation)
  - `findById(portfolioId, userId)`, `findAllByUser(userId)`, `create(...)`, `updateWithCas(portfolioId, version, changes)`, `delete(portfolioId, userId)`
  - CAS update: `WHERE portfolio_id = ? AND version = ?`, returns affected row count
  - `publishTransaction(portfolioId, version, portfolioChanges, publishedView)` -- atomic CAS + upsert
  - Traceability: security-design.md section 2.2; BR-PP-23

- [x] **Step 5.2** -- Create asset repository at `packages/platform-api/src/portfolio/repositories/asset.repository.ts`
  - `create(asset)`, `findByPortfolio(portfolioId)`, `findByIds(assetIds, userId, portfolioId)`, `confirmUpload(assetId, dimensions)`, `deleteByPortfolio(portfolioId)`
  - Traceability: domain-entities.md section 1.2

- [x] **Step 5.3** -- Create published view repository at `packages/platform-api/src/portfolio/repositories/published-view.repository.ts`
  - `findByQueryKey(queryKey)`, `upsert(view)`, `deleteByPortfolioId(portfolioId)`
  - Traceability: domain-entities.md section 1.3

- [x] **Step 5.4** -- Create draft repository at `packages/platform-api/src/portfolio/repositories/draft.repository.ts`
  - `create(draft)`, `findById(draftId)`, `deleteById(draftId)`, `deleteExpired()`
  - Traceability: domain-entities.md section 1.4; BR-PP-20

---

### Phase 6: Application Services

- [x] **Step 6.1** -- Create portfolio command service at `packages/platform-api/src/portfolio/services/portfolio-command.service.ts`
  - Orchestrates: create, update sections (hero/about/kpis/projects/experiences/educations/contact), delete
  - Loads aggregate, validates via Zod, enforces CAS, persists, emits events
  - Traceability: business-logic-model.md (Create, Update Section Content)

- [x] **Step 6.2** -- Create publish service at `packages/platform-api/src/portfolio/services/publish.service.ts`
  - Orchestrates publish/unpublish workflows
  - Calls `PublishPolicy.buildSnapshot()`, executes publish transaction, triggers CDN invalidation
  - Traceability: business-logic-model.md (Publish Flow, Unpublish Flow); BR-PP-05 through BR-PP-09

- [x] **Step 6.3** -- Create asset upload service at `packages/platform-api/src/portfolio/services/asset-upload.service.ts`
  - `initiateUpload()`: validates MIME/size, creates asset record, generates pre-signed URL
  - `confirmUpload()`: HEAD check on S3, updates status to CONFIRMED
  - Traceability: business-logic-model.md (Asset Upload Flow); BR-PP-12, BR-PP-13

- [x] **Step 6.4** -- Create generation dispatch service at `packages/platform-api/src/portfolio/services/generation-dispatch.service.ts`
  - `dispatch()`: validates single-active-job, sends to SQS, updates portfolio status
  - `handleCompletion()`: source-revision CAS check, applies or marks conflict
  - `cancel()`: cancels job via job-control
  - Traceability: business-logic-model.md (AI Generation Dispatch, Generation Result Acceptance, Cancel Generation); BR-PP-17, BR-PP-18, BR-PP-19

- [x] **Step 6.5** -- Create draft service at `packages/platform-api/src/portfolio/services/draft.service.ts`
  - `createDraft()`: streams from Bedrock, stores server-side, returns reference
  - `applyDraft()`: revision check, applies content, deletes draft
  - `applyPatch()`: partial field update with revision check
  - Traceability: business-logic-model.md (AI Draft Flows); BR-PP-20, BR-PP-21

- [x] **Step 6.6** -- Create portfolio query service at `packages/platform-api/src/portfolio/services/portfolio-query.service.ts`
  - `listByUser()`, `findById()`, `findPublished(queryKey)`
  - Public read path returns snapshot directly (no joins)
  - Traceability: business-logic-model.md (PublishedPortfolioView Read Flow)

- [x] **Step 6.7** -- Create handle sync service at `packages/platform-api/src/portfolio/services/handle-sync.service.ts`
  - Event handler for `UserHandleChanged`
  - Updates all user portfolios and re-publishes affected views
  - Triggers CDN invalidation for old and new paths
  - Traceability: business-logic-model.md (Handle Sync Flow); BR-PP-04

---

### Phase 7: Controllers

- [x] **Step 7.1** -- Rewrite `packages/platform-api/src/portfolio/portfolio.controller.ts` as `PortfolioCommandController`
  - Authenticated CRUD mutations with `@UseGuards(JwtAuthGuard, PortfolioOwnershipGuard)`
  - Zod validation pipes on all endpoints
  - Rate limiting on create (5/hour)
  - Traceability: logical-components.md section 1.1; security-design.md section 9

- [x] **Step 7.2** -- Create query controller at `packages/platform-api/src/portfolio/controllers/portfolio-query.controller.ts`
  - `GET /portfolios` (list), `GET /portfolios/:id` (detail)
  - Authenticated, ownership-scoped
  - Traceability: logical-components.md section 1.1

- [x] **Step 7.3** -- Create public portfolio controller at `packages/platform-api/src/portfolio/controllers/public-portfolio.controller.ts`
  - `GET /p/:handle/:slug` (public read, no auth)
  - Returns 404 for non-existent, private, unlisted-wrong-slug (identical response)
  - Traceability: BR-PP-25; business-logic-model.md (PublishedPortfolioView Read Flow)

- [x] **Step 7.4** -- Create asset controller at `packages/platform-api/src/portfolio/controllers/asset.controller.ts`
  - `POST /portfolios/:id/assets/initiate` (rate limit 10/min)
  - `POST /portfolios/:id/assets/:assetId/confirm`
  - `DELETE /portfolios/:id/assets/:assetId`
  - Traceability: business-logic-model.md (Asset Upload Flow)

- [x] **Step 7.5** -- Create generation controller at `packages/platform-api/src/portfolio/controllers/generation.controller.ts`
  - `POST /portfolios/:id/generate` (rate limit 5/hour)
  - `POST /portfolios/:id/generate/cancel`
  - `GET /portfolios/:id/generate/status`
  - Traceability: business-logic-model.md (AI Generation Dispatch, Cancel)

- [x] **Step 7.6** -- Create draft controller at `packages/platform-api/src/portfolio/controllers/draft.controller.ts`
  - `POST /portfolios/:id/drafts` (create draft)
  - `POST /portfolios/:id/drafts/:draftId/apply` (apply full draft)
  - `POST /portfolios/:id/drafts/:draftId/patch` (apply partial patch)
  - Traceability: business-logic-model.md (AI Draft Flows)

---

### Phase 8: Guards and Cross-Cutting

- [x] **Step 8.1** -- Create ownership guard at `packages/platform-api/src/portfolio/guards/portfolio-ownership.guard.ts`
  - Loads portfolio by param `portfolioId`, verifies `userId` matches JWT `sub`
  - Attaches portfolio to request for handler reuse
  - Returns 404 if not found, 403 if ownership mismatch
  - Traceability: security-design.md section 2.1

- [x] **Step 8.2** -- Create `@Public()` decorator at `packages/platform-api/src/portfolio/decorators/public.decorator.ts` (SKIPPED: reused existing src/auth/public.decorator.ts)
  - Sets metadata to skip auth guard
  - Used on public portfolio read and health endpoints
  - Traceability: security-design.md section 1.1

- [x] **Step 8.3** -- Create correlation ID middleware at `packages/platform-api/src/portfolio/middleware/correlation-id.middleware.ts`
  - Generates or extracts `X-Correlation-Id` header
  - Attaches to request context for structured logging
  - Traceability: security-design.md section 7.2

---

### Phase 9: Workers

- [x] **Step 9.1** -- Create generation consumer worker at `packages/platform-api/src/portfolio/workers/generation-consumer.worker.ts`
  - SQS long-poll consumer (running via `@nestjs/schedule` interval)
  - Invokes Bedrock generation adapter
  - Calls `GenerationDispatchService.handleCompletion()` on result
  - Handles timeout/failure gracefully
  - Traceability: logical-components.md section 1.1 (Workers)

- [x] **Step 9.2** -- Create cleanup scheduler at `packages/platform-api/src/portfolio/workers/cleanup.scheduler.ts`
  - `@Cron('0 */15 * * * *')` -- every 15 minutes
  - Reaps expired drafts (BR-PP-20)
  - Marks orphaned assets older than 24h (upload_status PENDING)
  - Recovers stuck GENERATING portfolios (>10 min without completion)
  - Traceability: domain-entities.md section 6 (Index Strategy -- idx_assets_pending_stale, idx_drafts_expires)

---

### Phase 10: Module Wiring

- [x] **Step 10.1** -- Rewrite `packages/platform-api/src/portfolio/portfolio.module.ts`
  - Register all controllers, services, repositories, adapters, guards, workers
  - Import `ThrottlerModule`, `EventEmitterModule`, `ScheduleModule`
  - Configure port/adapter injection tokens
  - Traceability: logical-components.md section 1.1

- [x] **Step 10.2** -- Update `packages/platform-api/src/app.module.ts`
  - Add `ThrottlerModule.forRoot()`, `EventEmitterModule.forRoot()`, `ScheduleModule.forRoot()` if not already present
  - Existing `PortfolioModule` import remains (the module is rewritten in place)
  - Traceability: logical-components.md

---

### Phase 11: Unit Tests

- [x] **Step 11.1** -- Test: `packages/platform-api/src/portfolio/domain/portfolio.aggregate.spec.ts`
  - 15 tests covering: create with valid/invalid slug, theme enforcement (BR-PP-01), slug uniqueness check, CAS version increment, status transitions (DRAFT->PUBLISHED->UNPUBLISHED->PUBLISHED), invalid transitions (DRAFT->UNPUBLISHED), featured project limit (BR-PP-15, max 3), kpi array limit (max 6), project array limit (max 12), experience endDate >= startDate, generation dispatch when already GENERATING (BR-PP-18), generation completion with revision match vs mismatch (BR-PP-19), handle immutability (BR-PP-04), portfolio count limit (INV-19), version monotonicity (INV-05)
  - Traceability: business-rules.md all BR-PP-*; domain-entities.md section 5

- [x] **Step 11.2** -- Test: `packages/platform-api/src/portfolio/domain/publish-policy.spec.ts`
  - 12 tests covering: builds valid snapshot, excludes internal fields (generation_status, version, etc.), includes only publicAssetIds CDN URLs, strips email when showContactForm=false (BR-PP-16), rejects publish with empty headline (BR-PP-05), rejects private visibility (BR-PP-09), validates alt_text on public assets (BR-PP-14), rejects unknown policy version, resolves avatar/background asset IDs to CDN URLs, handles empty sections gracefully, limits projects to max 12 in output, generates correct queryKey format
  - Traceability: BR-PP-05, BR-PP-06, BR-PP-09, BR-PP-14, BR-PP-16

- [x] **Step 11.3** -- Test: `packages/platform-api/src/portfolio/domain/asset-ownership-policy.spec.ts`
  - 10 tests covering: accepts owned confirmed assets, rejects unowned assets, rejects cross-portfolio assets, rejects PENDING status assets, rejects non-existent asset IDs, handles empty asset list, rejects mixed valid/invalid IDs, handles duplicate IDs, portfolio_id mismatch, user_id mismatch
  - Traceability: BR-PP-11; security-design.md section 2.3

- [x] **Step 11.4** -- Test: `packages/platform-api/src/portfolio/validation/schemas.spec.ts`
  - 15 tests covering: slug valid format (my-portfolio-2024), slug leading hyphen rejection, slug consecutive hyphens, slug too long (81 chars), HTTPS URL validation (rejects http, javascript:, data:), hero section max lengths, upload initiation IMAGE 10MB limit, upload initiation PDF 20MB limit, MIME type whitelist, filename path traversal rejection (../), UUID format validation, experience endDate >= startDate, kpis max 6 items, projects max 12 items, contact email format
  - Traceability: security-design.md section 4.3; BR-PP-03, BR-PP-12, BR-PP-13

- [x] **Step 11.5** -- Test: `packages/platform-api/src/portfolio/services/portfolio-command.service.spec.ts`
  - 12 tests covering: create portfolio success, create with duplicate slug (409), update hero with valid CAS, update hero with stale version (409), upsert project featured limit enforcement, delete cascades events emitted, update about with invalid asset reference, section update increments version, create respects 20-portfolio limit, delete with published portfolio triggers CDN invalidation event, ownership check on find, concurrent update rejection
  - Traceability: business-logic-model.md; BR-PP-23

- [x] **Step 11.6** -- Test: `packages/platform-api/src/portfolio/services/publish.service.spec.ts`
  - 12 tests covering: publish success (DRAFT->PUBLISHED), re-publish increments publication_revision, unpublish deletes view + invalidates CDN, publish with missing headline (422), publish private (422), publish builds correct snapshot, publish records cf_invalidation_id, unpublish is idempotent if already unpublished, CDN invalidation failure does not roll back publish, publish validates all publicAssetIds ownership, publish increments version atomically, concurrent publish rejected by CAS
  - Traceability: business-logic-model.md (Publish/Unpublish Flow); BR-PP-05 through BR-PP-09, BR-PP-22

- [x] **Step 11.7** -- Test: `packages/platform-api/src/portfolio/services/asset-upload.service.spec.ts`
  - 10 tests covering: initiate upload IMAGE success (pre-signed URL returned), initiate upload PDF success, reject invalid MIME type (422), reject IMAGE > 10MB (413), reject PDF > 20MB (413), confirm upload updates status to CONFIRMED, confirm upload fails if S3 HEAD returns 404, duplicate confirmation is idempotent, CDN URL format is correct (not S3 URL), filename sanitization removes path traversal
  - Traceability: business-logic-model.md (Asset Upload Flow); BR-PP-10, BR-PP-12, BR-PP-13

- [x] **Step 11.8** -- Test: `packages/platform-api/src/portfolio/services/generation-dispatch.service.spec.ts`
  - 12 tests covering: dispatch success when IDLE, dispatch rejected when GENERATING (409), completion with revision match auto-applies, completion with revision mismatch marks COMPLETED_WITH_CONFLICT, cancel sends to job-control, cancel rejected when not GENERATING, failed job resets to IDLE, orphaned job logged and ignored, discard conflict result resets to IDLE, applied generation does not change portfolio status, records startingSourceRevision, handles SQS send failure gracefully
  - Traceability: business-logic-model.md (AI Generation Dispatch, Result Acceptance, Cancel); BR-PP-17, BR-PP-18, BR-PP-19

- [x] **Step 11.9** -- Test: `packages/platform-api/src/portfolio/services/draft.service.spec.ts`
  - 10 tests covering: create draft stores server-side, apply draft with matching revision, apply draft with revision mismatch (409), apply expired draft (404), apply consumed draft (404), draft expires_at = created_at + 1h, patch partial fields only, patch validates fields belong to section, delete on apply (single-use), base revision recorded correctly
  - Traceability: business-logic-model.md (AI Draft Flows); BR-PP-20, BR-PP-21

- [x] **Step 11.10** -- Test: `packages/platform-api/src/portfolio/adapters/cloudfront-invalidation.adapter.spec.ts`
  - 10 tests covering: successful invalidation returns ID, circuit opens after 5 failures, circuit half-open after 30s, circuit closes after 2 successes in half-open, fallback logs and returns degraded, timeout (10s) counts as failure, path pattern correct (/p/{handle}/{slug}*), circuit metrics emitted, concurrent invalidations not conflated, handles AWS throttling error
  - Traceability: reliability-design.md section 1.2

- [x] **Step 11.11** -- Test: `packages/platform-api/src/portfolio/controllers/public-portfolio.controller.spec.ts`
  - 10 tests covering: returns 200 with snapshot for PUBLIC published, returns 200 for UNLISTED (URL is secret), returns 404 for non-existent, returns 404 for PRIVATE (same response body), returns 404 for deleted, response body indistinguishable between 404 cases (BR-PP-25), no auth required, includes cache headers, handles empty snapshot_data, does not expose internal fields
  - Traceability: BR-PP-25; business-logic-model.md (PublishedPortfolioView Read Flow)

- [x] **Step 11.12** -- Test: `packages/platform-api/src/portfolio/guards/portfolio-ownership.guard.spec.ts`
  - 10 tests covering: allows owner access, rejects non-owner (403), returns 404 for non-existent portfolio, attaches portfolio to request, extracts userId from JWT sub (not body), handles missing portfolioId param, handles missing auth, works with different UUID formats, does not expose ownership info in 404, guard is applied to correct routes
  - Traceability: security-design.md section 2.1

---

### Phase 12: Integration Tests

- [x] **Step 12.1** -- Test: `packages/platform-api/src/portfolio/integration/portfolio-lifecycle.integration.spec.ts`
  - 15 tests covering end-to-end portfolio lifecycle:
  - Create -> update hero -> update about -> add project -> publish -> verify public read -> unpublish -> verify 404 -> re-publish -> delete
  - Concurrent update (version conflict 409)
  - Asset upload flow: initiate -> S3 PUT (mocked) -> confirm -> reference in section
  - Publish with missing alt_text on public assets (422)
  - Full generation dispatch -> completion -> apply flow
  - Generation conflict resolution flow
  - Draft create -> apply -> verify content updated
  - Handle change event propagation
  - Rate limit enforcement (6th create in 1 hour rejected)
  - Uses NestJS testing module with in-memory DB or mocked repositories
  - Traceability: All business rules BR-PP-01 through BR-PP-25

---

## File Structure Summary

```
packages/platform-api/src/portfolio/
  domain/
    types.ts                          (Step 1.3)
    portfolio.aggregate.ts            (Step 2.1)
    portfolio.aggregate.spec.ts       (Step 11.1)
    publish-policy.ts                 (Step 2.2)
    publish-policy.spec.ts            (Step 11.2)
    asset-ownership-policy.ts         (Step 2.3)
    asset-ownership-policy.spec.ts    (Step 11.3)
    generation-cas-policy.ts          (Step 2.4)
  validation/
    schemas.ts                        (Step 1.4)
    schemas.spec.ts                   (Step 11.4)
    zod-validation.pipe.ts            (Step 1.5)
  ports/
    index.ts                          (Step 3.1)
  adapters/
    s3-asset-storage.adapter.ts       (Step 4.1)
    sqs-generation-queue.adapter.ts   (Step 4.2)
    cloudfront-invalidation.adapter.ts (Step 4.3)
    cloudfront-invalidation.adapter.spec.ts (Step 11.10)
    bedrock-generation.adapter.ts     (Step 4.4)
    identity-client.adapter.ts        (Step 4.5)
  repositories/
    portfolio.repository.ts           (Step 5.1)
    asset.repository.ts               (Step 5.2)
    published-view.repository.ts      (Step 5.3)
    draft.repository.ts               (Step 5.4)
  services/
    portfolio-command.service.ts       (Step 6.1)
    portfolio-command.service.spec.ts  (Step 11.5)
    publish.service.ts                (Step 6.2)
    publish.service.spec.ts           (Step 11.6)
    asset-upload.service.ts           (Step 6.3)
    asset-upload.service.spec.ts      (Step 11.7)
    generation-dispatch.service.ts    (Step 6.4)
    generation-dispatch.service.spec.ts (Step 11.8)
    draft.service.ts                  (Step 6.5)
    draft.service.spec.ts             (Step 11.9)
    portfolio-query.service.ts        (Step 6.6)
    handle-sync.service.ts            (Step 6.7)
  controllers/
    portfolio-command.controller.ts   (Step 7.1 -- rewrite of existing)
    portfolio-query.controller.ts     (Step 7.2)
    public-portfolio.controller.ts    (Step 7.3)
    public-portfolio.controller.spec.ts (Step 11.11)
    asset.controller.ts               (Step 7.4)
    generation.controller.ts          (Step 7.5)
    draft.controller.ts               (Step 7.6)
  guards/
    portfolio-ownership.guard.ts      (Step 8.1)
    portfolio-ownership.guard.spec.ts (Step 11.12)
  decorators/
    public.decorator.ts               (Step 8.2)
  middleware/
    correlation-id.middleware.ts      (Step 8.3)
  workers/
    generation-consumer.worker.ts     (Step 9.1)
    cleanup.scheduler.ts              (Step 9.2)
  integration/
    portfolio-lifecycle.integration.spec.ts (Step 12.1)
  portfolio.module.ts                 (Step 10.1 -- rewrite of existing)

packages/platform-api/
  vitest.config.ts                    (Step 1.2)
  package.json                        (Step 1.1 -- modified)
  src/app.module.ts                   (Step 10.2 -- modified)
```

---

## Traceability Matrix

| Business Rule | Implementation Step | Test Step |
|---|---|---|
| BR-PP-01 (Showcase exclusivity) | 2.1 | 11.1 |
| BR-PP-02 (Slug uniqueness) | 5.1, 6.1 | 11.5 |
| BR-PP-03 (Slug format) | 1.4 | 11.4 |
| BR-PP-04 (Handle binding) | 2.1, 6.7 | 11.1, 12.1 |
| BR-PP-05 (Publish prerequisites) | 2.2 | 11.2, 11.6 |
| BR-PP-06 (Snapshot allowlist) | 2.2 | 11.2 |
| BR-PP-07 (CDN invalidation) | 4.3, 6.2 | 11.6, 11.10 |
| BR-PP-08 (Unpublish effect) | 6.2 | 11.6 |
| BR-PP-09 (Private exclusion) | 2.2 | 11.2 |
| BR-PP-10 (CDN-only URLs) | 4.1 | 11.7 |
| BR-PP-11 (Asset ownership) | 2.3 | 11.3 |
| BR-PP-12 (MIME restriction) | 1.4 | 11.4, 11.7 |
| BR-PP-13 (Asset size limits) | 1.4, 4.1 | 11.4, 11.7 |
| BR-PP-14 (Alt text for publish) | 2.2 | 11.2, 12.1 |
| BR-PP-15 (Featured limit) | 2.1 | 11.1 |
| BR-PP-16 (Contact consent) | 2.2 | 11.2 |
| BR-PP-17 (Generation advisory) | 6.4 | 11.8 |
| BR-PP-18 (Single active job) | 2.1, 6.4 | 11.1, 11.8 |
| BR-PP-19 (Source-revision CAS) | 2.4, 6.4 | 11.8 |
| BR-PP-20 (Draft expiry) | 5.4, 6.5, 9.2 | 11.9 |
| BR-PP-21 (Draft revision conflict) | 6.5 | 11.9 |
| BR-PP-22 (Publication revision) | 2.1, 6.2 | 11.6 |
| BR-PP-23 (Optimistic concurrency) | 5.1, 6.1 | 11.5, 12.1 |
| BR-PP-24 (Deletion cascade) | 6.1 | 11.5, 12.1 |
| BR-PP-25 (Enumeration protection) | 7.3 | 11.11 |

---

## Execution Order and Dependencies

```
Phase 1 (Foundation) -- no dependencies
  |
  v
Phase 2 (Domain) -- depends on types from 1.3
  |
  v
Phase 3 (Ports) -- depends on types from 1.3
  |
  v
Phase 4 (Adapters) -- depends on ports from Phase 3
  |        |
  v        v
Phase 5 (Repos) -- depends on types
  |
  v
Phase 6 (Services) -- depends on domain, ports, repos
  |
  v
Phase 7 (Controllers) -- depends on services, validation
  |
  v
Phase 8 (Guards/Cross-cutting) -- depends on repos
  |
  v
Phase 9 (Workers) -- depends on services, adapters
  |
  v
Phase 10 (Module Wiring) -- depends on all above
  |
  v
Phase 11 (Unit Tests) -- depends on implementation
  |
  v
Phase 12 (Integration Tests) -- depends on all
```

---

## Notes

- **Schema migration is NOT in scope**: The physical DDL (CREATE TABLE) is owned by UoW-01 `data-contracts`. This unit assumes the target schema is available at runtime and produces Drizzle ORM query code against it. The existing legacy `portfolios` / `portfolioSections` / `portfolioAssets` Drizzle schema definitions in `data-contracts` will need to be updated by UoW-01 before this code can function against the database.
- **Existing files to be rewritten in-place**: `portfolio.controller.ts` (becomes command controller), `portfolio.service.ts` (replaced by layered services), `portfolio.module.ts` (expanded).
- **No new Drizzle schema files created here**: This unit consumes whatever schema UoW-01 exports from `@aws-debut/data-contracts`.
- **Test runner**: Vitest (not Jest) per tech-stack-decisions. The existing `package.json` uses Jest; the `test` script will be updated to use vitest.
