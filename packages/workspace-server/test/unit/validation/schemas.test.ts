import { describe, it, expect } from 'vitest';
import {
  WorkspaceJoinSchema,
  WorkspaceLeaveSchema,
  DocumentLoadSchema,
  DurableDocumentUpdateSchema,
  PostChatSchema,
  PresenceUpdateSchema,
} from '../../../src/validation/schemas.js';

const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000';

describe('WorkspaceJoinSchema', () => {
  it('accepts valid UUID workspaceId', () => {
    const result = WorkspaceJoinSchema.safeParse({ workspaceId: VALID_UUID });
    expect(result.success).toBe(true);
  });

  it('rejects non-UUID workspaceId', () => {
    const result = WorkspaceJoinSchema.safeParse({ workspaceId: 'not-a-uuid' });
    expect(result.success).toBe(false);
  });

  it('rejects missing workspaceId', () => {
    const result = WorkspaceJoinSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

describe('WorkspaceLeaveSchema', () => {
  it('accepts valid UUID workspaceId', () => {
    const result = WorkspaceLeaveSchema.safeParse({ workspaceId: VALID_UUID });
    expect(result.success).toBe(true);
  });

  it('rejects invalid workspaceId', () => {
    const result = WorkspaceLeaveSchema.safeParse({ workspaceId: '123' });
    expect(result.success).toBe(false);
  });
});

describe('DocumentLoadSchema', () => {
  it('accepts valid UUID documentId', () => {
    const result = DocumentLoadSchema.safeParse({ documentId: VALID_UUID });
    expect(result.success).toBe(true);
  });

  it('rejects non-UUID documentId', () => {
    const result = DocumentLoadSchema.safeParse({ documentId: 'abc' });
    expect(result.success).toBe(false);
  });
});

describe('DurableDocumentUpdateSchema', () => {
  const validPayload = {
    documentId: VALID_UUID,
    yjsUpdate: new Uint8Array([1, 2, 3]),
    clientSequence: 0,
    idempotencyKey: 'key-1',
    expectedVersion: 0,
  };

  it('accepts valid payload', () => {
    const result = DurableDocumentUpdateSchema.safeParse(validPayload);
    expect(result.success).toBe(true);
  });

  it('rejects empty yjsUpdate (0 bytes)', () => {
    const result = DurableDocumentUpdateSchema.safeParse({
      ...validPayload,
      yjsUpdate: new Uint8Array(0),
    });
    expect(result.success).toBe(false);
  });

  it('accepts yjsUpdate at exactly 1 byte', () => {
    const result = DurableDocumentUpdateSchema.safeParse({
      ...validPayload,
      yjsUpdate: new Uint8Array([42]),
    });
    expect(result.success).toBe(true);
  });

  it('rejects yjsUpdate exceeding 1MB', () => {
    const oversized = new Uint8Array(1024 * 1024 + 1);
    const result = DurableDocumentUpdateSchema.safeParse({
      ...validPayload,
      yjsUpdate: oversized,
    });
    expect(result.success).toBe(false);
  });

  it('accepts yjsUpdate at exactly 1MB', () => {
    const maxSize = new Uint8Array(1024 * 1024);
    maxSize[0] = 1; // non-empty
    const result = DurableDocumentUpdateSchema.safeParse({
      ...validPayload,
      yjsUpdate: maxSize,
    });
    expect(result.success).toBe(true);
  });

  it('rejects negative clientSequence', () => {
    const result = DurableDocumentUpdateSchema.safeParse({
      ...validPayload,
      clientSequence: -1,
    });
    expect(result.success).toBe(false);
  });

  it('rejects empty idempotencyKey', () => {
    const result = DurableDocumentUpdateSchema.safeParse({
      ...validPayload,
      idempotencyKey: '',
    });
    expect(result.success).toBe(false);
  });
});

describe('PostChatSchema', () => {
  it('accepts valid chat message with defaults', () => {
    const result = PostChatSchema.safeParse({
      content: 'Hello',
      clientMessageId: 'msg-1',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.contentType).toBe('text');
    }
  });

  it('rejects empty content (min 1)', () => {
    const result = PostChatSchema.safeParse({
      content: '',
      clientMessageId: 'msg-1',
    });
    expect(result.success).toBe(false);
  });

  it('accepts content at exactly 4000 chars', () => {
    const result = PostChatSchema.safeParse({
      content: 'a'.repeat(4000),
      clientMessageId: 'msg-1',
    });
    expect(result.success).toBe(true);
  });

  it('rejects content exceeding 4000 chars', () => {
    const result = PostChatSchema.safeParse({
      content: 'a'.repeat(4001),
      clientMessageId: 'msg-1',
    });
    expect(result.success).toBe(false);
  });

  it('accepts optional replyToId as valid UUID', () => {
    const result = PostChatSchema.safeParse({
      content: 'reply',
      clientMessageId: 'msg-2',
      replyToId: VALID_UUID,
    });
    expect(result.success).toBe(true);
  });

  it('rejects invalid replyToId', () => {
    const result = PostChatSchema.safeParse({
      content: 'reply',
      clientMessageId: 'msg-2',
      replyToId: 'not-uuid',
    });
    expect(result.success).toBe(false);
  });
});

describe('PresenceUpdateSchema', () => {
  it('accepts valid presence update', () => {
    const result = PresenceUpdateSchema.safeParse({
      color: '#ff00aa',
      status: 'ONLINE',
    });
    expect(result.success).toBe(true);
  });

  it('rejects invalid hex color', () => {
    const result = PresenceUpdateSchema.safeParse({
      color: 'red',
      status: 'ONLINE',
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid status enum', () => {
    const result = PresenceUpdateSchema.safeParse({
      color: '#ffffff',
      status: 'BUSY',
    });
    expect(result.success).toBe(false);
  });

  it('accepts nullable cursor', () => {
    const result = PresenceUpdateSchema.safeParse({
      color: '#000000',
      status: 'IDLE',
      cursor: null,
    });
    expect(result.success).toBe(true);
  });

  it('accepts cursor with Uint8Array anchor and head', () => {
    const result = PresenceUpdateSchema.safeParse({
      color: '#aabbcc',
      status: 'AWAY',
      cursor: {
        anchor: new Uint8Array([1, 2]),
        head: new Uint8Array([3, 4]),
      },
    });
    expect(result.success).toBe(true);
  });
});
