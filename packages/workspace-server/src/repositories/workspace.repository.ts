import type { DatabasePool } from '../infrastructure/database.pool.js';
import type { DatabaseCircuitBreaker } from '../infrastructure/circuit-breaker.js';
import type { UUID, WorkspaceStatus } from '../domain/types.js';

export interface WorkspaceRow {
  id: UUID;
  owner_id: UUID;
  name: string;
  description: string | null;
  status: WorkspaceStatus;
  max_members: number;
  settings: Record<string, unknown>;
  created_at: Date;
  updated_at: Date | null;
  archived_at: Date | null;
  deleted_at: Date | null;
}

export class WorkspaceRepository {
  constructor(
    private readonly pool: DatabasePool,
    private readonly breaker: DatabaseCircuitBreaker,
  ) {}

  async findById(id: UUID): Promise<WorkspaceRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<WorkspaceRow>(
        'SELECT * FROM workspaces WHERE id = $1',
        [id],
      );
      return result.rows[0] ?? null;
    });
  }

  async findByOwner(ownerId: UUID, status?: WorkspaceStatus): Promise<WorkspaceRow[]> {
    return this.breaker.execute(async () => {
      if (status) {
        const result = await this.pool.query<WorkspaceRow>(
          'SELECT * FROM workspaces WHERE owner_id = $1 AND status = $2 ORDER BY created_at DESC',
          [ownerId, status],
        );
        return result.rows;
      }
      const result = await this.pool.query<WorkspaceRow>(
        'SELECT * FROM workspaces WHERE owner_id = $1 ORDER BY created_at DESC',
        [ownerId],
      );
      return result.rows;
    });
  }

  async create(data: {
    id: UUID;
    ownerId: UUID;
    name: string;
    description?: string;
    maxMembers?: number;
  }): Promise<WorkspaceRow> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<WorkspaceRow>(
        `INSERT INTO workspaces (id, owner_id, name, description, max_members, status)
         VALUES ($1, $2, $3, $4, $5, 'ACTIVE')
         RETURNING *`,
        [data.id, data.ownerId, data.name, data.description ?? null, data.maxMembers ?? 10],
      );
      return result.rows[0]!;
    });
  }

  async updateStatus(
    id: UUID,
    status: WorkspaceStatus,
    timestamps: { archivedAt?: Date; deletedAt?: Date },
  ): Promise<WorkspaceRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<WorkspaceRow>(
        `UPDATE workspaces
         SET status = $2, updated_at = NOW(), archived_at = $3, deleted_at = $4
         WHERE id = $1
         RETURNING *`,
        [id, status, timestamps.archivedAt ?? null, timestamps.deletedAt ?? null],
      );
      return result.rows[0] ?? null;
    });
  }

  async updateSettings(id: UUID, settings: Record<string, unknown>): Promise<WorkspaceRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<WorkspaceRow>(
        `UPDATE workspaces SET settings = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [id, JSON.stringify(settings)],
      );
      return result.rows[0] ?? null;
    });
  }
}
