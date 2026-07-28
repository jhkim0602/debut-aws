import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createServer, type Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { CollaborationGateway } from '../../../src/gateway/collaboration.gateway.js';
import { CollaborationApplication } from '../../../src/application/collaboration.application.js';
import { PresenceStore } from '../../../src/services/presence.store.js';
import { RevocationSubject } from '../../../src/services/revocation.subject.js';
import type { PrincipalVerifierPort } from '../../../src/ports/principal-verifier.port.js';
import type { UsersStatusPort } from '../../../src/ports/users-status.port.js';
import type { UUID } from '../../../src/domain/types.js';
import { asUUID } from '../../../src/domain/types.js';

const TEST_PORT = 9876;
const TEST_USER_ID = 'user-1-uuid' as unknown as UUID;
const TEST_WORKSPACE_ID = '550e8400-e29b-41d4-a716-446655440000' as unknown as UUID;

describe('CollaborationGateway integration', () => {
  let httpServer: HttpServer;
  let io: Server;
  let gateway: CollaborationGateway;
  let presenceStore: PresenceStore;
  let mockApp: Record<string, ReturnType<typeof vi.fn>>;
  let mockVerifier: PrincipalVerifierPort;
  let mockUsersStatus: UsersStatusPort;

  beforeAll(async () => {
    presenceStore = new PresenceStore();
    const revocationSubject = new RevocationSubject();

    // The mock joinWorkspace also updates the principal on the context (simulating real behavior)
    mockApp = {
      joinWorkspace: vi.fn().mockImplementation(async (ctx: any, workspaceId: UUID) => {
        ctx.principal.workspaceId = workspaceId;
        ctx.principal.role = 'EDITOR';
        return {
          workspaceId,
          workspaceName: 'Test Workspace',
          role: 'EDITOR',
          presence: [],
          documents: [],
          memberCount: 1,
        };
      }),
      leaveWorkspace: vi.fn().mockImplementation(async (ctx: any) => {
        ctx.principal.workspaceId = null;
        ctx.principal.role = null;
      }),
      persistDocumentUpdate: vi.fn().mockResolvedValue({
        documentId: 'doc-uuid',
        serverVersion: 2,
        persistedAt: new Date(),
        idempotencyKey: 'key-1',
      }),
      loadDocument: vi.fn().mockResolvedValue({ id: 'doc-uuid', name: 'Test Doc' }),
      postChat: vi.fn().mockResolvedValue({
        messageId: 'msg-uuid',
        clientMessageId: 'client-1',
        createdAt: new Date(),
      }),
      updatePresence: vi.fn(),
      handleHeartbeat: vi.fn(),
      handleDisconnect: vi.fn().mockReturnValue(undefined),
    };

    mockVerifier = {
      async verify(token: string) {
        if (token === 'valid-token') {
          return {
            success: true as const,
            claims: {
              subject: TEST_USER_ID as string,
              email: 'test@example.com',
              tokenExpiresAt: new Date(Date.now() + 3600_000),
            },
          };
        }
        return {
          success: false as const,
          error: new Error('Invalid token') as any,
        };
      },
    };

    mockUsersStatus = {
      async getStatus() {
        return 'ACTIVE';
      },
    };

    gateway = new CollaborationGateway(
      mockApp as unknown as CollaborationApplication,
      mockVerifier,
      mockUsersStatus,
      revocationSubject,
      presenceStore,
    );

    httpServer = createServer();
    io = new Server(httpServer);
    gateway.initialize(io);

    await new Promise<void>((resolve) => {
      httpServer.listen(TEST_PORT, () => resolve());
    });
  });

  afterAll(async () => {
    io.close();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Re-implement joinWorkspace mock each time since clearAllMocks resets it
    mockApp.joinWorkspace.mockImplementation(async (ctx: any, workspaceId: UUID) => {
      ctx.principal.workspaceId = workspaceId;
      ctx.principal.role = 'EDITOR';
      return {
        workspaceId,
        workspaceName: 'Test Workspace',
        role: 'EDITOR',
        presence: [],
        documents: [],
        memberCount: 1,
      };
    });
    mockApp.leaveWorkspace.mockImplementation(async (ctx: any) => {
      ctx.principal.workspaceId = null;
      ctx.principal.role = null;
    });
    mockApp.postChat.mockResolvedValue({
      messageId: 'msg-uuid',
      clientMessageId: 'client-1',
      createdAt: new Date(),
    });
    mockApp.handleHeartbeat.mockImplementation(() => {});
    mockApp.handleDisconnect.mockReturnValue(undefined);
  });

  function createClient(token = 'valid-token'): ClientSocket {
    return ioClient(`http://localhost:${TEST_PORT}/collaboration`, {
      auth: { token },
      transports: ['websocket'],
      forceNew: true,
    });
  }

  function waitForConnect(client: ClientSocket): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Connect timeout')), 5000);
      client.on('connect', () => {
        clearTimeout(timeout);
        resolve();
      });
      client.on('connect_error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
  }

  function emitWithAck(client: ClientSocket, event: string, payload: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`${event} timeout`)), 5000);
      client.emit(event, payload, (response: any) => {
        clearTimeout(timeout);
        resolve(response);
      });
    });
  }

  it('connects with valid token', async () => {
    const client = createClient();
    await waitForConnect(client);
    expect(client.connected).toBe(true);
    client.disconnect();
  });

  it('rejects connection with invalid token', async () => {
    const client = createClient('invalid-token');
    await expect(waitForConnect(client)).rejects.toThrow();
    client.disconnect();
  });

  it('handles workspace.join event', async () => {
    const client = createClient();
    await waitForConnect(client);

    const response = await emitWithAck(client, 'workspace.join', { workspaceId: TEST_WORKSPACE_ID });
    expect(response.success).toBe(true);
    expect(response.data.workspaceName).toBe('Test Workspace');
    expect(mockApp.joinWorkspace).toHaveBeenCalled();

    client.disconnect();
  });

  it('handles workspace.leave event after join', async () => {
    const client = createClient();
    await waitForConnect(client);

    await emitWithAck(client, 'workspace.join', { workspaceId: TEST_WORKSPACE_ID });
    const response = await emitWithAck(client, 'workspace.leave', { workspaceId: TEST_WORKSPACE_ID });
    expect(response.success).toBe(true);

    client.disconnect();
  });

  it('handles chat.send event after join', async () => {
    const client = createClient();
    await waitForConnect(client);

    await emitWithAck(client, 'workspace.join', { workspaceId: TEST_WORKSPACE_ID });
    const response = await emitWithAck(client, 'chat.send', {
      content: 'Hello!',
      clientMessageId: 'msg-1',
      contentType: 'text',
    });

    expect(response.success).toBe(true);
    expect(response.data.messageId).toBe('msg-uuid');

    client.disconnect();
  });

  it('handles presence.heartbeat event after join', async () => {
    const client = createClient();
    await waitForConnect(client);

    await emitWithAck(client, 'workspace.join', { workspaceId: TEST_WORKSPACE_ID });
    const response = await emitWithAck(client, 'presence.heartbeat', {});
    expect(response.success).toBe(true);

    client.disconnect();
  });

  it('rejects events without workspace join', async () => {
    const client = createClient();
    await waitForConnect(client);

    const response = await emitWithAck(client, 'chat.send', {
      content: 'Hi',
      clientMessageId: 'x',
      contentType: 'text',
    });
    expect(response.success).toBe(false);
    expect(response.error.code).toBe('ACCESS_RESOURCE_FORBIDDEN');

    client.disconnect();
  });

  it('handles disconnect cleanup', async () => {
    const client = createClient();
    await waitForConnect(client);
    await emitWithAck(client, 'workspace.join', { workspaceId: TEST_WORKSPACE_ID });

    client.disconnect();
    // Give the server time to process disconnect
    await new Promise((r) => setTimeout(r, 200));
    expect(mockApp.handleDisconnect).toHaveBeenCalled();
  });

  it('validates chat payload — empty content rejected', async () => {
    const client = createClient();
    await waitForConnect(client);
    await emitWithAck(client, 'workspace.join', { workspaceId: TEST_WORKSPACE_ID });

    const response = await emitWithAck(client, 'chat.send', {
      content: '',
      clientMessageId: 'x',
      contentType: 'text',
    });
    expect(response.success).toBe(false);
    expect(response.error.code).toBe('VALIDATION_BODY_INVALID');

    client.disconnect();
  });

  it('validates workspace.join payload — invalid UUID rejected', async () => {
    const client = createClient();
    await waitForConnect(client);

    const response = await emitWithAck(client, 'workspace.join', { workspaceId: 'not-a-uuid' });
    expect(response.success).toBe(false);
    expect(response.error.code).toBe('VALIDATION_BODY_INVALID');

    client.disconnect();
  });

  it('broadcasts presence.joined to room peers', async () => {
    const client1 = createClient();
    const client2 = createClient();
    await waitForConnect(client1);
    await waitForConnect(client2);

    // Client 1 joins first
    await emitWithAck(client1, 'workspace.join', { workspaceId: TEST_WORKSPACE_ID });

    // Set up listener BEFORE client2 joins
    const presencePromise = new Promise<any>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('presence timeout')), 3000);
      client1.on('presence.joined', (data) => {
        clearTimeout(timeout);
        resolve(data);
      });
    });

    // Client 2 joins — should trigger presence.joined on client1
    await emitWithAck(client2, 'workspace.join', { workspaceId: TEST_WORKSPACE_ID });

    const presenceData = await presencePromise;
    expect(presenceData.userId).toBeDefined();

    client1.disconnect();
    client2.disconnect();
  });
});
