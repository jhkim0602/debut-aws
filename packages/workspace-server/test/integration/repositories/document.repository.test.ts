import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DocumentRepository } from '../../../src/repositories/document.repository.js';
import { DatabaseCircuitBreaker } from '../../../src/infrastructure/circuit-breaker.js';
import type { UUID } from '../../../src/domain/types.js';

const DOC_ID = 'doc-uuid-1' as unknown as UUID;
const WS_ID = 'ws-uuid-1' as unknown as UUID;
const USER_ID = 'user-uuid-1' as unknown as UUID;

function createMockPool() {
  const docs: any[] = [];
  const persistLog: any[] = [];

  return {
    query: vi.fn().mockImplementation((sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO workspace_documents')) {
        const row = {
          id: params?.[0],
          workspace_id: params?.[1],
          name: params?.[2],
          type: params?.[3],
          status: 'ACTIVE',
          yjs_state: null,
          state_version: 0,
          size_bytes: 0,
          created_by: params?.[4],
          created_at: new Date(),
          updated_at: null,
          deleted_at: null,
        };
        docs.push(row);
        return { rows: [row] };
      }
      if (sql.includes('SELECT * FROM workspace_documents WHERE id =')) {
        const found = docs.find((d) => d.id === params?.[0]);
        return { rows: found ? [found] : [] };
      }
      if (sql.includes('FROM workspace_documents') && sql.includes('workspace_id')) {
        const found = docs.filter(
          (d) => d.workspace_id === params?.[0] && d.status === 'ACTIVE',
        );
        return { rows: found };
      }
      if (sql.includes('UPDATE workspace_documents') && sql.includes('yjs_state')) {
        const found = docs.find(
          (d) => d.id === params?.[0] && d.state_version === params?.[2],
        );
        if (found) {
          found.yjs_state = params?.[1];
          found.state_version += 1;
          found.size_bytes = params?.[3];
          found.updated_at = new Date();
          return { rows: [{ state_version: found.state_version, updated_at: found.updated_at }] };
        }
        return { rows: [] };
      }
      if (sql.includes("SET status = 'DELETED'")) {
        const found = docs.find((d) => d.id === params?.[0] && d.status === 'ACTIVE');
        if (found) {
          found.status = 'DELETED';
          found.deleted_at = new Date();
          found.updated_at = new Date();
          return { rows: [found] };
        }
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO workspace_persist_log')) {
        persistLog.push({
          id: params?.[0],
          document_id: params?.[1],
          idempotency_key: params?.[2],
          state_version: params?.[3],
          persisted_at: new Date(),
        });
        return { rows: [] };
      }
      if (sql.includes('FROM workspace_persist_log WHERE idempotency_key')) {
        const found = persistLog.find((l) => l.idempotency_key === params?.[0]);
        return { rows: found ? [found] : [] };
      }
      if (sql.includes('SELECT yjs_state')) {
        const found = docs.find((d) => d.id === params?.[0]);
        return { rows: found ? [{ yjs_state: found.yjs_state }] : [] };
      }
      return { rows: [] };
    }),
  };
}

describe('DocumentRepository', () => {
  let repo: DocumentRepository;
  let mockPool: ReturnType<typeof createMockPool>;
  let breaker: DatabaseCircuitBreaker;

  beforeEach(() => {
    mockPool = createMockPool();
    breaker = new DatabaseCircuitBreaker();
    repo = new DocumentRepository(mockPool as any, breaker);
  });

  it('creates a document', async () => {
    const doc = await repo.create({
      id: DOC_ID,
      workspaceId: WS_ID,
      name: 'Test Document',
      type: 'TEXT',
      createdBy: USER_ID,
    });

    expect(doc.id).toBe(DOC_ID);
    expect(doc.name).toBe('Test Document');
    expect(doc.status).toBe('ACTIVE');
    expect(doc.state_version).toBe(0);
  });

  it('findById returns document', async () => {
    await repo.create({ id: DOC_ID, workspaceId: WS_ID, name: 'Doc', type: 'TEXT', createdBy: USER_ID });
    const found = await repo.findById(DOC_ID);
    expect(found).not.toBeNull();
    expect(found!.id).toBe(DOC_ID);
  });

  it('findById returns null for non-existent', async () => {
    const found = await repo.findById('no-such-doc' as unknown as UUID);
    expect(found).toBeNull();
  });

  it('findByWorkspace returns only ACTIVE documents', async () => {
    await repo.create({ id: DOC_ID, workspaceId: WS_ID, name: 'Doc1', type: 'TEXT', createdBy: USER_ID });
    const results = await repo.findByWorkspace(WS_ID);
    expect(results.length).toBe(1);
  });

  it('persistState with CAS succeeds on version match', async () => {
    await repo.create({ id: DOC_ID, workspaceId: WS_ID, name: 'Doc', type: 'TEXT', createdBy: USER_ID });
    const buffer = Buffer.from([1, 2, 3, 4]);
    const result = await repo.persistState(DOC_ID, buffer, 0);
    expect(result).not.toBeNull();
    expect(result!.stateVersion).toBe(1);
  });

  it('persistState with CAS fails on version mismatch', async () => {
    await repo.create({ id: DOC_ID, workspaceId: WS_ID, name: 'Doc', type: 'TEXT', createdBy: USER_ID });
    const buffer = Buffer.from([1, 2, 3]);
    const result = await repo.persistState(DOC_ID, buffer, 99); // wrong version
    expect(result).toBeNull();
  });

  it('idempotency key deduplication', async () => {
    await repo.logPersist({
      id: 'log-1' as unknown as UUID,
      documentId: DOC_ID,
      idempotencyKey: 'key-abc',
      stateVersion: 1,
    });

    const found = await repo.findUpdateByIdempotencyKey('key-abc');
    expect(found).not.toBeNull();
    expect(found!.idempotency_key).toBe('key-abc');
  });

  it('findUpdateByIdempotencyKey returns null for unknown key', async () => {
    const found = await repo.findUpdateByIdempotencyKey('unknown-key');
    expect(found).toBeNull();
  });

  it('softDelete sets status to DELETED', async () => {
    await repo.create({ id: DOC_ID, workspaceId: WS_ID, name: 'Doc', type: 'TEXT', createdBy: USER_ID });
    const deleted = await repo.softDelete(DOC_ID);
    expect(deleted).not.toBeNull();
    expect(deleted!.status).toBe('DELETED');
    expect(deleted!.deleted_at).toBeInstanceOf(Date);
  });

  it('softDelete returns null for already-deleted document', async () => {
    await repo.create({ id: DOC_ID, workspaceId: WS_ID, name: 'Doc', type: 'TEXT', createdBy: USER_ID });
    await repo.softDelete(DOC_ID);
    const secondDelete = await repo.softDelete(DOC_ID);
    expect(secondDelete).toBeNull();
  });
});
