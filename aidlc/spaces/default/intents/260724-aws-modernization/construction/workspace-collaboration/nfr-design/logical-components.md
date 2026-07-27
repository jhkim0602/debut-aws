# Logical Components — workspace-collaboration

## Upstream Coverage

| Consumed Artifact | Path | Sections Used |
|---|---|---|
| Business Logic Model | `construction/workspace-collaboration/functional-design/business-logic-model.md` | §1-10 Architecture, handshake, Hocuspocus, workflows |
| Domain Entities | `construction/workspace-collaboration/functional-design/domain-entities.md` | All entity definitions, Socket.IO event schema |
| Security Requirements | `construction/workspace-collaboration/nfr-requirements/security-requirements.md` | Auth layers, network boundaries |
| Performance Requirements | `construction/workspace-collaboration/nfr-requirements/performance-requirements.md` | Caching, async processing, resource bounds |
| Reliability Requirements | `construction/workspace-collaboration/nfr-requirements/reliability-requirements.md` | Circuit breakers, health checks, degradation |
| Scalability Requirements | `construction/workspace-collaboration/nfr-requirements/scalability-requirements.md` | Stateless design, single-task constraint |
| Tech Stack Decisions | `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | NestJS, Socket.IO, Hocuspocus, pg, jose |

---

## 1. Component Inventory

### 1.1 Component Map

```
+------------------------------------------------------------------+
|                  workspace-collaboration (NestJS Module)           |
|                                                                    |
|  +-------------------+    +-------------------+    +----------+   |
|  | CollaborationGate-|    | Collaboration-    |    | Health-  |   |
|  | way               |    | Application       |    | Contr-   |   |
|  | (Socket.IO)       |--->| (Orchestrator)    |    | oller    |   |
|  +-------------------+    +--------+----------+    +----------+   |
|         |                          |                               |
|  +------+------+          +--------+--------+                      |
|  | AuthMiddle- |          |        |        |                      |
|  | ware        |     +----+---+ +--+----+ +-+--------+            |
|  +------+------+     | Docu-  | | Chat- | | Member-  |            |
|         |            | ment-  | | Serv- | | ship-    |            |
|  +------+------+     | Serv-  | | ice   | | Service  |            |
|  | JwtVerifier |     | ice    | |       | |          |            |
|  | (Port impl) |     +---+----+ +--+----+ +----+-----+            |
|  +-------------+         |          |           |                  |
|                     +----+----+ +---+---+ +-----+------+          |
|                     | Hocus-  | | Chat- | | Membership |          |
|                     | pocus   | | Repo- | | Repository |          |
|                     | Server  | | sitory| |            |          |
|                     +---------+ +-------+ +------------+          |
|                          |          |           |                  |
|  +-------------------+   |     +----+----+------+---+             |
|  | PresenceStore     |   |     | Document-          |             |
|  | (In-Memory)       |   +---->| Repository         |             |
|  +-------------------+         +--------------------+             |
|                                                                    |
|  +-------------------+    +-------------------+                    |
|  | CircuitBreaker-   |    | Degradation-      |                    |
|  | Registry          |    | Controller        |                    |
|  +-------------------+    +-------------------+                    |
+------------------------------------------------------------------+
           |                         |
           v                         v
    +------+------+          +-------+-------+
    | PostgreSQL  |          | CloudWatch    |
    | (pg-pool)   |          | (Metrics/Logs)|
    +-------------+          +---------------+
```

### 1.2 Component Responsibilities

| Component | Type | Responsibility | Dependencies |
|---|---|---|---|
| **CollaborationGateway** | WebSocket Gateway | Socket.IO namespace `/collaboration`; event routing; connection lifecycle; room management | AuthMiddleware, CollaborationApplication |
| **AuthMiddleware** | Middleware | JWT extraction and verification during handshake; principal construction; token expiry scheduling | JwtVerifier (PrincipalVerifierPort), UsersStatusPort |
| **JwtVerifier** | Port Implementation | RS256 JWT verification via Cognito JWKS; key caching; signature validation | jose library, Cognito JWKS endpoint |
| **CollaborationApplication** | Application Service | Orchestrates business workflows; coordinates document, chat, membership, presence operations | DocumentService, ChatService, MembershipService, PresenceStore |
| **DocumentService** | Domain Service | Yjs document lifecycle; explicit persist with CAS; document load; size quota enforcement | DocumentRepository, Hocuspocus (for debounced persist) |
| **ChatService** | Domain Service | Chat message creation (idempotent); soft-delete; recent history retrieval | ChatRepository |
| **MembershipService** | Domain Service | Invite, accept, remove, role change; revocation event emission; capacity enforcement | MembershipRepository, RevocationSubject |
| **HocuspocusServer** | Integration | Yjs CRDT protocol handling; debounced persistence via hooks; document merge semantics | DocumentRepository (via hooks), Socket.IO transport |
| **PresenceStore** | Data Structure | In-memory presence state; O(1) lookup by connection, workspace, user; stale entry cleanup | None (self-contained) |
| **DocumentRepository** | Repository | PostgreSQL CRUD for workspace_documents and persist_log; CAS write; idempotency lookup | pg-pool, CircuitBreakerRegistry |
| **ChatRepository** | Repository | PostgreSQL CRUD for workspace_chat_messages; paginated history; idempotency check | pg-pool, CircuitBreakerRegistry |
| **MembershipRepository** | Repository | PostgreSQL CRUD for workspace_memberships; invite token management; active count | pg-pool, CircuitBreakerRegistry |
| **CircuitBreakerRegistry** | Infrastructure | Manages DB and JWKS circuit breakers; exposes state to health check | None |
| **DegradationController** | Infrastructure | Computes degradation mode from circuit states and metrics; applies behavior restrictions | CircuitBreakerRegistry, PresenceStore, CollaborationGateway |
| **HealthController** | HTTP Controller | `/health`, `/health/ready`, `/health/live` endpoints; dependency probing | pg-pool, CircuitBreakerRegistry, PresenceStore |

---

## 2. Service Boundaries and Inter-Component Contracts

### 2.1 Internal Contracts

| Producer | Consumer | Contract | Protocol |
|---|---|---|---|
| CollaborationGateway | CollaborationApplication | `RealtimeContext` + typed event payloads (Zod-validated) | In-process method call |
| CollaborationApplication | DocumentService | `DurableDocumentUpdate -> PersistedUpdateAck` | In-process async method |
| CollaborationApplication | ChatService | `PostChatCommand -> ChatAck` | In-process async method |
| CollaborationApplication | MembershipService | `workspaceId + userId -> MembershipGrant` | In-process async method |
| MembershipService | RevocationSubject | `RevocationEvent` emission | RxJS Subject (in-process) |
| RevocationSubject | CollaborationGateway (per-socket observer) | `RevocationEvent` consumption | RxJS Observable subscription |
| HocuspocusServer | DocumentRepository | `onLoadDocument`, `onStoreDocument` hooks | Async callback (Hocuspocus extension interface) |
| All Repositories | CircuitBreakerRegistry | `execute<T>(operation) -> T` | In-process wrapper |
| CircuitBreakerRegistry | DegradationController | State change events | EventEmitter |
| DegradationController | CollaborationGateway | Mode flags (reject new connections, throttle presence) | Shared state (injected) |

### 2.2 External Boundary Contracts

| Boundary | Direction | Contract | Transport |
|---|---|---|---|
| Client (browser) | Inbound | Socket.IO event schema (§6 domain-entities.md) | WSS via CloudFront/ALB |
| Cognito JWKS | Outbound | HTTP GET `.well-known/jwks.json` -> JWK Set | HTTPS |
| AWS Secrets Manager | Outbound (startup) | `GetSecretValue` -> JSON credentials | AWS SDK HTTPS |
| AWS SSM Parameter Store | Outbound (startup) | `GetParameter` -> string value | AWS SDK HTTPS |
| CloudWatch Logs | Outbound | Structured JSON log lines -> log stream | stdout -> CloudWatch agent |
| CloudWatch Metrics | Outbound | `PutMetricData` -> custom metrics | AWS SDK HTTPS |
| D2 Composition Root | Inbound (DI) | `PrincipalVerifierPort`, `UsersStatusPort` injection | NestJS DI container |

### 2.3 Module Boundary Enforcement

```typescript
// NestJS module declaration (no imports from U2 application modules)
@Module({
  imports: [], // Zero cross-unit module imports
  controllers: [HealthController, MembershipController],
  providers: [
    CollaborationGateway,
    CollaborationApplication,
    DocumentService,
    ChatService,
    MembershipService,
    HocuspocusServer,
    PresenceStore,
    DocumentRepository,
    ChatRepository,
    MembershipRepository,
    CircuitBreakerRegistry,
    DegradationController,
    // Port implementations injected by D2 composition root:
    { provide: 'PrincipalVerifierPort', useExisting: D2BootstrapJwtVerifier },
    { provide: 'UsersStatusPort', useExisting: UsersStatusAdapter },
  ],
  exports: [
    // Public interface for D2 composition root
    'WorkspaceMembershipPort', // Read-only port for other modules to check membership
  ],
})
export class WorkspaceCollaborationModule {}
```

---

## 3. Failure Domain Analysis

### 3.1 Failure Domains

| Domain | Components | Failure Mode | Impact Scope |
|---|---|---|---|
| **Authentication** | AuthMiddleware, JwtVerifier, JWKS cache | JWKS fetch failure; invalid tokens | New connections only (existing unaffected if cached) |
| **Persistence** | DocumentRepository, ChatRepository, MembershipRepository, pg-pool | DB connection failure; query timeout; pool exhaustion | All write operations across all workspaces |
| **Real-time Transport** | CollaborationGateway, Socket.IO server | Socket.IO process crash; memory exhaustion | All connections (total service loss) |
| **Document Collaboration** | HocuspocusServer, DocumentService, Yjs | Yjs merge error; persist conflict | Single document (other documents unaffected) |
| **Presence** | PresenceStore, cleanup timer | Memory leak; timer failure | Degraded UX (stale presence); no data loss |
| **Chat** | ChatService, ChatRepository | DB write failure | Chat unavailable; documents and presence continue |
| **Membership** | MembershipService, MembershipRepository, RevocationSubject | DB read failure on join; revocation propagation delay | New joins blocked; existing sessions continue |
| **Health/Observability** | HealthController, metrics emission | Health check probe failure | ALB may deregister task (false negative) |

### 3.2 Isolation Boundaries

```
+---------------------------+     +---------------------------+
| Failure Domain:           |     | Failure Domain:           |
| PERSISTENCE               |     | REAL-TIME TRANSPORT       |
|                           |     |                           |
| - pg-pool                 |     | - Socket.IO server        |
| - All 3 repositories      |     | - CollaborationGateway    |
| - Circuit breaker (DB)    |     | - Event loop              |
|                           |     |                           |
| Blast: All writes fail    |     | Blast: Total service loss |
| Preserved: Presence,      |     | Preserved: DB data intact |
|   in-memory Yjs sync      |     |                           |
+---------------------------+     +---------------------------+

+---------------------------+     +---------------------------+
| Failure Domain:           |     | Failure Domain:           |
| AUTHENTICATION            |     | DOCUMENT (per-document)   |
|                           |     |                           |
| - JwtVerifier             |     | - HocuspocusServer        |
| - JWKS cache              |     | - DocumentService         |
| - Circuit breaker (JWKS)  |     | - Yjs Y.Doc instance      |
|                           |     |                           |
| Blast: New connections    |     | Blast: Single document    |
|   rejected                |     |   operations fail         |
| Preserved: All existing   |     | Preserved: Other docs,    |
|   authenticated sessions  |     |   chat, presence          |
+---------------------------+     +---------------------------+
```

---

## 4. Blast Radius Mapping

### 4.1 Component Failure Impact Matrix

| Failed Component | Direct Impact | Cascade Impact | Contained By |
|---|---|---|---|
| **pg-pool exhausted** | All DB operations queue then timeout | All writes fail; new joins fail; health degrades to 503 | Circuit breaker (opens after 5 failures); DegradationController disables write operations |
| **HocuspocusServer crash** | Document sync stops; persistence hooks stop | Clients receive errors on document operations; real-time editing halted | Socket.IO error emission; clients reconnect and reload from DB |
| **PresenceStore memory leak** | Heap grows; GC pressure increases | Event loop lag; eventual OOM | Memory health check triggers 503; ECS restarts task |
| **JwtVerifier JWKS unavailable** | New connections rejected | No new users can join; existing users unaffected | JWKS circuit breaker with 24h cache fallback |
| **Single DocumentRepository query timeout** | One persist/load operation fails | Client receives error; retries | Per-operation timeout (10s); does not affect other operations |
| **RevocationSubject failure** | Revoked member continues operating during grace | Security window: max 5s extra access | Stale principal.role eventually caught by next DB check |
| **CloudWatch emission failure** | Metrics/logs not delivered | No operational visibility; no alerting | Non-blocking (Pino async); service continues operating |

### 4.2 Cascading Failure Prevention

| Prevention Mechanism | Components Protected | Configuration |
|---|---|---|
| DB circuit breaker | All repositories | Opens at 5 failures; prevents cascade to all DB operations |
| pg-pool connection timeout | All DB callers | 5s timeout; prevents indefinite wait |
| Socket.IO maxHttpBufferSize | Gateway, event loop | 1MB limit; prevents memory exhaustion from large payloads |
| Node.js --max-old-space-size | Entire process | 512MB; OOM triggers clean restart rather than thrash |
| Hocuspocus debounce | DB write path | Batches writes; prevents DB flood from rapid edits |
| Presence stale cleanup timer | PresenceStore | Prevents unbounded memory growth from leaked entries |
| ECS health check + restart | Entire task | Automatic recovery from unrecoverable states |

---

## 5. Shared Resource Identification

### 5.1 Shared Resources

| Resource | Shared By | Capacity | Contention Risk | Mitigation |
|---|---|---|---|---|
| **pg-pool (10 connections)** | DocumentRepository, ChatRepository, MembershipRepository, HealthController | 10 concurrent connections | High during burst (join + persist + chat simultaneously) | Connection timeout (5s); circuit breaker; pool wait queue monitoring |
| **Node.js event loop** | All components (single-threaded) | One thread | High if CPU-bound operations block (large Yjs merge) | Event loop lag monitoring; max document size (5MB); presence throttling under load |
| **Heap memory (512MB)** | PresenceStore, Hocuspocus Y.Doc instances, Socket.IO buffers, pg-pool | 512MB hard limit | Medium (proportional to connections * document size) | Memory health check; max 50 rooms; stale presence cleanup |
| **Socket.IO server instance** | All WebSocket connections, all rooms | 200 connections (estimated ceiling) | Low (single-task; no external coordination needed) | Max connections cap; rate limiting (10 conn/IP/s) |
| **ECS task network bandwidth** | All outbound (DB queries, JWKS fetch, metrics, logs) | Fargate burst bandwidth | Low (small payloads; binary Yjs) | No mitigation needed at current scale |

### 5.2 Resource Isolation Strategy

| Resource | Isolation Approach |
|---|---|
| pg-pool | Prioritization via separate pools considered but rejected (single pool simpler; circuit breaker provides sufficient protection) |
| Event loop | Yjs operations bounded by max document size (5MB); no worker threads needed at current scale |
| Memory | Per-document size limit (5MB); per-workspace room limit (50); stale presence cleanup |
| Connections | Per-IP rate limit; per-workspace capacity (max_members); total cap at 200 |

---

## 6. NFR Pattern Placement

### 6.1 Where Circuit Breakers Live

```
Client Request
    |
    v
CollaborationGateway (event handler)
    |
    v
CollaborationApplication (orchestration)
    |
    +----> DocumentService -----> [DB CIRCUIT BREAKER] ----> DocumentRepository ----> pg-pool
    |
    +----> ChatService ---------> [DB CIRCUIT BREAKER] ----> ChatRepository -------> pg-pool
    |
    +----> MembershipService ---> [DB CIRCUIT BREAKER] ----> MembershipRepository -> pg-pool

AuthMiddleware
    |
    +----> JwtVerifier ---------> [JWKS CIRCUIT BREAKER] --> Cognito JWKS endpoint
```

The `CircuitBreakerRegistry` holds a single DB circuit breaker instance shared by all repositories (they share the same pg-pool and failure mode) and a separate JWKS circuit breaker.

### 6.2 Where Caches Live

| Cache | Component | Layer |
|---|---|---|
| JWKS public keys | JwtVerifier (via jose) | Authentication |
| Membership grant | RealtimePrincipal (socket context) | Authorization |
| Presence state | PresenceStore | Application (ephemeral) |
| Hocuspocus Y.Doc | HocuspocusServer (per-document) | Application (working copy) |
| User display name/avatar | PresenceState fields | Presentation (denormalized) |

### 6.3 Where Auth Checks Live

```
Layer 1 (Handshake):    AuthMiddleware -> JwtVerifier -> UsersStatusPort
Layer 2 (Room Join):    CollaborationApplication.joinWorkspace -> MembershipService.check
Layer 3 (Per-Event):    WorkspaceAuthorizationGuard (NestJS guard on every handler)
Layer 4 (Revocation):   RevocationSubject -> per-socket observer -> principal.role = REVOKED
```

### 6.4 Where Retry Logic Lives

| Operation | Retry Location | Strategy |
|---|---|---|
| DB queries (transient) | Repository layer (withRetry wrapper) | 2 attempts, 100ms/400ms backoff |
| DB connection acquire | pg-pool internal + retry wrapper | 3 attempts, 500ms fixed |
| CAS conflict | DocumentService (specialized CAS retry) | 3 attempts, immediate re-merge |
| JWKS fetch | JwtVerifier (circuit breaker half-open) | 2 attempts, 1s/4s backoff |
| Hocuspocus debounced persist | HocuspocusServer (onStoreDocument hook) | 3 attempts, 1s/4s/16s backoff |

### 6.5 Where Degradation Logic Lives

| Degradation Behavior | Decision Component | Enforcement Component |
|---|---|---|
| Reject new connections | DegradationController | CollaborationGateway (middleware check) |
| Disable write operations | DegradationController | CollaborationApplication (pre-check) |
| Throttle presence broadcast | DegradationController | PresenceStore (broadcast rate limiter) |
| Health check 503 | HealthController | HealthController (status determination) |

### 6.6 Where Observability Lives

| Signal | Producer | Transport | Consumer |
|---|---|---|---|
| Structured logs | All components (Pino) | stdout -> CloudWatch agent | CloudWatch Logs |
| Operation latency metrics | CollaborationApplication (measure wrapper) | AWS SDK PutMetricData | CloudWatch Metrics |
| Connection count | CollaborationGateway | Custom metric emission (periodic) | CloudWatch Metrics |
| Circuit breaker state | CircuitBreakerRegistry | CloudWatch metric on state change | CloudWatch Alarms |
| Event loop lag | HealthController (perf_hooks) | Custom metric emission (periodic) | CloudWatch Metrics/Alarms |
| Correlation ID | RealtimeContext (created per event) | Propagated through all log entries and error responses | CloudWatch Logs (searchable) |
