import type { DatabasePool } from '../infrastructure/database.pool.js';
import type { DatabaseCircuitBreaker } from '../infrastructure/circuit-breaker.js';
import type { UUID } from '../domain/types.js';

export interface ChatMessageRow {
  id: UUID;
  workspace_id: UUID;
  user_id: UUID;
  content: string;
  content_type: 'text' | 'system';
  client_message_id: string;
  reply_to_id: UUID | null;
  created_at: Date;
  deleted_at: Date | null;
}

export class ChatRepository {
  constructor(
    private readonly pool: DatabasePool,
    private readonly breaker: DatabaseCircuitBreaker,
  ) {}

  async create(data: {
    id: UUID;
    workspaceId: UUID;
    userId: UUID;
    content: string;
    contentType: 'text' | 'system';
    clientMessageId: string;
    replyToId?: UUID;
  }): Promise<ChatMessageRow> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<ChatMessageRow>(
        `INSERT INTO workspace_chat_messages (id, workspace_id, user_id, content, content_type, client_message_id, reply_to_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          data.id,
          data.workspaceId,
          data.userId,
          data.content,
          data.contentType,
          data.clientMessageId,
          data.replyToId ?? null,
        ],
      );
      return result.rows[0]!;
    });
  }

  async findByClientMessageId(
    workspaceId: UUID,
    clientMessageId: string,
  ): Promise<ChatMessageRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<ChatMessageRow>(
        `SELECT * FROM workspace_chat_messages
         WHERE workspace_id = $1 AND client_message_id = $2`,
        [workspaceId, clientMessageId],
      );
      return result.rows[0] ?? null;
    });
  }

  async recent(workspaceId: UUID, limit: number = 50): Promise<ChatMessageRow[]> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<ChatMessageRow>(
        `SELECT * FROM workspace_chat_messages
         WHERE workspace_id = $1 AND deleted_at IS NULL
         ORDER BY created_at DESC
         LIMIT $2`,
        [workspaceId, limit],
      );
      return result.rows;
    });
  }

  async softDelete(messageId: UUID): Promise<ChatMessageRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<ChatMessageRow>(
        `UPDATE workspace_chat_messages
         SET deleted_at = NOW()
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING *`,
        [messageId],
      );
      return result.rows[0] ?? null;
    });
  }
}
