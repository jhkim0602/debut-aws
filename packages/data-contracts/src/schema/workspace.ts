import {
  pgTable,
  uuid,
  varchar,
  timestamp,
  unique,
  index,
  customType,
} from "drizzle-orm/pg-core";
import { users } from "./user.js";
import { workspaceTypeEnum, workspaceMemberRoleEnum } from "../enums.js";

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .references(() => users.id)
      .notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    type: workspaceTypeEnum("type").default("personal").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_workspaces_owner_id").on(table.ownerId),
  ],
);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id)
      .notNull(),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    role: workspaceMemberRoleEnum("role").default("viewer").notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("workspace_members_workspace_user_unique").on(table.workspaceId, table.userId),
    index("idx_workspace_members_workspace_id").on(table.workspaceId),
    index("idx_workspace_members_user_id").on(table.userId),
  ],
);

export const workspaceDocuments = pgTable(
  "workspace_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .references(() => workspaces.id)
      .notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    contentType: varchar("content_type", { length: 255 }).notNull(),
    yjsState: bytea("yjs_state"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_workspace_documents_workspace_id").on(table.workspaceId),
  ],
);
