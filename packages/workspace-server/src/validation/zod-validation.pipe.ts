import type { ZodSchema, ZodError } from 'zod';
import { AppError, ErrorCodes } from '../domain/errors.js';

/**
 * Validates a payload against a Zod schema.
 * Returns the validated (parsed) data or throws an AppError.
 */
export function validatePayload<T>(schema: ZodSchema<T>, payload: unknown, correlationId?: string): T {
  const result = schema.safeParse(payload);
  if (result.success) {
    return result.data;
  }
  const zodError: ZodError = result.error;
  const firstIssue = zodError.issues[0];
  const message = firstIssue
    ? `${firstIssue.path.join('.')}: ${firstIssue.message}`
    : 'Validation failed';

  throw new AppError({
    code: ErrorCodes.VALIDATION_BODY_INVALID,
    message,
    correlationId,
    retryable: false,
    statusCode: 400,
  });
}
