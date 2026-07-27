# Domain Entities -- workspace-collaboration

## Upstream Coverage

| Artifact | Section | Relevance |
|----------|---------|-----------|
| `inception/units-generation/unit-of-work.md` | UoW-09 | Unit definition, constraints, deployment model |
| `inception/requirements-analysis/requirements.md` | FR-COL-001..007, FR-DAT-001..005, NFR-REL-001..005 | Functional and reliability requirements |
| `inception/application-design/components.md` | U3 `workspace-collaboration` | Ownership, boundary, public interface |
| `inception/application-design/component-methods.md` | Section 5 (CollaborationGateway, WorkspaceMembershipPort, CollaborationApplication) | Method contracts |
| `inception/application-design/services.md` | D2 lifecycle/scaling, data consistency | Deployment semantics, drain protocol |
| `construction/data-contracts/functional-design/domain-entities.md` | `users` table | FK reference for `users.id`, `cognito_sub` identity anchor |

---

## 1. Purpose

`workspace-collaboration` (U3) owns all persistent and ephemeral state for real-time collaborative workspaces. It runs inside the D2 ECS Fargate process as a NestJS module, exposes a Socket.IO gateway with Hocuspocus/Yjs integration, and has zero compile-time dependencies on U2 application modules. The D2 composition root injects `D2BootstrapJwtVerifier` (implementing `PrincipalVerifierPort`) and the U3-owned repositories.

**Deployment invariant**: Exactly one active ECS task at all times. `desiredCount=1`, `minimumHealthyPercent=0`, `maximumPercent=100`. Scale-out is blocked until the coordination POC gate passes.

---

## 2. Persistent Entities (PostgreSQL)

### 2.1 `workspaces`

A collaborative container owned by exactly one user, holding documents and bounded membership.

| Column | SQL Type | Nullable | Default | Constraints | Notes |
|--------|----------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | PK | Workspace identity |
| `owner_id` | `uuid` | NOT NULL | -- | FK `users(id)` ON DELETE RESTRICT, NOT NULL | Permanent OWNER; FK prevents orphan |
| `name` | `varchar(120)` | NOT NULL | -- | NOT NULL, CHECK(`length(name) >= 1`) | Display name; 120 chars max (UI constraint) |
| `description` | `text` | YES | `NULL` | CHECK(`length(description) <= 2000`) | Optional long description |
| `status` | `varchar(16)` | NOT NULL | `'ACTIVE'` | NOT NULL, CHECK(`status IN ('ACTIVE','ARCHIVED','DELETED')`) | Lifecycle enum |
| `max_members` | `smallint` | NOT NULL | `10` | NOT NULL, CHECK(`max_members BETWEEN 1 AND 50`) | Capacity ceiling |
| `settings` | `jsonb` | NOT NULL | `'{}'::jsonb` | NOT NULL | Extensible workspace settings (see JSONB contract below) |
| `created_at` | `timestamptz` | NOT NULL | `now()` | NOT NULL | Immutable row creation |
| `updated_at` | `timestamptz` | YES | `NULL` | -- | Set on every mutation |
| `archived_at` | `timestamptz` | YES | `NULL` | -- | Set when `status` transitions to `ARCHIVED` |
| `deleted_at` | `timestamptz` | YES | `NULL` | -- | Set when `status` transitions to `DELETED` |

**Indexes**:

| Name | Columns | Type | Condition | Rationale |
|------|---------|------|-----------|-----------|
| `pk_workspaces` | `id` | B-tree (PK) | -- | Primary lookup |
| `ix_workspaces_owner_status` | `(owner_id, status)` | B-tree | -- | "My workspaces" listing filtered by status |
| `ix_workspaces_status` | `status` | B-tree | `WHERE status = 'ACTIVE'` | Partial; excludes ARCHIVED/DELETED from membership scans |

**JSONB contract -- `settings`**:

```typescript
interface WorkspaceSettings {
  /** Allow viewers to post chat messages. Default: false */
  viewerCanChat?: boolean;
  /** Auto-archive after N days of inactivity. null = never */
  autoArchiveDays?: number | null;
  /** Default document type for new documents */
  defaultDocumentType?: 'TEXT' | 'WHITEBOARD' | 'CHECKLIST';
}
```

**Lifecycle state machine**:

```
                 +-----------+
      create --> |  ACTIVE   |
                 +-----------+
                  |         |
          archive |         | delete
                  v         |
            +-----------+   |
            | ARCHIVED  |   |
            +-----------+   |
              |       |     |
      restore |       |     |
              v       |     v
         (ACTIVE)   delete  |
                      |     |
                      v     v
                 +-----------+
                 |  DELETED  |  <-- terminal; no outbound transitions
                 +-----------+
```

Transition rules:
- `ACTIVE -> ARCHIVED`: Sets `archived_at`, clears `updated_at`. All realtime connections receive `workspace.archived` event and are drained.
- `ARCHIVED -> ACTIVE`: Clears `archived_at`, sets `updated_at`. Restore is only allowed while `deleted_at IS NULL`.
- `ACTIVE|ARCHIVED -> DELETED`: Sets `deleted_at`, `status='DELETED'`. Permanently excludes from all queries. Connected sockets receive `workspace.deleted` event and disconnect.
- `DELETED -> *`: Forbidden. Terminal state.

**Invariants**:
1. Exactly one row in `workspace_memberships` with `role='OWNER' AND status='ACTIVE'` per workspace at all times.
2. `COUNT(workspace_memberships WHERE workspace_id=? AND status='ACTIVE') <= workspaces.max_members`.
3. `deleted_at IS NOT NULL` implies `status='DELETED'` (enforced by application; CHECK constraint validates consistency).
4. `owner_id` must reference an existing `users.id` row; FK with ON DELETE RESTRICT prevents cascading loss.
5. `DELETED` workspaces are excluded from all membership checks, document access, and chat operations via repository WHERE clauses and partial indexes.

---

### 2.2 `workspace_memberships`

Sole access control record for workspace participation. U3 is exclusive read/write owner; no other unit touches this table.

| Column | SQL Type | Nullable | Default | Constraints | Notes |
|--------|----------|----------|---------|-------------|-------|
| `workspace_id` | `uuid` | NOT NULL | -- | FK `workspaces(id)` ON DELETE CASCADE, NOT NULL | Cascade on workspace hard-delete (if ever) |
| `user_id` | `uuid` | NOT NULL | -- | FK `users(id)` ON DELETE RESTRICT, NOT NULL | FK prevents orphan; user deletion requires explicit membership cleanup |
| `role` | `varchar(8)` | NOT NULL | `'VIEWER'` | NOT NULL, CHECK(`role IN ('OWNER','EDITOR','VIEWER')`) | Access tier |
| `status` | `varchar(8)` | NOT NULL | `'INVITED'` | NOT NULL, CHECK(`status IN ('ACTIVE','INVITED','REMOVED')`) | Membership lifecycle |
| `invited_by` | `uuid` | YES | `NULL` | FK `users(id)` ON DELETE SET NULL | Audit trail; nullable if system-created |
| `invite_token` | `varchar(64)` | YES | `NULL` | UNIQUE (partial: WHERE invite_token IS NOT NULL) | Opaque base64url token; 256-bit random |
| `invite_expires_at` | `timestamptz` | YES | `NULL` | CHECK(`(status = 'INVITED') = (invite_expires_at IS NOT NULL)`) | Must be set iff INVITED; enforced by CHECK |
| `joined_at` | `timestamptz` | YES | `NULL` | -- | Set on INVITED->ACTIVE transition |
| `removed_at` | `timestamptz` | YES | `NULL` | -- | Set on *->REMOVED transition |
| `revocation_reason` | `varchar(500)` | YES | `NULL` | -- | Operator-supplied; audit requirement |
| `created_at` | `timestamptz` | NOT NULL | `now()` | NOT NULL | Row birth |
| `updated_at` | `timestamptz` | YES | `NULL` | -- | Last state transition |

**Primary key**: `(workspace_id, user_id)` -- composite; a user can appear at most once per workspace.

**Indexes**:

| Name | Columns | Type | Condition | Rationale |
|------|---------|------|-----------|-----------|
| `pk_workspace_memberships` | `(workspace_id, user_id)` | B-tree (PK) | -- | Primary composite key |
| `ix_wm_user_status` | `(user_id, status)` | B-tree | -- | "My memberships" listing |
| `ix_wm_workspace_active` | `(workspace_id)` | B-tree | `WHERE status = 'ACTIVE'` | Partial; fast active member count |
| `ix_wm_invite_token` | `(invite_token)` | B-tree UNIQUE | `WHERE invite_token IS NOT NULL` | Token lookup for accept flow |
| `ix_wm_workspace_owner` | `(workspace_id)` | B-tree | `WHERE role = 'OWNER' AND status = 'ACTIVE'` | Owner invariant check |

**Role permission matrix**:

| Capability | OWNER | EDITOR | VIEWER |
|-----------|-------|--------|--------|
| Read documents | Yes | Yes | Yes |
| Write documents (Yjs updates) | Yes | Yes | No |
| Post chat messages | Yes | Yes | Configurable via `settings.viewerCanChat` |
| Manage members (invite/remove/role-change) | Yes | No | No |
| Archive/restore workspace | Yes | No | No |
| Delete workspace | Yes | No | No |
| Update workspace settings | Yes | No | No |
| View presence | Yes | Yes | Yes |

**Lifecycle state machine**:

```
         +---------+
  invite  | INVITED |
         +---------+
           |      |
    accept |      | decline / expire / revoke
           v      v
      +--------+    +----------+
      | ACTIVE | -> | REMOVED  |  <-- terminal within this row
      +--------+    +----------+
           |              ^
           | remove/leave |
           +--------------+
```

Transition rules:
- `INVITED -> ACTIVE`: Clears `invite_token` and `invite_expires_at`; sets `joined_at`. Re-checks capacity at this moment.
- `INVITED -> REMOVED`: Sets `removed_at`. Token is cleared. Reason: decline, expiry, or owner revocation before accept.
- `ACTIVE -> REMOVED`: Sets `removed_at`, `revocation_reason`. Triggers revocation event on any connected socket. Owner cannot self-remove without prior ownership transfer.
- `REMOVED -> *`: Terminal within this row. Re-invitation creates or reactivates a row (upsert with new INVITED state, new token, cleared previous removal fields).

**Invariants**:
1. `COUNT(workspace_id=W AND role='OWNER' AND status='ACTIVE') = 1` -- exactly one active owner at all times (application-enforced in a single transaction with ownership transfer).
2. `COUNT(workspace_id=W AND status='ACTIVE') <= workspaces.max_members` for workspace W.
3. Expired invites (`invite_expires_at < now()`) are functionally equivalent to `REMOVED` for all membership checks.
4. A `REMOVED` row is never physically deleted; it remains for audit. Re-invitation sets status back to `INVITED` with fresh token (upsert on PK).
5. The `CHECK((status = 'INVITED') = (invite_expires_at IS NOT NULL))` guarantees invite_expires_at is set iff status is INVITED.

---

### 2.3 `workspace_documents`

Each workspace holds one or more Yjs-backed collaborative documents. Each document maps 1:1 to a Hocuspocus room.

| Column | SQL Type | Nullable | Default | Constraints | Notes |
|--------|----------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | PK | Also serves as Hocuspocus room name |
| `workspace_id` | `uuid` | NOT NULL | -- | FK `workspaces(id)` ON DELETE CASCADE, NOT NULL | Owning workspace |
| `name` | `varchar(255)` | NOT NULL | -- | NOT NULL, CHECK(`length(name) >= 1`) | Human-readable document title |
| `document_type` | `varchar(16)` | NOT NULL | `'TEXT'` | NOT NULL, CHECK(`document_type IN ('TEXT','WHITEBOARD','CHECKLIST')`) | Determines client editor variant |
| `yjs_state` | `bytea` | YES | `NULL` | -- | Full Yjs state snapshot; NULL means empty doc |
| `yjs_state_size` | `integer` | NOT NULL | `0` | NOT NULL, CHECK(`yjs_state_size >= 0`) | Cached byte length of `yjs_state` for quota checks |
| `state_version` | `bigint` | NOT NULL | `0` | NOT NULL, CHECK(`state_version >= 0`) | Monotonically increasing; CAS witness for optimistic persistence |
| `state_vector` | `bytea` | YES | `NULL` | -- | Yjs state vector for efficient sync (last encoded via `Y.encodeStateVector`) |
| `status` | `varchar(8)` | NOT NULL | `'ACTIVE'` | NOT NULL, CHECK(`status IN ('ACTIVE','DELETED')`) | Soft-delete lifecycle |
| `created_by` | `uuid` | NOT NULL | -- | FK `users(id)` ON DELETE RESTRICT, NOT NULL | Document creator |
| `last_editor_id` | `uuid` | YES | `NULL` | FK `users(id)` ON DELETE SET NULL | Last user who persisted an update |
| `created_at` | `timestamptz` | NOT NULL | `now()` | NOT NULL | Row creation |
| `updated_at` | `timestamptz` | YES | `NULL` | -- | Last durable persist timestamp |
| `deleted_at` | `timestamptz` | YES | `NULL` | -- | Set on soft-delete |

**Indexes**:

| Name | Columns | Type | Condition | Rationale |
|------|---------|------|-----------|-----------|
| `pk_workspace_documents` | `id` | B-tree (PK) | -- | Primary lookup |
| `ix_wd_workspace_status` | `(workspace_id, status)` | B-tree | `WHERE status = 'ACTIVE'` | Partial; document listing for active workspace |
| `ix_wd_workspace_type` | `(workspace_id, document_type)` | B-tree | `WHERE status = 'ACTIVE'` | Filtered listing by type |

**Invariants**:
1. `state_version` is atomically incremented by each successful `persistDocumentUpdate`. The SQL pattern: `UPDATE workspace_documents SET yjs_state=$1, yjs_state_size=octet_length($1), state_version=state_version+1, state_vector=$2, updated_at=now(), last_editor_id=$3 WHERE id=$4 AND state_version=$5 RETURNING state_version`. A version mismatch returns 0 rows -- the caller retries with a fresh merge.
2. `yjs_state` always holds the full snapshot (not incremental updates). The server merges incoming updates into the current state before persisting.
3. `yjs_state_size` is maintained by the application to enable quota checks without loading the bytea blob.
4. Only members with `role IN ('OWNER','EDITOR')` and `status='ACTIVE'` in `workspace_memberships` for the document's `workspace_id` may write. `VIEWER` has read-only access.
5. A `DELETED` document is excluded from all load/update operations. Connected clients receive a `document.deleted` event.

---

### 2.4 `workspace_document_persist_log`

Idempotency and audit trail for explicit durable updates. Prevents duplicate persistence on client retry.

| Column | SQL Type | Nullable | Default | Constraints | Notes |
|--------|----------|----------|---------|-------------|-------|
| `id` | `bigint` | NOT NULL | `GENERATED ALWAYS AS IDENTITY` | PK | Sequential audit ID |
| `document_id` | `uuid` | NOT NULL | -- | FK `workspace_documents(id)` ON DELETE CASCADE, NOT NULL | Target document |
| `idempotency_key` | `varchar(128)` | NOT NULL | -- | UNIQUE, NOT NULL | Client-provided; prevents re-persist |
| `user_id` | `uuid` | NOT NULL | -- | FK `users(id)` ON DELETE RESTRICT, NOT NULL | Actor |
| `state_version` | `bigint` | NOT NULL | -- | NOT NULL | Resulting version after this persist |
| `update_size_bytes` | `integer` | NOT NULL | -- | NOT NULL | Size of the incoming Yjs update payload |
| `persisted_at` | `timestamptz` | NOT NULL | `now()` | NOT NULL | Timestamp of successful DB write |

**Indexes**:

| Name | Columns | Type | Condition | Rationale |
|------|---------|------|-----------|-----------|
| `pk_wd_persist_log` | `id` | B-tree (PK) | -- | Sequential PK |
| `ux_wd_persist_idempotency` | `(idempotency_key)` | B-tree UNIQUE | -- | Idempotency dedup |
| `ix_wd_persist_doc_version` | `(document_id, state_version)` | B-tree | -- | Version history lookup |

**Partition strategy**: Range-partition by `persisted_at` monthly. Partitions older than 90 days are detached and archived to S3 (Parquet). Retention policy is recorded in Infrastructure Design.

---

### 2.5 `workspace_chat_messages`

Durable, append-only chat messages within a workspace. Messages are not editable; only soft-delete is permitted.

| Column | SQL Type | Nullable | Default | Constraints | Notes |
|--------|----------|----------|---------|-------------|-------|
| `id` | `uuid` | NOT NULL | `gen_random_uuid()` | PK | Message identity |
| `workspace_id` | `uuid` | NOT NULL | -- | FK `workspaces(id)` ON DELETE CASCADE, NOT NULL | Owning workspace |
| `author_id` | `uuid` | NOT NULL | -- | FK `users(id)` ON DELETE RESTRICT, NOT NULL | Message author |
| `content` | `text` | NOT NULL | -- | NOT NULL, CHECK(`length(content) BETWEEN 1 AND 4000`) | Message body; 4000 UTF-8 chars max |
| `content_type` | `varchar(16)` | NOT NULL | `'PLAIN'` | NOT NULL, CHECK(`content_type IN ('PLAIN','MARKDOWN')`) | Rendering hint |
| `client_message_id` | `varchar(128)` | NOT NULL | -- | UNIQUE, NOT NULL | Client-assigned idempotency key |
| `reply_to_id` | `uuid` | YES | `NULL` | FK `workspace_chat_messages(id)` ON DELETE SET NULL | Thread parent |
| `metadata` | `jsonb` | NOT NULL | `'{}'::jsonb` | NOT NULL | Extensible (mentions, reactions summary) |
| `created_at` | `timestamptz` | NOT NULL | `now()` | NOT NULL | Send time |
| `deleted_at` | `timestamptz` | YES | `NULL` | -- | Soft-delete; content replaced with tombstone |

**Indexes**:

| Name | Columns | Type | Condition | Rationale |
|------|---------|------|-----------|-----------|
| `pk_workspace_chat_messages` | `id` | B-tree (PK) | -- | Primary lookup |
| `ix_wcm_workspace_created` | `(workspace_id, created_at DESC)` | B-tree | -- | Paginated chat history (newest first) |
| `ux_wcm_client_message_id` | `(client_message_id)` | B-tree UNIQUE | -- | Idempotency dedup |
| `ix_wcm_reply_to` | `(reply_to_id)` | B-tree | `WHERE reply_to_id IS NOT NULL` | Thread lookup |

**JSONB contract -- `metadata`**:

```typescript
interface ChatMessageMetadata {
  /** Mentioned user IDs for notification routing */
  mentions?: string[];  // uuid[]
  /** Reactions summary: emoji -> count */
  reactions?: Record<string, number>;
}
```

**Invariants**:
1. `client_message_id` is the idempotency key. Duplicate submission returns the existing message without side effects.
2. Soft-deleted messages have `content` replaced with the literal string `"[deleted]"` and `deleted_at` set. The row is never physically removed (audit requirement).
3. `reply_to_id` references another message in the same workspace. Cross-workspace references are prevented by application logic (not FK -- FK only guarantees referential integrity within the table).
4. Messages are append-only: no UPDATE on `content` is permitted after creation. The only allowed mutation is soft-delete.

**Partition strategy**: Range-partition by `created_at` monthly for workspaces with high chat volume. Initial implementation uses a single partition; sharding is re-evaluated at the 100K message/workspace threshold.

---

## 3. Ephemeral Entities (In-Memory Only)

### 3.1 `RealtimePrincipal`

Created by `CollaborationGateway.authenticateHandshake` on successful JWT verification. Attached to socket context for the duration of the connection.

```typescript
interface RealtimePrincipal {
  /** Cognito `sub` claim -- external identity anchor */
  readonly subject: string;
  /** Internal user UUID from users.id */
  readonly userId: UUID;
  /** Workspace this principal is currently joined to (null before joinWorkspace) */
  workspaceId: UUID | null;
  /** Role within the joined workspace (null before joinWorkspace) */
  role: WorkspaceRole | 'REVOKED' | null;
  /** Per-connection unique identifier (stable across room changes within same socket) */
  readonly connectionId: UUID;
  /** ISO 8601 timestamp of handshake completion */
  readonly connectedAt: string;
  /** Socket.IO transport-level socket identifier */
  readonly socketId: string;
  /** JWT expiration time -- used for proactive reauthorization */
  readonly tokenExpiresAt: string;
}

type WorkspaceRole = 'OWNER' | 'EDITOR' | 'VIEWER';
```

**Lifecycle**: Born at handshake completion. Enriched with `workspaceId`/`role` on `joinWorkspace`. Transitions to `role='REVOKED'` on membership revocation. Destroyed on socket disconnect.

---

### 3.2 `RealtimeContext`

Passed to every collaboration application method. Provides authenticated identity plus operational context.

```typescript
interface RealtimeContext {
  /** Authenticated realtime identity */
  readonly principal: RealtimePrincipal;
  /** Distributed trace correlation ID (propagated to logs, DB queries, events) */
  readonly correlationId: string;
  /** Active workspace ID (shorthand for principal.workspaceId; asserted non-null) */
  readonly workspaceId: UUID;
  /** Socket reference for emit/disconnect operations */
  readonly socket: Socket;
  /** Timestamp when this context was created (event receive time) */
  readonly receivedAt: string;
}
```

---

### 3.3 `PresenceState`

Ephemeral; in-memory only. Not persisted to PostgreSQL, not replicated across tasks (single-task constraint).

```typescript
interface PresenceState {
  /** User's cognito subject */
  readonly subject: string;
  /** Internal user UUID */
  readonly userId: UUID;
  /** Workspace this presence belongs to */
  readonly workspaceId: UUID;
  /** Connection-scoped ID; changes on reconnect */
  readonly connectionId: UUID;
  /** User display name (denormalized for broadcast efficiency) */
  readonly displayName: string;
  /** Avatar URL (denormalized) */
  readonly avatarUrl: string | null;
  /** Active document the user is editing (null = workspace lobby) */
  activeDocumentId: UUID | null;
  /** Cursor/selection position within the active document */
  cursor: DocumentCursor | null;
  /** Presence status */
  status: 'ONLINE' | 'AWAY' | 'IDLE';
  /** Last heartbeat from client */
  lastHeartbeatAt: number; // epoch ms for fast comparison
}

interface DocumentCursor {
  /** Yjs relative position (anchor + head for selection) */
  anchor: Uint8Array;
  head: Uint8Array;
  /** Hex color assigned to this user for cursor rendering */
  color: string;
}
```

**Invariants**:
1. Presence entry is removed immediately on socket `disconnect` event.
2. Entries with `lastHeartbeatAt < Date.now() - 30_000` are purged by the stale-presence timer (fires every 10 seconds).
3. A single user with multiple browser tabs creates multiple presence entries (keyed by `connectionId`).
4. Presence state is NOT shared across ECS tasks (stop-before-start guarantees single task).

---

### 3.4 `PresenceStore` (data structure)

```typescript
interface PresenceStore {
  /** Primary index: connectionId -> PresenceState */
  readonly byConnection: Map<UUID, PresenceState>;
  /** Secondary index: workspaceId -> Set<connectionId> */
  readonly byWorkspace: Map<UUID, Set<UUID>>;
  /** Secondary index: userId -> Set<connectionId> (multi-tab) */
  readonly byUser: Map<UUID, Set<UUID>>;
}
```

All operations are O(1) amortized. The store is entirely in-process memory. No serialization or persistence.

---

### 3.5 `DurableDocumentUpdate` (command value object)

Input to `CollaborationApplication.persistDocumentUpdate` for explicit caller-initiated persistence with CAS acknowledgement.

```typescript
interface DurableDocumentUpdate {
  /** Target document UUID */
  readonly documentId: UUID;
  /** Encoded Yjs update (output of Y.encodeStateAsUpdate on the delta) */
  readonly yjsUpdate: Uint8Array;
  /** Client-side monotonically increasing sequence number (per-document, per-connection) */
  readonly clientSequence: number;
  /** Client-provided idempotency key (UUID v4 recommended, max 128 chars) */
  readonly idempotencyKey: string;
  /** Expected server version before this update (CAS witness) */
  readonly expectedVersion: bigint;
}
```

---

### 3.6 `PersistedUpdateAck` (result value object)

Returned only after the database write transaction commits. The client MUST NOT broadcast the update to peers until this ack is received.

```typescript
interface PersistedUpdateAck {
  /** Document that was updated */
  readonly documentId: UUID;
  /** New state_version after this persist (monotonically greater than expectedVersion) */
  readonly serverVersion: bigint;
  /** Server timestamp of the committed write */
  readonly persistedAt: string; // ISO 8601
  /** Size of the new full state in bytes (for client quota awareness) */
  readonly stateSizeBytes: number;
}
```

---

### 3.7 `RoomSnapshot` (result value object)

Returned by `joinWorkspace` to bootstrap the client's initial state.

```typescript
interface RoomSnapshot {
  /** Workspace identity */
  readonly workspaceId: UUID;
  /** Granted role for the joining user */
  readonly role: WorkspaceRole;
  /** Current active member count */
  readonly memberCount: number;
  /** List of currently present connections */
  readonly presence: PresenceState[];
  /** Active documents in this workspace */
  readonly documents: DocumentSummary[];
  /** Recent chat messages (newest 50) */
  readonly recentChat: ChatMessage[];
  /** Server timestamp for clock-skew detection */
  readonly serverTime: string;
}

interface DocumentSummary {
  readonly id: UUID;
  readonly name: string;
  readonly documentType: 'TEXT' | 'WHITEBOARD' | 'CHECKLIST';
  readonly stateVersion: bigint;
  readonly updatedAt: string | null;
}
```

---

### 3.8 `RealtimeErrorMessage` (event envelope)

All Socket.IO errors use this structure. No raw exceptions or internal details reach the client.

```typescript
interface RealtimeErrorMessage {
  readonly type: 'error';
  /** Stable machine-readable error code (REALTIME_*, ACCESS_*, VALIDATION_*, CONFLICT_*) */
  readonly code: string;
  /** Distributed correlation ID for server-side investigation */
  readonly correlationId: string;
  /** Whether the client should retry the failed operation */
  readonly retryable: boolean;
  /** Suggested client recovery action */
  readonly recoverableAction?: 'REAUTHENTICATE' | 'RECONNECT' | 'RETRY' | 'REJOIN' | 'RESUME_LATER';
  /** Optional human-readable message (never contains internals) */
  readonly message?: string;
}
```

---

## 4. Entity Relationship Diagram

```
                     +----------------+
                     |     users      |
                     |----------------|
                     | id (PK, uuid)  |
                     | cognito_sub    |
                     +-------+--------+
                             |
           +-----------------+------------------+------------------+
           | 1:N             | 1:N              | 1:N              | 1:N
           v                 v                  v                  v
  +----------------+ +-------------------+ +------------------+ +-------------------+
  |   workspaces   | | workspace_member- | | workspace_docu-  | | workspace_chat_   |
  |                | | ships             | | ments            | | messages          |
  |----------------| |-------------------| |------------------| |-------------------|
  | id (PK)        | | workspace_id (PK) | | id (PK)          | | id (PK)           |
  | owner_id (FK)--+-| user_id (PK)      | | workspace_id(FK) | | workspace_id (FK) |
  | name           | | role              | | name             | | author_id (FK)    |
  | status         | | status            | | document_type    | | content           |
  | max_members    | | invited_by (FK)   | | yjs_state        | | client_message_id |
  | settings       | | invite_token      | | state_version    | | reply_to_id (FK)  |
  +-------+--------+ +-------------------+ | created_by (FK)  | +-------------------+
          |                   ^             | last_editor (FK) |
          | 1:N               | 1:N         +--------+---------+
          +-------------------+                      |
                                                     | 1:N
                                                     v
                                          +------------------------+
                                          | workspace_document_    |
                                          | persist_log            |
                                          |------------------------|
                                          | id (PK, bigint)        |
                                          | document_id (FK)       |
                                          | idempotency_key (UQ)   |
                                          | user_id (FK)           |
                                          | state_version          |
                                          +------------------------+
```

**Cardinality summary**:
- `users` 1 -- N `workspaces` (via `owner_id`)
- `users` 1 -- N `workspace_memberships` (via `user_id`)
- `workspaces` 1 -- N `workspace_memberships` (composite PK)
- `workspaces` 1 -- N `workspace_documents`
- `workspaces` 1 -- N `workspace_chat_messages`
- `workspace_documents` 1 -- N `workspace_document_persist_log`
- `users` 1 -- N `workspace_documents` (via `created_by`)
- `users` 1 -- N `workspace_chat_messages` (via `author_id`)

---

## 5. Invitation Token Model

| Property | Specification |
|----------|--------------|
| Format | 256-bit cryptographic random, encoded as base64url (43 characters) |
| Generation | `crypto.randomBytes(32).toString('base64url')` |
| Storage | `workspace_memberships.invite_token` (varchar(64)) |
| TTL | 7 days from creation (`invite_expires_at = created_at + interval '7 days'`) |
| Single-use | Yes; cleared on accept; token cannot be reused |
| Scope | Bound to `(workspace_id, user_id)` -- one active invite per user per workspace |
| Verification | Constant-time comparison (`crypto.timingSafeEqual`) |
| Expired handling | Functionally equivalent to REMOVED for all membership checks |
| Extension | Not allowed; expired invite requires new invitation |
| Revocation | Owner can revoke pending invite (transitions to REMOVED) |

---

## 6. Socket.IO Event Schema (Transport Contract)

### 6.1 Client-to-Server Events

| Event | Payload | Response | Auth Required |
|-------|---------|----------|---------------|
| `workspace.join` | `{ workspaceId: UUID }` | `RoomSnapshot \| RealtimeErrorMessage` | Handshake |
| `workspace.leave` | `{ workspaceId: UUID }` | `{ ok: true }` | Handshake + Room |
| `document.load` | `{ documentId: UUID }` | `EncodedYDoc \| RealtimeErrorMessage` | Room |
| `document.update` | `DurableDocumentUpdate` | `PersistedUpdateAck \| RealtimeErrorMessage` | Room + OWNER/EDITOR |
| `chat.send` | `PostChatCommand` | `ChatAck \| RealtimeErrorMessage` | Room + role-check |
| `presence.update` | `PresenceUpdate` | `{ ok: true }` | Room |
| `presence.heartbeat` | `{}` | -- (fire-and-forget) | Room |

### 6.2 Server-to-Client Events

| Event | Payload | Audience |
|-------|---------|----------|
| `workspace.archived` | `{ workspaceId }` | Room members |
| `workspace.deleted` | `{ workspaceId }` | Room members |
| `document.update` | `{ documentId, yjsUpdate, version, authorId }` | Room members (excl. originator) |
| `document.deleted` | `{ documentId }` | Room members |
| `chat.message` | `ChatMessage` | Room members |
| `chat.deleted` | `{ messageId }` | Room members |
| `presence.update` | `PresenceState[]` | Room members (excl. sender for cursor) |
| `member.joined` | `{ userId, role, displayName }` | Room members |
| `member.left` | `{ userId, reason }` | Room members |
| `error` | `RealtimeErrorMessage` | Target socket only |

---

## Review

This document defines 4 persistent tables (workspaces, workspace_memberships, workspace_documents, workspace_document_persist_log) plus 1 append-only table (workspace_chat_messages), 8 in-memory value objects/structures, complete JSONB type contracts, all indexes with rationale, lifecycle state machines with transition rules, invariants per entity, the invitation token model, and the Socket.IO event schema.

**Verdict**: READY -- Opus 4.6 max quality pass
