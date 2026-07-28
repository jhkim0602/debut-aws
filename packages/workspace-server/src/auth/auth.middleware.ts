import { v4 as uuidv4 } from 'uuid';
import type { Socket } from 'socket.io';
import type { PrincipalVerifierPort } from '../ports/principal-verifier.port.js';
import type { UsersStatusPort } from '../ports/users-status.port.js';
import type { RealtimePrincipal } from '../domain/realtime-principal.js';
import { AppError, ErrorCodes } from '../domain/errors.js';
import { asUUID } from '../domain/types.js';
import { securityLogger } from '../infrastructure/logger.js';

export interface AuthenticatedSocket extends Socket {
  data: {
    principal: RealtimePrincipal;
  };
}

/**
 * Creates Socket.IO authentication middleware.
 * Extracts token, verifies via PrincipalVerifierPort, checks user status,
 * constructs RealtimePrincipal, attaches to socket.data.
 */
export function createAuthMiddleware(
  verifier: PrincipalVerifierPort,
  usersStatus: UsersStatusPort,
) {
  return async (socket: Socket, next: (err?: Error) => void) => {
    try {
      // Extract token from multiple locations
      const token = extractToken(socket);
      if (!token) {
        securityLogger.warn({
          event: 'auth_failure',
          reason: 'no_token',
          socketId: socket.id,
          ip: socket.handshake.address,
        });
        return next(new Error('Authentication token required'));
      }

      // Verify JWT
      const result = await verifier.verify(token);
      if (!result.success) {
        securityLogger.warn({
          event: 'auth_failure',
          reason: 'invalid_token',
          socketId: socket.id,
          ip: socket.handshake.address,
        });
        return next(new Error(result.error.message));
      }

      // Check user account status
      const status = await usersStatus.getStatus(result.claims.subject);
      if (status !== 'ACTIVE') {
        securityLogger.warn({
          event: 'auth_failure',
          reason: 'inactive_account',
          subject: result.claims.subject,
          status,
          socketId: socket.id,
        });
        return next(new Error('Account is not active'));
      }

      // Construct principal
      const principal: RealtimePrincipal = {
        subject: result.claims.subject,
        userId: asUUID(result.claims.subject), // sub is userId in our system
        email: result.claims.email,
        workspaceId: null,
        role: null,
        connectionId: uuidv4(),
        socketId: socket.id,
        connectedAt: new Date(),
        tokenExpiresAt: result.claims.tokenExpiresAt,
      };

      // Attach to socket
      socket.data = { principal };

      securityLogger.info({
        event: 'auth_success',
        subject: principal.subject,
        socketId: socket.id,
      });

      // Schedule token expiry disconnect (60s after expiration)
      const expiresIn = principal.tokenExpiresAt.getTime() - Date.now() + 60_000;
      if (expiresIn > 0) {
        setTimeout(() => {
          if (socket.connected) {
            securityLogger.info({
              event: 'token_expiry_disconnect',
              subject: principal.subject,
              socketId: socket.id,
            });
            socket.emit('error', {
              code: ErrorCodes.REALTIME_UNAUTHORIZED,
              message: 'Token expired',
              retryable: true,
              recoverableAction: 'Reconnect with a fresh token',
            });
            socket.disconnect(true);
          }
        }, expiresIn);
      }

      next();
    } catch (error) {
      securityLogger.error({
        event: 'auth_error',
        error: error instanceof Error ? error.message : 'Unknown error',
        socketId: socket.id,
      });
      next(new Error('Authentication failed'));
    }
  };
}

function extractToken(socket: Socket): string | null {
  // Priority: auth.token > handshake.auth.token > query.token
  const auth = socket.handshake.auth as Record<string, unknown> | undefined;
  if (auth?.token && typeof auth.token === 'string') {
    return auth.token;
  }
  const query = socket.handshake.query as Record<string, unknown> | undefined;
  if (query?.token && typeof query.token === 'string') {
    return query.token;
  }
  return null;
}
