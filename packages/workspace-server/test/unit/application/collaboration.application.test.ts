import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CollaborationApplication } from '../../../src/application/collaboration.application.js';
import type { RealtimeContext } from '../../../src/domain/realtime-context.js';
import type { RealtimePrincipal } from '../../../src/domain/realtime-principal.js';
import type { UUID } from '../../../src/domain/types.js';
import type { PresenceState } from '../../../src/domain/presence.js';
import type { MembershipGrant, PresenceUpdate } from '../../../src/domain/commands.js';
import { AppError, ErrorCodes } from '../../../src/domain/errors.js';

// --- Helpers ---

function makeUUID(val: string): UUID {
  return val as unknown as UUID;
}

function makePrincipal(overrides: Partial<RealtimePrincipal> = {}): RealtimePrincipal {
  return {
    subject: 'sub-1',
    userId: makeUUID('user-1'),
    email: 'test@example.com',
    workspaceId: null,
    role: null,
    connectionId: 'conn-1',
    socketId: 'sock-1',
    connectedAt: new Date('2026-01-01'),
    tokenExpiresAt: new Date('2026-01-02'),
    ...overrides,
  };
}

function makeContext(overrides: Partial<RealtimeContext> = {}): RealtimeContext {
  return {
    principal: makePrincipal(),
    correlationId: 'corr-1',
    workspaceId: makeUUID('ws-1'),
    receivedAt: new Date(),
    ...overrides,
  };
}

// --- Mocks ---

function createMockDocumentService() {
  return {
    persistDocumentUpdate: vi.fn(),
    loadDocument: vi.fn(),
    createDocument: vi.fn(),
    deleteDocument: vi.fn(),
  };
}

function createMockChatService() {
  return {
    postChat: vi.fn(),
    deleteMessage: vi.fn(),
    getRecentHistory: vi.fn(),
  };
}

function createMockMembershipService() {
  return {
    check: vi.fn(),
    inviteMember: vi.fn(),
    acceptInvite: vi.fn(),
    removeMember: vi.fn(),
    transferOwnership: vi.fn(),
  };
}

function createMockPresenceStore() {
  return {
    upsert: vi.fn(),
    remove: vi.fn(),
    removeBySocket: vi.fn(),
    getForWorkspace: vi.fn().mockReturnValue([]),
    getByUser: vi.fn(),
    getByConnection: vi.fn(),
    findStale: vi.fn(),
    size: vi.fn(),
    clear: vi.fn(),
    startCleanup: vi.fn(),
    stopCleanup: vi.fn(),
  };
}

function createMockDocumentRepository() {
  return {
    findById: vi.fn(),
    findByWorkspace: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    persistState: vi.fn(),
    findUpdateByIdempotencyKey: vi.fn(),
    logPersist: vi.fn(),
    softDelete: vi.fn(),
    getDocumentState: vi.fn(),
  };
}

describe('CollaborationApplication', () => {
  let app: CollaborationApplication;
  let documentService: ReturnType<typeof createMockDocumentService>;
  let chatService: ReturnType<typeof createMockChatService>;
  let membershipService: ReturnType<typeof createMockMembershipService>;
  let presenceStore: ReturnType<typeof createMockPresenceStore>;
  let documentRepo: ReturnType<typeof createMockDocumentRepository>;

  beforeEach(() => {
    documentService = createMockDocumentService();
    chatService = createMockChatService();
    membershipService = createMockMembershipService();
    presenceStore = createMockPresenceStore();
    documentRepo = createMockDocumentRepository();

    app = new CollaborationApplication(
      documentService as any,
      chatService as any,
      membershipService as any,
      presenceStore as any,
      documentRepo as any,
    );
  });

  describe('joinWorkspace', () => {
    const workspaceId = makeUUID('ws-123');
    const grant: MembershipGrant = {
      workspaceId: makeUUID('ws-123'),
      userId: makeUUID('user-1'),
      role: 'EDITOR',
      workspaceName: 'Test Workspace',
      workspaceStatus: 'ACTIVE',
    };

    beforeEach(() => {
      membershipService.check.mockResolvedValue(grant);
      documentRepo.findByWorkspace.mockResolvedValue([]);
      presenceStore.getForWorkspace.mockReturnValue([]);
    });

    it('calls MembershipService.check with userId and workspaceId', async () => {
      const ctx = makeContext();
      await app.joinWorkspace(ctx, workspaceId);

      expect(membershipService.check).toHaveBeenCalledWith(ctx.principal.userId, workspaceId);
    });

    it('updates principal with workspace context after membership check', async () => {
      const ctx = makeContext();
      await app.joinWorkspace(ctx, workspaceId);

      expect(ctx.principal.workspaceId).toBe(workspaceId);
      expect(ctx.principal.role).toBe('EDITOR');
    });

    it('registers presence via presenceStore.upsert', async () => {
      const ctx = makeContext();
      await app.joinWorkspace(ctx, workspaceId);

      expect(presenceStore.upsert).toHaveBeenCalledTimes(1);
      const state = presenceStore.upsert.mock.calls[0][0] as PresenceState;
      expect(state.connectionId).toBe('conn-1');
      expect(state.userId).toBe(ctx.principal.userId);
      expect(state.workspaceId).toBe(workspaceId);
      expect(state.status).toBe('ONLINE');
    });

    it('returns a RoomSnapshot with documents and presence', async () => {
      const docRow = {
        id: makeUUID('doc-1'),
        name: 'Notes',
        type: 'TEXT' as const,
        status: 'ACTIVE' as const,
        state_version: 3,
        created_at: new Date('2026-01-01'),
        updated_at: new Date('2026-01-02'),
      };
      documentRepo.findByWorkspace.mockResolvedValue([docRow]);

      const mockPresence: PresenceState = {
        connectionId: 'conn-1',
        socketId: 'sock-1',
        userId: makeUUID('user-1'),
        workspaceId,
        displayName: 'test',
        color: '#FF6B6B',
        status: 'ONLINE',
        activeDocumentId: null,
        cursor: null,
        lastHeartbeat: new Date(),
      };
      presenceStore.getForWorkspace.mockReturnValue([mockPresence]);

      const ctx = makeContext();
      const snapshot = await app.joinWorkspace(ctx, workspaceId);

      expect(snapshot.workspaceId).toBe(workspaceId);
      expect(snapshot.workspaceName).toBe('Test Workspace');
      expect(snapshot.role).toBe('EDITOR');
      expect(snapshot.documents).toHaveLength(1);
      expect(snapshot.documents[0].id).toBe(docRow.id);
      expect(snapshot.presence).toHaveLength(1);
      expect(snapshot.memberCount).toBe(1);
    });

    it('rejects non-member when MembershipService throws', async () => {
      membershipService.check.mockRejectedValue(
        new AppError({
          code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
          message: 'Not an active member of this workspace',
          retryable: false,
          statusCode: 403,
        }),
      );

      const ctx = makeContext();
      await expect(app.joinWorkspace(ctx, workspaceId)).rejects.toThrow(AppError);
      await expect(app.joinWorkspace(ctx, workspaceId)).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
      });
    });
  });

  describe('leaveWorkspace', () => {
    it('removes presence and clears principal workspace context', async () => {
      presenceStore.remove.mockReturnValue({
        connectionId: 'conn-1',
        socketId: 'sock-1',
        userId: makeUUID('user-1'),
        workspaceId: makeUUID('ws-1'),
        displayName: 'test',
        color: '#FF6B6B',
        status: 'ONLINE',
        activeDocumentId: null,
        cursor: null,
        lastHeartbeat: new Date(),
      });

      const ctx = makeContext({
        principal: makePrincipal({ workspaceId: makeUUID('ws-1'), role: 'EDITOR' }),
      });
      await app.leaveWorkspace(ctx);

      expect(presenceStore.remove).toHaveBeenCalledWith('conn-1');
      expect(ctx.principal.workspaceId).toBeNull();
      expect(ctx.principal.role).toBeNull();
    });

    it('does not throw when presence was already removed', async () => {
      presenceStore.remove.mockReturnValue(undefined);

      const ctx = makeContext();
      await expect(app.leaveWorkspace(ctx)).resolves.toBeUndefined();
    });
  });

  describe('persistDocumentUpdate', () => {
    it('delegates to DocumentService.persistDocumentUpdate', async () => {
      const ack = {
        documentId: makeUUID('doc-1'),
        serverVersion: 5,
        persistedAt: new Date(),
        idempotencyKey: 'key-1',
      };
      documentService.persistDocumentUpdate.mockResolvedValue(ack);

      const ctx = makeContext();
      const update = {
        documentId: makeUUID('doc-1'),
        yjsUpdate: new Uint8Array([1, 2, 3]),
        clientSequence: 1,
        idempotencyKey: 'key-1',
        expectedVersion: 4,
      };
      const result = await app.persistDocumentUpdate(ctx, update);

      expect(documentService.persistDocumentUpdate).toHaveBeenCalledWith(ctx, update);
      expect(result).toBe(ack);
    });
  });

  describe('postChat', () => {
    it('delegates to ChatService.postChat', async () => {
      const chatAck = {
        messageId: makeUUID('msg-1'),
        clientMessageId: 'client-1',
        createdAt: new Date(),
      };
      chatService.postChat.mockResolvedValue(chatAck);

      const ctx = makeContext();
      const cmd = {
        content: 'Hello!',
        clientMessageId: 'client-1',
        contentType: 'text' as const,
      };
      const result = await app.postChat(ctx, cmd);

      expect(chatService.postChat).toHaveBeenCalledWith(ctx, cmd);
      expect(result).toBe(chatAck);
    });
  });

  describe('updatePresence', () => {
    it('updates store with merged state when connection exists', () => {
      const existing: PresenceState = {
        connectionId: 'conn-1',
        socketId: 'sock-1',
        userId: makeUUID('user-1'),
        workspaceId: makeUUID('ws-1'),
        displayName: 'OldName',
        color: '#FF6B6B',
        status: 'ONLINE',
        activeDocumentId: null,
        cursor: null,
        lastHeartbeat: new Date('2026-01-01'),
      };
      presenceStore.getByConnection.mockReturnValue(existing);

      const ctx = makeContext();
      const update: PresenceUpdate = {
        connectionId: 'conn-1',
        userId: makeUUID('user-1'),
        workspaceId: makeUUID('ws-1'),
        displayName: 'NewName',
        color: '#4ECDC4',
        status: 'IDLE',
        activeDocumentId: makeUUID('doc-1'),
        cursor: null,
      };
      app.updatePresence(ctx, update);

      expect(presenceStore.upsert).toHaveBeenCalledTimes(1);
      const upserted = presenceStore.upsert.mock.calls[0][0] as PresenceState;
      expect(upserted.displayName).toBe('NewName');
      expect(upserted.color).toBe('#4ECDC4');
      expect(upserted.activeDocumentId).toBe(update.activeDocumentId);
    });

    it('does nothing when connection not found', () => {
      presenceStore.getByConnection.mockReturnValue(undefined);

      const ctx = makeContext();
      const update: PresenceUpdate = {
        connectionId: 'conn-1',
        userId: makeUUID('user-1'),
        workspaceId: makeUUID('ws-1'),
        displayName: 'X',
        color: '#000',
        status: 'ONLINE',
        activeDocumentId: null,
        cursor: null,
      };
      app.updatePresence(ctx, update);

      expect(presenceStore.upsert).not.toHaveBeenCalled();
    });
  });

  describe('handleHeartbeat', () => {
    it('updates lastHeartbeat in the store', () => {
      const existing: PresenceState = {
        connectionId: 'conn-1',
        socketId: 'sock-1',
        userId: makeUUID('user-1'),
        workspaceId: makeUUID('ws-1'),
        displayName: 'User',
        color: '#FF6B6B',
        status: 'ONLINE',
        activeDocumentId: null,
        cursor: null,
        lastHeartbeat: new Date('2026-01-01T00:00:00Z'),
      };
      presenceStore.getByConnection.mockReturnValue(existing);

      const ctx = makeContext();
      app.handleHeartbeat(ctx);

      expect(presenceStore.upsert).toHaveBeenCalledTimes(1);
      const upserted = presenceStore.upsert.mock.calls[0][0] as PresenceState;
      expect(upserted.lastHeartbeat.getTime()).toBeGreaterThan(existing.lastHeartbeat.getTime());
    });

    it('does nothing when connection not found', () => {
      presenceStore.getByConnection.mockReturnValue(undefined);

      const ctx = makeContext();
      app.handleHeartbeat(ctx);

      expect(presenceStore.upsert).not.toHaveBeenCalled();
    });
  });

  describe('handleDisconnect', () => {
    it('removes from PresenceStore and returns removed state', () => {
      const removed: PresenceState = {
        connectionId: 'conn-1',
        socketId: 'sock-1',
        userId: makeUUID('user-1'),
        workspaceId: makeUUID('ws-1'),
        displayName: 'User',
        color: '#FF6B6B',
        status: 'ONLINE',
        activeDocumentId: null,
        cursor: null,
        lastHeartbeat: new Date(),
      };
      presenceStore.remove.mockReturnValue(removed);

      const result = app.handleDisconnect('conn-1');

      expect(presenceStore.remove).toHaveBeenCalledWith('conn-1');
      expect(result).toBe(removed);
    });

    it('returns undefined when connection was not tracked', () => {
      presenceStore.remove.mockReturnValue(undefined);

      const result = app.handleDisconnect('unknown-conn');

      expect(result).toBeUndefined();
    });
  });
});
