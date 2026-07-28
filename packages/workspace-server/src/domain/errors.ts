export const ErrorCodes = {
  REALTIME_UNAUTHORIZED: 'REALTIME_UNAUTHORIZED',
  ACCESS_RESOURCE_FORBIDDEN: 'ACCESS_RESOURCE_FORBIDDEN',
  VALIDATION_NOT_FOUND: 'VALIDATION_NOT_FOUND',
  VALIDATION_BODY_INVALID: 'VALIDATION_BODY_INVALID',
  CONFLICT_WORKSPACE_FULL: 'CONFLICT_WORKSPACE_FULL',
  CONFLICT_WORKSPACE_NO_OWNER: 'CONFLICT_WORKSPACE_NO_OWNER',
  REALTIME_PERSISTENCE_FAILED: 'REALTIME_PERSISTENCE_FAILED',
  REALTIME_MEMBERSHIP_REVOKED: 'REALTIME_MEMBERSHIP_REVOKED',
  REALTIME_SERVICE_DEGRADED: 'REALTIME_SERVICE_DEGRADED',
  REALTIME_DOCUMENT_TOO_LARGE: 'REALTIME_DOCUMENT_TOO_LARGE',
  REALTIME_VERSION_CONFLICT: 'REALTIME_VERSION_CONFLICT',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly correlationId: string | undefined;
  public readonly retryable: boolean;
  public readonly recoverableAction: string | undefined;
  public readonly statusCode: number;

  constructor(params: {
    code: ErrorCode;
    message: string;
    correlationId?: string;
    retryable?: boolean;
    recoverableAction?: string;
    statusCode?: number;
    cause?: unknown;
  }) {
    super(params.message);
    this.name = 'AppError';
    this.code = params.code;
    this.correlationId = params.correlationId;
    this.retryable = params.retryable ?? false;
    this.recoverableAction = params.recoverableAction;
    this.statusCode = params.statusCode ?? 500;
    if (params.cause) {
      this.cause = params.cause;
    }
  }

  toRealtimeErrorMessage(): RealtimeErrorMessage {
    return {
      code: this.code,
      message: this.message,
      correlationId: this.correlationId,
      retryable: this.retryable,
      recoverableAction: this.recoverableAction,
      timestamp: new Date().toISOString(),
    };
  }
}

export interface RealtimeErrorMessage {
  code: ErrorCode;
  message: string;
  correlationId: string | undefined;
  retryable: boolean;
  recoverableAction: string | undefined;
  timestamp: string;
}
