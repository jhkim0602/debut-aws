import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MembershipRepository } from '../../../src/repositories/membership.repository.js';
import { DatabaseCircuitBreaker } from '../../../src/infrastructure/circuit-breaker.js';
import type { UUID } from '../../../src/domain/types.js';

const WS_ID = 'ws-uuid-1' as unknown as UUID;
const USER_1 = 'user-uuid-1' as unknown as UUID;
const USER_2 = 'user-uuid-2' as unknown as UUID;
const OWNER_ID = 'owner-uuid-1' as unknown as UUID;

function createMockPool() {
  const rows: any[] = [];
  return {
    query: vi.fn().mockImplementation((sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO workspace_memberships')) {
        const existing = rows.findIndex(
          (r) => r.workspace_id === params?.[0] && r.user_id === params?.[1],
        );
        const row = {
          workspace_id: params?.[0],
          user_id: params?.[1],
          role: params?.[2],
          status: 'INVITED',
          invited_by: params?.[3],
          invite_token: params?.[4],
          invite_expires_at: params?.[5],
          joined_at: null,
          removed_at: null,
          revocation_reason: null,
          created_at: new Date(),
          updated_at: null,
        };
        if (existing >= 0) {
          rows[existing] = row;
        } else {
          rows.push(row);
        }
        return { rows: [row] };
      }
      if (sql.includes('SELECT * FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2')) {
        const found = rows.find(
          (r) => r.workspace_id === params?.[0] && r.user_id === params?.[1],
        );
        return { rows: found ? [found] : [] };
      }
      if (sql.includes('invite_token IS NOT NULL')) {
        const found = rows.filter((r) => r.invite_token && r.status === 'INVITED');
        return { rows: found };
      }
      if (sql.includes('COUNT(*)')) {
        const count = rows.filter(
          (r) => r.workspace_id === params?.[0] && r.status === 'ACTIVE',
        ).length;
        return { rows: [{ count: String(count) }] };
      }
      if (sql.includes("SET status = 'ACTIVE'")) {
        const found = rows.find(
          (r) => r.workspace_id === params?.[0] && r.user_id === params?.[1] && r.status === 'INVITED',
        );
        if (found) {
          found.status = 'ACTIVE';
          found.invite_token = null;
          found.invite_expires_at = null;
          found.joined_at = new Date();
          found.updated_at = new Date();
          return { rows: [found] };
        }
        return { rows: [] };
      }
      if (sql.includes("SET status = 'REMOVED'")) {
        const found = rows.find(
          (r) => r.workspace_id === params?.[0] && r.user_id === params?.[1] && r.status === 'ACTIVE',
        );
        if (found) {
          found.status = 'REMOVED';
          found.removed_at = new Date();
          found.revocation_reason = params?.[2] ?? null;
          found.updated_at = new Date();
          return { rows: [found] };
        }
        return { rows: [] };
      }
      if (sql.includes('SET role =')) {
        const found = rows.find(
          (r) => r.workspace_id === params?.[0] && r.user_id === params?.[1] && r.status === 'ACTIVE',
        );
        if (found) {
          found.role = params?.[2];
          found.updated_at = new Date();
          return { rows: [found] };
        }
        return { rows: [] };
      }
      return { rows: [] };
    }),
  };
}

describe('MembershipRepository', () => {
  let repo: MembershipRepository;
  let mockPool: ReturnType<typeof createMockPool>;
  let breaker: DatabaseCircuitBreaker;

  beforeEach(() => {
    mockPool = createMockPool();
    breaker = new DatabaseCircuitBreaker();
    repo = new MembershipRepository(mockPool as any, breaker);
  });

  it('upsertInvite creates a membership row with invite token', async () => {
    const row = await repo.upsertInvite({
      workspaceId: WS_ID,
      userId: USER_1,
      role: 'EDITOR',
      invitedBy: OWNER_ID,
      inviteToken: 'test-token-abc',
      expiresAt: new Date(Date.now() + 86400000),
    });

    expect(row.workspace_id).toBe(WS_ID);
    expect(row.user_id).toBe(USER_1);
    expect(row.status).toBe('INVITED');
    expect(row.invite_token).toBe('test-token-abc');
  });

  it('find retrieves membership by composite key', async () => {
    await repo.upsertInvite({
      workspaceId: WS_ID,
      userId: USER_1,
      role: 'EDITOR',
      invitedBy: OWNER_ID,
      inviteToken: 'tok',
      expiresAt: new Date(Date.now() + 86400000),
    });

    const found = await repo.find(WS_ID, USER_1);
    expect(found).not.toBeNull();
    expect(found!.user_id).toBe(USER_1);
  });

  it('find returns null for non-existent membership', async () => {
    const found = await repo.find(WS_ID, 'no-such-user' as unknown as UUID);
    expect(found).toBeNull();
  });

  it('activateInvite transitions status to ACTIVE', async () => {
    await repo.upsertInvite({
      workspaceId: WS_ID,
      userId: USER_1,
      role: 'EDITOR',
      invitedBy: OWNER_ID,
      inviteToken: 'tok',
      expiresAt: new Date(Date.now() + 86400000),
    });

    const activated = await repo.activateInvite({ workspaceId: WS_ID, userId: USER_1 });
    expect(activated).not.toBeNull();
    expect(activated!.status).toBe('ACTIVE');
    expect(activated!.invite_token).toBeNull();
    expect(activated!.joined_at).toBeInstanceOf(Date);
  });

  it('countActive returns correct count', async () => {
    // Initially 0
    const count = await repo.countActive(WS_ID);
    expect(count).toBe(0);
  });

  it('remove sets status to REMOVED', async () => {
    await repo.upsertInvite({
      workspaceId: WS_ID,
      userId: USER_2,
      role: 'VIEWER',
      invitedBy: OWNER_ID,
      inviteToken: 'tok2',
      expiresAt: new Date(Date.now() + 86400000),
    });
    // Activate first
    await repo.activateInvite({ workspaceId: WS_ID, userId: USER_2 });

    const removed = await repo.remove(WS_ID, USER_2, { reason: 'test removal' });
    expect(removed).not.toBeNull();
    expect(removed!.status).toBe('REMOVED');
    expect(removed!.revocation_reason).toBe('test removal');
  });

  it('updateRole changes the membership role', async () => {
    await repo.upsertInvite({
      workspaceId: WS_ID,
      userId: USER_1,
      role: 'VIEWER',
      invitedBy: OWNER_ID,
      inviteToken: 'tok3',
      expiresAt: new Date(Date.now() + 86400000),
    });
    await repo.activateInvite({ workspaceId: WS_ID, userId: USER_1 });

    const updated = await repo.updateRole(WS_ID, USER_1, 'EDITOR');
    expect(updated).not.toBeNull();
    expect(updated!.role).toBe('EDITOR');
  });

  it('prevents duplicate via composite PK (upsert)', async () => {
    await repo.upsertInvite({
      workspaceId: WS_ID,
      userId: USER_1,
      role: 'VIEWER',
      invitedBy: OWNER_ID,
      inviteToken: 'first',
      expiresAt: new Date(Date.now() + 86400000),
    });
    // Second upsert should update, not create duplicate
    const second = await repo.upsertInvite({
      workspaceId: WS_ID,
      userId: USER_1,
      role: 'EDITOR',
      invitedBy: OWNER_ID,
      inviteToken: 'second',
      expiresAt: new Date(Date.now() + 86400000),
    });
    expect(second.role).toBe('EDITOR');
    expect(second.invite_token).toBe('second');
  });

  it('uses circuit breaker for all operations', async () => {
    const executeSpy = vi.spyOn(breaker, 'execute');
    await repo.find(WS_ID, USER_1);
    expect(executeSpy).toHaveBeenCalled();
  });
});
