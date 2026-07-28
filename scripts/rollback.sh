#!/usr/bin/env bash
set -euo pipefail

# ECS Rollback Script
# Rolls back all services in the aws-debut cluster to their previous task definition.
# S2 platform-api uses stop-before-start (minHealthy=0) — expect ~30s downtime.

REGION="${AWS_REGION:-us-east-1}"
CLUSTER="${CLUSTER_NAME:-aws-debut-prod}"
SERVICES=("web-shell" "platform-api" "interview-runtime" "ai-job-worker")

echo "=== AWS Debut ECS Rollback ==="
echo "Region:  $REGION"
echo "Cluster: $CLUSTER"
echo "Time:    $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo ""

rollback_service() {
  local service_name="aws-debut-$1"

  echo "--- Rolling back: $service_name ---"

  # Get current task definition
  local current_td
  current_td=$(aws ecs describe-services \
    --cluster "$CLUSTER" \
    --services "$service_name" \
    --region "$REGION" \
    --query 'services[0].taskDefinition' \
    --output text 2>/dev/null)

  if [ -z "$current_td" ] || [ "$current_td" = "None" ]; then
    echo "  SKIP: Service $service_name not found"
    return 0
  fi

  # Get the previous task definition revision
  local td_family
  td_family=$(echo "$current_td" | sed 's/:[0-9]*$//')
  local current_revision
  current_revision=$(echo "$current_td" | grep -o '[0-9]*$')
  local prev_revision=$((current_revision - 1))

  if [ "$prev_revision" -lt 1 ]; then
    echo "  SKIP: No previous revision available for $service_name"
    return 0
  fi

  local prev_td="${td_family}:${prev_revision}"

  echo "  Current:  $current_td"
  echo "  Rolling back to: $prev_td"

  # Update service to previous task definition
  aws ecs update-service \
    --cluster "$CLUSTER" \
    --service "$service_name" \
    --task-definition "$prev_td" \
    --force-new-deployment \
    --region "$REGION" \
    --query 'service.serviceName' \
    --output text > /dev/null

  echo "  OK: Rollback initiated for $service_name"
}

# Execute rollbacks
for svc in "${SERVICES[@]}"; do
  rollback_service "$svc"
  echo ""
done

echo "=== Rollback initiated for all services ==="
echo "Monitor: aws ecs describe-services --cluster $CLUSTER --services ${SERVICES[*]/#/aws-debut-} --region $REGION"
echo ""
echo "WARNING: platform-api uses stop-before-start deployment."
echo "         Expect ~30 seconds of downtime during rollback."
