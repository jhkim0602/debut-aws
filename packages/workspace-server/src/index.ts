import { Hocuspocus } from '@hocuspocus/server';
import { onAuthenticate } from './extensions/auth';
import { databaseExtension, closeDatabasePool } from './extensions/database';
import { loggerExtension } from './extensions/logger';

const PORT = parseInt(process.env.WORKSPACE_PORT || '3002', 10);

const server = new Hocuspocus({
  port: PORT,
  extensions: [loggerExtension, databaseExtension],
  async onAuthenticate(data) {
    const principal = await onAuthenticate(data);
    // Attach principal to connection context for downstream use
    data.connection.readOnly = false;
    return principal;
  },
  async onConnect({ documentName, context }) {
    console.log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        event: 'connect',
        document: documentName,
        user: (context as { sub?: string })?.sub ?? 'unknown',
      }),
    );
  },
  async onDisconnect({ documentName, context }) {
    console.log(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        event: 'disconnect',
        document: documentName,
        user: (context as { sub?: string })?.sub ?? 'unknown',
      }),
    );
  },
});

server.listen().then(() => {
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      service: 'workspace-server',
      event: 'started',
      port: PORT,
    }),
  );
});

// Graceful shutdown
function shutdown() {
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), event: 'shutdown' }));
  server.destroy().then(() => closeDatabasePool()).then(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
