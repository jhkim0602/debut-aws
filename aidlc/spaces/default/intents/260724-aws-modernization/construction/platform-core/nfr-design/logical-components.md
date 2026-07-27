# Logical Components — platform-core

## Upstream Coverage

- Consumes: `construction/platform-core/functional-design/business-logic-model.md` §1 (module architecture), §2 (request pipeline)
- Consumes: `construction/platform-core/functional-design/domain-entities.md` (all tables and relationships)
- Consumes: `construction/platform-core/nfr-requirements/security-requirements.md` (auth pipeline, RBAC layers)
- Consumes: `construction/platform-core/nfr-requirements/reliability-requirements.md` (circuit breakers, health checks, degradation)
- Consumes: `construction/platform-core/nfr-requirements/performance-requirements.md` (caching, connection pools, async processing)
- Consumes: `construction/platform-core/nfr-requirements/scalability-requirements.md` (stateless design, outbox relay)
- Consumes: `construction/platform-core/nfr-requirements/tech-stack-decisions.md` (NestJS 11, Drizzle, ioredis, pg)

---

## 1. Logical Component Inventory

### 1.1 Component Map

```
┌─────────────────────────────────────────────────────────────────────────┐
│                     platform-core (NestJS Application)                    │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                          │
│  ┌─── INFRASTRUCTURE LAYER ──────────────────────────────────────────┐  │
│  │                                                                    │  │
│  │  [C1] AuthModule          [C2] TelemetryModule                    │  │
│  │    - JwksCacheService       - OtelBootstrapService                │  │
│  │    - JwtVerifierService     - MetricsService                      │  │
│  │    - AuthGuard              - TracingInterceptor                   │  │
│  │    - RoleGuard                                                    │  │
│  │                                                                    │  │
│  │  [C3] HealthModule         [C4] SharedInfraModule                 │  │
│  │    - HealthController        - CorrelationMiddleware              │  │
│  │    - PgHealthIndicator       - HttpExceptionFilter                │  │
│  │    - RedisHealthIndicator    - ValidationPipe (global)            │  │
│  │    - JwksHealthIndicator     - CircuitBreakerService              │  │
│  │    - SqsHealthIndicator      - RetryService                      │  │
│  │                               - RateLimitGuard                    │  │
│  │                               - AuditService                      │  │
│  │                                                                    │  │
│  └────────────────────────────────────────────────────────────────────┘  │
│                                                                          │
│  ┌─── DOMAIN LAYER ─────────────────────────────────────────────────┐   │
│  │                                                                    │  │
│  │  [C5] IdentityModule       [C6] CareerProfileModule               │  │
│  │    - IdentityService          - ProfileService                    │  │
│  │    - IdentityRepository       - ProfileRepository                 │  │
│  │    - IdentityCacheService     - ProfileController                 │  │
│  │    - UserStatusService                                            │  │
│  │                                                                    │  │
│  │  [C7] CommunityModule      [C8] SquadModule                      │  │
│  │    - PostService              - SquadService                      │  │
│  │    - CommentService           - MembershipService                 │  │
│  │    - LikeService              - SquadRepository                   │  │
│  │    - PostRepository           - MembershipRepository              │  │
│  │    - CommentRepository        - SquadController                   │  │
│  │    - LikeRepository                                               │  │
│  │    - CommunityController                                          │  │
│  │                                                                    │  │
│  │  [C9] NotificationModule   [C10] ContentCatalogModule             │  │
│  │    - NotificationService      - ContentQueryService               │  │
│  │    - NotificationRepository   - ContentRepository (read-only)     │  │
│  │    - NotificationController   - ContentCatalogController          │  │
│  │                                                                    │  │
│  └────────────────────────────────────────────────────────────────────┘  │
│                                                                          │
│  ┌─── DATA/INTEGRATION LAYER ───────────────────────────────────────┐   │
│  │                                                                    │  │
│  │  [C11] DatabaseModule       [C12] CacheModule                     │  │
│  │    - DrizzleOrmProvider       - RedisClientProvider                │  │
│  │    - PgPoolProvider           - RedisCacheService                  │  │
│  │    - TransactionService       - RedisCircuitBreakerDecorator       │  │
│  │                                                                    │  │
│  │  [C13] OutboxModule                                               │  │
│  │    - OutboxRelayService                                           │  │
│  │    - OutboxRepository                                             │  │
│  │    - SqsPublishService                                            │  │
│  │                                                                    │  │
│  └────────────────────────────────────────────────────────────────────┘  │
│                                                                          │
└─────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Component Responsibilities

| ID | Component | Primary Responsibility | Tables Owned | External Dependencies |
|---|---|---|---|---|
| C1 | AuthModule | JWT verification, JWKS cache, principal resolution | None | Cognito JWKS endpoint (HTTPS) |
| C2 | TelemetryModule | OpenTelemetry bootstrap, metrics, traces | None | ADOT sidecar (localhost:4317) |
| C3 | HealthModule | Liveness and readiness probes | None | All (probes dependencies) |
| C4 | SharedInfraModule | Cross-cutting concerns (correlation, errors, rate limiting, circuit breakers, audit) | None | Redis (rate limiting) |
| C5 | IdentityModule | User identity mapping, status management, authorization | `users` | Redis (identity cache) |
| C6 | CareerProfileModule | Profile CRUD, visibility management | `user_profiles` | None |
| C7 | CommunityModule | Posts, comments, likes, feed queries | `community_posts`, `community_post_comments`, `community_post_likes` | None |
| C8 | SquadModule | Squad lifecycle, membership, invitations | `squads`, `squad_memberships` | None |
| C9 | NotificationModule | Notification create/read/list, mark-read | `notifications` | None |
| C10 | ContentCatalogModule | Read-only content queries | `content_items` (SELECT only) | None |
| C11 | DatabaseModule | PostgreSQL connection pool, Drizzle ORM, transactions | None (infrastructure) | RDS PostgreSQL |
| C12 | CacheModule | Redis client, caching operations, circuit breaker wrapping | None (infrastructure) | ElastiCache Redis |
| C13 | OutboxModule | Transactional outbox relay, SQS publishing | `outbox` | SQS (platform-core-events queue) |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Dependency Graph

```
HTTP Request
  │
  ├─ C4.CorrelationMiddleware ─────────────────────────────────────────┐
  ├─ C4.RateLimitGuard ──→ C12 (Redis INCR)                           │
  ├─ C1.AuthGuard ──→ C1.JwtVerifier ──→ C1.JwksCache                │
  │                  ──→ C5.IdentityService ──→ C12 (cache) / C11 (db)│
  ├─ C4.ValidationPipe                                                 │
  │                                                                    │
  ├─ [Domain Controller] ──→ [Domain Service]                          │
  │     C6.ProfileController ──→ C6.ProfileService ──→ C11             │
  │     C7.CommunityController ──→ C7.PostService ──→ C11 + C13       │
  │     C8.SquadController ──→ C8.SquadService ──→ C11                │
  │     C9.NotificationController ──→ C9.NotificationService ──→ C11  │
  │     C10.ContentCatalogController ──→ C10.ContentQueryService ──→ C11│
  │                                                                    │
  └─ C4.HttpExceptionFilter (on error) ──→ C2.MetricsService          │
                                                                       │
  Background:                                                          │
    C13.OutboxRelayService ──→ C11 (poll) ──→ SQS (publish)           │
    C7.CounterReconciliationJob ──→ C11                                │
    C1.JwksProactiveRefresh ──→ Cognito JWKS                           │
```

### 2.2 Module Import Rules (NestJS DI Boundaries)

| Consumer Module | Imports From | Injected Services |
|---|---|---|
| AuthModule | SharedInfraModule, CacheModule | CircuitBreakerService, RedisCacheService |
| IdentityModule | AuthModule, DatabaseModule, CacheModule | JwtVerifierService (for internal use), DrizzleOrm, RedisCacheService |
| CareerProfileModule | DatabaseModule, SharedInfraModule | DrizzleOrm, AuditService |
| CommunityModule | DatabaseModule, SharedInfraModule, OutboxModule | DrizzleOrm, AuditService, OutboxRepository |
| SquadModule | DatabaseModule, SharedInfraModule | DrizzleOrm, AuditService |
| NotificationModule | DatabaseModule, SharedInfraModule | DrizzleOrm, AuditService |
| ContentCatalogModule | DatabaseModule | DrizzleOrm (SELECT only) |
| OutboxModule | DatabaseModule, CacheModule | DrizzleOrm, SqsClient |
| HealthModule | DatabaseModule, CacheModule, AuthModule, OutboxModule | PgPool, Redis, JwksCache, SqsClient |

**Forbidden imports** (enforce via ESLint `no-restricted-imports` or NestJS module boundary):
- Domain modules MUST NOT import other domain modules directly
- Domain modules MUST NOT import AuthModule internals (only use AuthGuard via decorator)
- ContentCatalogModule MUST NOT import DrizzleOrm write methods (read-only contract)

### 2.3 Inter-Module Communication Contracts

Domain modules communicate ONLY through:
1. **Outbox events** (async, via OutboxModule): CommunityModule writes `PostPublished` event; NotificationModule's consumer creates notification
2. **Shared database reads** (not inter-module calls): NotificationModule reads `users.display_name` for notification titles via JOIN, not by calling IdentityModule
3. **NestJS DI injection** (infrastructure only): All domain modules inject `TransactionService` from DatabaseModule, not from each other

---

## 3. Failure Domain Analysis

### 3.1 Failure Domain Boundaries

| Domain | Components | Shared Failure Trigger | Isolation Boundary |
|---|---|---|---|
| **FD-1: Authentication** | C1 (AuthModule), C5 (IdentityModule), C12 (CacheModule — identity cache portion) | JWKS endpoint unreachable OR Redis + PostgreSQL both down | JWKS circuit breaker (600s grace); Redis fallback to PostgreSQL |
| **FD-2: Business Logic** | C6, C7, C8, C9, C10 (all domain modules) | PostgreSQL unavailable | pg circuit breaker → 503; domain modules cannot function without DB |
| **FD-3: Async Processing** | C13 (OutboxModule) | SQS unavailable OR PostgreSQL outbox table corrupted | SQS circuit breaker; outbox durable in PostgreSQL; relay pauses |
| **FD-4: Observability** | C2 (TelemetryModule) | ADOT sidecar crashed OR CloudWatch unreachable | Fire-and-forget; zero impact on request processing |
| **FD-5: Health Reporting** | C3 (HealthModule) | Health check logic bug | Separate from business logic; worst case: false positive unhealthy → unnecessary task replacement |

### 3.2 Failure Isolation Guarantees

| Guarantee | Mechanism |
|---|---|
| Redis failure does not cause HTTP errors | Redis circuit breaker returns MISS; auth falls through to PostgreSQL |
| SQS failure does not affect request latency | Outbox relay is background; business TX commits without waiting for SQS |
| Telemetry failure does not affect requests | OpenTelemetry exporter errors caught and suppressed; no throw |
| ADOT sidecar crash does not affect app | OTLP export to localhost:4317 fails silently; app continues |
| Single domain module panic does not cascade | NestJS exception filter catches; returns 500 for that request only; other requests unaffected |
| Slow query in one module does not block others | Per-request connection acquire from pool; statement timeout 5s kills runaway queries |

---

## 4. Blast Radius Mapping

### 4.1 Component Failure Impact

| Failed Component | Direct Impact | Indirect Impact | Blast Radius |
|---|---|---|---|
| **C1: AuthModule** | ALL authenticated endpoints return 401/403 | All domain modules unreachable | CRITICAL — total service outage for authenticated traffic |
| **C5: IdentityModule** | User mapping fails; new logins broken | AuthGuard cannot resolve UserIdentity | CRITICAL — same as AuthModule failure |
| **C11: DatabaseModule** | All writes and reads fail | All domain modules + OutboxModule | CRITICAL — total service outage (503) |
| **C12: CacheModule** | Rate limiting and identity cache unavailable | Auth latency increases; rate limits permissive | LOW — degraded only; all endpoints still functional |
| **C13: OutboxModule** | Events not delivered to SQS | Notifications delayed; downstream consumers starved | LOW — no user-facing impact; operator alert |
| **C7: CommunityModule** | Community endpoints (posts, comments, likes) fail | No cascade to other domains | MEDIUM — partial feature outage (community only) |
| **C6: CareerProfileModule** | Profile endpoints fail | No cascade | LOW — partial feature outage (profiles only) |
| **C8: SquadModule** | Squad endpoints fail | No cascade | LOW — partial feature outage (squads only) |
| **C9: NotificationModule** | Notification endpoints fail | No cascade | LOW — partial feature outage (notifications only) |
| **C10: ContentCatalogModule** | Content catalog endpoints fail | No cascade | LOW — partial feature outage (content only) |
| **C2: TelemetryModule** | No traces or metrics | Reduced observability | ZERO — no user impact |
| **C3: HealthModule** | Health checks report incorrectly | ALB may remove task from rotation | MEDIUM — false unhealthy triggers unnecessary replacement |

### 4.2 External Dependency Failure Impact

| Dependency | Failure Mode | Impact | Recovery |
|---|---|---|---|
| **Cognito JWKS** | Endpoint unreachable | Grace period (600s): no impact; after: new key tokens fail | Automatic on endpoint recovery |
| **RDS PostgreSQL** | Primary AZ failure | Multi-AZ failover (60-120s): brief connection errors | Automatic DNS failover; pg pool reconnects |
| **ElastiCache Redis** | Node failure | Identity cache + rate limiting degraded; all endpoints still work | Automatic ElastiCache recovery; app uses fallback |
| **SQS** | Service degradation | Outbox accumulates; notifications delayed | Automatic on SQS recovery; backlog drained |
| **CloudWatch/X-Ray** | Ingestion failure | Zero user impact; telemetry silently dropped | Automatic; buffered telemetry may be lost |

---

## 5. Shared Resource Identification

### 5.1 PostgreSQL Connection Pool (Shared by ALL Domain Modules)

| Resource | Configuration | Sharing Model | Contention Risk |
|---|---|---|---|
| pg Pool | Min 5 / Max 20 per task | All domain modules acquire from same pool | HIGH at saturation — circuit breaker prevents cascading |
| Connections | Round-robin from pool | Released after each query/transaction | Statement timeout (5s) prevents long-held connections |
| Transactions | Per-request scope | `TransactionService.run(fn)` acquires + releases in scope | Nested TX not supported (flat model) |

**Contention mitigation**:
- Statement timeout: 5s (kills runaway queries, returns connection to pool)
- Acquire timeout: 3s (fail-fast if pool exhausted)
- Circuit breaker: 5 timeouts in 60s → fast-fail all requests (prevent queue buildup)
- Monitoring: `pg.pool.waiting` metric → alarm at > 5 waiting

### 5.2 Redis Connection (Shared by AuthModule + CacheModule + SharedInfra)

| Resource | Configuration | Sharing Model |
|---|---|---|
| ioredis connection | Single multiplexed connection per task | All Redis operations pipeline through one TCP connection |
| Command queue | Max 100 queued commands during disconnect | Auto-reconnect with exponential backoff |
| Key namespaces | `identity:{sub}` (auth), `ratelimit:{key}` (rate limiting) | Logical separation via key prefix |

**Contention mitigation**: Redis is single-threaded and serves 100K+ ops/sec; at 100 RPS platform load, contention is negligible.

### 5.3 SQS Queue (Shared by OutboxModule across all Tasks)

| Resource | Configuration | Sharing Model |
|---|---|---|
| SQS standard queue | Single queue for all event types | Multiple producers (one per ECS task); single consumer (separate service) |
| Outbox table | Shared PostgreSQL table | `FOR UPDATE SKIP LOCKED` prevents double-processing |

---

## 6. NFR Pattern Placement

### 6.1 Where Circuit Breakers Go

| Circuit Breaker | Component | Protects Against |
|---|---|---|
| JWKS fetch CB | C1 (AuthModule → JwksCacheService) | Cognito JWKS endpoint failures cascading to auth failures |
| PostgreSQL CB | C4 (SharedInfraModule → CircuitBreakerService) wrapping C11 | Pool exhaustion causing request queue buildup |
| Redis CB | C4 (SharedInfraModule) wrapping C12 | Redis failures causing auth or rate-limit errors |
| SQS relay CB | C13 (OutboxModule → OutboxRelayService) | SQS failures blocking outbox processing |

### 6.2 Where Caches Go

| Cache | Component | What is Cached | Invalidation |
|---|---|---|---|
| JWKS key cache (L1) | C1 (AuthModule → JwksCacheService) | RSA public keys by kid | Time-based (TTL 3600s) |
| Identity mapping cache (L2) | C5 (IdentityModule → IdentityCacheService) via C12 | cognito_sub → {userId, status, roles} | Eager on status change + TTL (300s) |
| HTTP response cache (L3) | CloudFront (external) | Content catalog, public profiles | Cache-Control headers set by controllers |

### 6.3 Where Auth Checks Go

| Check | Component | Layer |
|---|---|---|
| JWT extraction + verification | C1.AuthGuard | Global middleware (before controller) |
| Identity mapping + status check | C1.AuthGuard → C5.IdentityService | Global middleware |
| Role-based access (ADMIN, OPERATOR) | C4.RoleGuard | Per-controller decorator |
| Resource ownership check | Domain service methods calling `authorizeOwnedResource()` | Service layer (per-operation) |
| Data-level filtering | Repository WHERE clauses | Data layer (per-query) |

### 6.4 Where Rate Limiting Goes

| Scope | Component | Enforcement Point |
|---|---|---|
| Per-IP (unauthenticated) | C4.RateLimitGuard | Global (before AuthGuard for public endpoints) |
| Per-IP (authenticated) | C4.RateLimitGuard | Global (after AuthGuard resolves identity) |
| Per-user (write operations) | C4.RateLimitGuard | Route-level decorator `@RateLimit('user-write', 20, 60)` |
| Per-user (auth attempts) | C4.RateLimitGuard | Auth-specific routes decorator |
| Global (ALB) | ALB | Connection limiting (external to application) |

### 6.5 Where Retry Logic Goes

| Retry | Component | Trigger |
|---|---|---|
| PostgreSQL connection retry | C11 (DatabaseModule → PgPoolProvider) | Transient connection errors |
| Redis command retry | C12 (CacheModule → RedisClientProvider) | ECONNRESET, ETIMEDOUT |
| SQS publish retry | C13 (OutboxModule → SqsPublishService) | ThrottlingException, ServiceUnavailable |
| JWKS fetch retry | C1 (AuthModule → JwksCacheService) | Network timeout (before circuit breaker) |

### 6.6 Where Audit Logging Goes

| Audit Point | Component | Events Logged |
|---|---|---|
| Authentication result | C1 (AuthGuard via AuditService) | Token verified, token rejected (by error code) |
| Authorization decision | Domain services via C4.AuditService | Access GRANTED/DENIED with resource details |
| Data mutation | Domain services via C4.AuditService | Create, update, delete operations |
| Admin actions | C5.UserStatusService, domain services | Suspension, moderation, broadcast |
| Security events | C4.RateLimitGuard, CircuitBreakerService | Rate limit triggered, CB state changes |
