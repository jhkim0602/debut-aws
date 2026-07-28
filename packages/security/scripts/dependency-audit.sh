#!/usr/bin/env bash
# Dependency audit: pnpm audit + license check
# Usage: bash scripts/dependency-audit.sh
set -euo pipefail

WORKSPACE_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
REPORT_DIR="$(cd "$(dirname "$0")/.." && pwd)/reports"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)

mkdir -p "$REPORT_DIR"

echo "=== Dependency Security Audit ==="
echo "Workspace: $WORKSPACE_ROOT/packages"
echo ""

EXIT_CODE=0

# 1. pnpm audit
echo "[1/3] Running pnpm audit..."
cd "$WORKSPACE_ROOT/packages"
if pnpm audit --json > "$REPORT_DIR/pnpm-audit-$TIMESTAMP.json" 2>/dev/null; then
  echo "  PASS: No known vulnerabilities."
else
  AUDIT_EXIT=$?
  echo "  Vulnerabilities found (exit code: $AUDIT_EXIT)"

  # Parse severity counts
  if [ -f "$REPORT_DIR/pnpm-audit-$TIMESTAMP.json" ]; then
    CRITICAL=$(grep -o '"critical":[0-9]*' "$REPORT_DIR/pnpm-audit-$TIMESTAMP.json" | head -1 | cut -d: -f2 || echo "0")
    HIGH=$(grep -o '"high":[0-9]*' "$REPORT_DIR/pnpm-audit-$TIMESTAMP.json" | head -1 | cut -d: -f2 || echo "0")
    echo "  Critical: ${CRITICAL:-0}, High: ${HIGH:-0}"

    if [ "${CRITICAL:-0}" -gt 0 ] || [ "${HIGH:-0}" -gt 0 ]; then
      EXIT_CODE=1
    fi
  fi
fi
echo ""

# 2. License check
echo "[2/3] Checking licenses..."
cd "$WORKSPACE_ROOT/packages"
DISALLOWED_LICENSES="GPL-3.0|AGPL|SSPL|BUSL"
LICENSE_ISSUES=""

# Check each package's production dependencies for restrictive licenses
for pkg_dir in data-contracts platform-api web-shell workspace-server infra; do
  if [ -d "$pkg_dir/node_modules" ]; then
    # Find package.json files in node_modules with restrictive licenses
    FOUND=$(find "$pkg_dir/node_modules" -maxdepth 2 -name "package.json" \
      -exec grep -l "\"license\"" {} \; 2>/dev/null | \
      xargs grep -l -E "\"($DISALLOWED_LICENSES)\"" 2>/dev/null || true)
    if [ -n "$FOUND" ]; then
      LICENSE_ISSUES="$LICENSE_ISSUES\n$FOUND"
    fi
  fi
done

if [ -n "$LICENSE_ISSUES" ]; then
  echo "  WARN: Potentially restrictive licenses found:"
  echo -e "$LICENSE_ISSUES" | head -20
  echo "  (Review required before production use)"
else
  echo "  PASS: No restrictive licenses detected."
fi
echo ""

# 3. Outdated dependencies check (informational)
echo "[3/3] Checking outdated dependencies..."
cd "$WORKSPACE_ROOT/packages"
pnpm outdated 2>/dev/null > "$REPORT_DIR/outdated-$TIMESTAMP.txt" || true
OUTDATED_COUNT=$(wc -l < "$REPORT_DIR/outdated-$TIMESTAMP.txt" 2>/dev/null | tr -d ' ' || echo "0")
echo "  Outdated packages: $OUTDATED_COUNT (informational)"

echo ""
echo "=== Summary ==="
echo "  Audit report: $REPORT_DIR/pnpm-audit-$TIMESTAMP.json"
echo "  Outdated report: $REPORT_DIR/outdated-$TIMESTAMP.txt"

if [ "$EXIT_CODE" -ne 0 ]; then
  echo ""
  echo "FAIL: Critical or High vulnerabilities found. Resolve before deployment."
fi

exit "$EXIT_CODE"
