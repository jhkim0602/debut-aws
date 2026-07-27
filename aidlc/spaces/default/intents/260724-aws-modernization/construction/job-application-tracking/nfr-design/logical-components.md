# Logical Components — job-application-tracking

## Upstream Coverage

| Consumed Artifact | Sections Applied |
|---|---|
| `construction/job-application-tracking/nfr-requirements/security-requirements.md` | Auth guard placement, ownership validation layer |
| `construction/job-application-tracking/nfr-requirements/performance-requirements.md` | Pool sizing, statement timeout, caching strategy |
| `construction/job-application-tracking/nfr-requirements/reliability-requirements.md` | Circuit breaker placement, health check design, degradation boundaries |
| `construction/job-application-tracking/nfr-requirements/scalability-requirements.md` | Stateless design, queue decoupling |
| `construction/job-application-tracking/nfr-requirements/tech-stack-decisions.md` | NestJS module structure, Drizzle ORM, pg.Pool, passport-jwt |
| `construction/job-application-tracking/functional-design/business-logic-model.md` | Domain operations, transaction boundaries, event emission |
| `construction/job-application-tracking/functional-design/domain-entities.md` | 4 tables, repository responsibilities, cross-module references |

---

## 1. Logical Component Inventory

### 1.1 Component Map

```
job-tracking module (NestJS Module)
|
+-- [API Layer]
|   +-- JobPostingController
|   +-- FolderController
|   +-- CalendarEventController
|   +-- AttachmentController
|   +-- ImportController
|   +-- HealthController
|
+-- [Service Layer]
|   +-- JobPostingService
|   +-- FolderService
|   +-- CalendarEventService
|   +-- AttachmentService
|   +-- ImportService
|
+-- [Domain Layer]
|   +-- DTOs (CreateJobPostingDto, UpdateJobPostingDto, ...)
|   +-- Enums (ApplicationStatus, RemotePolicy, SourceKind, ...)
|   +-- Error codes (stable error classification)
|
+-- [Infrastructure Layer]
|   +-- JobPostingRepository
|   +-- FolderRepository
|   +-- CalendarEventRepository
|   +-- AttachmentSnapshotRepository
|   +-- DatabasePoolProvider
|   +-- S3StorageService
|   +-- SqsProducerService
|   +-- DocumentVerifierClient
|   +-- CircuitBreakerRegistry
|
+-- [Auth Layer]
|   +-- JwtStrategy
|   +-- JwtAuthGuard
|   +-- CurrentUser decorator
|
+-- [Observability Layer]
|   +-- LatencyTracingInterceptor
|   +-- CorrelationIdMiddleware
|   +-- DomainEventEmitter
|
+-- [Background Jobs]
    +-- DraftExpirationJob
    +-- RejectedCleanupJob
    +-- FolderReconciliationJob
    +-- S3OrphanCleanupJob
```

### 1.2 Component Responsibilities

| Component | Responsibility | Depends On |
|---|---|---|
| **JobPostingController** | HTTP request routing, DTO validation pipe, response serialization for posting CRUD, status change, bookmark, folder move | JobPostingService, class-validator |
| **FolderController** | HTTP routing for folder CRUD, validation | FolderService |
| **CalendarEventController** | HTTP routing for calendar event CRUD, calendar view | CalendarEventService |
| **AttachmentController** | HTTP routing for attachment create/delete, pre-signed URL generation | AttachmentService |
| **ImportController** | HTTP routing for URL import start, status poll, confirm/reject | ImportService |
| **HealthController** | Liveness, readiness, deep health endpoints (excluded from auth) | DatabasePoolProvider, CircuitBreakerRegistry |
| **JobPostingService** | Business logic: create, update, delete, status change, bookmark, move, list, search. Ownership validation. CAS enforcement. Event emission. | JobPostingRepository, FolderRepository, DomainEventEmitter |
| **FolderService** | Business logic: folder CRUD, uniqueness check, count limit. | FolderRepository, DomainEventEmitter |
| **CalendarEventService** | Business logic: event CRUD, range query, posting ownership validation. | CalendarEventRepository, JobPostingRepository, DomainEventEmitter |
| **AttachmentService** | Business logic: snapshot create (cross-module verify + S3 copy + DB insert), delete (DB + S3 cleanup), pre-signed URL generation. | AttachmentSnapshotRepository, S3StorageService, DocumentVerifierClient, DomainEventEmitter |
| **ImportService** | Business logic: URL validation, SSRF check, job-control delegation, draft confirmation with hash verification. | JobPostingRepository, SqsProducerService, DomainEventEmitter |
| **JobPostingRepository** | Drizzle query builder for job_postings table. All queries include user_id scope. Cursor pagination, full-text search. | DatabasePoolProvider |
| **FolderRepository** | Drizzle query builder for application_folders. Increment/decrement posting_count. Uniqueness check. | DatabasePoolProvider |
| **CalendarEventRepository** | Drizzle query builder for calendar_events. Range queries by scheduled_at. | DatabasePoolProvider |
| **AttachmentSnapshotRepository** | Drizzle query builder for attachment_snapshots. Count queries with FOR UPDATE. | DatabasePoolProvider |
| **DatabasePoolProvider** | pg.Pool lifecycle management. Connection config from Secrets Manager env vars. Statement timeout enforcement. Pool health metrics emission. | pg library, environment variables |
| **S3StorageService** | S3 client wrapper. copyObject, deleteObject, headObject, getSignedUrl. Timeout and retry via SDK. | AWS SDK v3, s3CircuitBreaker |
| **SqsProducerService** | SQS SendMessage wrapper for import requests. Retry and DLQ awareness. | AWS SDK v3, SQS queue URL env var |
| **DocumentVerifierClient** | In-process call to resume-document or cover-letter module. Verifies ownership, revision, existence. | Sibling NestJS module (in-process DI) |
| **CircuitBreakerRegistry** | Holds and manages all circuit breaker instances. Exposes state for health checks and observability. | None (pure logic) |
| **JwtStrategy** | passport-jwt strategy with JWKS fetching, claim validation. | jwks-rsa, passport-jwt |
| **JwtAuthGuard** | NestJS guard that triggers passport authenticate. Global via APP_GUARD. | JwtStrategy |
| **CorrelationIdMiddleware** | Extracts or generates X-Correlation-Id header; attaches to request context for logging. | None |
| **LatencyTracingInterceptor** | OpenTelemetry span creation per request. Records operation name, status code, latency. | @opentelemetry/api |
| **DomainEventEmitter** | In-process event bus. Emits domain events after TX commit. Async subscribers (notification, analytics). | NestJS EventEmitter2 or custom |
| **DraftExpirationJob** | Batch UPDATE: DRAFT -> REJECTED where expiresAt < now(). Runs hourly. | JobPostingRepository |
| **RejectedCleanupJob** | Batch DELETE: REJECTED drafts > 30 days old + S3 cleanup. Runs daily. | JobPostingRepository, S3StorageService |
| **FolderReconciliationJob** | SELECT COUNT vs stored count; UPDATE discrepancies. Runs every 6 hours. | FolderRepository, JobPostingRepository |
| **S3OrphanCleanupJob** | Compare S3 inventory vs DB posting_ids; delete orphans. Runs weekly. | S3StorageService, JobPostingRepository |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Internal Contracts (Within Module)

| Producer | Consumer | Contract | Transport |
|---|---|---|---|
| Controller | Service | Validated DTO + RequestContext (principal) | In-process method call |
| Service | Repository | Entity type + query params (always includes userId) | In-process method call |
| Repository | DatabasePoolProvider | SQL via Drizzle query builder | pg.Pool connection from pool |
| Service | DomainEventEmitter | Typed event payload (after TX commit) | In-process EventEmitter |
| Service | CircuitBreakerRegistry | execute(fn) wrapping dependency calls | In-process wrapper |

### 2.2 External Contracts (Cross-Module)

| This Module's Component | External Module | Contract | Failure Mode |
|---|---|---|---|
| ImportService | job-control (UoW-08) | `jobControlService.submit({ capability, userId, input, idempotencyKey })` -> `JobAccepted { jobId, status }` | SQS unreachable -> 503 on import endpoint only |
| AttachmentService | resume-document / cover-letter (sibling modules) | `documentVerifier.verify(userId, documentId, revision)` -> `{ found, userId, revision, s3Key, fileName }` | Cross-module circuit open -> 503 on attachment create only |
| HealthController | identity provider (JWKS endpoint) | HTTPS GET to `JWKS_URI` -> JSON Web Key Set | JWKS unreachable -> cached keys used; eventual 401 on unknown kid |
| DomainEventEmitter | notification module, analytics module | Async event subscription (in-process) | Subscriber failure does not affect this module (fire-and-forget after commit) |

### 2.3 Infrastructure Dependencies

| Component | AWS Service | Contract | Failure Impact |
|---|---|---|---|
| DatabasePoolProvider | RDS PostgreSQL (Multi-AZ) | TCP 5432, SSL verify-full, pg wire protocol | DB circuit open -> all operations 503 |
| S3StorageService | Amazon S3 (VPC Gateway Endpoint) | HTTPS REST API (PutObject, GetObject, DeleteObject, HeadObject, GetSignedUrl) | S3 circuit open -> attachment ops 503 |
| SqsProducerService | Amazon SQS | HTTPS REST API (SendMessage) | SQS failure -> import submission 503 |
| OTel sidecar | AWS X-Ray (via OTLP) | OTLP HTTP export on localhost:4318 | Traces lost (non-blocking; app unaffected) |
| ECS Task Role | AWS IAM / Secrets Manager | IMDS v2 for credentials; GetSecretValue for DB creds | Task cannot start without credentials |

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

| Domain | Components | Blast Radius | Recovery |
|---|---|---|---|
| **Database failure** | DatabasePoolProvider, all Repositories, all Services (via repositories) | ALL user-facing operations return 503 | Auto-recovery via Multi-AZ failover (~30s) + circuit breaker close |
| **S3 failure** | S3StorageService, AttachmentService | Attachment upload/download only | Circuit breaker opens; non-attachment operations unaffected |
| **SQS failure** | SqsProducerService, ImportService | URL import submission only | Manual posting creation still works; import retried after recovery |
| **Cross-module failure** | DocumentVerifierClient, AttachmentService | Attachment snapshot creation only | Circuit breaker opens; existing attachment download/delete works |
| **Auth failure** (JWKS unreachable) | JwtStrategy, JwtAuthGuard | New tokens with unknown kid rejected after cache expiry | Cached keys continue to validate known tokens for up to 5 minutes |
| **Single task crash** | All components on that task | Requests routed to crashed task fail | ALB drains in ~30s; ECS replaces task in ~22s |
| **OTel collector failure** | LatencyTracingInterceptor | Traces lost | Non-blocking; application operation unaffected |

### 3.2 Isolation Boundaries

```
+-------------------------------------------------------+
| ECS Task (one failure domain per task)                |
|                                                       |
|  +--------------------------------------------------+ |
|  | Node.js Process                                   | |
|  |                                                   | |
|  |  [Auth] --> [Controller] --> [Service] --> [Repo] | |
|  |                                    |              | |
|  |                              [CircuitBreaker]     | |
|  |                                    |              | |
|  +--------------------------------------------------+ |
|       |              |              |                  |
|       v              v              v                  |
|   [pg.Pool]    [S3Client]    [SQS Client]             |
+-------+----------+----------+-------------------------+
        |          |          |
        v          v          v
   [RDS Multi-AZ] [S3]   [SQS Queues]
   (shared)       (shared)  (shared)
```

**Key isolation principle**: Each ECS task is an independent failure domain. The database, S3, and SQS are shared resources with their own redundancy (Multi-AZ, 11-nine durability, distributed queues). Circuit breakers at the task level prevent cascading failures from shared resource degradation.

---

## 4. Blast Radius Mapping

### 4.1 "What breaks if X fails?"

| Failed Component | Direct Impact | Indirect Impact | User Experience |
|---|---|---|---|
| **JobPostingRepository** | JobPostingService, ImportService, CalendarEventService (ownership check), AttachmentService (ownership check) | All posting-related endpoints | No posting operations; folders and standalone calendar queries may work if they don't join postings |
| **FolderRepository** | FolderService, JobPostingService (folder validation on create/move) | Posting create with folderId fails; posting move fails | Folder CRUD fails; posting create without folder still works |
| **S3StorageService** | AttachmentService | Attachment upload/download | "Attachments temporarily unavailable"; posting CRUD unaffected |
| **SqsProducerService** | ImportService | URL import submission | "Import unavailable. Create posting manually."; all other operations work |
| **DocumentVerifierClient** | AttachmentService (create only) | Attachment snapshot creation | "Cannot create attachment snapshot"; existing downloads work |
| **DatabasePoolProvider** | ALL repositories | ALL services, ALL controllers | Complete service unavailable (503) |
| **JwtAuthGuard** (misconfigured) | ALL controllers | ALL endpoints | 401 on all requests (emergency: fix config, redeploy) |
| **DomainEventEmitter** | Async subscribers (notifications, analytics) | No user impact (fire-and-forget) | None (events are post-commit, non-blocking) |

### 4.2 Critical Path vs Non-Critical Path

| Path | Components | Failure = Service Down? |
|---|---|---|
| **Critical** (posting CRUD) | Controller -> Service -> Repository -> pg.Pool -> RDS | YES if any component fails |
| **Critical** (auth) | JwtAuthGuard -> JwtStrategy -> JWKS cache | YES if cache expired AND JWKS unreachable |
| **Non-critical** (attachments) | AttachmentService -> S3StorageService OR DocumentVerifierClient | NO; only attachment operations degrade |
| **Non-critical** (import) | ImportService -> SqsProducerService | NO; only import operations degrade |
| **Non-critical** (observability) | LatencyTracingInterceptor -> OTel exporter | NO; traces lost but app works |
| **Non-critical** (events) | DomainEventEmitter -> subscribers | NO; notifications delayed but core operations complete |

---

## 5. Shared Resource Identification

### 5.1 Shared Resources

| Resource | Sharing Scope | Contention Risk | Mitigation |
|---|---|---|---|
| **pg.Pool (20 connections/task)** | All repositories within one task | High: all DB operations compete for pool slots | Acquire timeout (3s); pool exhaustion triggers scale-out; connection per query (no long-held transactions) |
| **RDS instance (200 max connections)** | All ECS tasks (160 max used by 8 tasks) | Medium: 40 connections reserved for maintenance | Monitor active connections; scale-out adds tasks with own pool; upgrade instance if approaching 200 |
| **S3 bucket** | All tasks (attachment operations) | Low: UUID-prefix distributes across S3 partitions; < 20 concurrent ops | No mitigation needed at current scale |
| **SQS queue** | All tasks (import submission) | Low: SQS scales automatically; < 3 RPS import traffic | Rate limiting at API level prevents queue flooding |
| **CloudWatch Logs** | All tasks (stdout/stderr) | None: CloudWatch ingestion scales automatically | Log sampling for high-volume DEBUG events |
| **ECS Fargate capacity** | All services in the account | Low: Fargate has large capacity pool | Account service quotas; Capacity Provider for On-Demand |

### 5.2 Resource Isolation Strategy

| Strategy | Implementation | Protects Against |
|---|---|---|
| Per-task connection pool | Each task has its own pg.Pool(max: 20) | Single task cannot exhaust all DB connections |
| Statement timeout | 5s per query | Runaway queries cannot hold connections indefinitely |
| Request body limit | 256 KB Express parser limit | Oversized payloads cannot exhaust memory |
| Rate limiting | 100 req/user/min at WAF + app | Single user cannot monopolize resources |
| Pagination max | 100 items/page | Large result sets cannot exhaust memory or DB I/O |
| Background job isolation | Separate ECS RunTask invocations | Cleanup jobs cannot affect API-serving tasks |

---

## 6. NFR Pattern Placement

### 6.1 Where Each Pattern Lives

| NFR Pattern | Placement | Rationale |
|---|---|---|
| **JWT Authentication** | Global APP_GUARD on module (all controllers except HealthController) | SEC-JAT-AUTH-06: no route may opt out |
| **Ownership Validation** | Service layer (first operation in every service method) | SEC-JAT-AUTHZ-02: before any mutation |
| **Input Validation** | Global ValidationPipe (controller entry) + ParseUUIDPipe (path params) | SEC-JAT: boundary validation before service logic |
| **Circuit Breaker (DB)** | Wraps pg.Pool.query() calls in repository layer | Prevents cascade when DB is unreachable |
| **Circuit Breaker (S3)** | Wraps S3Client method calls in S3StorageService | Isolates attachment failures |
| **Circuit Breaker (cross-module)** | Wraps DocumentVerifierClient.verify() in AttachmentService | Isolates sibling module failures |
| **Retry (DB)** | Repository layer (wraps individual query execution) | Transparent to service layer; only retries transient errors |
| **Retry (S3)** | AWS SDK built-in (configured in S3Client constructor) | Transparent to S3StorageService callers |
| **Retry (SQS)** | SqsProducerService (wraps sendMessage) | Handles transient SQS throttling |
| **Connection Pool** | DatabasePoolProvider (singleton, injected into all repositories) | Shared pool with bounded size per task |
| **Rate Limiting** | WAF (IP-level) + NestJS ThrottlerGuard (user-level) | Layered: edge protection + application-level per-user |
| **Correlation ID** | CorrelationIdMiddleware (first middleware in pipeline) | Available to all downstream components for logging |
| **Tracing** | LatencyTracingInterceptor (NestJS interceptor, wraps handler + response) | Captures full request lifecycle including DB spans |
| **Structured Logging** | All components via injected Logger (NestJS built-in, configured for JSON) | Consistent format with correlationId, userId, operation |
| **Health Checks** | HealthController (dedicated controller, excluded from auth) | Separate from business logic; probes dependencies |
| **Graceful Shutdown** | GracefulShutdownService (application lifecycle hook) | Ensures clean drain on SIGTERM |
| **Domain Events** | Service layer (emitted after TX commit in service methods) | Guarantees events reflect committed state only |
| **CAS/Optimistic Locking** | Repository layer (WHERE version = $expected in UPDATE) | Concurrency control without pessimistic locks |
| **Compensation** | AttachmentService (S3 delete after TX failure) | Handles distributed state across S3 + DB |

### 6.2 Request Flow with NFR Patterns

```
[Client Request]
       |
       v
[ALB + WAF] ── rate limit (IP), managed rules (SQLi, XSS)
       |
       v
[CorrelationIdMiddleware] ── generate/extract correlation ID
       |
       v
[LatencyTracingInterceptor] ── start span
       |
       v
[JwtAuthGuard] ── validate JWT, extract principal
       |
       v
[ValidationPipe] ── validate DTO, strip unknown fields
       |
       v
[Controller] ── route to service method
       |
       v
[Service] ── ownership validation (first op)
       |     business logic
       |     CAS enforcement (WHERE version = N)
       |
       v
[CircuitBreaker] ── check state before dependency call
       |
       v
[Repository/S3/SQS] ── execute with retry policy
       |
       v
[Service] ── emit domain event (after commit)
       |
       v
[LatencyTracingInterceptor] ── end span, record status
       |
       v
[Response] ── serialized DTO or error envelope
```
