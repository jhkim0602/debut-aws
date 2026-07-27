# Tech Stack Decisions — cover-letter-authoring

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for cover-letter-authoring (domain-entities.md, business-logic-model.md, business-rules.md)

---

## 1. Runtime & Language

### 1.1 Node.js Runtime

| Attribute | Decision |
|-----------|----------|
| Runtime | Node.js 22.x LTS (22.11.0+) |
| Rationale | LTS channel provides stability and security patches through April 2027. Native ESM support, V8 12.x with improved performance, and built-in `fetch` eliminate external HTTP client dependencies. |
| Constraint | Single runtime for all platform-api modules (shared NestJS process). |
| AWS Alignment | ECS Fargate / EC2 with official Node.js 22 Docker image. No Lambda cold-start concerns (long-running service). |

### 1.2 TypeScript

| Attribute | Decision |
|-----------|----------|
| Language | TypeScript 5.7.x (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`) |
| Rationale | Strict mode catches null/undefined errors at compile time. v5.7 provides `--isolatedDeclarations` for faster downstream type checking and satisfies `using` declarations for resource cleanup in stream handling. |
| Target | `ES2022` (supports top-level await, private fields, `Array.at()`) |
| Module | `NodeNext` (native ESM with `.js` extensions in imports) |

---

## 2. Framework & Libraries

### 2.1 NestJS Application Framework

| Attribute | Decision |
|-----------|----------|
| Framework | NestJS 11.x (11.0.0+) |
| Rationale | Module-based architecture matches domain boundary decomposition. Built-in DI container, guards, interceptors, and SSE support eliminate custom infrastructure. Platform-api is already NestJS; this module integrates as a feature module. |
| Key packages | `@nestjs/core@11`, `@nestjs/common@11`, `@nestjs/platform-express@11`, `@nestjs/schedule@5` (cron for purge jobs) |
| Alternative rejected | Fastify standalone (would require custom DI, guard system, module boundaries) |

### 2.2 Validation

| Attribute | Decision |
|-----------|----------|
| Library | `class-validator@0.14.x` + `class-transformer@0.5.x` |
| Rationale | NestJS's native validation pipe integration. Decorator-based validation on DTOs provides compile-time visible constraints and runtime enforcement. Handles the extensive input validation requirements (title length, tag patterns, stage enums, UUID format). |
| Alternative rejected | `zod` (excellent library but requires custom NestJS pipe integration; `class-validator` is idiomatic NestJS) |

### 2.3 SSE (Server-Sent Events)

| Attribute | Decision |
|-----------|----------|
| Library | NestJS built-in `@Sse()` decorator + `rxjs@7.x` `Observable` |
| Rationale | NestJS provides native SSE support via `Observable<MessageEvent>`. The coaching stream maps naturally to an async generator wrapped in an Observable. No external SSE library needed. |
| Streaming pattern | Async generator in service -> Observable adapter in controller -> NestJS SSE transport |
| Alternative rejected | `better-sse` (unnecessary; NestJS built-in is sufficient for single-connection SSE without pub/sub) |

### 2.4 UUID Generation

| Attribute | Decision |
|-----------|----------|
| Library | Node.js built-in `crypto.randomUUID()` (RFC 4122 v4) |
| Rationale | Zero-dependency; available since Node.js 19. Cryptographically secure. Matches PostgreSQL `gen_random_uuid()` for database-generated IDs. |
| Alternative rejected | `uuid@9` package (unnecessary dependency; built-in is identical) |

### 2.5 Hashing (SHA-256)

| Attribute | Decision |
|-----------|----------|
| Library | Node.js built-in `crypto.createHash('sha256')` |
| Rationale | Used for idempotency key hashing and AI coaching input hash (`input_hash` column). No external dependency needed. |

### 2.6 Scheduling (Background Jobs)

| Attribute | Decision |
|-----------|----------|
| Library | `@nestjs/schedule@5.x` (wraps `cron` package) |
| Rationale | Provides `@Cron()` decorators for draft purge (every 6h) and idempotency key cleanup (daily at 3 AM). Runs in-process; no external scheduler infrastructure needed at current scale. |
| Alternative rejected | AWS EventBridge + Lambda (over-engineered for two simple cleanup jobs; adds cold-start latency and deployment complexity for a 2-person team) |

---

## 3. Database & Storage

### 3.1 PostgreSQL

| Attribute | Decision |
|-----------|----------|
| Database | PostgreSQL 16.x (16.4+) via AWS RDS |
| Rationale | Provides `gen_random_uuid()`, JSONB for tags/meta, partial unique indexes (critical for `idx_ucl_owner_active`), CHECK constraints for state machine enforcement, and mature transaction isolation. Already the project's single schema authority. |
| Extensions | None specific to this unit (standard PostgreSQL features suffice) |
| Connection | TLS with certificate verification; connection pooling via application-level pool (Drizzle's built-in pg pool) |

### 3.2 Drizzle ORM

| Attribute | Decision |
|-----------|----------|
| ORM | Drizzle ORM 0.38.x |
| Rationale | Type-safe SQL builder with zero runtime overhead (no query plan caching layer). Schema-as-code produces typed queries matching the exact table definitions in domain-entities.md. Supports transactions, prepared statements, and raw SQL escape hatches. Migration generation from schema diffs. |
| Key packages | `drizzle-orm@0.38`, `drizzle-kit@0.30` (migrations), `pg@8.13` (PostgreSQL driver) |
| Schema location | `src/cover-letter-authoring/drizzle/schema.ts` |
| Migrations | `src/cover-letter-authoring/drizzle/migrations/` (versioned, rehearsed before deployment) |
| Alternative rejected | Prisma (heavier runtime, schema-first approach conflicts with schema-as-code pattern, slower cold start due to query engine binary) |
| Alternative rejected | TypeORM (decorator-based entity pattern has known issues with strict TypeScript and lazy initialization; query builder less type-safe than Drizzle) |
| Alternative rejected | Knex.js (query builder only, no schema-level type safety without significant manual type work) |

### 3.3 Connection Pooling

| Attribute | Decision |
|-----------|----------|
| Strategy | Application-level pool via `pg` driver (min: 5, max: 20 connections per process) |
| Rationale | At 50 RPS sustained for non-AI endpoints with queries completing in <10ms, 20 connections provide headroom. RDS Proxy adds latency and cost unnecessary at this scale. |
| Scale trigger | If connection count consistently hits max, evaluate RDS Proxy. |
| Alternative rejected | RDS Proxy (adds ~5ms latency per query; unnecessary at current 50 RPS target with 2 compute instances) |

---

## 4. AWS Services

### 4.1 AWS Bedrock (AI Generation)

| Attribute | Decision |
|-----------|----------|
| Service | Amazon Bedrock — ConverseStream API |
| Models | `anthropic.claude-3-haiku-20240307` (fast coaching, low-cost), `anthropic.claude-sonnet-4-20250514` (complex refinement) |
| SDK | `@aws-sdk/client-bedrock-runtime@3.700+` |
| Rationale | Managed inference eliminates GPU infrastructure management. ConverseStream provides native SSE-compatible token streaming. AWS IAM-based access (no API keys). Bedrock's content filtering provides baseline safety. Model selection per `coaching_mode`: DIRECTION/DRAFT use Haiku (speed), REFINE uses Sonnet (quality). |
| Authentication | IAM task role with `bedrock:InvokeModelWithResponseStream` permission on specific model ARNs. |
| Fallback | On Bedrock failure after retries (3x exponential backoff, max 30s total): emit error SSE event. No fallback to alternative provider. For CRUD operations: not applicable (no AI involved). |
| Region | Primary region (same as RDS); cross-region inference profile available if needed. |
| Alternative rejected | OpenAI API (external dependency, API key management, no IAM integration, egress cost, GDPR data residency concerns with external provider) |
| Alternative rejected | Self-hosted models on SageMaker (operational burden for 2-person team; Bedrock is managed) |

### 4.2 AWS RDS (PostgreSQL)

| Attribute | Decision |
|-----------|----------|
| Service | Amazon RDS PostgreSQL 16.x |
| Instance class | `db.t4g.medium` (2 vCPU, 4 GB RAM) — sufficient for 50 RPS + AI draft writes |
| Storage | gp3, 50 GB initial, auto-scaling to 200 GB |
| Multi-AZ | Yes (single standby for automatic failover; supports 99.5% availability target) |
| Encryption | AWS KMS managed key (AES-256) |
| Backup | Automated daily snapshots, 7-day retention (aligns with NFR-REL-003 RPO 24h) |
| Rationale | Managed PostgreSQL with automated patching, backup, failover. Shared database instance across all platform-api modules (single schema authority). |

### 4.3 AWS Secrets Manager

| Attribute | Decision |
|-----------|----------|
| Service | AWS Secrets Manager |
| Secrets stored | RDS master credentials (auto-rotated every 30 days) |
| Access | Application retrieves secret at startup via `@aws-sdk/client-secrets-manager`; caches in memory for rotation period. |
| Rationale | No static credentials in code or environment. Automatic rotation reduces exposure window. |

### 4.4 AWS KMS

| Attribute | Decision |
|-----------|----------|
| Service | AWS KMS (Key Management Service) |
| Usage | RDS encryption key; Secrets Manager envelope encryption |
| Key type | AWS managed keys (no customer-managed CMK needed at this scale) |
| Rationale | Transparent encryption for RDS storage and Secrets Manager values. AWS managed keys have no per-key cost. |

### 4.5 Compute (Shared)

| Attribute | Decision |
|-----------|----------|
| Service | AWS ECS Fargate or EC2 (final decision in infrastructure-design) |
| Rationale | Platform-api runs as a single NestJS process; this module is a NestJS feature module within that process. Compute choice is shared across all platform-api modules. |
| Scaling | Horizontal scaling via ECS service auto-scaling (CPU/memory target tracking). StreamRegistry is process-local (acceptable; see business-logic-model.md Section 6.2). |

---

## 5. Testing Stack

### 5.1 Unit Testing

| Attribute | Decision |
|-----------|----------|
| Framework | Vitest 3.x |
| Rationale | Native ESM support, TypeScript-first, fast execution (uses esbuild for transform). Compatible with NestJS testing utilities. Provides `vi.mock()` for DI mocking. |
| Coverage tool | `@vitest/coverage-v8` (V8 native coverage; accurate line/branch/function metrics) |
| Coverage target | 80% line coverage minimum (per NFR-MNT-001); changed-code coverage must not regress. |
| Alternative rejected | Jest (slower ESM support, requires additional transform config, larger dependency tree) |

### 5.2 Integration Testing

| Attribute | Decision |
|-----------|----------|
| Framework | Vitest 3.x (same runner as unit tests) |
| Database | Testcontainers (`@testcontainers/postgresql@10`) — real PostgreSQL 16 in Docker for each test suite |
| Rationale | Tests run against real PostgreSQL (not SQLite or mocks), verifying CHECK constraints, partial unique indexes, CASCADE behavior, and transaction isolation. Testcontainers provides isolated, reproducible database instances. |
| Alternative rejected | In-memory SQLite (feature parity gaps: no partial indexes, no CHECK constraints, no JSONB) |

### 5.3 Contract Testing

| Attribute | Decision |
|-----------|----------|
| Approach | Vitest-based HTTP contract tests against running NestJS test module |
| Rationale | Validates request/response schemas, error codes, and HTTP status codes match the API specification. Uses `@nestjs/testing` `createTestingModule()` for isolated module testing. |

### 5.4 AI/Stream Testing

| Attribute | Decision |
|-----------|----------|
| Approach | Mocked `CareerAiAdapter` for unit tests; recorded response fixtures for integration tests |
| Rationale | AI responses are non-deterministic. Unit tests mock the adapter interface. Integration tests use recorded Bedrock response fixtures (token stream replay) to verify SSE event generation, draft persistence, and error handling without live Bedrock calls. |
| Live AI tests | Optional smoke test suite (runs against Bedrock in CI with rate limiting; not in fast feedback loop) |

### 5.5 Security Testing

| Attribute | Decision |
|-----------|----------|
| SAST | ESLint security plugins (`eslint-plugin-security@3`), TypeScript strict mode |
| Dependency scanning | `npm audit` + Snyk/Socket in CI pipeline |
| Integration security tests | Auth bypass, ownership violation, rate limit, and injection tests in Vitest suite |

---

## 6. Alternatives Rejected

### 6.1 Language/Runtime Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| Deno | Ecosystem compatibility risk with NestJS; team familiarity with Node.js; no Deno-native NestJS support. |
| Bun runtime (production) | Used for tooling only (bun scripts); production runtime stability unproven for long-running NestJS servers with SSE streams. |
| Go / Rust | Different language from existing platform-api (NestJS/TypeScript); team expertise cost; breaks module-in-process architecture. |

### 6.2 Framework Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| Express.js (standalone) | No DI, no module system, no guards/interceptors. Would require rebuilding NestJS's infrastructure. |
| Fastify (standalone) | Same as Express; additionally, platform-api standardized on NestJS. |
| tRPC | Type-safe RPC but requires co-located client/server types; Next.js frontend uses REST API conventions. |
| GraphQL (Apollo/Mercurius) | Over-engineered for this domain's access patterns (mostly CRUD + streaming). REST + SSE is simpler and sufficient. |

### 6.3 Database Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| DynamoDB | Single-table design complexity for relational data (questions belong to cover letters, FKs to resumes/postings). No transaction isolation for CAS patterns. No partial unique indexes. |
| Aurora Serverless v2 | Higher cost at low traffic; scaling latency during cold periods. Standard RDS Multi-AZ meets 99.5% SLA at lower cost for current scale. |
| MongoDB | Relational integrity constraints (FK CASCADE, partial unique indexes, CHECK constraints) are critical for this domain's invariants. Document model would push enforcement entirely to application. |

### 6.4 AI Service Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| OpenAI GPT-4 API | External provider (not AWS-native); requires API key management; data leaves AWS boundary; no IAM integration. Project mandate: AWS-only target state. |
| SageMaker hosted model | Operational burden (model deployment, scaling, patching) disproportionate for 2-person team. Bedrock provides managed inference. |
| LangChain / LlamaIndex | Abstraction layer adds complexity without value for single-model, single-use-case streaming. Direct SDK call is simpler and more debuggable. |

### 6.5 Caching Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| Redis / ElastiCache | BR-CL-20 forbids caching cover letter content outside PostgreSQL. Idempotency store uses PostgreSQL for simplicity and transactional consistency. At 50 RPS, DB queries <100ms p99, caching adds complexity without need. |
| DAX (DynamoDB Accelerator) | Not using DynamoDB. |

### 6.6 Message Queue Alternatives

| Alternative | Reason Rejected |
|-------------|-----------------|
| SQS for AI job queue | BR-CL-20 states job queue management belongs to `job-control` unit, not this module. AI coaching uses synchronous SSE streaming, not async jobs. |
| EventBridge for domain events | BR-CL-20 states event sourcing is not in scope for this unit. |

---

## 7. Version Pinning Summary

| Component | Version | Pin Strategy |
|-----------|---------|-------------|
| Node.js | 22.11.x | Docker image tag in Dockerfile |
| TypeScript | 5.7.x | `package.json` `devDependencies` exact |
| NestJS | 11.0.x | `package.json` `dependencies` caret (^11.0.0) |
| Drizzle ORM | 0.38.x | `package.json` `dependencies` tilde (~0.38.0) |
| pg (driver) | 8.13.x | `package.json` `dependencies` caret (^8.13.0) |
| @aws-sdk/client-bedrock-runtime | 3.700.x | `package.json` `dependencies` caret (^3.700.0) |
| class-validator | 0.14.x | `package.json` `dependencies` caret (^0.14.0) |
| Vitest | 3.x | `package.json` `devDependencies` caret (^3.0.0) |
| @testcontainers/postgresql | 10.x | `package.json` `devDependencies` caret (^10.0.0) |
| PostgreSQL (RDS) | 16.4 | RDS engine version in IaC |

All versions locked via `pnpm-lock.yaml`. CI runs `pnpm install --frozen-lockfile`.

---

## 8. Decision Constraints Respected

| Constraint | How Respected |
|------------|---------------|
| AWS-only target state | Bedrock (not OpenAI), RDS (not external DB), KMS/Secrets Manager (not Vault), IAM roles (not API keys). |
| No EKS | Compute is ECS Fargate or EC2; no Kubernetes resources. |
| No hardcoded secrets | IAM task roles + Secrets Manager; zero static keys in code. |
| No runtime DDL | Drizzle migrations versioned and rehearsed; schema changes via migration files only. |
| Single schema authority | Drizzle schema definition is authoritative; no duplicate ORM entities. |
| 80% coverage floor | Vitest + V8 coverage; per-workload enforcement in CI. |
| Synthetic data only | Testcontainers with synthetic fixtures; no real user data. |
| 2-person team | Managed services (Bedrock, RDS, Secrets Manager) minimize operational burden. No self-hosted models, no custom schedulers, no external message queues in this module. |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
