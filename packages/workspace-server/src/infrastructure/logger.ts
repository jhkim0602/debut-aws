import pino from 'pino';

/** Sanitize JWT tokens and sensitive content from log entries */
function sanitize(obj: Record<string, unknown>): Record<string, unknown> {
  const sanitized = { ...obj };
  for (const key of Object.keys(sanitized)) {
    const value = sanitized[key];
    if (typeof value === 'string') {
      if (key.toLowerCase().includes('token') || key.toLowerCase().includes('authorization')) {
        sanitized[key] = '[REDACTED]';
      }
      if (key === 'content' && value.length > 200) {
        sanitized[key] = `${value.substring(0, 50)}...[truncated]`;
      }
    }
    if (typeof value === 'object' && value !== null && !Buffer.isBuffer(value)) {
      sanitized[key] = sanitize(value as Record<string, unknown>);
    }
  }
  return sanitized;
}

export function createLogger(bindings?: Record<string, unknown>) {
  return pino({
    name: 'workspace-collaboration',
    level: process.env.LOG_LEVEL ?? 'info',
    serializers: {
      req: sanitize,
      res: sanitize,
      err: pino.stdSerializers.err,
    },
    ...(bindings ? { base: bindings } : {}),
  });
}

export const logger = createLogger({ service: 'workspace-collaboration' });

export const securityLogger = logger.child({ component: 'security' });
