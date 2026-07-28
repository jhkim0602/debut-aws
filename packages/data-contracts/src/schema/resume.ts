import {
  pgTable,
  uuid,
  varchar,
  integer,
  timestamp,
  jsonb,
  boolean,
  index,
} from "drizzle-orm/pg-core";
import { users } from "./user.js";
import { resumeSectionTypeEnum } from "../enums.js";

export const resumeDocuments = pgTable(
  "resume_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    isActive: boolean("is_active").default(false).notNull(),
    targetPostingId: uuid("target_posting_id"),
    sourceMetadata: jsonb("source_metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_resume_documents_user_id").on(table.userId),
  ],
);

export const resumeSections = pgTable(
  "resume_sections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .references(() => resumeDocuments.id)
      .notNull(),
    type: resumeSectionTypeEnum("type").notNull(),
    order: integer("order").notNull(),
    content: jsonb("content").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_resume_sections_document_id").on(table.documentId),
  ],
);
