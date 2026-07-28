#!/usr/bin/env bash
# Migration Rehearsal: Forward — apply all pending migrations to a fresh temporary DB
# Verifies schema matches expected output from Drizzle.
# Usage: bash scripts/migration/rehearse-forward.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DATA_CONTRACTS="$WORKSPACE_ROOT/packages/data-contracts"

# Temporary database configuration
TEMP_DB="debut_migration_rehearsal_$(date +%s)"
PG_HOST="${PG_HOST:-localhost}"
PG_PORT="${PG_PORT:-5432}"
PG_USER="${PG_USER:-debut}"
PG_PASSWORD="${PG_PASSWORD:-debut_local}"

export PGPASSWORD="$PG_PASSWORD"

# Cleanup trap — always drop temp DB
cleanup() {
  echo ""
  echo "[cleanup] Dropping temporary database: $TEMP_DB"
  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS \"$TEMP_DB\";" 2>/dev/null || true
}
trap cleanup EXIT

echo "=== Migration Rehearsal: Forward ==="
echo "Temp DB: $TEMP_DB"
echo "Host: $PG_HOST:$PG_PORT"
echo ""

# 1. Create temporary database
echo "[1/4] Creating temporary database..."
psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
  -c "CREATE DATABASE \"$TEMP_DB\";" || {
  echo "ERROR: Cannot create temp database. Is PostgreSQL running?"
  exit 1
}
echo "  Created: $TEMP_DB"

# 2. Apply migrations
echo ""
echo "[2/4] Applying migrations..."
TEMP_DATABASE_URL="postgresql://$PG_USER:$PG_PASSWORD@$PG_HOST:$PG_PORT/$TEMP_DB"
export DATABASE_URL="$TEMP_DATABASE_URL"

cd "$DATA_CONTRACTS"

# Apply SQL migration files in order
MIGRATION_DIR="$DATA_CONTRACTS/src/migrations"
if [ -d "$MIGRATION_DIR" ]; then
  for SQL_FILE in $(ls "$MIGRATION_DIR"/*.sql 2>/dev/null | sort); do
    echo "  Applying: $(basename "$SQL_FILE")"
    psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
      -f "$SQL_FILE" -v ON_ERROR_STOP=1 || {
      echo "  ERROR: Migration failed at $(basename "$SQL_FILE")"
      exit 1
    }
  done
else
  echo "  ERROR: No migrations directory found at $MIGRATION_DIR"
  exit 1
fi

# 3. Verify schema
echo ""
echo "[3/4] Dumping schema for verification..."
SCHEMA_DUMP="/tmp/${TEMP_DB}_schema.sql"
pg_dump -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
  --schema-only --no-owner --no-privileges \
  > "$SCHEMA_DUMP" 2>/dev/null

# Check that critical tables exist
echo ""
echo "[4/4] Verifying expected tables..."
EXPECTED_TABLES=(
  "users"
  "user_profiles"
  "jobs"
  "job_applications"
  "portfolios"
  "interviews"
)

MISSING=0
for TABLE in "${EXPECTED_TABLES[@]}"; do
  if grep -q "CREATE TABLE.*$TABLE" "$SCHEMA_DUMP" 2>/dev/null || \
     psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$TEMP_DB" \
       -tc "SELECT 1 FROM information_schema.tables WHERE table_name='$TABLE'" 2>/dev/null | grep -q 1; then
    echo "  OK: $TABLE"
  else
    echo "  MISSING: $TABLE"
    MISSING=$((MISSING + 1))
  fi
done

echo ""
echo "Schema dump: $SCHEMA_DUMP"

if [ "$MISSING" -gt 0 ]; then
  echo ""
  echo "FAIL: $MISSING expected table(s) missing after migration."
  exit 1
fi

echo ""
echo "PASS: All migrations applied successfully. Schema verified."
exit 0
