import { v4 as uuidv4 } from 'uuid';
import type { UUID } from '../domain/types.js';
import type { PostChatCommand, ChatAck } from '../domain/commands.js';
import type { RealtimeContext } from '../domain/realtime-context.js';
import { AppError, ErrorCodes } from '../domain/errors.js';
import type { ChatRepository, ChatMessageRow } from '../repositories/chat.repository.js';
import { asUUID } from '../domain/types.js';
import { logger } from '../infrastructure/logger.js';

export class ChatService {
  constructor(private readonly chatRepo: ChatRepository) {}

  async postChat(ctx: RealtimeContext, command: PostChatCommand): Promise<ChatAck> {
    // BR-WC-10: Idempotency via clientMessageId
    const existing = await this.chatRepo.findByClientMessageId(
      ctx.workspaceId,
      command.clientMessageId,
    );
    if (existing) {
      return {
        messageId: existing.id,
        clientMessageId: existing.client_message_id,
        createdAt: existing.created_at,
      };
    }

    // Content length validation (defensive; should be caught by Zod)
    if (command.content.length > 4000) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_BODY_INVALID,
        message: 'Chat content exceeds 4000 characters',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 400,
      });
    }

    const message = await this.chatRepo.create({
      id: asUUID(uuidv4()),
      workspaceId: ctx.workspaceId,
      userId: ctx.principal.userId,
      content: command.content,
      contentType: command.contentType,
      clientMessageId: command.clientMessageId,
      replyToId: command.replyToId,
    });

    logger.info({
      event: 'chat_posted',
      workspaceId: ctx.workspaceId,
      messageId: message.id,
      correlationId: ctx.correlationId,
    });

    return {
      messageId: message.id,
      clientMessageId: message.client_message_id,
      createdAt: message.created_at,
    };
  }

  async deleteMessage(ctx: RealtimeContext, messageId: UUID): Promise<void> {
    const deleted = await this.chatRepo.softDelete(messageId);
    if (!deleted) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Message not found or already deleted',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 404,
      });
    }
  }

  async getRecentHistory(workspaceId: UUID, limit: number = 50): Promise<ChatMessageRow[]> {
    return this.chatRepo.recent(workspaceId, limit);
  }
}
