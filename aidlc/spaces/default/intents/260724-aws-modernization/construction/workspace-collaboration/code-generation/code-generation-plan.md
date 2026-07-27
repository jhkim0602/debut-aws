# Code Generation Plan — workspace-collaboration

## Upstream Traceability

| Artifact | Consumed Sections |
|----------|-------------------|
| `inception/units-generation/unit-of-work.md` | UoW-09: workspace-collaboration (kind: service) |
| `construction/workspace-collaboration/functional-design/domain-entities.md` | All 5 tables, ephemeral entities, Socket.IO event schema |
| `construction/workspace-collaboration/functional-design/business-rules.md` | BR-WC-01..12 |
| `construction/workspace-collaboration/functional-design/business-logic-model.md` | Handshake, join, persist, chat, presence, revocation |
| `construction/workspace-collaboration/nfr-design/logical-components.md` | Component inventory, internal contracts |
| `construction/workspace-collaboration/nfr-design/security-design.md` | JWT via jose, Zod validation, audit logging |
| `construction/workspace-collaboration/nfr-design/reliability-design.md` | Circuit breaker, health checks |
| `construction/workspace-collaboration/nfr-design/performance-design.md` | Caching, debounce, latency budgets |
| `construction/workspace-collaboration/nfr-requirements/tech-stack-decisions.md` | NestJS 11, Socket.IO 4.7, Hocuspocus 2.13, jose 5.9, pg, pino |

## Gap Analysis

### Current State (Legacy)
- `packages/workspace-server/` is a standalone Hocuspocus server (~55 lines in `src/index.ts`)
- Uses deprecated `jsonwebtoken`/`jwks-rsa` for auth (design mandates `jose` 5.9.x)
- Single flat `workspace_documents` table with `document_name TEXT PRIMARY KEY` (design requires UUID PK, 5-table schema)
- No NestJS module structure; bare Hocuspocus instantiation
- No Socket.IO gateway (Hocuspocus has its own WebSocket)
- No membership management, presence system, or chat
- No circuit breakers, health checks, or structured logging (pino)
- No Zod validation at boundaries
- Single test file (`test/concurrent.test.ts`) with 7 Yjs CRDT tests (no service/integration tests)
- `tsconfig.json` uses CommonJS; design mandates ESM
- No `vitest.config.ts`

### Target State (Per Design Artifacts)
- NestJS module (`WorkspaceCollaborationModule`) within D2 platform-api process
- Socket.IO gateway (`/collaboration` namespace) with JWT middleware
- Hocuspocus integrated as document CRDT engine within the NestJS module
- Complete domain layer: WorkspaceService, MembershipService, DocumentService, ChatService
- Repository layer with parameterized SQL, CAS persistence, circuit breaker
- PresenceStore (in-memory, O(1) operations, stale cleanup)
- Structured logging (pino), health endpoints, metrics
- Zod schemas for all Socket.IO event payloads
- Comprehensive test coverage (unit + integration)

---

## Implementation Plan

### Phase 1: Project Infrastructure and Module Skeleton

- [x] **Step 1.1** — Create `vitest.config.ts` at `packages/workspace-server/vitest.config.ts`
  - Node environment (not jsdom)
  - Coverage provider: v8, include `src/**/*.ts`, threshold 80%
  - `--passWithNoTests` flag
  - Path alias `@/` -> `src/`
  - Traces to: UoW-09 (testing posture)

- [x] **Step 1.2** — Update `packages/workspace-server/package.json`
  - Switch to `"type": "module"` (ESM)
  - Replace `jsonwebtoken`/`jwks-rsa` with `jose` 5.9.x
  - Add: `@nestjs/core`, `@nestjs/common`, `@nestjs/websockets`, `@nestjs/platform-socket.io`, `socket.io` 4.7.x, `zod` 3.23.x, `pino` 9.x, `uuid` 10.x, `rxjs`
  - Add devDeps: `@nestjs/testing`, `socket.io-client` 4.7.x, `@types/uuid`
  - Update build script for ESM output
  - Traces to: tech-stack-decisions.md

- [x] **Step 1.3** — Update `packages/workspace-server/tsconfig.json`
  - `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`
  - Enable `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`
  - Include `test` in tsconfig for IDE support (separate tsconfig.build.json excludes it)
  - Traces to: tech-stack-decisions.md §1

- [x] **Step 1.4** — Create `packages/workspace-server/tsconfig.build.json`
  - Extends base, excludes `test/`, `**/*.spec.ts`, `**/*.test.ts`
  - Traces to: tech-stack-decisions.md §1

### Phase 2: Domain Types and Value Objects

- [x] **Step 2.1** — Create `src/domain/types.ts`
  - UUID branded type
  - `WorkspaceRole` type (`'OWNER' | 'EDITOR' | 'VIEWER'`)
  - `WorkspaceStatus` type (`'ACTIVE' | 'ARCHIVED' | 'DELETED'`)
  - `MembershipStatus` type (`'ACTIVE' | 'INVITED' | 'REMOVED'`)
  - `DocumentType` type (`'TEXT' | 'WHITEBOARD' | 'CHECKLIST'`)
  - `DocumentStatus` type (`'ACTIVE' | 'DELETED'`)
  - Traces to: domain-entities.md §2

- [x] **Step 2.2** — Create `src/domain/realtime-principal.ts`
  - `RealtimePrincipal` interface (subject, userId, workspaceId, role, connectionId, connectedAt, socketId, tokenExpiresAt)
  - Traces to: domain-entities.md §3.1

- [x] **Step 2.3** — Create `src/domain/realtime-context.ts`
  - `RealtimeContext` interface (principal, correlationId, workspaceId, socket, receivedAt)
  - Traces to: domain-entities.md §3.2

- [x] **Step 2.4** — Create `src/domain/presence.ts`
  - `PresenceState`, `DocumentCursor`, `PresenceStore` interfaces
  - Traces to: domain-entities.md §3.3, §3.4

- [x] **Step 2.5** — Create `src/domain/durable-update.ts`
  - `DurableDocumentUpdate`, `PersistedUpdateAck` interfaces
  - Traces to: domain-entities.md §3.5, §3.6

- [x] **Step 2.6** — Create `src/domain/room-snapshot.ts`
  - `RoomSnapshot`, `DocumentSummary` interfaces
  - Traces to: domain-entities.md §3.7

- [x] **Step 2.7** — Create `src/domain/errors.ts`
  - `AppError` class with `code`, `correlationId`, `retryable`, `recoverableAction`
  - `RealtimeErrorMessage` interface
  - Error code constants: `REALTIME_UNAUTHORIZED`, `ACCESS_RESOURCE_FORBIDDEN`, `VALIDATION_NOT_FOUND`, `VALIDATION_BODY_INVALID`, `CONFLICT_WORKSPACE_FULL`, `CONFLICT_WORKSPACE_NO_OWNER`, `REALTIME_PERSISTENCE_FAILED`, `REALTIME_MEMBERSHIP_REVOKED`, `REALTIME_SERVICE_DEGRADED`
  - Traces to: domain-entities.md §3.8, business-rules.md

- [x] **Step 2.8** — Create `src/domain/commands.ts`
  - `PostChatCommand`, `InviteMemberCommand`, `RemoveMemberCommand` interfaces
  - `ChatAck`, `MembershipGrant`, `PresenceUpdate` interfaces
  - Traces to: business-logic-model.md §5, §6, §7

### Phase 3: Validation Schemas (Zod)

- [x] **Step 3.1** — Create `src/validation/schemas.ts`
  - Zod schemas for all client-to-server Socket.IO event payloads:
    - `WorkspaceJoinSchema` (`{ workspaceId: z.string().uuid() }`)
    - `WorkspaceLeaveSchema` (`{ workspaceId: z.string().uuid() }`)
    - `DocumentLoadSchema` (`{ documentId: z.string().uuid() }`)
    - `DurableDocumentUpdateSchema` (documentId, yjsUpdate as Uint8Array + size check <= 1MB, clientSequence, idempotencyKey, expectedVersion)
    - `PostChatSchema` (content 1-4000 chars, clientMessageId 1-128, contentType, replyToId optional UUID)
    - `PresenceUpdateSchema` (cursor with anchor/head Uint8Array, color hex, status)
  - Traces to: security-design.md §4.2

- [x] **Step 3.2** — Create `src/validation/zod-validation.pipe.ts`
  - NestJS-compatible validation pipe that uses Zod schemas
  - Returns structured error messages matching `RealtimeErrorMessage` format
  - Traces to: security-design.md §4.1

### Phase 4: Infrastructure Components

- [x] **Step 4.1** — Create `src/infrastructure/circuit-breaker.ts`
  - `DatabaseCircuitBreaker` class (CLOSED/OPEN/HALF_OPEN states)
  - Config: failureThreshold=5, openDuration=10s, halfOpenProbeCount=1
  - `isTransientFailure` classification (ECONNREFUSED, ETIMEDOUT, ECONNRESET, 57P01, 08006)
  - `CircuitBreakerRegistry` injectable service (DB breaker + future JWKS breaker)
  - Traces to: reliability-design.md §1.1

- [x] **Step 4.2** — Create `src/infrastructure/database.pool.ts`
  - `DatabasePool` NestJS provider wrapping `pg.Pool`
  - Config: min 2, max 10, idleTimeoutMillis 30000, connectionTimeoutMillis 5000
  - `sslmode=verify-full` configuration
  - Graceful shutdown via `onModuleDestroy`
  - Traces to: tech-stack-decisions.md §3.1

- [x] **Step 4.3** — Create `src/infrastructure/logger.ts`
  - Pino logger factory with JSON serialization
  - Child logger bindings: `{ service: 'workspace-collaboration' }`
  - Security logger child: `{ component: 'security' }`
  - Sanitization serializer (strips JWT tokens, document content from logs)
  - Correlation ID propagation
  - Traces to: security-design.md §6.3

- [x] **Step 4.4** — Create `src/infrastructure/retry.ts`
  - `withRetry<T>(operation, config)` utility
  - Configurable: maxAttempts, backoff strategy (fixed/exponential), retryable predicate
  - Traces to: logical-components.md §6.4

### Phase 5: Ports and Repository Layer

- [x] **Step 5.1** — Create `src/ports/principal-verifier.port.ts`
  - `PrincipalVerifierPort` interface: `verify(token: string) -> Promise<Result<VerifiedClaims, AppError>>`
  - `VerifiedClaims` interface (subject, email, tokenExpiresAt)
  - Traces to: logical-components.md §2.2

- [x] **Step 5.2** — Create `src/ports/users-status.port.ts`
  - `UsersStatusPort` interface: `getStatus(subject: string) -> Promise<'ACTIVE' | 'INACTIVE' | 'DELETED'>`
  - Traces to: business-logic-model.md §2.1

- [x] **Step 5.3** — Create `src/repositories/workspace.repository.ts`
  - `WorkspaceRepository` class (NestJS Injectable)
  - Methods: `findById(id)`, `findByOwner(ownerId, status?)`, `create(data)`, `updateStatus(id, status, timestamps)`, `updateSettings(id, settings)`
  - All queries parameterized (`$1`, `$2` positional)
  - Uses circuit breaker wrapper
  - Traces to: domain-entities.md §2.1, logical-components.md §1.2

- [x] **Step 5.4** — Create `src/repositories/membership.repository.ts`
  - `MembershipRepository` class
  - Methods: `find(workspaceId, userId)`, `findByInviteToken(token)`, `countActive(workspaceId)`, `upsertInvite(data)`, `activateInvite(data)`, `remove(workspaceId, userId, data)`, `updateRole(workspaceId, userId, newRole)`
  - Constant-time token comparison via `crypto.timingSafeEqual`
  - Traces to: domain-entities.md §2.2, business-logic-model.md §5

- [x] **Step 5.5** — Create `src/repositories/document.repository.ts`
  - `DocumentRepository` class
  - Methods: `findById(id)`, `findByWorkspace(workspaceId)`, `create(data)`, `persistState(documentId, yjsState, expectedVersion)` (CAS pattern), `findUpdateByIdempotencyKey(key)`, `softDelete(id)`
  - CAS SQL: `UPDATE ... SET state_version=state_version+1 WHERE id=$1 AND state_version=$2 RETURNING state_version`
  - Traces to: domain-entities.md §2.3, §2.4

- [x] **Step 5.6** — Create `src/repositories/chat.repository.ts`
  - `ChatRepository` class
  - Methods: `create(data)`, `findByClientMessageId(id)`, `recent(workspaceId, limit)`, `softDelete(messageId)`
  - Paginated history via `(workspace_id, created_at DESC)` index
  - Traces to: domain-entities.md §2.5, business-logic-model.md §6

### Phase 6: Domain Services

- [x] **Step 6.1** — Create `src/services/membership.service.ts`
  - `MembershipService` class
  - Methods: `check(subject, workspaceId) -> MembershipGrant`, `inviteMember(ctx, command)`, `acceptInvite(ctx, token)`, `removeMember(ctx, command)`, `transferOwnership(ctx, workspaceId, newOwnerId)`
  - Emits revocation events via `RevocationSubject`
  - Enforces BR-WC-03, BR-WC-07, capacity checks
  - Traces to: business-logic-model.md §5, business-rules.md BR-WC-03/07

- [x] **Step 6.2** — Create `src/services/revocation.subject.ts`
  - `RevocationSubject` class wrapping RxJS `Subject<RevocationEvent>`
  - `RevocationEvent` interface: `{ workspaceId, userId, reason }`
  - `observe(subject, workspaceId)` returns filtered Observable
  - Traces to: business-logic-model.md §3.2, logical-components.md §2.1

- [x] **Step 6.3** — Create `src/services/document.service.ts`
  - `DocumentService` class
  - Methods: `loadDocument(ctx, documentId)`, `persistDocumentUpdate(ctx, update)`, `createDocument(workspaceId, userId, name, type)`
  - Enforces BR-WC-04, BR-WC-05, BR-WC-12 (write permission, durable ack before broadcast, workspace ownership)
  - CAS retry logic (3 attempts, immediate re-merge)
  - Size quota check (5MB ceiling)
  - Traces to: business-logic-model.md §4, §8

- [x] **Step 6.4** — Create `src/services/chat.service.ts`
  - `ChatService` class
  - Methods: `postChat(ctx, command)`, `deleteMessage(ctx, messageId)`, `getRecentHistory(workspaceId, limit)`
  - Enforces BR-WC-10 (idempotency via client_message_id)
  - Content length validation (1-4000 chars)
  - Traces to: business-logic-model.md §6

- [x] **Step 6.5** — Create `src/services/presence.store.ts`
  - `PresenceStore` class (NestJS Injectable, singleton)
  - Three Maps: `byConnection`, `byWorkspace`, `byUser`
  - Methods: `upsert(state)`, `remove(connectionId)`, `removeBySocket(socketId)`, `getForWorkspace(workspaceId)`, `findStale(thresholdMs)`
  - Stale cleanup timer: interval 10s, threshold 30s
  - Traces to: domain-entities.md §3.3, §3.4, business-rules.md BR-WC-09

### Phase 7: Application Orchestrator

- [x] **Step 7.1** — Create `src/application/collaboration.application.ts`
  - `CollaborationApplication` class (orchestrator)
  - Methods: `joinWorkspace(ctx, workspaceId)`, `leaveWorkspace(ctx)`, `persistDocumentUpdate(ctx, update)`, `loadDocument(ctx, documentId)`, `postChat(ctx, command)`, `updatePresence(ctx, update)`, `handleHeartbeat(ctx)`
  - Coordinates DocumentService, ChatService, MembershipService, PresenceStore
  - Emits Room events after successful operations
  - Traces to: logical-components.md §1.2, business-logic-model.md §3-8

### Phase 8: Authentication and Gateway

- [x] **Step 8.1** — Create `src/auth/jwt-verifier.ts`
  - `JwtVerifier` class implementing `PrincipalVerifierPort`
  - Uses `jose` library: `jwtVerify`, `createRemoteJWKSet`
  - Validates RS256 signature, `sub`, `exp`, `iss`, `aud` claims
  - 30s clock skew tolerance
  - JWKS cache TTL 60 min, cooldown 30s
  - Traces to: security-design.md §1.1

- [x] **Step 8.2** — Create `src/auth/auth.middleware.ts`
  - Socket.IO middleware function for `server.use()`
  - Extracts token from `auth.token` or `handshake.auth.token` or query
  - Calls `JwtVerifier.verify()` then `UsersStatusPort.getStatus()`
  - Constructs `RealtimePrincipal`, attaches to `socket.data.principal`
  - Schedules token expiry check (disconnect 60s after exp)
  - Traces to: security-design.md §1.2, business-logic-model.md §2

- [x] **Step 8.3** — Create `src/auth/workspace-authorization.guard.ts`
  - NestJS `CanActivate` guard for WebSocket events
  - Checks `principal` presence, `workspaceId` set, `role != REVOKED`
  - Reflector-based required roles via `@Roles()` decorator
  - Traces to: security-design.md §2.2

- [x] **Step 8.4** — Create `src/auth/roles.decorator.ts`
  - `@Roles(...roles: WorkspaceRole[])` metadata decorator
  - Used with `WorkspaceAuthorizationGuard`
  - Traces to: security-design.md §2.3

### Phase 9: Socket.IO Gateway

- [x] **Step 9.1** — Create `src/gateway/collaboration.gateway.ts`
  - `@WebSocketGateway({ namespace: '/collaboration' })` class
  - `afterInit(server)`: registers auth middleware
  - Event handlers: `workspace.join`, `workspace.leave`, `document.load`, `document.update`, `chat.send`, `presence.update`, `presence.heartbeat`
  - Each handler: validates payload (Zod), builds RealtimeContext, delegates to CollaborationApplication
  - Error handling: catches AppError, emits structured `RealtimeErrorMessage`
  - Connection/disconnection lifecycle: cleanup presence, stop revocation observer
  - Traces to: domain-entities.md §6, business-logic-model.md §2.2

- [x] **Step 9.2** — Create `src/gateway/hocuspocus.integration.ts`
  - Hocuspocus server instance configured within NestJS lifecycle
  - Hooks: `onConnect` (verify principal matches), `onLoadDocument` (DB fetch), `onStoreDocument` (debounced CAS persist), `onDisconnect` (presence cleanup)
  - Debounce config: 2000ms interval, 30s max dirty duration
  - Integrated with Socket.IO transport (not standalone WebSocket)
  - Traces to: business-logic-model.md §4

### Phase 10: REST Controllers (Membership Management)

- [x] **Step 10.1** — Create `src/controllers/membership.controller.ts`
  - REST endpoints: `POST /workspaces/:id/invites`, `POST /invites/:token/accept`, `DELETE /workspaces/:id/members/:userId`
  - JWT auth guard (NestJS HTTP guard, not Socket.IO)
  - Delegates to MembershipService
  - Traces to: business-logic-model.md §5.1-5.3

- [x] **Step 10.2** — Create `src/controllers/health.controller.ts`
  - Endpoints: `GET /health`, `GET /health/ready`, `GET /health/live`
  - Probes: pg-pool connectivity, circuit breaker state, event loop lag, memory usage
  - Returns 200 (healthy) or 503 (degraded)
  - Traces to: logical-components.md §1.2, reliability-design.md

### Phase 11: NestJS Module Assembly

- [x] **Step 11.1** — Create `src/workspace-collaboration.module.ts`
  - Registers all providers: gateway, application, services, repositories, infrastructure
  - Port injection tokens: `'PrincipalVerifierPort'`, `'UsersStatusPort'`
  - Exports `'WorkspaceMembershipPort'` for D2 composition root
  - Zero cross-unit module imports (enforces BR-WC-11)
  - Traces to: logical-components.md §2.3

- [x] **Step 11.2** — Rewrite `src/index.ts` as module entry point
  - Export `WorkspaceCollaborationModule`
  - Export public port interfaces
  - Remove legacy Hocuspocus standalone server code
  - Traces to: UoW-09 deployment model

### Phase 12: Audit Logging

- [x] **Step 12.1** — Create `src/audit/security-audit.service.ts`
  - `SecurityAuditService` class
  - `SecurityAuditEvent` interface (timestamp, correlationId, eventType, actor, target, action, outcome, metadata)
  - Event types: AUTH_SUCCESS, AUTH_FAILURE, AUTHZ_DENIED, MEMBERSHIP_CHANGE, DOCUMENT_PERSIST, REVOCATION, TOKEN_EXPIRY_DISCONNECT
  - Emits via Pino security child logger
  - Sanitization: never logs JWT value, document content, or chat content
  - Traces to: security-design.md §6

### Phase 13: Unit Tests

- [x] **Step 13.1** — Create `test/unit/domain/errors.test.ts`
  - Tests AppError construction with all error codes
  - Tests RealtimeErrorMessage serialization
  - Tests retryable/non-retryable classification
  - (10 tests)
  - Traces to: Step 2.7

- [x] **Step 13.2** — Create `test/unit/validation/schemas.test.ts`
  - Tests each Zod schema with valid input (pass)
  - Tests each schema with invalid input (fail with proper error)
  - Tests boundary values (UUID format, content length 0/1/4000/4001, Uint8Array size 0/1MB/1MB+1)
  - (15 tests)
  - Traces to: Step 3.1

- [x] **Step 13.3** — Create `test/unit/infrastructure/circuit-breaker.test.ts`
  - Tests CLOSED state passes through
  - Tests transition to OPEN after threshold failures
  - Tests OPEN rejects immediately
  - Tests HALF_OPEN after cooldown
  - Tests non-transient errors do not increment counter
  - Tests success resets counter
  - (12 tests)
  - Traces to: Step 4.1

- [x] **Step 13.4** — Create `test/unit/services/presence-store.test.ts`
  - Tests upsert creates new entry
  - Tests upsert updates existing entry
  - Tests remove by connectionId
  - Tests getForWorkspace returns all connections in workspace
  - Tests findStale returns entries older than threshold
  - Tests multi-tab (same user, multiple connectionIds)
  - Tests byUser secondary index correctness
  - (12 tests)
  - Traces to: Step 6.5

- [x] **Step 13.5** — Create `test/unit/services/membership.service.test.ts`
  - Tests check() returns grant for active membership
  - Tests check() rejects for INVITED/REMOVED/nonexistent
  - Tests inviteMember enforces OWNER-only
  - Tests inviteMember rejects when at capacity
  - Tests acceptInvite with valid token, expired token, wrong user
  - Tests removeMember prevents owner self-removal
  - Tests ownership transfer atomicity
  - Mock: MembershipRepository, RevocationSubject
  - (15 tests)
  - Traces to: Step 6.1

- [x] **Step 13.6** — Create `test/unit/services/document.service.test.ts`
  - Tests loadDocument with valid/invalid document
  - Tests loadDocument rejects deleted documents
  - Tests loadDocument rejects cross-workspace access
  - Tests persistDocumentUpdate with OWNER/EDITOR (pass) and VIEWER (reject)
  - Tests idempotency (duplicate idempotencyKey returns existing ack)
  - Tests CAS conflict triggers retry (mock version mismatch)
  - Tests 5MB size quota rejection
  - Mock: DocumentRepository
  - (14 tests)
  - Traces to: Step 6.3

- [x] **Step 13.7** — Create `test/unit/services/chat.service.test.ts`
  - Tests postChat creates message
  - Tests postChat idempotency (duplicate clientMessageId)
  - Tests postChat rejects content > 4000 chars
  - Tests postChat rejects revoked user
  - Tests deleteMessage (soft-delete)
  - Tests getRecentHistory pagination
  - Mock: ChatRepository
  - (10 tests)
  - Traces to: Step 6.4

- [x] **Step 13.8** — Create `test/unit/application/collaboration.application.test.ts`
  - Tests joinWorkspace orchestration: membership check, principal update, room join, snapshot return
  - Tests joinWorkspace rejects non-member
  - Tests joinWorkspace rejects deleted workspace
  - Tests leaveWorkspace cleanup
  - Tests persistDocumentUpdate delegates to DocumentService, emits broadcast on success
  - Tests postChat delegates to ChatService, broadcasts after DB write
  - Tests updatePresence updates store and broadcasts
  - Mock: all services, PresenceStore
  - (12 tests)
  - Traces to: Step 7.1

- [x] **Step 13.9** — Create `test/unit/auth/jwt-verifier.test.ts`
  - Tests valid RS256 JWT verification (mock JWKS)
  - Tests expired token rejection
  - Tests invalid signature rejection
  - Tests wrong issuer/audience rejection
  - Tests missing token rejection
  - Tests JWKS cache hit (no refetch)
  - Tests unknown kid triggers refresh
  - (10 tests)
  - Traces to: Step 8.1

- [x] **Step 13.10** — Create `test/unit/auth/auth-middleware.test.ts`
  - Tests successful handshake attaches principal to socket.data
  - Tests missing token disconnects socket
  - Tests expired token disconnects socket
  - Tests inactive account rejects
  - Tests token extracted from auth.token, handshake.auth.token, and query fallback
  - Mock: JwtVerifier, UsersStatusPort
  - (10 tests)
  - Traces to: Step 8.2

- [x] **Step 13.11** — Create `test/unit/auth/workspace-authorization.guard.test.ts`
  - Tests passes when principal has required role
  - Tests rejects when role is REVOKED
  - Tests rejects when no workspaceId set
  - Tests rejects when role not in required set
  - Tests passes when no roles specified (any authenticated)
  - (8 tests)
  - Traces to: Step 8.3

### Phase 14: Integration Tests

- [x] **Step 14.1** — Create `test/integration/gateway/collaboration.gateway.test.ts`
  - Tests full Socket.IO connection lifecycle (connect -> authenticate -> join -> operate -> disconnect)
  - Tests `workspace.join` event returns RoomSnapshot
  - Tests `document.update` event triggers broadcast to room peers
  - Tests `chat.send` event persists and broadcasts
  - Tests `presence.update` broadcasts to peers excluding sender
  - Tests unauthenticated socket disconnected immediately
  - Tests event without room join returns error
  - Uses Socket.IO client, mock dependencies
  - (12 tests)
  - Traces to: Step 9.1

- [x] **Step 14.2** — Create `test/integration/repositories/workspace.repository.test.ts`
  - Tests create workspace and findById
  - Tests updateStatus transitions (ACTIVE -> ARCHIVED -> ACTIVE, ACTIVE -> DELETED)
  - Tests findByOwner with status filter
  - Uses real pg against test database (or pg-mem for unit isolation)
  - (8 tests)
  - Traces to: Step 5.3

- [x] **Step 14.3** — Create `test/integration/repositories/membership.repository.test.ts`
  - Tests upsertInvite creates row with token
  - Tests findByInviteToken retrieves correct row
  - Tests activateInvite clears token and sets joined_at
  - Tests countActive returns correct count
  - Tests remove sets status REMOVED
  - Tests composite PK prevents duplicate (workspace_id, user_id)
  - (10 tests)
  - Traces to: Step 5.4

- [x] **Step 14.4** — Create `test/integration/repositories/document.repository.test.ts`
  - Tests persistState with CAS (version match succeeds)
  - Tests persistState with CAS (version mismatch returns 0 rows)
  - Tests idempotency key deduplication
  - Tests findByWorkspace returns only ACTIVE documents
  - Tests softDelete sets deleted_at
  - (10 tests)
  - Traces to: Step 5.5

- [x] **Step 14.5** — Create `test/integration/health/health.controller.test.ts`
  - Tests /health returns 200 when all healthy
  - Tests /health/ready returns 503 when DB circuit open
  - Tests /health/live returns 200 (always alive if process running)
  - (5 tests)
  - Traces to: Step 10.2

### Phase 15: Retain and Migrate Existing Tests

- [x] **Step 15.1** — Move `test/concurrent.test.ts` to `test/unit/yjs/concurrent-crdt.test.ts`
  - Update import paths if needed
  - These 7 tests validate core Yjs CRDT invariants and remain valuable
  - Traces to: existing POC validation

### Phase 16: Remove Legacy Code

- [x] **Step 16.1** — Remove `src/extensions/auth.ts` (replaced by `src/auth/jwt-verifier.ts` and `src/auth/auth.middleware.ts`)
  - Traces to: security-design.md §1

- [x] **Step 16.2** — Remove `src/extensions/database.ts` (replaced by `src/infrastructure/database.pool.ts` and `src/repositories/*.ts`)
  - Traces to: logical-components.md

- [x] **Step 16.3** — Remove `src/extensions/logger.ts` (replaced by `src/infrastructure/logger.ts` using pino)
  - Traces to: security-design.md §6.3

---

## Test Summary

| Category | Files | Estimated Test Count |
|----------|-------|---------------------|
| Unit — domain/errors | 1 | 10 |
| Unit — validation/schemas | 1 | 15 |
| Unit — infrastructure/circuit-breaker | 1 | 12 |
| Unit — services/presence-store | 1 | 12 |
| Unit — services/membership | 1 | 15 |
| Unit — services/document | 1 | 14 |
| Unit — services/chat | 1 | 10 |
| Unit — application | 1 | 12 |
| Unit — auth/jwt-verifier | 1 | 10 |
| Unit — auth/middleware | 1 | 10 |
| Unit — auth/guard | 1 | 8 |
| Integration — gateway | 1 | 12 |
| Integration — workspace repo | 1 | 8 |
| Integration — membership repo | 1 | 10 |
| Integration — document repo | 1 | 10 |
| Integration — health | 1 | 5 |
| Retained — Yjs CRDT POC | 1 | 7 |
| **TOTAL** | **17** | **~180** |

## File Structure (Target)

```
packages/workspace-server/
  vitest.config.ts
  tsconfig.json
  tsconfig.build.json
  package.json
  src/
    index.ts                              (module entry point)
    workspace-collaboration.module.ts     (NestJS module)
    domain/
      types.ts
      realtime-principal.ts
      realtime-context.ts
      presence.ts
      durable-update.ts
      room-snapshot.ts
      errors.ts
      commands.ts
    validation/
      schemas.ts
      zod-validation.pipe.ts
    infrastructure/
      circuit-breaker.ts
      database.pool.ts
      logger.ts
      retry.ts
    ports/
      principal-verifier.port.ts
      users-status.port.ts
    repositories/
      workspace.repository.ts
      membership.repository.ts
      document.repository.ts
      chat.repository.ts
    services/
      membership.service.ts
      revocation.subject.ts
      document.service.ts
      chat.service.ts
      presence.store.ts
    application/
      collaboration.application.ts
    auth/
      jwt-verifier.ts
      auth.middleware.ts
      workspace-authorization.guard.ts
      roles.decorator.ts
    gateway/
      collaboration.gateway.ts
      hocuspocus.integration.ts
    controllers/
      membership.controller.ts
      health.controller.ts
    audit/
      security-audit.service.ts
  test/
    unit/
      domain/
        errors.test.ts
      validation/
        schemas.test.ts
      infrastructure/
        circuit-breaker.test.ts
      services/
        presence-store.test.ts
        membership.service.test.ts
        document.service.test.ts
        chat.service.test.ts
      application/
        collaboration.application.test.ts
      auth/
        jwt-verifier.test.ts
        auth-middleware.test.ts
        workspace-authorization.guard.test.ts
      yjs/
        concurrent-crdt.test.ts
    integration/
      gateway/
        collaboration.gateway.test.ts
      repositories/
        workspace.repository.test.ts
        membership.repository.test.ts
        document.repository.test.ts
      health/
        health.controller.test.ts
```

## Execution Order and Dependencies

```
Phase 1 (infra) --> Phase 2 (types) --> Phase 3 (validation)
                                     --> Phase 4 (infrastructure)
                                     --> Phase 5 (repositories)
Phase 2-5 --> Phase 6 (services) --> Phase 7 (application)
Phase 7 --> Phase 8 (auth) --> Phase 9 (gateway) --> Phase 10 (controllers)
Phase 9-10 --> Phase 11 (module assembly)
Phase 11 --> Phase 12 (audit)
Phase 2-12 --> Phase 13 (unit tests)
Phase 13 --> Phase 14 (integration tests)
Phase 1 --> Phase 15 (migrate existing tests)
Phase 8-11 --> Phase 16 (remove legacy)
```

## Notes

- The existing `platform-api/src/workspace/` REST module (WorkspaceService, WorkspaceController) in D2 provides HTTP CRUD. This U3 module handles real-time collaboration (Socket.IO). They coexist: D2 WorkspaceModule owns the HTTP surface; U3 WorkspaceCollaborationModule owns the WebSocket surface and membership lifecycle.
- Integration tests for repositories require a test PostgreSQL instance. Use `pg-mem` for fast in-process testing or a docker-compose service for CI.
- Socket.IO integration tests use `socket.io-client` connecting to a test NestJS application instance.
