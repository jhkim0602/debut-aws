import { describe, it, expect } from 'vitest';
import { authorizeWorkspaceAccess } from '../../../src/auth/workspace-authorization.guard.js';
import type { AuthenticatedSocket } from '../../../src/auth/auth.middleware.js';
import type { RealtimePrincipal } from '../../../src/domain/realtime-principal.js';
import type { UUID, WorkspaceRole } from '../../../src/domain/types.js';
import { AppError, ErrorCodes } from '../../../src/domain/errors.js';

// --- Helpers ---

function makeUUID(val: string): UUID {
  return val as unknown as UUID;
}

function makePrincipal(overrides: Partial<RealtimePrincipal> = {}): RealtimePrincipal {
  return {
    subject: 'sub-1',
    userId: makeUUID('user-1'),
    email: 'test@example.com',
    workspaceId: makeUUID('ws-1'),
    role: 'EDITOR' as WorkspaceRole,
    connectionId: 'conn-1',
    socketId: 'sock-1',
    connectedAt: new Date('2026-01-01'),
    tokenExpiresAt: new Date('2026-01-02'),
    ...overrides,
  };
}

function makeSocket(principal?: RealtimePrincipal | null): AuthenticatedSocket {
  return {
    data: principal !== null ? { principal: principal ?? makePrincipal() } : {},
  } as unknown as AuthenticatedSocket;
}

describe('authorizeWorkspaceAccess', () => {
  it('passes when principal has the required role', () => {
    const socket = makeSocket(makePrincipal({ role: 'OWNER' }));

    expect(() => authorizeWorkspaceAccess(socket, ['OWNER'])).not.toThrow();
  });

  it('passes when principal role is one of multiple required roles', () => {
    const socket = makeSocket(makePrincipal({ role: 'EDITOR' }));

    expect(() => authorizeWorkspaceAccess(socket, ['OWNER', 'EDITOR'])).not.toThrow();
  });

  it('rejects when no principal is attached', () => {
    const socket = { data: {} } as unknown as AuthenticatedSocket;

    expect(() => authorizeWorkspaceAccess(socket)).toThrow(AppError);
    try {
      authorizeWorkspaceAccess(socket);
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).code).toBe(ErrorCodes.REALTIME_UNAUTHORIZED);
      expect((e as AppError).statusCode).toBe(401);
    }
  });

  it('rejects when no workspaceId is set on principal', () => {
    const socket = makeSocket(makePrincipal({ workspaceId: null }));

    expect(() => authorizeWorkspaceAccess(socket)).toThrow(AppError);
    try {
      authorizeWorkspaceAccess(socket);
    } catch (e) {
      expect((e as AppError).code).toBe(ErrorCodes.ACCESS_RESOURCE_FORBIDDEN);
      expect((e as AppError).message).toContain('Not in a workspace');
    }
  });

  it('rejects when no role is assigned', () => {
    const socket = makeSocket(makePrincipal({ role: null }));

    expect(() => authorizeWorkspaceAccess(socket)).toThrow(AppError);
    try {
      authorizeWorkspaceAccess(socket);
    } catch (e) {
      expect((e as AppError).code).toBe(ErrorCodes.ACCESS_RESOURCE_FORBIDDEN);
      expect((e as AppError).message).toContain('No role assigned');
    }
  });

  it('rejects when role is not in required set', () => {
    const socket = makeSocket(makePrincipal({ role: 'VIEWER' }));

    expect(() => authorizeWorkspaceAccess(socket, ['OWNER', 'EDITOR'])).toThrow(AppError);
    try {
      authorizeWorkspaceAccess(socket, ['OWNER', 'EDITOR']);
    } catch (e) {
      expect((e as AppError).code).toBe(ErrorCodes.ACCESS_RESOURCE_FORBIDDEN);
      expect((e as AppError).message).toContain('Requires one of');
    }
  });

  it('passes when no roles specified (any authenticated user with workspace)', () => {
    const socket = makeSocket(makePrincipal({ role: 'VIEWER' }));

    expect(() => authorizeWorkspaceAccess(socket)).not.toThrow();
  });

  it('passes when requiredRoles is an empty array (same as no restriction)', () => {
    const socket = makeSocket(makePrincipal({ role: 'VIEWER' }));

    expect(() => authorizeWorkspaceAccess(socket, [])).not.toThrow();
  });
});
