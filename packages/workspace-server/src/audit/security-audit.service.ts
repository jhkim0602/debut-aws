import { securityLogger } from '../infrastructure/logger.js';

export type SecurityEventType =
  | 'AUTH_SUCCESS'
  | 'AUTH_FAILURE'
  | 'AUTHZ_DENIED'
  | 'MEMBERSHIP_CHANGE'
  | 'DOCUMENT_PERSIST'
  | 'REVOCATION'
  | 'TOKEN_EXPIRY_DISCONNECT';

export interface SecurityAuditEvent {
  timestamp: string;
  correlationId: string | undefined;
  eventType: SecurityEventType;
  actor: string;
  target: string;
  action: string;
  outcome: 'SUCCESS' | 'FAILURE' | 'DENIED';
  metadata?: Record<string, unknown>;
}

/**
 * Security audit service.
 * Emits structured audit events via the security pino child logger.
 * Never logs JWT values, document content, or chat content.
 */
export class SecurityAuditService {
  emit(event: SecurityAuditEvent): void {
    // Sanitize: strip any accidentally included sensitive fields
    const sanitized: SecurityAuditEvent = {
      ...event,
      metadata: event.metadata ? this.sanitizeMetadata(event.metadata) : undefined,
    };

    securityLogger.info(sanitized, `security.${event.eventType.toLowerCase()}`);
  }

  logAuthSuccess(subject: string, correlationId?: string): void {
    this.emit({
      timestamp: new Date().toISOString(),
      correlationId,
      eventType: 'AUTH_SUCCESS',
      actor: subject,
      target: 'workspace-collaboration',
      action: 'authenticate',
      outcome: 'SUCCESS',
    });
  }

  logAuthFailure(reason: string, socketId: string, correlationId?: string): void {
    this.emit({
      timestamp: new Date().toISOString(),
      correlationId,
      eventType: 'AUTH_FAILURE',
      actor: 'anonymous',
      target: 'workspace-collaboration',
      action: 'authenticate',
      outcome: 'FAILURE',
      metadata: { reason, socketId },
    });
  }

  logAuthzDenied(subject: string, resource: string, action: string, correlationId?: string): void {
    this.emit({
      timestamp: new Date().toISOString(),
      correlationId,
      eventType: 'AUTHZ_DENIED',
      actor: subject,
      target: resource,
      action,
      outcome: 'DENIED',
    });
  }

  logMembershipChange(
    actor: string,
    workspaceId: string,
    targetUser: string,
    action: string,
    correlationId?: string,
  ): void {
    this.emit({
      timestamp: new Date().toISOString(),
      correlationId,
      eventType: 'MEMBERSHIP_CHANGE',
      actor,
      target: `workspace:${workspaceId}/user:${targetUser}`,
      action,
      outcome: 'SUCCESS',
    });
  }

  logDocumentPersist(
    subject: string,
    documentId: string,
    version: number,
    correlationId?: string,
  ): void {
    this.emit({
      timestamp: new Date().toISOString(),
      correlationId,
      eventType: 'DOCUMENT_PERSIST',
      actor: subject,
      target: `document:${documentId}`,
      action: 'persist',
      outcome: 'SUCCESS',
      metadata: { version },
    });
  }

  private sanitizeMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
    const sanitized = { ...metadata };
    const sensitiveKeys = ['token', 'authorization', 'password', 'secret', 'content', 'body'];
    for (const key of Object.keys(sanitized)) {
      if (sensitiveKeys.some((sk) => key.toLowerCase().includes(sk))) {
        sanitized[key] = '[REDACTED]';
      }
    }
    return sanitized;
  }
}
