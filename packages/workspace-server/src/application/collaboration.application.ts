import type { UUID } from '../domain/types.js';
import type { RealtimeContext } from '../domain/realtime-context.js';
import type { DurableDocumentUpdate, PersistedUpdateAck } from '../domain/durable-update.js';
import type { PostChatCommand, ChatAck, MembershipGrant, PresenceUpdate } from '../domain/commands.js';
import type { RoomSnapshot, DocumentSummary } from '../domain/room-snapshot.js';
import type { PresenceState } from '../domain/presence.js';
import { AppError, ErrorCodes } from '../domain/errors.js';
import type { DocumentService } from '../services/document.service.js';
import type { ChatService } from '../services/chat.service.js';
import type { MembershipService } from '../services/membership.service.js';
import type { PresenceStore } from '../services/presence.store.js';
import type { DocumentRepository } from '../repositories/document.repository.js';
import { asUUID } from '../domain/types.js';
import { logger } from '../infrastructure/logger.js';

export class CollaborationApplication {
  constructor(
    private readonly documentService: DocumentService,
    private readonly chatService: ChatService,
    private readonly membershipService: MembershipService,
    private readonly presenceStore: PresenceStore,
    private readonly documentRepo: DocumentRepository,
  ) {}

  /**
   * Join a workspace room.
   * Verifies membership, updates principal, registers presence, returns snapshot.
   */
  async joinWorkspace(ctx: RealtimeContext, workspaceId: UUID): Promise<RoomSnapshot> {
    // BR-WC-03: Membership check
    const grant = await this.membershipService.check(ctx.principal.userId, workspaceId);

    // Update principal with workspace context
    ctx.principal.workspaceId = workspaceId;
    ctx.principal.role = grant.role;

    // Register presence
    const presenceState: PresenceState = {
      connectionId: ctx.principal.connectionId,
      socketId: ctx.principal.socketId,
      userId: ctx.principal.userId,
      workspaceId,
      displayName: ctx.principal.email.split('@')[0] ?? 'User',
      color: generateColor(ctx.principal.userId),
      status: 'ONLINE',
      activeDocumentId: null,
      cursor: null,
      lastHeartbeat: new Date(),
    };
    this.presenceStore.upsert(presenceState);

    // Gather snapshot
    const documents = await this.documentRepo.findByWorkspace(workspaceId);
    const presence = this.presenceStore.getForWorkspace(workspaceId);

    const documentSummaries: DocumentSummary[] = documents.map((doc) => ({
      id: doc.id,
      name: doc.name,
      type: doc.type,
      status: doc.status,
      stateVersion: doc.state_version,
      createdAt: doc.created_at,
      updatedAt: doc.updated_at,
    }));

    logger.info({
      event: 'workspace_joined',
      workspaceId,
      userId: ctx.principal.userId,
      role: grant.role,
      correlationId: ctx.correlationId,
    });

    return {
      workspaceId,
      workspaceName: grant.workspaceName,
      role: grant.role,
      presence,
      documents: documentSummaries,
      memberCount: presence.length,
    };
  }

  /**
   * Leave a workspace room. Cleans up presence.
   */
  async leaveWorkspace(ctx: RealtimeContext): Promise<void> {
    const removed = this.presenceStore.remove(ctx.principal.connectionId);
    ctx.principal.workspaceId = null;
    ctx.principal.role = null;

    if (removed) {
      logger.info({
        event: 'workspace_left',
        workspaceId: ctx.workspaceId,
        userId: ctx.principal.userId,
        correlationId: ctx.correlationId,
      });
    }
  }

  /**
   * Persist a document update (Yjs binary).
   * BR-WC-05: Ack only after DB write succeeds.
   */
  async persistDocumentUpdate(
    ctx: RealtimeContext,
    update: DurableDocumentUpdate,
  ): Promise<PersistedUpdateAck> {
    return this.documentService.persistDocumentUpdate(ctx, update);
  }

  /**
   * Load a document for editing.
   */
  async loadDocument(ctx: RealtimeContext, documentId: UUID) {
    return this.documentService.loadDocument(ctx, documentId);
  }

  /**
   * Post a chat message to the workspace.
   */
  async postChat(ctx: RealtimeContext, command: PostChatCommand): Promise<ChatAck> {
    return this.chatService.postChat(ctx, command);
  }

  /**
   * Update presence state (cursor, status, active document).
   */
  updatePresence(ctx: RealtimeContext, update: PresenceUpdate): void {
    const existing = this.presenceStore.getByConnection(ctx.principal.connectionId);
    if (!existing) return;

    const updatedState: PresenceState = {
      ...existing,
      status: (update.status as PresenceState['status']) ?? existing.status,
      activeDocumentId: update.activeDocumentId ?? existing.activeDocumentId,
      cursor: update.cursor ?? existing.cursor,
      displayName: update.displayName ?? existing.displayName,
      color: update.color ?? existing.color,
      lastHeartbeat: new Date(),
    };

    this.presenceStore.upsert(updatedState);
  }

  /**
   * Handle heartbeat to keep presence alive.
   */
  handleHeartbeat(ctx: RealtimeContext): void {
    const existing = this.presenceStore.getByConnection(ctx.principal.connectionId);
    if (!existing) return;
    this.presenceStore.upsert({ ...existing, lastHeartbeat: new Date() });
  }

  /**
   * Handle disconnect: clean up all state for this connection.
   */
  handleDisconnect(connectionId: string): PresenceState | undefined {
    return this.presenceStore.remove(connectionId);
  }
}

/** Generate a deterministic color from user ID */
function generateColor(userId: UUID): string {
  const colors = [
    '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7',
    '#DDA0DD', '#98D8C8', '#F7DC6F', '#BB8FCE', '#85C1E9',
  ];
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = ((hash << 5) - hash + userId.charCodeAt(i)) | 0;
  }
  return colors[Math.abs(hash) % colors.length]!;
}
