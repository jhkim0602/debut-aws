# Tech Stack Decisions -- job-control

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for job-control

| Artifact | Section | Reference |
|---|---|---|
| Requirements | NFR-PERF-001~005, NFR-SEC-001~007, NFR-REL-001~005, NFR-MNT-001~006 | `inception/requirements-analysis/requirements.md` |
| Unit of Work | UoW-08 job-control | `inception/units-generation/unit-of-work.md` |
| Application Design | D2 ECS Fargate (NestJS), services.md | `inception/application-design/services.md` |
| Component Methods | 4.4 JobApplication, JobExecutionPort | `inception/application-design/component-methods.md` |
| Domain Entities | Full DDL, state machine, JSONB contracts | `construction/job-control/functional-design/domain-entities.md` |
| Business Logic | Outbox relay, lease acquisition, reconciler flows | `construction/job-control/functional-design/business-logic-model.md` |
| Project Rules | AWS-only target, no EKS, single shared env | `aidlc/spaces/default/memory/project.md` |

---

## 1. Runtime & Language

### 1.1 TypeScript 5.7.x (strict mode)

| Attribute | Value |
|---|---|
| Version | `^5.7.0` (pinned minor via lockfile) |
| Strict mode | `strict: true` in tsconfig.json (includes strictNullChecks, noImplicitAny, strictFunctionTypes) |
| Target | ES2022 (Node.js 20 LTS supports all ES2022 features natively) |
| Module | CommonJS (NestJS default; ESM migration deferred to framework support maturity) |

**Rationale**: TypeScript strict mode catches null/undefined errors at compile time, critical for the CAS-based state machine where null lease tokens have semantic meaning (INV-02). Version 5.7+ provides satisfies operator, const type parameters, and improved template literal types used in the discriminated union payload definitions.

**Constraint respected**: NFR-MNT-002 mandates TypeScript with `tsc` as the type checker. Strict mode satisfies NFR-MNT-006 (no type suppression ratchet).

### 1.2 Node.js 20 LTS

| Attribute | Value |
|---|---|
| Version | 20.x LTS (active LTS until April 2026, maintenance until April 2027) |
| Base image | `node:20-alpine` (minimal attack surface) |

**Rationale**: Node.js 20 is the current LTS with stable `fetch`, `crypto.subtle`, and `structuredClone`. The Fargate runtime matches the development environment. Alpine base minimizes CVE surface area for container scanning (NFR-SEC-005).

---

## 2. Framework & Libraries

### 2.1 NestJS 11.x

| Attribute | Value |
|---|---|
| Version | `^11.0.0` |
| Platform | Express (via `@nestjs/platform-express`) |
| Modules used | `@nestjs/common`, `@nestjs/core`, `@nestjs/config`, `@nestjs/passport`, `@nestjs/terminus`, `@nestjs/schedule` |

**Rationale**: NestJS provides dependency injection, module boundaries, guard/interceptor/filter pipeline, and lifecycle hooks that map directly to the job-control architecture: guards for auth (SEC-JC-AUTH-01~09), interceptors for correlation ID propagation, exception filters for error envelope standardization (NFR-MNT-005), and `@nestjs/schedule` for cron-based reconcilers (outbox relay, lease expiry, DLQ reconciler).

**AWS-only alignment**: NestJS runs on ECS Fargate without any Kubernetes dependency. The framework is runtime-agnostic and does not bind to any non-AWS infrastructure.

### 2.2 Drizzle ORM 0.44.x

| Attribute | Value |
|---|---|
| Version | `^0.44.0` |
| Dialect | `drizzle-orm/pg-core` |
| Driver | `pg` (node-postgres) `^8.13.0` |
| Migration tool | `drizzle-kit` (dev dependency) |

**Rationale**: Drizzle provides type-safe SQL with zero runtime overhead and explicit query construction. Critical for the CAS pattern (BR-JC-06) where `WHERE version = :v` conditions must be precisely controlled. Unlike ORMs with magic (TypeORM, Prisma), Drizzle gives full SQL visibility while preventing injection via parameterized queries (OWASP A03). The schema-as-code approach satisfies NFR-MNT-004 (single schema authority) and enables versioned migrations without runtime DDL (project Forbidden rule).

**Key capabilities used**:
- `sql` template literal for CAS conditions
- Transaction support for outbox atomicity (BR-JC-16)
- JSON/JSONB column typing with TypeScript generics
- Partial index definitions matching domain-entities.md DDL
- Connection pool configuration via `pg.Pool`

### 2.3 @aws-sdk/client-sqs 3.x

| Attribute | Value |
|---|---|
| Version | `^3.650.0` (latest v3 minor at time of decision) |
| Queue type | FIFO (.fifo suffix) |
| Authentication | Default credential chain (ECS task role) |

**Rationale**: AWS SDK v3 is modular (only SQS client imported, not full SDK), tree-shakeable, and uses the default credential provider chain which resolves ECS task role credentials automatically. This satisfies NFR-SEC-004 (no static keys) and SEC-JC-AUTH-09.

**FIFO queue rationale**: MessageDeduplicationId=jobId provides SQS-level deduplication (BR-JC-18). MessageGroupId=jobType provides per-type ordering guarantees for fair scheduling without a custom priority queue.

### 2.4 @nestjs/schedule (cron)

| Attribute | Value |
|---|---|
| Version | `^5.0.0` (NestJS 11 compatible) |
| Underlying library | `cron` (via `@nestjs/schedule`) |

**Rationale**: Three background processes require periodic execution: outbox relay (2s), lease expiry reconciler (30s), DLQ reconciler (60s). `@nestjs/schedule` provides decorator-based cron within the NestJS DI container, sharing the same module instance, DB pool, and SQS client. No external scheduler (CloudWatch Events, Step Functions) needed for sub-minute intervals.

**Constraint**: Runs in-process. If the NestJS instance crashes, reconcilers stop. Acceptable because: (a) ECS restarts the task within seconds, (b) the state machine is crash-safe by design (CAS + lease expiry), and (c) NFR-REL-001 requires 99.5% not 99.99%.

### 2.5 Passport + passport-jwt + jwks-rsa

| Attribute | Value |
|---|---|
| passport | `^0.7.0` |
| passport-jwt | `^4.0.1` |
| jwks-rsa | `^3.1.0` |

**Rationale**: Standard authentication middleware integrated with NestJS via `@nestjs/passport`. `jwks-rsa` fetches and caches public keys from the OIDC JWKS endpoint, enabling key rotation without redeployment. Supports both user JWT and service token validation through separate strategies.

### 2.6 class-validator + class-transformer

| Attribute | Value |
|---|---|
| class-validator | `^0.14.1` |
| class-transformer | `^0.5.1` |

**Rationale**: NestJS DTO validation pipeline. Used for request payload schema validation (BR-JC-28), size checking (BR-JC-29), and input sanitization at the HTTP boundary (NFR-SEC-001). Decorators provide declarative validation rules that are inspectable and testable.

### 2.7 OpenTelemetry SDK

| Attribute | Value |
|---|---|
| @opentelemetry/sdk-node | `^0.57.0` |
| @opentelemetry/auto-instrumentations-node | `^0.52.0` |
| @opentelemetry/exporter-trace-otlp-http | `^0.57.0` |

**Rationale**: Distributed tracing satisfies NFR-PERF-005 (separate internal vs external latency measurement) and NFR-OPS-004 (correlation across deployment versions and requests). Auto-instrumentation captures pg, express, and HTTP client spans without manual code. OTLP HTTP exporter sends to AWS X-Ray via the OpenTelemetry Collector sidecar or ADOT (AWS Distro for OpenTelemetry).

### 2.8 rxjs 7.8.x

| Attribute | Value |
|---|---|
| Version | `^7.8.1` |

**Rationale**: NestJS core peer dependency. Used internally by NestJS for interceptor chains and event handling. Not used directly in job-control business logic (imperative async/await preferred for clarity in CAS operations).

---

## 3. Database & Storage

### 3.1 PostgreSQL 16

| Attribute | Value |
|---|---|
| Version | 16.x (AWS RDS) |
| Instance class | db.t4g.medium (initial; ARM-based for cost efficiency) |
| Storage | gp3, encrypted, auto-scaling |
| Connection pooling | Application-level via `pg.Pool` (min: 5, max: 20) |

**Rationale**: PostgreSQL 16 provides partial indexes (for idempotency uniqueness constraint `uq_async_job_idempotency_live`), JSONB with GIN indexing (for resource_ref lookups), CHECK constraints (for state machine enforcement), and DEFERRABLE constraints (for the idempotency unique constraint). These features are used directly in the domain-entities.md DDL.

**Performance alignment**: With connection pool max=20 and the CAS pattern, p99 enqueue latency of < 50ms is achievable for single-row INSERT + outbox INSERT in one transaction. Status poll < 30ms p99 is achievable via the `idx_async_job_tenant_status` index on (tenant_id, status, created_at DESC).

**Constraint respected**: Single schema authority (team.md Mandated rule). All DDL managed via Drizzle migrations. No runtime DDL (project Forbidden).

### 3.2 AWS SQS FIFO Queues

| Attribute | Value |
|---|---|
| Queue type | FIFO |
| Queues | Per-job-type queues (5 total): `-url-import.fifo`, `-resume-normalize.fifo`, `-ai-generation.fifo` (shared by 4 types), plus 1 DLQ per queue |
| Content-based dedup | Disabled (explicit MessageDeduplicationId = jobId) |
| Visibility timeout | Matches lease duration per job type (120s-300s) |
| Redrive policy | maxReceiveCount: 3, then route to DLQ |

**Rationale**: FIFO guarantees exactly-once delivery within the 5-minute deduplication window (BR-JC-18). Per-type queues prevent slow AI generation jobs from blocking fast URL imports. The DLQ with maxReceiveCount=3 matches the domain's max_attempts configuration (domain-entities.md section 6).

**AWS-only alignment**: SQS is fully managed, serverless, and requires no provisioned capacity. Scales to the 1000 messages/s target without configuration changes (SQS FIFO supports 3000 messages/s with batching, 300 without).

### 3.3 AWS S3 (Large Payload Storage)

| Attribute | Value |
|---|---|
| Bucket | `<project>-job-payloads-<account>-<region>` |
| Purpose | Store payloads exceeding SQS message size limit (256 KB) |
| Lifecycle | Objects expire after 7 days (payloads are transient references) |
| Encryption | SSE-S3 (AES-256) |

**Rationale**: The claim-check pattern (OutboxMessageBody.payloadRef = 'S3') handles edge cases where job payloads approach the 256 KB limit. S3 provides durable storage with automatic cleanup via lifecycle rules.

---

## 4. AWS Services

### 4.1 Service Map

| AWS Service | Purpose in job-control | IAM Actions Required |
|---|---|---|
| ECS Fargate | Compute runtime for NestJS process | (managed by ECS service) |
| RDS PostgreSQL 16 | Primary data store (async_job, outbox, DLQ, event log) | (accessed via pg driver, not IAM auth) |
| SQS FIFO | Job dispatch to ai-jobs workers | sqs:SendMessage, sqs:ReceiveMessage, sqs:DeleteMessage, sqs:GetQueueAttributes |
| S3 | Large payload storage (claim-check pattern) | s3:PutObject, s3:GetObject on specific prefix |
| Secrets Manager | DB credentials with rotation | secretsmanager:GetSecretValue |
| SSM Parameter Store | Queue URLs, configuration | ssm:GetParameter, ssm:GetParametersByPath |
| CloudWatch Logs | Structured application logs | logs:CreateLogStream, logs:PutLogEvents |
| X-Ray / ADOT | Distributed tracing | xray:PutTraceSegments, xray:PutTelemetryRecords |
| KMS | Encryption key management (aws/rds, aws/sqs) | (implicit via service-managed keys) |

### 4.2 IAM Role Design

| Role | Trust Policy | Permissions |
|---|---|---|
| `job-control-task-role` | ECS Tasks service principal | SQS (specific queue ARNs), S3 (specific bucket/prefix), Secrets Manager (specific secret ARN), SSM (specific path prefix), CloudWatch Logs, X-Ray |
| `job-control-task-execution-role` | ECS Tasks service principal | ECR pull, CloudWatch Logs (log group creation), Secrets Manager (for container env injection) |

**Constraint respected**: No `*` resource wildcards. All permissions scoped to specific ARNs. Short-lived credentials via task role (NFR-SEC-003, NFR-SEC-004). No static keys (project Forbidden).

---

## 5. Testing Stack

### 5.1 Unit Testing

| Tool | Version | Purpose |
|---|---|---|
| Jest | `^29.7.0` | Test runner, assertion library, mocking |
| ts-jest | `^29.2.0` | TypeScript compilation for test files |
| @nestjs/testing | `^11.0.0` | NestJS module testing utilities (TestingModule) |

**Coverage target**: 80% line coverage per workload (NFR-MNT-001). Changed-code coverage must not regress below baseline.

### 5.2 Integration Testing

| Tool | Purpose |
|---|---|
| testcontainers (PostgreSQL) | Disposable PostgreSQL 16 container for DB integration tests |
| @aws-sdk/client-sqs-mock or localstack | SQS FIFO queue simulation for outbox relay tests |
| supertest | HTTP endpoint integration testing through NestJS application |

### 5.3 Contract Testing

| Concern | Approach |
|---|---|
| JobApplication API contract | OpenAPI schema validation; request/response schema tests |
| JobExecutionPort API contract | Service-to-service contract tests with typed DTOs |
| SQS message contract | JSON schema validation of OutboxMessageBody against consumer expectations |
| Database schema contract | Drizzle schema matches actual DB (migration drift detection) |

### 5.4 Security Testing

| Tool | Purpose | Gate |
|---|---|---|
| gitleaks / trufflehog | Secret detection in source | CI pre-merge (blocking) |
| npm audit / Snyk | Dependency vulnerability scanning | CI pre-merge (Critical/High blocking per NFR-SEC-005) |
| eslint-plugin-security | Static analysis for common security patterns | CI pre-merge (blocking) |
| OWASP ZAP (DAST) | API security scan in isolated validation window | Pre-deployment (blocking on High+) |

### 5.5 Performance Testing

| Tool | Purpose | Target |
|---|---|---|
| k6 or Artillery | Load testing enqueue and status poll endpoints | Enqueue < 50ms p99; Status poll < 30ms p99 at NFR-PERF-001 load |
| pg_stat_statements | Query performance monitoring | Identify slow queries; validate index usage |

---

## 6. Alternatives Rejected

### 6.1 BullMQ / Redis-based Job Queue

| Criterion | BullMQ | Chosen (SQS + Outbox) |
|---|---|---|
| AWS-only target | Requires Redis (ElastiCache) -- additional managed service | SQS is native AWS, no additional infra |
| Durability | Redis persistence is best-effort; AOF/RDB not comparable to SQS | SQS provides cross-AZ durability by default |
| Exactly-once semantics | Requires careful Redis scripting | FIFO deduplication built-in |
| Operational overhead | Redis cluster sizing, failover, memory management | SQS is serverless, zero operational overhead |
| Cost at scale | ElastiCache instance cost even at low utilization | SQS pay-per-message |

**Decision**: Rejected. Adds operational burden and non-AWS dependency. SQS + transactional outbox provides equivalent reliability guarantees with zero infrastructure management.

### 6.2 TypeORM

| Criterion | TypeORM | Chosen (Drizzle ORM) |
|---|---|---|
| CAS query control | Active Record/Data Mapper patterns abstract away WHERE conditions; harder to express `WHERE version = :v` precisely | SQL-first; explicit parameterized conditions |
| Performance | Generates complex JOINs; lazy loading surprises | Generates predictable, minimal SQL |
| Type safety | Decorator-based; runtime validation | Schema-as-code; compile-time type inference |
| Migration | Synchronize mode risks runtime DDL | Migration-only approach; no auto-sync |
| Bundle size | Large (includes all dialects) | Modular (pg-core only) |

**Decision**: Rejected. TypeORM's abstraction layer conflicts with the CAS pattern's need for precise SQL control. Runtime DDL capability (synchronize) violates project Forbidden rules.

### 6.3 Prisma ORM

| Criterion | Prisma | Chosen (Drizzle ORM) |
|---|---|---|
| Raw SQL for CAS | Requires `$executeRaw` -- loses type safety | Native SQL template with full type inference |
| Partial indexes | Not supported in Prisma schema | Supported via Drizzle schema definition |
| JSONB typing | Limited generic support | Full TypeScript generic mapping |
| Cold start | Prisma Client generation + engine binary | Zero generation step; direct driver usage |

**Decision**: Rejected. Prisma's schema DSL cannot express the partial unique indexes and complex CHECK constraints required by domain-entities.md. The query engine binary adds cold-start latency on Fargate task startup.

### 6.4 AWS Step Functions (for job orchestration)

| Criterion | Step Functions | Chosen (Custom state machine) |
|---|---|---|
| Latency | Minimum 50ms per state transition (API call overhead) | Sub-millisecond CAS in single DB transaction |
| Cost | $0.025 per 1000 state transitions | Negligible (DB operation) |
| State complexity | 9 states with CAS, lease, cancel semantics exceed Step Functions' state model | Full control over transition logic |
| Observability | CloudWatch only | Custom event log + OpenTelemetry |
| Vendor lock-in | Heavy Step Functions ASL dependency | Portable state machine logic |

**Decision**: Rejected. Step Functions cannot express the CAS-based concurrency model, lease management, or the cooperative cancel protocol. The per-transition cost at 1000 jobs/s would be $2,160/day. The custom state machine in PostgreSQL provides sub-millisecond transitions at negligible marginal cost.

### 6.5 Amazon EventBridge Scheduler (for reconcilers)

| Criterion | EventBridge Scheduler | Chosen (@nestjs/schedule) |
|---|---|---|
| Minimum interval | 1 minute | Any interval (2s for outbox relay) |
| Invocation overhead | HTTP trigger to endpoint | In-process function call |
| Cold start | Requires endpoint availability | Already running in same process |
| Complexity | Additional AWS resource + IAM + retry config | Two decorator lines per reconciler |

**Decision**: Rejected. Outbox relay requires 2-second polling interval, below EventBridge Scheduler's 1-minute minimum. In-process scheduling eliminates the complexity of an external trigger, separate IAM permissions, and cold-start concerns.

### 6.6 Amazon MQ / RabbitMQ

| Criterion | Amazon MQ | Chosen (SQS FIFO) |
|---|---|---|
| Operational overhead | Broker instances, version upgrades, storage | Fully managed, serverless |
| AWS-native | Managed but not serverless; requires instance sizing | Native AWS serverless service |
| Cost model | Instance-hour based (always on) | Pay per message (scales to zero) |
| FIFO guarantee | Requires configuration and may reorder under load | Built-in FIFO with deduplication |

**Decision**: Rejected. Adds operational burden (broker sizing, patching, failover) contrary to the 2-person team constraint. SQS FIFO provides equivalent messaging semantics with zero operational overhead.

### 6.7 Knex.js (Query Builder)

| Criterion | Knex | Chosen (Drizzle ORM) |
|---|---|---|
| Type safety | Manual type annotations; no compile-time validation | Full inference from schema definition |
| Schema-as-code | Migration files but no runtime schema object | Schema object is both migration source and runtime type |
| NestJS integration | Manual provider setup | First-class NestJS module patterns available |

**Decision**: Rejected. Knex lacks compile-time type safety for query results. Drizzle provides the same SQL expressiveness with full TypeScript inference, reducing runtime type errors in CAS condition construction.

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
