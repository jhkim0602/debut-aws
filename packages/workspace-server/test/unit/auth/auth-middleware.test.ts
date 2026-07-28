import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAuthMiddleware } from '../../../src/auth/auth.middleware.js';
import type { PrincipalVerifierPort, VerifyResult } from '../../../src/ports/principal-verifier.port.js';
import type { UsersStatusPort } from '../../../src/ports/users-status.port.js';
import { AppError, ErrorCodes } from '../../../src/domain/errors.js';

// Mock uuid to produce deterministic connectionId
vi.mock('uuid', () => ({
  v4: vi.fn().mockReturnValue('mock-conn-id'),
}));

// --- Helpers ---

function createMockSocket(overrides: Record<string, any> = {}) {
  return {
    id: 'socket-123',
    data: {},
    handshake: {
      auth: {},
      query: {},
      address: '127.0.0.1',
      ...overrides.handshake,
    },
    connected: true,
    emit: vi.fn(),
    disconnect: vi.fn(),
    ...overrides,
  } as any;
}

function createMockVerifier(result?: VerifyResult): PrincipalVerifierPort {
  return {
    verify: vi.fn().mockResolvedValue(
      result ?? {
        success: true,
        claims: {
          subject: 'user-sub-1',
          email: 'test@example.com',
          tokenExpiresAt: new Date(Date.now() + 3600_000),
        },
      },
    ),
  };
}

function createMockUsersStatus(status: string = 'ACTIVE'): UsersStatusPort {
  return {
    getStatus: vi.fn().mockResolvedValue(status),
  };
}

describe('createAuthMiddleware', () => {
  let verifier: PrincipalVerifierPort;
  let usersStatus: UsersStatusPort;
  let next: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    verifier = createMockVerifier();
    usersStatus = createMockUsersStatus('ACTIVE');
    next = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('attaches principal to socket.data on successful handshake', async () => {
    const socket = createMockSocket({
      handshake: { auth: { token: 'valid-jwt' }, query: {}, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(verifier, usersStatus);

    await middleware(socket, next);

    expect(next).toHaveBeenCalledWith();
    expect(socket.data.principal).toBeDefined();
    expect(socket.data.principal.subject).toBe('user-sub-1');
    expect(socket.data.principal.email).toBe('test@example.com');
    expect(socket.data.principal.connectionId).toBe('mock-conn-id');
    expect(socket.data.principal.socketId).toBe('socket-123');
    expect(socket.data.principal.workspaceId).toBeNull();
    expect(socket.data.principal.role).toBeNull();
  });

  it('calls next with error when no token is present', async () => {
    const socket = createMockSocket({
      handshake: { auth: {}, query: {}, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(verifier, usersStatus);

    await middleware(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe('Authentication token required');
  });

  it('calls next with error when verification fails', async () => {
    const failVerifier = createMockVerifier({
      success: false,
      error: new AppError({
        code: ErrorCodes.REALTIME_UNAUTHORIZED,
        message: 'Invalid signature',
        retryable: false,
        statusCode: 401,
      }),
    });
    const socket = createMockSocket({
      handshake: { auth: { token: 'bad-jwt' }, query: {}, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(failVerifier, usersStatus);

    await middleware(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe('Invalid signature');
  });

  it('rejects inactive account with error', async () => {
    const inactiveStatus = createMockUsersStatus('INACTIVE');
    const socket = createMockSocket({
      handshake: { auth: { token: 'valid-jwt' }, query: {}, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(verifier, inactiveStatus);

    await middleware(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe('Account is not active');
  });

  it('extracts token from auth.token', async () => {
    const socket = createMockSocket({
      handshake: { auth: { token: 'auth-token-value' }, query: {}, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(verifier, usersStatus);

    await middleware(socket, next);

    expect(verifier.verify).toHaveBeenCalledWith('auth-token-value');
  });

  it('extracts token from query.token as fallback', async () => {
    const socket = createMockSocket({
      handshake: { auth: {}, query: { token: 'query-token-value' }, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(verifier, usersStatus);

    await middleware(socket, next);

    expect(verifier.verify).toHaveBeenCalledWith('query-token-value');
  });

  it('prefers auth.token over query.token', async () => {
    const socket = createMockSocket({
      handshake: {
        auth: { token: 'preferred-auth' },
        query: { token: 'fallback-query' },
        address: '127.0.0.1',
      },
    });
    const middleware = createAuthMiddleware(verifier, usersStatus);

    await middleware(socket, next);

    expect(verifier.verify).toHaveBeenCalledWith('preferred-auth');
  });

  it('calls next with generic error when verifier throws unexpectedly', async () => {
    const throwingVerifier: PrincipalVerifierPort = {
      verify: vi.fn().mockRejectedValue(new Error('Network timeout')),
    };
    const socket = createMockSocket({
      handshake: { auth: { token: 'valid' }, query: {}, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(throwingVerifier, usersStatus);

    await middleware(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe('Authentication failed');
  });

  it('checks user status using the subject from verified claims', async () => {
    const socket = createMockSocket({
      handshake: { auth: { token: 'valid-jwt' }, query: {}, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(verifier, usersStatus);

    await middleware(socket, next);

    expect(usersStatus.getStatus).toHaveBeenCalledWith('user-sub-1');
  });

  it('rejects deleted account with error', async () => {
    const deletedStatus = createMockUsersStatus('DELETED');
    const socket = createMockSocket({
      handshake: { auth: { token: 'valid-jwt' }, query: {}, address: '127.0.0.1' },
    });
    const middleware = createAuthMiddleware(verifier, deletedStatus);

    await middleware(socket, next);

    expect(next).toHaveBeenCalledWith(expect.any(Error));
    expect(next.mock.calls[0][0].message).toBe('Account is not active');
  });
});
