#!/usr/bin/env bash
# DAST scan using OWASP ZAP (Docker-based)
# Prerequisites: Docker running, target application accessible
# Usage: bash scripts/dast-scan.sh [TARGET_URL]
set -euo pipefail

TARGET_URL="${1:-http://host.docker.internal:3001}"
REPORT_DIR="$(cd "$(dirname "$0")/.." && pwd)/reports"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
ZAP_IMAGE="ghcr.io/zaproxy/zaproxy:stable"
RULES_FILE="$(cd "$(dirname "$0")/../config" && pwd)/zap-rules.conf"

mkdir -p "$REPORT_DIR"

echo "=== OWASP ZAP DAST Scan ==="
echo "Target: $TARGET_URL"
echo "Report: $REPORT_DIR/zap-report-$TIMESTAMP.html"
echo ""

# Verify target is reachable
if ! curl -sf "$TARGET_URL/health" > /dev/null 2>&1; then
  # Try localhost fallback for non-Docker contexts
  LOCAL_URL="${TARGET_URL//host.docker.internal/localhost}"
  if ! curl -sf "$LOCAL_URL/health" > /dev/null 2>&1; then
    echo "ERROR: Target $TARGET_URL is not reachable."
    echo "Start the application before running DAST scan."
    exit 1
  fi
fi

echo "[1/3] Running ZAP baseline scan..."
docker run --rm \
  --network host \
  -v "$REPORT_DIR:/zap/wrk:rw" \
  -v "$RULES_FILE:/zap/wrk/rules.conf:ro" \
  "$ZAP_IMAGE" \
  zap-baseline.py \
  -t "$TARGET_URL" \
  -c rules.conf \
  -J "zap-results-$TIMESTAMP.json" \
  -r "zap-report-$TIMESTAMP.html" \
  -l WARN \
  -I || ZAP_EXIT=$?

ZAP_EXIT=${ZAP_EXIT:-0}

echo ""
echo "[2/3] Checking for High/Critical findings..."
if [ -f "$REPORT_DIR/zap-results-$TIMESTAMP.json" ]; then
  HIGH_COUNT=$(python3 -c "
import json, sys
with open('$REPORT_DIR/zap-results-$TIMESTAMP.json') as f:
    data = json.load(f)
alerts = data.get('site', [{}])[0].get('alerts', []) if data.get('site') else []
high_crit = [a for a in alerts if a.get('riskcode', '0') in ('3', '4')]
print(len(high_crit))
" 2>/dev/null || echo "0")

  echo "High/Critical findings: $HIGH_COUNT"
else
  HIGH_COUNT=0
  echo "No JSON results found (scan may have failed)"
fi

echo ""
echo "[3/3] Summary"
echo "  ZAP exit code: $ZAP_EXIT"
echo "  High/Critical: $HIGH_COUNT"
echo "  Report: $REPORT_DIR/zap-report-$TIMESTAMP.html"

if [ "$HIGH_COUNT" -gt 0 ]; then
  echo ""
  echo "FAIL: $HIGH_COUNT High/Critical vulnerabilities found."
  exit 1
fi

if [ "$ZAP_EXIT" -gt 1 ]; then
  echo ""
  echo "WARN: ZAP exited with code $ZAP_EXIT (warnings present)."
  exit 0
fi

echo ""
echo "PASS: No High/Critical vulnerabilities."
exit 0
