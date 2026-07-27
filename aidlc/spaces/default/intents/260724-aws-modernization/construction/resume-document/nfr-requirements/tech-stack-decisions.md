# Tech Stack Decisions — resume-document

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for resume-document (domain-entities.md, business-rules.md, business-logic-model.md)

| Requirement ID | Applicable Section |
|---|---|
| NFR-PERF-001, NFR-PERF-002 | §1, §2, §3 — Runtime and framework performance |
| NFR-SEC-001 through NFR-SEC-007 | §1, §2, §4 — Type safety, validation, AWS services |
| NFR-REL-001 through NFR-REL-005 | §3, §4 — Database reliability, async patterns |
| NFR-MNT-001 through NFR-MNT-006 | §1, §2, §5 — Toolchain, testing, maintainability |
| FR-OPS-001, FR-OPS-002 | §4 — AWS-only target state |

---

## 1. Runtime and Language

### TypeScript 5.7+ (strict mode)

| Aspect | Decision |
|---|---|
| **Version** | TypeScript 5.7.x (latest stable in 5.7 line) |
| **Target** | ES2022 (Node.js 20 LTS supports all ES2022 features) |
| **Module** | ESNext with NodeNext module resolution |
| **Strict flags** | `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true` |
| **Rationale** | Full type safety eliminates entire classes of runtime errors. Strict mode catches null/undefined, index access, and property optionality bugs at compile time. Matches team's existing TypeScript expertise. |
| **Constraint respected** | NFR-MNT-002 mandates TypeScript with `tsc` for type checking |

### Node.js 20 LTS

| Aspect | Decision |
|---|---|
| **Version** | 20.x LTS (Active LTS until April 2026, Maintenance until April 2027) |
| **Rationale** | LTS for production stability. Native fetch, structuredClone, performance.now() precision. V8 engine optimizations for async workloads. |
| **Container base** | `node:20-slim` (Debian bookworm, ~180MB) |
| **Constraint respected** | AWS Lambda/ECS both support Node.js 20; aligns with single shared environment |

---

## 2. Framework and Libraries

### NestJS 11.x (Application Framework)

| Aspect | Decision |
|---|---|
| **Version** | NestJS 11.0.x (^11.0.0) |
| **Architecture pattern** | Modular monolith — resume-document is a NestJS Module within platform-api |
| **DI container** | NestJS built-in (based on reflect-metadata) |
| **Rationale** | Provides structured module boundaries, dependency injection, guard/interceptor/pipe pipeline, and lifecycle hooks. Existing codebase already uses NestJS 11. Module system enables future extraction to microservice without rewrite. |
| **Constraint respected** | Team's existing platform-api already built on NestJS; matches services.md architectural decision |

### Drizzle ORM 0.44.x (Database Access)

| Aspect | Decision |
|---|---|
| **Version** | drizzle-orm 0.44.x with drizzle-kit for migrations |
| **Query style** | Type-safe query builder (not raw SQL) |
| **Schema definition** | TypeScript schema files in `@aws-debut/data-contracts` |
| **Migration strategy** | drizzle-kit `generate` + `migrate` (versioned SQL files, forward/rollback) |
| **Rationale** | Type-safe queries eliminate SQL injection risk. Schema-as-code enables single migration authority (NFR-MNT requirement). Lightweight compared to TypeORM/Prisma — no runtime query compilation overhead. Existing codebase already uses Drizzle. |
| **Constraint respected** | FR-DAT-001 (single schema authority), NFR-SEC-001 (parameterized queries) |

### class-validator 0.14.x + class-transformer 0.5.x (Input Validation)

| Aspect | Decision |
|---|---|
| **Version** | class-validator 0.14.1, class-transformer 0.5.1 |
| **Pattern** | DTO classes with decorator-based validation rules |
| **Validation pipe** | NestJS global `ValidationPipe` with `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true` |
| **Rationale** | Declarative validation co-located with DTO type definitions. Whitelist mode strips unexpected fields (defense-in-depth against mass assignment). Transforms string inputs to typed values. |
| **Constraint respected** | NFR-SEC-001 (boundary input validation), domain-entities.md JSONB contracts |

### @nestjs/passport 11.x + passport-jwt 4.x (Authentication)

| Aspect | Decision |
|---|---|
| **Version** | @nestjs/passport 11.0.x, passport-jwt 4.0.1, jwks-rsa 3.1.x |
| **Strategy** | JWT validation against Cognito JWKS endpoint |
| **Caching** | jwks-rsa built-in cache (10 min TTL, 10 req/min rate limit) |
| **Rationale** | Standard Passport JWT strategy with JWKS support for Cognito. Already in use in existing platform-api. Proven, well-maintained, minimal attack surface. |
| **Constraint respected** | FR-IAM-002, NFR-SEC (cryptographic token validation) |

### @nestjs/terminus 11.x (Health Checks)

| Aspect | Decision |
|---|---|
| **Version** | @nestjs/terminus 11.0.x |
| **Checks** | Database connectivity, memory heap, disk storage |
| **Rationale** | Standard health check framework for ALB target group health and ECS task health. |
| **Constraint respected** | NFR-REL-001 (availability monitoring) |

### OpenTelemetry SDK 0.57.x (Observability)

| Aspect | Decision |
|---|---|
| **Version** | @opentelemetry/sdk-node 0.57.x, @opentelemetry/auto-instrumentations-node 0.52.x, @opentelemetry/exporter-trace-otlp-http 0.57.x |
| **Signals** | Traces (distributed), Metrics (custom counters/histograms), Logs (structured) |
| **Exporter** | OTLP/HTTP to AWS X-Ray (traces) and CloudWatch (metrics/logs) |
| **Rationale** | Vendor-neutral instrumentation. Auto-instrumentation covers HTTP, pg, DNS. Custom spans for business operations (export dispatch, lock/unlock). |
| **Constraint respected** | NFR-OPS-004 (correlation IDs), FR-OPS-005 (observability) |

---

## 3. Database and Storage

### PostgreSQL 16 (via Amazon RDS)

| Aspect | Decision |
|---|---|
| **Version** | PostgreSQL 16.x (latest RDS-supported minor version) |
| **Instance class** | db.t4g.medium (initial — 2 vCPU, 4 GB RAM, burstable) |
| **Storage** | gp3, 50 GB initial, auto-scaling to 200 GB |
| **Multi-AZ** | Yes (synchronous standby for 99.9% availability target) |
| **Encryption** | AWS-managed KMS key, encrypted storage and backups |
| **Backup** | Automated daily snapshots, 7-day retention, PITR enabled |
| **Connection** | SSL/TLS required (`rds-ca-rsa2048-g1` certificate bundle) |
| **Rationale** | Shared PostgreSQL instance for the platform-api monolith. PostgreSQL 16 offers improved JSONB performance, logical replication, and query planning. Multi-AZ satisfies NFR-REL-001 (99.5% SLI translated to infrastructure). RDS handles patching, failover, backups. |
| **Constraint respected** | NFR-REL-003 (RPO 24h — daily backup + PITR), NFR-SEC-002 (encryption at rest/transit) |

### Connection Pooling

| Aspect | Decision |
|---|---|
| **Library** | `pg` (node-postgres) 8.13.x with built-in pool |
| **Pool size** | 10 connections per ECS task instance |
| **Idle timeout** | 30 seconds |
| **Rationale** | Drizzle uses pg driver directly. Pool of 10 per instance handles 100 RPS (avg query < 10ms = 100 queries/sec per connection). No PgBouncer needed at current scale. |
| **Constraint respected** | NFR-PERF (150ms p99 CRUD, 100ms p99 list) |

---

## 4. AWS Services

### Compute: Amazon ECS Fargate

| Aspect | Decision |
|---|---|
| **Service** | ECS Fargate (serverless containers) |
| **Task size** | 0.5 vCPU, 1 GB RAM (platform-api task — shared with other modules) |
| **Scaling** | Target tracking on CPU (70%) and request count (100 req/target) |
| **Min/Max tasks** | 2 / 8 |
| **Rationale** | Serverless containers — no EC2 management. Fargate handles patching, scaling. Shared task for the NestJS modular monolith. No EKS (forbidden by project decision). |
| **Constraint respected** | Project FORBIDDEN (no EKS), FR-OPS-001 (shared environment), NFR-SEC-003 (task role per service) |

### Storage: Amazon S3

| Aspect | Decision |
|---|---|
| **Bucket** | `{account-id}-resume-exports-{region}` |
| **Versioning** | Disabled (exports are immutable; re-export creates new object) |
| **Lifecycle** | 30-day expiration for all objects |
| **Access** | VPC endpoint (Gateway), bucket policy denies non-VPC and non-TLS |
| **Encryption** | SSE-S3 (AES-256) default |
| **Rationale** | S3 for PDF artifact storage. 30-day lifecycle prevents unbounded cost growth. Presigned URLs (1h TTL) for download. No public access. |
| **Constraint respected** | NFR-SEC-002 (encryption), FR-CAR-002 (PDF export) |

### Identity: Amazon Cognito

| Aspect | Decision |
|---|---|
| **Service** | Cognito User Pool (shared — owned by auth module) |
| **Integration** | JWKS validation only (resume-document does not call Cognito Admin APIs) |
| **Rationale** | Cognito already chosen as the project's identity provider. Resume-document module only validates tokens — no direct Cognito dependency beyond JWKS. |
| **Constraint respected** | NFR-SEC-004 (OIDC, no static keys) |

### Secrets: AWS Secrets Manager + SSM Parameter Store

| Aspect | Decision |
|---|---|
| **Database credentials** | Secrets Manager with 90-day auto-rotation |
| **Configuration** | SSM Parameter Store (SecureString for sensitive, String for non-sensitive) |
| **Access** | ECS task role with `secretsmanager:GetSecretValue` scoped to specific secret ARNs |
| **Rationale** | Separation of secrets (rotatable credentials) from configuration (pool IDs, bucket names). Secrets Manager handles rotation without app restart (connection pool recreates on auth failure). |
| **Constraint respected** | NFR-SEC-004 (no static keys), FR-OPS-002 (short-lived credentials) |

### Monitoring: Amazon CloudWatch + AWS X-Ray

| Aspect | Decision |
|---|---|
| **Logs** | CloudWatch Logs via OTLP exporter (structured JSON) |
| **Metrics** | CloudWatch Metrics (custom namespace: `AWSDebut/ResumeDocument`) |
| **Traces** | X-Ray via OTLP exporter |
| **Alarms** | Error rate > 1% (5 min), p99 latency > 500ms (5 min), export failure rate > 10% |
| **Retention** | Logs: 30 days. Metrics: 15 months (CloudWatch default). |
| **Rationale** | Native AWS observability stack. X-Ray provides distributed tracing across NestJS modules and to RDS/S3. CloudWatch Insights for log analysis. No third-party vendor needed. |
| **Constraint respected** | NFR-OPS-004, NFR-OPS-005 (log/metric retention), FR-OPS-005 (observability) |

### Infrastructure as Code: AWS CDK (TypeScript)

| Aspect | Decision |
|---|---|
| **Version** | AWS CDK 2.x (latest) |
| **Language** | TypeScript (same as application) |
| **Rationale** | Type-safe IaC sharing types with application. Single language reduces context switching. CDK constructs for ECS, RDS, S3, IAM are well-maintained. |
| **Constraint respected** | FR-OPS-001 (IaC reproducible), project tech stack alignment |

---

## 5. Testing Stack

### Unit Testing: Jest 29.x

| Aspect | Decision |
|---|---|
| **Version** | Jest 29.7.x with ts-jest 29.2.x |
| **Coverage target** | 80% line coverage for resume-document module |
| **Mocking** | jest.mock for external dependencies (Drizzle DB, S3 client, job-control) |
| **Rationale** | Already configured in platform-api. Fast execution, good TypeScript support via ts-jest, built-in coverage. |
| **Constraint respected** | NFR-MNT-001 (80% coverage floor) |

### Integration Testing: @nestjs/testing + testcontainers

| Aspect | Decision |
|---|---|
| **Framework** | @nestjs/testing module for DI container setup |
| **Database** | testcontainers/postgresql (ephemeral PostgreSQL 16 per test suite) |
| **Rationale** | Real database for integration tests eliminates mock drift. testcontainers provides ephemeral instances with no shared state. Tests validate Drizzle queries, constraints, indexes. |
| **Constraint respected** | NFR-MNT-003 (runnable without manual setup) |

### E2E Testing: supertest + testcontainers

| Aspect | Decision |
|---|---|
| **Framework** | supertest for HTTP assertions against running NestJS app |
| **Auth** | Test JWT factory (signs tokens with test JWKS key pair) |
| **Rationale** | Full request lifecycle testing: auth guard, validation pipe, service, DB, response. Synthetic JWT avoids Cognito dependency in tests. |
| **Constraint respected** | NFR-SEC-007 (synthetic data), NFR-MNT-003 (no manual setup) |

### Security Testing: Snyk + ESLint Security + git-secrets

| Aspect | Decision |
|---|---|
| **Dependency scanning** | Snyk (or npm audit) in CI |
| **SAST** | ESLint with `eslint-plugin-security`, `@typescript-eslint/no-unsafe-*` rules |
| **Secret scanning** | git-secrets pre-commit hook + GitHub secret scanning |
| **Rationale** | Layered approach: dependency vulnerabilities, code-level security patterns, committed secrets. |
| **Constraint respected** | NFR-SEC-005 (Critical/High blocks merge) |

### Load Testing: k6

| Aspect | Decision |
|---|---|
| **Tool** | Grafana k6 (JavaScript test scripts) |
| **Profile** | NFR-PERF-001: 100 concurrent sessions, 30-min steady state |
| **Assertions** | p99 CRUD < 150ms, p99 export dispatch < 3s, error rate < 1% |
| **Rationale** | Scriptable, runs in CI, supports HTTP/WebSocket, outputs structured metrics. No infrastructure required (runs locally or in CI container). |
| **Constraint respected** | NFR-PERF-001, NFR-PERF-002 |

---

## 6. Alternatives Rejected

### PDF Generation: puppeteer-core vs @react-pdf/renderer

| Option | Considered | Decision | Rationale |
|---|---|---|---|
| **puppeteer-core** | Full Chromium-based rendering | **Selected** | Pixel-perfect HTML/CSS to PDF. Supports complex layouts, Korean typography, custom fonts. Industry standard for resume PDFs. Higher resource cost acceptable with queue (max 5 concurrent per instance). |
| **@react-pdf/renderer** | React component to PDF | Rejected | Limited CSS support (no flexbox wrapping, limited grid). Korean font rendering issues documented. Would require significant custom layout work to match approved resume templates. |
| **wkhtmltopdf** | Webkit-based CLI | Rejected | Deprecated upstream (Qt WebKit). Security vulnerabilities. No active maintenance. |
| **pdfkit** | Programmatic PDF generation | Rejected | Too low-level. Would require reimplementing all layout logic. No HTML/CSS template reuse. |

### ORM: Drizzle vs Prisma vs TypeORM

| Option | Considered | Decision | Rationale |
|---|---|---|---|
| **Drizzle ORM** | Lightweight, type-safe | **Selected (existing)** | Already in use. SQL-like query builder with full type inference. No runtime query compilation. Minimal overhead. Schema-as-code. |
| **Prisma** | Popular, schema-first | Rejected | Prisma Client generates a query engine binary (~15MB). Schema language is separate from TypeScript. Migration system conflicts with Drizzle migrations already in use. |
| **TypeORM** | Decorator-based, mature | Rejected | Active record pattern encourages coupling. Known performance issues with large JSONB. Declining maintenance velocity. |

### Compute: Fargate vs Lambda vs EC2

| Option | Considered | Decision | Rationale |
|---|---|---|---|
| **ECS Fargate** | Serverless containers | **Selected** | Consistent runtime for the NestJS monolith. No cold starts. Predictable performance for 100 RPS sustained. Handles long-running connections (WebSocket for other modules). |
| **Lambda** | Serverless functions | Rejected | Cold start (3-5s for NestJS) unacceptable for p99 targets. PDF generation (puppeteer) exceeds Lambda memory/timeout constraints. NestJS monolith not designed for per-function isolation. |
| **EC2** | Self-managed instances | Rejected | Operational overhead (patching, scaling, AMI management) for a 2-person team. No benefit over Fargate at this scale. |

### Queue for PDF Export: SQS vs EventBridge vs Bull/BullMQ

| Option | Considered | Decision | Rationale |
|---|---|---|---|
| **SQS (via job-control)** | Managed queue | **Selected** | Already chosen by architectural decision for job-control module. Resume-document dispatches to job-control which owns the SQS interaction. Dead-letter queue support. Visibility timeout for retry. |
| **BullMQ** | Redis-based queue | Rejected | Adds Redis infrastructure dependency. Single point of failure without Redis Cluster. Operational overhead for 2-person team. |
| **EventBridge** | Event bus | Rejected | Not suited for work queue pattern (no visibility timeout, no DLQ-based retry). Better for fan-out events. |

### Authentication: Cognito vs Auth0 vs Keycloak

| Option | Considered | Decision | Rationale |
|---|---|---|---|
| **AWS Cognito** | AWS-native IdP | **Selected (existing)** | Already in use. AWS-native integration (IAM, ALB). OIDC-compliant. Hosted UI for login flow. No external vendor dependency. Free tier covers project scale. |
| **Auth0** | Third-party IdP | Rejected | External vendor dependency conflicts with AWS-only target. Cost at scale. Data residency concerns. |
| **Keycloak** | Self-hosted IdP | Rejected | Operational overhead for self-hosting (Java, database, HA). Overkill for single-team project. |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
