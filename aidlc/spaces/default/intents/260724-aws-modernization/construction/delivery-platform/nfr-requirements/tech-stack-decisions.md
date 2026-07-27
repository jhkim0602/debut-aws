# Tech Stack Decisions — delivery-platform

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for delivery-platform

---

## 1. Runtime & Language

| Technology | Version | Purpose | Rationale |
|---|---|---|---|
| TypeScript | 5.7.x (strict mode) | CDK IaC, CI scripts, smoke/rollback harness | Consistent with platform-api and web-shell-core; type safety for infrastructure code prevents deployment misconfigurations; strict mode catches null/undefined in resource references |
| Node.js | 22 LTS | CDK CLI runtime, script execution | LTS channel aligns with CDK SDK support matrix; required by AWS CDK v2.x runtime |
| Python | 3.12.x | Testcontainers integration test setup (shared with interview-runtime/ai-jobs fixtures) | Matches D3/D4/D5 runtime; testcontainers-python provides ergonomic fixtures |
| Bash/Shell | POSIX sh + bash 5.x | Developer scripts (`dev-up.sh`, `smoke-test.sh`, `seed-localstack.sh`) | Universal availability on macOS/Linux CI runners; minimal dependency; CI runner native |

**Constraint respected**: All IaC and delivery tooling is TypeScript-first (matching ADR-002 polyglot monorepo TS authority). Python is used only for testcontainers fixtures that must match application runtime.

---

## 2. Framework & Libraries

### 2.1 Infrastructure as Code

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| AWS CDK v2 | 2.175.x+ (latest stable) | All AWS resource definitions, deployment orchestration | TypeScript-native IaC; L2/L3 constructs reduce boilerplate; synthesizes to CloudFormation; supports CDK Nag for policy compliance; team already uses TypeScript |
| cdk-nag | 2.34.x+ | Security and compliance rule scanning | Catches IAM wildcards, unencrypted resources, public access before deploy; integrates as CDK Aspect (zero runtime cost) |
| constructs | 10.x | CDK construct library base | Required peer dependency of CDK v2 |

### 2.2 Container Orchestration (Local)

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| Docker Compose | v2 (Compose spec 3.8) | Local development multi-service orchestration | Developer-familiar; declarative service dependency; health check support; no Kubernetes dependency; works on macOS/Linux/Windows |
| Docker Engine | 27.x+ | Container build and runtime | Required for Compose; BuildKit support for multi-stage efficient builds |

### 2.3 CI/CD

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| GitHub Actions | N/A (platform) | CI/CD pipeline orchestration | Already the team's VCS platform; native OIDC token support for AWS; environment protection rules; artifact storage; matrix builds |
| actions/configure-aws-credentials | v4 | OIDC credential exchange in CI | Official AWS action; handles `AssumeRoleWithWebIdentity` flow; no static keys |
| docker/build-push-action | v6 | Multi-platform container builds with cache | Efficient CI builds with BuildKit cache; supports ECR push |

### 2.4 Testing

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| aws-cdk-lib/assertions | (bundled with CDK) | CDK unit/integration tests | Type-safe template assertions; `hasResourceProperties`, `Match` utilities; catches IaC regressions before synth |
| vitest | 3.x | Test runner for CDK TypeScript tests | Fast; native ESM; consistent with platform-api test runner |
| testcontainers | 0.14.x (Node) / 4.x (Python) | Integration test infrastructure | Hermetic test environments; disposable containers; no shared state; CI-compatible |

### 2.5 Security Tooling

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| Snyk CLI | latest | Dependency vulnerability scanning, SAST | Broad language support (TS + Python); CI integration; severity classification |
| Trivy | 0.58.x+ | Container image vulnerability scanning | Fast; no account required for basic scanning; OCI-native; alternative/complement to ECR Inspector |
| Syft | 1.x | SBOM generation (CycloneDX format) | Anchore-backed; generates machine-readable SBOM from container images; required by NFR-SEC-005 |
| trufflehog | 3.x | Secret detection in git history and files | Detects accidentally committed credentials; pre-commit hook integration |
| Hadolint | 2.x | Dockerfile linting | Catches insecure Dockerfile patterns (running as root, secrets in build args) |

### 2.6 Observability Bootstrap

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| AWS CDK CloudWatch constructs | (bundled) | Log groups, metric filters, alarms, dashboards | Declarative observability-as-code; version-controlled; reproducible |
| OpenTelemetry Collector (AWS Distro) | 0.41.x+ | Traces and metrics collection sidecar pattern | AWS-supported distribution; exports to CloudWatch and X-Ray; vendor-neutral instrumentation |

---

## 3. Database & Storage

The delivery-platform unit does not own application data. It provisions and configures the following data stores for other units:

| Resource | Service | Version/Engine | Purpose | Owner Unit |
|---|---|---|---|---|
| PostgreSQL | Amazon RDS | PostgreSQL 16.x | Application database (profiles, interviews, collaboration, content, jobs) | U7 (data-contracts) owns schema; platform-core, interview-runtime, crawler-task connect |
| Redis | Amazon ElastiCache | Redis OSS 7.2.x | Session cache, rate limiting, pub/sub (future collaboration scaling) | platform-core (initial); workspace-collaboration (if POC passes) |
| Container Registry | Amazon ECR | N/A | Immutable container image storage for D1-D5 | delivery-platform (this unit) |
| Deployment Audit | Amazon S3 | N/A | Deployment logs, SBOM, rollback state | delivery-platform (this unit) |
| Static Assets CDN Origin | Amazon S3 | N/A | Tech logos, portfolio backgrounds, sample images | portfolio-publishing (content); delivery-platform (infra provisioning) |
| Secrets | AWS Secrets Manager | N/A | Database credentials, Cognito secrets, API keys with rotation | delivery-platform (provisioning); consuming units (read-only) |
| Configuration | AWS Systems Manager Parameter Store | N/A | Non-secret config (URLs, feature flags, log levels) | delivery-platform (provisioning); consuming units (read-only) |

**Decision rationale for RDS over Aurora Serverless**: Product selection (RDS vs Aurora) is deferred to Infrastructure Design per ADR-007/ADR-009 commentary. CDK stack abstracts the engine choice behind `IDatabaseInstance` interface to allow switching without IaC rewrite. Initial deployment uses RDS `db.t4g.medium` for cost predictability in the single shared environment.

**Decision rationale for ElastiCache over MemoryDB**: ElastiCache Redis provides the caching and pub/sub patterns needed at lower cost. MemoryDB's durability guarantees are unnecessary when PostgreSQL is the source of truth. POC gate (ADR-004) will validate whether Redis is needed for collaboration scaling.

---

## 4. AWS Services

| Service | Purpose in delivery-platform | Configuration | Constraint |
|---|---|---|---|
| AWS CDK / CloudFormation | Resource provisioning and drift detection | Single stack per logical boundary (network, data, compute, observability) | No nested stacks deeper than 2 levels |
| Amazon ECS Fargate | Container orchestration for D1-D5 | Single cluster `platform-cluster`; service per deployable; task definition per service | No EC2 launch type; no EKS (ADR-009, project FORBIDDEN) |
| Amazon ECR | Container image registry | One repository per deployable; image tag immutability ON; enhanced scanning ON | Images tagged by git SHA (12 char); immutable tags |
| Amazon VPC | Network isolation | 2 AZs; public/private/isolated subnets; NAT Gateway | Single VPC; no VPC peering; no Transit Gateway |
| Application Load Balancer | HTTPS ingress routing | Path-based routing to ECS services; ACM certificate; HTTP->HTTPS redirect | Single ALB; internal ALB optional for service-to-service |
| Amazon CloudFront | CDN for static assets and optional web acceleration | S3 origin for static assets; OAC (Origin Access Control) | No Lambda@Edge in initial deployment |
| AWS WAFv2 | Web application firewall | Rate limiting; AWS managed rule sets (Common, KnownBadInputs); attached to ALB or CloudFront | Optional in initial skeleton; required before shared environment exposure |
| Amazon RDS | Managed PostgreSQL | Multi-AZ optional (cost decision); automated backups 7 days; encryption at rest | Single instance initially; no read replicas until measured need |
| Amazon ElastiCache | Managed Redis | Single-node initially; encryption in-transit and at-rest; auth token from Secrets Manager | No cluster mode until POC validates need |
| Amazon SQS | Async job queue | Standard queue for ai-jobs; DLQ with maxReceiveCount=3; visibility timeout 300s | No FIFO (ordering not required for jobs) |
| EventBridge Scheduler | Cron trigger for crawler-task | Daily schedule; one-time task invocation via ECS RunTask | No EventBridge Pipes or complex rules |
| Amazon Cognito | Identity provider | User Pool with standard attributes; OIDC integration for GitHub Actions | delivery-platform provisions the pool; platform-core configures OAuth flows |
| AWS Secrets Manager | Secret storage with rotation | RDS credential rotation (30-day); manual secrets for external APIs | No custom rotation lambdas initially |
| AWS Systems Manager | Parameter Store for configuration | String and SecureString parameters; hierarchical paths (`/platform/{env}/{service}/`) | No Advanced parameters tier |
| Amazon S3 | Object storage | Deployment audit bucket (versioned, lifecycle 90d); static asset bucket (CloudFront origin) | Block all public access on audit bucket; OAC-only access on asset bucket |
| Amazon CloudWatch | Logs, metrics, alarms, dashboards | 30-day log retention; custom metrics via metric filters; composite alarms | No CloudWatch Synthetics in initial deployment (smoke scripts suffice) |
| AWS X-Ray | Distributed tracing | ADOT collector sidecar in ECS tasks; trace sampling 5% default | Integrated via OpenTelemetry SDK in application code |
| AWS IAM | Authorization | OIDC provider for GitHub; per-service task roles; deploy role; bootstrap role | No IAM Identity Center; no cross-account roles |
| AWS SNS | Alert notifications | Single topic for deployment alerts and alarm notifications | Email subscription initially; Slack integration deferred |
| AWS CloudTrail | API audit trail | Organization trail not applicable (single account); default trail enabled | Default trail with S3 delivery (already enabled by AWS) |
| AWS Budgets | Cost control | Monthly budget alarm at threshold (amount TBD in Infrastructure Design) | Anomaly detection enabled |

---

## 5. Testing Stack

### 5.1 Unit Tests (CDK Constructs)

| Aspect | Decision |
|---|---|
| Framework | Vitest 3.x with `aws-cdk-lib/assertions` |
| Coverage target | 80% line coverage on CDK construct code |
| Test scope | Resource property assertions; security group rules; IAM policy statements; encryption settings; tag propagation |
| Execution | `pnpm test` in `packages/delivery-platform/` |

### 5.2 Integration Tests (Infrastructure)

| Aspect | Decision |
|---|---|
| Framework | Vitest + testcontainers (for local infra validation) |
| CDK integration | `cdk synth` output validation (template assertions against synthesized CloudFormation) |
| Network validation | Security group rule completeness; subnet routing |
| Execution | CI Stage 2 |

### 5.3 Smoke Tests (Post-Deploy)

| Aspect | Decision |
|---|---|
| Framework | Bash scripts (`scripts/smoke-test.sh`) with curl + jq |
| Scope | Health endpoints (HTTP 200); critical API endpoint reachability; database connectivity (via health endpoint); Redis connectivity (via health endpoint) |
| Gating | Exit code 1 on any gating test failure triggers rollback |
| Environments | LOCAL_COMPOSE (CI Stage 4) and SHARED_AWS (post-deploy) |

### 5.4 Security Tests

| Aspect | Decision |
|---|---|
| IaC scanning | CDK Nag (every synth); 0 Error findings |
| Secret scanning | trufflehog (pre-commit + CI); 0 findings |
| Dependency scanning | Snyk (CI); 0 Critical/High without exemption |
| Image scanning | Trivy (CI) + ECR Inspector (on push); 0 Critical/High without exemption |
| SBOM | Syft CycloneDX generation per image |

---

## 6. Alternatives Rejected

### 6.1 IaC Tool Alternatives

| Alternative | Reason for Rejection |
|---|---|
| Terraform / OpenTofu | Team's primary language is TypeScript; CDK provides type-safe constructs without HCL learning curve; CDK Nag provides built-in compliance scanning; Terraform would require managing a separate state backend and HCL expertise |
| AWS SAM | Limited to serverless workloads; does not cover ECS, VPC, RDS, ElastiCache natively; CDK subsumes SAM capabilities |
| Pulumi | Similar TypeScript IaC but smaller AWS-specific construct library; less mature compliance tooling than CDK Nag; smaller community for AWS patterns |
| CloudFormation (raw) | Verbose YAML/JSON; no type safety; no reusable abstractions; CDK generates CloudFormation as compilation target |
| SST (Serverless Stack) | Opinionated serverless framework; poor fit for ECS-centric architecture; ties to specific deployment patterns |

### 6.2 CI/CD Platform Alternatives

| Alternative | Reason for Rejection |
|---|---|
| AWS CodePipeline / CodeBuild | Additional AWS service complexity; less developer-friendly than GitHub Actions for a team already on GitHub; OIDC federation from GitHub is simpler than managing CodePipeline source connections |
| GitLab CI | Team uses GitHub; switching VCS platforms is out of scope |
| CircleCI / Jenkins | External CI platform adds another vendor; GitHub Actions native integration with OIDC and environments is sufficient |
| ArgoCD / Flux (GitOps) | Kubernetes-native; EKS is explicitly forbidden (project FORBIDDEN list) |

### 6.3 Container Orchestration Alternatives

| Alternative | Reason for Rejection |
|---|---|
| EKS / Kubernetes | Explicitly forbidden by project constraints and ADR-009. Operational complexity exceeds team capacity (2 engineers). |
| AWS App Runner | Limited networking control (no VPC integration for private subnets initially); no sidecar support; limited health check configuration |
| AWS Lambda | Not suitable for long-lived WebSocket connections (interview-runtime, collaboration); cold start latency for API endpoints; container image size limits |
| Docker Swarm | No managed AWS offering; operational burden on small team; ECS Fargate provides serverless container management |

### 6.4 Database Alternatives

| Alternative | Reason for Rejection |
|---|---|
| Aurora Serverless v2 | Higher cost floor for always-on workloads; ACU pricing less predictable; deferred as future optimization if RDS proves insufficient |
| Amazon DynamoDB | Relational data model required (user profiles, interviews with foreign keys, workspace membership); existing PostgreSQL schema and migration tooling |
| Supabase (hosted) | Moving away from Supabase per ADR-010 (Cognito migration); managed RDS provides AWS-native operations |

### 6.5 Monitoring Alternatives

| Alternative | Reason for Rejection |
|---|---|
| Datadog / New Relic | Additional SaaS vendor cost; AWS-native CloudWatch + X-Ray sufficient for current scale; reduces secret surface |
| Grafana Cloud | Additional vendor; CloudWatch dashboards + ADOT collector provide equivalent observability within AWS ecosystem |
| Self-hosted Prometheus/Grafana | Operational burden on 2-person team; ECS sidecar ADOT collector exports to managed CloudWatch |

### 6.6 Secret Management Alternatives

| Alternative | Reason for Rejection |
|---|---|
| HashiCorp Vault | Operational complexity (must be hosted/managed); AWS Secrets Manager is native, supports RDS rotation, and integrates with ECS task definitions |
| GitHub repository secrets for runtime | Secrets would be baked into CI environment only; ECS tasks need runtime access; Secrets Manager provides dynamic secret injection |
| AWS Parameter Store (SecureString only) | No automatic rotation support; Secrets Manager provides rotation for RDS credentials; Parameter Store used for non-secret config |

---

## Constraints Respected

| Constraint Source | How Respected |
|---|---|
| No EKS (project FORBIDDEN) | ECS Fargate exclusively; no Kubernetes resources anywhere in CDK |
| No static AWS keys (NFR-SEC-004) | OIDC federation only; no `AWS_ACCESS_KEY_ID` in GitHub secrets |
| No hardcoded secrets (NFR-SEC-003) | Secrets Manager + SSM; CDK Nag enforcement; pre-commit hooks |
| Single shared environment (ADR-009, FR-OPS-001) | One VPC, one ECS cluster, `environment=shared` tags; no multi-env replication |
| AWS-only target state (project.md) | All services are AWS-native; no third-party SaaS for infra/observability/secrets |
| Git workflow deferred (ADR-012) | CI pipeline defines jobs and gates; specific branch/merge strategy not encoded in IaC |
| 2-person team capacity | Managed services (Fargate, RDS, ElastiCache) over self-managed; CDK over raw CloudFormation for productivity |
| 80% coverage floor (NFR-MNT-001) | CDK construct tests included in workload coverage reporting |
| Immutable artifacts (FR-OPS-004) | ECR image tag immutability; digest-based deployment; SBOM attachment |
| 30-day log retention (NFR-OPS-005) | CloudWatch LogGroup `retentionInDays: 30` on all groups |
| 7-day backup retention (NFR-OPS-005) | RDS automated backup retention 7 days; S3 lifecycle on backup bucket |

---

## AWS-Only Target State Alignment

Every technology choice in this stack ties to the project's AWS-only target state:

- **Compute**: ECS Fargate (AWS-managed container orchestration without Kubernetes)
- **Storage**: RDS PostgreSQL + ElastiCache Redis + S3 (all AWS-managed)
- **Identity**: Cognito (AWS-native OIDC provider) + IAM roles
- **AI/ML**: Bedrock (provisioned by this unit's IAM roles for consuming services)
- **Networking**: VPC + ALB + CloudFront + WAF (AWS-native networking)
- **Observability**: CloudWatch + X-Ray + ADOT (AWS-native telemetry)
- **Security**: Secrets Manager + IAM + Security Groups + KMS (AWS-native)
- **CI/CD**: GitHub Actions with AWS OIDC (only external dependency is GitHub itself, which is the team's VCS)
- **IaC**: AWS CDK (compiles to CloudFormation; AWS-native)

No third-party infrastructure vendors (Vercel, Supabase, Datadog, Terraform Cloud) are introduced. The only external dependency is GitHub (VCS + CI), which is the team's existing platform.

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
