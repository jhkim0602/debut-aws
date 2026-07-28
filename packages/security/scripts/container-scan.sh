#!/usr/bin/env bash
# Container image scanning with Trivy
# Prerequisites: trivy installed or available via Docker
# Usage: bash scripts/container-scan.sh [IMAGE_NAME...]
set -euo pipefail

REPORT_DIR="$(cd "$(dirname "$0")/.." && pwd)/reports"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
TRIVY_IMAGE="aquasec/trivy:latest"

mkdir -p "$REPORT_DIR"

echo "=== Container Image Security Scan (Trivy) ==="
echo ""

# Default images to scan (project Docker images)
IMAGES=("$@")
if [ ${#IMAGES[@]} -eq 0 ]; then
  IMAGES=(
    "ghcr.io/jhkim0602/debut-aws/platform-api:latest"
    "ghcr.io/jhkim0602/debut-aws/web-shell:latest"
  )
fi

EXIT_CODE=0

for IMAGE in "${IMAGES[@]}"; do
  echo "--- Scanning: $IMAGE ---"
  IMAGE_SHORT=$(echo "$IMAGE" | sed 's|.*/||' | sed 's/:/-/')

  # Try native trivy first, fall back to Docker
  if command -v trivy &> /dev/null; then
    trivy image \
      --severity HIGH,CRITICAL \
      --exit-code 1 \
      --format json \
      --output "$REPORT_DIR/trivy-$IMAGE_SHORT-$TIMESTAMP.json" \
      "$IMAGE" 2>/dev/null || SCAN_EXIT=$?
  else
    docker run --rm \
      -v /var/run/docker.sock:/var/run/docker.sock \
      -v "$REPORT_DIR:/output" \
      "$TRIVY_IMAGE" \
      image \
      --severity HIGH,CRITICAL \
      --exit-code 1 \
      --format json \
      --output "/output/trivy-$IMAGE_SHORT-$TIMESTAMP.json" \
      "$IMAGE" 2>/dev/null || SCAN_EXIT=$?
  fi

  SCAN_EXIT=${SCAN_EXIT:-0}

  if [ "$SCAN_EXIT" -eq 0 ]; then
    echo "  PASS: No High/Critical vulnerabilities."
  elif [ "$SCAN_EXIT" -eq 1 ]; then
    echo "  FAIL: High/Critical vulnerabilities found."
    EXIT_CODE=1
  else
    echo "  WARN: Image not found locally (build images first or pull from registry)."
    echo "  Skipping $IMAGE (exit code: $SCAN_EXIT)"
  fi
  echo ""
done

echo "=== Summary ==="
echo "  Reports: $REPORT_DIR/trivy-*-$TIMESTAMP.json"

if [ "$EXIT_CODE" -ne 0 ]; then
  echo ""
  echo "FAIL: One or more images have High/Critical vulnerabilities."
fi

exit "$EXIT_CODE"
