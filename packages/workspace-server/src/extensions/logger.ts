import { Logger } from '@hocuspocus/extension-logger';

export const loggerExtension = new Logger({
  onLoadDocument: true,
  onChange: false,
  onStoreDocument: true,
  onConnect: true,
  onDisconnect: true,
  onUpgrade: false,
  onRequest: false,
  onDestroy: true,
  onConfigure: false,
  log: (message: string) => {
    const entry = {
      timestamp: new Date().toISOString(),
      service: 'workspace-server',
      message,
    };
    console.log(JSON.stringify(entry));
  },
});
