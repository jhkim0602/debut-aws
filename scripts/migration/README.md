# Migration Rehearsal Runbook

Scripts for validating database migrations before production deployment.

## Prerequisites

- PostgreSQL 16+ accessible (local Docker or remote)
- `psql` and `pg_dump` CLI tools installed
- Environment variables (or defaults apply):
  - `PG_HOST` (default: `localhost`)
  - `PG_PORT` (default: `5432`)
  - `PG_USER` (default: `debut`)
  - `PG_PASSWORD` (default: `debut_local`)

## Scripts

### 1. Forward Migration (`rehearse-forward.sh`)

Applies all migrations to a fresh temporary database and verifies expected tables exist.

```bash
bash scripts/migration/rehearse-forward.sh
```

### 2. Rollback Rehearsal (`rehearse-rollback.sh`)

Applies all migrations, drops everything, then re-applies to prove migrations are re-entrant.

```bash
bash scripts/migration/rehearse-rollback.sh
```

### 3. Seed Verification (`rehearse-seed.sh`)

Applies migrations then seeds synthetic test data. Verifies NOT NULL, UNIQUE, and FK constraints.

```bash
bash scripts/migration/rehearse-seed.sh
```

### 4. Schema Verification (`verify-schema.sh`)

Compares the actual database schema against what the migration files produce.
Detects schema drift (manual DDL changes not captured in migrations).

```bash
# Compare against default dev DB
bash scripts/migration/verify-schema.sh

# Compare against a specific database
PG_DB=debut_staging bash scripts/migration/verify-schema.sh
```

## Pre-Deployment Checklist

1. Run `rehearse-forward.sh` -- confirms migrations apply cleanly
2. Run `rehearse-rollback.sh` -- confirms nuclear rollback + re-apply works
3. Run `rehearse-seed.sh` -- confirms constraints are enforced with data
4. Run `verify-schema.sh` -- confirms no schema drift in target environment

All scripts exit 0 on success, non-zero on failure. Safe for CI integration.

## Safety

- All scripts create temporary databases (never modify the dev DB)
- Cleanup runs via `trap EXIT` even on failure
- All seeded data is synthetic (no real user data)
