import {
  pgTable,
  uuid,
  varchar,
  text,
  date,
  timestamp,
  unique,
  index,
} from "drizzle-orm/pg-core";
import { users } from "./user.js";
import { resumeDocuments } from "./resume.js";
import { coverLetters } from "./cover-letter.js";
import { jobPostingStatusEnum, jobApplicationResultEnum } from "../enums.js";

export const jobPostings = pgTable(
  "job_postings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    company: varchar("company", { length: 255 }).notNull(),
    position: varchar("position", { length: 255 }).notNull(),
    url: varchar("url", { length: 1024 }).notNull(),
    deadline: date("deadline"),
    status: jobPostingStatusEnum("status").default("bookmarked").notNull(),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (table) => [
    index("idx_job_postings_user_id").on(table.userId),
    index("idx_job_postings_status").on(table.status),
  ],
);

export const jobApplications = pgTable(
  "job_applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postingId: uuid("posting_id")
      .references(() => jobPostings.id)
      .notNull(),
    resumeId: uuid("resume_id").references(() => resumeDocuments.id),
    coverLetterId: uuid("cover_letter_id").references(() => coverLetters.id),
    appliedAt: timestamp("applied_at", { withTimezone: true }).defaultNow().notNull(),
    result: jobApplicationResultEnum("result"),
  },
  (table) => [
    index("idx_job_applications_posting_id").on(table.postingId),
  ],
);

export const jobBookmarks = pgTable(
  "job_bookmarks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .references(() => users.id)
      .notNull(),
    postingId: uuid("posting_id")
      .references(() => jobPostings.id)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("job_bookmarks_user_posting_unique").on(table.userId, table.postingId),
    index("idx_job_bookmarks_user_id").on(table.userId),
  ],
);
