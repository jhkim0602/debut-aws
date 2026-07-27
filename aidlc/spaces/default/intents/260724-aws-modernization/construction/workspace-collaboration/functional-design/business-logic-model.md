# Business Logic Model — workspace-collaboration

## Upstream Coverage

- Consumes: `inception/units-generation/unit-of-work.md` §UoW-09
- Consumes: `inception/application-design/components.md` §U3 `workspace-collaboration`
- Consumes: `inception/application-design/component-methods.md` §5 U3
- Consumes: `construction/workspace-collaboration/functional-design/domain-entities.md`
- Consumes: `construction/workspace-collaboration/functional-design/business-rules.md`

## 1. Architecture Overview

`workspace-collaboration` runs inside the D2 ECS process as a NestJS module. It exposes two entry surfaces:
1. **Socket.IO gateway** — handles browser WebSocket connections for real-time collaboration.
2. **REST endpoints** — workspace CRUD, membership management, invite accept/decline.

The Hocuspocus server is integrated as a Socket.IO namespace (`/collaboration`) and manages Yjs document synchronisation. The collaboration application layer wraps Hocuspocus hooks to enforce membership, persistence, and error contracts.

Composition root injections (provided by D2, not imported by U3):
- `D2BootstrapJwtVerifier` — implements `PrincipalVerifierPort`
- `WorkspaceMembershipRepository` — U3-owned PostgreSQL repository
- `WorkspaceDocumentRepository` — U3-owned PostgreSQL repository
- `WorkspaceChatRepository` — U3-owned PostgreSQL repository

## 2. Socket.IO Handshake and Authentication

### 2.1 Handshake Flow

```
FUNCTION authenticateHandshake(input: HandshakeInput) -> Result<RealtimePrincipal, AppError>:
  
  # Step 1: Extract token from Socket.IO handshake
  token = extract_auth_token(input)  # from auth.token, handshake.auth.token, or query
  IF token is null:
    RETURN Err(REALTIME_UNAUTHORIZED, "No token provided")
  
  # Step 2: Verify JWT via injected verifier
  principal_result = await principal_verifier_port.verify(token)
  IF principal_result.is_err:
    RETURN Err(REALTIME_UNAUTHORIZED, principal_result.error.code)
  
  principal = principal_result.value
  
  # Step 3: Map to internal user (check status via a lightweight query)
  user_status = await users_status_port.getStatus(principal.subject)
  IF user_status != ACTIVE:
    RETURN Err(REALTIME_UNAUTHORIZED, "Account not active")
  
  # Step 4: Build RealtimePrincipal
  realtime_principal = RealtimePrincipal(
    subject=principal.subject,
    workspaceId=null,  # Not yet in a room; set on joinWorkspace
    role=null,
    connectionId=generate_uuid(),
    connectedAt=utcnow(),
    socketId=input.socket_id,
  )
  
  # Attach to socket context
  socket.data.principal = realtime_principal
  
  RETURN Ok(realtime_principal)
```

The `users_status_port` is a minimal read interface over `users.status` — it does not import the full IdentityModule.

### 2.2 Socket.IO Middleware Setup

```
CollaborationGateway:
  
  ON connection attempt:
    result = await authenticateHandshake(socket.handshake)
    IF result.is_err:
      socket.disconnect(true)  # Reject before any event processing
      RETURN
    socket.data.principal = result.value
  
  ON event (any):
    IF socket.data.principal is null:
      emit_error(socket, REALTIME_UNAUTHORIZED)
      RETURN
    # Proceed to event handler
```

All event handlers gate on `socket.data.principal` presence.

## 3. Workspace Join and Room Authorization

### 3.1 joinWorkspace Algorithm

```
FUNCTION joinWorkspace(ctx: RealtimeContext, workspaceId: UUID) -> Result<RoomSnapshot, AppError>:
  
  # Check workspace exists and is active
  workspace = await workspace_repository.findById(workspaceId)
  IF workspace is null OR workspace.status == DELETED:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN)
  
  # Check membership (BR-WC-03)
  membership_result = await membership_port.check(ctx.principal.subject, workspaceId)
  IF membership_result.is_err:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN, "Not a member of this workspace")
  
  grant = membership_result.value
  IF grant.status != ACTIVE:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN, "Membership not active")
  
  # Update RealtimePrincipal with workspace and role
  ctx.principal.workspaceId = workspaceId
  ctx.principal.role = grant.role
  
  # Join Socket.IO room
  await socket.join(room_id(workspaceId))
  
  # Subscribe to revocation stream
  start_revocation_observer(ctx.principal.subject, workspaceId, ctx.socket)
  
  # Return room snapshot for client reconnect
  snapshot = RoomSnapshot(
    workspaceId=workspaceId,
    role=grant.role,
    memberCount=await membership_port.active_count(workspaceId),
    chatHistory=await chat_repository.recent(workspaceId, limit=50),
  )
  
  RETURN Ok(snapshot)
```

### 3.2 Revocation Observer

```
FUNCTION start_revocation_observer(subject: str, workspaceId: UUID, socket: Socket):
  
  # Start async stream from WorkspaceMembershipPort.observeRevocation
  async for revocation in membership_port.observeRevocation(subject, workspaceId):
    
    # Block further mutations immediately
    socket.data.principal.role = REVOKED  # sentinel value
    
    # Notify client
    socket.emit("error", RealtimeErrorMessage(
      type="error",
      code="REALTIME_MEMBERSHIP_REVOKED",
      correlationId=generate_correlation_id(),
      retryable=false,
      recoverableAction="REAUTHENTICATE",
    ))
    
    # Grace period, then disconnect
    await sleep(REVOCATION_GRACE_MS)  # 5000 ms
    socket.disconnect(true)
    BREAK
```

The observer runs as a background async task per connection. It terminates on socket disconnect.

## 4. Hocuspocus Integration

### 4.1 Hocuspocus Hook Architecture

Hocuspocus manages the Yjs protocol (sync, awareness, updates). U3 wraps Hocuspocus hooks to enforce access control and durable persistence:

```
HocuspocusServer hooks:
  
  onConnect(data):
    # Authentication already done by Socket.IO middleware
    # Map Hocuspocus connection to existing RealtimePrincipal
    principal = extract_principal_from_socket(data.socket)
    IF principal is null OR principal.workspaceId != extract_workspace_id(data.documentName):
      raise HocuspocusError(403, "Not authorised for this document")
  
  onLoadDocument(data):
    document_id = parse_document_id(data.documentName)
    
    # Load Yjs state from database
    doc_record = await document_repository.findById(document_id)
    IF doc_record is null OR doc_record.status == DELETED:
      raise HocuspocusError(404, "Document not found")
    
    IF doc_record.yjs_state is not null:
      Y.applyUpdate(data.document, doc_record.yjs_state)
    
    RETURN data.document
  
  onStoreDocument(data):
    # Called by Hocuspocus when it decides to persist (debounced)
    document_id = parse_document_id(data.documentName)
    
    # Serialize current Yjs state
    new_state = Y.encodeStateAsUpdate(data.document)
    
    # Persist with version increment (BR-WC-05)
    await document_repository.persistState(
      document_id=document_id,
      yjs_state=new_state,
      expected_version=data.context.lastKnownVersion,  # optimistic check
    )
    # If version mismatch: log; continue (Hocuspocus handles concurrent edits at Yjs level)
  
  onDisconnect(data):
    # Remove presence for this connection
    subject = extract_subject_from_socket(data.socket)
    workspace_id = extract_workspace_id(data.documentName)
    presence_store.remove(subject, workspace_id)
```

The `onStoreDocument` hook is debounced by Hocuspocus (typically 2 seconds after the last update). U3 does not call `persistDocumentUpdate` directly; the `CollaborationApplication.persistDocumentUpdate` method is available for explicit caller-initiated persistence if needed.

### 4.2 Explicit Durable Update (non-Hocuspocus path)

For cases requiring immediate acknowledgement (before Hocuspocus debounce fires):

```
FUNCTION persistDocumentUpdate(
    ctx: RealtimeContext,
    update: DurableDocumentUpdate
) -> Result<PersistedUpdateAck, AppError>:
  
  # Permission check (BR-WC-04)
  IF ctx.principal.role NOT IN {OWNER, EDITOR}:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN)
  
  # Idempotency check
  existing = await document_repository.findUpdateByIdempotencyKey(update.idempotencyKey)
  IF existing is not null:
    RETURN Ok(PersistedUpdateAck(
      documentId=update.documentId,
      serverVersion=existing.serverVersion,
      persistedAt=existing.persistedAt,
    ))
  
  # Verify document ownership matches workspace
  doc = await document_repository.findById(update.documentId)
  IF doc is null OR doc.workspace_id != ctx.workspaceId:
    RETURN Err(VALIDATION_NOT_FOUND)
  
  # Apply Yjs update and persist new full state
  current_state = doc.yjs_state ?? Y.encodeStateAsUpdate(new Y.Doc())
  y_doc = Y.Doc()
  Y.applyUpdate(y_doc, current_state)
  Y.applyUpdate(y_doc, update.yjsUpdate)
  new_state = Y.encodeStateAsUpdate(y_doc)
  
  # Atomic increment and persist (BR-WC-05: ack only after DB write)
  new_version = await document_repository.persistAndIncrementVersion(
    document_id=update.documentId,
    yjs_state=new_state,
    idempotency_key=update.idempotencyKey,
  )
  
  RETURN Ok(PersistedUpdateAck(
    documentId=update.documentId,
    serverVersion=new_version,
    persistedAt=utcnow(),
  ))
```

The `persistAndIncrementVersion` repository method uses a PostgreSQL `UPDATE ... SET state_version = state_version + 1 RETURNING state_version` with the idempotency key stored in a side-table.

## 5. Membership Management Workflows

### 5.1 Invite Member

```
FUNCTION inviteMember(
    ctx: RequestContext,  # HTTP, not realtime
    command: InviteMemberCommand
) -> Result<WorkspaceMembership, AppError>:
  
  # Only OWNER or ADMIN can invite
  membership = await membership_repository.find(command.workspaceId, ctx.principal.subject)
  IF membership is null OR membership.role NOT IN {OWNER}:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN)
  
  # Check capacity (BR-WC-07)
  active_count = await membership_repository.countActive(command.workspaceId)
  workspace = await workspace_repository.findById(command.workspaceId)
  IF active_count >= workspace.max_members:
    RETURN Err(CONFLICT_WORKSPACE_FULL)
  
  # Create or update invite
  invite_token = generate_secure_token()  # 128-bit random base64url
  expires_at = now() + 7 days
  
  new_membership = await membership_repository.upsertInvite({
    workspace_id: command.workspaceId,
    user_id: command.userId,
    role: command.role,
    status: INVITED,
    invited_by: ctx.principal.subject,
    invite_token,
    invite_expires_at: expires_at,
  })
  
  # Emit notification (fire-and-forget)
  notification_port.notify(command.userId, SQUAD_INVITE, ...)
  
  RETURN Ok(new_membership)
```

### 5.2 Accept Invite

```
FUNCTION acceptInvite(
    ctx: RequestContext,
    token: string
) -> Result<WorkspaceMembership, AppError>:
  
  # Find invite by token
  membership = await membership_repository.findByInviteToken(token)
  IF membership is null:
    RETURN Err(VALIDATION_NOT_FOUND)
  
  IF membership.user_id != ctx.principal.subject:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN)  # Token belongs to another user
  
  IF membership.status != INVITED:
    RETURN Err(CONFLICT_STATE_TRANSITION, "Invite is not pending")
  
  IF membership.invite_expires_at < now():
    RETURN Err(CONFLICT_STATE_TRANSITION, "Invite has expired")
  
  # Re-check capacity at accept time
  active_count = await membership_repository.countActive(membership.workspace_id)
  workspace = await workspace_repository.findById(membership.workspace_id)
  IF active_count >= workspace.max_members:
    RETURN Err(CONFLICT_WORKSPACE_FULL)
  
  # Transition to ACTIVE
  updated = await membership_repository.activateInvite({
    workspace_id: membership.workspace_id,
    user_id: membership.user_id,
    joined_at: now(),
    # Clear invite token
    invite_token: null,
    invite_expires_at: null,
  })
  
  RETURN Ok(updated)
```

### 5.3 Remove Member (Revocation)

```
FUNCTION removeMember(
    ctx: RequestContext,
    command: RemoveMemberCommand
) -> Result<void, AppError>:
  
  # Only OWNER can remove members
  requester = await membership_repository.find(command.workspaceId, ctx.principal.subject)
  IF requester is null OR requester.role != OWNER:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN)
  
  target = await membership_repository.find(command.workspaceId, command.userId)
  IF target is null OR target.status != ACTIVE:
    RETURN Err(VALIDATION_NOT_FOUND)
  
  # Owner cannot remove themselves (BR-WC-07)
  IF command.userId == ctx.principal.subject:
    RETURN Err(CONFLICT_WORKSPACE_NO_OWNER, "Transfer ownership before leaving")
  
  # Mark as REMOVED
  await membership_repository.remove(command.workspaceId, command.userId, {
    removed_at: now(),
    revocation_reason: command.reason,
  })
  
  # Revocation stream will push to connected socket
  # (WorkspaceMembershipPort.observeRevocation handles this)
  
  RETURN Ok(void)
```

## 6. Chat Message Workflow

### 6.1 Post Chat Message (Idempotent)

```
FUNCTION postChat(ctx: RealtimeContext, command: PostChatCommand) -> Result<ChatAck, AppError>:
  
  # Permission check (any active member can chat)
  IF ctx.principal.role == REVOKED:
    RETURN Err(REALTIME_UNAUTHORIZED)
  
  IF command.content.length > 2000:
    RETURN Err(VALIDATION_BODY_INVALID)
  
  # Idempotency (BR-WC-10)
  existing = await chat_repository.findByClientMessageId(command.clientMessageId)
  IF existing is not null:
    RETURN Ok(ChatAck(messageId=existing.id, idempotent=true))
  
  # Persist
  message = await chat_repository.create({
    workspace_id: ctx.workspaceId,
    author_id: ctx.principal.subject,
    content: command.content,
    client_message_id: command.clientMessageId,
  })
  
  # Broadcast to room (after successful persist)
  socket_io_server.to(room_id(ctx.workspaceId)).emit("chat.message", toChatMessageEvent(message))
  
  RETURN Ok(ChatAck(messageId=message.id, idempotent=false))
```

The broadcast happens after the database write succeeds. If the database write fails, no broadcast occurs.

## 7. Presence Management

### 7.1 Update Presence

```
FUNCTION updatePresence(ctx: RealtimeContext, update: PresenceUpdate) -> Result<PresenceAck, AppError>:
  
  IF ctx.principal.role == REVOKED:
    RETURN Err(REALTIME_UNAUTHORIZED)
  
  # Update in-memory presence store
  presence_store.upsert(PresenceState(
    subject=ctx.principal.subject,
    workspaceId=ctx.workspaceId,
    connectionId=ctx.principal.connectionId,
    cursor=update.cursor,
    status=update.status ?? ONLINE,
    lastHeartbeatAt=utcnow(),
  ))
  
  # Broadcast presence update to room peers (excluding sender)
  socket_io_server.to(room_id(ctx.workspaceId)).except(ctx.socket_id).emit(
    "presence.update",
    toPresenceEvent(presence_store.getForWorkspace(ctx.workspaceId))
  )
  
  RETURN Ok(PresenceAck{ acknowledgedAt: utcnow() })
```

### 7.2 Stale Presence Cleanup

A recurring timer (every 15 seconds) iterates the presence store and removes entries where `lastHeartbeatAt < now - 30s`.

```
FUNCTION cleanup_stale_presence():
  stale_threshold = now() - 30 seconds
  stale = presence_store.findOlderThan(stale_threshold)
  
  FOR entry IN stale:
    presence_store.remove(entry.subject, entry.workspaceId)
    # Broadcast updated presence list to the workspace room
    socket_io_server.to(room_id(entry.workspaceId)).emit(
      "presence.update",
      toPresenceEvent(presence_store.getForWorkspace(entry.workspaceId))
    )
```

## 8. Document Load for Reconnect (Snapshot Resume)

```
FUNCTION loadDocument(ctx: RealtimeContext, documentId: UUID) -> Result<EncodedYDoc, AppError>:
  
  # Membership + document ownership check
  doc = await document_repository.findById(documentId)
  IF doc is null OR doc.status == DELETED:
    RETURN Err(VALIDATION_NOT_FOUND)
  
  IF doc.workspace_id != ctx.workspaceId:
    RETURN Err(ACCESS_RESOURCE_FORBIDDEN)
  
  IF ctx.principal.role == REVOKED:
    RETURN Err(REALTIME_UNAUTHORIZED)
  
  # Return encoded Yjs state (snapshot)
  RETURN Ok(EncodedYDoc(
    documentId=documentId,
    stateVersion=doc.state_version,
    yjsState=doc.yjs_state ?? encode_empty_ydoc(),
  ))
```

The client applies this snapshot to reset its local Yjs document to the server's last known state, then re-applies any unacknowledged local updates.

## 9. Error Handling Contract

All Socket.IO errors emitted to the client use the `RealtimeErrorMessage` format:
```typescript
{
  type: "error",
  code: string,        // stable REALTIME_* or ACCESS_* or VALIDATION_* code
  correlationId: string,
  retryable: boolean,
  recoverableAction?: "REAUTHENTICATE" | "RECONNECT" | "RETRY" | "RESUME_LATER"
}
```

No raw exceptions, stack traces, or internal details are emitted to the client. Errors are logged with `correlationId` for server-side investigation.

## 10. Key Algorithm Invariants

1. No room operations proceed without a valid `RealtimePrincipal` on the socket.
2. `PersistedUpdateAck` is returned only after the database write commits.
3. Presence state is ephemeral; memory leak is prevented by the 30-second stale cleanup.
4. Revocation disconnects sockets within 5 seconds after the event.
5. Chat message delivery is broadcast only after successful database persist.
6. Hocuspocus `onStoreDocument` handles debounced persistence; `persistDocumentUpdate` provides immediate explicit persistence when required.
7. The `WorkspaceMembershipPort` is the sole authority for membership checks; no direct query to `workspace_memberships` from application-layer code outside the repository.
8. U2 application module code is never imported; all cross-boundary dependencies are injected at the composition root.

## Review

Verdict: READY (gate: false — per-unit iteration)
