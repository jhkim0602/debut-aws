# Tech Stack Decisions — platform-core

## Upstream Coverage

Consumes: requirements.md §NFR-PERF, §NFR-SEC, §NFR-REL, §NFR-MNT; functional-design artifacts for platform-core

---

## 1. Runtime & Language

### 1.1 Node.js Runtime

| Decision | Details |
|---|---|
| Runtime | Node.js 22 LTS (v22.x) |
| Rationale | Active LTS with support until April 2027; native `fetch`; stable ESM; performance improvements in V8 Maglev compiler; AsyncLocalStorage performance for correlation ID propagation |
| Alternative rejected | Node.js 20 LTS — still supported but misses V8 12.x optimizations and native WebSocket improvements |
| Constraint | ECS Fargate base image: `node:22-slim` (Debian bookworm) for minimal attack surface |

### 1.2 TypeScript

| Decision | Details |
|---|---|
| Language | TypeScript 5.7.x (`"typescript": "^5.7.0"`) |
| Strict mode | `strict: true` in `tsconfig.json` (includes `strictNullChecks`, `noImplicitAny`, `strictFunctionTypes`) |
| Additional flags | `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noPropertyAccessFromIndexSignature: true` |
| Rationale | Type safety reduces runtime errors at API boundaries; strict mode enforces null handling critical for security (nullable DB columns); aligns with `NFR-MNT-002` toolchain requirement |
| Build target | `ES2022` (Node.js 22 supports all ES2022+ features natively) |
| Module system | ESM (`"type": "module"` in package.json; NestJS 11 supports ESM) |

---

## 2. Framework & Libraries

### 2.1 NestJS 11

| Decision | Details |
|---|---|
| Framework | NestJS 11.0.x (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`) |
| Rationale | Modular architecture maps directly to platform-core module boundaries (AuthModule, IdentityModule, CareerProfileModule, CommunityModule, SquadModule, NotificationModule, ContentCatalogModule, HealthModule, TelemetryModule); built-in DI container enforces module encapsulation per BR-PC-12; guards/interceptors/filters pipeline matches the request processing pipeline; NestJS 11 drops legacy decorators for standard TC39 stage-3 decorators |
| Express adapter | `@nestjs/platform-express` 11.0.x — chosen over Fastify for Passport.js ecosystem compatibility and wider middleware ecosystem |
| Constraint respected | AWS-only target state — NestJS is runtime-agnostic, deployable on ECS Fargate without vendor lock-in |

### 2.2 Authentication Libraries

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| `passport` | 0.7.x | Authentication middleware framework | De facto standard for NestJS auth; strategy pattern aligns with multi-provider future |
| `passport-jwt` | 4.0.x | JWT extraction and basic validation | Extracts Bearer token from Authorization header; delegates verification to custom logic |
| `jwks-rsa` | 3.1.x | JWKS fetching and key resolution | Handles Cognito JWKS endpoint; built-in caching, rate limiting, single-flight; supports RS256 |
| `@nestjs/passport` | 11.0.x | NestJS integration for Passport strategies | Provides `AuthGuard`, strategy registration, and request context decoration |

**Decision rationale**: Passport + jwks-rsa provide the JWKS cache algorithm specified in business-logic-model.md section 3.1 (TTL, grace period, single-flight). The `jwks-rsa` library's `RateLimiter` and `cache` options directly implement the security requirements for JWKS endpoint protection.

### 2.3 Validation & Transformation

| Library | Version | Purpose | Rationale |
|---|---|---|---|
| `class-validator` | 0.14.x | DTO input validation with decorators | Declarative validation rules at controller boundary; whitelist mode strips unknown properties per BR-PC-14 |
| `class-transformer` | 0.5.x | Request/response serialization | `plainToInstance` with `excludeExtraneousValues: true` for strict input whitelist; `instanceToPlain` for response shaping |

**Configuration**: Global `ValidationPipe` with `{ whitelist: true, forbidNonWhitelisted: false, transform: true, transformOptions: { enableImplicitConversion: false } }`. This strips unknown fields silently (no 400 for extra fields) while enforcing declared constraints.

### 2.4 Health Checks

| Library | Version | Purpose |
|---|---|---|
| `@nestjs/terminus` | 11.0.x | Health check framework with built-in indicators |

Implements `/health` (readiness) and `/health/live` (liveness) per business-logic-model.md section 9. Custom health indicators for PostgreSQL (query timeout 500ms), JWKS cache freshness, and SQS reachability.

### 2.5 Observability

| Library | Version | Purpose |
|---|---|---|
| `@opentelemetry/sdk-node` | 0.57.x | OpenTelemetry SDK initialization |
| `@opentelemetry/auto-instrumentations-node` | 0.52.x | Auto-instrumentation for HTTP, pg, Express |
| `@opentelemetry/exporter-trace-otlp-http` | 0.57.x | OTLP export to CloudWatch/X-Ray via ADOT collector |

**Rationale**: OpenTelemetry is the vendor-neutral observability standard. AWS Distro for OpenTelemetry (ADOT) sidecar in ECS converts OTLP to X-Ray traces and CloudWatch metrics without code changes. Aligns with `NFR-OPS-004` correlation requirement.

### 2.6 Utility Libraries

| Library | Version | Purpose |
|---|---|---|
| `rxjs` | 7.8.x | NestJS interceptors, event handling | Required by NestJS core; used for response transformation and timeout operators |
| `reflect-metadata` | 0.2.x | Decorator metadata reflection | Required by NestJS DI and class-validator |

---

## 3. Database & Storage

### 3.1 PostgreSQL 16

| Decision | Details |
|---|---|
| Database | PostgreSQL 16 on Amazon RDS |
| Rationale | Native JSONB with `jsonb_path_ops` GIN indexes for skills/tags search; robust ACID transactions for atomic counter updates (likes, comments); advanced partial indexes for filtered queries; pg 16 adds parallel VACUUM and logical replication improvements |
| Connection | `pg` driver 8.13.x via connection pool |
| Pool config | Min 5 / Max 20 connections per ECS task instance; idle timeout 30s; statement timeout 5000ms |
| Constraint | Single schema authority (U7 `data-contracts`); platform-core does not run DDL; Drizzle ORM generates type-safe queries only |

### 3.2 Drizzle ORM 0.44.x

| Decision | Details |
|---|---|
| ORM | Drizzle ORM 0.44.x |
| Rationale | Type-safe SQL generation without runtime query parsing overhead; schema-as-code aligns with single schema authority; zero-overhead prepared statements; no hidden N+1 queries; explicit transaction boundaries; does NOT generate or run DDL at application startup (migrations owned by data-contracts unit) |
| Alternative rejected | Prisma — heavier runtime engine (Rust binary); generates own migration files (conflicts with single DDL authority); connection pooling limitations; larger cold-start on Fargate |
| Alternative rejected | TypeORM — decorator-heavy; runtime metadata reflection overhead; implicit lazy loading leads to N+1; migration runner conflicts with schema authority |
| Alternative rejected | Raw `pg` queries — no type safety at query construction time; manual result mapping error-prone |

### 3.3 Redis 7 (ElastiCache)

| Decision | Details |
|---|---|
| Cache | Redis 7.x on Amazon ElastiCache Serverless |
| Purpose | Session/identity mapping cache (cognito_sub to user_id+status); rate limiting counters; future: pub/sub for notification real-time delivery |
| Client | `ioredis` 5.x (to be added to dependencies) |
| Rationale | Sub-millisecond latency for auth check acceleration (target: <50ms p99 including cache hit); TTL-based expiry for session entries; atomic increment for rate limiting; ElastiCache Serverless auto-scales without capacity planning |
| Failure mode | Cache-aside pattern; Redis unavailable degrades to PostgreSQL direct lookup; no data loss |
| Constraint | No application state stored exclusively in Redis; all authoritative data in PostgreSQL |

### 3.4 Connection Resilience

| Component | Strategy |
|---|---|
| PostgreSQL pool | Retry on connection error (max 3 attempts, 100ms backoff); pool eviction on idle timeout; `pg` pool error event handling |
| Redis client | Auto-reconnect with exponential backoff (100ms base, 30s max); read-through on reconnect; command queue during disconnect (max 100 commands, 5s timeout) |
| JWKS HTTP fetch | Single-flight coalescing; 3s timeout; circuit breaker (3 failures / 30s window) |

---

## 4. AWS Services

### 4.1 Compute: ECS Fargate

| Decision | Details |
|---|---|
| Service | Amazon ECS on Fargate |
| Rationale | Serverless container execution; no cluster management; horizontal scaling via desired-count; aligns with "no EKS" project constraint; task-level IAM roles for least privilege; integrates with ALB for health-check-driven deployment |
| Task size | 0.5 vCPU / 1 GB memory (initial; auto-scaling adjusts) |
| Auto-scaling | Target tracking on CPU utilization (60%) and ALB request count per target (100 RPS); min 2 / max 8 tasks |
| Deployment | Rolling update (min healthy 50%, max 200%); circuit breaker enabled; rollback on deployment failure |

### 4.2 Identity: Amazon Cognito

| Decision | Details |
|---|---|
| Service | Amazon Cognito User Pool |
| Purpose | User registration, authentication, MFA, password management, token issuance |
| Integration | Platform-core validates Cognito-issued JWTs only; does NOT call Cognito Admin APIs at request time |
| Rationale | Managed identity provider eliminates custom password storage; RS256 JWT with JWKS rotation; MFA capability; Cognito groups map to application roles; aligns with `NFR-SEC-001` boundary validation and AWS-only target |
| Constraint | No custom auth Lambda triggers in this unit; standard Cognito hosted UI or API auth flow |

### 4.3 Load Balancing: ALB

| Decision | Details |
|---|---|
| Service | Application Load Balancer |
| Purpose | TLS termination, health-check routing, request distribution to ECS tasks |
| Health check | `GET /health` every 30s; healthy threshold 2; unhealthy threshold 3; timeout 5s |
| Listener rules | HTTPS:443 only; HTTP:80 redirects to HTTPS; path-based routing for future multi-service |

### 4.4 Secrets: Secrets Manager + SSM Parameter Store

| Decision | Details |
|---|---|
| Secrets Manager | Database credentials, Redis AUTH token (rotatable) |
| SSM Parameter Store | Cognito Pool ID, Client IDs, SQS queue URL, OTEL endpoint (static config) |
| Rationale | Separation of rotatable secrets (Secrets Manager with rotation Lambda) from static configuration (Parameter Store, free tier); ECS native integration for both |

### 4.5 Messaging: Amazon SQS

| Decision | Details |
|---|---|
| Service | Amazon SQS Standard Queue |
| Purpose | Transactional outbox relay for domain events (notification creation, async processing) |
| Rationale | Managed queue with at-least-once delivery; dead-letter queue for failed processing; no polling infrastructure needed (consumer in separate task); VPC endpoint avoids internet egress |
| Constraint | Platform-core produces messages only; consumption handled by separate worker or Lambda |

### 4.6 CDN: CloudFront + S3

| Decision | Details |
|---|---|
| Service | CloudFront distribution + S3 origin |
| Purpose | Avatar images, static assets (tech logos, backgrounds) |
| Rationale | Low-latency global delivery; S3 origin with OAC (Origin Access Control); no direct S3 public access; aligns with `NFR-PERF-003` web vitals (LCP optimization) |

### 4.7 Monitoring: CloudWatch + X-Ray

| Decision | Details |
|---|---|
| Service | CloudWatch Logs, Metrics, Alarms + X-Ray traces |
| Integration | ADOT (AWS Distro for OpenTelemetry) sidecar in ECS task; receives OTLP from application |
| Alarms | Auth failure rate > 10/min; p99 latency > 500ms; 5xx rate > 1%; health check failures |
| Rationale | Native AWS observability; no additional vendor; X-Ray provides distributed trace visualization; CloudWatch Logs Insights for ad-hoc query |

---

## 5. Testing Stack

### 5.1 Unit & Integration Testing

| Tool | Version | Purpose |
|---|---|---|
| Jest | 29.7.x | Test runner, assertion, mocking |
| ts-jest | 29.2.x | TypeScript compilation for Jest |
| `@nestjs/testing` | 11.0.x | NestJS testing utilities (TestingModule, overrideProvider) |
| `supertest` | 7.x (to add) | HTTP integration testing against NestJS app |

### 5.2 Test Categories

| Category | Scope | Coverage Target | Tools |
|---|---|---|---|
| Unit tests | Individual services, guards, pipes, validators | 80% line coverage per module | Jest + mocked dependencies |
| Integration tests | Module-level with real TestingModule DI | Key business flows (auth, profile CRUD, community) | Jest + `@nestjs/testing` + in-memory DB or testcontainers |
| Contract tests | API endpoint request/response shapes | All public endpoints | supertest + Jest |
| Security tests | Auth bypass, injection, rate limiting | All SEC-* acceptance criteria | supertest + crafted payloads |

### 5.3 Test Infrastructure

| Tool | Purpose |
|---|---|
| `testcontainers` (to add) | Ephemeral PostgreSQL 16 + Redis 7 containers for integration tests |
| `@faker-js/faker` (to add) | Deterministic synthetic data generation (seeded) |
| `nock` (to add) | HTTP mock for Cognito JWKS endpoint in unit tests |

### 5.4 Quality Gates

| Gate | Threshold | Enforcement |
|---|---|---|
| Line coverage | >= 80% per module | Jest `coverageThreshold` in config |
| Branch coverage | >= 70% per module | Jest `coverageThreshold` |
| Changed-file coverage | No regression from baseline | CI coverage diff check |
| Type safety | Zero `tsc` errors with strict mode | `tsc --noEmit` in CI |
| Lint | Zero ESLint errors | `eslint --max-warnings 0` |
| Format | Prettier-consistent | `prettier --check` |
| Security audit | Zero Critical/High in `npm audit` | CI blocking gate |

---

## 6. Alternatives Rejected

### 6.1 Framework Alternatives

| Alternative | Reason for Rejection |
|---|---|
| **Express (bare)** | No built-in DI, module system, guards, or interceptors; would require assembling equivalent functionality manually; higher maintenance burden for 2-person team |
| **Fastify** | Faster raw throughput but incompatible with some Passport.js middleware; smaller NestJS ecosystem support; throughput difference negligible at 200 RPS target |
| **Hono** | Lightweight but no DI container; no module encapsulation; not suitable for monolithic domain service with 9 modules |
| **tRPC** | Type-safe but couples client and server; platform-core serves multiple clients (web, mobile future, inter-service); REST+OpenAPI provides broader compatibility |

### 6.2 ORM Alternatives

| Alternative | Reason for Rejection |
|---|---|
| **Prisma** | Rust query engine binary adds cold-start latency on Fargate; generates own migrations conflicting with single DDL authority (data-contracts unit); connection pool managed externally by Prisma engine |
| **TypeORM** | Decorator-heavy metadata reflection; implicit eager/lazy loading causes N+1; active record pattern mixes concerns; migration runner conflicts with schema authority |
| **Kysely** | Strong type safety but less ecosystem maturity; no built-in relation mapping; requires more boilerplate for complex joins |
| **MikroORM** | Unit of Work pattern adds complexity; identity map conflicts with stateless request model; smaller community |

### 6.3 Database Alternatives

| Alternative | Reason for Rejection |
|---|---|
| **MySQL/Aurora MySQL** | Weaker JSONB support (no GIN indexes on JSON); less capable partial indexes; PostgreSQL's ACID semantics and CTE support better fit complex domain queries |
| **DynamoDB** | Eventual consistency conflicts with atomic counter requirements; no ACID transactions across items; complex access patterns (community feed with tags, skills search) poorly fit single-table design at this scale |
| **MongoDB** | No ACID transactions for multi-document operations needed by like+counter atomicity; schema-less conflicts with strict type safety requirement |

### 6.4 Cache Alternatives

| Alternative | Reason for Rejection |
|---|---|
| **Memcached** | No persistence; no pub/sub for future notification delivery; no atomic increment for rate limiting |
| **DynamoDB DAX** | Over-engineered for simple key-value cache; higher cost; slower cold start |
| **In-process LRU** | Lost on task restart; not shared across ECS task instances; rate limiting requires shared state |

### 6.5 Identity Provider Alternatives

| Alternative | Reason for Rejection |
|---|---|
| **Auth0** | Non-AWS; adds external dependency; higher cost at scale; conflicts with AWS-only target state |
| **Keycloak (self-hosted)** | Operational burden for 2-person team; requires persistent compute; Java memory overhead |
| **Custom JWT issuance** | Security risk of custom implementation; no managed MFA; password storage liability; violates NFR-SEC-001 |
| **Firebase Auth** | Non-AWS; Google Cloud dependency; conflicts with AWS-only constraint |

### 6.6 Compute Alternatives

| Alternative | Reason for Rejection |
|---|---|
| **EKS** | Explicitly forbidden by project constraint; operational complexity exceeds team capacity |
| **Lambda** | Cold start latency incompatible with <50ms auth check target; connection pooling limitations with RDS; WebSocket upgrade not natively supported |
| **EC2** | Manual scaling; patching burden; no serverless benefits; higher operational overhead |
| **App Runner** | Limited customization (no sidecar for ADOT, no fine-grained IAM, limited VPC integration) |

---

## Review

**Reviewer**: aidlc-architecture-reviewer-agent
**Verdict**: READY
