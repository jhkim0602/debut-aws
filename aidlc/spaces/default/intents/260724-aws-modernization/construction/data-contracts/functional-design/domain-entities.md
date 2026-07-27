# Domain Entities — data-contracts (Bolt 01: Walking Skeleton Minimal)

## Upstream Coverage
- Consumes: unit-of-work.md §UoW-01, requirements.md §FR-IAM, components.md §U7, component-methods.md §schema-authority, services.md §data-contracts

## 1. Purpose

`data-contracts` is the single DDL authority for the entire system. For Bolt 01 (Walking Skeleton), only the minimal schema supporting authentication identity mapping and user profile is included. All other domain schemas are deferred to Bolt 03 (full schema).

## 2. Core Entities (Walking Skeleton Scope)

### 2.1 `users` table

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, defaultRandom() | Internal identity |
| cognito_sub | varchar(255) | UNIQUE, NOT NULL | Cognito Identity Provider subject claim |
| email | varchar(255) | UNIQUE, NOT NULL | From Cognito ID token `email` claim |
| display_name | varchar(255) | nullable | User-chosen display name |
| avatar_url | varchar(1024) | nullable | Profile image URL (S3+CloudFront or null) |
| created_at | timestamptz | NOT NULL, defaultNow() | Row creation time |
| updated_at | timestamptz | nullable | Last update time |

**Identity contract**: `cognito_sub` is the external identity anchor. `id` is the internal PK used across all foreign-key references. The mapping `cognito_sub → id` is resolved at first login (upsert) by `platform-core`'s `AuthAdapter`.

**Lifecycle states**: ACTIVE (default). No soft-delete in Bolt 01 scope.

### 2.2 `user_profiles` table

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, defaultRandom() | Profile row identity |
| user_id | uuid | FK → users.id, UNIQUE, NOT NULL | 1:1 to users |
| bio | text | nullable | Free-form biography |
| headline | varchar(255) | nullable | Current role / tagline |
| location | varchar(255) | nullable | City or region |
| career_years | integer | nullable | Years of experience |
| skills | jsonb | NOT NULL, default '[]' | string[] — list of skill tags |
| social_links | jsonb | NOT NULL, default '{}' | Record<string,string> — handle to URL |
| created_at | timestamptz | NOT NULL, defaultNow() | Row creation time |
| updated_at | timestamptz | nullable | Last update time |

**Invariants**:
- Exactly one profile row per user (`UNIQUE(user_id)`).
- `skills` is always a JSON array (never null); validated at API boundary.
- `social_links` is always a JSON object (never null); validated at API boundary.

**JSONB type contracts** (enforced via Drizzle's `.$type<T>()` generics and API input validation):
- `skills`: `string[]` — each element ≤ 64 chars, max 50 items.
- `social_links`: `Record<string, string>` — key is platform slug (e.g. `github`), value is URL string; max 20 entries.

## 3. Entity Relationship Diagram

```
users (1) ──── (1) user_profiles
  id ──── user_id (FK, UNIQUE)
```

Textual description: each `users` row has zero or one `user_profiles` row. The profile is created lazily on first profile update; a user can exist without a profile row.

## 4. Walking Skeleton Boundary

The following entity files exist in the package but are **outside Bolt 01 scope**:
- `resume.ts`, `cover-letter.ts`, `portfolio.ts`, `job.ts`, `interview.ts`
- `workspace.ts`, `community.ts`, `notification.ts`, `content.ts`, `ai-job.ts`, `crawler.ts`

These tables exist in the codebase but are not part of the walking skeleton migration and are not exercised by Bolt 01's E2E smoke path. They will be validated, completed, and migration-tested in Bolt 03.

## 5. Migration Contract

- All DDL changes go through `drizzle-kit generate` → numbered SQL migration files under `src/migrations/`.
- Runtime DDL execution is forbidden; application code must never issue `CREATE TABLE` or `ALTER TABLE` directly.
- Migration sequence is ordered by file prefix (0001, 0002, …). No out-of-order migration.
- Rollback SQL is co-located with each migration (down script).

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY (gate: false — per-unit iteration, no gate required at this step)
