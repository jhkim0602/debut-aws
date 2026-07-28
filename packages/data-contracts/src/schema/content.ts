import {
  pgTable,
  uuid,
  varchar,
  text,
  real,
  timestamp,
  jsonb,
  boolean,
  index,
} from "drizzle-orm/pg-core";
import { contentSourceTypeEnum } from "../enums.js";

export const contentSources = pgTable("content_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  url: varchar("url", { length: 1024 }).notNull(),
  type: contentSourceTypeEnum("type").notNull(),
  scrapeConfig: jsonb("scrape_config").$type<Record<string, unknown>>(),
  isActive: boolean("is_active").default(true).notNull(),
  lastScrapedAt: timestamp("last_scraped_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const contentItems = pgTable(
  "content_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceId: uuid("source_id")
      .references(() => contentSources.id)
      .notNull(),
    externalId: varchar("external_id", { length: 512 }).notNull(),
    title: varchar("title", { length: 512 }).notNull(),
    url: varchar("url", { length: 1024 }).notNull(),
    content: text("content"),
    contentHash: varchar("content_hash", { length: 128 }).notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    scrapedAt: timestamp("scraped_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("idx_content_items_source_id").on(table.sourceId),
    index("idx_content_items_external_id").on(table.externalId),
    index("idx_content_items_content_hash").on(table.contentHash),
  ],
);

export const contentTags = pgTable(
  "content_tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id")
      .references(() => contentItems.id)
      .notNull(),
    tag: varchar("tag", { length: 255 }).notNull(),
    confidence: real("confidence"),
  },
  (table) => [
    index("idx_content_tags_item_id").on(table.itemId),
    index("idx_content_tags_tag").on(table.tag),
  ],
);
