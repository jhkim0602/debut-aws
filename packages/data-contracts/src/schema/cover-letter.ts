import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  timestamp,
} from "drizzle-orm/pg-core";
import { users } from "./user.js";
import { resumeDocuments } from "./resume.js";
import { coverLetterStatusEnum } from "../enums.js";

export const coverLetters = pgTable("cover_letters", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .references(() => users.id)
    .notNull(),
  title: varchar("title", { length: 255 }).notNull(),
  targetPostingId: uuid("target_posting_id"),
  status: coverLetterStatusEnum("status").default("draft").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
});

export const coverLetterItems = pgTable("cover_letter_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  letterId: uuid("letter_id")
    .references(() => coverLetters.id)
    .notNull(),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  sourceResumeId: uuid("source_resume_id").references(
    () => resumeDocuments.id,
  ),
  tag: varchar("tag", { length: 255 }),
  order: integer("order").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
