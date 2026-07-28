import { z } from 'zod';

const uuidSchema = z.string().uuid();

export const WorkspaceJoinSchema = z.object({
  workspaceId: uuidSchema,
});

export const WorkspaceLeaveSchema = z.object({
  workspaceId: uuidSchema,
});

export const DocumentLoadSchema = z.object({
  documentId: uuidSchema,
});

/** Max 1MB for a single Yjs update */
const MAX_YJS_UPDATE_SIZE = 1024 * 1024;

export const DurableDocumentUpdateSchema = z.object({
  documentId: uuidSchema,
  yjsUpdate: z
    .instanceof(Uint8Array)
    .refine((buf) => buf.length > 0, { message: 'yjsUpdate must not be empty' })
    .refine((buf) => buf.length <= MAX_YJS_UPDATE_SIZE, {
      message: `yjsUpdate exceeds maximum size of ${MAX_YJS_UPDATE_SIZE} bytes`,
    }),
  clientSequence: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(1).max(128),
  expectedVersion: z.number().int().nonnegative(),
});

export const PostChatSchema = z.object({
  content: z.string().min(1).max(4000),
  clientMessageId: z.string().min(1).max(128),
  contentType: z.enum(['text', 'system']).default('text'),
  replyToId: uuidSchema.optional(),
});

const hexColorRegex = /^#[0-9a-fA-F]{6}$/;

export const PresenceUpdateSchema = z.object({
  cursor: z
    .object({
      anchor: z.instanceof(Uint8Array),
      head: z.instanceof(Uint8Array),
    })
    .nullable()
    .optional(),
  color: z.string().regex(hexColorRegex, 'color must be a valid hex color'),
  status: z.enum(['ONLINE', 'IDLE', 'AWAY']),
  activeDocumentId: uuidSchema.nullable().optional(),
  displayName: z.string().min(1).max(100).optional(),
});

export type WorkspaceJoinPayload = z.infer<typeof WorkspaceJoinSchema>;
export type WorkspaceLeavePayload = z.infer<typeof WorkspaceLeaveSchema>;
export type DocumentLoadPayload = z.infer<typeof DocumentLoadSchema>;
export type DurableDocumentUpdatePayload = z.infer<typeof DurableDocumentUpdateSchema>;
export type PostChatPayload = z.infer<typeof PostChatSchema>;
export type PresenceUpdatePayload = z.infer<typeof PresenceUpdateSchema>;
