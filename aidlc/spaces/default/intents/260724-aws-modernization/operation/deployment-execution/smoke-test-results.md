# Smoke Test Results

**Status**: Not yet executed. This document defines the smoke test suite and expected results for the first shared-environment deployment. Smoke tests are implemented in `scripts/smoke-test.sh --env SHARED_AWS`. References `deployment-pipeline/deployment-strategy.md` and `environment-provisioning/validation-report.md`.

## Smoke Test Suite

The smoke test suite runs after every deployment (automated via `post-deploy-smoke` job in deploy.yml) and after every rollback (via rollback.yml).

### Test 1: ALB Health Check

| Property | Value |
|----------|-------|
| Endpoint | `https://<ALB-DNS>/api/health` |
| Expected status | HTTP 200 |
| Expected response | `{"status":"ok"}` |
| Timeout | 5 seconds |
| Retries | 3 (with 5s backoff) |

### Test 2: Authentication Flow

| Property | Value |
|----------|-------|
| Endpoint | `POST https://<ALB-DNS>/api/auth/login` |
| Body | Synthetic test credential (email: `smoke-test@aws-debut.test`, password: stored in Secrets Manager `platform/smoke-test-credential`) |
| Expected status | HTTP 200 |
| Expected response | `{"accessToken":"<jwt>"}` |
| Timeout | 10 seconds |

### Test 3: Protected Route Access

| Property | Value |
|----------|-------|
| Endpoint | `GET https://<ALB-DNS>/api/users/profile` |
| Headers | `Authorization: Bearer <token-from-test-2>` |
| Expected status | HTTP 200 |
| Timeout | 5 seconds |

### Test 4: Job Search Endpoint

| Property | Value |
|----------|-------|
| Endpoint | `GET https://<ALB-DNS>/api/jobs?query=engineer&limit=5` |
| Expected status | HTTP 200 |
| Expected response | JSON array (possibly empty for fresh environment) |
| Timeout | 2 seconds (SLO threshold) |

### Test 5: Portfolio Showcase Render

| Property | Value |
|----------|-------|
| Endpoint | `GET https://<ALB-DNS>/api/portfolio/smoke-test-user` |
| Expected status | HTTP 200 or HTTP 404 (smoke user may not exist yet on first deploy) |
| Timeout | 5 seconds |

### Test 6: WebSocket Upgrade

| Property | Value |
|----------|-------|
| Endpoint | `wss://<ALB-DNS>/socket.io/?EIO=4&transport=websocket` |
| Expected | 101 Switching Protocols; Socket.IO handshake `0{...}` |
| Timeout | 10 seconds |

## Expected Results (First Deployment)

When all ECS services are healthy and the database schema is applied:

| Test | Expected Status | Notes |
|------|----------------|-------|
| ALB Health Check | PASS | Immediate after task healthy |
| Authentication Flow | PASS | Requires smoke-test credential pre-seeded |
| Protected Route Access | PASS | Requires valid JWT from Test 2 |
| Job Search Endpoint | PASS | Returns empty array on fresh environment |
| Portfolio Showcase Render | PASS (404 acceptable) | Smoke user not seeded until data seeding step |
| WebSocket Upgrade | PASS | Socket.IO handshake completes |

## Failure Scenarios and Actions

| Failure | Likely Cause | Action |
|---------|-------------|--------|
| Test 1 fails | ECS task not healthy; ALB target deregistered | Check ECS service events; check task logs in CloudWatch |
| Test 2 fails | Secrets not correctly injected; RDS not reachable; JWT secret wrong | Check ECS task environment; verify Secrets Manager reference; check RDS security group |
| Test 3 fails | Auth middleware bug; token validation failure | Check platform-api logs for JWT verification errors |
| Test 4 fails | p95 > 2s | Check RDS query performance; check platform-api CPU metrics |
| Test 5 fails | Portfolio service error | Check platform-api logs for profile query errors |
| Test 6 fails | Socket.IO not reachable; ALB WebSocket path rule wrong | Verify ALB listener rule priority 4 routes `/socket.io/*` to platform-api target group |

## Rollback Threshold

The `post-deploy-smoke` job fails and triggers rollback.sh if any of Tests 1-4 fail. Tests 5 and 6 are monitored but do not trigger automatic rollback (failure creates an alert for investigation).
