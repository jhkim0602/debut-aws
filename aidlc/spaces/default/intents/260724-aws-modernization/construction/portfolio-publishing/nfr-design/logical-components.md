# Logical Components -- portfolio-publishing

## Upstream Coverage

| Artifact | Path |
|---|---|
| Domain Entities | `construction/portfolio-publishing/functional-design/domain-entities.md` |
| Business Logic Model | `construction/portfolio-publishing/functional-design/business-logic-model.md` |
| Security Requirements | `construction/portfolio-publishing/nfr-requirements/security-requirements.md` |
| Performance Requirements | `construction/portfolio-publishing/nfr-requirements/performance-requirements.md` |
| Scalability Requirements | `construction/portfolio-publishing/nfr-requirements/scalability-requirements.md` |
| Reliability Requirements | `construction/portfolio-publishing/nfr-requirements/reliability-requirements.md` |
| Tech Stack Decisions | `construction/portfolio-publishing/nfr-requirements/tech-stack-decisions.md` |

---

## 1. Logical Component Inventory

### 1.1 Component Map

```
PortfolioModule (NestJS Module -- registered in platform-api)
|
+-- Controllers (API Layer)
|   +-- PortfolioCommandController      -- authenticated CRUD mutations
|   +-- PortfolioQueryController         -- authenticated read operations (owner)
|   +-- PublicPortfolioController        -- unauthenticated public read
|   +-- AssetController                  -- asset upload/confirm operations
|   +-- GenerationController             -- AI generation dispatch/cancel
|   +-- DraftController                  -- AI draft create/apply/patch
|   +-- HealthController                 -- liveness/readiness/deep probes
|
+-- Application Services (Use Case Layer)
|   +-- PortfolioCommandService          -- orchestrates portfolio mutations
|   +-- PortfolioQueryService            -- orchestrates read operations
|   +-- PublishService                   -- publish/unpublish workflow
|   +-- AssetUploadService               -- upload initiation + confirmation
|   +-- GenerationDispatchService        -- AI generation lifecycle
|   +-- DraftService                     -- bounded-stream draft management
|   +-- HandleSyncService                -- handle change propagation
|
+-- Domain Layer
|   +-- PortfolioAggregate               -- business rules + invariant enforcement
|   +-- PublishPolicy                    -- allowlist projection + validation
|   +-- AssetOwnershipPolicy             -- asset-portfolio ownership checks
|   +-- GenerationCasPolicy              -- source-revision CAS for generation
|
+-- Infrastructure Adapters
|   +-- PortfolioRepository              -- Drizzle ORM queries (portfolios table)
|   +-- AssetRepository                  -- Drizzle ORM queries (assets table)
|   +-- PublishedViewRepository          -- Drizzle ORM queries (published views)
|   +-- DraftRepository                  -- Drizzle ORM queries (drafts table)
|   +-- S3AssetStorageAdapter            -- S3 pre-signed URLs, HEAD, delete
|   +-- SqsGenerationQueueAdapter        -- SQS send/receive for generation jobs
|   +-- CloudFrontInvalidationAdapter    -- CDN invalidation with circuit breaker
|   +-- BedrockGenerationAdapter         -- Bedrock invoke with circuit breaker
|   +-- IdentityClientAdapter            -- Handle lookup with cache + circuit breaker
|
+-- Workers (Background Processing)
|   +-- GenerationConsumerWorker         -- SQS long-poll consumer for AI jobs
|   +-- CleanupScheduler                 -- Scheduled jobs (draft reaper, asset cleanup, stuck recovery)
|   +-- CdnInvalidationWorker            -- Async invalidation with retry
|
+-- Cross-Cutting
    +-- AuthGuard (from shared auth module)
    +-- PortfolioOwnershipGuard
    +-- ZodValidationPipe
    +-- LatencyMiddleware
    +-- CorrelationIdMiddleware
    +-- RateLimitGuard (nestjs-throttler)
    +-- CircuitBreakerRegistry
```

### 1.2 Component Responsibilities

| Component | Responsibility | Input | Output |
|---|---|---|---|
| **PortfolioCommandController** | HTTP endpoint routing, request parsing, response formatting for mutations | HTTP requests (POST, PUT, PATCH, DELETE) | HTTP responses (201, 200, 409, 422) |
| **PortfolioQueryController** | HTTP endpoint routing for authenticated reads (owner dashboard) | HTTP GET requests with auth | HTTP responses with portfolio DTOs |
| **PublicPortfolioController** | HTTP endpoint for public portfolio reads (no auth) | HTTP GET `/p/:handle/:slug` | HTTP 200 with snapshot or 404 |
| **PortfolioCommandService** | Orchestrates mutations: load aggregate, validate, persist, emit events | Validated DTOs from controllers | Domain events, persisted state |
| **PublishService** | Orchestrates publish workflow: validate, build snapshot, transact, invalidate CDN | PublishCommand with policy version | Published URL, revision |
| **AssetUploadService** | Manages upload lifecycle: pre-sign generation, confirmation, orphan detection | Upload initiation request | Pre-signed URL, CDN URL |
| **GenerationDispatchService** | Manages AI generation lifecycle: dispatch to SQS, handle results, conflict detection | Generation request | Job ID, status updates |
| **DraftService** | Manages bounded-stream AI drafts: create, apply, patch, expiry | Draft commands | Draft references, applied content |
| **HandleSyncService** | Propagates handle changes across all user portfolios + published views | `UserHandleChanged` event | Updated handles, re-published views |
| **PortfolioAggregate** | Enforces all business invariants (INV-01 through INV-20) | Raw commands | Valid state transitions or rejection |
| **PublishPolicy** | Builds allowlisted snapshot projection; validates publish readiness | Portfolio state + policy version | Filtered snapshot JSONB |
| **PortfolioRepository** | Drizzle queries with tenant isolation (`WHERE user_id`) | Query params | Typed domain entities |
| **S3AssetStorageAdapter** | Pre-signed URL generation, HEAD verification, batch delete | Asset metadata | URLs, existence checks |
| **SqsGenerationQueueAdapter** | SQS message produce/consume with retry | Job payloads | Message IDs, received messages |
| **CloudFrontInvalidationAdapter** | CDN invalidation with circuit breaker and retry | Path patterns | Invalidation IDs (or fallback) |
| **BedrockGenerationAdapter** | LLM invocation with streaming, timeout, circuit breaker | Generation prompt + content | Generated section content |
| **GenerationConsumerWorker** | Long-poll SQS, process generation jobs, emit completion events | SQS messages | Domain events (completed/failed/conflict) |
| **CleanupScheduler** | Periodic maintenance: expired drafts, orphaned assets, stuck generations | Cron triggers | Cleaned records count |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 External Contracts (This Module <-> Other Units)

| Contract | Direction | Consumer | Format | Transport |
|---|---|---|---|---|
| JWT token verification | Inbound | Identity service (UoW-03) | RS256 JWT with `sub`, `iat`, `exp` claims | HTTP header `Authorization: Bearer` |
| User handle lookup | Outbound | Identity service (UoW-03) | `GET /internal/users/:id/handle` -> `{ handle: string }` | HTTP (internal VPC) |
| `UserHandleChanged` event | Inbound | Identity service (UoW-03) | `{ userId, oldHandle, newHandle }` | SNS -> SQS subscription |
| Database schema | Shared | Data contracts (UoW-01) | `portfolio.*` schema; migrations owned by UoW-01 | PostgreSQL (shared RDS) |
| Job-control integration | Internal | Job-control module (same app) | NestJS domain events `@OnEvent('job.completed')` | In-process event emitter |

### 2.2 Internal Component Contracts

```
Controller Layer -> Application Service Layer
  Contract: Validated DTOs (Zod-parsed)
  Direction: Request only; controllers never call repositories directly
  Error handling: Services throw typed exceptions; controllers map to HTTP codes

Application Service Layer -> Domain Layer
  Contract: Aggregate methods return void or throw domain errors
  Direction: Services load aggregate, call methods, persist changes
  Invariant: Domain never accesses infrastructure directly

Application Service Layer -> Infrastructure Adapters
  Contract: Typed interfaces (port pattern); adapters implement
  Direction: Services depend on interfaces; adapters are injected
  Error handling: Adapters translate infrastructure errors to domain-meaningful exceptions

Workers -> Application Services
  Contract: Workers call same service methods as controllers (minus HTTP concerns)
  Direction: Workers are alternative entry points to the same use cases
  Event emission: Domain events emitted by services, consumed by workers or event handlers
```

### 2.3 Port/Adapter Interfaces

```typescript
// Port: what the domain needs
interface AssetStorage {
  generatePresignedUploadUrl(params: PresignParams): Promise<string>;
  headObject(key: string): Promise<ObjectMetadata | null>;
  deleteObjects(prefix: string): Promise<void>;
}

// Port: generation queue
interface GenerationQueue {
  send(job: GenerationJobMessage): Promise<string>; // messageId
  receive(): Promise<GenerationJobMessage | null>;
  acknowledge(receiptHandle: string): Promise<void>;
}

// Port: CDN invalidation
interface CdnInvalidation {
  invalidate(paths: string[]): Promise<void>; // fire-and-forget semantics
}

// Port: AI generation
interface AiGenerator {
  generate(prompt: GenerationPrompt): Promise<GeneratedContent>;
  streamGenerate(prompt: GenerationPrompt): AsyncIterable<GeneratedChunk>;
}

// Port: identity client
interface IdentityClient {
  getHandle(userId: string): Promise<string>;
}
```

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

| Failure Domain | Components Affected | Isolation Boundary |
|---|---|---|
| **Database failure** | All repositories, all write operations, readiness probe | DB connection pool; circuit does not exist (fail fast via pool timeout) |
| **S3 failure** | AssetUploadService, CleanupScheduler, pre-signed URL generation | S3 adapter; retries via SDK; does not cascade to non-asset operations |
| **SQS failure** | GenerationDispatchService, GenerationConsumerWorker | SQS adapter; circuit breaker at dispatch; does not cascade to CRUD |
| **Bedrock failure** | GenerationConsumerWorker only | Bedrock circuit breaker; OPEN state stops consuming; no cascade |
| **CloudFront API failure** | CdnInvalidationWorker only | CF circuit breaker; publish still succeeds; degraded freshness |
| **Identity service failure** | HandleSyncService, new portfolio creation | Identity circuit breaker + LRU cache; existing operations unaffected |
| **Network partition (task isolation)** | Individual ECS task | ALB health check deregisters; remaining tasks absorb |

### 3.2 Failure Propagation Paths

```
Database Down
  -> PortfolioRepository fails
  -> All services fail on write/read
  -> Readiness probe returns 503
  -> ALB deregisters task
  -> CDN continues serving cached public reads
  -> NO cascade to other platform-api modules (separate connection pools per module? If shared pool: all modules affected)

Bedrock Down
  -> BedrockGenerationAdapter circuit opens
  -> GenerationConsumerWorker stops processing (messages remain in queue)
  -> GenerationDispatchService rejects new dispatches (503)
  -> All other operations (CRUD, publish, read, upload) UNAFFECTED
  -> Messages preserved in SQS (4-day retention); processed when Bedrock recovers

S3 Down
  -> AssetUploadService returns 503 on initiate/confirm
  -> CleanupScheduler skips S3 operations (retries next cycle)
  -> Published portfolio CDN URLs still serve (CloudFront caches independently of S3 availability for cached objects)
  -> All non-asset operations UNAFFECTED
```

### 3.3 Blast Radius Per Component Failure

| Component | If This Fails... | Immediate Impact | Mitigated By |
|---|---|---|---|
| PortfolioCommandController | Write endpoints return 500 | Mutations fail | Multiple tasks; ALB routes to healthy |
| PortfolioRepository | All DB queries fail | All operations except cached CDN reads | Connection pool retry; readiness deregisters |
| S3AssetStorageAdapter | Pre-signed URLs not generated | Upload flow broken; CDN reads still work | SDK retry; isolated from non-asset ops |
| SqsGenerationQueueAdapter | Messages not sent/received | Generation unavailable | Circuit breaker; 503 to user; CRUD unaffected |
| CloudFrontInvalidationAdapter | Invalidations not sent | Stale CDN content (max 24h) | Circuit breaker; TTL expiry; non-blocking |
| BedrockGenerationAdapter | AI generation fails | No AI-generated content | Circuit breaker; manual editing unaffected |
| GenerationConsumerWorker | Jobs not processed | Generation stuck; timeout resets after 10 min | SQS redelivery; stuck-generation recovery cron |
| CleanupScheduler | Orphans accumulate | Expired drafts persist; orphaned assets remain | Eventual cleanup on restart; no user-facing impact |

---

## 4. Shared Resource Identification

### 4.1 Shared Resources

| Resource | Shared Between | Contention Risk | Mitigation |
|---|---|---|---|
| **PostgreSQL RDS instance** | All platform-api modules | Connection limit exhaustion at max scale | Per-module pool sizing (10/task for portfolio); `statement_timeout` prevents long queries |
| **S3 bucket** (portfolio-assets) | All portfolio operations + CDN | Low (S3 scales automatically) | UUID key prefix distributes partitions |
| **SQS generation queue** | Producer (dispatch service) + Consumer (worker) | Low (standard queue, unlimited throughput) | Visibility timeout prevents duplicate processing |
| **CloudFront distribution** | All public-facing modules | Low (managed CDN) | Per-behavior cache policies; isolated invalidation paths |
| **ECS cluster** | All platform-api services (if shared) | CPU/memory on shared cluster | Per-service task definitions; independent scaling |
| **VPC CIDR / subnets** | All VPC resources | IP address exhaustion at extreme scale | Proper subnet sizing in CDK; documented in infra design |

### 4.2 Connection Pool as Critical Shared Resource

```
RDS max_connections budget (db.t4g.medium ~= 83 connections):
  - portfolio-publishing: 10/task x 6 tasks max = 60 connections max
  - Other modules: must share remaining ~23 connections
  - RISK: At max portfolio scale (6 tasks), other modules may be starved
  - MITIGATION: Monitor total connections; trigger RDS Proxy or instance upgrade at 80%
```

### 4.3 Resource Contention Alarms

| Alarm | Threshold | Action |
|---|---|---|
| `db.connections.total` | > 80% of max_connections | Alert; evaluate RDS Proxy or instance upgrade |
| `sqs.generation.queue_depth` | > 50 messages | Alert; investigate consumer health |
| `s3.portfolio.request_errors` | > 1% of requests | Alert; check S3 service health |
| `ecs.portfolio.memory_utilization` | > 80% per task | Alert; evaluate memory allocation |

---

## 5. NFR Pattern Placement

### 5.1 Where Circuit Breakers Are Applied

| Adapter | Circuit Breaker | Fallback |
|---|---|---|
| CloudFrontInvalidationAdapter | Yes (`cloudfront-invalidation`) | Log + rely on TTL (non-blocking) |
| BedrockGenerationAdapter | Yes (`bedrock-generation`) | Reject dispatch with 503 |
| IdentityClientAdapter | Yes (`identity-handle-lookup`) | Return cached handle or reject |
| PortfolioRepository | No (fail fast; no fallback for DB) | Pool timeout -> 503 |
| S3AssetStorageAdapter | No (SDK retries handle transient; no meaningful fallback) | SDK retry -> 503 on exhaust |
| SqsGenerationQueueAdapter | No (SDK retries; dispatch returns 503 on failure) | Retry -> 503 |

### 5.2 Where Caches Are Applied

| Component | Cache Type | What Is Cached |
|---|---|---|
| CloudFront (external) | CDN edge cache | Published portfolio snapshots (24h TTL); assets (1 year) |
| IdentityClientAdapter | In-process LRU (100 entries, 300s TTL) | User handles |
| AuthGuard (JWKS) | In-process (jwks-rsa library, 3600s TTL) | JWT verification public keys |
| PortfolioCommandService | In-process (60s TTL) | Portfolio count per user (soft limit check) |
| PublicPortfolioController | No application cache | CDN is the caching layer for public reads |

### 5.3 Where Auth Checks Are Applied

| Component | Auth Type | Enforcement |
|---|---|---|
| PortfolioCommandController | JWT AuthGuard + OwnershipGuard | Every mutation endpoint |
| PortfolioQueryController | JWT AuthGuard + OwnershipGuard | Every authenticated read |
| AssetController | JWT AuthGuard + OwnershipGuard | Upload initiation + confirmation |
| GenerationController | JWT AuthGuard + OwnershipGuard | Dispatch + cancel |
| DraftController | JWT AuthGuard + OwnershipGuard | Create + apply + patch |
| PublicPortfolioController | None (public) | `@Public()` decorator bypasses auth |
| HealthController | None (infrastructure) | `@Public()` decorator; ALB-only access |

### 5.4 Where Rate Limiting Is Applied

| Controller / Endpoint | Limit | Enforced By |
|---|---|---|
| `POST /portfolios` (create) | 5/hour per user | nestjs-throttler on controller method |
| `POST /portfolios/:id/assets/initiate` | 10/min per user | nestjs-throttler on controller method |
| `POST /portfolios/:id/generate` | 5/hour per user | nestjs-throttler on controller method |
| `GET /p/:handle/:slug` (public read, at origin) | 500/s per IP | CloudFront + ALB rate limiting (WAF if needed) |

### 5.5 Where Retry Logic Is Applied

| Component | Retry Strategy | Non-Retryable Condition |
|---|---|---|
| All repository methods | DB retry (2 retries, 100ms/500ms, jitter) | Constraint violations, auth failures |
| SqsGenerationQueueAdapter.send | Exponential (3 retries, 200ms base, full jitter) | Invalid parameter, access denied |
| CloudFrontInvalidationAdapter | Exponential (3 retries, 1s/4s/16s, 25% jitter) | -- (always retries; circuit breaker handles persistent failure) |
| S3AssetStorageAdapter | AWS SDK default (3 retries, exponential jitter) | -- (SDK handles) |
| BedrockGenerationAdapter | Exponential (2 retries within consumer, 5s/20s) | Model not found, invalid input |

### 5.6 Where Observability Is Applied

| Component | Metrics | Structured Logs | Traces |
|---|---|---|---|
| All controllers | Request count, latency histogram, error rate | Request/response metadata (no body) | Correlation ID propagation |
| All services | Operation count, domain event count | Business event audit log | Span per service method |
| All adapters | External call latency, error count, circuit state | Error details (sanitized) | Span per external call |
| Workers | Job processing duration, queue depth, DLQ count | Job lifecycle events | Span per job |
| Cleanup scheduler | Execution count, items processed, duration | Run summary | Span per execution |

---

## 6. Component Interaction Diagram (Key Flows)

### 6.1 Publish Flow

```
Client -> PortfolioCommandController
             |
             v
         PublishService
             |
             +-> PortfolioRepository.findById() [DB]
             +-> PortfolioAggregate.validatePublish() [Domain]
             +-> PublishPolicy.buildSnapshot() [Domain]
             +-> PortfolioRepository.publishTransaction() [DB: CAS update + upsert view]
             +-> CloudFrontInvalidationAdapter.invalidate() [Async, circuit-breaker-protected]
             |
             v
         Return { publicUrl, publicationRevision }
```

### 6.2 AI Generation Flow

```
Client -> GenerationController.dispatch()
             |
             v
         GenerationDispatchService
             +-> PortfolioRepository.findById() [DB]
             +-> PortfolioAggregate.validateDispatch() [Domain: check not GENERATING]
             +-> SqsGenerationQueueAdapter.send() [SQS message]
             +-> PortfolioRepository.updateStatus() [DB: GENERATING]
             |
             v
         Return 202 { jobId }

--- Async ---

SQS -> GenerationConsumerWorker.processMessage()
             |
             v
         BedrockGenerationAdapter.generate() [Circuit-breaker-protected]
             |
             v
         GenerationDispatchService.handleCompletion()
             +-> PortfolioRepository.findByJobId() [DB]
             +-> GenerationCasPolicy.checkRevision() [Domain: CAS]
             +-> PortfolioRepository.applyResult() [DB: update content or mark conflict]
             +-> EventEmitter.emit('job.completed') [Domain event]
```

### 6.3 Public Read Flow

```
Browser -> CloudFront
             |
             +-- CACHE HIT: return cached response (p95 < 40ms)
             |
             +-- CACHE MISS:
                    |
                    v
                ALB (X-Origin-Verify header check)
                    |
                    v
                PublicPortfolioController.read()
                    |
                    v
                PortfolioQueryService.findPublished()
                    +-> PublishedViewRepository.findByQueryKey() [DB: PK lookup]
                    |
                    v
                Return snapshotData (pre-built JSONB) with cache headers
```
