#!/usr/bin/env bash
# Migration Rehearsal: Verify Schema — compare actual DB schema against expected
# Usage: bash scripts/migration/verify-schema.sh [DATABASE_URL]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DATA_CONTRACTS="$WORKSPACE_ROOT/packages/data-contracts"
MIGRATION_DIR="$DATA_CONTRACTS/src/migrations"

# Database configuration
PG_HOST="${PG_HOST:-localhost}"
PG_PORT="${PG_PORT:-5432}"
PG_USER="${PG_USER:-debut}"
PG_PASSWORD="${PG_PASSWORD:-debut_local}"
PG_DB="${PG_DB:-debut}"

export PGPASSWORD="$PG_PASSWORD"

# Two temp DBs: one from migrations (expected), one is the actual
EXPECTED_DB="debut_schema_expected_$(date +%s)"
ACTUAL_DB="${1:-$PG_DB}"

cleanup() {
  echo ""
  echo "[cleanup] Dropping expected schema database..."
  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS \"$EXPECTED_DB\";" 2>/dev/null || true
}
trap cleanup EXIT

echo "=== Schema Verification ==="
echo "Expected: built from migration files"
echo "Actual: $ACTUAL_DB"
echo ""

# 1. Build expected schema from migrations
echo "[1/4] Building expected schema from migrations..."
psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
  -c "CREATE DATABASE \"$EXPECTED_DB\";" || {
  echo "ERROR: Cannot create expected schema database."
  exit 1
}

for SQL_FILE in $(ls "$MIGRATION_DIR"/*.sql 2>/dev/null | sort); do
  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$EXPECTED_DB" \
    -f "$SQL_FILE" -v ON_ERROR_STOP=1 || {
    echo "  ERROR: Migration failed at $(basename "$SQL_FILE")"
    exit 1
  }
done
echo "  Expected schema built."

# 2. Dump both schemas
echo ""
echo "[2/4] Dumping schemas..."
EXPECTED_DUMP="/tmp/${EXPECTED_DB}_schema.sql"
ACTUAL_DUMP="/tmp/${ACTUAL_DB}_schema_$(date +%s).sql"

pg_dump -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$EXPECTED_DB" \
  --schema-only --no-owner --no-privileges --no-comments \
  | grep -v "^--" | grep -v "^$" | sort > "$EXPECTED_DUMP"

pg_dump -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$ACTUAL_DB" \
  --schema-only --no-owner --no-privileges --no-comments \
  | grep -v "^--" | grep -v "^$" | sort > "$ACTUAL_DUMP" 2>/dev/null || {
  echo "  ERROR: Cannot connect to actual database '$ACTUAL_DB'."
  echo "  Ensure PostgreSQL is running and the database exists."
  exit 1
}

# 3. Compare schemas
echo ""
echo "[3/4] Comparing schemas..."

DIFF_OUTPUT=$(diff "$EXPECTED_DUMP" "$ACTUAL_DUMP" 2>/dev/null || true)

if [ -z "$DIFF_OUTPUT" ]; then
  echo "  Schemas are identical."
else
  echo "  Differences found:"
  echo "$DIFF_OUTPUT" | head -50
  if [ $(echo "$DIFF_OUTPUT" | wc -l) -gt 50 ]; then
    echo "  ... (truncated, full diff in files below)"
  fi
fi

# 4. Table-level comparison
echo ""
echo "[4/4] Table-level comparison..."

EXPECTED_TABLES=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$EXPECTED_DB" \
  -tc "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name" 2>/dev/null | tr -d ' ' | grep -v "^$")

ACTUAL_TABLES=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$ACTUAL_DB" \
  -tc "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name" 2>/dev/null | tr -d ' ' | grep -v "^$")

# Tables in expected but not actual
MISSING_IN_ACTUAL=$(comm -23 <(echo "$EXPECTED_TABLES") <(echo "$ACTUAL_TABLES") 2>/dev/null || true)
# Tables in actual but not expected
EXTRA_IN_ACTUAL=$(comm -13 <(echo "$EXPECTED_TABLES") <(echo "$ACTUAL_TABLES") 2>/dev/null || true)

if [ -n "$MISSING_IN_ACTUAL" ]; then
  echo "  MISSING in actual (need migration):"
  echo "$MISSING_IN_ACTUAL" | sed 's/^/    - /'
fi

if [ -n "$EXTRA_IN_ACTUAL" ]; then
  echo "  EXTRA in actual (not in migrations):"
  echo "$EXTRA_IN_ACTUAL" | sed 's/^/    - /'
fi

if [ -z "$MISSING_IN_ACTUAL" ] && [ -z "$EXTRA_IN_ACTUAL" ]; then
  echo "  All tables match."
fi

echo ""
echo "=== Artifacts ==="
echo "  Expected schema: $EXPECTED_DUMP"
echo "  Actual schema: $ACTUAL_DUMP"

if [ -n "$DIFF_OUTPUT" ] || [ -n "$MISSING_IN_ACTUAL" ]; then
  echo ""
  echo "FAIL: Schema drift detected. Review differences above."
  exit 1
fi

echo ""
echo "PASS: Actual schema matches migration-defined expected schema."
exit 0
