#!/usr/bin/env bash
set -euo pipefail

# Post-deploy smoke test
# Verifies critical endpoints respond correctly after deployment.
# Usage: ./scripts/smoke-test.sh <ALB_DNS>

ALB_DNS="${1:-}"
if [ -z "$ALB_DNS" ]; then
  echo "Usage: $0 <ALB_DNS>"
  exit 1
fi

BASE_URL="http://${ALB_DNS}"
FAILURES=0
TOTAL=0

check() {
  local description="$1"
  local url="$2"
  local expected_status="${3:-200}"
  local timeout=10

  TOTAL=$((TOTAL + 1))
  local status
  status=$(curl -s -o /dev/null -w "%{http_code}" --max-time "$timeout" "$url" 2>/dev/null || echo "000")

  if [ "$status" = "$expected_status" ]; then
    echo "  PASS: $description (HTTP $status)"
  else
    echo "  FAIL: $description (expected $expected_status, got $status)"
    FAILURES=$((FAILURES + 1))
  fi
}

echo "=== AWS Debut Smoke Tests ==="
echo "Target: $BASE_URL"
echo "Time:   $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo ""

echo "--- Health Checks ---"
check "Platform API health" "${BASE_URL}/health" 200
check "Web Shell root" "${BASE_URL}/" 200

echo ""
echo "--- API Endpoints ---"
check "API 404 on unknown path" "${BASE_URL}/api/nonexistent" 404

echo ""
echo "--- Static Resources ---"
check "Favicon or static asset" "${BASE_URL}/favicon.ico" 200

echo ""
echo "=== Results: $((TOTAL - FAILURES))/$TOTAL passed ==="

if [ "$FAILURES" -gt 0 ]; then
  echo "CRITICAL: $FAILURES smoke test(s) failed. Triggering rollback."
  exit 1
fi

echo "All smoke tests passed."
exit 0
