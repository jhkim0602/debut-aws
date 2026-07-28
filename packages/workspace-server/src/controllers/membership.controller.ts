import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MembershipService } from '../services/membership.service.js';
import type { PrincipalVerifierPort } from '../ports/principal-verifier.port.js';
import { AppError, ErrorCodes } from '../domain/errors.js';
import { asUUID } from '../domain/types.js';
import { logger } from '../infrastructure/logger.js';

/**
 * REST endpoints for membership management.
 * These are for actions that happen outside the real-time session:
 * - Sending invites
 * - Accepting invites
 * - Removing members
 */
export class MembershipController {
  constructor(
    private readonly membershipService: MembershipService,
    private readonly verifier: PrincipalVerifierPort,
  ) {}

  async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const method = req.method?.toUpperCase();

    try {
      // Authenticate
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        return this.sendError(res, 401, 'Authorization header required');
      }
      const token = authHeader.slice(7);
      const verifyResult = await this.verifier.verify(token);
      if (!verifyResult.success) {
        return this.sendError(res, 401, verifyResult.error.message);
      }
      const userId = asUUID(verifyResult.claims.subject);

      // Route
      const invitesMatch = url.pathname.match(/^\/workspaces\/([^/]+)\/invites$/);
      const acceptMatch = url.pathname.match(/^\/invites\/([^/]+)\/accept$/);
      const membersMatch = url.pathname.match(/^\/workspaces\/([^/]+)\/members\/([^/]+)$/);

      if (method === 'POST' && invitesMatch) {
        const workspaceId = asUUID(invitesMatch[1]!);
        const body = await parseBody(req);
        const result = await this.membershipService.inviteMember(userId, {
          workspaceId,
          inviteeEmail: body.email as string,
          role: (body.role as string ?? 'EDITOR') as 'OWNER' | 'EDITOR' | 'VIEWER',
          invitedBy: asUUID(body.inviteeUserId as string),
        });
        return this.sendJson(res, 201, result);
      }

      if (method === 'POST' && acceptMatch) {
        const inviteToken = acceptMatch[1]!;
        const grant = await this.membershipService.acceptInvite(userId, inviteToken);
        return this.sendJson(res, 200, grant);
      }

      if (method === 'DELETE' && membersMatch) {
        const workspaceId = asUUID(membersMatch[1]!);
        const targetUserId = asUUID(membersMatch[2]!);
        const body = await parseBody(req).catch(() => ({}));
        await this.membershipService.removeMember(userId, {
          workspaceId,
          userId: targetUserId,
          removedBy: userId,
          reason: (body as { reason?: string }).reason,
        });
        return this.sendJson(res, 200, { success: true });
      }

      return this.sendError(res, 404, 'Not found');
    } catch (error) {
      if (error instanceof AppError) {
        return this.sendError(res, error.statusCode, error.message);
      }
      logger.error({ event: 'membership_controller_error', error });
      return this.sendError(res, 500, 'Internal server error');
    }
  }

  private sendJson(res: ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  private sendError(res: ServerResponse, status: number, message: string): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: message }));
  }
}

async function parseBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}
