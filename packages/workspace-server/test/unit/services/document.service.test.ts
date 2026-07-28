import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DocumentService } from '../../../src/services/document.service.js';
import { AppError, ErrorCodes } from '../../../src/domain/errors.js';
import type { UUID } from '../../../src/domain/types.js';
import type { RealtimeContext } from '../../../src/domain/realtime-context.js';
import type { DurableDocumentUpdate } from '../../../src/domain/durable-update.js';
import type { DocumentRow, PersistLogRow } from '../../../src/repositories/document.repository.js';

const asUUID = (v: string) => v as unknown as UUID;

const WORKSPACE_ID = asUUID('ws-111');
const USER_ID = asUUID('user-222');
const DOC_ID = asUUID('doc-333');

function makeCtx(overrides: Partial<RealtimeContext> = {}): RealtimeContext {
  return {
    principal: {
      subject: 'cognito-sub',
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      role: 'OWNER',
      connectionId: 'conn-1',
      socketId: 'sock-1',
      connectedAt: new Date(),
      tokenExpiresAt: new Date(Date.now() + 3600000),
      email: 'user@test.com',
    },
    correlationId: 'corr-123',
    workspaceId: WORKSPACE_ID,
    receivedAt: new Date(),
    ...overrides,
  };
}

function makeDocumentRow(overrides: Partial<DocumentRow> = {}): DocumentRow {
  return {
    id: DOC_ID,
    workspace_id: WORKSPACE_ID,
    name: 'Test Document',
    type: 'TEXT',
    status: 'ACTIVE',
    yjs_state: null,
    state_version: 1,
    size_bytes: 100,
    created_by: USER_ID,
    created_at: new Date(),
    updated_at: null,
    deleted_at: null,
    ...overrides,
  };
}

describe('DocumentService', () => {
  let documentRepo: {
    findById: ReturnType<typeof vi.fn>;
    findUpdateByIdempotencyKey: ReturnType<typeof vi.fn>;
    persistState: ReturnType<typeof vi.fn>;
    logPersist: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    softDelete: ReturnType<typeof vi.fn>;
  };
  let service: DocumentService;

  beforeEach(() => {
    documentRepo = {
      findById: vi.fn(),
      findUpdateByIdempotencyKey: vi.fn(),
      persistState: vi.fn(),
      logPersist: vi.fn(),
      create: vi.fn(),
      softDelete: vi.fn(),
    };
    service = new DocumentService(documentRepo as any);
  });

  describe('loadDocument()', () => {
    it('returns document for valid request', async () => {
      const doc = makeDocumentRow();
      documentRepo.findById.mockResolvedValue(doc);

      const result = await service.loadDocument(makeCtx(), DOC_ID);

      expect(result).toEqual(doc);
      expect(documentRepo.findById).toHaveBeenCalledWith(DOC_ID);
    });

    it('rejects deleted documents', async () => {
      documentRepo.findById.mockResolvedValue(makeDocumentRow({ status: 'DELETED' }));

      await expect(service.loadDocument(makeCtx(), DOC_ID)).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Document has been deleted',
      });
    });

    it('rejects cross-workspace access', async () => {
      const otherWorkspace = asUUID('other-ws-999');
      documentRepo.findById.mockResolvedValue(makeDocumentRow({ workspace_id: otherWorkspace }));

      await expect(service.loadDocument(makeCtx(), DOC_ID)).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Document does not belong to this workspace',
      });
    });

    it('rejects when document not found', async () => {
      documentRepo.findById.mockResolvedValue(null);

      await expect(service.loadDocument(makeCtx(), DOC_ID)).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Document not found',
      });
    });
  });

  describe('persistDocumentUpdate()', () => {
    const makeUpdate = (overrides: Partial<DurableDocumentUpdate> = {}): DurableDocumentUpdate => ({
      documentId: DOC_ID,
      yjsUpdate: new Uint8Array([1, 2, 3, 4]),
      clientSequence: 1,
      idempotencyKey: 'idem-key-1',
      expectedVersion: 1,
      ...overrides,
    });

    it('persists with OWNER role (pass)', async () => {
      const ctx = makeCtx({ principal: { ...makeCtx().principal, role: 'OWNER' } });
      documentRepo.findUpdateByIdempotencyKey.mockResolvedValue(null);
      documentRepo.findById.mockResolvedValue(makeDocumentRow({ size_bytes: 100 }));
      documentRepo.persistState.mockResolvedValue({ stateVersion: 2, persistedAt: new Date() });
      documentRepo.logPersist.mockResolvedValue(undefined);

      const ack = await service.persistDocumentUpdate(ctx, makeUpdate());

      expect(ack.documentId).toBe(DOC_ID);
      expect(ack.serverVersion).toBe(2);
      expect(ack.idempotencyKey).toBe('idem-key-1');
    });

    it('persists with EDITOR role (pass)', async () => {
      const ctx = makeCtx({ principal: { ...makeCtx().principal, role: 'EDITOR' } });
      documentRepo.findUpdateByIdempotencyKey.mockResolvedValue(null);
      documentRepo.findById.mockResolvedValue(makeDocumentRow({ size_bytes: 100 }));
      documentRepo.persistState.mockResolvedValue({ stateVersion: 2, persistedAt: new Date() });
      documentRepo.logPersist.mockResolvedValue(undefined);

      const ack = await service.persistDocumentUpdate(ctx, makeUpdate());

      expect(ack.serverVersion).toBe(2);
    });

    it('rejects with VIEWER role', async () => {
      const ctx = makeCtx({ principal: { ...makeCtx().principal, role: 'VIEWER' } });

      await expect(service.persistDocumentUpdate(ctx, makeUpdate())).rejects.toMatchObject({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Viewers cannot write to documents',
      });
    });

    it('returns existing ack for duplicate idempotencyKey', async () => {
      const persistedAt = new Date('2024-01-01T00:00:00Z');
      const existingLog: PersistLogRow = {
        id: asUUID('log-1'),
        document_id: DOC_ID,
        idempotency_key: 'idem-key-1',
        state_version: 5,
        persisted_at: persistedAt,
      };
      documentRepo.findUpdateByIdempotencyKey.mockResolvedValue(existingLog);

      const ack = await service.persistDocumentUpdate(makeCtx(), makeUpdate());

      expect(ack).toEqual({
        documentId: DOC_ID,
        serverVersion: 5,
        persistedAt,
        idempotencyKey: 'idem-key-1',
      });
      expect(documentRepo.persistState).not.toHaveBeenCalled();
    });

    it('retries on CAS version conflict', async () => {
      const ctx = makeCtx();
      documentRepo.findUpdateByIdempotencyKey.mockResolvedValue(null);
      documentRepo.findById.mockResolvedValue(makeDocumentRow({ size_bytes: 100 }));
      // First call fails (conflict), second succeeds
      documentRepo.persistState
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ stateVersion: 4, persistedAt: new Date() });
      documentRepo.logPersist.mockResolvedValue(undefined);

      const ack = await service.persistDocumentUpdate(ctx, makeUpdate());

      expect(ack.serverVersion).toBe(4);
      expect(documentRepo.persistState).toHaveBeenCalledTimes(3);
    });

    it('rejects when update would exceed 5MB size quota', async () => {
      const ctx = makeCtx();
      documentRepo.findUpdateByIdempotencyKey.mockResolvedValue(null);
      // Document already at 5MB - 10 bytes
      documentRepo.findById.mockResolvedValue(makeDocumentRow({ size_bytes: 5 * 1024 * 1024 - 10 }));

      // Update of 100 bytes would exceed 5MB
      const bigUpdate = makeUpdate({ yjsUpdate: new Uint8Array(100) });

      await expect(service.persistDocumentUpdate(ctx, bigUpdate)).rejects.toMatchObject({
        code: ErrorCodes.REALTIME_DOCUMENT_TOO_LARGE,
        statusCode: 413,
      });
    });

    it('rejects when document is deleted', async () => {
      const ctx = makeCtx();
      documentRepo.findUpdateByIdempotencyKey.mockResolvedValue(null);
      documentRepo.findById.mockResolvedValue(makeDocumentRow({ status: 'DELETED' }));

      await expect(service.persistDocumentUpdate(ctx, makeUpdate())).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Document not found or deleted',
      });
    });

    it('rejects when document not found for persist', async () => {
      const ctx = makeCtx();
      documentRepo.findUpdateByIdempotencyKey.mockResolvedValue(null);
      documentRepo.findById.mockResolvedValue(null);

      await expect(service.persistDocumentUpdate(ctx, makeUpdate())).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
      });
    });
  });

  describe('createDocument()', () => {
    it('creates a new document', async () => {
      const createdDoc = makeDocumentRow({ state_version: 0, size_bytes: 0 });
      documentRepo.create.mockResolvedValue(createdDoc);

      const result = await service.createDocument(WORKSPACE_ID, USER_ID, 'New Doc', 'TEXT');

      expect(result).toEqual(createdDoc);
      expect(documentRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: WORKSPACE_ID,
          name: 'New Doc',
          type: 'TEXT',
          createdBy: USER_ID,
        }),
      );
    });

    it('creates document with WHITEBOARD type', async () => {
      const createdDoc = makeDocumentRow({ type: 'WHITEBOARD' });
      documentRepo.create.mockResolvedValue(createdDoc);

      const result = await service.createDocument(WORKSPACE_ID, USER_ID, 'Board', 'WHITEBOARD');

      expect(result.type).toBe('WHITEBOARD');
    });
  });
});
