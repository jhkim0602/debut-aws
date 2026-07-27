# Logical Components — resume-document

## Upstream Coverage

| Consumed Artifact | Path |
|---|---|
| Business Logic Model | `construction/resume-document/functional-design/business-logic-model.md` |
| Domain Entities | `construction/resume-document/functional-design/domain-entities.md` |
| Security Requirements | `construction/resume-document/nfr-requirements/security-requirements.md` |
| Performance Requirements | `construction/resume-document/nfr-requirements/performance-requirements.md` |
| Reliability Requirements | `construction/resume-document/nfr-requirements/reliability-requirements.md` |
| Scalability Requirements | `construction/resume-document/nfr-requirements/scalability-requirements.md` |
| Tech Stack Decisions | `construction/resume-document/nfr-requirements/tech-stack-decisions.md` |

---

## 1. Logical Component Inventory

### 1.1 Component Map

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        resume-document NestJS Module                         │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                             │
│  ┌───────────────────────┐    ┌───────────────────────┐                    │
│  │   ResumeController    │    │   ResumeEventHandler   │                    │
│  │   (HTTP Adapter)      │    │   (Event Listener)     │                    │
│  └──────────┬────────────┘    └──────────┬─────────────┘                    │
│             │                             │                                  │
│             v                             v                                  │
│  ┌────────────────────────────────────────────────────────────────────┐     │
│  │                    ResumeDocumentService                            │     │
│  │                    (Application Service / Orchestrator)             │     │
│  └──────┬────────────┬────────────┬─────────────┬────────────────────┘     │
│         │            │            │             │                            │
│         v            v            v             v                            │
│  ┌────────────┐ ┌──────────┐ ┌──────────┐ ┌──────────────┐                │
│  │ ResumeRepo │ │ Snapshot │ │ Export   │ │ Idempotency  │                 │
│  │            │ │ Repo     │ │ Record   │ │ Store        │                 │
│  │            │ │          │ │ Repo     │ │              │                 │
│  └─────┬──────┘ └────┬─────┘ └────┬─────┘ └──────┬───────┘                │
│        │              │            │              │                          │
│        └──────────────┴────────────┴──────────────┘                         │
│                              │                                               │
│                              v                                               │
│                   ┌─────────────────────┐                                   │
│                   │  PostgreSQL (Drizzle)│                                   │
│                   └─────────────────────┘                                   │
│                                                                             │
│  ┌──────────────────┐  ┌──────────────────┐  ┌────────────────────┐        │
│  │ JobDispatchClient │  │ PostingValidator  │  │ RateLimitGuard     │        │
│  │ (→ job-control)   │  │ (→ job-app-track) │  │ (per-user limits)  │        │
│  └────────┬──────────┘  └────────┬──────────┘  └────────────────────┘       │
│           │                      │                                           │
│           v                      v                                           │
│  ┌─────────────────────────────────────────────┐                            │
│  │  Circuit Breaker Layer (opossum)            │                            │
│  └─────────────────────────────────────────────┘                            │
│                                                                             │
│  ┌──────────────────┐  ┌──────────────────┐  ┌────────────────────┐        │
│  │ LockReconciler   │  │ SnapshotCleanup  │  │ S3PresignService   │        │
│  │ (Scheduled)      │  │ (Scheduled)      │  │ (PDF export URLs)  │        │
│  └──────────────────┘  └──────────────────┘  └────────────────────┘        │
│                                                                             │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Component Responsibilities

| Component | Responsibility | Key Behavior |
|---|---|---|
| **ResumeController** | HTTP adapter; request/response translation | Validates DTOs, delegates to service, maps domain results to HTTP responses |
| **ResumeEventHandler** | Domain event listener | Handles `job_posting.deleted` (clears links), job terminal callbacks (unlocks) |
| **ResumeDocumentService** | Application orchestrator | Implements all 11 operations from business-logic-model.md; owns transaction boundaries |
| **ResumeRepository** | Data access for `resume` table | CRUD, conditional updates (CAS), list with pagination, lock operations |
| **SnapshotRepository** | Data access for `resume_revision_snapshot` | Append-only inserts, history queries, retention cleanup |
| **ExportRecordRepository** | Data access for `resume_export_record` | Insert, status updates, user's export history |
| **IdempotencyStore** | Deduplication for create/apply-draft | Check + record idempotency keys with TTL |
| **JobDispatchClient** | Interface to job-control module | Wraps job-control's submit() with circuit breaker |
| **PostingValidator** | Interface to job-application-tracking module | Validates posting existence and ownership with circuit breaker |
| **RateLimitGuard** | Per-user rate limiting | Sliding-window counters for export (10/hr), create (20/hr), writes (50/min) |
| **LockReconciler** | Scheduled job (every 5 min) | Force-unlocks resumes locked > 30 minutes |
| **SnapshotCleanup** | Scheduled job (daily 03:00 UTC) | Deletes snapshots > 90 days (retains rev 1 and current) |
| **S3PresignService** | S3 presigned URL management | Generates download URLs (1h TTL); generates upload URLs for PDF import |
| **Circuit Breaker Layer** | Fault isolation for cross-module calls | opossum instances per dependency; state reporting |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Module Boundary (NestJS Module Exports)

```typescript
// ResumeDocumentModule exports only these interfaces to other modules:
@Module({
  exports: [
    ResumeDocumentService,  // For internal cross-module queries (e.g., "get resume count")
    // No repository exports — data access is private to module
  ]
})
export class ResumeDocumentModule {}
```

### 2.2 Internal Contracts (Within Module)

| Caller | Callee | Contract | Failure Mode |
|---|---|---|---|
| Controller → Service | `ResumeDocumentService` methods | Typed Result<T, DomainError> | Controller maps error to HTTP status |
| Service → ResumeRepo | Repository interface | Typed queries; returns entity or null | Service maps null to NOT_FOUND error |
| Service → SnapshotRepo | `insert(snapshot)` | Always succeeds within transaction | Transaction rollback on failure |
| Service → JobDispatchClient | `dispatch(request): Result<JobAccepted>` | May fail (circuit open, timeout) | Service returns 503 to caller |
| Service → PostingValidator | `validate(ctx, postingId): Result<PostingInfo>` | May fail (circuit open, not found) | Service returns appropriate error |
| EventHandler → Service | Event handler methods | Fire-and-forget with error logging | Logged warning; no cascading failure |

### 2.3 External Contracts (Cross-Module)

| This Module | Other Module | Direction | Contract | Authentication |
|---|---|---|---|---|
| resume-document | job-control | Outbound call | `jobApplication.submit(ctx, jobRequest): JobAccepted` | Same process (trusted) |
| resume-document | job-control | Inbound callback | `POST /internal/resume/unlock { jobId, status, result }` | Service-to-service HMAC token |
| resume-document | job-application-tracking | Outbound call | `postingApplication.getForValidation(ctx, postingId): PostingInfo` | Same process (trusted) |
| resume-document | job-application-tracking | Inbound event | `job_posting.deleted { postingId, userId }` | EventEmitter2 (same process) |
| resume-document | career-ai adapter | Outbound streaming | `bedrockAdapter.converseStream(prompt): AsyncIterable<Chunk>` | Same process (trusted) |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domain Map

| Failure Domain | Components Within | Shared Fate |
|---|---|---|
| **ECS Task** | All module components (controller, service, repos, scheduled jobs) | Single task failure loses one instance of all components |
| **PostgreSQL (RDS)** | ResumeRepo, SnapshotRepo, ExportRecordRepo, IdempotencyStore, LockReconciler | DB failure = all write/read operations fail |
| **S3** | S3PresignService | S3 failure = export downloads and PDF import uploads fail |
| **job-control module** | JobDispatchClient | job-control failure = export/import/target-generate dispatches fail |
| **job-application-tracking module** | PostingValidator | Failure = linkTarget and target-generate rejected |
| **career-ai adapter** | Coach stream operations | Failure = coach stream unavailable |
| **Cognito JWKS endpoint** | JwtStrategy (auth guard) | Failure after cache expires = authentication unavailable |
| **CloudWatch/X-Ray** | Observability emission | Failure = logs/traces lost (non-blocking) |

### 3.2 Failure Independence Verification

| Domain A | Domain B | Independent? | Evidence |
|---|---|---|---|
| RDS | S3 | Yes | Different AWS services; no shared dependency |
| RDS | job-control | Partially | job-control uses same RDS instance (shared DB) |
| S3 | Cognito | Yes | Different services; no dependency |
| ECS Task 1 | ECS Task 2 | Yes (Multi-AZ) | Placed in different AZs; no shared state |
| CloudWatch | Application logic | Yes | Observability is fire-and-forget; failure is non-blocking |

---

## 4. Blast Radius Mapping

### 4.1 "What Breaks If This Fails?"

| Component Failure | Direct Impact | Cascading Impact | Blast Radius |
|---|---|---|---|
| **ResumeDocumentService** | All resume operations fail | None (module is leaf) | Contained to resume-document |
| **ResumeRepository** | No resume reads or writes | Service returns 500 for all operations | All module endpoints return 500 |
| **SnapshotRepository** | Snapshots fail | Transaction rollback → primary operation fails too (atomic) | Write operations fail; reads unaffected |
| **JobDispatchClient** | Dispatch operations fail | Circuit opens → 503 for export/import/target | Only dispatch endpoints affected |
| **PostingValidator** | Posting validation fails | linkTarget and target-generate return 503 | Only linking endpoints affected |
| **RateLimitGuard failure** | Rate limits not enforced | Resource exhaustion possible (50-resume limit still enforced at DB) | Degraded protection only |
| **LockReconciler failure** | Stale locks not cleaned | Resumes stay locked until reconciler recovers (30-min safety window) | Affected resumes blocked from edit |
| **S3PresignService** | Presigned URLs fail | Export downloads unavailable; import uploads blocked | Export download and PDF import only |
| **Circuit Breaker Layer** | No fault isolation | Cascading failures from dependencies | All cross-module operations at risk |

### 4.2 Cascading Failure Prevention

| Prevention Mechanism | Protects Against | Component |
|---|---|---|
| Circuit breaker (opossum) | Cascading timeout/failure from dependencies | JobDispatchClient, PostingValidator, JWKS |
| Connection pool timeout (3s) | DB connection starvation | All DB operations |
| Statement timeout (5s) | Runaway query blocking connections | All DB operations |
| Dispatch semaphore (20) | Transaction pile-up from slow dispatches | JobDispatchClient |
| Request body size limit (1MB) | Memory exhaustion from large payloads | Controller (NestJS) |
| Coach stream limit (10/instance) | Resource exhaustion from many streams | ResumeDocumentService |

---

## 5. Shared Resource Identification

### 5.1 Shared Resources and Contention Points

| Resource | Shared By | Capacity | Contention Strategy |
|---|---|---|---|
| **DB Connection Pool** (10/task) | All repository operations within one task | 10 connections | Pool acquire timeout (3s); scale-out trigger at 80% |
| **RDS Instance** (87 max connections) | All ECS tasks across entire platform-api | 87 connections | Max 8 tasks x 10 = 80; admin reserve 7 |
| **S3 Bucket** (exports) | All export operations across all users | 3500 PUT/s, 5500 GET/s | Well within limits; lifecycle auto-cleans |
| **ALB** | All platform-api modules (shared) | Scales automatically | Monitor ALB capacity units |
| **CloudWatch Logs** | All ECS tasks | 5 MB/s per log stream | Structured logging; no verbose debug in production |
| **Cognito JWKS endpoint** | All ECS tasks (JWKS cache miss) | 10 req/min rate limit | jwks-rsa rate limiting prevents stampede |

### 5.2 Resource Isolation Strategy

| Strategy | Applied To | Implementation |
|---|---|---|
| Per-task pool isolation | DB connections | Each ECS task has independent pool of 10 |
| Per-user rate limiting | API operations | Sliding-window counters keyed by userId |
| Per-instance semaphore | Job dispatch | Max 20 outstanding dispatches/task |
| Per-instance stream limit | Coach streams | Max 10 concurrent SSE connections/task |
| Module-scoped DI | All components | NestJS module system prevents accidental cross-module access |

---

## 6. NFR Pattern Placement

### 6.1 Where Each NFR Pattern Lives

| NFR Pattern | Component | Placement Rationale |
|---|---|---|
| **JWT Authentication** | JwtAuthGuard (global) | Executed before any controller method; single enforcement point |
| **Ownership Authorization** | OwnershipGuard + Service-level check | Guard provides early rejection; service provides defense-in-depth |
| **Input Validation** | ValidationPipe (global) + DTO decorators | Before controller method body executes |
| **Rate Limiting** | RateLimitGuard (per-endpoint) | Applied at controller level via decorator |
| **Circuit Breaker** | JobDispatchClient, PostingValidator | Wraps each cross-module dependency independently |
| **Retry Logic** | DatabaseRetryInterceptor + per-client retry | DB retries via interceptor; cross-module retries in client wrapper |
| **Connection Pooling** | Drizzle/pg pool (module provider) | Shared within module; configured at NestJS module initialization |
| **Caching (JWKS)** | JwtStrategy (jwks-rsa config) | Internal to auth library; transparent to application |
| **Caching (count/active)** | ResumeDocumentService (in-memory maps) | Application service owns cache lifecycle and invalidation |
| **Health Checks** | HealthModule (NestJS Terminus) | Separate module; not mixed with business logic |
| **Observability (traces)** | OpenTelemetry auto-instrumentation + custom spans | Auto: HTTP, pg; Custom: in service layer for business operations |
| **Observability (metrics)** | Custom metric emitters in service layer | Business metrics (lock count, export rate) emitted from service |
| **Observability (logs)** | Structured logger (NestJS Logger + pino) | All components log via injected logger with correlationId |
| **Encryption (transit)** | ALB TLS termination + RDS SSL | Infrastructure-level; transparent to application |
| **Encryption (rest)** | RDS KMS + S3 SSE | Infrastructure-level; transparent to application |
| **Scheduled Jobs** | LockReconciler, SnapshotCleanup | NestJS @Cron decorators in dedicated service classes |
| **Idempotency** | IdempotencyStore (used by service) | Checked at start of create/applyDraft operations |
| **Back-Pressure** | Dispatch semaphore in JobDispatchClient | Limits outstanding transactions for job dispatch |
| **Graceful Shutdown** | NestJS lifecycle hooks (onModuleDestroy) | Drain connections, flush logs, complete in-flight requests |

### 6.2 Request Lifecycle with NFR Patterns

```
Incoming Request
  │
  ├─ [OBSERVABILITY] OpenTelemetry creates span; assigns correlationId
  ├─ [SECURITY] Helmet middleware adds security headers
  │
  ├─ [AUTH] JwtAuthGuard validates token, extracts principal
  │     └─ [CACHE] JWKS keys served from in-memory cache (10-min TTL)
  │     └─ [CIRCUIT BREAKER] JWKS fetch protected by circuit breaker
  │
  ├─ [RATE LIMIT] RateLimitGuard checks per-user sliding window
  │
  ├─ [VALIDATION] ValidationPipe applies class-validator rules to DTO
  │
  ├─ Controller delegates to Service
  │     │
  │     ├─ [AUTH] Service re-verifies ownership (defense-in-depth)
  │     ├─ [CACHE] Check resume count cache before DB query
  │     │
  │     ├─ [CONNECTION POOL] Acquire DB connection from pool
  │     │     └─ [BACK-PRESSURE] 3s timeout; 503 if exhausted
  │     │
  │     ├─ [RETRY] DB operation with retry on serialization/connection errors
  │     │
  │     ├─ [CIRCUIT BREAKER] Cross-module call (if needed)
  │     │     └─ [RETRY] One retry on transient failure
  │     │
  │     ├─ [IDEMPOTENCY] Check/record idempotency key (if applicable)
  │     │
  │     └─ [OBSERVABILITY] Custom span for business operation; domain event emitted
  │
  ├─ [OBSERVABILITY] Response serialized; span closed with status
  └─ Response sent to client
```

### 6.3 Scheduled Job NFR Patterns

| Job | Pattern | Implementation |
|---|---|---|
| LockReconciler (every 5 min) | Leader election via DB advisory lock | Only one task executes; others skip |
| SnapshotCleanup (daily 03:00) | Batch delete with limit | Max 1000 rows per execution; prevents long locks |
| Both | Observability | Execution time, rows affected, errors logged |
| Both | Connection pool awareness | Use dedicated connection (not from shared pool) or short-lived connection |
