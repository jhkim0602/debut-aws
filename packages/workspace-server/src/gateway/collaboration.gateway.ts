import { v4 as uuidv4 } from 'uuid';
import type { Server, Socket } from 'socket.io';
import type { Subscription } from 'rxjs';
import type { CollaborationApplication } from '../application/collaboration.application.js';
import type { PrincipalVerifierPort } from '../ports/principal-verifier.port.js';
import type { UsersStatusPort } from '../ports/users-status.port.js';
import type { RevocationSubject } from '../services/revocation.subject.js';
import type { PresenceStore } from '../services/presence.store.js';
import type { RealtimeContext } from '../domain/realtime-context.js';
import type { AuthenticatedSocket } from '../auth/auth.middleware.js';
import { createAuthMiddleware } from '../auth/auth.middleware.js';
import { authorizeWorkspaceAccess } from '../auth/workspace-authorization.guard.js';
import { validatePayload } from '../validation/zod-validation.pipe.js';
import {
  WorkspaceJoinSchema,
  WorkspaceLeaveSchema,
  DocumentLoadSchema,
  DurableDocumentUpdateSchema,
  PostChatSchema,
  PresenceUpdateSchema,
} from '../validation/schemas.js';
import { AppError, ErrorCodes } from '../domain/errors.js';
import { asUUID } from '../domain/types.js';
import { logger } from '../infrastructure/logger.js';

/** Track revocation subscriptions per socket */
const revocationSubscriptions = new Map<string, Subscription>();

export class CollaborationGateway {
  constructor(
    private readonly app: CollaborationApplication,
    private readonly verifier: PrincipalVerifierPort,
    private readonly usersStatus: UsersStatusPort,
    private readonly revocationSubject: RevocationSubject,
    private readonly presenceStore: PresenceStore,
  ) {}

  /**
   * Initialize the gateway on a Socket.IO server instance.
   */
  initialize(io: Server): void {
    const namespace = io.of('/collaboration');

    // Register auth middleware
    namespace.use(createAuthMiddleware(this.verifier, this.usersStatus));

    namespace.on('connection', (socket: Socket) => {
      const authSocket = socket as AuthenticatedSocket;
      logger.info({
        event: 'socket_connected',
        socketId: socket.id,
        subject: authSocket.data.principal.subject,
      });

      this.registerHandlers(authSocket, namespace);
    });
  }

  private registerHandlers(socket: AuthenticatedSocket, namespace: ReturnType<Server['of']>): void {
    socket.on('workspace.join', async (payload: unknown, callback?: Function) => {
      await this.handleWithErrorBoundary(socket, callback, async () => {
        const data = validatePayload(WorkspaceJoinSchema, payload);
        const ctx = this.buildContext(socket, asUUID(data.workspaceId));
        const snapshot = await this.app.joinWorkspace(ctx, asUUID(data.workspaceId));

        // Join the Socket.IO room
        socket.join(`workspace:${data.workspaceId}`);

        // Subscribe to revocation events
        const sub = this.revocationSubject
          .observe(socket.data.principal.userId, asUUID(data.workspaceId))
          .subscribe((event) => {
            socket.emit('error', {
              code: ErrorCodes.REALTIME_MEMBERSHIP_REVOKED,
              message: event.reason,
              retryable: false,
            });
            setTimeout(() => socket.disconnect(true), 5000);
          });
        revocationSubscriptions.set(socket.id, sub);

        // Notify room peers
        socket.to(`workspace:${data.workspaceId}`).emit('presence.joined', {
          userId: socket.data.principal.userId,
          connectionId: socket.data.principal.connectionId,
          displayName: socket.data.principal.email.split('@')[0],
        });

        return snapshot;
      });
    });

    socket.on('workspace.leave', async (payload: unknown, callback?: Function) => {
      await this.handleWithErrorBoundary(socket, callback, async () => {
        const data = validatePayload(WorkspaceLeaveSchema, payload);
        authorizeWorkspaceAccess(socket);
        const ctx = this.buildContext(socket, asUUID(data.workspaceId));

        await this.app.leaveWorkspace(ctx);
        socket.leave(`workspace:${data.workspaceId}`);

        // Cleanup revocation subscription
        const sub = revocationSubscriptions.get(socket.id);
        sub?.unsubscribe();
        revocationSubscriptions.delete(socket.id);

        // Notify peers
        socket.to(`workspace:${data.workspaceId}`).emit('presence.left', {
          userId: socket.data.principal.userId,
          connectionId: socket.data.principal.connectionId,
        });

        return { success: true };
      });
    });

    socket.on('document.load', async (payload: unknown, callback?: Function) => {
      await this.handleWithErrorBoundary(socket, callback, async () => {
        const data = validatePayload(DocumentLoadSchema, payload);
        authorizeWorkspaceAccess(socket);
        const ctx = this.buildContext(socket, socket.data.principal.workspaceId!);
        return this.app.loadDocument(ctx, asUUID(data.documentId));
      });
    });

    socket.on('document.update', async (payload: unknown, callback?: Function) => {
      await this.handleWithErrorBoundary(socket, callback, async () => {
        const data = validatePayload(DurableDocumentUpdateSchema, payload);
        authorizeWorkspaceAccess(socket, ['OWNER', 'EDITOR']);
        const ctx = this.buildContext(socket, socket.data.principal.workspaceId!);

        const ack = await this.app.persistDocumentUpdate(ctx, {
          documentId: asUUID(data.documentId),
          yjsUpdate: data.yjsUpdate,
          clientSequence: data.clientSequence,
          idempotencyKey: data.idempotencyKey,
          expectedVersion: data.expectedVersion,
        });

        // BR-WC-05: Broadcast only after durable ack
        socket.to(`workspace:${ctx.workspaceId}`).emit('document.updated', {
          documentId: data.documentId,
          yjsUpdate: data.yjsUpdate,
          serverVersion: ack.serverVersion,
          userId: socket.data.principal.userId,
        });

        return ack;
      });
    });

    socket.on('chat.send', async (payload: unknown, callback?: Function) => {
      await this.handleWithErrorBoundary(socket, callback, async () => {
        const data = validatePayload(PostChatSchema, payload);
        authorizeWorkspaceAccess(socket);
        const ctx = this.buildContext(socket, socket.data.principal.workspaceId!);

        const ack = await this.app.postChat(ctx, {
          content: data.content,
          clientMessageId: data.clientMessageId,
          contentType: data.contentType ?? 'text',
          replyToId: data.replyToId ? asUUID(data.replyToId) : undefined,
        });

        // Broadcast to room (excluding sender)
        socket.to(`workspace:${ctx.workspaceId}`).emit('chat.received', {
          messageId: ack.messageId,
          userId: socket.data.principal.userId,
          content: data.content,
          contentType: data.contentType,
          clientMessageId: data.clientMessageId,
          createdAt: ack.createdAt.toISOString(),
        });

        return ack;
      });
    });

    socket.on('presence.update', async (payload: unknown, callback?: Function) => {
      await this.handleWithErrorBoundary(socket, callback, async () => {
        const data = validatePayload(PresenceUpdateSchema, payload);
        authorizeWorkspaceAccess(socket);
        const ctx = this.buildContext(socket, socket.data.principal.workspaceId!);

        this.app.updatePresence(ctx, {
          connectionId: socket.data.principal.connectionId,
          userId: socket.data.principal.userId,
          workspaceId: ctx.workspaceId,
          displayName: data.displayName ?? socket.data.principal.email.split('@')[0] ?? 'User',
          color: data.color,
          status: data.status,
          activeDocumentId: data.activeDocumentId ? asUUID(data.activeDocumentId) : null,
          cursor: data.cursor ?? null,
        });

        // Broadcast to peers (exclude sender)
        socket.to(`workspace:${ctx.workspaceId}`).emit('presence.updated', {
          userId: socket.data.principal.userId,
          connectionId: socket.data.principal.connectionId,
          cursor: data.cursor,
          color: data.color,
          status: data.status,
          activeDocumentId: data.activeDocumentId,
        });

        return { success: true };
      });
    });

    socket.on('presence.heartbeat', async (_payload: unknown, callback?: Function) => {
      await this.handleWithErrorBoundary(socket, callback, async () => {
        authorizeWorkspaceAccess(socket);
        const ctx = this.buildContext(socket, socket.data.principal.workspaceId!);
        this.app.handleHeartbeat(ctx);
        return { success: true };
      });
    });

    socket.on('disconnect', (reason: string) => {
      const principal = socket.data?.principal;
      if (principal) {
        const removed = this.app.handleDisconnect(principal.connectionId);
        if (removed) {
          socket.to(`workspace:${removed.workspaceId}`).emit('presence.left', {
            userId: principal.userId,
            connectionId: principal.connectionId,
          });
        }
      }

      // Cleanup subscription
      const sub = revocationSubscriptions.get(socket.id);
      sub?.unsubscribe();
      revocationSubscriptions.delete(socket.id);

      logger.info({
        event: 'socket_disconnected',
        socketId: socket.id,
        reason,
        subject: principal?.subject,
      });
    });
  }

  private buildContext(socket: AuthenticatedSocket, workspaceId: ReturnType<typeof asUUID>): RealtimeContext {
    return {
      principal: socket.data.principal,
      correlationId: uuidv4(),
      workspaceId,
      receivedAt: new Date(),
    };
  }

  private async handleWithErrorBoundary(
    socket: AuthenticatedSocket,
    callback: Function | undefined,
    handler: () => Promise<unknown>,
  ): Promise<void> {
    try {
      const result = await handler();
      if (callback) callback({ success: true, data: result });
    } catch (error) {
      if (error instanceof AppError) {
        const errorMsg = error.toRealtimeErrorMessage();
        if (callback) {
          callback({ success: false, error: errorMsg });
        } else {
          socket.emit('error', errorMsg);
        }
      } else {
        logger.error({
          event: 'unhandled_gateway_error',
          error: error instanceof Error ? error.message : 'Unknown',
          socketId: socket.id,
        });
        const errorMsg = {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected error occurred',
          retryable: true,
          timestamp: new Date().toISOString(),
        };
        if (callback) {
          callback({ success: false, error: errorMsg });
        } else {
          socket.emit('error', errorMsg);
        }
      }
    }
  }
}
