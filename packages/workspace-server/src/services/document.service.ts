import { v4 as uuidv4 } from 'uuid';
import type { UUID, DocumentType } from '../domain/types.js';
import type { DurableDocumentUpdate, PersistedUpdateAck } from '../domain/durable-update.js';
import type { RealtimeContext } from '../domain/realtime-context.js';
import { AppError, ErrorCodes } from '../domain/errors.js';
import type { DocumentRepository, DocumentRow } from '../repositories/document.repository.js';
import { withRetry } from '../infrastructure/retry.js';
import { logger } from '../infrastructure/logger.js';
import { asUUID } from '../domain/types.js';

/** Maximum document size: 5MB */
const MAX_DOCUMENT_SIZE = 5 * 1024 * 1024;

/** CAS retry config: 3 attempts, immediate */
const CAS_RETRY_CONFIG = {
  maxAttempts: 3,
  backoffMs: 50,
  backoffStrategy: 'fixed' as const,
};

export class DocumentService {
  constructor(private readonly documentRepo: DocumentRepository) {}

  async loadDocument(ctx: RealtimeContext, documentId: UUID): Promise<DocumentRow> {
    const doc = await this.documentRepo.findById(documentId);
    if (!doc) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Document not found',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 404,
      });
    }

    if (doc.status === 'DELETED') {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Document has been deleted',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 404,
      });
    }

    // Verify the document belongs to the requested workspace
    if (doc.workspace_id !== ctx.workspaceId) {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Document does not belong to this workspace',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 403,
      });
    }

    return doc;
  }

  async persistDocumentUpdate(
    ctx: RealtimeContext,
    update: DurableDocumentUpdate,
  ): Promise<PersistedUpdateAck> {
    // BR-WC-04: Only OWNER or EDITOR can write
    const role = ctx.principal.role;
    if (role !== 'OWNER' && role !== 'EDITOR') {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Viewers cannot write to documents',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 403,
      });
    }

    // Check idempotency
    const existingLog = await this.documentRepo.findUpdateByIdempotencyKey(update.idempotencyKey);
    if (existingLog) {
      return {
        documentId: update.documentId,
        serverVersion: existingLog.state_version,
        persistedAt: existingLog.persisted_at,
        idempotencyKey: update.idempotencyKey,
      };
    }

    // Verify document exists and is active
    const doc = await this.documentRepo.findById(update.documentId);
    if (!doc || doc.status === 'DELETED') {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Document not found or deleted',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 404,
      });
    }

    // Size check: current size + update size <= 5MB
    const newSize = doc.size_bytes + update.yjsUpdate.length;
    if (newSize > MAX_DOCUMENT_SIZE) {
      throw new AppError({
        code: ErrorCodes.REALTIME_DOCUMENT_TOO_LARGE,
        message: `Document would exceed maximum size of ${MAX_DOCUMENT_SIZE} bytes`,
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 413,
      });
    }

    // CAS persist with retry
    const result = await withRetry(
      async () => {
        const persistResult = await this.documentRepo.persistState(
          update.documentId,
          Buffer.from(update.yjsUpdate),
          update.expectedVersion,
        );

        if (!persistResult) {
          throw new AppError({
            code: ErrorCodes.REALTIME_VERSION_CONFLICT,
            message: 'Version conflict — document was modified concurrently',
            correlationId: ctx.correlationId,
            retryable: true,
            statusCode: 409,
          });
        }

        return persistResult;
      },
      {
        ...CAS_RETRY_CONFIG,
        retryable: (err) => err instanceof AppError && err.code === ErrorCodes.REALTIME_VERSION_CONFLICT,
      },
    );

    // Log the persist for idempotency
    await this.documentRepo.logPersist({
      id: asUUID(uuidv4()),
      documentId: update.documentId,
      idempotencyKey: update.idempotencyKey,
      stateVersion: result.stateVersion,
    });

    logger.info({
      event: 'document_persisted',
      documentId: update.documentId,
      version: result.stateVersion,
      correlationId: ctx.correlationId,
    });

    return {
      documentId: update.documentId,
      serverVersion: result.stateVersion,
      persistedAt: result.persistedAt,
      idempotencyKey: update.idempotencyKey,
    };
  }

  async createDocument(
    workspaceId: UUID,
    userId: UUID,
    name: string,
    type: DocumentType,
  ): Promise<DocumentRow> {
    const doc = await this.documentRepo.create({
      id: asUUID(uuidv4()),
      workspaceId,
      name,
      type,
      createdBy: userId,
    });

    logger.info({
      event: 'document_created',
      documentId: doc.id,
      workspaceId,
      name,
      type,
    });

    return doc;
  }

  async deleteDocument(ctx: RealtimeContext, documentId: UUID): Promise<void> {
    // Only OWNER can delete
    if (ctx.principal.role !== 'OWNER') {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: 'Only workspace owner can delete documents',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 403,
      });
    }

    const deleted = await this.documentRepo.softDelete(documentId);
    if (!deleted) {
      throw new AppError({
        code: ErrorCodes.VALIDATION_NOT_FOUND,
        message: 'Document not found or already deleted',
        correlationId: ctx.correlationId,
        retryable: false,
        statusCode: 404,
      });
    }
  }
}
