import type { DatabasePool } from '../infrastructure/database.pool.js';
import type { DatabaseCircuitBreaker } from '../infrastructure/circuit-breaker.js';
import type { UUID, DocumentType, DocumentStatus } from '../domain/types.js';

export interface DocumentRow {
  id: UUID;
  workspace_id: UUID;
  name: string;
  type: DocumentType;
  status: DocumentStatus;
  yjs_state: Buffer | null;
  state_version: number;
  size_bytes: number;
  created_by: UUID;
  created_at: Date;
  updated_at: Date | null;
  deleted_at: Date | null;
}

export interface PersistLogRow {
  id: UUID;
  document_id: UUID;
  idempotency_key: string;
  state_version: number;
  persisted_at: Date;
}

export class DocumentRepository {
  constructor(
    private readonly pool: DatabasePool,
    private readonly breaker: DatabaseCircuitBreaker,
  ) {}

  async findById(id: UUID): Promise<DocumentRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<DocumentRow>(
        'SELECT * FROM workspace_documents WHERE id = $1',
        [id],
      );
      return result.rows[0] ?? null;
    });
  }

  async findByWorkspace(workspaceId: UUID): Promise<DocumentRow[]> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<DocumentRow>(
        `SELECT id, workspace_id, name, type, status, state_version, size_bytes, created_by, created_at, updated_at, deleted_at
         FROM workspace_documents
         WHERE workspace_id = $1 AND status = 'ACTIVE'
         ORDER BY created_at DESC`,
        [workspaceId],
      );
      return result.rows;
    });
  }

  async create(data: {
    id: UUID;
    workspaceId: UUID;
    name: string;
    type: DocumentType;
    createdBy: UUID;
  }): Promise<DocumentRow> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<DocumentRow>(
        `INSERT INTO workspace_documents (id, workspace_id, name, type, status, state_version, size_bytes, created_by)
         VALUES ($1, $2, $3, $4, 'ACTIVE', 0, 0, $5)
         RETURNING *`,
        [data.id, data.workspaceId, data.name, data.type, data.createdBy],
      );
      return result.rows[0]!;
    });
  }

  /**
   * CAS (Compare-and-Swap) persistence.
   * Returns the new version on success, null on version conflict.
   */
  async persistState(
    documentId: UUID,
    yjsState: Buffer,
    expectedVersion: number,
  ): Promise<{ stateVersion: number; persistedAt: Date } | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<{ state_version: number; updated_at: Date }>(
        `UPDATE workspace_documents
         SET yjs_state = $2, state_version = state_version + 1, size_bytes = $4, updated_at = NOW()
         WHERE id = $1 AND state_version = $3
         RETURNING state_version, updated_at`,
        [documentId, yjsState, expectedVersion, yjsState.length],
      );
      if (result.rows.length === 0) return null;
      const row = result.rows[0]!;
      return { stateVersion: row.state_version, persistedAt: row.updated_at };
    });
  }

  async findUpdateByIdempotencyKey(key: string): Promise<PersistLogRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<PersistLogRow>(
        'SELECT * FROM workspace_persist_log WHERE idempotency_key = $1',
        [key],
      );
      return result.rows[0] ?? null;
    });
  }

  async logPersist(data: {
    id: UUID;
    documentId: UUID;
    idempotencyKey: string;
    stateVersion: number;
  }): Promise<void> {
    await this.breaker.execute(async () => {
      await this.pool.query(
        `INSERT INTO workspace_persist_log (id, document_id, idempotency_key, state_version, persisted_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [data.id, data.documentId, data.idempotencyKey, data.stateVersion],
      );
    });
  }

  async softDelete(id: UUID): Promise<DocumentRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<DocumentRow>(
        `UPDATE workspace_documents
         SET status = 'DELETED', deleted_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND status = 'ACTIVE'
         RETURNING *`,
        [id],
      );
      return result.rows[0] ?? null;
    });
  }

  async getDocumentState(id: UUID): Promise<Buffer | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<{ yjs_state: Buffer | null }>(
        'SELECT yjs_state FROM workspace_documents WHERE id = $1',
        [id],
      );
      return result.rows[0]?.yjs_state ?? null;
    });
  }
}
