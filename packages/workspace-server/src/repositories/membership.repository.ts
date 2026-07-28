import crypto from 'node:crypto';
import type { DatabasePool } from '../infrastructure/database.pool.js';
import type { DatabaseCircuitBreaker } from '../infrastructure/circuit-breaker.js';
import type { UUID, WorkspaceRole, MembershipStatus } from '../domain/types.js';

export interface MembershipRow {
  workspace_id: UUID;
  user_id: UUID;
  role: WorkspaceRole;
  status: MembershipStatus;
  invited_by: UUID | null;
  invite_token: string | null;
  invite_expires_at: Date | null;
  joined_at: Date | null;
  removed_at: Date | null;
  revocation_reason: string | null;
  created_at: Date;
  updated_at: Date | null;
}

export class MembershipRepository {
  constructor(
    private readonly pool: DatabasePool,
    private readonly breaker: DatabaseCircuitBreaker,
  ) {}

  async find(workspaceId: UUID, userId: UUID): Promise<MembershipRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<MembershipRow>(
        'SELECT * FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2',
        [workspaceId, userId],
      );
      return result.rows[0] ?? null;
    });
  }

  async findByInviteToken(token: string): Promise<MembershipRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<MembershipRow>(
        `SELECT * FROM workspace_memberships WHERE invite_token IS NOT NULL AND status = 'INVITED'`,
      );
      // Use constant-time comparison for token matching
      for (const row of result.rows) {
        if (row.invite_token && timingSafeCompare(row.invite_token, token)) {
          return row;
        }
      }
      return null;
    });
  }

  async countActive(workspaceId: UUID): Promise<number> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<{ count: string }>(
        `SELECT COUNT(*)::text as count FROM workspace_memberships WHERE workspace_id = $1 AND status = 'ACTIVE'`,
        [workspaceId],
      );
      return parseInt(result.rows[0]?.count ?? '0', 10);
    });
  }

  async upsertInvite(data: {
    workspaceId: UUID;
    userId: UUID;
    role: WorkspaceRole;
    invitedBy: UUID;
    inviteToken: string;
    expiresAt: Date;
  }): Promise<MembershipRow> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<MembershipRow>(
        `INSERT INTO workspace_memberships (workspace_id, user_id, role, status, invited_by, invite_token, invite_expires_at)
         VALUES ($1, $2, $3, 'INVITED', $4, $5, $6)
         ON CONFLICT (workspace_id, user_id) DO UPDATE
         SET role = $3, status = 'INVITED', invited_by = $4, invite_token = $5, invite_expires_at = $6, updated_at = NOW()
         RETURNING *`,
        [data.workspaceId, data.userId, data.role, data.invitedBy, data.inviteToken, data.expiresAt],
      );
      return result.rows[0]!;
    });
  }

  async activateInvite(data: { workspaceId: UUID; userId: UUID }): Promise<MembershipRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<MembershipRow>(
        `UPDATE workspace_memberships
         SET status = 'ACTIVE', invite_token = NULL, invite_expires_at = NULL, joined_at = NOW(), updated_at = NOW()
         WHERE workspace_id = $1 AND user_id = $2 AND status = 'INVITED'
         RETURNING *`,
        [data.workspaceId, data.userId],
      );
      return result.rows[0] ?? null;
    });
  }

  async remove(
    workspaceId: UUID,
    userId: UUID,
    data: { reason?: string },
  ): Promise<MembershipRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<MembershipRow>(
        `UPDATE workspace_memberships
         SET status = 'REMOVED', removed_at = NOW(), revocation_reason = $3, updated_at = NOW()
         WHERE workspace_id = $1 AND user_id = $2 AND status = 'ACTIVE'
         RETURNING *`,
        [workspaceId, userId, data.reason ?? null],
      );
      return result.rows[0] ?? null;
    });
  }

  async updateRole(workspaceId: UUID, userId: UUID, newRole: WorkspaceRole): Promise<MembershipRow | null> {
    return this.breaker.execute(async () => {
      const result = await this.pool.query<MembershipRow>(
        `UPDATE workspace_memberships
         SET role = $3, updated_at = NOW()
         WHERE workspace_id = $1 AND user_id = $2 AND status = 'ACTIVE'
         RETURNING *`,
        [workspaceId, userId, newRole],
      );
      return result.rows[0] ?? null;
    });
  }
}

function timingSafeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  return crypto.timingSafeEqual(bufA, bufB);
}
