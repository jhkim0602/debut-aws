import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import { contentSources } from "./content.js";
import { contentItems } from "./content.js";
import { crawlerTaskStatusEnum, crawlerResultStatusEnum } from "../enums.js";

export const crawlerTasks = pgTable(
  "crawler_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .references(() => contentSources.id)
      .notNull(),
    status: crawlerTaskStatusEnum("status").default("pending").notNull(),
    config: jsonb("config").$type<Record<string, unknown>>(),
    resultCount: integer("result_count").default(0).notNull(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_crawler_tasks_source_id").on(table.sourceId),
    index("idx_crawler_tasks_status").on(table.status),
  ],
);

export const crawlerResults = pgTable(
  "crawler_results",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .references(() => crawlerTasks.id)
      .notNull(),
    itemId: uuid("item_id").references(() => contentItems.id),
    status: crawlerResultStatusEnum("status").notNull(),
    rawData: jsonb("raw_data").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_crawler_results_task_id").on(table.taskId),
  ],
);
