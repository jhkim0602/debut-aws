import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { WorkspaceCollaborationModule } from './workspace-collaboration.module.js';
import { createDatabasePool, closeDatabasePool } from './infrastructure/database.pool.js';
import { createCognitoJwtVerifier } from './auth/jwt-verifier.js';
import { logger } from './infrastructure/logger.js';
import type { UsersStatusPort } from './ports/users-status.port.js';

// Public exports for module consumers
export { WorkspaceCollaborationModule } from './workspace-collaboration.module.js';
export type { WorkspaceCollaborationModuleConfig } from './workspace-collaboration.module.js';
export type { PrincipalVerifierPort, VerifyResult, VerifiedClaims } from './ports/principal-verifier.port.js';
export type { UsersStatusPort, UserAccountStatus } from './ports/users-status.port.js';
export type { MembershipGrant } from './domain/commands.js';
export type { RealtimePrincipal } from './domain/realtime-principal.js';
export type { UUID, WorkspaceRole } from './domain/types.js';

const PORT = parseInt(process.env.WORKSPACE_PORT || '3002', 10);

async function main() {
  // Create database pool
  const pool = createDatabasePool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production',
  });

  // Create JWT verifier
  const verifier = createCognitoJwtVerifier();

  // Default users-status port (queries the users table)
  const usersStatus: UsersStatusPort = {
    async getStatus(subject: string) {
      try {
        const result = await pool.query<{ status: string }>(
          `SELECT CASE WHEN deleted_at IS NOT NULL THEN 'DELETED' WHEN is_active = false THEN 'INACTIVE' ELSE 'ACTIVE' END as status FROM users WHERE cognito_sub = $1`,
          [subject],
        );
        const row = result.rows[0];
        if (!row) return 'DELETED';
        return row.status as 'ACTIVE' | 'INACTIVE' | 'DELETED';
      } catch {
        return 'ACTIVE'; // Fail-open for availability
      }
    },
  };

  // Create the module
  const module = new WorkspaceCollaborationModule({ pool, verifier, usersStatus });

  // Create HTTP server
  const httpServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

    if (url.pathname.startsWith('/health')) {
      await module.healthController.handleRequest(req, res);
      return;
    }

    if (url.pathname.startsWith('/workspaces') || url.pathname.startsWith('/invites')) {
      await module.membershipController.handleRequest(req, res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  // Create Socket.IO server
  const io = new Server(httpServer, {
    cors: {
      origin: process.env.CORS_ORIGIN ?? '*',
      methods: ['GET', 'POST'],
    },
    transports: ['websocket', 'polling'],
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  // Initialize the collaboration gateway
  module.initializeGateway(io);

  // Start listening
  httpServer.listen(PORT, () => {
    logger.info({
      event: 'server_started',
      port: PORT,
      pid: process.pid,
    });
  });

  // Graceful shutdown
  async function shutdown(signal: string) {
    logger.info({ event: 'shutdown_initiated', signal });
    await module.destroy();
    io.close();
    httpServer.close();
    await closeDatabasePool(pool);
    logger.info({ event: 'shutdown_complete' });
    process.exit(0);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error) => {
  logger.fatal({ event: 'startup_failed', error: error instanceof Error ? error.message : error });
  process.exit(1);
});
