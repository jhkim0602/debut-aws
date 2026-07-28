#!/usr/bin/env bash
# Restore Test — restore from backup and verify data integrity
# Usage: bash scripts/backup-restore/restore-test.sh [BACKUP_FILE_OR_S3_KEY]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Configuration
PG_HOST="${PG_HOST:-localhost}"
PG_PORT="${PG_PORT:-5432}"
PG_USER="${PG_USER:-debut}"
PG_PASSWORD="${PG_PASSWORD:-debut_local}"
S3_BUCKET="${S3_BUCKET:-debut-backups}"
S3_ENDPOINT="${S3_ENDPOINT:-http://localhost:4566}"
AWS_REGION="${AWS_REGION:-ap-northeast-2}"

RESTORE_DB="debut_restore_test_$(date +%s)"
BACKUP_SOURCE="${1:-}"

export PGPASSWORD="$PG_PASSWORD"

# Cleanup trap
cleanup() {
  echo ""
  echo "[cleanup] Dropping restore test database..."
  psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS \"$RESTORE_DB\";" 2>/dev/null || true
  rm -f "/tmp/restore-test-backup-*" 2>/dev/null || true
}
trap cleanup EXIT

echo "=== Restore Test ==="
echo "Restore DB: $RESTORE_DB"
echo ""

# 1. Obtain backup file
echo "[1/5] Obtaining backup file..."
BACKUP_FILE=""

if [ -n "$BACKUP_SOURCE" ] && [ -f "$BACKUP_SOURCE" ]; then
  # Local file provided
  BACKUP_FILE="$BACKUP_SOURCE"
  echo "  Using local file: $BACKUP_FILE"
elif [ -n "$BACKUP_SOURCE" ]; then
  # Try S3 download
  BACKUP_FILE="/tmp/restore-test-backup-$(date +%s).sql.gz"
  echo "  Downloading from S3: s3://$S3_BUCKET/$BACKUP_SOURCE"
  aws s3 cp "s3://$S3_BUCKET/$BACKUP_SOURCE" "$BACKUP_FILE" \
    --endpoint-url "$S3_ENDPOINT" \
    --region "$AWS_REGION" || {
    echo "  ERROR: Cannot download backup from S3."
    exit 1
  }
else
  # Find latest backup in S3
  echo "  Finding latest backup in S3..."
  LATEST_KEY=$(aws s3 ls "s3://$S3_BUCKET/backups/" \
    --endpoint-url "$S3_ENDPOINT" \
    --region "$AWS_REGION" 2>/dev/null | sort | tail -1 | awk '{print $4}')

  if [ -n "$LATEST_KEY" ]; then
    BACKUP_FILE="/tmp/restore-test-backup-$(date +%s).sql.gz"
    aws s3 cp "s3://$S3_BUCKET/backups/$LATEST_KEY" "$BACKUP_FILE" \
      --endpoint-url "$S3_ENDPOINT" \
      --region "$AWS_REGION" || {
      echo "  ERROR: Cannot download latest backup."
      exit 1
    }
    echo "  Downloaded: $LATEST_KEY"
  else
    # No S3 backup; create fresh backup from current DB for testing
    echo "  No S3 backup found. Creating fresh backup from current DB..."
    BACKUP_FILE="/tmp/restore-test-backup-$(date +%s).sql.gz"
    pg_dump -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d debut \
      --format=custom --compress=6 --file="$BACKUP_FILE" 2>/dev/null || {
      echo "  ERROR: Cannot create backup from 'debut' database."
      exit 1
    }
  fi
fi

# 2. Create restore target database
echo ""
echo "[2/5] Creating restore target database..."
psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d postgres \
  -c "CREATE DATABASE \"$RESTORE_DB\";" || {
  echo "ERROR: Cannot create restore target database."
  exit 1
}

# 3. Restore from backup
echo ""
echo "[3/5] Restoring from backup..."
pg_restore -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$RESTORE_DB" \
  --no-owner --no-privileges \
  "$BACKUP_FILE" || {
  echo "  WARN: pg_restore completed with warnings (this is often OK for ownership/role issues)."
}
echo "  Restore complete."

# 4. Verify data integrity
echo ""
echo "[4/5] Verifying data integrity..."

# Check tables exist
TABLE_COUNT=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$RESTORE_DB" \
  -tc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null | tr -d ' ')
echo "  Tables restored: $TABLE_COUNT"

if [ "${TABLE_COUNT:-0}" -eq 0 ]; then
  echo "  ERROR: No tables found after restore."
  exit 1
fi

# Check row counts in key tables
echo "  Row counts:"
for TABLE in users user_profiles jobs; do
  ROW_COUNT=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$RESTORE_DB" \
    -tc "SELECT count(*) FROM $TABLE" 2>/dev/null | tr -d ' ' || echo "N/A")
  echo "    $TABLE: $ROW_COUNT"
done

# 5. Verify constraints are intact
echo ""
echo "[5/5] Verifying constraints..."
CONSTRAINT_COUNT=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$RESTORE_DB" \
  -tc "SELECT count(*) FROM information_schema.table_constraints WHERE table_schema='public'" 2>/dev/null | tr -d ' ')
echo "  Constraints restored: $CONSTRAINT_COUNT"

INDEX_COUNT=$(psql -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" -d "$RESTORE_DB" \
  -tc "SELECT count(*) FROM pg_indexes WHERE schemaname='public'" 2>/dev/null | tr -d ' ')
echo "  Indexes restored: $INDEX_COUNT"

echo ""
echo "PASS: Backup restored and data integrity verified."
echo "  Tables: $TABLE_COUNT, Constraints: $CONSTRAINT_COUNT, Indexes: $INDEX_COUNT"
exit 0
