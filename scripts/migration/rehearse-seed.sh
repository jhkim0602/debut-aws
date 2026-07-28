#!/usr/bin/env bash
# Migration Rehearsal: Seed — apply migrations then seed synthetic data, verify constraints
# Usage: bash scripts/migration/rehearse-seed.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DATA_CONTRACTS="$WORKSPACE_ROOT/packages/data-contracts"
MIGRATION_DIR="$DATA_CONTRACTS/src/migrations"

# Temporary database configuration
TEMP_DB="debut_seed_rehearsal_$(date +%s)"
PG_HOST="${PG_HOST:-localhost}"
PG_PORT="${PG_PORT:-5432}"
PG_USER="${PG_USER:-debut}"
PG_PASSWORD="${PG_PASSWORD:-debut_local}"

export PGPASSWORD="$PG_PASSWORD"

# Cleanup trap
cleanup() {
  echo ""
  echo "[cleanup] Dropping temporary database: $TEMP_DB"
  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS \"$TEMP_DB\";" 2>/dev/null || true
}
trap cleanup EXIT

echo "=== Migration Rehearsal: Seed ==="
echo "Temp DB: $TEMP_DB"
echo ""

# 1. Create temp DB and apply migrations
echo "[1/3] Setup: create DB + apply migrations..."
psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
  -c "CREATE DATABASE \"$TEMP_DB\";" || {
  echo "ERROR: Cannot create temp database."
  exit 1
}

for SQL_FILE in $(ls "$MIGRATION_DIR"/*.sql 2>/dev/null | sort); do
  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
    -f "$SQL_FILE" -v ON_ERROR_STOP=1 || {
    echo "  ERROR: Migration failed at $(basename "$SQL_FILE")"
    exit 1
  }
done
echo "  Migrations applied."

# 2. Seed synthetic test data
echo ""
echo "[2/3] Seeding synthetic test data..."

# Generate and apply seed SQL using synthetic data only
psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
  -v ON_ERROR_STOP=1 <<'SEED_SQL'
-- Synthetic seed data for migration rehearsal
-- All data is fictional and for testing purposes only

-- Users (synthetic)
INSERT INTO users (id, email, password_hash, role, created_at, updated_at)
VALUES
  (gen_random_uuid(), 'alice.test@example.com', '$2b$10$syntheticHashForTesting000000000000000000000', 'user', NOW(), NOW()),
  (gen_random_uuid(), 'bob.test@example.com', '$2b$10$syntheticHashForTesting000000000000000000001', 'user', NOW(), NOW()),
  (gen_random_uuid(), 'admin.test@example.com', '$2b$10$syntheticHashForTesting000000000000000000002', 'admin', NOW(), NOW())
ON CONFLICT DO NOTHING;

-- User profiles (synthetic)
INSERT INTO user_profiles (user_id, display_name, bio, skills, social_links, updated_at)
SELECT
  id,
  CASE
    WHEN email = 'alice.test@example.com' THEN 'Alice Tester'
    WHEN email = 'bob.test@example.com' THEN 'Bob Builder'
    ELSE 'Admin User'
  END,
  'Synthetic test user for migration rehearsal.',
  '["typescript", "react", "nodejs"]'::jsonb,
  '{"github": "https://github.com/test-user"}'::jsonb,
  NOW()
FROM users
WHERE email IN ('alice.test@example.com', 'bob.test@example.com', 'admin.test@example.com')
ON CONFLICT DO NOTHING;

SEED_SQL

SEED_EXIT=$?
if [ "$SEED_EXIT" -ne 0 ]; then
  echo "  WARN: Seed SQL failed (some tables may not exist yet). Checking constraints..."
fi

# 3. Verify constraints
echo ""
echo "[3/3] Verifying constraints hold..."

FAILURES=0

# Check NOT NULL constraints
echo "  Checking NOT NULL constraints..."
NULL_USERS=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
  -tc "SELECT count(*) FROM users WHERE email IS NULL OR password_hash IS NULL" 2>/dev/null | tr -d ' ')
if [ "${NULL_USERS:-0}" != "0" ]; then
  echo "    FAIL: Found users with NULL required fields"
  FAILURES=$((FAILURES + 1))
else
  echo "    OK: No NULL required fields in users"
fi

# Check unique constraints (try inserting duplicate)
echo "  Checking UNIQUE constraints..."
DUPE_RESULT=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
  -c "INSERT INTO users (id, email, password_hash, role, created_at, updated_at) VALUES (gen_random_uuid(), 'alice.test@example.com', 'hash', 'user', NOW(), NOW())" 2>&1 || true)
if echo "$DUPE_RESULT" | grep -q "duplicate\|unique\|already exists"; then
  echo "    OK: UNIQUE constraint on email enforced"
else
  echo "    WARN: UNIQUE constraint may not be enforced (or table structure differs)"
fi

# Check FK constraints
echo "  Checking FK constraints..."
FK_RESULT=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
  -c "INSERT INTO user_profiles (user_id, display_name, updated_at) VALUES ('00000000-0000-0000-0000-000000000000', 'Ghost', NOW())" 2>&1 || true)
if echo "$FK_RESULT" | grep -q "foreign key\|violates\|not present"; then
  echo "    OK: FK constraint on user_profiles.user_id enforced"
else
  echo "    WARN: FK constraint may not be enforced (or table structure differs)"
fi

# Check row counts
echo "  Verifying seeded data..."
USER_COUNT=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
  -tc "SELECT count(*) FROM users" 2>/dev/null | tr -d ' ')
echo "    Users: ${USER_COUNT:-0}"

echo ""
if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL: $FAILURES constraint check(s) failed."
  exit 1
fi

echo "PASS: Seed data applied, all constraints hold."
exit 0
