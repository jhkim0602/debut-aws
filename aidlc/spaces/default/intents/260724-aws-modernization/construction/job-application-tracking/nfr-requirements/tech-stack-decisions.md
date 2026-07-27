# Tech Stack Decisions — job-application-tracking

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for job-application-tracking

| Upstream Artifact | Decision Driver |
|---|---|
| `inception/requirements-analysis/requirements.md` | NFR-PERF-002 (p95 < 500ms), NFR-SEC-001 (boundary validation), NFR-MNT-002 (toolchain), NFR-MNT-004 (adapters) |
| `inception/application-design/services.md` | S2 platform-api as NestJS modular monolith on D2 ECS Fargate |
| `inception/application-design/components.md` | U2 platform-api module boundaries |
| Unit of Work UoW-07 | kind=service, D2 NestJS module, PostgreSQL 16, Drizzle ORM |
| Project-level decisions | AWS-only target state, no EKS, single shared execution environment |

---

## 1. Runtime & Language

| Choice | Version | Rationale |
|---|---|---|
| **Node.js** | 22.x LTS (22.15+) | Active LTS until April 2027. Required for NestJS 11 ESM support. V8 12.x engine provides stable performance for async I/O workloads. |
| **TypeScript** | 5.7.x (`strict: true`) | Strict mode enforces null safety, type narrowing, and exhaustive checks. Matches NFR-MNT-002 (`tsc` as quality gate). Version aligned with NestJS 11 peer dependency. |
| **ECMAScript target** | ES2022 | Supports native `#private` fields, `Array.at()`, `Object.hasOwn()`, top-level await. No legacy transpilation overhead. |
| **Module system** | ESM with `"type": "module"` | NestJS 11 has full ESM support. Eliminates dual CJS/ESM complexity. Tree-shaking benefits for bundle if needed. |

### Constraints Respected

- NFR-MNT-002: TypeScript with `tsc --noEmit` as CI quality gate
- NFR-SEC-001: TypeScript strict mode catches null/undefined boundary errors at compile time
- Project decision: AWS-only (Node.js runs on ECS Fargate without container orchestration complexity)

---

## 2. Framework & Libraries

### 2.1 Core Framework

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| **@nestjs/core** | 11.0.x | Application framework | Modular monolith architecture. Dependency injection, lifecycle hooks, middleware pipeline. Matches upstream service design (S2). |
| **@nestjs/common** | 11.0.x | Decorators, pipes, guards | Standard NestJS companion. Provides `@Controller`, `@Injectable`, `ValidationPipe`. |
| **@nestjs/platform-express** | 11.0.x | HTTP adapter | Express-based HTTP layer. Mature ecosystem, proven at 100 RPS sustained load. |
| **@nestjs/config** | 4.0.x | Configuration | Typed environment variable access. Supports validation with Joi/class-validator schemas. |
| **@nestjs/passport** | 11.0.x | Authentication | Passport.js integration for NestJS guards. Supports JWT strategy. |

### 2.2 Validation & Transformation

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| **class-validator** | 0.14.x | DTO validation | Decorator-based validation mapped to OpenAPI. Covers all BR-JAT field constraints (length, enum, URL scheme, array size). Satisfies NFR-SEC-001 boundary validation. |
| **class-transformer** | 0.5.x | DTO transformation | Pairs with class-validator for `plainToInstance` deserialization. Strips unknown properties (`excludeExtraneousValues`). |

### 2.3 Authentication

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| **passport** | 0.7.x | Auth middleware | Industry-standard Node.js authentication framework. |
| **passport-jwt** | 4.0.x | JWT strategy | Extracts and validates Bearer tokens. Configurable JWKS fetching. |
| **jwks-rsa** | 3.1.x | JWKS client | Fetches and caches public keys from OIDC provider. Handles key rotation gracefully. |

### 2.4 Observability

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| **@opentelemetry/sdk-node** | 0.57.x | Tracing/metrics SDK | Vendor-neutral observability. Satisfies NFR-SEC-006 (correlation IDs) and NFR-PERF-005 (latency isolation). |
| **@opentelemetry/auto-instrumentations-node** | 0.52.x | Auto-instrumentation | Instruments HTTP, pg, Express automatically. Minimal code changes for full trace coverage. |
| **@opentelemetry/exporter-trace-otlp-http** | 0.57.x | Trace export | Ships traces to AWS X-Ray via OTLP collector sidecar. |

### 2.5 Utilities

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| **rxjs** | 7.8.x | Reactive patterns | NestJS internal dependency. Used for interceptors and event streams. |
| **reflect-metadata** | 0.2.x | Decorator metadata | Required by NestJS DI and class-transformer. |
| **uuid** (Node.js built-in `crypto.randomUUID`) | N/A | UUID generation | Node.js 22 native. No external dependency needed. Zero-dependency for posting_id generation. |

---

## 3. Database & Storage

### 3.1 Primary Database

| Choice | Version | Rationale |
|---|---|---|
| **PostgreSQL** | 16.x (RDS) | JSONB for `status_history` and `import_draft_data`. GIN indexes for full-text search. CHECK constraints for domain invariants. Array type for tags. Proven at target scale (< 100K rows). |
| **Drizzle ORM** | 0.44.x | Type-safe SQL builder. Schema-as-code with push/pull migrations. No runtime query overhead (compiles to parameterized SQL). Satisfies NFR-SEC-001 (parameterized queries prevent injection) and NFR-MNT-004 (replaceable adapter). |
| **pg** (node-postgres) | 8.13.x | PostgreSQL wire protocol driver. Used by Drizzle as the underlying connection layer. Connection pooling via `pg.Pool` (max 20 connections per task instance). |

### 3.2 Migration Strategy

| Aspect | Decision |
|---|---|
| Tool | Drizzle Kit (`drizzle-kit push` for dev, `drizzle-kit generate` + versioned SQL for production) |
| Authority | This module owns `job_tracking` schema exclusively. No other module may issue DDL. |
| Runtime DDL | FORBIDDEN (project mandate). All schema changes via versioned migrations. |
| Rollback | Every migration has a corresponding down migration. Tested in isolated validation window before shared environment. |

### 3.3 Object Storage

| Choice | Configuration | Rationale |
|---|---|---|
| **Amazon S3** | Private bucket, SSE-S3, VPC Gateway Endpoint | Attachment snapshot PDFs (max 20MB each). No public access. Pre-signed URLs for user download with 15-minute expiry and ownership validation. |

### 3.4 Connection Configuration

```
Pool size: 20 connections per ECS task instance
Statement timeout: 5000ms (prevents runaway queries)
Idle timeout: 10000ms
SSL: verify-full with RDS CA bundle
```

---

## 4. AWS Services

| Service | Purpose | Configuration | Rationale |
|---|---|---|---|
| **ECS Fargate** | Compute | Task: 0.5 vCPU / 1GB RAM. Min 2, Max 8 tasks. Target tracking on CPU 70%. | Stateless module. Horizontal scaling without EKS complexity. Matches project constraint (no EKS). |
| **Application Load Balancer** | Ingress | HTTPS listener (443), TLS 1.2+, target group health check on `/health`. | TLS termination, request routing to platform-api tasks. |
| **Amazon RDS PostgreSQL** | Database | db.t4g.medium, Multi-AZ standby, encrypted, automated backups 7-day retention. | Managed PostgreSQL 16. Multi-AZ for 99.9% availability target. |
| **Amazon S3** | Object storage | Private bucket, SSE-S3, lifecycle rule (none for attachments), VPC Gateway Endpoint. | Attachment PDF storage. No public access. |
| **AWS Secrets Manager** | Credentials | DB credentials with 30-day auto-rotation. | No static credentials in code/config. Satisfies NFR-SEC-004. |
| **Amazon CloudWatch** | Logging/Metrics | Log group with 30-day retention. Custom metrics for posting CRUD latency. | Centralized observability. Correlation with X-Ray traces. |
| **AWS X-Ray** | Distributed tracing | OTLP collector sidecar in ECS task definition. Sampling: 5% normal, 100% on error. | Trace latency across service boundaries. Satisfies NFR-PERF-005. |
| **AWS WAF** | API protection | Rate limiting rule (100 req/IP/min), managed rule groups (AWSManagedRulesCommonRuleSet, AWSManagedRulesSQLiRuleSet). | DDoS mitigation, OWASP protection at edge. |
| **VPC** | Network isolation | Private subnets for compute, isolated subnets for DB, NAT Gateway for outbound HTTPS. | NFR-SEC network segmentation. |
| **IAM** | Access control | Task execution role (ECR pull, log creation). Task role (Secrets Manager get, S3 read/write scoped to bucket, X-Ray put). | Least-privilege per NFR-SEC-003. No wildcard resources. |

### AWS Cost Estimate (Monthly, Sustained 100 RPS)

| Service | Estimated Cost |
|---|---|
| ECS Fargate (2 tasks baseline) | ~$30 |
| RDS db.t4g.medium Multi-AZ | ~$120 |
| S3 (< 10GB attachments) | ~$1 |
| ALB | ~$20 |
| Secrets Manager (1 secret) | ~$1 |
| CloudWatch + X-Ray | ~$15 |
| NAT Gateway | ~$35 |
| **Total** | **~$222/month** |

---

## 5. Testing Stack

| Tool | Version | Purpose | Rationale |
|---|---|---|---|
| **Jest** | 29.7.x | Test runner | NestJS default. Parallel execution, snapshot testing, coverage reporting. |
| **ts-jest** | 29.2.x | TypeScript transform | Compile-on-the-fly for test files without separate build step. |
| **@nestjs/testing** | 11.0.x | Test utilities | `Test.createTestingModule()` for DI-aware unit and integration tests. |
| **supertest** | 7.x | HTTP assertions | Integration test HTTP requests against the NestJS app without network. |
| **testcontainers** | 0.10.x (if integration tests need real DB) | PostgreSQL container | Real PostgreSQL 16 for migration and query integration tests. Deterministic, isolated. |
| **faker-js** | 9.x | Synthetic data | Generates realistic test data (company names, URLs, dates). Satisfies synthetic-data-only mandate. |

### Coverage Requirements

| Metric | Target | Enforcement |
|---|---|---|
| Line coverage | >= 80% | Jest `--coverageThreshold` in CI |
| Branch coverage | >= 75% | Jest `--coverageThreshold` in CI |
| Changed-code coverage | No regression from baseline | diff-cover or Jest `--changedSince` |
| Security test coverage | 100% of STEST-JAT-* cases | Dedicated test suite with tag `@security` |

### Test Pyramid

| Layer | Scope | Count Target | Execution |
|---|---|---|---|
| Unit | Service methods, validators, DTOs | ~60-80 tests | < 10s, CI pre-integration |
| Integration | Controller + Service + DB (testcontainers) | ~20-30 tests | < 60s, CI pre-integration |
| Contract | DTO schema compatibility with frontend types | ~10 tests | < 5s, CI pre-integration |
| Security | STEST-JAT-01 through STEST-JAT-20 | 20 tests | < 30s, CI pre-integration |
| E2E | Full API flow with auth | ~10 tests | < 120s, pre-deployment validation |

---

## 6. Alternatives Rejected

### 6.1 Runtime

| Alternative | Reason Rejected |
|---|---|
| **Deno** | NestJS 11 does not officially support Deno. Ecosystem compatibility risk for passport, drizzle, and OpenTelemetry auto-instrumentation. |
| **Bun** | Production stability concerns for long-running server workloads at the time of this decision. NestJS official recommendation remains Node.js. |
| **Python/FastAPI** | Already used for AI workload (UoW-09). Using Node.js for this module maintains separation of concerns and avoids mixing runtimes in the same deployment unit. |

### 6.2 ORM / Database Access

| Alternative | Reason Rejected |
|---|---|
| **Prisma** | Heavier runtime (Rust query engine binary). Less control over generated SQL. JSONB handling requires `@db.JsonB` annotations without type-safe query building for JSONB predicates. |
| **TypeORM** | Maintenance concerns (slow release cadence). Active Record pattern encourages domain logic leakage into entities. Migration tooling less predictable. |
| **Kysely** | Strong SQL builder but lacks NestJS-native integration patterns. No built-in migration toolkit as mature as Drizzle Kit. |
| **Raw pg queries** | No type safety. Manual parameterization error-prone at scale. Maintenance burden for 4 tables with complex predicates. |

### 6.3 Framework

| Alternative | Reason Rejected |
|---|---|
| **Express (plain)** | No DI, no module system, no lifecycle hooks. Would require manual wiring of everything NestJS provides. |
| **Fastify (via NestJS)** | Marginal performance gain (~10-15%) does not justify ecosystem risk. passport-jwt integration is more mature with Express adapter. Target is 100 RPS, well within Express capacity. |
| **Hono** | Lightweight but no DI system. Would require custom module/guard/pipe infrastructure. Not justified for a modular monolith. |

### 6.4 Database

| Alternative | Reason Rejected |
|---|---|
| **DynamoDB** | JSONB queries (full-text search, array contains, range on dates) map poorly to DynamoDB's access patterns. Would require GSI explosion or OpenSearch integration for search. Cost advantage disappears with frequent scans. |
| **Aurora Serverless v2** | Overkill for < 100K rows. Minimum cost (~$43/month ACU baseline) exceeds RDS db.t4g.medium for this workload. Auto-scaling latency on cold start would violate p99 < 100ms target. |
| **Neon (serverless Postgres)** | Not AWS-native. Adds external provider dependency contrary to AWS-only target state. Connection pooling differences with Drizzle untested at scale. |

### 6.5 Object Storage

| Alternative | Reason Rejected |
|---|---|
| **EFS** | Unnecessary complexity for PDF blobs. S3 is cheaper, more durable (11 nines), and has native pre-signed URL support. |
| **Database BYTEA** | 20MB PDFs in PostgreSQL would bloat WAL, backups, and VACUUM. Violates separation of hot (relational) and cold (blob) data. |

### 6.6 Authentication

| Alternative | Reason Rejected |
|---|---|
| **Custom JWT validation** | Re-implementing JWKS caching, key rotation, clock skew is error-prone. passport-jwt + jwks-rsa is battle-tested and maintained. |
| **@nestjs/jwt** | Does not support JWKS fetching natively. Would still need jwks-rsa. passport-jwt provides the complete pipeline. |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
