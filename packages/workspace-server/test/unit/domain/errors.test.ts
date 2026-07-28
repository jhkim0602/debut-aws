import { describe, it, expect } from 'vitest';
import { AppError, ErrorCodes } from '../../../src/domain/errors.js';
import type { RealtimeErrorMessage } from '../../../src/domain/errors.js';

describe('AppError', () => {
  it('constructs with required fields and correct defaults', () => {
    const error = new AppError({
      code: ErrorCodes.REALTIME_UNAUTHORIZED,
      message: 'Not authorized',
    });

    expect(error.code).toBe('REALTIME_UNAUTHORIZED');
    expect(error.message).toBe('Not authorized');
    expect(error.name).toBe('AppError');
    expect(error.retryable).toBe(false);
    expect(error.statusCode).toBe(500);
    expect(error.correlationId).toBeUndefined();
    expect(error.recoverableAction).toBeUndefined();
  });

  it('constructs with all optional fields', () => {
    const cause = new Error('root cause');
    const error = new AppError({
      code: ErrorCodes.CONFLICT_WORKSPACE_FULL,
      message: 'Workspace is full',
      correlationId: 'req-123',
      retryable: true,
      recoverableAction: 'Try again later',
      statusCode: 409,
      cause,
    });

    expect(error.code).toBe('CONFLICT_WORKSPACE_FULL');
    expect(error.correlationId).toBe('req-123');
    expect(error.retryable).toBe(true);
    expect(error.recoverableAction).toBe('Try again later');
    expect(error.statusCode).toBe(409);
    expect(error.cause).toBe(cause);
  });

  it('is instanceof Error', () => {
    const error = new AppError({
      code: ErrorCodes.VALIDATION_BODY_INVALID,
      message: 'Bad body',
    });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AppError);
  });

  it.each([
    [ErrorCodes.REALTIME_UNAUTHORIZED, 'REALTIME_UNAUTHORIZED'],
    [ErrorCodes.ACCESS_RESOURCE_FORBIDDEN, 'ACCESS_RESOURCE_FORBIDDEN'],
    [ErrorCodes.VALIDATION_NOT_FOUND, 'VALIDATION_NOT_FOUND'],
    [ErrorCodes.VALIDATION_BODY_INVALID, 'VALIDATION_BODY_INVALID'],
    [ErrorCodes.CONFLICT_WORKSPACE_FULL, 'CONFLICT_WORKSPACE_FULL'],
    [ErrorCodes.CONFLICT_WORKSPACE_NO_OWNER, 'CONFLICT_WORKSPACE_NO_OWNER'],
    [ErrorCodes.REALTIME_PERSISTENCE_FAILED, 'REALTIME_PERSISTENCE_FAILED'],
    [ErrorCodes.REALTIME_MEMBERSHIP_REVOKED, 'REALTIME_MEMBERSHIP_REVOKED'],
    [ErrorCodes.REALTIME_SERVICE_DEGRADED, 'REALTIME_SERVICE_DEGRADED'],
    [ErrorCodes.REALTIME_DOCUMENT_TOO_LARGE, 'REALTIME_DOCUMENT_TOO_LARGE'],
    [ErrorCodes.REALTIME_VERSION_CONFLICT, 'REALTIME_VERSION_CONFLICT'],
  ])('constructs with error code %s', (code, expected) => {
    const error = new AppError({ code, message: 'test' });
    expect(error.code).toBe(expected);
  });

  it('retryable defaults to false', () => {
    const error = new AppError({
      code: ErrorCodes.REALTIME_PERSISTENCE_FAILED,
      message: 'DB write failed',
    });
    expect(error.retryable).toBe(false);
  });

  it('retryable can be set to true', () => {
    const error = new AppError({
      code: ErrorCodes.REALTIME_SERVICE_DEGRADED,
      message: 'Service degraded',
      retryable: true,
    });
    expect(error.retryable).toBe(true);
  });

  it('statusCode defaults to 500', () => {
    const error = new AppError({
      code: ErrorCodes.REALTIME_UNAUTHORIZED,
      message: 'Unauthorized',
    });
    expect(error.statusCode).toBe(500);
  });

  it('statusCode can be overridden', () => {
    const error = new AppError({
      code: ErrorCodes.REALTIME_UNAUTHORIZED,
      message: 'Unauthorized',
      statusCode: 401,
    });
    expect(error.statusCode).toBe(401);
  });

  describe('toRealtimeErrorMessage', () => {
    it('serializes to RealtimeErrorMessage with correct fields', () => {
      const error = new AppError({
        code: ErrorCodes.REALTIME_DOCUMENT_TOO_LARGE,
        message: 'Document exceeds limit',
        correlationId: 'corr-456',
        retryable: false,
        recoverableAction: 'Reduce document size',
      });

      const msg: RealtimeErrorMessage = error.toRealtimeErrorMessage();

      expect(msg.code).toBe('REALTIME_DOCUMENT_TOO_LARGE');
      expect(msg.message).toBe('Document exceeds limit');
      expect(msg.correlationId).toBe('corr-456');
      expect(msg.retryable).toBe(false);
      expect(msg.recoverableAction).toBe('Reduce document size');
      expect(msg.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    });

    it('serializes undefined correlationId and recoverableAction', () => {
      const error = new AppError({
        code: ErrorCodes.REALTIME_VERSION_CONFLICT,
        message: 'Version conflict',
      });

      const msg = error.toRealtimeErrorMessage();

      expect(msg.correlationId).toBeUndefined();
      expect(msg.recoverableAction).toBeUndefined();
    });
  });
});
