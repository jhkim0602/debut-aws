# Business Rules -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` (UoW-06) |
| Requirements | `inception/requirements-analysis/requirements.md` |
| Components | `inception/application-design/components.md` (U2 platform-domains) |
| Component Methods | `inception/application-design/component-methods.md` (PortfolioApplication, PublicPortfolioQuery) |
| Services | `inception/application-design/services.md` (S2 platform-api, D2 NestJS module) |

---

## BR-PP-01: Showcase Format Exclusivity

**Statement**: The `theme` field must equal `'SHOWCASE'`. Any attempt to create or update a portfolio with a different theme value (including slide, canvas, PPTX, or any legacy renderer identifier) is rejected.

**Rationale**: Per project.md Decided, slide/canvas/PPTX formats and the 7 legacy site renderers are permanently excluded from this modernization. The constraint ensures no code path accidentally reintroduces excluded formats.

**Scope**: API input validation layer + database CHECK constraint on `portfolio.portfolios.theme`.

**Pass criterion**: `CreatePortfolio({theme: 'SHOWCASE'})` succeeds; portfolio persists with `theme = 'SHOWCASE'`.

**Fail criterion**: `CreatePortfolio({theme: 'SLIDE'})` returns HTTP 422 with error code `VALIDATION_INVALID_THEME`; no row is created.

---

## BR-PP-02: Slug Uniqueness Per User

**Statement**: Within a single user's portfolio collection, no two portfolios may share the same `slug`. The constraint is enforced at the database level via a UNIQUE index on `(user_id, slug)`.

**Rationale**: The public URL `/p/[handle]/[slug]` must resolve to exactly one portfolio. Slug collision within the same user would create ambiguous routing.

**Scope**: Database constraint + application-layer pre-check in `CreatePortfolio` and `UpdatePortfolio` (slug rename).

**Pass criterion**: User with portfolios `[{slug: 'my-work'}]` creates a new portfolio with `slug: 'design-portfolio'`; creation succeeds.

**Fail criterion**: User with portfolios `[{slug: 'my-work'}]` creates another with `slug: 'my-work'`; returns HTTP 409 with error code `CONFLICT_SLUG_EXISTS`.

---

## BR-PP-03: Slug Format Validation

**Statement**: A slug must match the regex `^[a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?$`. This means: 1-80 characters, lowercase alphanumeric and hyphens only, must start and end with an alphanumeric character, no consecutive hyphens (`--`).

**Rationale**: URL safety, readability, and consistent CDN cache key format. Consecutive hyphens are visually confusing and conflict with some CDN path-matching rules.

**Scope**: API input validation (DTO validator) in `CreatePortfolio` and slug-rename operations.

**Pass criterion**: `slug: 'my-portfolio-2024'` passes validation.

**Fail criterion**: `slug: '-leading-hyphen'` returns HTTP 422 `VALIDATION_SLUG_FORMAT`; `slug: 'has--double'` returns HTTP 422.

---

## BR-PP-04: Handle Identity Binding

**Statement**: The `handle` field is set from the user's registered handle at portfolio creation time and cannot be changed by portfolio commands. It may only be updated by the `OnUserHandleChanged` event handler when the identity system emits a handle-change event.

**Rationale**: The handle is the namespace root of the public URL (`/p/[handle]/...`). Allowing arbitrary changes without coordination would break published URLs and CDN cache entries.

**Scope**: Domain aggregate (rejects `handle` in update commands) + event handler `OnUserHandleChanged`.

**Pass criterion**: `CreatePortfolio` with user whose handle is `'jkim'` persists `handle = 'jkim'`. Identity service emits handle change to `'jk2024'`; all user's portfolios update to `handle = 'jk2024'` and CDN invalidation fires.

**Fail criterion**: `UpdatePortfolio({handle: 'different'})` returns HTTP 422 `VALIDATION_HANDLE_IMMUTABLE`.

---

## BR-PP-05: Publish Prerequisites

**Statement**: A portfolio may transition to `PUBLISHED` only when all of the following are true: (a) `hero.headline` is non-empty (minimum viable content); (b) `visibility` is explicitly set; (c) the caller provides a valid `publicFieldPolicyVersion` and a non-empty `publicAssetIds` array containing only UUIDs of confirmed assets owned by this portfolio.

**Rationale**: Publishing an empty portfolio degrades the platform's quality perception. The policy version and asset whitelist ensure the public snapshot is explicitly controlled and auditable.

**Scope**: `PublishPortfolio` command handler validation.

**Pass criterion**: Portfolio with `hero.headline = 'Senior Engineer'`, `visibility = 'PUBLIC'`, valid policy version, and 3 confirmed asset IDs publishes successfully.

**Fail criterion**: Portfolio with empty `hero.headline` returns HTTP 422 `VALIDATION_PUBLISH_MISSING_CONTENT`.

---

## BR-PP-06: Publication Snapshot Allowlist Projection

**Statement**: On publish, the aggregate content is filtered through a named field allowlist policy (identified by `publicFieldPolicyVersion`) and an explicit asset allowlist (`publicAssetIds`) to produce the `PublishedPortfolioView.snapshot_data`. The snapshot excludes: `generation_job_id`, `generation_status`, `pending_generation_result`, `cf_invalidation_id`, `version`, `created_at`, `updated_at`, internal sort metadata, and any asset references not in `publicAssetIds`.

**Rationale**: Defense-in-depth: even if internal fields are accidentally added to the aggregate, they never leak to the public read model unless the allowlist policy is updated and versioned.

**Scope**: Publish command handler (snapshot builder) + `PublishedSnapshotData` type contract.

**Pass criterion**: Published snapshot contains only fields defined in `PublishedSnapshotData` interface; asset CDN URLs appear only for IDs in `publicAssetIds`.

**Fail criterion**: `snapshot_data` contains `generation_status` or `version` field when inspected; this is a blocking defect.

---

## BR-PP-07: CloudFront Invalidation on Publish

**Statement**: After a successful publish or re-publish, the system triggers a CloudFront invalidation for the path pattern `/p/{handle}/{slug}*`. The invalidation ID is recorded in `cf_invalidation_id` for operational tracking. The publish command returns success without waiting for invalidation propagation.

**Rationale**: ISR pages cached at the CDN edge must be invalidated to serve fresh content. The wildcard pattern covers the page and any associated data endpoints.

**Scope**: Publish command handler (post-commit side effect) + CloudFront API adapter.

**Pass criterion**: After publish, `cf_invalidation_id` is a valid CloudFront invalidation ID; CloudFront API received a `CreateInvalidation` call with the correct path.

**Fail criterion**: CloudFront API failure does not roll back the publish transaction (fire-and-forget with retry); the failure is logged and an operational alert is emitted.

---

## BR-PP-08: Unpublish Immediate Effect

**Statement**: On unpublish, the `published_portfolio_views` row is deleted in the same transaction as the portfolio status update. A CloudFront invalidation is triggered for the same path pattern. The public URL returns 404 after CDN propagation (typically under 60 seconds).

**Rationale**: When a user unpublishes, the content must become unreachable promptly. Leaving a stale read model would violate user intent.

**Scope**: `UnpublishPortfolio` command handler + CloudFront adapter.

**Pass criterion**: After unpublish, `SELECT * FROM portfolio.published_portfolio_views WHERE portfolio_id = ?` returns zero rows; HTTP GET `/p/{handle}/{slug}` returns 404 after CDN propagation.

**Fail criterion**: Public URL continues returning 200 with stale snapshot after 60 seconds; this is a blocking defect.

---

## BR-PP-09: Private Visibility Exclusion

**Statement**: The `published_portfolio_views` table must never contain a row where `visibility = 'PRIVATE'`. Private portfolios are never served at the public URL. The publish command rejects `visibility = 'PRIVATE'` with a validation error.

**Rationale**: PRIVATE means owner-only access. Publishing a private portfolio is contradictory.

**Scope**: Publish validation + published view upsert logic.

**Pass criterion**: `PublishPortfolio({visibility: 'PRIVATE'})` returns HTTP 422 `VALIDATION_PUBLISH_PRIVATE_CONFLICT`.

**Fail criterion**: A row with `visibility = 'PRIVATE'` exists in `published_portfolio_views`.

---

## BR-PP-10: CDN-Only Asset URL Exposure

**Statement**: All asset URLs exposed in API responses and the published snapshot must be CloudFront CDN URLs. Direct S3 pre-signed URLs are used exclusively during the upload flow (client PUT) and are never persisted in portfolio content or the public snapshot. The S3 bucket policy blocks direct public reads.

**Rationale**: CDN URLs provide caching, geographic distribution, and a stable hostname. Direct S3 URLs would bypass CDN caching and expose internal infrastructure.

**Scope**: Asset service (URL generation) + published snapshot builder + S3 bucket policy (infrastructure).

**Pass criterion**: `GET /api/portfolios/:id` response contains asset URLs matching `https://{cdn-domain}/portfolio-assets/...`.

**Fail criterion**: Any API response or snapshot contains an `s3.amazonaws.com` URL.

---

## BR-PP-11: Asset Ownership Enforcement

**Statement**: An asset may only be referenced in a portfolio section if `asset.portfolio_id = portfolio.portfolio_id` AND `asset.user_id = portfolio.user_id`. Cross-portfolio and cross-user asset references are rejected at section update time.

**Rationale**: Prevents unauthorized content injection where a user references another user's uploaded asset or an asset from a different portfolio.

**Scope**: Section update validation (every command that accepts asset IDs).

**Pass criterion**: Update hero with `avatarAssetId` that belongs to the same portfolio succeeds.

**Fail criterion**: Update hero with `avatarAssetId` belonging to a different portfolio returns HTTP 422 `VALIDATION_ASSET_OWNERSHIP`.

---

## BR-PP-12: Asset MIME Type Restriction

**Statement**: Accepted MIME types are: `image/jpeg`, `image/png`, `image/webp`, `image/svg+xml` for IMAGE kind; `application/pdf` for PDF kind. Any other MIME type is rejected at upload initiation.

**Rationale**: Limit attack surface (no executable uploads) and ensure only renderable content enters the system.

**Scope**: `InitiateAssetUpload` command validation.

**Pass criterion**: Upload with `mimeType: 'image/png'` and `kind: 'IMAGE'` proceeds to pre-signed URL generation.

**Fail criterion**: Upload with `mimeType: 'application/javascript'` returns HTTP 422 `VALIDATION_MIME_TYPE_REJECTED`.

---

## BR-PP-13: Asset Size Limits

**Statement**: IMAGE assets must not exceed 10 MB (10,485,760 bytes). PDF assets must not exceed 20 MB (20,971,520 bytes). Size is validated both at `InitiateAssetUpload` (via declared `fileSizeBytes`) and enforced by the S3 pre-signed URL's `content-length-range` condition.

**Rationale**: Prevent storage abuse and ensure reasonable page load performance for published portfolios.

**Scope**: API validation + S3 pre-signed URL conditions + database CHECK constraints.

**Pass criterion**: `InitiateAssetUpload({kind: 'IMAGE', fileSizeBytes: 5242880})` succeeds.

**Fail criterion**: `InitiateAssetUpload({kind: 'IMAGE', fileSizeBytes: 15000000})` returns HTTP 413 `VALIDATION_FILE_TOO_LARGE`.

---

## BR-PP-14: Alt Text Requirement for Published Assets

**Statement**: Before publish, all IMAGE assets referenced in content sections that are included in `publicAssetIds` must have non-empty `alt_text`. The publish command returns a validation error listing asset IDs missing alt text.

**Rationale**: Accessibility (WCAG 2.1 AA) requires all meaningful images to have text alternatives.

**Scope**: Publish command validation (pre-snapshot).

**Pass criterion**: All assets in `publicAssetIds` have `alt_text` set; publish succeeds.

**Fail criterion**: Asset `abc-123` has null `alt_text`; publish returns HTTP 422 `VALIDATION_MISSING_ALT_TEXT` with `details: { assetIds: ['abc-123'] }`.

---

## BR-PP-15: Featured Project Limit

**Statement**: At most 3 projects within a portfolio may have `featured = true`. Attempts to set a fourth project as featured are rejected.

**Rationale**: The showcase layout has a fixed "featured projects" section with at most 3 slots. Exceeding this would break the visual layout contract.

**Scope**: `UpsertProject` / `UpdateProjects` command validation.

**Pass criterion**: Portfolio with 2 featured projects; setting a third to featured succeeds.

**Fail criterion**: Portfolio with 3 featured projects; setting a fourth returns HTTP 422 `VALIDATION_FEATURED_LIMIT`.

---

## BR-PP-16: Contact Email Consent Gate

**Statement**: The `contact.email` field is included in the public snapshot only if `contact.showContactForm = true`. When `showContactForm = false`, the email is stripped from the published projection regardless of whether it was provided.

**Rationale**: Email is personal data; its public exposure requires explicit user consent via the `showContactForm` toggle.

**Scope**: Published snapshot builder (allowlist projection logic).

**Pass criterion**: Portfolio with `contact.email = 'user@example.com'` and `showContactForm = true`; published snapshot includes `email`.

**Fail criterion**: Portfolio with `contact.email = 'user@example.com'` and `showContactForm = false`; published snapshot omits `email` field entirely.

---

## BR-PP-17: AI Generation is Advisory Only

**Statement**: AI-generated portfolio content never automatically transitions the portfolio to PUBLISHED. Generation results populate section fields in DRAFT state. The user must explicitly invoke the publish command to make content public. A `generationStatus = GENERATED` portfolio remains in whatever `status` it had before generation.

**Rationale**: The user is the final authority on what appears in their public portfolio. Auto-publishing AI content violates user control.

**Scope**: `OnGenerationJobCompleted` event handler + domain aggregate (status field is not touched by generation).

**Pass criterion**: After generation completes and applies, `status` remains `'DRAFT'` (or unchanged from prior state).

**Fail criterion**: `status` changes to `'PUBLISHED'` as a side effect of generation completion.

---

## BR-PP-18: Single Active Generation Job

**Statement**: Only one generation job may be in-flight per portfolio at any time. Dispatching a second generation while `generation_status = 'GENERATING'` is rejected with HTTP 409.

**Rationale**: Prevents resource waste and conflicting concurrent generation results that would both attempt source-revision CAS.

**Scope**: `DispatchGeneration` command handler (pre-condition check).

**Pass criterion**: Portfolio with `generation_status = 'IDLE'`; dispatch succeeds with 202.

**Fail criterion**: Portfolio with `generation_status = 'GENERATING'`; dispatch returns HTTP 409 `CONFLICT_GENERATION_IN_FLIGHT`.

---

## BR-PP-19: Source-Revision CAS on Generation Completion

**Statement**: When a generation job completes, the handler compares `startingSourceRevision` (recorded at dispatch) with the current `portfolio.version`. If they differ, the result is stored in `pending_generation_result` with `generation_status = 'COMPLETED_WITH_CONFLICT'` and the user is notified. The system never auto-applies generation results when a concurrent edit is detected.

**Rationale**: Concurrent edits during long-running generation would cause silent data loss if the generation result overwrites the user's manual changes.

**Scope**: `OnGenerationJobCompleted` event handler.

**Pass criterion**: Generation dispatched at version 5; user edits portfolio (version becomes 6); generation completes; result stored in `pending_generation_result`; status becomes `COMPLETED_WITH_CONFLICT`.

**Fail criterion**: Generation result auto-applies to portfolio even when version mismatch is detected.

---

## BR-PP-20: AI Draft Expiry and Single-Use

**Statement**: Server-held AI drafts (created by `createPortfolioDraft`) expire after exactly 1 hour from creation. They are single-use: applying or patching a draft deletes the record. Expired drafts are cleaned by a periodic reaper. Applying an expired or already-consumed draft returns 404.

**Rationale**: Prevents stale drafts from accumulating and ensures the revision check at apply time is meaningful (the longer a draft lives, the higher the chance of revision conflict).

**Scope**: `applyGeneratedDraft` / `applyPatch` command handlers + scheduled cleanup job.

**Pass criterion**: Draft created at T=0; applied at T=30min; apply succeeds and draft row is deleted.

**Fail criterion**: Draft created at T=0; apply attempted at T=65min; returns HTTP 404 `DRAFT_NOT_FOUND`.

---

## BR-PP-21: Draft Revision Conflict Detection

**Statement**: When applying a generated draft or patch, the system verifies that `draftRef.baseRevision == portfolio.version`. If they differ (portfolio was modified since draft generation), the apply is rejected with HTTP 409 containing the current version and the draft's base version.

**Rationale**: Applying a draft generated against stale data would silently overwrite the user's recent edits.

**Scope**: `applyGeneratedDraft` and `applyPatch` command handlers.

**Pass criterion**: Draft with `baseRevision = 5`; portfolio `version = 5`; apply succeeds.

**Fail criterion**: Draft with `baseRevision = 5`; portfolio `version = 7`; returns HTTP 409 `CONFLICT_VERSION_MISMATCH` with `{currentVersion: 7, draftBaseVersion: 5}`.

---

## BR-PP-22: Publication Revision Lineage

**Statement**: `publication_revision` starts at 0 on portfolio creation and increments by exactly 1 on each successful publish (including re-publish). It is distinct from `version` (optimistic lock). It provides consumers with a monotonic revision number to detect stale CDN caches.

**Rationale**: ISR pages and client-side caches need a stable, monotonic counter to determine freshness without comparing full content hashes.

**Scope**: Publish command handler (atomic increment with portfolio update).

**Pass criterion**: Portfolio created (`publication_revision = 0`); first publish (`= 1`); re-publish (`= 2`).

**Fail criterion**: `publication_revision` skips a value or decreases.

---

## BR-PP-23: Optimistic Concurrency on All Mutations

**Statement**: Every command that mutates the portfolio aggregate must include the caller's expected `version` and perform a compare-and-set (CAS) update: `UPDATE ... SET version = version + 1 WHERE portfolio_id = ? AND version = ?`. If zero rows are affected, the command returns HTTP 409 with the current version.

**Rationale**: Prevents lost updates when multiple browser tabs or concurrent requests modify the same portfolio.

**Scope**: All mutation command handlers in the portfolio domain.

**Pass criterion**: Client sends `version: 5`; DB has `version: 5`; update succeeds, version becomes 6.

**Fail criterion**: Client sends `version: 5`; DB has `version: 6` (another mutation occurred); returns HTTP 409 `CONFLICT_VERSION_MISMATCH`.

---

## BR-PP-24: Portfolio Deletion Cascade

**Statement**: Deleting a portfolio cascades to: (a) delete all `portfolio_assets` rows (DB CASCADE); (b) delete the `published_portfolio_views` row if exists (DB CASCADE); (c) delete all `generated_drafts` rows (DB CASCADE); (d) trigger CloudFront invalidation if portfolio was published; (e) schedule S3 object cleanup for the portfolio's asset prefix. The S3 cleanup is asynchronous and idempotent.

**Rationale**: Complete resource cleanup prevents orphaned assets and stale CDN entries.

**Scope**: `RemovePortfolio` command handler + async S3 cleanup worker.

**Pass criterion**: After delete, no rows reference the portfolio in any portfolio-schema table; S3 objects under the portfolio prefix are removed within 24 hours.

**Fail criterion**: `published_portfolio_views` row remains after portfolio deletion.

---

## BR-PP-25: Public URL Enumeration Protection

**Statement**: The public query endpoint (`GET /p/{handle}/{slug}`) must not distinguish between private, unlisted, non-existent, or deleted portfolios in its error response. All non-servable cases return an identical 404 response body. Rate limiting (max 60 requests/minute per IP) mitigates slug enumeration attacks.

**Rationale**: Distinguishable error responses (e.g., 403 for private vs 404 for non-existent) would allow an attacker to enumerate which slugs exist.

**Scope**: `PublicPortfolioQuery` handler + API gateway rate limit configuration.

**Pass criterion**: Requests for non-existent, private, deleted, and unlisted-with-wrong-slug all return identical 404 body with no distinguishing headers.

**Fail criterion**: Response for a private portfolio contains any header or field that differs from the non-existent case.

---

## Integration Boundary Rules

### BR-PP-INT-01: No Direct Job Table Writes

**Statement**: Portfolio-publishing must not write to the `job_control` schema tables. All async job lifecycle (create, status update, cancel, complete) is performed via the `JobApplication` interface owned by UoW-08 `job-control`.

**Scope**: Code review enforcement; no SQL writes to `job_control.*` from portfolio module.

### BR-PP-INT-02: No Identity Table Writes

**Statement**: Portfolio-publishing must not write to the `identity` schema tables. User handle and identity data are consumed read-only; mutations are owned by UoW-03 `platform-core`.

**Scope**: Code review enforcement; FK references only.

### BR-PP-INT-03: Schema Migration Authority

**Statement**: Portfolio-publishing must not author or execute DDL migrations. All schema changes are authored in UoW-01 `data-contracts` and applied through the versioned migration pipeline.

**Scope**: CI check: no `.sql` migration files in portfolio-publishing source tree.

### BR-PP-INT-04: No S3 Bucket Policy Changes

**Statement**: Portfolio-publishing application code must not modify S3 bucket policies, CORS configurations, or lifecycle rules. Infrastructure concerns are owned by the infrastructure-design stage.

**Scope**: IAM role permissions (no `s3:PutBucketPolicy` or `s3:PutLifecycleConfiguration`).

---

## Review

**Verdict**: READY -- Opus 4.6 max quality pass
