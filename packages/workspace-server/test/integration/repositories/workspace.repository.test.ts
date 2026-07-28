import { describe, it, expect, beforeEach, vi } from 'vitest';
import { WorkspaceRepository } from '../../../src/repositories/workspace.repository.js';
import { DatabaseCircuitBreaker } from '../../../src/infrastructure/circuit-breaker.js';
import type { UUID } from '../../../src/domain/types.js';

/**
 * Integration tests for WorkspaceRepository.
 * Uses a mock pg.Pool since real DB requires infrastructure.
 * In CI, these would run against a test database.
 */

const TEST_WORKSPACE_ID = 'ws-uuid-1' as unknown as UUID;
const TEST_OWNER_ID = 'owner-uuid-1' as unknown as UUID;

function createMockPool() {
  const rows: any[] = [];
  return {
    query: vi.fn().mockImplementation((sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO workspaces')) {
        const row = {
          id: params?.[0] ?? TEST_WORKSPACE_ID,
          owner_id: params?.[1] ?? TEST_OWNER_ID,
          name: params?.[2] ?? 'Test',
          description: params?.[3] ?? null,
          max_members: params?.[4] ?? 10,
          status: 'ACTIVE',
          settings: {},
          created_at: new Date(),
          updated_at: null,
          archived_at: null,
          deleted_at: null,
        };
        rows.push(row);
        return { rows: [row] };
      }
      if (sql.includes('SELECT * FROM workspaces WHERE id =')) {
        const found = rows.find((r) => r.id === params?.[0]);
        return { rows: found ? [found] : [] };
      }
      if (sql.includes('SELECT * FROM workspaces WHERE owner_id =')) {
        const ownerRows = rows.filter((r) => r.owner_id === params?.[0]);
        return { rows: ownerRows };
      }
      if (sql.includes('UPDATE workspaces') && sql.includes('status')) {
        const found = rows.find((r) => r.id === params?.[0]);
        if (found) {
          found.status = params?.[1];
          found.archived_at = params?.[2];
          found.deleted_at = params?.[3];
          found.updated_at = new Date();
          return { rows: [found] };
        }
        return { rows: [] };
      }
      if (sql.includes('UPDATE workspaces') && sql.includes('settings')) {
        const found = rows.find((r) => r.id === params?.[0]);
        if (found) {
          found.settings = JSON.parse(params?.[1]);
          found.updated_at = new Date();
          return { rows: [found] };
        }
        return { rows: [] };
      }
      return { rows: [] };
    }),
    connect: vi.fn(),
    end: vi.fn(),
  };
}

describe('WorkspaceRepository', () => {
  let repo: WorkspaceRepository;
  let mockPool: ReturnType<typeof createMockPool>;
  let breaker: DatabaseCircuitBreaker;

  beforeEach(() => {
    mockPool = createMockPool();
    breaker = new DatabaseCircuitBreaker();
    repo = new WorkspaceRepository(mockPool as any, breaker);
  });

  it('creates a workspace and returns it', async () => {
    const result = await repo.create({
      id: TEST_WORKSPACE_ID,
      ownerId: TEST_OWNER_ID,
      name: 'My Workspace',
      description: 'Test workspace',
      maxMembers: 10,
    });

    expect(result.id).toBe(TEST_WORKSPACE_ID);
    expect(result.name).toBe('My Workspace');
    expect(result.status).toBe('ACTIVE');
  });

  it('findById returns workspace', async () => {
    await repo.create({ id: TEST_WORKSPACE_ID, ownerId: TEST_OWNER_ID, name: 'Test' });
    const found = await repo.findById(TEST_WORKSPACE_ID);
    expect(found).not.toBeNull();
    expect(found!.id).toBe(TEST_WORKSPACE_ID);
  });

  it('findById returns null for non-existent', async () => {
    const found = await repo.findById('non-existent' as unknown as UUID);
    expect(found).toBeNull();
  });

  it('findByOwner returns workspaces for owner', async () => {
    await repo.create({ id: TEST_WORKSPACE_ID, ownerId: TEST_OWNER_ID, name: 'Ws1' });
    const results = await repo.findByOwner(TEST_OWNER_ID);
    expect(results.length).toBeGreaterThan(0);
  });

  it('updateStatus transitions workspace to ARCHIVED', async () => {
    await repo.create({ id: TEST_WORKSPACE_ID, ownerId: TEST_OWNER_ID, name: 'Test' });
    const updated = await repo.updateStatus(TEST_WORKSPACE_ID, 'ARCHIVED', {
      archivedAt: new Date(),
    });
    expect(updated).not.toBeNull();
    expect(updated!.status).toBe('ARCHIVED');
  });

  it('updateStatus transitions workspace to DELETED', async () => {
    await repo.create({ id: TEST_WORKSPACE_ID, ownerId: TEST_OWNER_ID, name: 'Test' });
    const updated = await repo.updateStatus(TEST_WORKSPACE_ID, 'DELETED', {
      deletedAt: new Date(),
    });
    expect(updated).not.toBeNull();
    expect(updated!.status).toBe('DELETED');
  });

  it('updateSettings updates workspace settings', async () => {
    await repo.create({ id: TEST_WORKSPACE_ID, ownerId: TEST_OWNER_ID, name: 'Test' });
    const updated = await repo.updateSettings(TEST_WORKSPACE_ID, { viewerCanChat: true });
    expect(updated).not.toBeNull();
  });

  it('uses circuit breaker for all queries', async () => {
    const executeSpy = vi.spyOn(breaker, 'execute');
    await repo.findById(TEST_WORKSPACE_ID);
    expect(executeSpy).toHaveBeenCalled();
  });
});
