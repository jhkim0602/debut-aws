import type { UUID, WorkspaceRole } from './types.js';

export interface RealtimePrincipal {
  /** Cognito sub (user identity) */
  subject: string;
  /** Internal user ID from users table */
  userId: UUID;
  /** Current workspace ID (set after join) */
  workspaceId: UUID | null;
  /** Role in the joined workspace */
  role: WorkspaceRole | null;
  /** Unique connection identifier */
  connectionId: string;
  /** Socket.IO socket ID */
  socketId: string;
  /** When this connection was established */
  connectedAt: Date;
  /** When the JWT token expires */
  tokenExpiresAt: Date;
  /** User email from JWT claims */
  email: string;
}
