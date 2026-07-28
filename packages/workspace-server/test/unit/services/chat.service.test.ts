import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatService } from '../../../src/services/chat.service.js';
import { AppError, ErrorCodes } from '../../../src/domain/errors.js';
import type { UUID } from '../../../src/domain/types.js';
import type { RealtimeContext } from '../../../src/domain/realtime-context.js';
import type { ChatMessageRow } from '../../../src/repositories/chat.repository.js';

const asUUID = (v: string) => v as unknown as UUID;

const WORKSPACE_ID = asUUID('ws-111');
const USER_ID = asUUID('user-222');
const MSG_ID = asUUID('msg-333');

function makeCtx(overrides: Partial<RealtimeContext> = {}): RealtimeContext {
  return {
    principal: {
      subject: 'cognito-sub',
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      role: 'EDITOR',
      connectionId: 'conn-1',
      socketId: 'sock-1',
      connectedAt: new Date(),
      tokenExpiresAt: new Date(Date.now() + 3600000),
      email: 'user@test.com',
    },
    correlationId: 'corr-456',
    workspaceId: WORKSPACE_ID,
    receivedAt: new Date(),
    ...overrides,
  };
}

function makeChatMessageRow(overrides: Partial<ChatMessageRow> = {}): ChatMessageRow {
  return {
    id: MSG_ID,
    workspace_id: WORKSPACE_ID,
    user_id: USER_ID,
    content: 'Hello world',
    content_type: 'text',
    client_message_id: 'client-msg-1',
    reply_to_id: null,
    created_at: new Date('2024-06-01T12:00:00Z'),
    deleted_at: null,
    ...overrides,
  };
}

describe('ChatService', () => {
  let chatRepo: {
    findByClientMessageId: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    softDelete: ReturnType<typeof vi.fn>;
    recent: ReturnType<typeof vi.fn>;
  };
  let service: ChatService;

  beforeEach(() => {
    chatRepo = {
      findByClientMessageId: vi.fn(),
      create: vi.fn(),
      softDelete: vi.fn(),
      recent: vi.fn(),
    };
    service = new ChatService(chatRepo as any);
  });

  describe('postChat()', () => {
    it('creates message successfully', async () => {
      const ctx = makeCtx();
      const row = makeChatMessageRow();
      chatRepo.findByClientMessageId.mockResolvedValue(null);
      chatRepo.create.mockResolvedValue(row);

      const ack = await service.postChat(ctx, {
        content: 'Hello world',
        clientMessageId: 'client-msg-1',
        contentType: 'text',
      });

      expect(ack).toEqual({
        messageId: MSG_ID,
        clientMessageId: 'client-msg-1',
        createdAt: row.created_at,
      });
      expect(chatRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: WORKSPACE_ID,
          userId: USER_ID,
          content: 'Hello world',
          contentType: 'text',
          clientMessageId: 'client-msg-1',
        }),
      );
    });

    it('returns existing ack for duplicate clientMessageId (idempotency)', async () => {
      const existing = makeChatMessageRow();
      chatRepo.findByClientMessageId.mockResolvedValue(existing);

      const ack = await service.postChat(makeCtx(), {
        content: 'Hello world',
        clientMessageId: 'client-msg-1',
        contentType: 'text',
      });

      expect(ack).toEqual({
        messageId: MSG_ID,
        clientMessageId: 'client-msg-1',
        createdAt: existing.created_at,
      });
      expect(chatRepo.create).not.toHaveBeenCalled();
    });

    it('rejects content exceeding 4000 characters', async () => {
      chatRepo.findByClientMessageId.mockResolvedValue(null);
      const longContent = 'a'.repeat(4001);

      await expect(
        service.postChat(makeCtx(), {
          content: longContent,
          clientMessageId: 'client-msg-2',
          contentType: 'text',
        }),
      ).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_BODY_INVALID,
        message: 'Chat content exceeds 4000 characters',
        statusCode: 400,
      });
    });

    it('allows content exactly at 4000 characters', async () => {
      chatRepo.findByClientMessageId.mockResolvedValue(null);
      const row = makeChatMessageRow({ content: 'a'.repeat(4000) });
      chatRepo.create.mockResolvedValue(row);

      const ack = await service.postChat(makeCtx(), {
        content: 'a'.repeat(4000),
        clientMessageId: 'client-msg-3',
        contentType: 'text',
      });

      expect(ack.messageId).toBe(MSG_ID);
    });

    it('creates message with replyToId', async () => {
      const replyTo = asUUID('reply-target-id');
      const row = makeChatMessageRow({ reply_to_id: replyTo });
      chatRepo.findByClientMessageId.mockResolvedValue(null);
      chatRepo.create.mockResolvedValue(row);

      await service.postChat(makeCtx(), {
        content: 'Reply message',
        clientMessageId: 'client-msg-4',
        contentType: 'text',
        replyToId: replyTo,
      });

      expect(chatRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          replyToId: replyTo,
        }),
      );
    });

    it('creates system message', async () => {
      const row = makeChatMessageRow({ content_type: 'system' });
      chatRepo.findByClientMessageId.mockResolvedValue(null);
      chatRepo.create.mockResolvedValue(row);

      const ack = await service.postChat(makeCtx(), {
        content: 'User joined',
        clientMessageId: 'client-msg-5',
        contentType: 'system',
      });

      expect(ack.messageId).toBe(MSG_ID);
      expect(chatRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'system' }),
      );
    });
  });

  describe('deleteMessage()', () => {
    it('soft-deletes a message', async () => {
      chatRepo.softDelete.mockResolvedValue(makeChatMessageRow({ deleted_at: new Date() }));

      await service.deleteMessage(makeCtx(), MSG_ID);

      expect(chatRepo.softDelete).toHaveBeenCalledWith(MSG_ID);
    });

    it('throws when message not found or already deleted', async () => {
      chatRepo.softDelete.mockResolvedValue(null);

      await expect(service.deleteMessage(makeCtx(), MSG_ID)).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Message not found or already deleted',
      });
    });
  });

  describe('getRecentHistory()', () => {
    it('returns paginated recent messages', async () => {
      const messages = [
        makeChatMessageRow({ id: asUUID('msg-1') }),
        makeChatMessageRow({ id: asUUID('msg-2') }),
        makeChatMessageRow({ id: asUUID('msg-3') }),
      ];
      chatRepo.recent.mockResolvedValue(messages);

      const result = await service.getRecentHistory(WORKSPACE_ID, 25);

      expect(result).toHaveLength(3);
      expect(chatRepo.recent).toHaveBeenCalledWith(WORKSPACE_ID, 25);
    });

    it('uses default limit of 50', async () => {
      chatRepo.recent.mockResolvedValue([]);

      await service.getRecentHistory(WORKSPACE_ID);

      expect(chatRepo.recent).toHaveBeenCalledWith(WORKSPACE_ID, 50);
    });
  });
});
