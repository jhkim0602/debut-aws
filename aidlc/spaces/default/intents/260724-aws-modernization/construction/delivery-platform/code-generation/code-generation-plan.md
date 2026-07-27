# Code Generation Plan — delivery-platform

## Upstream Traceability

| Artifact | Path |
|---|---|
| Unit of Work | `inception/units-generation/unit-of-work.md` UoW-14 |
| Domain Entities | `construction/delivery-platform/functional-design/domain-entities.md` |
| Security Design | `construction/delivery-platform/nfr-design/security-design.md` |
| Tech Stack Decisions | `construction/delivery-platform/nfr-requirements/tech-stack-decisions.md` |
| Deployment Architecture | `construction/delivery-platform/infrastructure-design/deployment-architecture.md` |
| Shared Infrastructure | `construction/delivery-platform/infrastructure-design/shared-infrastructure.md` |
| CI/CD Pipeline | `construction/delivery-platform/infrastructure-design/cicd-pipeline.md` |
| Monitoring Design | `construction/delivery-platform/infrastructure-design/monitoring-design.md` |

## Gap Analysis

### Existing Code State (`/packages/infra/`)

The existing infra package is a minimal scaffold with:
- `bin/app.ts` — Two stacks (WalkingSkeletonStack, FullStack) in a single file
- `lib/walking-skeleton-stack.ts` — Basic VPC+RDS+Cognito+ECS with minimal security
- `lib/full-stack.ts` — Flat monolithic stack with all resources in one file
- `lib/constructs/fargate-service.ts` — Simple reusable construct (no security hardening)
- No tests, no vitest config, no cdk-nag, no coverage
- No OIDC/IAM role separation, no permission boundaries
- No ElastiCache, no VPC endpoints, no WAF, no CloudWatch alarms
- No ECR repositories (uses public registry placeholders)
- `package.json` — missing vitest, cdk-nag, @types/jest dependencies
- Region hardcoded to `ap-northeast-2` (design specifies `us-east-1`)

### Required Transformation

Replace the monolithic flat stacks with modular CDK constructs per `E-DP-04 IaCModuleCatalog`. Add cdk-nag compliance, security hardening, OIDC roles, observability, and comprehensive tests.

---

## Implementation Steps

### Phase A: Package Setup and Dependencies

- [x] **A1.** Update `packages/infra/package.json`:
  - Add `cdk-nag` (exact pin) to dependencies
  - Add `vitest`, `@vitest/coverage-v8` to devDependencies
  - Add `test`, `test:coverage` scripts
  - Rename package to `@aws-debut/delivery-platform`
  - Pin `aws-cdk-lib` to exact version (e.g., `2.175.3`)
  - **Traces**: E-DP-04 (IaCModuleCatalog), tech-stack-decisions.md section 2.1/2.4

- [x] **A2.** Create `packages/infra/vitest.config.ts`:
  - Configure vitest with TypeScript, coverage thresholds (80% lines)
  - Include `lib/**/*.ts` in coverage, exclude `bin/`, `node_modules/`, `cdk.out/`
  - **Traces**: tech-stack-decisions.md section 5.1, SAC-007~SAC-017

- [x] **A3.** Update `packages/infra/tsconfig.json`:
  - Add `test/` to `include` array for test file compilation
  - **Traces**: tech-stack-decisions.md section 1

- [x] **A4.** Update `packages/infra/cdk.json`:
  - Change app command to use correct entry point
  - Add CDK context flags for cdk-nag integration
  - **Traces**: E-DP-04, security-design.md section 1.2

### Phase B: CDK Construct Modules (Modular Architecture)

- [x] **B1.** Create `packages/infra/lib/constructs/network-construct.ts` (NetworkConstruct):
  - VPC with 2 AZs, public/private/isolated subnets per shared-infrastructure.md section 1
  - Single NAT Gateway in AZ-a (cost optimization)
  - VPC Flow Logs to CloudWatch (REJECT traffic)
  - 9 VPC endpoints (S3 gateway + 8 interface endpoints) per shared-infrastructure.md section 10
  - Typed `NetworkProps` interface with `accountId`, `region`, `vpcCidr`, `azCount`
  - No hardcoded CIDR/ARNs — all via props
  - **Traces**: E-DP-04 NetworkConstruct, shared-infrastructure.md section 1/10, INV-DP-08

- [x] **B2.** Create `packages/infra/lib/constructs/security-construct.ts` (SecurityConstruct):
  - All security groups per shared-infrastructure.md section 9 (sg-alb, sg-ecs-web, sg-ecs-api, sg-ecs-interview, sg-ecs-worker, sg-ecs-crawler, sg-rds, sg-redis, sg-vpc-endpoints)
  - Security group rules as specified (no 0.0.0.0/0 to RDS/Redis)
  - **Traces**: shared-infrastructure.md section 9, SAC-016

- [x] **B3.** Create `packages/infra/lib/constructs/iam-construct.ts` (IamConstruct):
  - GitHub OIDC provider for `token.actions.githubusercontent.com`
  - `github-actions-deploy` role with trust policy per security-design.md section 2.2
  - `github-actions-readonly` role with 15-min session
  - `deploy-boundary` permission boundary policy (denies iam:CreateRole without boundary)
  - Per-service ECS task execution roles (`ecs-task-exec-{service}`)
  - Per-service ECS task roles per infrastructure-services.md section 12.2
  - EventBridge scheduler execution role
  - All roles accept `accountId`/`region` as props — no hardcoded ARNs
  - **Traces**: E-DP-05, E-DP-06, security-design.md sections 1.1/2.1/2.2, INV-DP-04/INV-DP-08

- [x] **B4.** Create `packages/infra/lib/constructs/data-construct.ts` (DataConstruct):
  - RDS PostgreSQL 16.x instance per shared-infrastructure.md section 3
    - `db.t4g.medium`, isolated subnets, encryption at rest/in-transit
    - 7-day backup retention, Performance Insights, deletion protection
    - Custom parameter group (log_statement=ddl, shared_preload_libraries=pg_stat_statements)
    - Credentials from Secrets Manager with 30-day rotation
    - `PubliclyAccessible: false`
  - ElastiCache Redis 7.x per shared-infrastructure.md section 4
    - `cache.t4g.micro`, single node, isolated subnets
    - Encryption at rest + in-transit (TLS required)
    - AUTH token from Secrets Manager
  - **Traces**: E-DP-04 DataConstruct, infrastructure-services.md sections 1/2, SAC-012

- [x] **B5.** Create `packages/infra/lib/constructs/storage-construct.ts` (StorageConstruct):
  - 3 S3 buckets per shared-infrastructure.md section 5:
    - Static assets bucket (CloudFront OAC, CORS, BlockPublicAccess.BLOCK_ALL)
    - Deployment audit bucket (versioned, lifecycle 90d artifacts / 7d rollback)
    - ALB access logs bucket (30-day lifecycle)
  - All buckets enforce `aws:SecureTransport` condition
  - 5 ECR repositories per infrastructure-services.md section 5
    - Tag immutability IMMUTABLE, enhanced scanning, lifecycle policy (keep 10, expire untagged 7d)
  - **Traces**: E-DP-04, infrastructure-services.md sections 4/5, SAC-011/SAC-013, INV-DP-01

- [x] **B6.** Create `packages/infra/lib/constructs/compute-construct.ts` (ComputeConstruct):
  - ECS Fargate cluster `platform-cluster` with Container Insights
  - 5 service task definitions per deployment-architecture.md section 3:
    - S1 web: 512 CPU/1024 MB, port 3000, min 1/max 4
    - S2 platform-api: 1024 CPU/2048 MB, port 4000, min 1/max 1 (stop-before-start)
    - S3 interview-runtime: 1024 CPU/2048 MB, port 8000, min 1/max 3
    - S4 ai-job-worker: 512 CPU/1024 MB, no port, min 0/max 3
    - S5 crawler-task: 512 CPU/1024 MB, no port, one-shot
  - Each task definition has unique taskRoleArn and executionRoleArn (no sharing)
  - `assignPublicIp: false` on all services
  - Secrets injected via ECS `secrets` field (not `environment`)
  - ECR image references (not public registry)
  - Read-only root filesystem, non-root USER 1000
  - ADOT sidecar container for traces/metrics
  - Health checks: HTTP GET /health, 2s timeout, 10s interval
  - Auto-scaling policies per deployment-architecture.md section 7
  - ECS deployment circuit breaker enabled with rollback
  - **Traces**: E-DP-03, E-DP-04 ComputeConstruct, deployment-architecture.md sections 3/7/8, SAC-009/SAC-014/SAC-017

- [x] **B7.** Create `packages/infra/lib/constructs/edge-construct.ts` (EdgeConstruct):
  - Application Load Balancer per shared-infrastructure.md section 2:
    - Internet-facing, public subnets, HTTP/2 enabled, 300s idle timeout
    - HTTPS listener (port 443) with ACM certificate
    - HTTP listener (port 80) redirect to HTTPS
    - Path-based routing rules per deployment-architecture.md section 4.1
    - Target groups with health checks per section 4.2
    - Access logs to S3
  - CloudFront distribution per shared-infrastructure.md section 6:
    - S3 origin with OAC for `/static/*` and `/assets/*`
    - ALB origin for API/WebSocket/default
    - TLSv1.2_2021 minimum, PriceClass_100
    - redirect-to-https viewer protocol
  - WAFv2 Web ACL per infrastructure-services.md section 13:
    - AWSManagedRulesCommonRuleSet, KnownBadInputs, IpReputation
    - Rate limit 2000 req/5min/IP
    - Attached to ALB
  - **Traces**: E-DP-04, shared-infrastructure.md sections 2/6, infrastructure-services.md section 13

- [x] **B8.** Create `packages/infra/lib/constructs/queue-construct.ts` (QueueConstruct):
  - SQS `platform-job-queue` (standard, visibility 300s, retention 14d, SSE-SQS)
  - DLQ `platform-job-queue-dlq` (standard, retention 14d)
  - Redrive policy maxReceiveCount: 3
  - **Traces**: E-DP-04 QueueConstruct, infrastructure-services.md section 3

- [x] **B9.** Create `packages/infra/lib/constructs/scheduler-construct.ts` (SchedulerConstruct):
  - EventBridge Scheduler rule `crawler-daily-schedule` (cron 0 2 * * ? *)
  - Target: ECS RunTask on platform-cluster/crawler-task
  - Retry policy: 2 retries, 60s between
  - **Traces**: E-DP-04 SchedulerConstruct, infrastructure-services.md section 9

- [x] **B10.** Create `packages/infra/lib/constructs/observability-construct.ts` (ObservabilityConstruct):
  - CloudWatch Log Groups per monitoring-design.md section 1 (all with 30-day retention)
  - Metric filters per monitoring-design.md section 4
  - CloudWatch Alarms per monitoring-design.md section 3 (critical + warning)
  - Composite alarms per section 3.3
  - CloudWatch Dashboards per monitoring-design.md section 6 (PlatformOverview, Deployment)
  - SNS topics (platform-alerts-critical, platform-alerts-warning, platform-deploy-notifications)
  - **Traces**: E-DP-04/E-DP-11 ObservabilityConstruct, monitoring-design.md sections 1-7, SAC-015

- [x] **B11.** Create `packages/infra/lib/constructs/cognito-construct.ts` (CognitoConstruct):
  - User Pool `platform-user-pool` per infrastructure-services.md section 6
  - Password policy, MFA optional (TOTP), email verification
  - App client `web-shell-client` (public, PKCE)
  - Cognito domain
  - **Traces**: infrastructure-services.md section 6

### Phase C: Stack Composition and Entry Point

- [x] **C1.** Rewrite `packages/infra/lib/platform-stack.ts` (replaces `full-stack.ts`):
  - Compose all constructs from Phase B into a multi-stack deployment
  - Follow CDK stack organization per shared-infrastructure.md section 11:
    - `PlatformNetworkStack` (VPC, subnets, NAT, VPC endpoints)
    - `PlatformSecurityStack` (security groups, IAM, OIDC, permission boundary)
    - `PlatformDataStack` (RDS, ElastiCache, Secrets Manager)
    - `PlatformStorageStack` (S3 buckets, ECR repos)
    - `PlatformComputeStack` (ECS cluster, task defs, services, auto-scaling)
    - `PlatformEdgeStack` (ALB, CloudFront, WAF, ACM)
    - `PlatformObservabilityStack` (log groups, dashboards, alarms, SNS)
  - Cross-stack references via SSM or CloudFormation exports
  - cdk-nag AwsSolutions aspect applied at app level
  - **Traces**: E-DP-04, shared-infrastructure.md section 11, security-design.md section 1.2

- [x] **C2.** Update `packages/infra/bin/app.ts`:
  - Import and instantiate new multi-stack architecture
  - Keep WalkingSkeletonStack for backward compatibility (mark deprecated)
  - Remove `FullStack` import (replaced by multi-stack)
  - Apply cdk-nag `AwsSolutions` checks to all stacks
  - Region from environment with default `us-east-1`
  - Tag all stacks per CostTaggingPolicy (E-DP-12)
  - **Traces**: E-DP-04, E-DP-12, security-design.md section 1.2

- [x] **C3.** Remove `packages/infra/lib/full-stack.ts` (replaced by Phase B constructs + C1 composition)
  - **Traces**: Brownfield replacement per modular architecture requirement

### Phase D: Docker Compose and Build Contracts

- [x] **D1.** Update root `docker-compose.yml` to match E-DP-01/E-DP-02:
  - Upgrade localstack to `localstack/localstack:3.8`
  - Add services: interview-runtime (port 8000), ai-job-worker, crawler-task
  - Add `networks.platform-net` (bridge driver)
  - Add named volumes per E-DP-01
  - All app services: `depends_on` with `condition: service_healthy`
  - Match container ports to design (platform-api: 4000, not 3001)
  - Add environment variables per E-DP-02 service catalog
  - Add OTEL collector upgrade to 0.108.0
  - **Traces**: E-DP-01, E-DP-02

- [x] **D2.** Create `docker-compose.test.yml` overlay:
  - Uses pre-built images (not build context)
  - No host port bindings except health probes
  - Tighter resource limits
  - Exit-on-failure for CI usage
  - **Traces**: E-DP-01 overlay strategy

- [x] **D3.** Create `scripts/verify-build-contract.sh`:
  - Validates Dockerfile compliance per E-DP-03:
    - Correct base image, non-root USER, EXPOSE directive, exec-form ENTRYPOINT
    - No secrets in build args, max image size check
    - OCI labels present
  - **Traces**: E-DP-03, security-design.md section 5.5

### Phase E: CI/CD Pipeline

- [x] **E1.** Rewrite `.github/workflows/ci.yml` to match cicd-pipeline.md:
  - Stage 1: install-lint-typecheck + unit-test (parallel)
  - Stage 2: security-scan (CDK Nag, Snyk, Trivy, Hadolint, trufflehog, license-checker)
  - Stage 3: build-push-images (deploy branch only, OIDC credentials, ECR push, SBOM)
  - Stage 4: compose-smoke-test
  - Concurrency group `ci-${{ github.ref }}` with cancel-in-progress
  - Static credential grep check
  - `--frozen-lockfile` enforcement
  - **Traces**: E-DP-07, cicd-pipeline.md sections 2-4, security-design.md section 4

- [x] **E2.** Create `.github/workflows/deploy.yml`:
  - Trigger on workflow_run from CI (protected branch only)
  - Stage 5: deploy-shared (CDK deploy, ECS service update, wait stable)
  - Stage 6: post-deploy-smoke (health checks, TLS validation)
  - Stage 7: record-stable (last-stable.json to S3)
  - Auto-rollback on smoke failure
  - Concurrency group `deploy-shared-env`, cancel-in-progress: false
  - GitHub Environment `shared` with required reviewers
  - **Traces**: E-DP-07, cicd-pipeline.md sections 4.4-4.6/5

- [x] **E3.** Create `.github/workflows/rollback.yml`:
  - Manual workflow_dispatch trigger
  - Load `last-stable.json` from S3
  - Update ECS services to previous task definitions
  - Wait stable, run smoke verification
  - **Traces**: E-DP-10, cicd-pipeline.md section 5

- [x] **E4.** Create `.github/workflows/security-baseline.yml`:
  - Daily schedule (06:00 UTC)
  - Refresh vulnerability scan against pinned deps
  - Create GitHub Issue for new findings
  - **Traces**: cicd-pipeline.md section 10

### Phase F: Scripts and Smoke Test Harness

- [x] **F1.** Create `scripts/smoke-test.sh`:
  - Execute smoke test cases per E-DP-09 (22 cases)
  - Accept `--env LOCAL_COMPOSE|SHARED_AWS` flag
  - Gating tests exit 1 on failure
  - JSON output for CI artifact upload
  - **Traces**: E-DP-09, cicd-pipeline.md sections 4.5/5.2

- [x] **F2.** Create `scripts/rollback.sh`:
  - Read `last-stable.json` per service from S3
  - Update ECS service task definitions
  - Wait for services-stable
  - Run verification suite
  - **Traces**: E-DP-10, cicd-pipeline.md section 5.2

- [x] **F3.** Create `scripts/seed-localstack.sh`:
  - Create LocalStack S3 buckets, SQS queues
  - Seed synthetic test data
  - Used by docker-compose local dev
  - **Traces**: E-DP-01 (localstack service)

### Phase G: CDK Unit Tests (Comprehensive)

- [x] **G1.** Create `packages/infra/test/constructs/network-construct.test.ts`:
  - Test VPC creation with correct CIDR and AZ count
  - Test subnet types (public/private/isolated)
  - Test NAT Gateway count (1 for cost optimization)
  - Test VPC Flow Logs enabled
  - Test VPC endpoint creation (9 endpoints)
  - Test no internet route on isolated subnets
  - 10+ assertions
  - **Traces**: SAC-016, shared-infrastructure.md section 1

- [x] **G2.** Create `packages/infra/test/constructs/security-construct.test.ts`:
  - Test all 9 security groups created
  - Test sg-rds inbound only from sg-ecs-api, sg-ecs-interview, sg-ecs-crawler
  - Test sg-redis inbound only from sg-ecs-api, sg-ecs-interview
  - Test no 0.0.0.0/0 inbound on RDS/ElastiCache security groups
  - Test ALB security group allows 443/80 from 0.0.0.0/0
  - 10+ assertions
  - **Traces**: SAC-016, shared-infrastructure.md section 9

- [x] **G3.** Create `packages/infra/test/constructs/iam-construct.test.ts`:
  - Test OIDC provider created with correct URL and audience
  - Test deploy role trust policy has exact `sub` condition (no wildcard) [SAC-007]
  - Test deploy role has permission boundary attached [SAC-008]
  - Test read-only role has 15-min session
  - Test no task role has `Resource: "*"` without Condition [SAC-010]
  - Test boundary denies iam:CreateRole without boundary condition
  - Test unique task roles per service (5 distinct roles) [SAC-009]
  - 12+ assertions
  - **Traces**: SAC-007/008/009/010, security-design.md sections 1.1/2.2

- [x] **G4.** Create `packages/infra/test/constructs/data-construct.test.ts`:
  - Test RDS StorageEncrypted: true [SAC-012]
  - Test RDS PubliclyAccessible: false [SAC-012]
  - Test RDS backup retention 7 days
  - Test RDS deletion protection enabled
  - Test RDS in isolated subnets
  - Test ElastiCache encryption at-rest and in-transit
  - Test Secrets Manager rotation schedule (30 days)
  - Test RDS credentials from Secrets Manager (not hardcoded)
  - 12+ assertions
  - **Traces**: SAC-012, infrastructure-services.md sections 1/2

- [x] **G5.** Create `packages/infra/test/constructs/storage-construct.test.ts`:
  - Test all S3 buckets have BlockPublicAccess BLOCK_ALL [SAC-011]
  - Test deployment audit bucket has versioning enabled
  - Test lifecycle rules (90d artifacts, 7d rollback, 30d ALB logs)
  - Test all ECR repos have ImageTagMutability: IMMUTABLE [SAC-013]
  - Test ECR enhanced scanning enabled
  - Test ECR lifecycle policy (keep 10, expire untagged 7d)
  - 12+ assertions
  - **Traces**: SAC-011/013, infrastructure-services.md sections 4/5

- [x] **G6.** Create `packages/infra/test/constructs/compute-construct.test.ts`:
  - Test 5 ECS task definitions with unique taskRoleArn and executionRoleArn [SAC-009]
  - Test all ECS services have AssignPublicIp: DISABLED [SAC-017]
  - Test secrets use `secrets` field not `environment` for sensitive values [SAC-014]
  - Test CPU/memory per service matches design
  - Test S2 stop-before-start (minHealthy=0, maxPercent=100)
  - Test S4 scales to 0 (min tasks = 0)
  - Test deployment circuit breaker enabled
  - Test ADOT sidecar container in task definitions
  - Test health check configuration
  - 15+ assertions
  - **Traces**: SAC-009/014/017, deployment-architecture.md section 3

- [x] **G7.** Create `packages/infra/test/constructs/edge-construct.test.ts`:
  - Test ALB internet-facing with correct subnets
  - Test HTTPS listener with TLS 1.2+ only
  - Test HTTP redirect to HTTPS
  - Test 5 routing rules with correct path patterns and priorities
  - Test CloudFront TLSv1.2_2021 minimum
  - Test CloudFront OAC for S3 origin
  - Test WAF attached with managed rule sets
  - Test WAF rate limit (2000 req/5min)
  - 12+ assertions
  - **Traces**: deployment-architecture.md section 4, shared-infrastructure.md sections 2/6, SAC-028

- [x] **G8.** Create `packages/infra/test/constructs/queue-construct.test.ts`:
  - Test SQS queue visibility timeout 300s
  - Test DLQ with maxReceiveCount 3
  - Test SSE-SQS encryption
  - Test message retention 14 days
  - Test IAM permissions (S2 SendMessage, S4 Receive/Delete)
  - 10+ assertions
  - **Traces**: infrastructure-services.md section 3

- [x] **G9.** Create `packages/infra/test/constructs/observability-construct.test.ts`:
  - Test all CloudWatch Log Groups have RetentionInDays set (30 days) [SAC-015]
  - Test no log group has undefined retention
  - Test SNS topics created (critical, warning, deploy-notifications)
  - Test CloudWatch alarms created with correct thresholds
  - Test metric filters for error patterns
  - Test dashboard widgets count
  - 12+ assertions
  - **Traces**: SAC-015, monitoring-design.md sections 1-6

- [x] **G10.** Create `packages/infra/test/constructs/cognito-construct.test.ts`:
  - Test user pool creation with correct attributes
  - Test password policy (min 8, upper/lower/digits/symbols)
  - Test MFA optional (TOTP)
  - Test app client with PKCE
  - Test OAuth scopes (openid, email, profile)
  - 10+ assertions
  - **Traces**: infrastructure-services.md section 6

- [x] **G11.** Create `packages/infra/test/security/cdk-nag-compliance.test.ts`:
  - Test CDK Nag AwsSolutions pack produces 0 errors on full stack synth [SAC-018]
  - Test all warnings have active NagSuppressions [SAC-019]
  - Test no literal ARNs in construct code [SAC-003]
  - 10+ assertions
  - **Traces**: SAC-018/019, security-design.md section 1.2

- [x] **G12.** Create `packages/infra/test/security/oidc-trust-policy.test.ts`:
  - Test deploy role sub claim is exact (not wildcard) for deploy
  - Test read-only role permits broader sub claim (PR workflows)
  - Test aud claim is StringEquals `sts.amazonaws.com` on both roles
  - Test no `repo:*:*` wildcard principals
  - Test PR workflows cannot assume deploy role (sub mismatch)
  - 10+ assertions
  - **Traces**: SAC-007, security-design.md section 2.2

- [x] **G13.** Create `packages/infra/test/integration/stack-composition.test.ts`:
  - Test multi-stack deployment synthesizes without errors
  - Test cross-stack references resolve (SSM/exports)
  - Test cost allocation tags propagated to all resources (E-DP-12)
  - Test no circular dependencies between stacks
  - 10+ assertions
  - **Traces**: E-DP-12, shared-infrastructure.md section 11

### Phase H: CDK Nag Suppressions and Compliance

- [x] **H1.** Create `packages/infra/lib/nag-suppressions.ts`:
  - Document all acknowledged CDK Nag warnings with owner, reason, expiry
  - ECR `GetAuthorizationToken` wildcard resource acknowledgment (SAC-002)
  - Each suppression includes: rule ID, reason string, owner name, expiry date comment
  - **Traces**: security-design.md section 1.2, SAC-019

### Phase I: Configuration and Environment Files

- [x] **I1.** Create `packages/infra/lib/config/stack-props.ts`:
  - Typed configuration interface for all stack parameters
  - Environment-specific config (shared environment values)
  - No hardcoded account IDs, regions, VPC IDs
  - **Traces**: INV-DP-08, security-design.md section 1.3

- [x] **I2.** Create `.env.example` at repo root:
  - Document all required environment variables for local development
  - LocalStack test credentials (`AWS_ACCESS_KEY_ID=test`)
  - Cognito IDs (placeholder)
  - **Traces**: security-design.md section 3.3

### Phase J: Cleanup and File Removal

- [x] **J1.** Remove `packages/infra/lib/full-stack.ts` (replaced by modular constructs)
- [x] **J2.** Update `packages/infra/lib/walking-skeleton-stack.ts` with deprecation comment (keep for backward compat)
- [x] **J3.** Remove legacy `packages/infra/lib/constructs/fargate-service.ts` (replaced by ComputeConstruct with per-service task definitions)

---

## Test Coverage Summary

| Test File | Target Construct | Assertion Count | Security Criteria |
|---|---|---|---|
| `network-construct.test.ts` | NetworkConstruct | 10+ | SAC-016 |
| `security-construct.test.ts` | SecurityConstruct | 10+ | SAC-016 |
| `iam-construct.test.ts` | IamConstruct | 12+ | SAC-007/008/009/010 |
| `data-construct.test.ts` | DataConstruct | 12+ | SAC-012 |
| `storage-construct.test.ts` | StorageConstruct | 12+ | SAC-011/013 |
| `compute-construct.test.ts` | ComputeConstruct | 15+ | SAC-009/014/017 |
| `edge-construct.test.ts` | EdgeConstruct | 12+ | SAC-028 |
| `queue-construct.test.ts` | QueueConstruct | 10+ | — |
| `observability-construct.test.ts` | ObservabilityConstruct | 12+ | SAC-015 |
| `cognito-construct.test.ts` | CognitoConstruct | 10+ | — |
| `cdk-nag-compliance.test.ts` | Full stack | 10+ | SAC-003/018/019 |
| `oidc-trust-policy.test.ts` | IamConstruct | 10+ | SAC-007 |
| `stack-composition.test.ts` | All stacks | 10+ | E-DP-12 |

**Total**: 13 test files, 145+ assertions, covering all SAC criteria from security-design.md

---

## Execution Order and Dependencies

```
Phase A (setup) ──────────────────────────────────► can start immediately
Phase B (constructs) ─────────────────────────────► depends on A1/A3
Phase C (stack composition) ──────────────────────► depends on all of B
Phase D (Docker Compose) ─────────────────────────► independent of B/C
Phase E (CI/CD workflows) ────────────────────────► independent of B/C
Phase F (scripts) ────────────────────────────────► depends on E partially
Phase G (tests) ──────────────────────────────────► depends on B (constructs must exist)
Phase H (nag suppressions) ───────────────────────► depends on G11 (identify actual warnings)
Phase I (config) ─────────────────────────────────► depends on B (typed props needed)
Phase J (cleanup) ────────────────────────────────► depends on C (replacement ready)
```

## Verification Criteria

1. `pnpm --filter @aws-debut/delivery-platform test` passes with 80%+ coverage
2. `cdk synth` produces valid CloudFormation templates for all 7 stacks
3. CDK Nag AwsSolutions pack produces 0 unacknowledged errors
4. All 13 test files pass (145+ assertions)
5. No hardcoded ARNs in `lib/` constructs
6. No static AWS credentials in `.github/` workflow files
7. Docker Compose starts all services with health checks passing
