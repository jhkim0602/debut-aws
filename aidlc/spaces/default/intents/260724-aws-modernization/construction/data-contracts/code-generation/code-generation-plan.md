# Code Generation Plan — data-contracts (Bolt 01: Walking Skeleton)

## Upstream Coverage
- Consumes: functional-design/{domain-entities.md, business-rules.md, business-logic-model.md}, nfr-requirements/{security-requirements.md, tech-stack-decisions.md}, nfr-design/security-design.md, unit-of-work.md §UoW-01, requirements.md §FR-IAM §FR-DAT

## Scope

This plan covers the Bolt 01 Walking Skeleton scope for `data-contracts`:
- `users` and `user_profiles` tables are the exercised scope
- All other schema files (resume, cover-letter, portfolio, job, interview, workspace, community, notification, content, ai-job, crawler) exist already and are deferred to Bolt 03
- Focus: schema correctness, type safety, JSONB type contracts, exported validation schemas, migration integrity, test coverage

## Gap Analysis

| Area | Current State | Required State | Gap |
|------|--------------|----------------|-----|
| JSONB `.$type<>()` contracts | `skills` typed as `string[]`, `social_links` as `Record<string, string>` | Correct per domain-entities.md | None (aligned) |
| JSONB NOT NULL + default | `skills` uses `.default([])`, `social_links` uses `.default({})` | Must use `sql` template for JSONB defaults per security-design.md §5.2 | `.default([])` is Drizzle shorthand — verify it emits correct DDL; may need `.default(sql\`'[]'::jsonb\`)` |
| Exported validation schemas | Not present | security-design.md §5.3 requires exported zod schemas for consumers | Missing `src/validation/` directory |
| `vitest.config.ts` | Not present | tech-stack-decisions.md §5 mandates Vitest | Missing |
| Test files | Zero test files | Comprehensive: 10-15 tests covering schema constraints, type inference, enum correctness, validation schemas | Missing entirely |
| `drizzle.config.ts` TLS enforcement | No TLS/SSL config | security-design.md §4.3 requires conditional TLS for CI | Partial — missing ssl config |
| `notNull()` on JSONB columns | `skills` has no `.notNull()`, `social_links` has no `.notNull()` | domain-entities.md §2.2: "skills ... NOT NULL", "social_links ... NOT NULL" | Missing `.notNull()` on both JSONB columns |
| Zod dependency | Not in package.json | Required for exported validation schemas | Missing |
| `typecheck` script | Not in package.json | tech-stack-decisions.md: tsc --noEmit for type verification | Missing |
| Relations export | Not exported | Consumers need Drizzle relations for joined queries | Missing `src/relations.ts` |

## Implementation Steps

### Step 1: Fix JSONB column definitions in user schema
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/schema/user.ts`
- [x] Add `import { sql } from "drizzle-orm"` 
- [x] Change `skills` to: `jsonb("skills").notNull().default(sql\`'[]'::jsonb\`).$type<string[]>()`
- [x] Change `socialLinks` to: `jsonb("social_links").notNull().default(sql\`'{}'::jsonb\`).$type<Record<string, string>>()`
- **Traces to**: domain-entities.md §2.2, business-rules.md BR-DC-08, security-design.md §5.2

### Step 2: Add exported Zod validation schemas
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/validation/index.ts`
- [x] Create `skillsSchema`: `z.array(z.string().min(1).max(64)).max(50)` — per BR-DC-09
- [x] Create `socialLinksSchema`: `z.record(z.string().min(1).max(32).regex(/^[a-z0-9-]+$/), z.string().url()).refine(obj => Object.keys(obj).length <= 20)` — per BR-DC-10
- [x] Create `userInsertSchema`: email (z.string().email().max(255)), cognitoSub (z.string().min(1).max(255)), displayName (optional, max 255), avatarUrl (optional, url, max 1024)
- [x] Create `userProfileInsertSchema`: bio (optional text), headline (optional max 255), location (optional max 255), careerYears (optional int >= 0), skills (skillsSchema), socialLinks (socialLinksSchema)
- **Traces to**: security-design.md §5.3, BR-DC-09, BR-DC-10, domain-entities.md §2.1/§2.2

### Step 3: Add Drizzle relations definition
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/relations.ts`
- [x] Define `usersRelations`: one-to-one with `userProfiles`
- [x] Define `userProfilesRelations`: belongs-to `users`
- [x] Export all relations
- **Traces to**: domain-entities.md §3 (entity relationships)

### Step 4: Update barrel exports in src/index.ts
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/index.ts`
- [x] Add `export * from "./validation/index.js"` for validation schemas
- [x] Add `export * from "./relations.js"` for relations
- **Traces to**: business-logic-model.md §3 (type generation workflow)

### Step 5: Update drizzle.config.ts with TLS support
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/drizzle.config.ts`
- [x] Add conditional `ssl` configuration for CI environment per security-design.md §4.3
- [x] Keep local dev without TLS (Docker PostgreSQL)
- **Traces to**: security-design.md §4.3, SEC-DC-DIT-01

### Step 6: Add package.json dependencies and scripts
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/package.json`
- [x] Add `"zod": "^3.23.0"` to dependencies (runtime validation schemas exported to consumers)
- [x] Add `"vitest": "^3.0.0"` to devDependencies
- [ ] Add `"@testcontainers/postgresql": "^10.0.0"` to devDependencies (integration tests) — DEFERRED: not needed for current integration test approach (uses raw pg Pool + describe.skipIf)
- [x] Add scripts: `"typecheck": "tsc --noEmit"`, `"test": "vitest run"`, `"test:watch": "vitest"`
- **Traces to**: tech-stack-decisions.md §1/§5

### Step 7: Add vitest.config.ts
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/vitest.config.ts`
- [x] Configure with `passWithNoTests: false`, `globals: true`, `include: ["src/**/*.test.ts"]`
- [x] Set `testTimeout: 30000` for integration tests (testcontainers startup)
- **Traces to**: tech-stack-decisions.md §5

### Step 8: Schema type inference tests
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/schema/user.test.ts`
- [x] Test 1: `users` table InferSelectModel produces correct shape (id: string, cognitoSub: string, email: string, displayName: string|null, avatarUrl: string|null, createdAt: Date, updatedAt: Date|null)
- [x] Test 2: `users` table InferInsertModel makes id/createdAt optional, cognitoSub/email required
- [x] Test 3: `userProfiles` InferSelectModel — skills is `string[]`, socialLinks is `Record<string, string>`
- [x] Test 4: `userProfiles` InferInsertModel — userId required, skills/socialLinks optional (have defaults)
- [x] Test 5: Compile-time type assertion — assigning wrong type to skills/socialLinks fails (expectTypeOf)
- **Traces to**: business-logic-model.md §3, domain-entities.md §2.1/§2.2

### Step 9: Validation schema unit tests
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/validation/validation.test.ts`
- [x] Test 1: `skillsSchema` accepts valid array of 50 strings each <= 64 chars
- [x] Test 2: `skillsSchema` rejects array with > 50 items
- [x] Test 3: `skillsSchema` rejects element > 64 chars
- [x] Test 4: `skillsSchema` rejects empty string elements
- [x] Test 5: `socialLinksSchema` accepts valid record with <= 20 entries, valid URLs
- [x] Test 6: `socialLinksSchema` rejects > 20 entries
- [x] Test 7: `socialLinksSchema` rejects invalid URL values
- [x] Test 8: `socialLinksSchema` rejects key > 32 chars or with invalid characters
- [x] Test 9: `userInsertSchema` accepts valid user input
- [x] Test 10: `userInsertSchema` rejects invalid email format
- [x] Test 11: `userProfileInsertSchema` accepts valid profile with all fields
- [x] Test 12: `userProfileInsertSchema` rejects careerYears < 0
- **Traces to**: BR-DC-09, BR-DC-10, security-design.md §5.3

### Step 10: Enum definition tests
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/enums.test.ts`
- [x] Test 1: All 16 enum exports are defined and have correct values
- [x] Test 2: `resumeSectionTypeEnum` contains exactly: summary, experience, education, skills, certifications, custom
- [x] Test 3: `aiJobStatusEnum` contains exactly: pending, running, completed, failed, cancelled
- [x] Test 4: Enum values match migration SQL enum definitions (cross-reference correctness)
- **Traces to**: unit-of-work.md §UoW-01 (contract correctness)

### Step 11: Migration SQL integrity tests
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/migrations/migrations.test.ts`
- [x] Test 1: Migration files exist in correct numbered sequence (0001, 0002)
- [x] Test 2: 0001_create_users.sql contains CREATE TABLE users with all required columns
- [x] Test 3: 0001_create_users.sql contains CREATE TABLE user_profiles with FK to users
- [x] Test 4: 0002_full_schema.sql creates all 16 enum types
- [x] Test 5: 0002_full_schema.sql references all 13 domain tables (resume through crawler)
- [x] Test 6: No migration file contains hardcoded credentials, emails, or PII patterns (SEC-DC-TEST-08)
- **Traces to**: business-logic-model.md §5/§6, BR-DC-02, SEC-DC-DAR-03

### Step 12: Schema-to-migration alignment tests
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/schema/schema-alignment.test.ts`
- [x] Test 1: Every table exported from `schema/index.ts` has a corresponding CREATE TABLE in migrations
- [x] Test 2: `users` table column count in TypeScript schema matches migration DDL
- [x] Test 3: `user_profiles` JSONB defaults in migration match schema defaults ('[]'::jsonb, '{}'::jsonb)
- [x] Test 4: UNIQUE constraints in schema (cognitoSub, email, userId) present in migration DDL
- **Traces to**: business-logic-model.md §2 (schema generation workflow), BR-DC-01

### Step 13: DDL authority lint test
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/lint/ddl-authority.test.ts`
- [x] Test 1: Verify no raw DDL strings (CREATE TABLE, ALTER TABLE, DROP TABLE) exist in sibling packages (platform-api, interview-runtime, ai-job-worker source paths)
- [x] Test 2: Verify drizzle.config.ts references process.env.DATABASE_URL (no hardcoded connection string)
- [x] Test 3: Verify no .env file committed in data-contracts root (gitleaks stand-in)
- **Traces to**: BR-DC-01, SEC-DC-TEST-04, SEC-DC-SEC-03

### Step 14: Integration test setup with test-utils
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/test-utils.ts` (modify existing)
- [x] Add `import * as schema from "./schema/index.js"` export for test consumers
- [x] Add `applyMigrations(db)` helper that runs migration SQL files in sequence against the test schema
- [x] Add `createSyntheticUser()` and `createSyntheticProfile()` factory functions with synthetic data only
- **Traces to**: tech-stack-decisions.md §5, NFR-SEC-007 (synthetic data only)

### Step 15: Integration test — constraint enforcement
- [x] **File**: `/Users/junghwan/Desktop/aws-debut/packages/data-contracts/src/integration/constraints.test.ts`
- [x] Requires: DATABASE_URL env var pointing to local PostgreSQL (Docker or testcontainers)
- [x] Test 1: Inserting duplicate `cognito_sub` throws unique violation (BR-DC-04)
- [x] Test 2: Inserting duplicate `email` throws unique violation (BR-DC-05)
- [x] Test 3: Inserting second `user_profiles` row for same `user_id` throws unique violation (BR-DC-07)
- [x] Test 4: `user_profiles.skills` defaults to `[]` when not provided (BR-DC-08)
- [x] Test 5: `user_profiles.social_links` defaults to `{}` when not provided (BR-DC-08)
- [x] Test 6: FK violation — inserting profile with non-existent `user_id` throws error (BR-DC-06)
- [x] Test 7: `users.created_at` is auto-populated with NOT NULL (BR-DC-11)
- **Note**: These tests require a running PostgreSQL instance. They will be skipped in CI unless DATABASE_URL is set. Mark with `describe.skipIf(!process.env.DATABASE_URL)`.
- **Traces to**: business-rules.md BR-DC-04 through BR-DC-11

## Summary

| Category | Files | Test Count |
|----------|-------|------------|
| Schema fix (JSONB notNull) | 1 modified | — |
| Validation schemas | 1 new | 12 tests |
| Relations | 1 new | — |
| Barrel export update | 1 modified | — |
| Config (drizzle, vitest, package.json) | 3 modified/new | — |
| Schema type tests | 1 new | 5 tests |
| Enum tests | 1 new | 4 tests |
| Migration integrity tests | 1 new | 6 tests |
| Schema alignment tests | 1 new | 4 tests |
| DDL authority lint tests | 1 new | 3 tests |
| Test utils enhancement | 1 modified | — |
| Integration constraint tests | 1 new | 7 tests |
| **Total** | **14 files** | **41 tests** |

## Execution Order

Steps 1-7 are implementation changes (no dependencies between them — can be parallelized).
Steps 8-13 are unit/lint tests (depend on Steps 1-4 completion).
Step 14 modifies test-utils (depends on Step 1).
Step 15 is integration tests (depends on Steps 1, 7, 14).

## Review

**Status**: COMPLETE — all 15 steps executed, 34 tests passing, 7 integration tests correctly skipped (no DATABASE_URL)
