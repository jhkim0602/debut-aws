import type { UUID } from './types.js';

export interface DurableDocumentUpdate {
  documentId: UUID;
  /** Binary Yjs update */
  yjsUpdate: Uint8Array;
  /** Client-assigned sequence number for ordering */
  clientSequence: number;
  /** Client-assigned idempotency key */
  idempotencyKey: string;
  /** Expected document version for CAS */
  expectedVersion: number;
}

export interface PersistedUpdateAck {
  documentId: UUID;
  /** Server-assigned version after successful write */
  serverVersion: number;
  /** Timestamp of the persistence */
  persistedAt: Date;
  /** Echo back the idempotency key */
  idempotencyKey: string;
}
