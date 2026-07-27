# Business Logic Model — delivery-platform

## Upstream Coverage

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/units/UoW-14-delivery-platform.md` |
| Requirements | `inception/requirements-analysis/requirements.md` |
| Components | `inception/application-design/components.md` |
| Component Methods | `inception/application-design/component-methods.md` |
| Services | `inception/application-design/services.md` |

---

## Overview

The delivery-platform unit produces tooling artifacts, not a runtime service. This model describes the execution logic for four workflows: (1) Local development environment startup via Docker Compose, (2) CI pipeline execution, (3) Deployment to the shared AWS environment, and (4) Rollback execution. All logic is implemented in shell scripts, GitHub Actions YAML workflows, and IaC configuration files.

---

## Workflow 1 — Local Docker Compose Startup

```
SCRIPT: scripts/dev-up.sh

PRECONDITIONS:
  - Docker Desktop running
  - .env.local exists (copied from .env.example)
  - pnpm dependencies installed

STEPS:
1. Validate .env.local has required variables:
   required = [POSTGRES_PASSWORD, REDIS_URL, AWS_ACCESS_KEY_ID (localstack), ...]
   FOR EACH var IN required:
     IF not set in .env.local: print error, exit 1

2. Pull infrastructure images (postgres, redis, localstack):
   docker compose pull postgres redis localstack

3. Start infrastructure services:
   docker compose up -d postgres redis localstack
   Wait for health: docker compose wait postgres redis localstack

4. Run database migrations:
   docker compose run --rm platform-api pnpm db:migrate
   IF exit code != 0: print "Migration failed", exit 1

5. Seed localstack resources:
   scripts/seed-localstack.sh
   # Creates S3 buckets, SQS queues, DynamoDB tables in localstack

6. Build application images (if not cached):
   docker compose build platform-api interview-runtime web

7. Start application services:
   docker compose up -d platform-api interview-runtime web

8. Run health checks:
   FOR EACH service IN [platform-api, interview-runtime, web]:
     WAIT UP TO 30s FOR: curl -f http://localhost:{port}/health
     IF timeout: print "Service {service} did not become healthy", exit 1

9. Print: "Development environment ready at http://localhost:3000"
```

---

## Workflow 2 — CI Pipeline Execution

The CI pipeline is a GitHub Actions workflow (`/.github/workflows/ci.yml`). The logic model describes the decision flow at each stage.

### Stage 1: Pre-gate (parallel)

```
JOB: install-and-lint
STEPS:
  1. pnpm install --frozen-lockfile
     IF exit != 0: fail (lockfile out of date)
  2. pnpm run format:check (Prettier)
  3. pnpm run lint (ESLint)
  4. pnpm run typecheck (tsc --noEmit)
  FAIL on any non-zero exit

JOB: unit-test
STEPS:
  1. pnpm install --frozen-lockfile
  2. pnpm run test --coverage
  3. FOR EACH workload IN [platform-api, interview-runtime, web-shell-core, web-features]:
     workloadCoverage = extract coverage for workload from coverage report
     IF workloadCoverage < 80%: FAIL (workload below coverage floor)
  4. CHECK coverage ratchet:
     baseline = read coverage-baseline.json
     FOR EACH workload: IF workloadCoverage < baseline[workload]: FAIL (coverage regression)
  5. UPDATE coverage-baseline.json (only on main branch merge)
```

### Stage 2: Integration and Security (parallel, after Stage 1)

```
JOB: integration-test
STEPS:
  1. Start testcontainers (managed by test setup; no manual Docker Compose needed)
  2. pnpm run test:integration
  3. Report results

JOB: security-scan
STEPS:
  1. SAST: run semgrep/snyk static analysis
  2. Dependency scan: snyk test --all-projects
  3. License scan: license-checker --production
  4. SBOM generation: syft .  -o cyclonedx-json > sbom.json
  5. FOR EACH finding:
     IF severity IN [Critical, High]:
       CHECK security-baseline.json for accepted exemption
       IF exemption expired or not found: FAIL
  6. Attach sbom.json as artifact
```

### Stage 3: Build Images (after Stage 2)

```
JOB: build-images
STEPS:
  1. SET IMAGE_TAG = github.sha (first 12 chars)
  2. FOR EACH service IN [platform-api, interview-runtime, web, crawler-task]:
     docker build --build-arg ENV=production --build-arg VERSION={IMAGE_TAG}
                  -t {ECR_REPO}/{service}:{IMAGE_TAG} ./{service}/
     IF exit != 0: FAIL
  3. docker push all built images to ECR
  4. Verify: docker pull each image back to confirm push succeeded
  5. Output image tags as step outputs for downstream jobs
```

### Stage 4: Smoke Test — Docker Compose (after Stage 3)

```
JOB: smoke-test
STEPS:
  1. docker compose -f docker-compose.test.yml up -d (uses images from Stage 3)
  2. Wait for all services healthy (max 120 s)
  3. Run smoke harness: scripts/smoke-test.sh --env LOCAL_COMPOSE
     FOR EACH testCase IN smokeHarness.testCases:
       response = curl --max-time 5 {testCase.method} {testCase.path}
       IF response.status != testCase.expectedStatus:
         IF testCase.isGating: FAIL
         ELSE: log WARNING
  4. docker compose -f docker-compose.test.yml down
```

---

## Workflow 3 — Shared AWS Deployment

```
JOB: deploy-shared
TRIGGERS: after smoke-test passes; GitHub Environment 'shared' approval required

STEPS:
1. ASSUME OIDC role:
   aws sts assume-role-with-web-identity
     --role-arn {DEPLOY_ROLE_ARN}
     --web-identity-token {ACTIONS_ID_TOKEN_REQUEST_TOKEN}
     --session-name "github-actions-{run_id}"
   Credentials are scoped to this job; expire at job end

2. RUN Terraform apply:
   cd infrastructure/
   terraform init -backend-config=backend.hcl
   terraform plan -out=tfplan.bin -var-file=envs/shared.tfvars
   terraform apply tfplan.bin
   IF exit != 0: trigger rollback (see Rollback Workflow); FAIL

3. DEPLOY ECS services:
   FOR EACH service IN [platform-api, interview-runtime, crawler-task]:
     aws ecs update-service \
       --cluster platform-cluster \
       --service {service} \
       --force-new-deployment \
       --task-definition {new_task_def_arn}
   WAIT for all services to reach STEADY_STATE (max 10 min):
     aws ecs wait services-stable --cluster platform-cluster --services ...
   IF timeout: trigger rollback; FAIL

4. RUN post-deploy smoke:
   scripts/smoke-test.sh --env SHARED_AWS --url {SHARED_URL}
   (same logic as Stage 4 smoke; exit 1 on gating failure)
   IF failure: trigger rollback; FAIL

5. RECORD deployment:
   Write to deployment log: { runId, imageTag, deployedAt, deployedBy, taskDefArns }
   Push log entry to S3 deployment audit bucket
```

---

## Workflow 4 — Rollback Execution

```
JOB: rollback
TRIGGERS: post-deploy-smoke failure; manual dispatch

STEPS:
1. LOAD previous stable task definition ARNs:
   prevTaskDefs = read from S3 deployment audit bucket (last successful deploy)
   IF no previous stable deploy: FAIL LOUDLY ("No rollback target found")

2. FOR EACH service IN [platform-api, interview-runtime]:
   aws ecs update-service \
     --cluster platform-cluster \
     --service {service} \
     --task-definition {prevTaskDefs[service]}
   WAIT for service stable (max 10 min)
   IF timeout: page on-call; record ROLLBACK_INCOMPLETE

3. VERIFY health after rollback:
   scripts/smoke-test.sh --env SHARED_AWS --url {SHARED_URL} --suite minimal
   IF failure: page on-call; record ROLLBACK_VERIFICATION_FAILED

4. RECORD rollback:
   Write to deployment log: {
     runId, kind=ROLLBACK, rolledBackFrom=imageTag,
     rolledBackTo=prevTaskDefs, executedAt, trigger,
     outcome=SUCCESS/PARTIAL/FAILED }
   EMIT SNS notification to on-call topic

5. RETURN exit 0 even if smoke fails (rollback is best-effort; do not hide the alert)
```

---

## Workflow 5 — Observability Bootstrap (First Deploy Only)

```
SCRIPT: scripts/bootstrap-observability.sh
RUNS: once during first Terraform apply; idempotent

STEPS:
1. CREATE CloudWatch Log Groups for each service:
   /aws/ecs/platform-api, /aws/ecs/interview-runtime, etc.
   SET retention: 30 days
   SET encryption: default CloudWatch encryption

2. CREATE Metric Filters:
   - error_count: filter "ERROR" from service logs -> metric ErrorCount
   - job_enqueued: filter "job.queued" from platform-api logs -> JobEnqueuedCount

3. CREATE CloudWatch Alarms:
   - High error rate: ErrorCount > 10 per 5 min -> SNS alert
   - Service unhealthy: HealthyHostCount < 1 -> SNS alert
   - DLQ depth: SQS ApproximateNumberOfMessagesVisible > 5 -> SNS alert

4. CREATE CloudWatch Dashboard: "PlatformOverview"
   Widgets: error rate, request rate, latency p50/p99, DLQ depth, ECS task count

5. PRINT: "Observability bootstrap complete"
```

---

## Testcontainers Integration Test Pattern

Integration tests use testcontainers to spin up real dependencies without Docker Compose:

```
# Example: platform-api integration test setup
@pytest.fixture(scope="session")
def postgres_container():
    with PostgresContainer("postgres:16") as pg:
        yield pg.get_connection_url()

@pytest.fixture(scope="session")
def dynamodb_container():
    with LocalStackContainer(["dynamodb"]) as ls:
        endpoint = ls.get_url()
        # Create test tables
        setup_dynamodb_tables(endpoint)
        yield endpoint

# Tests run against these containers, not a shared environment
# Containers are discarded after the test session
```

This pattern ensures integration tests are:
- Hermetic (no shared state between test runs)
- Deterministic (no dependency on external services)
- Parallelizable (each test session gets its own containers)

---

## Review

**Verdict**: READY (gate: false — per-unit iteration, no gate at this step)
