# Deployment Execution — Clarifying Questions and Answers

All answers auto-derived. AWS deployment excluded from session scope (aws배포 빼고).

## Q1: Have pre-deployment checks been completed?

**Answer**: Pre-deployment checklist defined in `environment-provisioning/validation-report.md` §Pre-Provisioning Checklist and `deployment-pipeline/cd-config.md` §Pre-deployment Checklist. Actual execution deferred to project owner during first deployment. All construction prerequisites (tests, build, images) are satisfied per `build-test-results.md`.

## Q2: What is the deployment status?

**Answer**: Not yet executed. Infrastructure CDK code is complete (`packages/infra/`). Docker images will be built by CI pipeline on `main` branch merge. First deployment will run via `deploy.yml` after project owner approval in the `shared` GitHub environment.

## Q3: Did smoke tests pass?

**Answer**: Not yet executed. Smoke test suite defined in `smoke-test-results.md`. Expected to pass for Tests 1-4 (health, auth, protected route, job search) after first deployment with correctly seeded synthetic smoke-test credential.

## Q4: Are health checks stable?

**Answer**: Health check criteria defined in `health-check-report.md`. Monitoring baseline (CloudWatch alarms, SLO thresholds) specified. Will be validated after first CDK deploy and ECS services reach `runningCount ≥ 1`.
