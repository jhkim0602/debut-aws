/** Branded UUID type for type-safe identifiers */
export type UUID = string & { readonly __brand: unique symbol };

export type WorkspaceRole = 'OWNER' | 'EDITOR' | 'VIEWER';

export type WorkspaceStatus = 'ACTIVE' | 'ARCHIVED' | 'DELETED';

export type MembershipStatus = 'ACTIVE' | 'INVITED' | 'REMOVED';

export type DocumentType = 'TEXT' | 'WHITEBOARD' | 'CHECKLIST';

export type DocumentStatus = 'ACTIVE' | 'DELETED';

export type PresenceStatus = 'ONLINE' | 'IDLE' | 'AWAY';

export function asUUID(value: string): UUID {
  return value as UUID;
}
