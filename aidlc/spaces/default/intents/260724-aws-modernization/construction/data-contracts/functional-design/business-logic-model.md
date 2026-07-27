# Business Logic Model — data-contracts (Bolt 01: Walking Skeleton)

## Upstream Coverage
- Consumes: unit-of-work.md §UoW-01, requirements.md §FR-DAT, components.md §U7, component-methods.md §schema-authority, services.md §data-contracts

## 1. Overview

`data-contracts` is a `spec` kind unit — it has no runtime application logic. Its "business logic" is the toolchain workflows and invariant enforcement mechanisms that govern the schema authority contract. This document describes those workflows.

## 2. Schema Generation Workflow

```
Developer modifies src/schema/*.ts
  → drizzle-kit generate
    → compares current schema snapshot against DB
    → emits numbered SQL migration in src/migrations/NNNN_<description>.sql
      → CI validates: migration file must exist for any schema change
      → CI validates: no raw DDL in application packages
  → Review migration SQL manually
  → drizzle-kit migrate (applied by deployment pipeline, not application)
```

## 3. Type Generation Workflow

```
src/schema/*.ts (Drizzle table definitions)
  → tsc (TypeScript compilation)
    → generates src/index.ts re-exports
    → consumers import: import { users, userProfiles } from '@aws-debut/data-contracts'
      → Drizzle InferSelectModel<typeof users> = typed row
      → Drizzle InferInsertModel<typeof users> = typed insert
```

## 4. Drift Check Workflow (Bolt 03 scope)

For Bolt 01 Walking Skeleton, drift check is manual. Full CLI ships in Bolt 03.

```
Manual check procedure:
  1. introspect DB: drizzle-kit introspect → current DB schema
  2. compare against src/schema/*.ts via drizzle-kit generate --dry-run
  3. if diff → schema drift detected → block integration sprint until resolved
```

## 5. Migration Application Sequence

```
Deployment pipeline:
  1. DATABASE_URL env var injected from Secrets Manager
  2. drizzle-kit migrate executes pending numbered migrations in sequence
  3. Each migration is atomic (transaction) — all or nothing
  4. On failure: deployment halted, rollback triggered at orchestration level
  5. Migration history tracked in drizzle's __drizzle_migrations table
```

## 6. Walking Skeleton Bootstrap Sequence

```
Bolt 01 minimal bootstrap:
  1. 0001_create_users.sql → CREATE TABLE users (id, cognito_sub, email, display_name, avatar_url, created_at, updated_at)
  2. 0001_create_users.sql → CREATE TABLE user_profiles (id, user_id FK, bio, headline, location, career_years, skills jsonb default '[]', social_links jsonb default '{}', created_at, updated_at)
  3. CREATE UNIQUE INDEX users_cognito_sub_idx ON users(cognito_sub)
  4. CREATE UNIQUE INDEX users_email_idx ON users(email)
  5. CREATE UNIQUE INDEX user_profiles_user_id_idx ON user_profiles(user_id)
```

## 7. Contract Versioning

- Package version in package.json is the contract version
- Breaking changes (column removal, type narrowing, NOT NULL addition on existing column) require a major version bump
- Additive changes (new nullable column, new table) are minor version bumps
- Consumer packages declare exact version: "@aws-debut/data-contracts": "0.1.0" (not "^0.1.0")

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY — data-contracts spec unit; business logic model documents toolchain workflows and migration sequencing
