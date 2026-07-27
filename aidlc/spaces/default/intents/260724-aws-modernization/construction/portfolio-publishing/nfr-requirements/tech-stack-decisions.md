# Tech Stack Decisions -- portfolio-publishing

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for portfolio-publishing

| Artifact | Path |
|---|---|
| Requirements | `inception/requirements-analysis/requirements.md` (NFR-PERF-*, NFR-SEC-*, NFR-REL-*, NFR-MNT-*) |
| Application Design | `inception/application-design/services.md` (S2 platform-api, D2 NestJS module) |
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Logic | `construction/portfolio-publishing/functional-design/business-logic-model.md` |
| Unit of Work | `inception/units-generation/units/UoW-06-portfolio-publishing.md` |

---

## 1. Runtime & Language

### TypeScript 5.7.x (strict mode)

| Attribute | Value |
|---|---|
| Version | `~5.7` (latest patch in 5.7 series) |
| Config | `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noEmit: true` (tsc for type-checking only; build via framework) |
| Target | `ES2022` (Node.js 22 LTS runtime support) |
| Module | `ESNext` with `moduleResolution: "bundler"` |
| Rationale | Project-wide TypeScript standardization (NFR-MNT-002). Strict mode catches null/undefined issues at compile time. 5.7 provides stable decorator metadata for NestJS and satisfies Drizzle ORM requirements. |

### Node.js 22 LTS

| Attribute | Value |
|---|---|
| Version | `22.x` (Active LTS as of 2026-07) |
| Rationale | LTS guarantees security patches for 30 months. Required by NestJS 11. Native ESM support, stable `fetch`, `crypto.subtle` for JWT verification. |
| Constraint | Single runtime across all NestJS modules in `platform-api`. |

---

## 2. Framework & Libraries

### NestJS 11.x

| Attribute | Value |
|---|---|
| Version | `^11.0.0` |
| Rationale | Application Design mandates NestJS as the platform-api framework (service S2, domain D2). Version 11 is the current stable major with native ESM support, improved dependency injection performance, and TypeScript 5.7 decorator support. Shared across all platform-api domain modules. |
| Key modules | `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@nestjs/passport`, `@nestjs/config` |
| Constraint | This unit is a NestJS module (`PortfolioModule`) registered in the platform-api application. It does NOT run as a standalone service. |

### Zod 3.x (Input Validation)

| Attribute | Value |
|---|---|
| Version | `^3.23` |
| Rationale | Runtime schema validation at API boundaries (NFR-SEC-001, NFR-MNT-005). TypeScript-first, zero dependencies, produces typed outputs. Validates all JSONB content shapes (HeroSection, AboutSection, etc.) and request DTOs. Replaces class-validator for better type inference and composability. |
| Usage | API request DTOs, JSONB content validation before persistence, publish allowlist verification |

### Passport + passport-jwt

| Attribute | Value |
|---|---|
| Version | `@nestjs/passport ^10.0`, `passport-jwt ^4.0` |
| Rationale | JWT authentication with RS256 verification against identity service JWKS endpoint. Industry-standard NestJS integration. Extracts verified `userId` from token without trusting client-supplied values (NFR-SEC-001, FR-IAM-003). |

### nestjs-throttler 6.x

| Attribute | Value |
|---|---|
| Version | `^6.0` |
| Rationale | Rate limiting for AI generation dispatch, asset upload, and portfolio creation endpoints. In-memory or Redis-backed. Prevents Bedrock cost abuse and storage flooding (SEC-PP-NET-08 through SEC-PP-NET-11). |

### uuid (v4 generation)

| Attribute | Value |
|---|---|
| Version | `^10.0` (or Node.js native `crypto.randomUUID()`) |
| Rationale | All entity IDs are UUIDv4 (non-sequential, non-enumerable). Prefer `crypto.randomUUID()` from Node.js 22 (zero-dependency). |

---

## 3. Database & Storage

### PostgreSQL 16

| Attribute | Value |
|---|---|
| Version | `16.x` (AWS RDS) |
| Rationale | Shared database for platform-api. Version 16 provides improved JSONB performance, enhanced parallel query execution, and logical replication improvements. Required for `gen_random_uuid()`, partial indexes, and JSONB operators used in domain-entities.md schema. |
| Schema | `portfolio` schema within the shared database. Migrations owned by UoW-01 `data-contracts`. |
| Constraint | No runtime DDL. All schema changes via versioned forward/backward migrations (FR-DAT-002). |

### Drizzle ORM 0.36.x

| Attribute | Value |
|---|---|
| Version | `^0.36` |
| Rationale | Type-safe SQL query builder with zero runtime overhead. Produces parameterized queries (prevents SQL injection per OWASP A03). Supports PostgreSQL-specific features: JSONB operators, partial indexes, CHECK constraints. Lighter than Prisma (no query engine binary). Schema-first approach aligns with single schema authority (FR-DAT-001). |
| Key packages | `drizzle-orm`, `drizzle-kit` (migration tooling used by data-contracts), `@neondatabase/serverless` or `pg` driver |
| Driver | `pg` (node-postgres) `^8.13` with connection pooling |

### AWS S3

| Attribute | Value |
|---|---|
| Service | Amazon S3 Standard |
| SDK | `@aws-sdk/client-s3 ^3.700`, `@aws-sdk/s3-request-presigner ^3.700` |
| Rationale | Durable object storage for portfolio assets (images, PDFs). Pre-signed URLs for direct browser upload (no application proxy needed). Server-side encryption (SSE-S3). Lifecycle rules for orphaned asset cleanup. |
| Bucket structure | `portfolio-assets/{userId}/{portfolioId}/{assetId}/{filename}` |
| Constraints | No public bucket access. OAC for CloudFront. Deny non-SSL. Max object size enforced by pre-signed URL conditions. |

### AWS CloudFront

| Attribute | Value |
|---|---|
| Service | Amazon CloudFront |
| SDK | `@aws-sdk/client-cloudfront ^3.700` |
| Rationale | CDN for portfolio asset delivery and published portfolio read path. Provides <50ms read latency globally (performance target). Edge caching reduces origin load. Invalidation API ensures content freshness on publish/unpublish (BR-PP-07). |
| Configuration | OAC for S3 origin; custom header for ALB origin; TLS 1.2+ viewer policy; 300s default TTL; invalidation on publish. |

### AWS SQS

| Attribute | Value |
|---|---|
| Service | Amazon SQS (Standard Queue) |
| SDK | `@aws-sdk/client-sqs ^3.700` |
| Rationale | Decouples AI generation dispatch from synchronous request path. Absorbs burst without dropping requests. Provides at-least-once delivery with visibility timeout for job processing. Dead-letter queue for failed generation jobs. SSE-SQS encryption. |
| Configuration | Visibility timeout: 60s; message retention: 4 days; DLQ after 3 failed receives; VPC endpoint access. |

### AWS Bedrock (AI Generation)

| Attribute | Value |
|---|---|
| Service | Amazon Bedrock (Claude models via Anthropic provider) |
| SDK | `@aws-sdk/client-bedrock-runtime ^3.700` |
| Rationale | AWS-native LLM inference for portfolio content generation. No external API keys needed (IAM-authenticated). Supports streaming responses for the bounded-stream draft flow. Aligns with AWS-only target state (project.md §Tech Stack). |
| Model | `anthropic.claude-sonnet-4-20250514` (or latest approved model at implementation time) |
| Constraint | Generation is async via SQS. Draft streaming is bounded (max 30s, max tokens configured per section type). |

---

## 4. AWS Services

### Service Map

| AWS Service | Purpose | Access Pattern |
|---|---|---|
| RDS PostgreSQL 16 | Persistent storage for portfolio data, assets metadata, drafts, published views | Private subnet; application IAM role + password auth via Secrets Manager |
| S3 | Portfolio asset object storage (images, PDFs) | Pre-signed PUT (upload); CloudFront OAC (read); application role (HEAD, delete) |
| CloudFront | CDN for asset delivery + published portfolio reads | Public edge; OAC to S3; custom header to ALB origin |
| SQS | Async job queue for AI portfolio generation | VPC endpoint; producer (app) and consumer (worker in same app) |
| Bedrock | LLM inference for content generation | VPC endpoint or public endpoint; IAM role auth |
| Secrets Manager | Database credentials, rotation | Application task role reads at startup |
| KMS | Encryption key management (RDS, optionally S3 if CMK desired) | Transparent via RDS/S3 managed encryption |
| CloudWatch | Logs, metrics, alarms | Application emits structured logs; CDK creates dashboards and alarms |
| IAM | Task roles, service roles, resource policies | Least-privilege per service; no static keys |

### IAM Role Boundaries

| Role | Permissions (least-privilege) |
|---|---|
| `portfolio-app-task-role` | `s3:PutObject`, `s3:GetObject`, `s3:HeadObject`, `s3:DeleteObject` (scoped to portfolio bucket); `sqs:SendMessage`, `sqs:ReceiveMessage`, `sqs:DeleteMessage` (scoped to generation queue); `cloudfront:CreateInvalidation` (scoped to distribution); `bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream` (scoped to approved model); `secretsmanager:GetSecretValue` (scoped to DB secret) |
| `portfolio-s3-bucket-policy` | Deny all except CloudFront OAC principal and `portfolio-app-task-role` |
| `portfolio-sqs-policy` | Deny access from outside VPC endpoint |

### CDK Construct Approach

| Attribute | Value |
|---|---|
| Tool | AWS CDK v2 (TypeScript) |
| Version | `^2.170` |
| Rationale | IaC aligned with application language (TypeScript). Type-safe infrastructure definitions. `cdk-nag` for security policy validation. Supports future account separation via parameterized constructs (FR-OPS-001). |
| Constraint | No Kubernetes constructs (EKS excluded). No Terraform (team standardized on CDK). |

---

## 5. Testing Stack

### Unit Tests: Vitest 3.x

| Attribute | Value |
|---|---|
| Version | `^3.0` |
| Rationale | Fast TypeScript-native test runner with ESM support. Compatible with NestJS module testing. Built-in coverage via `v8` provider. Shared across all platform-api modules for consistency. |
| Coverage target | 80% line coverage for this module (NFR-MNT-001). Changed-code coverage must not regress. |
| Configuration | `vitest.config.ts` with `@vitest/coverage-v8` |

### Integration Tests: Vitest + Testcontainers

| Attribute | Value |
|---|---|
| Testcontainers | `^10.0` (`@testcontainers/postgresql`) |
| Rationale | Real PostgreSQL 16 container for integration tests. Validates Drizzle queries, JSONB operations, CHECK constraints, and CAS behavior against actual database. No mock drift. |
| Scope | Repository operations, publish flow (transaction), generation result handling, asset lifecycle |

### Contract Tests: Pact 13.x (if cross-unit contracts exist)

| Attribute | Value |
|---|---|
| Version | `^13.0` (`@pact-foundation/pact`) |
| Rationale | Consumer-driven contracts between portfolio-publishing and identity service (user handle sync), job-control (generation job lifecycle). Ensures API compatibility without running full integration. |

### E2E / API Tests: Supertest

| Attribute | Value |
|---|---|
| Version | `^7.0` |
| Rationale | HTTP-level testing of NestJS controllers. Validates authentication, authorization, input validation, error responses. Used with NestJS `Test.createTestingModule()`. |

### Security Testing

| Tool | Purpose | Version |
|---|---|---|
| `eslint-plugin-security` | SAST for common Node.js security anti-patterns | `^3.0` |
| `gitleaks` | Secret detection in source | `^8.20` (CI) |
| `npm audit` | Dependency vulnerability scanning | Built-in (npm 10+) |
| `cdk-nag` | IaC security policy validation | `^2.30` (CDK construct) |

### Mocking

| Tool | Purpose |
|---|---|
| `vitest` built-in mocks | Service layer mocking for unit tests |
| `aws-sdk-client-mock ^4.0` | AWS SDK v3 client mocking (S3, SQS, CloudFront, Bedrock) |
| `nock ^14.0` | HTTP mocking for external service calls in integration tests |

---

## 6. Alternatives Rejected

### 6.1 ORM: Prisma (Rejected)

| Factor | Prisma | Drizzle (Selected) |
|---|---|---|
| Bundle size | ~15MB query engine binary | Zero binary; ~200KB |
| Type safety | Generated client; schema-first | TypeScript-native; schema-as-code |
| Raw SQL escape hatch | Limited `$queryRaw` | Full SQL builder with type inference |
| PostgreSQL JSONB | Basic support | First-class operators |
| Migration authority | Prisma Migrate (own format) | drizzle-kit (SQL-based, portable) |
| Decision | Rejected: binary size, limited JSONB support, migration lock-in | Selected: lightweight, full PostgreSQL feature access, aligns with single schema authority |

### 6.2 Validation: class-validator (Rejected)

| Factor | class-validator | Zod (Selected) |
|---|---|---|
| Type inference | Requires class + decorators; types are duplicated | Schema IS the type (z.infer) |
| Composability | Inheritance-based; complex nested validation is verbose | Functional composition; union/intersection/transform |
| Runtime overhead | Reflection metadata | Zero reflection; pure functions |
| Decision | Rejected: type duplication, decorator verbosity for complex JSONB shapes | Selected: single source of truth for types + validation |

### 6.3 Queue: Redis/BullMQ (Rejected)

| Factor | BullMQ (Redis) | SQS (Selected) |
|---|---|---|
| Managed service | Requires ElastiCache + management | Fully managed, serverless |
| Durability | Redis persistence (RDB/AOF); data loss risk on failover | Built-in message durability; 4-day retention |
| Cost at low volume | ElastiCache minimum: ~$12/month idle | Pay-per-request; near-zero at low volume |
| DLQ | Manual implementation | Native DLQ with redrive |
| AWS-only alignment | External dependency pattern | Native AWS service |
| Decision | Rejected: operational overhead of Redis cluster for simple async job dispatch | Selected: zero-ops, durable, cost-effective, AWS-native |

### 6.4 CDN: Self-managed Nginx/Varnish (Rejected)

| Factor | Self-managed cache | CloudFront (Selected) |
|---|---|---|
| Operations | Must manage, scale, patch | Fully managed edge network |
| Global distribution | Single-region unless replicated | 450+ edge locations |
| S3 integration | Custom origin fetch logic | Native OAC; zero-config |
| Invalidation | Manual purge logic | API-driven, propagates in <60s |
| Cost | EC2/container cost + bandwidth | Pay-per-request; free tier 1TB/month |
| Decision | Rejected: operational burden for 2-person team; no benefit over managed CDN | Selected: zero-ops, native S3 integration, meets <50ms read target |

### 6.5 AI Provider: OpenAI API (Rejected)

| Factor | OpenAI API | AWS Bedrock (Selected) |
|---|---|---|
| Authentication | API key (static secret) | IAM role (no static keys) |
| Network path | Public internet | VPC endpoint (private) |
| AWS alignment | External dependency | Native AWS service |
| Key management | Must rotate API key manually | Automatic via IAM |
| Data residency | Data leaves AWS | Stays within AWS region |
| Decision | Rejected: static API key violates NFR-SEC-004; data leaves controlled perimeter; not AWS-native | Selected: IAM-authenticated, private network, AWS-only target state |

### 6.6 Test Runner: Jest (Rejected)

| Factor | Jest | Vitest (Selected) |
|---|---|---|
| ESM support | Experimental; requires transforms | Native ESM |
| TypeScript | Requires ts-jest or SWC preset | Native via esbuild |
| Speed | Slower on large test suites | 2-5x faster (Vite-based) |
| Configuration | Complex for ESM + TypeScript + NestJS | Minimal config |
| Decision | Rejected: ESM/TypeScript friction; slower execution | Selected: faster, simpler config, native TypeScript/ESM |

### 6.7 IaC: Terraform (Rejected)

| Factor | Terraform | AWS CDK (Selected) |
|---|---|---|
| Language | HCL (separate language) | TypeScript (same as application) |
| Type safety | Limited (HCL types) | Full TypeScript types for all AWS resources |
| Team expertise | Requires HCL knowledge | Reuses existing TypeScript skills |
| Security validation | tfsec/checkov | cdk-nag (integrated) |
| Decision | Rejected: separate language; team already uses TypeScript; CDK provides stronger typing | Selected: same language as application, type-safe constructs, integrated security checks |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
