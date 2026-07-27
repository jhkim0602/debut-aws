# Logical Components — cover-letter-authoring

## Upstream Coverage

- Consumes: `construction/cover-letter-authoring/functional-design/business-logic-model.md` (module architecture, component responsibilities, transaction boundaries)
- Consumes: `construction/cover-letter-authoring/functional-design/domain-entities.md` (tables, invariants, state machines)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/security-requirements.md` (auth guards, rate limiting, ownership)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/reliability-requirements.md` (circuit breakers, health checks, degradation)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/performance-requirements.md` (caching, connection pool, SSE bounds)
- Consumes: `construction/cover-letter-authoring/nfr-requirements/scalability-requirements.md` (stateless design, scaling triggers)

---

## 1. Logical Component Inventory

### 1.1 Component Map

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                  cover-letter-authoring (NestJS Feature Module)               │
│                                                                              │
│  PRESENTATION LAYER                                                          │
│  ┌────────────────────────┐  ┌──────────────────────────┐                   │
│  │  CoverLetterController │  │ CoverLetterSseController │                   │
│  │  (REST CRUD + status)  │  │ (SSE coaching stream)    │                   │
│  └───────────┬────────────┘  └────────────┬─────────────┘                   │
│              │                             │                                 │
│  DOMAIN SERVICE LAYER                      │                                 │
│  ┌─────────────────────────────────────────┼─────────────────────────────┐  │
│  │              CoverLetterService                                        │  │
│  │  (commands: create, update, remove, setActive, linkTarget,            │  │
│  │   saveQuestionProgress, complete, archive, restore, reopen,           │  │
│  │   applyGeneratedDraft, addQuestion, removeQuestion, reorderQuestions)  │  │
│  │  (queries: list, get)                                                  │  │
│  │  (stream: streamCoverLetterCoach)                                      │  │
│  └───────────┬──────────────────┬──────────────────┬─────────────────────┘  │
│              │                  │                  │                         │
│  DATA ACCESS LAYER              │                  │                         │
│  ┌───────────┴────────┐  ┌─────┴───────────┐     │                         │
│  │CoverLetterRepository│  │CoverLetterDraft │     │                         │
│  │(cover_letters +     │  │Repository       │     │                         │
│  │ questions tables)   │  │(ai_drafts table)│     │                         │
│  └─────────────────────┘  └─────────────────┘     │                         │
│                                                    │                         │
│  INTEGRATION LAYER                                  │                         │
│  ┌─────────────────────────────────────────────────┴─────────────────────┐  │
│  │                       CareerAiAdapter                                  │  │
│  │  (Bedrock ConverseStream; prompt construction; error classification)   │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│                                                                              │
│  INFRASTRUCTURE LAYER                                                        │
│  ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────────────┐  │
│  │ IdempotencyStore  │  │  StreamRegistry  │  │ CoverLetterPurgeScheduler│  │
│  │ (PostgreSQL)      │  │  (process-local) │  │ (background jobs)        │  │
│  └──────────────────┘  └──────────────────┘  └──────────────────────────┘  │
│                                                                              │
│  CROSS-CUTTING (provided by platform-api host)                               │
│  ┌──────────────┐ ┌──────────────┐ ┌────────────────┐ ┌────────────────┐   │
│  │ JwtAuthGuard │ │ThrottlerGuard│ │HealthController│ │ ErrorFilter    │   │
│  └──────────────┘ └──────────────┘ └────────────────┘ └────────────────┘   │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Component Responsibility Matrix

| Component | Responsibility | Owns | Depends On |
|-----------|---------------|------|-----------|
| `CoverLetterController` | HTTP request/response mapping for REST CRUD, status transitions, question management, draft application | Route definitions, DTO transformation, HTTP status codes | `CoverLetterService`, `JwtAuthGuard`, `ThrottlerGuard` |
| `CoverLetterSseController` | SSE connection lifecycle, heartbeat, backpressure, stream rate limiting | SSE transport, connection close detection | `CoverLetterService`, `JwtAuthGuard`, `StreamRateLimitGuard` |
| `CoverLetterService` | All domain logic: commands, queries, stream orchestration, state machine enforcement, ownership verification | Business rules (BR-CL-01..22), invariants (INV-CL-01..15), error classification | `CoverLetterRepository`, `CoverLetterDraftRepository`, `CareerAiAdapter`, `IdempotencyStore`, `StreamRegistry` |
| `CoverLetterRepository` | PostgreSQL access for `user_cover_letters` and `cover_letter_questions`; transaction management | SQL queries, Drizzle schema, prepared statements, connection from pool | Database connection pool |
| `CoverLetterDraftRepository` | PostgreSQL access for `cover_letter_ai_drafts`; draft expiry queries, purge batch deletes | Draft persistence/retrieval, expiry enforcement | Database connection pool |
| `CareerAiAdapter` | Bedrock ConverseStream invocation; prompt construction; response streaming; error classification; circuit breaker integration | Bedrock SDK client, prompt templates, model selection, output filtering | AWS Bedrock (external), Circuit breaker |
| `IdempotencyStore` | Check/store idempotency keys in PostgreSQL; TTL enforcement | `idempotency_keys` table reads/writes | Database connection pool |
| `StreamRegistry` | Track active SSE streams per cover letter; enforce one-active-per-cover-letter; supersede previous stream | In-memory `Map<coverLetterId, ActiveStream>` | None (process-local, volatile) |
| `CoverLetterPurgeScheduler` | Background scheduled jobs: draft purge (6h), idempotency key cleanup (daily 03:00 UTC) | Cron schedules, batch deletion logic | `CoverLetterDraftRepository`, `IdempotencyStore` |
| `JwtAuthGuard` | Token extraction, verification, `RequestContext` construction | JWT verification logic, JWKS cache | Auth service JWKS endpoint (external) |
| `ThrottlerGuard` | Per-user rate limiting (100 req/min) | Sliding window counters | None (process-local) |
| `StreamRateLimitGuard` | Per-user stream rate limiting (10/min) | Stream initiation counters | None (process-local) |
| `HealthController` | Liveness, readiness, module health endpoints | Health check logic, dependency probing | Database pool, Circuit breakers |
| `ErrorFilter` | Global exception-to-HTTP response mapping; correlation ID injection; structured logging | Error envelope format, status code mapping | Logger |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Internal Contracts

```typescript
// CoverLetterService — the single orchestration point
interface CoverLetterServiceContract {
  // Commands (write operations)
  create(ctx: RequestContext, cmd: CreateCoverLetter): Promise<Result<CoverLetterDocument>>;
  update(ctx: RequestContext, cmd: UpdateCoverLetter): Promise<Result<CoverLetterDocument>>;
  remove(ctx: RequestContext, coverLetterId: UUID): Promise<Result<void>>;
  setActive(ctx: RequestContext, coverLetterId: UUID): Promise<Result<CoverLetterDocument>>;
  linkTarget(ctx: RequestContext, cmd: LinkCoverLetterTarget): Promise<Result<CoverLetterDocument>>;
  addQuestion(ctx: RequestContext, coverLetterId: UUID, item: CreateQuestionItem): Promise<Result<CoverLetterDocument>>;
  removeQuestion(ctx: RequestContext, coverLetterId: UUID, questionId: UUID): Promise<Result<CoverLetterDocument>>;
  reorderQuestions(ctx: RequestContext, coverLetterId: UUID, order: UUID[]): Promise<Result<CoverLetterDocument>>;
  saveQuestionProgress(ctx: RequestContext, cmd: SaveCoverLetterQuestionProgress): Promise<Result<CoverLetterDocument>>;
  complete(ctx: RequestContext, cmd: CompleteCoverLetter): Promise<Result<CoverLetterDocument>>;
  archive(ctx: RequestContext, coverLetterId: UUID): Promise<Result<CoverLetterDocument>>;
  restore(ctx: RequestContext, coverLetterId: UUID): Promise<Result<CoverLetterDocument>>;
  reopen(ctx: RequestContext, coverLetterId: UUID): Promise<Result<CoverLetterDocument>>;
  applyGeneratedDraft(ctx: RequestContext, cmd: ApplyGeneratedCoverLetterDraft): Promise<Result<CoverLetterDocument>>;
  
  // Queries (read operations)
  list(ctx: RequestContext, query: CoverLetterQuery): Promise<Result<CoverLetterPage>>;
  get(ctx: RequestContext, coverLetterId: UUID): Promise<Result<CoverLetterDocument>>;
  
  // Stream (SSE)
  streamCoverLetterCoach(ctx: RequestContext, req: CoverLetterCoachRequest): AsyncIterable<CareerAiStreamEvent>;
}

// CareerAiAdapter — integration boundary
interface CareerAiAdapterContract {
  streamCoverLetterCoach(input: CoachingInput): AsyncIterable<ProviderStreamChunk>;
  isAvailable(model: 'haiku' | 'sonnet'): boolean;  // circuit breaker state check
}

// Repository contracts — data access boundary
interface CoverLetterRepositoryContract {
  findById(id: UUID, ownerId: UUID): Promise<CoverLetterRow | null>;
  findByIdForUpdate(id: UUID, ownerId: UUID): Promise<CoverLetterRow | null>;
  listByOwner(ownerId: UUID, query: CoverLetterQuery): Promise<{ items: CoverLetterSummaryRow[]; total: number }>;
  insert(row: NewCoverLetterRow): Promise<CoverLetterRow>;
  update(id: UUID, ownerId: UUID, changes: Partial<CoverLetterRow>, expectedRevision?: number): Promise<number>;
  delete(id: UUID, ownerId: UUID): Promise<number>;
  findQuestionById(id: UUID, coverLetterId: UUID, ownerId: UUID): Promise<QuestionRow | null>;
  findQuestionsByCoverLetter(coverLetterId: UUID): Promise<QuestionRow[]>;
  insertQuestion(row: NewQuestionRow): Promise<QuestionRow>;
  updateQuestion(id: UUID, ownerId: UUID, changes: Partial<QuestionRow>): Promise<number>;
  deleteQuestion(id: UUID, ownerId: UUID): Promise<number>;
  updateQuestionOrder(coverLetterId: UUID, orderMap: Map<UUID, number>): Promise<void>;
  countQuestions(coverLetterId: UUID): Promise<number>;
  withTransaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>;
}
```

### 2.2 External Service Boundaries

| External Service | Interface Point | Protocol | Contract Owner |
|-----------------|----------------|----------|---------------|
| AWS Bedrock | `CareerAiAdapter` | HTTPS (AWS SDK) | This module (adapter wraps SDK) |
| PostgreSQL (RDS) | `CoverLetterRepository`, `CoverLetterDraftRepository`, `IdempotencyStore` | TCP/TLS via pg driver | Shared (platform-api connection pool) |
| Auth Service (JWKS) | `JwtAuthGuard` → `JwksCache` | HTTPS | Platform (auth service owns keys) |
| AWS Secrets Manager | Startup credential fetch | HTTPS (AWS SDK) | Platform (shared credential management) |
| ALB | Inbound HTTP routing | HTTP | Infrastructure (IaC-defined) |

### 2.3 Module Boundary Rules (BR-CL-20)

| Rule | Enforcement |
|------|-------------|
| No cross-module direct DB access | `CoverLetterRepository` is private to this module; no exports of repository |
| No cross-module writes | This module never writes to tables owned by other modules (resumes, postings) |
| External data read via ID verification only | `source_resume_id` and `target_job_posting_id` verified for existence and ownership but content not read (FK + application check) |
| Queue/event ownership | Job queues belong to `job-control` unit; event sourcing not in scope for this module |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

```
┌─────────────────────────────────────────────────────────────────┐
│ FAILURE DOMAIN A: Compute (ECS Task)                             │
│                                                                  │
│  Components: All in-process components                           │
│  Blast radius: Single task instance; ALB routes to others        │
│  Recovery: ECS auto-replacement (60-90s)                         │
│  Data loss: StreamRegistry state (volatile; acceptable)          │
│  Mitigation: Multi-instance (min 2), multi-AZ                   │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│ FAILURE DOMAIN B: Database (RDS PostgreSQL)                       │
│                                                                  │
│  Components: CoverLetterRepository, CoverLetterDraftRepository,  │
│              IdempotencyStore (all share connection pool)         │
│  Blast radius: ALL CRUD operations fail; ALL instances affected  │
│  Recovery: Multi-AZ automatic failover (30-120s)                 │
│  Data loss: Zero (synchronous replication to standby)            │
│  Mitigation: Multi-AZ, circuit breaker, PITR backups             │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│ FAILURE DOMAIN C: AI Provider (Bedrock)                          │
│                                                                  │
│  Components: CareerAiAdapter only                                │
│  Blast radius: AI coaching streams fail; CRUD UNAFFECTED         │
│  Recovery: Circuit breaker auto-recovery (30s open + probes)     │
│  Data loss: In-flight stream content (not yet persisted as draft)│
│  Mitigation: Per-model circuit breakers, Sonnet→Haiku fallback  │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│ FAILURE DOMAIN D: Authentication (JWKS Endpoint)                 │
│                                                                  │
│  Components: JwtAuthGuard → JwksCache                            │
│  Blast radius: ALL endpoints return 401 (if cache also expired)  │
│  Recovery: JWKS cache serves stale keys for 15 min               │
│  Data loss: None (auth failure = request rejection, not data)    │
│  Mitigation: 15-min stale cache tolerance, retry on fetch        │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│ FAILURE DOMAIN E: Secrets (AWS Secrets Manager)                   │
│                                                                  │
│  Components: DB credential provider (startup + rotation)         │
│  Blast radius: New connections fail auth; running pool unaffected│
│  Recovery: Force re-fetch on next auth error                     │
│  Data loss: None                                                 │
│  Mitigation: 25-min credential cache; retry on fetch failure     │
└─────────────────────────────────────────────────────────────────┘
```

### 3.2 What Fails Together

| Trigger | Components That Fail | Components That Survive |
|---------|---------------------|------------------------|
| ECS task OOM kill | All components in that task (controllers, service, repos, adapter, registry) | Other ECS tasks, RDS, Bedrock |
| RDS network partition | CoverLetterRepository, CoverLetterDraftRepository, IdempotencyStore | Controllers (return 503), CareerAiAdapter, StreamRegistry |
| Bedrock service outage | CareerAiAdapter (circuit opens) | All CRUD operations, repository access, health checks |
| Connection pool exhaustion | New DB queries from all components | In-flight queries (already have connection), CareerAiAdapter, health/live |
| JwtAuthGuard failure (cache miss + JWKS down) | ALL endpoints (guard rejects everything) | Background purge jobs (no auth needed), health endpoints (no auth) |

### 3.3 Isolation Boundaries

| Boundary | Isolation Mechanism | Cross-Boundary Failure Propagation |
|----------|--------------------|------------------------------------|
| Bedrock ↔ CRUD | Circuit breaker + independent code paths | Bedrock failure NEVER degrades CRUD latency |
| Per-user streams | StreamRegistry per-cover-letter isolation | One user's stream failure does not affect others |
| Background jobs ↔ Request handling | Separate statement timeout (60s vs 10s); job uses own connection | Slow purge does not block request pool |
| Module ↔ Module | NestJS module encapsulation; no shared mutable state | Other modules' failures do not propagate here |
| Rate limiting | Per-user counters | One user's rate limit does not affect others |

---

## 4. Blast Radius Mapping

### 4.1 Component Failure Blast Radius

| Failed Component | Direct Impact | Indirect Impact | Containment |
|-----------------|---------------|-----------------|-------------|
| `CoverLetterService` | All cover-letter operations fail | Users cannot manage cover letters | Restart task (ECS); other modules unaffected |
| `CoverLetterRepository` | All CRUD operations fail | AI coaching cannot verify ownership (also fails) | DB circuit breaker → 503; auto-recovery on DB restore |
| `CoverLetterDraftRepository` | Draft persistence fails; purge fails | AI coaching streams cannot save result (error event emitted) | Stream reports error; user retries; CRUD unaffected |
| `CareerAiAdapter` | AI coaching unavailable | Users cannot get AI suggestions | Circuit breaker contains; CRUD fully operational |
| `IdempotencyStore` | Idempotency check unavailable | Write operations proceed without idempotency protection (brief non-idempotent window) | Falls through to direct execution; eventual consistency via revision CAS |
| `StreamRegistry` | One-active enforcement fails | Multiple concurrent streams possible (not data-corrupting due to CAS on apply) | Acceptable: CAS prevents conflicting draft applies |
| `JwtAuthGuard` | All authenticated endpoints reject | Complete service unavailable for users | Stale JWKS cache mitigates; platform-level concern |
| `ThrottlerGuard` | Rate limiting fails | Higher-than-expected request rates | Acceptable briefly; Bedrock quotas provide backstop for AI |
| `CoverLetterPurgeScheduler` | Expired drafts/keys accumulate | Storage growth; no functional impact | Self-correcting on next successful run |

### 4.2 External Dependency Blast Radius

| Dependency Down | What Breaks | What Works | Business Impact |
|----------------|-------------|-----------|-----------------|
| RDS PostgreSQL | All CRUD, all AI coaching (ownership check) | Health/live endpoint, application process | CRITICAL: total service outage for cover-letter features |
| AWS Bedrock | AI coaching streams only | All CRUD, manual writing, question progress, complete | LOW: users write manually; no AI assistance |
| Auth Service (JWKS) | All authenticated endpoints (after cache expires) | Health endpoints, background jobs | HIGH: service appears down to users (after 15 min cache window) |
| AWS Secrets Manager | New task launches fail; credential rotation fails | Running instances (cached credentials) | LOW: running service unaffected; capacity cannot increase |
| ALB | All inbound traffic routing | Internal processes, background jobs, DB connections | CRITICAL: no user access (AWS-managed; extremely rare) |

---

## 5. Shared Resource Identification

### 5.1 Database Connection Pool (Shared)

```
┌──────────────────────────────────────────────────────────────┐
│           PostgreSQL Connection Pool (pg, max: 20)            │
│                                                              │
│  Consumers:                                                  │
│  ├── CoverLetterRepository (CRUD queries)        ~70% usage │
│  ├── CoverLetterDraftRepository (draft ops)      ~10% usage │
│  ├── IdempotencyStore (key check/store)          ~15% usage │
│  ├── CoverLetterPurgeScheduler (batch deletes)    ~5% usage │
│  └── HealthController (SELECT 1 probe)            <1% usage │
│                                                              │
│  Contention risk: Purge job holding connections during       │
│  batch deletes; mitigated by 100ms pause between batches     │
│                                                              │
│  Isolation: statement_timeout (10s normal, 60s jobs)         │
│  Starvation prevention: acquire timeout (5s) + 503 response │
└──────────────────────────────────────────────────────────────┘
```

### 5.2 Bedrock API Access (Shared with Quota)

```
┌──────────────────────────────────────────────────────────────┐
│           AWS Bedrock — Shared Service Quota                   │
│                                                              │
│  Consumers:                                                  │
│  ├── CareerAiAdapter (this module: coaching streams)         │
│  └── Other platform-api modules (future: resume, etc.)       │
│                                                              │
│  Quota sharing: Bedrock TPM/RPM quotas are per-account      │
│  Contention risk: Multiple modules competing for same quota  │
│                                                              │
│  Isolation: Per-module rate limiting (10 streams/min/user)   │
│  prevents this module from exhausting shared quota           │
└──────────────────────────────────────────────────────────────┘
```

### 5.3 StreamRegistry (Process-Local, Not Shared Across Instances)

```
┌──────────────────────────────────────────────────────────────┐
│           StreamRegistry — Process-Local Map                   │
│                                                              │
│  Consumers:                                                  │
│  ├── CoverLetterService (register/deregister streams)        │
│  └── CoverLetterSseController (connection lifecycle)         │
│                                                              │
│  NOT shared across instances:                                 │
│  - One-active-per-cover-letter is per-process only           │
│  - Acceptable: revision CAS prevents conflicting draft apply │
│  - Future: Redis pub/sub if strict system-wide enforcement   │
└──────────────────────────────────────────────────────────────┘
```

---

## 6. NFR Pattern Placement

### 6.1 Where Each NFR Pattern Is Applied

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         REQUEST FLOW (annotated)                          │
│                                                                          │
│  Client Request                                                          │
│       │                                                                  │
│       ▼                                                                  │
│  ┌─────────────────────────┐                                            │
│  │ [AUTH] JwtAuthGuard      │ ← JWT verification, JWKS cache            │
│  │ [RATE] ThrottlerGuard    │ ← Per-user rate limiting (100/min)        │
│  │ [SEC] ErrorFilter        │ ← No stack traces in responses            │
│  │ [PERF] PerformanceIntcpt │ ← Latency histogram recording            │
│  │ [REL] CorrelationIntcpt  │ ← X-Correlation-Id injection             │
│  └───────────┬─────────────┘                                            │
│              │                                                           │
│              ▼                                                           │
│  ┌─────────────────────────┐                                            │
│  │ CoverLetterController    │                                           │
│  │ [SEC] Input validation   │ ← class-validator DTOs                    │
│  │ [PERF] DTO transform     │ ← class-transformer (budget: <5ms)       │
│  └───────────┬─────────────┘                                            │
│              │                                                           │
│              ▼                                                           │
│  ┌─────────────────────────────────────────────────────────────────┐    │
│  │ CoverLetterService                                               │    │
│  │ [SEC] Ownership verification (WHERE owner_id = $principal)       │    │
│  │ [REL] Idempotency check (before write commands)                  │    │
│  │ [REL] State machine enforcement (transition guards)              │    │
│  │ [PERF] Transaction scoping (minimal lock duration)               │    │
│  │ [SCALE] Stateless design (no in-memory user data)                │    │
│  └───────────┬────────────────────────┬────────────────────────────┘    │
│              │                        │                                   │
│         CRUD path                 AI Stream path                          │
│              │                        │                                   │
│              ▼                        ▼                                   │
│  ┌───────────────────┐    ┌─────────────────────────────┐               │
│  │CoverLetterRepo     │    │ CareerAiAdapter              │              │
│  │[PERF] Prepared stmts│    │ [REL] Circuit breaker        │              │
│  │[PERF] Index hints   │    │ [REL] Retry (1x pre-token)  │              │
│  │[REL] DB retry (2x)  │    │ [PERF] Stream backpressure   │              │
│  │[SEC] Parameterized  │    │ [SEC] Prompt isolation        │              │
│  │[SCALE] Pool bounded │    │ [SEC] Output filtering        │              │
│  └───────────────────┘    │ [PERF] 64KB buffer limit       │              │
│                           │ [SCALE] Per-model isolation    │              │
│                           └─────────────────────────────────┘             │
│                                                                          │
│  BACKGROUND                                                              │
│  ┌──────────────────────────────────────┐                                │
│  │ CoverLetterPurgeScheduler            │                                │
│  │ [PERF] Batch size 1000 + 100ms pause │ ← Prevents pool starvation    │
│  │ [REL] 5 min timeout + graceful abort │ ← Self-healing on next run    │
│  │ [PERF] 60s statement timeout         │ ← Separate from request path  │
│  └──────────────────────────────────────┘                                │
│                                                                          │
│  HEALTH                                                                  │
│  ┌──────────────────────────────────────┐                                │
│  │ HealthController                     │                                │
│  │ [REL] DB probe (SELECT 1, 5s timeout)│ ← Lightweight, bounded        │
│  │ [REL] Circuit state reporting        │ ← Reflects degradation        │
│  │ [SCALE] No auth required             │ ← ALB can always check        │
│  └──────────────────────────────────────┘                                │
└─────────────────────────────────────────────────────────────────────────┘
```

### 6.2 NFR Pattern Summary by Location

| NFR Pattern | Applied At | Configuration |
|-------------|-----------|---------------|
| **Authentication** | `JwtAuthGuard` (global) | RS256/ES256, 5-min JWKS cache, 15-min stale tolerance |
| **Rate Limiting** | `ThrottlerGuard` (global), `StreamRateLimitGuard` (SSE) | 100/min CRUD, 10/min streams |
| **Input Validation** | Controllers (ValidationPipe) | class-validator decorators on DTOs |
| **Ownership Enforcement** | Service layer (every operation) | WHERE owner_id = $principal in every query |
| **Circuit Breaker** | CareerAiAdapter (Bedrock), Database retry layer | Bedrock: 50%/5-consecutive, 30s open; DB: 30%/3-consecutive, 10s open |
| **Retry** | CareerAiAdapter (1x pre-token), DB operations (2x) | Bedrock: 1s+jitter; DB: 100ms/500ms fixed |
| **Idempotency** | Service layer (write commands) | PostgreSQL-backed, 24h TTL, SHA-256 keys |
| **Backpressure** | SSE transport layer | 64KB buffer, drain event, 5s slow-client timeout |
| **Connection Pool** | Shared via Drizzle/pg | min:5, max:20, 5s acquire timeout, 30s idle, 30m max-life |
| **Health Check** | HealthController (platform-level) | /health/ready: DB probe + circuit state; 15s interval |
| **Graceful Degradation** | Service layer (AI path isolation) | Bedrock down = CRUD continues; DB down = 503 all |
| **Correlation Tracing** | Global interceptor | UUID per request; propagated to all spans and error responses |
| **Structured Logging** | Global (NestJS Logger) | JSON format; no PII; includes correlationId, module, event |
| **Background Job Isolation** | PurgeScheduler | Separate statement timeout; batch + pause; 5-min safety limit |

### 6.3 Pattern Interaction Diagram

```
Request arrives:
  1. [AUTH] JwtAuthGuard verifies token → FAIL: 401 immediately
  2. [RATE] ThrottlerGuard checks counter → FAIL: 429 immediately
  3. [SEC] ValidationPipe validates DTO → FAIL: 400 immediately
  4. [REL] Service checks idempotency key → HIT: return cached result
  5. [SEC] Service verifies ownership → FAIL: 404
  6. [REL] Service validates state machine → FAIL: 409
  7. [REL] Repository attempts DB operation:
     a. [REL] DB circuit closed? → YES: execute query
        i.  [REL] Query fails (connection)? → retry (2x)
        ii. [REL] Retries exhausted → trip circuit → 503
     b. [REL] DB circuit open? → immediate 503
  8. [PERF] Response serialized → latency recorded
  9. [REL] CorrelationId added to response headers

AI coaching request:
  1-6. Same as above
  7. [REL] CareerAiAdapter checks Bedrock circuit:
     a. Circuit open → immediate error SSE event
     b. Circuit closed → invoke Bedrock ConverseStream
        i.  [REL] Timeout/5xx before first token → retry once
        ii. [REL] Retry fails → error SSE event; trip circuit if threshold
        iii. [REL] Error after first token → error SSE event (no retry)
  8. [PERF] Stream completes → persist draft → emit final event
  9. [REL] StreamRegistry deregisters operation
```
