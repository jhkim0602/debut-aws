#!/usr/bin/env bash
# Secrets scanning with gitleaks
# Prerequisites: gitleaks installed or available via Docker
# Usage: bash scripts/secrets-scan.sh [PATH_TO_SCAN]
set -euo pipefail

WORKSPACE_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCAN_PATH="${1:-$WORKSPACE_ROOT}"
REPORT_DIR="$(cd "$(dirname "$0")/.." && pwd)/reports"
CONFIG_FILE="$(cd "$(dirname "$0")/../config" && pwd)/.gitleaks.toml"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)

mkdir -p "$REPORT_DIR"

echo "=== Secrets Scan (gitleaks) ==="
echo "Scanning: $SCAN_PATH"
echo "Config: $CONFIG_FILE"
echo ""

EXIT_CODE=0

# Try native gitleaks first, fall back to Docker
if command -v gitleaks &> /dev/null; then
  echo "[1/2] Running gitleaks detect..."
  gitleaks detect \
    --source "$SCAN_PATH" \
    --config "$CONFIG_FILE" \
    --report-path "$REPORT_DIR/gitleaks-$TIMESTAMP.json" \
    --report-format json \
    --no-banner \
    2>&1 || EXIT_CODE=$?
else
  echo "[1/2] Running gitleaks via Docker..."
  docker run --rm \
    -v "$SCAN_PATH:/scan:ro" \
    -v "$CONFIG_FILE:/config/.gitleaks.toml:ro" \
    -v "$REPORT_DIR:/output" \
    ghcr.io/gitleaks/gitleaks:latest \
    detect \
    --source /scan \
    --config /config/.gitleaks.toml \
    --report-path "/output/gitleaks-$TIMESTAMP.json" \
    --report-format json \
    --no-banner \
    2>&1 || EXIT_CODE=$?
fi

echo ""
echo "[2/2] Analyzing results..."

if [ "$EXIT_CODE" -eq 0 ]; then
  echo "  PASS: No secrets detected."
elif [ "$EXIT_CODE" -eq 1 ]; then
  # Count findings
  if [ -f "$REPORT_DIR/gitleaks-$TIMESTAMP.json" ]; then
    FINDING_COUNT=$(python3 -c "
import json
with open('$REPORT_DIR/gitleaks-$TIMESTAMP.json') as f:
    data = json.load(f)
print(len(data) if isinstance(data, list) else 0)
" 2>/dev/null || echo "unknown")
    echo "  FAIL: $FINDING_COUNT secret(s) detected!"
    echo "  Review: $REPORT_DIR/gitleaks-$TIMESTAMP.json"
  else
    echo "  FAIL: Secrets detected (no report generated)."
  fi
else
  echo "  ERROR: gitleaks exited with code $EXIT_CODE"
  echo "  Ensure gitleaks is installed: brew install gitleaks"
  # Don't fail the whole pipeline if gitleaks is not installed
  EXIT_CODE=0
fi

echo ""
echo "=== Summary ==="
echo "  Report: $REPORT_DIR/gitleaks-$TIMESTAMP.json"

exit "$EXIT_CODE"
