# Business Rules — delivery-platform

## Upstream Coverage

| Artifact | Reference Path |
|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` — UoW-14 |
| Requirements | `inception/requirements-analysis/requirements.md` — NFR-OPS, NFR-SEC, NFR-REL, NFR-PER |
| Components | `inception/application-design/components.md` — U8 delivery-platform |
| Component Methods | `inception/application-design/component-methods.md` — U8 methods |
| Services | `inception/application-design/services.md` — S1-S5 service catalog |
| Delivery Plan | `inception/delivery-planning/delivery-plan.md` |

---

## Overview

Business rules for delivery-platform govern container build contracts, OIDC/IAM security boundaries, secret lifecycle, CI gate sequencing, smoke harness behavior, rollback procedures, IaC integrity, observability requirements, and unit boundary enforcement. These are configuration and tooling constraints enforced by scripts, CI jobs, CDK assertion tests, and IaC policy — not runtime application rules.

---

## Container Build Rules

### BR-DP-01 — Deterministic Image Tagging

**Statement**: Every container image produced by the CI pipeline must be tagged with the 12-character Git commit SHA. The tag `latest` is forbidden in any CI-managed file, IaC resource, ECS task definition, or Docker Compose test overlay.

**Rationale**: Deterministic tags guarantee traceability from a running container to the exact source revision, enabling confident rollback and audit.

**Scope**: `build-push-images` CI job, `docker-compose.test.yml`, CDK `ComputeConstruct`.

**Pass criterion**: `docker inspect` of any deployed image shows a tag matching `^[0-9a-f]{12}$` and the OCI `org.opencontainers.image.revision` label matches the same value.

**Fail criterion**: Any image in ECR, ECS task definition, or test Compose file references `latest` or a non-SHA tag.

---

### BR-DP-02 — Non-Root Container Execution

**Statement**: All application service containers must run as a non-root user (UID >= 1000). The Dockerfile must contain a `USER` directive after the final `COPY` instruction.

**Rationale**: Running as root inside a container expands the blast radius of a container escape vulnerability. Least-privilege at the process level.

**Scope**: All 5 service Dockerfiles, `security-scan` CI job (policy check), ECS task definition `user` field.

**Pass criterion**: `docker inspect --format='{{.Config.User}}'` returns a non-empty, non-zero UID for every built image.

**Fail criterion**: Any image has User="" or User="root" or User="0".

---

### BR-DP-03 — Read-Only Root Filesystem

**Statement**: Application containers mount a read-only root filesystem. Services that require writable paths must declare explicit tmpfs or volume mounts limited to `/tmp` and at most one application-specific cache directory.

**Rationale**: Prevents runtime file tampering, credential dropping, or persistence of malicious payloads inside the container filesystem.

**Scope**: Docker Compose `read_only: true`, ECS task definition `readonlyRootFilesystem: true`.

**Pass criterion**: Container startup succeeds with `readonlyRootFilesystem: true` and no write errors appear in application logs during smoke test.

**Fail criterion**: Container fails to start due to write permission errors on undeclared paths, or the flag is set to `false` without documented justification in an ADR.

---

### BR-DP-04 — Single Exposed Port per Service

**Statement**: Each application service container exposes exactly one network port. The Dockerfile `EXPOSE` directive, Docker Compose port mapping, and ECS `containerPort` must all declare the same single port value.

**Rationale**: Simplifies load balancer target group configuration, security group rules, and network policy reasoning. Multi-port containers indicate boundary violations.

**Scope**: All Dockerfiles, `docker-compose.yml`, CDK `ComputeConstruct` task definition.

**Pass criterion**: `docker inspect` shows exactly one exposed port; ECS health check targets that port; ALB target group registers that port.

**Fail criterion**: More than one port appears in EXPOSE, containerDefinitions, or Compose ports for any application service.

---

### BR-DP-05 — Health Endpoint Contract

**Statement**: Every application service must expose `GET /health` (or `GET /healthz` for Python services) that returns HTTP 200 with JSON body `{"status":"ok","version":"<IMAGE_TAG>"}` within 2000ms under normal operation.

**Rationale**: Uniform health endpoints enable the ALB target group, ECS health check, Docker Compose healthcheck, and smoke harness to use a single verification pattern.

**Scope**: Application code (health controller), Docker Compose healthcheck, ECS healthCheck, ALB target group health check, smoke-test manifest.

**Pass criterion**: `curl -sf -m 2 http://{host}:{port}/health | jq -e '.status == "ok" and .version != ""'` returns 0.

**Fail criterion**: Health endpoint does not exist, returns non-200, takes >2000ms, or body lacks the `status` and `version` fields.

---

### BR-DP-06 — SIGTERM Graceful Shutdown

**Statement**: Application containers must handle SIGTERM, stop accepting new connections, drain in-flight requests within their declared grace period, and exit 0. The ECS `stopTimeout` must equal `sigTermGracePeriod + 15` seconds.

**Rationale**: Prevents request loss during deployments and rollbacks. The buffer accounts for ALB deregistration delay.

**Scope**: Application process signal handlers, Docker Compose `stop_grace_period`, ECS task definition `stopTimeout`.

**Pass criterion**: During a rolling update, zero HTTP 502/503 errors are observed by the smoke harness running in parallel.

**Fail criterion**: Container is SIGKILL'd (exit 137) during normal deployment, or in-flight requests receive connection reset.

---

## OIDC and IAM Rules

### BR-DP-07 — OIDC-Only CI Credentials

**Statement**: The CI pipeline must obtain AWS credentials exclusively via GitHub Actions OIDC federation (`aws-actions/configure-aws-credentials` with `role-to-assume`). Long-lived IAM access keys, static credentials in GitHub Secrets representing IAM users, or `~/.aws/credentials` file usage are prohibited.

**Rationale**: Short-lived OIDC tokens (max 1 hour) eliminate the risk of leaked long-lived credentials and provide auditable per-job identity.

**Scope**: All GitHub Actions workflow files, CDK `IamConstruct`.

**Pass criterion**: `grep -r "aws-access-key-id\|aws-secret-access-key" .github/workflows/` returns zero matches. All AWS steps use `role-to-assume`.

**Fail criterion**: Any workflow step sets `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` directly.

---

### BR-DP-08 — Least-Privilege Task Roles

**Statement**: Each ECS service has its own dedicated task IAM role with permissions scoped to exactly the AWS resources that service needs. No task role may use `Action: "*"`, `Resource: "*"` without a condition key, or `Effect: Allow` on `iam:*`.

**Rationale**: A compromised service cannot laterally move to resources owned by other services. Blast radius is contained to the compromised service's declared permissions.

**Scope**: CDK `IamConstruct`, CDK assertion tests, `security-scan` CI job (IAM policy linter).

**Pass criterion**: CDK assertion tests validate that every PolicyStatement has at least one resource ARN (not "*") or a condition key, and no statement allows `iam:*`.

**Fail criterion**: CDK synth produces a CloudFormation template with a role policy containing `Resource: "*"` without a restrictive condition.

---

### BR-DP-09 — Role Separation by Purpose

**Statement**: Three categories of IAM roles are maintained with zero overlap: (1) ECS task execution roles (image pull + log write + secret read), (2) ECS task roles (application-level AWS API access), (3) GitHub Actions roles (deployment operations). No role serves two purposes.

**Rationale**: Separation prevents the execution role (which has ECR and Secrets Manager access) from being abused for application-level operations, and prevents application task roles from modifying deployment infrastructure.

**Scope**: CDK `IamConstruct`, role naming convention (`{purpose}-{service}-role`).

**Pass criterion**: Each role ARN appears in exactly one category. No task definition references the deploy role. No application code references the execution role.

**Fail criterion**: A single role ARN appears in multiple contexts (e.g., both `taskRoleArn` and `executionRoleArn` in the same task definition).

---

### BR-DP-10 — Deploy Role Permission Boundary

**Statement**: The GitHub Actions deploy role has an IAM permission boundary that prevents: creating new IAM roles without the same boundary, attaching policies that exceed the deployer's own permissions, creating OIDC providers, or modifying the permission boundary itself.

**Rationale**: Prevents privilege escalation via the deployment pipeline. Even if the CI workflow is compromised, the attacker cannot create an admin role.

**Scope**: CDK `IamConstruct` (permission boundary policy), CDK assertion tests.

**Pass criterion**: `aws iam create-role` called by the deploy role with a policy exceeding the boundary returns `AccessDenied`.

**Fail criterion**: The deploy role can successfully create a role with `AdministratorAccess` or modify its own boundary.

---

### BR-DP-11 — Branch-Restricted OIDC Trust

**Statement**: The OIDC trust policy for the deploy role restricts the `sub` claim to `repo:{org}/{repo}:ref:refs/heads/{protected-branch}`. The read-only role accepts any `sub` from the same repository. Pull request event workflows must never assume the deploy role.

**Rationale**: Prevents a malicious PR from triggering a deployment. Only merged code on the protected branch can deploy.

**Scope**: CDK `IamConstruct` (trust policy conditions), CI workflow `if` conditions.

**Pass criterion**: A `pull_request` workflow job with `role-to-assume: deploy-role-arn` fails with `AccessDenied` on OIDC token validation.

**Fail criterion**: A PR-triggered workflow successfully assumes the deploy role and can call `ecs:UpdateService`.

---

## Secret Management Rules

### BR-DP-12 — Zero Secrets in Source Control

**Statement**: No secret, API key, database password, encryption key, or token may appear in any committed file. This includes `.env` files (only `.env.example` with placeholder values), `.tfvars`, Docker Compose files, CI YAML, CDK code, or any script. Secrets are stored in AWS Secrets Manager and referenced by ARN.

**Rationale**: Source control history is permanent. A committed secret is a compromised secret regardless of subsequent removal.

**Scope**: Pre-commit hook (detect-secrets), `security-scan` CI job, `.gitignore` enforcement.

**Pass criterion**: `detect-secrets scan --all-files` returns zero high-confidence findings. `git log --all -p | grep -c "AKIA\|sk-\|-----BEGIN"` returns 0.

**Fail criterion**: Any finding from detect-secrets that is not in the baseline with a documented, non-expired exemption.

---

### BR-DP-13 — Runtime Secret Injection via ECS Secrets

**Statement**: ECS task definitions reference secrets through the `secrets` container definition field (Secrets Manager ARN or SSM Parameter Store ARN). The task execution role has `secretsmanager:GetSecretValue` permission scoped to exactly the ARNs consumed by that service. No other principal has this permission.

**Rationale**: Secrets are never in environment variables at rest (visible in ECS console or `docker inspect`). They are injected at task start and visible only to the running process.

**Scope**: CDK `ComputeConstruct` (task definition secrets field), CDK `IamConstruct` (execution role policy).

**Pass criterion**: `aws ecs describe-task-definition` shows secrets in the `secrets` array, not in `environment`. The execution role policy grants access only to ARNs matching `arn:aws:secretsmanager:{region}:{account}:secret:{service}-*`.

**Fail criterion**: A secret value appears in the `environment` array of a task definition, or the execution role has `secretsmanager:GetSecretValue` on `Resource: "*"`.

---

### BR-DP-14 — Secret Masking in Logs and CI Output

**Statement**: CI pipeline steps must not print environment variables containing secrets. GitHub Actions secrets are automatically masked. Application structured logs must never include fields named `password`, `secret`, `token`, `key`, or `authorization`. CloudWatch log groups must have encryption enabled.

**Rationale**: Secrets in logs create a lateral disclosure vector. Anyone with log access gains credential access.

**Scope**: CI workflow steps (`::add-mask::`), application logging configuration (field redaction), CDK `ObservabilityConstruct` (log group encryption).

**Pass criterion**: A test log entry with a known secret value is redacted to `[REDACTED]` in the structured output. CI logs show `***` for all secret values.

**Fail criterion**: `grep -i "password\|secret\|token" cloudwatch-logs.json` returns entries with cleartext values.

---

## CI Gate Sequencing Rules

### BR-DP-15 — Strict Stage Ordering

**Statement**: CI jobs execute in a mandatory sequential pipeline where each stage must complete successfully before the next begins. The order is:

1. **Stage 1** (parallel): `install-lint-typecheck` + `unit-test`
2. **Stage 2** (parallel, needs Stage 1): `integration-test` + `security-scan`
3. **Stage 3** (needs Stage 2): `build-push-images`
4. **Stage 4** (needs Stage 3): `compose-smoke-test`
5. **Stage 5** (needs Stage 4 + human approval): `deploy-shared`
6. **Stage 6** (needs Stage 5): `post-deploy-smoke`
7. **Stage 7** (needs Stage 6 on failure): `auto-rollback`

**Rationale**: Prevents deploying untested code. Each gate validates a different quality dimension. Building images after security scan prevents pushing vulnerable images to ECR.

**Scope**: `.github/workflows/ci.yml` `needs:` declarations.

**Pass criterion**: GitHub Actions workflow graph shows the exact dependency chain. Removing a `needs` entry triggers a workflow lint failure in CI.

**Fail criterion**: Any stage runs before its prerequisite completes, or a stage can be skipped via `if: always()` that bypasses a blocking gate.

---

### BR-DP-16 — Security Scan is Blocking

**Statement**: The `security-scan` job is a hard gate. New Critical or High severity findings from SAST (semgrep) or dependency scanning (snyk) block the pipeline. Accepted baseline findings require: owner name, business justification, remediation plan, and expiry date (max 90 days). Expired exemptions are treated as new findings.

**Rationale**: Prevents introduction of known vulnerabilities. The baseline with expiry ensures technical debt does not accumulate indefinitely.

**Scope**: `security-scan` CI job, `security-baseline.json` (version-controlled).

**Pass criterion**: CI fails with a clear error message naming the finding when a new Critical/High vulnerability is introduced. An expired exemption also triggers failure.

**Fail criterion**: A Critical or High finding passes the gate without an active exemption, or an exemption has no expiry date.

---

### BR-DP-17 — Per-Workload Coverage Gate

**Statement**: The `unit-test` job enforces a minimum 80% line coverage per workload (platform-api, interview-runtime, web-shell-core, web-features). Coverage is measured per workload, not as a repository aggregate. A coverage ratchet prevents regression: any PR that reduces a workload's coverage below its recorded baseline is blocked.

**Rationale**: Aggregate coverage hides undertested workloads. Per-workload enforcement ensures each service maintains its own quality floor.

**Scope**: `unit-test` CI job, `coverage-baseline.json` (auto-updated on protected branch merge only).

**Pass criterion**: Each workload's coverage report shows >= 80% lines. The diff from baseline is >= 0 for all workloads.

**Fail criterion**: Any workload reports < 80% lines, or any workload's coverage decreases below its recorded baseline.

---

### BR-DP-18 — Human Approval for Shared Environment Deployment

**Statement**: The `deploy-shared` job runs within a GitHub Environment configured with at least one required reviewer from the designated approver team. The deployment cannot proceed without explicit human approval after all automated gates pass.

**Rationale**: Automated gates verify correctness; human approval verifies intent. Prevents accidental deployments from merged but not-yet-ready code.

**Scope**: GitHub Environment `shared` configuration, `deploy-shared` job `environment:` field.

**Pass criterion**: The deployment job shows "Waiting for review" in the GitHub UI and proceeds only after a designated reviewer approves.

**Fail criterion**: A deployment to the shared environment occurs without a review record in the GitHub Actions run log.

---

## Smoke Harness Rules

### BR-DP-19 — Gating Smoke Failures Stop Deployment

**Statement**: Post-deployment smoke test cases marked `isGating: true` block the deployment. A single gating failure triggers the automated rollback workflow. Non-gating failures produce warning annotations but do not block.

**Rationale**: Health, auth, and critical-path smoke tests verify the deployment is serving correctly. Failure means users are impacted.

**Scope**: `post-deploy-smoke` CI job, `scripts/smoke-test.sh`, smoke manifest.

**Pass criterion**: When a gating test fails, the workflow immediately exits with code 1 and the `auto-rollback` job triggers within 30 seconds.

**Fail criterion**: A gating smoke failure is logged as a warning but deployment continues without rollback.

---

### BR-DP-20 — Synthetic-Only Test Data

**Statement**: All smoke tests, integration tests, and testcontainer fixtures use deterministic synthetic data. No real user data, real credentials, real email addresses, or production database snapshots are used at any point in the testing pipeline.

**Rationale**: Prevents PII leakage into CI logs, test reports, or developer machines. Synthetic data is reproducible and safe to commit.

**Scope**: All test fixtures, smoke seed scripts, testcontainers setup, CI environment variables.

**Pass criterion**: All test user emails match `*@test.example.com`. All passwords are `test-password-{n}`. All UUIDs are from a fixed seed.

**Fail criterion**: Any test fixture contains a real-world email domain, actual user names, or references to production resources.

---

### BR-DP-21 — Environment-Scoped Smoke Target

**Statement**: The smoke harness reads its target URL exclusively from the `SMOKE_TARGET_URL` environment variable (CI) or defaults to `http://localhost:{port}` (local). It must never hardcode any URL. The CI environment variable is scoped to the GitHub Environment.

**Rationale**: Prevents accidental smoke execution against a wrong target (e.g., running production smoke against staging URL or vice versa).

**Scope**: `scripts/smoke-test.sh`, CI workflow `env:` blocks.

**Pass criterion**: `grep -r "https\?://[a-z]" scripts/smoke-test.sh` returns zero matches (no hardcoded URLs).

**Fail criterion**: Any URL is hardcoded in the smoke script or manifest file.

---

## Rollback Rules

### BR-DP-22 — Tested Rollback Procedure

**Statement**: The rollback procedure must be exercised during the Walking Skeleton Bolt and at least once per subsequent deployment iteration. A rollback that has never been executed end-to-end is not a valid rollback path.

**Rationale**: An untested rollback is not a rollback — it is a hypothesis. The Walking Skeleton proves the mechanism works before production use.

**Scope**: Walking Skeleton Bolt outcome report, `rollback.yml` workflow.

**Pass criterion**: The Walking Skeleton outcome report includes evidence: rollback triggered, services reverted, smoke re-verified, audit record written.

**Fail criterion**: No rollback execution evidence exists prior to the first real deployment.

---

### BR-DP-23 — Automatic Rollback on Gating Smoke Failure

**Statement**: When the post-deploy smoke harness exits with code 1 (gating failure), the CI workflow automatically invokes the `auto-rollback` job. No human intervention is required to initiate rollback. The rollback restores the previous stable task definitions.

**Rationale**: Minimizes user-facing downtime. Humans are slow; automation is immediate.

**Scope**: `ci.yml` job dependency (`auto-rollback` needs `post-deploy-smoke` with `if: failure()`), rollback script.

**Pass criterion**: From smoke failure to first healthy container on previous revision < 5 minutes (measured in deployment dashboard).

**Fail criterion**: A gating smoke failure results in the broken deployment remaining active for > 5 minutes without rollback initiation.

---

### BR-DP-24 — Rollback Audit Trail

**Statement**: Every rollback execution (automated or manual) produces an immutable audit record containing: trigger event, run ID, previous task definition ARNs, restored task definition ARNs, executor identity, timestamp, duration, outcome (SUCCESS/PARTIAL/FAILED), and verification result.

**Rationale**: Audit trail enables post-incident review, compliance evidence, and pattern detection (frequent rollbacks indicate systemic issues).

**Scope**: Rollback script, S3 audit bucket, CloudWatch deployment dashboard, SNS notification.

**Pass criterion**: After rollback completes, `s3://audit-bucket/deployments/rollbacks/{run-id}.json` exists with all required fields populated.

**Fail criterion**: A rollback completes but no audit record is written, or the record is missing the `outcome` or `verificationResult` field.

---

### BR-DP-25 — Rollback Does Not Require Fresh Build

**Statement**: Rollback restores previously deployed ECS task definitions (already in ECR). It must not trigger a new build, new image push, or new CDK deployment. Rollback latency must be < 5 minutes.

**Rationale**: A rollback that requires a build is not a rollback — it is a new deployment. Speed is critical during incidents.

**Scope**: `auto-rollback` job steps, rollback script.

**Pass criterion**: The rollback job completes in < 5 minutes and zero `docker build` or `cdk deploy` commands appear in its logs.

**Fail criterion**: Rollback job log contains `docker build`, `cdk deploy`, or `ecr push` operations.

---

## IaC Rules

### BR-DP-26 — Account-Separation Readiness

**Statement**: All CDK constructs accept `accountId` and `region` as typed props. No AWS account ID, region, VPC ID, or subnet ID is hardcoded in construct code. All resource identifiers are parameterized.

**Rationale**: Enables future multi-account topology (dev/staging/prod) without IaC rewrites. The single shared environment today is a business decision, not a technical limitation.

**Scope**: CDK construct props interfaces, `CdkPlatformStack` instantiation.

**Pass criterion**: `grep -r "arn:aws:" lib/ | grep -v "props\.\|Fn\.\|this\."` returns zero matches (no literal ARNs in construct logic).

**Fail criterion**: Any construct contains a hardcoded account ID, region, or resource ARN.

---

### BR-DP-27 — CDK State Backend Locking

**Statement**: CDK/CloudFormation uses its native stack locking (no concurrent updates). For any Terraform modules (if used for non-CDK resources), the backend uses S3 + DynamoDB state locking. The CI pipeline uses GitHub Actions `concurrency` groups to prevent parallel deployment runs.

**Rationale**: Concurrent infrastructure modifications corrupt state. Locking prevents this at both the IaC tool level and the CI pipeline level.

**Scope**: `cdk.json`, CI workflow `concurrency:` blocks.

**Pass criterion**: Two simultaneous `deploy-shared` job triggers result in one queued and one running, never two running.

**Fail criterion**: Two deployments execute concurrently and one fails with a resource conflict or state corruption.

---

### BR-DP-28 — Weekly Drift Detection

**Statement**: A scheduled GitHub Actions workflow runs `cdk diff` weekly and reports any detected drift (resources modified outside of IaC) to the team via SNS alert and a GitHub Issue auto-created with the drift report.

**Rationale**: Manual console changes create configuration drift that makes future deployments unpredictable. Early detection prevents surprises.

**Scope**: `drift-detect.yml` workflow, CDK diff command.

**Pass criterion**: When a security group rule is added via the AWS console, the next scheduled drift run detects it and creates a GitHub Issue within 7 days.

**Fail criterion**: Drift exists for > 14 days without detection or alerting.

---

## Observability Rules

### BR-DP-29 — Structured Logging with Correlation

**Statement**: All application services emit structured JSON logs with mandatory fields: `timestamp` (ISO 8601), `level` (error/warn/info/debug), `service`, `version`, `traceId`, `spanId`, `requestId`. The OTel collector processes these into CloudWatch Logs.

**Rationale**: Structured logs enable metric filters, correlation across services, and automated alerting without regex parsing.

**Scope**: Application logging configuration, OTel collector pipeline, CloudWatch metric filters.

**Pass criterion**: Every log line parses as valid JSON with all mandatory fields present. `traceId` matches across services for a single request.

**Fail criterion**: Any log line is unstructured text, or correlation IDs are missing/mismatched.

---

### BR-DP-30 — Alarm-Before-SLO-Breach

**Statement**: CloudWatch alarms must fire at thresholds below SLO breach to allow remediation time. Error rate alarm fires at 50% of the error budget burn rate. Latency alarm fires at p95 approaching the SLO target.

**Rationale**: Alerting at the SLO boundary means the SLO is already breached when the team learns about it. Early warning enables prevention.

**Scope**: CDK `ObservabilityConstruct`, alarm configurations.

**Pass criterion**: When error rate reaches 5/min (50% of 10/min threshold), the alarm transitions to ALARM state before reaching 10/min.

**Fail criterion**: Alarm only fires after the SLO is already breached.

---

## Boundary Enforcement Rules

### BR-DP-31 — No Application Compile Dependency

**Statement**: Application source code (platform-api, interview-runtime, web-shell, ai-job-worker, crawler-task) must not import, reference, or compile-depend on any file owned by the delivery-platform unit. Delivery-platform artifacts are consumed only at build/deploy time, never at runtime.

**Rationale**: Delivery tooling changes must not trigger application recompilation or test reruns. Clean separation of concerns.

**Scope**: TypeScript `tsconfig.json` path mappings, Python `pyproject.toml` dependencies, CI dependency graph analysis.

**Pass criterion**: `grep -r "from.*delivery-platform\|import.*delivery-platform" packages/ services/` returns zero matches.

**Fail criterion**: Any application module imports from the `infrastructure/`, `scripts/`, or `.github/` directories.

---

### BR-DP-32 — Delivery-Platform Does Not Own Business Logic

**Statement**: The delivery-platform unit must not implement, validate, or enforce any business rule that belongs to application units (platform-core, resume-document, interview-runtime, etc.). Its smoke tests verify reachability and contract compliance, not business correctness.

**Rationale**: Business logic testing belongs to the owning unit. Delivery-platform tests infrastructure and deployment mechanics only.

**Scope**: Smoke test assertions, integration test scope.

**Pass criterion**: Smoke tests assert only HTTP status codes, response structure presence, and health contract compliance — never business-specific field values.

**Fail criterion**: A smoke test asserts `response.body.resume.title == "expected value"` or validates business-specific calculations.

---

## Review

This artifact defines 32 business rules across 7 categories: container build (6), OIDC/IAM (5), secret management (3), CI gate sequencing (4), smoke harness (3), rollback (4), IaC (3), observability (2), and boundary enforcement (2). Each rule includes a precise statement, rationale, enforcement scope, testable pass criterion, and testable fail criterion. Rules cover authorization boundaries (BR-DP-07 through BR-DP-11), data validation (BR-DP-05, BR-DP-12), state machine transitions (BR-DP-15 deployment pipeline ordering), concurrency (BR-DP-27), idempotency (BR-DP-25 rollback without rebuild), and security (BR-DP-02, BR-DP-03, BR-DP-08, BR-DP-10).

**Verdict**: READY — Opus 4.6 max quality pass
