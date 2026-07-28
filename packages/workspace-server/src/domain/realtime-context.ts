import type { RealtimePrincipal } from './realtime-principal.js';
import type { UUID } from './types.js';

export interface RealtimeContext {
  /** Authenticated principal for this request */
  principal: RealtimePrincipal;
  /** Correlation ID for distributed tracing */
  correlationId: string;
  /** Workspace scope for this operation */
  workspaceId: UUID;
  /** Timestamp when this event was received */
  receivedAt: Date;
}
