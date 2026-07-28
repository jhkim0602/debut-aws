import type { WorkspaceRole } from '../domain/types.js';
import type { AuthenticatedSocket } from './auth.middleware.js';
import { AppError, ErrorCodes } from '../domain/errors.js';

/**
 * Authorization guard for workspace operations.
 * Checks that the socket has a principal, is in a workspace, and has required role.
 */
export function authorizeWorkspaceAccess(
  socket: AuthenticatedSocket,
  requiredRoles?: WorkspaceRole[],
): void {
  const principal = socket.data?.principal;

  if (!principal) {
    throw new AppError({
      code: ErrorCodes.REALTIME_UNAUTHORIZED,
      message: 'Not authenticated',
      retryable: false,
      statusCode: 401,
    });
  }

  if (!principal.workspaceId) {
    throw new AppError({
      code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
      message: 'Not in a workspace. Call workspace.join first.',
      retryable: false,
      statusCode: 403,
    });
  }

  if (!principal.role) {
    throw new AppError({
      code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
      message: 'No role assigned',
      retryable: false,
      statusCode: 403,
    });
  }

  // If specific roles are required, check membership
  if (requiredRoles && requiredRoles.length > 0) {
    if (!requiredRoles.includes(principal.role)) {
      throw new AppError({
        code: ErrorCodes.ACCESS_RESOURCE_FORBIDDEN,
        message: `Requires one of: ${requiredRoles.join(', ')}`,
        retryable: false,
        statusCode: 403,
      });
    }
  }
}
