# Domain Entities -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` (UoW-06) |
| Requirements | `inception/requirements-analysis/requirements.md` |
| Components | `inception/application-design/components.md` (U2 platform-domains) |
| Component Methods | `inception/application-design/component-methods.md` (PortfolioApplication, PublicPortfolioQuery) |
| Services | `inception/application-design/services.md` (S2 platform-api, D2 NestJS module) |

---

## 1. Physical Schema

All tables reside in the `portfolio` schema within the shared PostgreSQL database owned by D2 `platform-api`. Schema migrations are authored exclusively by UoW-01 `data-contracts`; this document specifies the target DDL that `data-contracts` must produce.

### 1.1 Table: `portfolio.portfolios`

The aggregate root. One row per portfolio document owned by a user.

```sql
CREATE TABLE portfolio.portfolios (
  portfolio_id      UUID            NOT NULL DEFAULT gen_random_uuid(),
  user_id           UUID            NOT NULL,
  handle            VARCHAR(40)     NOT NULL,
  slug              VARCHAR(80)     NOT NULL,
  title             VARCHAR(100)    NOT NULL,
  status            VARCHAR(16)     NOT NULL DEFAULT 'DRAFT'
                      CHECK (status IN ('DRAFT','PUBLISHED','UNPUBLISHED')),
  visibility        VARCHAR(12)     NOT NULL DEFAULT 'PUBLIC'
                      CHECK (visibility IN ('PUBLIC','PRIVATE','UNLISTED')),
  theme             VARCHAR(16)     NOT NULL DEFAULT 'SHOWCASE'
                      CHECK (theme = 'SHOWCASE'),
  hero              JSONB           NOT NULL DEFAULT '{}'::jsonb,
  about             JSONB           NOT NULL DEFAULT '{}'::jsonb,
  kpis              JSONB           NOT NULL DEFAULT '[]'::jsonb,
  projects          JSONB           NOT NULL DEFAULT '[]'::jsonb,
  experiences       JSONB           NOT NULL DEFAULT '[]'::jsonb,
  educations        JSONB           NOT NULL DEFAULT '[]'::jsonb,
  contact           JSONB           NOT NULL DEFAULT '{}'::jsonb,
  seo_title         VARCHAR(70),
  seo_description   VARCHAR(160),
  generation_job_id UUID,
  generation_status VARCHAR(28)     NOT NULL DEFAULT 'IDLE'
                      CHECK (generation_status IN (
                        'IDLE','GENERATING','GENERATED','FAILED','COMPLETED_WITH_CONFLICT'
                      )),
  pending_generation_result JSONB,
  published_at      TIMESTAMPTZ,
  unpublished_at    TIMESTAMPTZ,
  publication_revision INTEGER      NOT NULL DEFAULT 0
                      CHECK (publication_revision >= 0),
  cf_invalidation_id VARCHAR(64),
  version           BIGINT          NOT NULL DEFAULT 1
                      CHECK (version >= 1),
  created_at        TIMESTAMPTZ     NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ     NOT NULL DEFAULT now(),

  CONSTRAINT pk_portfolios PRIMARY KEY (portfolio_id),
  CONSTRAINT uq_portfolios_user_slug UNIQUE (user_id, slug),
  CONSTRAINT fk_portfolios_user FOREIGN KEY (user_id)
    REFERENCES identity.users(user_id) ON DELETE CASCADE
);

-- Query: list portfolios by user, ordered by update
CREATE INDEX idx_portfolios_user_updated
  ON portfolio.portfolios (user_id, updated_at DESC);

-- Query: lookup by handle+slug for public resolution
CREATE INDEX idx_portfolios_handle_slug
  ON portfolio.portfolios (handle, slug)
  WHERE status = 'PUBLISHED';

-- Query: find portfolios with in-flight generation
CREATE INDEX idx_portfolios_generation_active
  ON portfolio.portfolios (generation_job_id)
  WHERE generation_status = 'GENERATING';
```

### 1.2 Table: `portfolio.portfolio_assets`

Media and document assets uploaded by the user for a specific portfolio.

```sql
CREATE TABLE portfolio.portfolio_assets (
  asset_id          UUID            NOT NULL DEFAULT gen_random_uuid(),
  user_id           UUID            NOT NULL,
  portfolio_id      UUID            NOT NULL,
  kind              VARCHAR(8)      NOT NULL CHECK (kind IN ('IMAGE','PDF')),
  file_name         VARCHAR(255)    NOT NULL,
  mime_type         VARCHAR(64)     NOT NULL
                      CHECK (mime_type IN (
                        'image/jpeg','image/png','image/webp',
                        'image/svg+xml','application/pdf'
                      )),
  file_size_bytes   INTEGER         NOT NULL
                      CHECK (file_size_bytes > 0 AND file_size_bytes <= 20971520),
  s3_key            VARCHAR(512)    NOT NULL,
  cdn_url           VARCHAR(1024)   NOT NULL,
  width_px          SMALLINT        CHECK (width_px IS NULL OR width_px > 0),
  height_px         SMALLINT        CHECK (height_px IS NULL OR height_px > 0),
  alt_text          VARCHAR(200),
  upload_status     VARCHAR(16)     NOT NULL DEFAULT 'PENDING'
                      CHECK (upload_status IN ('PENDING','CONFIRMED','ORPHANED')),
  uploaded_at       TIMESTAMPTZ     NOT NULL DEFAULT now(),

  CONSTRAINT pk_portfolio_assets PRIMARY KEY (asset_id),
  CONSTRAINT fk_assets_portfolio FOREIGN KEY (portfolio_id)
    REFERENCES portfolio.portfolios(portfolio_id) ON DELETE CASCADE,
  CONSTRAINT fk_assets_user FOREIGN KEY (user_id)
    REFERENCES identity.users(user_id) ON DELETE CASCADE,
  CONSTRAINT chk_image_size
    CHECK (kind != 'IMAGE' OR file_size_bytes <= 10485760),
  CONSTRAINT chk_pdf_size
    CHECK (kind != 'PDF' OR file_size_bytes <= 20971520)
);

-- Query: list assets for a portfolio
CREATE INDEX idx_assets_portfolio
  ON portfolio.portfolio_assets (portfolio_id, uploaded_at DESC);

-- Cleanup: find pending uploads older than TTL
CREATE INDEX idx_assets_pending_stale
  ON portfolio.portfolio_assets (upload_status, uploaded_at)
  WHERE upload_status = 'PENDING';
```

### 1.3 Table: `portfolio.published_portfolio_views`

Denormalized, allowlisted read model for the public URL. Updated exclusively on publish/unpublish. Serves the `/p/[handle]/[slug]` ISR route with zero joins.

```sql
CREATE TABLE portfolio.published_portfolio_views (
  query_key               VARCHAR(122)    NOT NULL,
  portfolio_id            UUID            NOT NULL,
  visibility              VARCHAR(12)     NOT NULL
                            CHECK (visibility IN ('PUBLIC','UNLISTED')),
  public_field_policy_ver VARCHAR(32)     NOT NULL,
  public_asset_ids        UUID[]          NOT NULL DEFAULT '{}',
  snapshot_data           JSONB           NOT NULL,
  publication_revision    INTEGER         NOT NULL
                            CHECK (publication_revision >= 1),
  published_at            TIMESTAMPTZ     NOT NULL,
  seo_title               VARCHAR(70),
  seo_description         VARCHAR(160),
  handle                  VARCHAR(40)     NOT NULL,
  slug                    VARCHAR(80)     NOT NULL,

  CONSTRAINT pk_published_views PRIMARY KEY (query_key),
  CONSTRAINT uq_published_portfolio UNIQUE (portfolio_id),
  CONSTRAINT fk_published_portfolio FOREIGN KEY (portfolio_id)
    REFERENCES portfolio.portfolios(portfolio_id) ON DELETE CASCADE
);

-- ISR revalidation: lookup by portfolio_id when aggregate publishes
CREATE INDEX idx_published_views_portfolio
  ON portfolio.published_portfolio_views (portfolio_id);
```

### 1.4 Table: `portfolio.generated_drafts`

Server-held AI-generated drafts with TTL. Single-use; deleted on apply or expiry.

```sql
CREATE TABLE portfolio.generated_drafts (
  draft_id          UUID            NOT NULL DEFAULT gen_random_uuid(),
  portfolio_id      UUID            NOT NULL,
  user_id           UUID            NOT NULL,
  section_type      VARCHAR(16)     NOT NULL
                      CHECK (section_type IN (
                        'HERO','ABOUT','KPIS','PROJECTS',
                        'EXPERIENCES','EDUCATIONS','CONTACT'
                      )),
  base_revision     BIGINT          NOT NULL,
  operation_id      UUID            NOT NULL,
  input_hash        VARCHAR(64)     NOT NULL,
  content           JSONB           NOT NULL,
  created_at        TIMESTAMPTZ     NOT NULL DEFAULT now(),
  expires_at        TIMESTAMPTZ     NOT NULL,

  CONSTRAINT pk_generated_drafts PRIMARY KEY (draft_id),
  CONSTRAINT fk_drafts_portfolio FOREIGN KEY (portfolio_id)
    REFERENCES portfolio.portfolios(portfolio_id) ON DELETE CASCADE
);

-- Cleanup: expired draft reaper
CREATE INDEX idx_drafts_expires
  ON portfolio.generated_drafts (expires_at)
  WHERE expires_at < now();

-- Query: find draft by portfolio and section for dedup
CREATE INDEX idx_drafts_portfolio_section
  ON portfolio.generated_drafts (portfolio_id, section_type, created_at DESC);
```

---

## 2. JSONB Type Contracts

TypeScript interfaces for all JSONB columns. These are the source-of-truth shapes that `data-contracts` generates validation schemas from.

### 2.1 HeroSection

```typescript
interface HeroSection {
  headline: string;          // 1-100 chars, required for publish
  subheadline?: string;      // max 200 chars
  avatarAssetId?: string;    // UUID; must reference confirmed IMAGE asset
  backgroundAssetId?: string;// UUID; must reference confirmed IMAGE asset
  ctaLabel?: string;         // max 40 chars
  ctaUrl?: string;           // HTTPS URL; max 2048 chars
}
```

### 2.2 AboutSection

```typescript
interface AboutSection {
  bio?: string;              // max 1000 chars
  skills: string[];          // 0-20 items, each 1-50 chars
  resumeAssetId?: string;    // UUID; must reference confirmed PDF asset
}
```

### 2.3 KpiItem

```typescript
interface KpiItem {
  kpiId: string;             // UUID; stable identity within portfolio
  label: string;             // 1-60 chars
  value: string;             // 1-30 chars (display string: "42", "$2M", "98%")
  unit?: string;             // max 30 chars
  iconName?: string;         // design system icon identifier, max 64 chars
}
// Array constraint: max 6 items in portfolio.kpis
```

### 2.4 ProjectItem

```typescript
interface ProjectItem {
  projectId: string;         // UUID
  title: string;             // 1-100 chars
  description?: string;      // max 1000 chars
  technologies: string[];    // 0-10 items, each 1-50 chars
  roles: string[];           // 0-5 items, each 1-80 chars
  mediaAssetIds: string[];   // 0-5 UUIDs; must reference confirmed IMAGE assets
  linkUrl?: string;          // HTTPS URL; max 2048 chars
  linkLabel?: string;        // max 40 chars
  featured: boolean;         // max 3 true across all projects
  sortOrder: number;         // 0-based integer; unique within projects array
}
// Array constraint: max 12 items in portfolio.projects
```

### 2.5 ExperienceItem

```typescript
interface ExperienceItem {
  experienceId: string;      // UUID
  company: string;           // 1-100 chars
  title: string;             // 1-100 chars
  startDate: string;         // ISO 8601 YYYY-MM format
  endDate?: string;          // ISO 8601 YYYY-MM format; null = present
  description?: string;      // max 500 chars
  logoAssetId?: string;      // UUID; must reference confirmed IMAGE asset
}
// Array constraint: max 10 items in portfolio.experiences
// Invariant: if endDate is set, endDate >= startDate
```

### 2.6 EducationItem

```typescript
interface EducationItem {
  educationId: string;       // UUID
  institution: string;       // 1-100 chars
  degree?: string;           // max 100 chars
  fieldOfStudy?: string;     // max 100 chars
  startDate?: string;        // ISO 8601 YYYY-MM format
  endDate?: string;          // ISO 8601 YYYY-MM format
  logoAssetId?: string;      // UUID; must reference confirmed IMAGE asset
}
// Array constraint: max 6 items in portfolio.educations
```

### 2.7 ContactSection

```typescript
interface ContactSection {
  email?: string;            // valid email, max 254 chars
  linkedInUrl?: string;      // must match https://linkedin.com/in/* or https://www.linkedin.com/in/*
  githubUrl?: string;        // must match https://github.com/*
  twitterUrl?: string;       // must match https://twitter.com/* or https://x.com/*
  websiteUrl?: string;       // HTTPS URL; max 2048 chars
  showContactForm: boolean;  // default false; governs email inclusion in public snapshot
}
```

### 2.8 PendingGenerationResult

```typescript
interface PendingGenerationResult {
  jobId: string;             // UUID of the completed generation job
  completedAt: string;       // ISO 8601 timestamp
  startingSourceRevision: number; // portfolio.version at dispatch time
  sections: Partial<{
    hero: HeroSection;
    about: AboutSection;
    kpis: KpiItem[];
    projects: ProjectItem[];
    experiences: ExperienceItem[];
    educations: EducationItem[];
    contact: ContactSection;
  }>;
}
```

### 2.9 PublishedSnapshotData

```typescript
interface PublishedSnapshotData {
  title: string;
  handle: string;
  slug: string;
  hero: HeroSection;         // avatarAssetId/backgroundAssetId resolved to CDN URLs
  about: AboutSection;       // resumeAssetId resolved to CDN URL
  kpis: KpiItem[];
  projects: PublishedProjectItem[];
  experiences: ExperienceItem[];
  educations: EducationItem[];
  contact: PublishedContactSection;
  theme: 'SHOWCASE';
}

interface PublishedProjectItem extends Omit<ProjectItem, 'mediaAssetIds'> {
  mediaUrls: string[];       // CDN URLs for confirmed assets in publicAssetIds
}

interface PublishedContactSection {
  // email included ONLY if showContactForm=true
  email?: string;
  linkedInUrl?: string;
  githubUrl?: string;
  twitterUrl?: string;
  websiteUrl?: string;
  showContactForm: boolean;
}
```

---

## 3. Entity Relationship Diagram

```
identity.users
  |
  | 1
  |----< N  portfolio.portfolios
  |            |
  |            | 1
  |            |----< N  portfolio.portfolio_assets
  |            |
  |            | 1
  |            |----< N  portfolio.generated_drafts
  |            |
  |            | 0..1
  |            |-------- portfolio.published_portfolio_views
  |
  | 1
  |----< N  portfolio.portfolio_assets (also FK to user)
```

Cardinality:
- `users` 1 : N `portfolios` (a user may own 0..many portfolios)
- `portfolios` 1 : N `portfolio_assets` (a portfolio has 0..many assets)
- `portfolios` 1 : N `generated_drafts` (a portfolio has 0..many pending drafts)
- `portfolios` 1 : 0..1 `published_portfolio_views` (at most one published view per portfolio)
- `portfolio_assets.user_id` = `portfolios.user_id` (denormalized for direct ownership checks)

---

## 4. Lifecycle State Machines

### 4.1 Portfolio Status

```
                     +-------+
        create ----->| DRAFT |<---------+
                     +-------+          |
                        |               |
                   publish (BR-PP-05)   |
                        |               |
                        v               |
                   +-----------+    edit (stays PUBLISHED,
                   | PUBLISHED |    updates version only)
                   +-----------+
                        |
                  unpublish             re-publish
                        |               (status stays PUBLISHED,
                        v               increments publication_revision)
                  +-------------+
                  | UNPUBLISHED |
                  +-------------+
                        |
                   publish (allowed: re-publish from UNPUBLISHED)
                        |
                        v
                   +-----------+
                   | PUBLISHED |
                   +-----------+
```

Valid transitions:
- DRAFT -> PUBLISHED (first publish)
- PUBLISHED -> UNPUBLISHED (unpublish)
- UNPUBLISHED -> PUBLISHED (re-publish)
- PUBLISHED -> PUBLISHED (re-publish with content update; increments publication_revision)

Invalid transitions (rejected with 409):
- DRAFT -> UNPUBLISHED (must publish first)
- Any state -> DRAFT (DRAFT is initial only)

### 4.2 Generation Status

```
        +------+
        | IDLE |<-----------------------+------------------+
        +------+                        |                  |
           |                            |                  |
     dispatchGeneration          cancel completes     user discards
           |                            |            conflict result
           v                            |                  |
     +------------+                     |                  |
     | GENERATING |-----[cancelled]-----+                  |
     +------------+                                        |
           |                                               |
     [job completes]                                       |
           |                                               |
     +-----+------+                                        |
     |            |                                        |
  [rev match]  [rev mismatch]                              |
     |            |                                        |
     v            v                                        |
+-----------+  +---------------------------+               |
| GENERATED |  | COMPLETED_WITH_CONFLICT   |---------------+
+-----------+  +---------------------------+
     |              |
  [user edits]   [user applies conflict result]
     |              |
     v              v
  +------+      +-----------+
  | IDLE |      | GENERATED |
  +------+      +-----------+
```

Terminal states that reset to IDLE:
- GENERATED: after user edits (next manual save resets to IDLE)
- FAILED: immediately resets to IDLE (user may retry)
- COMPLETED_WITH_CONFLICT: after user applies or discards the pending result

### 4.3 Asset Upload Status

```
     +---initiate upload--->  +---------+
                              | PENDING |
     <--TTL expires (reap)--  +---------+
                                  |
                            confirmUpload
                                  |
                                  v
                            +-----------+
                            | CONFIRMED |
                            +-----------+

     +---------+
     | ORPHANED|  <-- set by cleanup job when asset is unreferenced
     +---------+      for > 24h after confirmation
```

---

## 5. Aggregate Invariants

| ID | Invariant | Enforcement Point |
|---|---|---|
| INV-01 | `theme` is always `'SHOWCASE'`; database CHECK constraint + application validation | DB + domain |
| INV-02 | `slug` unique per `user_id`; UNIQUE constraint | DB |
| INV-03 | `slug` matches `^[a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?$` (1-80 chars, no leading/trailing/consecutive hyphens) | Domain + API |
| INV-04 | `handle` must equal user's current registered handle in identity system | Domain (verified at create; synced on handle-change event) |
| INV-05 | `version` monotonically increases; every mutation increments by exactly 1 | Domain CAS |
| INV-06 | `publication_revision` monotonically increases; increments only on successful publish | Domain |
| INV-07 | `generation_job_id` is non-null if and only if `generation_status = 'GENERATING'` | Domain |
| INV-08 | `pending_generation_result` is non-null if and only if `generation_status = 'COMPLETED_WITH_CONFLICT'` | Domain |
| INV-09 | At most 3 projects may have `featured = true` | Domain (checked before persistence) |
| INV-10 | All asset references in section JSONB must point to `CONFIRMED` assets owned by this portfolio | Domain (validated on section update) |
| INV-11 | `kpis` array length <= 6 | Domain |
| INV-12 | `projects` array length <= 12 | Domain |
| INV-13 | `experiences` array length <= 10 | Domain |
| INV-14 | `educations` array length <= 6 | Domain |
| INV-15 | `published_portfolio_views` row exists only when `status = 'PUBLISHED'` and `visibility IN ('PUBLIC','UNLISTED')` | Domain (publish/unpublish logic) |
| INV-16 | Asset `file_size_bytes` for IMAGE kind <= 10 MB (10485760); for PDF kind <= 20 MB (20971520) | DB CHECK + API |
| INV-17 | `experience.endDate >= experience.startDate` when both are present | Domain |
| INV-18 | `portfolio_assets.cdn_url` is computed from s3_key + CloudFront domain; never user-supplied | Domain (set at creation/confirm only) |
| INV-19 | A user cannot have more than 20 portfolios (soft limit; enforced at application layer) | Domain |
| INV-20 | `generated_drafts.expires_at` is always `created_at + 1 hour` | Domain |

---

## 6. Index Strategy Notes

| Index | Purpose | Access Pattern |
|---|---|---|
| `idx_portfolios_user_updated` | Dashboard listing, most-recent-first | `SELECT ... WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20` |
| `idx_portfolios_handle_slug` (partial) | Public URL resolution for published only | `SELECT ... WHERE handle = ? AND slug = ? AND status = 'PUBLISHED'` |
| `idx_portfolios_generation_active` (partial) | Orphan detection and monitoring | Periodic cleanup of stuck GENERATING states |
| `idx_assets_portfolio` | Asset gallery for portfolio editor | `SELECT ... WHERE portfolio_id = ? ORDER BY uploaded_at DESC` |
| `idx_assets_pending_stale` (partial) | Cleanup job for abandoned uploads | `DELETE ... WHERE upload_status = 'PENDING' AND uploaded_at < now() - interval '1 hour'` |
| `idx_drafts_expires` (partial) | TTL reaper for expired drafts | `DELETE ... WHERE expires_at < now()` |
| `idx_drafts_portfolio_section` | Dedup check before creating new draft | `SELECT ... WHERE portfolio_id = ? AND section_type = ? ORDER BY created_at DESC LIMIT 1` |
| `pk_published_views` on `query_key` | Public read path, single-row lookup | `SELECT snapshot_data FROM ... WHERE query_key = ?` |

All partial indexes use `WHERE` clauses to minimize index size and write amplification for the common case (most portfolios are in DRAFT; most assets are CONFIRMED).

---

## Review

**Verdict**: READY -- Opus 4.6 max quality pass
