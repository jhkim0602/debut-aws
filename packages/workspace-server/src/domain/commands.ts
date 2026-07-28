import type { UUID, WorkspaceRole } from './types.js';

export interface PostChatCommand {
  content: string;
  clientMessageId: string;
  contentType: 'text' | 'system';
  replyToId?: UUID;
}

export interface InviteMemberCommand {
  workspaceId: UUID;
  inviteeEmail: string;
  role: WorkspaceRole;
  invitedBy: UUID;
}

export interface RemoveMemberCommand {
  workspaceId: UUID;
  userId: UUID;
  removedBy: UUID;
  reason?: string;
}

export interface ChatAck {
  messageId: UUID;
  clientMessageId: string;
  createdAt: Date;
}

export interface MembershipGrant {
  workspaceId: UUID;
  userId: UUID;
  role: WorkspaceRole;
  workspaceName: string;
  workspaceStatus: string;
}

export interface PresenceUpdate {
  connectionId: string;
  userId: UUID;
  workspaceId: UUID;
  displayName: string;
  color: string;
  status: string;
  activeDocumentId: UUID | null;
  cursor: { anchor: Uint8Array; head: Uint8Array } | null;
}
