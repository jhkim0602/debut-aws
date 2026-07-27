# Domain Entities — delivery-platform

## Upstream Coverage

| Artifact | Reference Path |
|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` — UoW-14 |
| Requirements | `inception/requirements-analysis/requirements.md` — NFR-OPS, NFR-SEC, NFR-REL |
| Components | `inception/application-design/components.md` — U8 delivery-platform |
| Component Methods | `inception/application-design/component-methods.md` — U8 methods |
| Services | `inception/application-design/services.md` — S1-S5 deployment topology |
| Delivery Plan | `inception/delivery-planning/delivery-plan.md` |

---

## Overview

UoW-14 (`delivery-platform`) is a `kind: packaging` unit. It owns zero database tables, zero runtime HTTP endpoints, and zero persistent processes. Its domain is the delivery pipeline itself: the files, configurations, IaC constructs, and automation scripts that define how the five platform services (S1-S5) are built, tested, deployed, observed, and rolled back.

All entities below are **file-system artifacts** materialized as YAML, HCL/TypeScript (CDK), shell scripts, or Dockerfile instructions. They are version-controlled alongside application code but never imported by application code at compile time.

---

## Entity Catalog

### E-DP-01. DockerComposeStack

The root `docker-compose.yml` and optional profile overlays that define the local development and CI integration environment.

**Materialized as**: `docker-compose.yml`, `docker-compose.test.yml`

| Property | Type | Constraint | Notes |
|---|---|---|---|
| `version` | literal `"3.9"` | REQUIRED | Compose specification 3.9 |
| `services` | Map<ServiceName, ComposeServiceDef> | min 7 entries | See E-DP-02 |
| `networks.platform-net` | NetworkDef | driver: bridge | Single shared network |
| `volumes` | Map<VolumeName, VolumeDef> | named volumes only | `pgdata`, `redisdata`, `localstack-data` |

**Overlay strategy**:
- `docker-compose.yml` — local development (hot reload, host ports exposed)
- `docker-compose.test.yml` — CI smoke (pre-built images from ECR/local registry, no host ports except health probe)

---

### E-DP-02. ComposeServiceDef

One containerized service entry within the Docker Compose stack.

| Property | Type | Constraint | Notes |
|---|---|---|---|
| `image` | string | `{registry}/{name}:{tag}` or build context | Never `latest` in test overlay |
| `build.context` | path | relative to repo root | null for infra deps |
| `build.dockerfile` | path | relative to context | e.g., `Dockerfile.dev` |
| `build.target` | string? | multi-stage target | `development` or `production` |
| `build.args` | Map<string, string> | ENV, VERSION | injected at build time |
| `ports` | List<string> | `"{host}:{container}"` | dev only; test overlay omits host binding |
| `environment` | Map<string, string> | REQUIRED | non-secret env vars |
| `env_file` | List<path> | `.env.local` reference | secrets for local dev only |
| `healthcheck.test` | List<string> | CMD form | e.g., `["CMD", "curl", "-f", "http://localhost:4000/health"]` |
| `healthcheck.interval` | duration | `10s` | |
| `healthcheck.timeout` | duration | `5s` | |
| `healthcheck.retries` | int | 3-5 | |
| `healthcheck.start_period` | duration | `15s`-`45s` | varies by service startup time |
| `depends_on` | Map<ServiceName, {condition}> | `service_healthy` | never `service_started` for app services |
| `networks` | List<string> | `["platform-net"]` | all services same network |
| `volumes` | List<string> | bind mounts for dev; named for infra | e.g., `./packages/platform-api:/app` |
| `deploy.resources.limits` | ResourceSpec | memory, cpus | local resource caps |
| `restart` | enum | `unless-stopped` (infra), `no` (app-dev) | |

**Service catalog (7 required + 1 optional)**:

| Service Name | Kind | Image Source | Exposed Port | Health Path | Depends On |
|---|---|---|---|---|---|
| `postgres` | infra | `postgres:16.4-alpine` | 5432 | `pg_isready -U platform` | — |
| `redis` | infra | `redis:7.4-alpine` | 6379 | `redis-cli ping` | — |
| `localstack` | infra | `localstack/localstack:3.8` | 4566 | `curl localhost:4566/_localstack/health` | — |
| `platform-api` | app | build `./packages/platform-api` | 4000 | `/health` | postgres, redis |
| `interview-runtime` | app | build `./services/interview-runtime` | 8000 | `/health` | postgres, redis |
| `web-shell` | app | build `./packages/web-shell` | 3000 | `/api/health` | platform-api |
| `otel-collector` | observability | `otel/opentelemetry-collector-contrib:0.108.0` | 4317 (gRPC), 4318 (HTTP) | `wget --spider localhost:13133` | — |
| `crawler-task` | app (oneshot) | build `./services/crawler-task` | — | exit code 0 | postgres, localstack |

---

### E-DP-03. ContainerBuildContract

The interface specification every application service image must satisfy. Enforced by the `scripts/verify-build-contract.sh` script and the CI `smoke-test` job.

| Property | Type | Constraint | Enforcement |
|---|---|---|---|
| `baseImage` | string | `node:22-alpine` (JS) or `python:3.12-slim` (Py) | Dockerfile FROM line |
| `buildArg.ENV` | enum: `development` \| `production` | REQUIRED ARG | Dockerfile `ARG ENV` |
| `buildArg.VERSION` | string(12) | Git SHA short hash | Dockerfile `ARG VERSION` |
| `buildArg.BUILD_TIMESTAMP` | ISO 8601 | UTC build time | OCI label |
| `exposedPort` | int(1) | exactly one EXPOSE | Dockerfile `EXPOSE` directive |
| `healthEndpoint` | string | `/health` or `/healthz` | Returns `{"status":"ok","version":"<VERSION>"}` in <2s |
| `entrypoint` | List<string> | exec form only, no shell form | `ENTRYPOINT ["node","dist/main.js"]` |
| `user` | string | non-root UID >= 1000 | `USER 1000:1000` |
| `readonlyRootFs` | boolean | `true` | ECS `readonlyRootFilesystem: true` |
| `writablePaths` | List<string> | explicit, max 3 | `/tmp`, `/app/logs` only |
| `sigTermGracePeriod` | int(seconds) | 10-30 | `stopGracePeriod` in Compose; `stopTimeout` in ECS |
| `maxImageSize` | int(MB) | <=500 (JS), <=800 (Py) | CI gate rejects oversized |
| `noSecrets` | assertion | zero secrets in image layers | `docker history --no-trunc` scan |
| `ociLabels` | Map<string,string> | org.opencontainers.image.* | source, revision, created, vendor |

**Per-service contract values**:

| Service | Base | Port | Grace(s) | Max Size(MB) | Writable |
|---|---|---|---|---|---|
| `platform-api` | node:22-alpine | 4000 | 15 | 450 | /tmp |
| `interview-runtime` | python:3.12-slim | 8000 | 30 | 750 | /tmp, /app/.cache |
| `web-shell` | node:22-alpine | 3000 | 10 | 400 | /tmp |
| `ai-job-worker` | python:3.12-slim | — (no HTTP) | 60 | 800 | /tmp, /app/.cache |
| `crawler-task` | python:3.12-slim | — (no HTTP) | 30 | 600 | /tmp |

---

### E-DP-04. IaCModuleCatalog (AWS CDK TypeScript)

Each CDK construct is a self-contained module with typed props (input) and exported attributes (output). Modules are composed in a single `CdkPlatformStack`.

| Module Name | Kind | Props Interface | Outputs | Depends On |
|---|---|---|---|---|
| `NetworkConstruct` | NETWORK | `NetworkProps` | vpcId, publicSubnetIds, privateSubnetIds, sgIds | — |
| `DataConstruct` | DATA | `DataProps` | rdsEndpoint, rdsSecretArn, cacheEndpoint | NetworkConstruct |
| `IamConstruct` | IAM | `IamProps` | taskExecRoleArns, taskRoleArns, deployRoleArn, oidcProviderArn | — |
| `ComputeConstruct` | COMPUTE | `ComputeProps` | clusterArn, serviceArns, taskDefArns, albDnsName | NetworkConstruct, DataConstruct, IamConstruct |
| `CdnConstruct` | CDN | `CdnProps` | distributionId, distributionDomain | ComputeConstruct |
| `ObservabilityConstruct` | OBSERVABILITY | `ObservabilityProps` | dashboardArn, alarmArns, logGroupNames | ComputeConstruct |
| `QueueConstruct` | MESSAGING | `QueueProps` | queueUrls, dlqUrls, dlqAlarmArns | IamConstruct |
| `SchedulerConstruct` | SCHEDULING | `SchedulerProps` | ruleArns | QueueConstruct, ComputeConstruct |

**Props interface example (typed):**

```typescript
interface NetworkProps {
  readonly accountId: string;              // AWS account - never hardcoded
  readonly region: string;                 // e.g., "us-east-1"
  readonly vpcCidr: string;               // e.g., "10.0.0.0/16"
  readonly azCount: 2 | 3;               // availability zones
  readonly enableNatGateway: boolean;     // single NAT for cost
  readonly tags: Record<string, string>;  // cost allocation tags
}

interface ComputeProps {
  readonly vpcId: string;
  readonly privateSubnetIds: string[];
  readonly securityGroupIds: { app: string; db: string; cache: string };
  readonly ecrRepositoryArns: string[];
  readonly taskExecRoleArn: string;
  readonly taskRoles: Record<ServiceName, string>; // per-service task role
  readonly imageTag: string;              // Git SHA
  readonly desiredCounts: Record<ServiceName, number>;
  readonly cpu: Record<ServiceName, 256 | 512 | 1024 | 2048>;
  readonly memory: Record<ServiceName, 512 | 1024 | 2048 | 4096>;
  readonly healthCheckGracePeriod: Record<ServiceName, number>;
  readonly tags: Record<string, string>;
}
```

---

### E-DP-05. OIDCTrustBoundary

The GitHub Actions OIDC federation and IAM role configuration for CI/CD credential-free deployment.

| Property | Type | Constraint | Notes |
|---|---|---|---|
| `oidcProviderArn` | ARN | `arn:aws:iam::{account}:oidc-provider/token.actions.githubusercontent.com` | Created once |
| `oidcAudience` | literal | `"sts.amazonaws.com"` | REQUIRED in trust policy |
| `deployRole.arn` | ARN | `arn:aws:iam::{account}:role/github-actions-deploy` | Assume via OIDC |
| `deployRole.maxSession` | int(seconds) | 3600 | 1 hour max |
| `deployRole.trustConditions` | Map | StringEquals + StringLike | See below |
| `deployRole.permissionBoundary` | ARN | `arn:aws:iam::{account}:policy/deploy-boundary` | Prevents privilege escalation |
| `readOnlyRole.arn` | ARN | `arn:aws:iam::{account}:role/github-actions-readonly` | PR workflows |
| `readOnlyRole.maxSession` | int(seconds) | 900 | 15 minutes |

**Trust conditions (deploy role)**:
```json
{
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
  },
  "StringLike": {
    "token.actions.githubusercontent.com:sub": "repo:{org}/{repo}:ref:refs/heads/{protected-branch}"
  }
}
```

**Trust conditions (read-only role)**:
```json
{
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
  },
  "StringLike": {
    "token.actions.githubusercontent.com:sub": "repo:{org}/{repo}:*"
  }
}
```

---

### E-DP-06. IAMRoleCatalog

All IAM roles with their exact policy boundaries. One role per purpose, never shared.

| Role Name | Purpose | Principal | Key Permissions | Denied |
|---|---|---|---|---|
| `ecs-task-execution` | Pull ECR images, write CW logs, read secrets | ECS service | ecr:GetAuthorizationToken, ecr:BatchGetImage, logs:CreateLogStream, logs:PutLogEvents, secretsmanager:GetSecretValue (scoped ARNs) | iam:*, s3:* |
| `platform-api-task` | App permissions for S2 | ECS task (S2) | s3:GetObject/PutObject (asset bucket), sqs:SendMessage (job queue), bedrock:InvokeModel, cognito-idp:AdminGetUser | iam:*, ec2:*, rds:* |
| `interview-runtime-task` | App permissions for S3 | ECS task (S3) | bedrock:InvokeModelWithResponseStream, transcribe:StartStreamTranscription, polly:SynthesizeSpeech, s3:GetObject | iam:*, sqs:*, rds:* |
| `ai-job-worker-task` | App permissions for S4 | ECS task (S4) | sqs:ReceiveMessage/DeleteMessage (job queue), sqs:SendMessage (DLQ), bedrock:InvokeModel, s3:GetObject/PutObject | iam:*, ec2:*, cognito:* |
| `crawler-task-role` | App permissions for S5 | ECS task (S5) | s3:PutObject (content bucket), bedrock:InvokeModel (optional enrichment) | iam:*, sqs:*, cognito:* |
| `github-actions-deploy` | CI/CD deployment | GitHub OIDC | ecs:UpdateService/DescribeServices, ecr:PutImage, cloudformation:*, s3:PutObject (state), sts:AssumeRole | iam:CreateRole/AttachRolePolicy (boundary enforced) |
| `github-actions-readonly` | PR validation | GitHub OIDC | ecs:Describe*, ecr:Describe*, cloudformation:Describe*, s3:GetObject (state) | Any mutating action |

---

### E-DP-07. CIPipelineDefinition

The GitHub Actions workflow structure. Defined in `.github/workflows/`.

**Workflow files**:

| File | Trigger | Purpose |
|---|---|---|
| `ci.yml` | push (protected branch), pull_request | Full pre-merge gate |
| `deploy.yml` | workflow_call from ci.yml | Shared environment deployment |
| `rollback.yml` | workflow_dispatch | Manual rollback trigger |
| `drift-detect.yml` | schedule (weekly) | IaC drift detection |
| `security-baseline.yml` | schedule (daily) | Dependency vulnerability refresh |

**Job dependency graph (ci.yml)**:

```
Stage 1 (parallel):
  [install-lint-typecheck] ─┐
  [unit-test]              ─┤
                            │
Stage 2 (parallel, needs Stage 1):
  [integration-test]       ─┤
  [security-scan]          ─┤
                            │
Stage 3 (needs Stage 2):
  [build-push-images]      ─┤
                            │
Stage 4 (needs Stage 3):
  [compose-smoke-test]     ─┤
                            │
Stage 5 (needs Stage 4, environment gate):
  [deploy-shared]          ─┤
                            │
Stage 6 (needs Stage 5):
  [post-deploy-smoke]      ─┤
                            │
Stage 7 (needs Stage 6 on failure):
  [auto-rollback]
```

**Job specification table**:

| Job Name | Runner | Timeout | Key Steps | Outputs |
|---|---|---|---|---|
| `install-lint-typecheck` | ubuntu-24.04 | 10min | pnpm install --frozen-lockfile, format:check, lint, tsc --noEmit | — |
| `unit-test` | ubuntu-24.04 | 15min | vitest --coverage, coverage gate per workload, ratchet check | coverage-report artifact |
| `integration-test` | ubuntu-24.04 | 20min | testcontainers start, pnpm test:integration, testcontainers teardown | — |
| `security-scan` | ubuntu-24.04 | 15min | semgrep, snyk test, license-checker, syft SBOM, baseline filter | sbom.json artifact |
| `build-push-images` | ubuntu-24.04 | 20min | OIDC assume, docker buildx (5 services), ECR push, digest verify | image-tags output |
| `compose-smoke-test` | ubuntu-24.04 | 10min | docker compose -f test up, health wait, smoke script, compose down | — |
| `deploy-shared` | ubuntu-24.04 | 15min | OIDC assume, CDK deploy, ECS update-service, wait stable | deployed-task-defs output |
| `post-deploy-smoke` | ubuntu-24.04 | 5min | smoke script --env SHARED_AWS | — |
| `auto-rollback` | ubuntu-24.04 | 10min | load prev stable task defs, ECS update-service, wait stable, verify | rollback-outcome output |

---

### E-DP-08. TestcontainersFixture

The programmatic test infrastructure for integration tests, replacing Docker Compose in CI test isolation.

| Fixture Name | Container Image | Exposed Resource | Lifecycle | Used By |
|---|---|---|---|---|
| `PostgresFixture` | `postgres:16.4-alpine` | JDBC/pg connection URL | per test-suite session | platform-api, interview-runtime |
| `RedisFixture` | `redis:7.4-alpine` | redis:// URL | per test-suite session | platform-api |
| `LocalStackFixture` | `localstack/localstack:3.8` | http://localhost:{port} | per test-suite session | platform-api (S3, SQS) |
| `OtelCollectorFixture` | `otel/opentelemetry-collector-contrib:0.108.0` | gRPC 4317, HTTP 4318 | per test-suite session | all services (trace assertion) |

**Fixture contract (TypeScript)**:

```typescript
interface TestFixture<T> {
  start(): Promise<T>;                    // Returns connection info
  stop(): Promise<void>;                  // Graceful teardown
  reset(): Promise<void>;                 // Truncate data between tests
  isHealthy(): Promise<boolean>;          // Container health check
  getConnectionConfig(): T;               // Type-safe connection info
}

interface PostgresFixtureConfig {
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  connectionString: string;
  maxConnections: number;                 // Default 10 for tests
}
```

---

### E-DP-09. SmokeTestManifest

Declarative definition of all smoke test cases, consumed by `scripts/smoke-test.sh`.

| Property | Type | Constraint |
|---|---|---|
| `manifest.version` | literal `"1.0"` | Schema version |
| `manifest.suites` | Map<SuiteName, SmokeTestSuite> | `minimal`, `full` |
| `suite.targetEnv` | enum | `LOCAL_COMPOSE` \| `SHARED_AWS` |
| `suite.baseUrl` | string | from env var `SMOKE_TARGET_URL` or localhost |
| `suite.timeoutSeconds` | int | 120 (compose), 60 (shared) |
| `suite.exitOnFirstGatingFailure` | boolean | true (deploy), false (local) |
| `suite.cases` | List<SmokeTestCase> | ordered execution |

**SmokeTestCase schema**:

| Field | Type | Notes |
|---|---|---|
| `id` | string | `smoke-{nn}` |
| `name` | string | human-readable |
| `kind` | enum | `HEALTH` \| `AUTH` \| `CRITICAL_PATH` \| `ROLLBACK_VERIFY` |
| `method` | HTTP method | GET, POST |
| `path` | string | relative to baseUrl |
| `headers` | Map<string,string>? | e.g., `Authorization: Bearer {token}` |
| `body` | JSON? | POST body |
| `expectedStatus` | int | 200, 401, etc. |
| `expectedBodyContains` | string? | substring match |
| `expectedBodyJson` | JSONPath assertion? | e.g., `$.status == "ok"` |
| `isGating` | boolean | true = deployment stops on failure |
| `maxResponseMs` | int | response time SLA |

**Smoke cases (22 total)**:

| ID | Kind | Service | Path | Expected | Gating |
|---|---|---|---|---|---|
| smoke-01 | HEALTH | platform-api | GET /health | 200, `{"status":"ok"}` | YES |
| smoke-02 | HEALTH | interview-runtime | GET /health | 200, `{"status":"ok"}` | YES |
| smoke-03 | HEALTH | web-shell | GET /api/health | 200 | YES |
| smoke-04 | HEALTH | otel-collector | GET /13133 | 200 | NO |
| smoke-05 | AUTH | platform-api | GET /api/v1/me (no token) | 401 | YES |
| smoke-06 | AUTH | platform-api | GET /api/v1/me (valid token) | 200 | YES |
| smoke-07 | AUTH | interview-runtime | POST /api/v1/sessions (no token) | 401 | YES |
| smoke-08 | CRITICAL_PATH | platform-api | GET /api/v1/profile | 200 | YES |
| smoke-09 | CRITICAL_PATH | platform-api | GET /api/v1/resumes | 200 | YES |
| smoke-10 | CRITICAL_PATH | platform-api | GET /api/v1/cover-letters | 200 | YES |
| smoke-11 | CRITICAL_PATH | platform-api | GET /api/v1/portfolios | 200 | YES |
| smoke-12 | CRITICAL_PATH | platform-api | GET /api/v1/job-postings | 200 | YES |
| smoke-13 | CRITICAL_PATH | platform-api | GET /api/v1/communities | 200 | YES |
| smoke-14 | CRITICAL_PATH | web-shell | GET / | 200, contains `<html` | YES |
| smoke-15 | CRITICAL_PATH | web-shell | GET /career/resume | 200 | YES |
| smoke-16 | CRITICAL_PATH | web-shell | GET /career/portfolio | 200 | YES |
| smoke-17 | CRITICAL_PATH | web-shell | GET /community | 200 | YES |
| smoke-18 | CRITICAL_PATH | platform-api | GET /api/v1/jobs/status | 200 | NO |
| smoke-19 | CRITICAL_PATH | platform-api | WS /ws/workspace (upgrade) | 101 | NO |
| smoke-20 | ROLLBACK_VERIFY | platform-api | GET /health (version check) | 200, version matches rollback target | YES |
| smoke-21 | ROLLBACK_VERIFY | interview-runtime | GET /health (version check) | 200, version matches | YES |
| smoke-22 | ROLLBACK_VERIFY | web-shell | GET /api/health (version check) | 200, version matches | YES |

---

### E-DP-10. RollbackManifest

Configuration for the automated and manual rollback procedure.

| Property | Type | Constraint |
|---|---|---|
| `triggers` | List<enum> | `SMOKE_FAILURE`, `HEALTH_ALARM`, `MANUAL_DISPATCH` |
| `strategy` | enum | `ECS_PREVIOUS_TASK_DEF` |
| `services` | List<ServiceName> | S1, S2, S3 (user-facing only; S4/S5 do not require immediate rollback) |
| `stableStateSource` | string | S3 `s3://{bucket}/deployments/last-stable.json` |
| `maxRollbackDuration` | int(seconds) | 600 |
| `verificationSuite` | string | `smoke-manifest.suites.minimal` |
| `notificationTargets` | List<string> | SNS topic ARN, Slack webhook URL |
| `auditDestination` | string | S3 `s3://{bucket}/deployments/audit/` |
| `requiredHumanApproval` | boolean | false (auto), true (manual override) |

**Stable state record (`last-stable.json`)**:

```typescript
interface StableDeploymentRecord {
  readonly deployedAt: string;              // ISO 8601
  readonly imageTag: string;               // Git SHA (12 chars)
  readonly taskDefinitionArns: Record<ServiceName, string>;
  readonly deployedBy: string;             // GitHub Actions run URL
  readonly smokeResult: "PASS";            // Only PASS records are stable
  readonly cdkOutputHash: string;          // Hash of CDK outputs for drift detection
}
```

---

### E-DP-11. ObservabilityBootstrapSpec

The initial observability infrastructure created during first CDK deployment (idempotent).

| Resource Type | Name Pattern | Configuration |
|---|---|---|
| Log Group | `/aws/ecs/{service-name}` | retention: 30 days, encryption: AWS-managed KMS |
| Log Group | `/aws/alb/platform` | retention: 90 days |
| Metric Filter | `{service}-error-count` | Pattern: `{ $.level = "error" }` -> Metric: `ErrorCount` |
| Metric Filter | `{service}-latency-p99` | Pattern: `{ $.duration_ms > 0 }` -> Metric: `RequestDuration` |
| Alarm | `{service}-high-error-rate` | ErrorCount > 10 in 5min -> SNS |
| Alarm | `{service}-unhealthy` | HealthyHostCount < 1 for 2 consecutive periods -> SNS |
| Alarm | `dlq-depth` | ApproximateNumberOfMessagesVisible > 5 -> SNS |
| Alarm | `rds-cpu-high` | CPUUtilization > 80% for 3 periods -> SNS |
| Alarm | `rds-connections-high` | DatabaseConnections > 80% max -> SNS |
| Dashboard | `PlatformOverview` | Widgets: error rates, latency p50/p95/p99, healthy tasks, DLQ depth, RDS metrics |
| Dashboard | `DeploymentHistory` | Widgets: deployment count, rollback count, deploy duration, last stable version |
| SNS Topic | `platform-alerts` | Subscriptions: email (initial), future: PagerDuty/Slack |
| SNS Topic | `deployment-notifications` | CI/CD events, rollback triggers |

**OTel Collector pipeline configuration**:

| Pipeline | Receivers | Processors | Exporters |
|---|---|---|---|
| traces | otlp (gRPC 4317, HTTP 4318) | batch, resource (service.name, deploy.version) | awsxray |
| metrics | otlp, prometheus (scrape) | batch, filter (drop internal) | awsemf (CloudWatch) |
| logs | otlp | batch, resource | awscloudwatchlogs |

---

### E-DP-12. CostTaggingPolicy

All AWS resources created by IaC must carry cost allocation tags.

| Tag Key | Value Source | Required |
|---|---|---|
| `project` | literal `"aws-debut"` | YES |
| `environment` | `shared` | YES |
| `service` | `platform-api` \| `interview-runtime` \| `web-shell` \| `ai-job-worker` \| `crawler-task` \| `shared` | YES |
| `managed-by` | `cdk` | YES |
| `git-revision` | deployment image tag | YES |
| `owner` | `delivery-platform` | YES |
| `cost-center` | configurable input variable | YES |

---

## Entity Relationships

```
CIPipelineDefinition
  ├── uses ──> ContainerBuildContract (validates images)
  ├── uses ──> SmokeTestManifest (runs suites)
  ├── uses ──> OIDCTrustBoundary (assumes roles)
  ├── triggers ──> RollbackManifest (on failure)
  └── deploys ──> IaCModuleCatalog (CDK deploy)

DockerComposeStack
  ├── contains ──> ComposeServiceDef [7..8]
  ├── validates ──> ContainerBuildContract (build args, health)
  └── uses ──> SmokeTestManifest (local suite)

IaCModuleCatalog
  ├── defines ──> IAMRoleCatalog (all roles)
  ├── defines ──> OIDCTrustBoundary (provider + roles)
  ├── defines ──> ObservabilityBootstrapSpec (dashboards, alarms)
  ├── defines ──> CostTaggingPolicy (enforced on all resources)
  └── outputs ──> RollbackManifest (task def ARNs for stable record)

TestcontainersFixture
  └── mirrors ──> DockerComposeStack.services[infra] (same images, versions)
```

---

## Lifecycle State Machines

### Deployment Lifecycle

```
                 ┌─────────────┐
                 │  IDLE       │
                 └──────┬──────┘
                        │ CI triggered
                        v
                 ┌─────────────┐
                 │  GATING     │──── fail ───> [IDLE] (PR blocked)
                 └──────┬──────┘
                        │ all gates pass
                        v
                 ┌─────────────┐
                 │  BUILDING   │──── fail ───> [IDLE] (build error)
                 └──────┬──────┘
                        │ images pushed
                        v
                 ┌─────────────┐
                 │  SMOKE_LOCAL│──── fail ───> [IDLE] (compose smoke fail)
                 └──────┬──────┘
                        │ smoke pass
                        v
                 ┌─────────────┐
                 │  AWAITING   │ (human approval gate)
                 │  APPROVAL   │
                 └──────┬──────┘
                        │ approved
                        v
                 ┌─────────────┐
                 │  DEPLOYING  │──── fail ───> [ROLLING_BACK]
                 └──────┬──────┘
                        │ services stable
                        v
                 ┌─────────────┐
                 │  SMOKE_PROD │──── fail ───> [ROLLING_BACK]
                 └──────┬──────┘
                        │ smoke pass
                        v
                 ┌─────────────┐
                 │  STABLE     │ (record last-stable.json)
                 └─────────────┘

                 ┌──────────────┐
                 │ ROLLING_BACK │──── success ──> [ROLLED_BACK]
                 └──────┬───────┘
                        │ failure
                        v
                 ┌──────────────┐
                 │ ROLLBACK_    │ (page on-call, manual intervention)
                 │ INCOMPLETE   │
                 └──────────────┘
```

### Container Image Lifecycle

```
  [SOURCE] ──build──> [BUILT] ──push──> [IN_ECR] ──deploy──> [RUNNING]
                         │                   │
                         │ scan fail         │ tag expires (90d retention)
                         v                   v
                     [REJECTED]          [EXPIRED/DELETED]
```

---

## Invariants

| ID | Statement | Enforcement Point |
|---|---|---|
| INV-DP-01 | Every running container image tag traces to exactly one Git commit SHA | ContainerBuildContract + ECR tag immutability |
| INV-DP-02 | At most one concurrent deployment to the shared environment at any time | GitHub Actions concurrency group |
| INV-DP-03 | The `last-stable.json` record is written only after post-deploy smoke passes | deploy workflow step ordering + conditional |
| INV-DP-04 | No IAM role has `Resource: "*"` without a service-specific condition key | CDK assertion test + security-scan job |
| INV-DP-05 | Testcontainers fixture images exactly match Docker Compose infra images (major.minor) | Shared `INFRA_VERSIONS` constant file |
| INV-DP-06 | Every secret consumed by ECS tasks has a corresponding secretsmanager:GetSecretValue grant scoped to its ARN | CDK assertion test |
| INV-DP-07 | Rollback target always exists (first deploy seeds initial stable record) | CDK custom resource on first deploy |
| INV-DP-08 | All IaC modules accept `accountId` and `region` as props — never hardcoded | CDK construct contract (TypeScript compiler enforces) |
| INV-DP-09 | Smoke test manifest covers all HEALTH endpoints for all deployed services | Manifest completeness check in CI |
| INV-DP-10 | No CI job has access to the deploy role except the `deploy-shared` job running on the protected branch | OIDC trust policy `sub` condition |

---

## Review

This artifact catalogs all delivery-platform entities as file-system artifacts (Docker Compose definitions, CDK constructs, CI workflow jobs, IAM role catalog, smoke/rollback manifests, observability bootstrap, testcontainers fixtures, and cost tagging policy). Each entity has typed properties, constraints, and enforcement points. Relationships between entities are explicit. Lifecycle state machines cover deployment and container image flows. Ten invariants define what the system must always maintain.

**Verdict**: READY — Opus 4.6 max quality pass
