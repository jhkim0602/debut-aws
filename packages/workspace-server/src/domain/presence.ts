import type { UUID, PresenceStatus } from './types.js';

export interface DocumentCursor {
  /** Yjs-compatible relative position (anchor) */
  anchor: Uint8Array;
  /** Yjs-compatible relative position (head) */
  head: Uint8Array;
}

export interface PresenceState {
  connectionId: string;
  socketId: string;
  userId: UUID;
  workspaceId: UUID;
  displayName: string;
  color: string;
  status: PresenceStatus;
  /** Currently open document ID, if any */
  activeDocumentId: UUID | null;
  /** Current cursor position in the active document */
  cursor: DocumentCursor | null;
  /** Last heartbeat timestamp */
  lastHeartbeat: Date;
}
