import type { UUID, WorkspaceRole, DocumentType, DocumentStatus } from './types.js';
import type { PresenceState } from './presence.js';

export interface DocumentSummary {
  id: UUID;
  name: string;
  type: DocumentType;
  status: DocumentStatus;
  stateVersion: number;
  createdAt: Date;
  updatedAt: Date | null;
}

export interface RoomSnapshot {
  workspaceId: UUID;
  workspaceName: string;
  role: WorkspaceRole;
  /** Currently connected members */
  presence: PresenceState[];
  /** Documents in this workspace */
  documents: DocumentSummary[];
  /** Active member count (including offline) */
  memberCount: number;
}
