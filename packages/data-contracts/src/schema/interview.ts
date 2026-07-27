import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  timestamp,
  jsonb,
} from "drizzle-orm/pg-core";
import { users } from "./user.js";
import {
  interviewTypeEnum,
  interviewStatusEnum,
  interviewDifficultyEnum,
} from "../enums.js";

export const interviewSessions = pgTable("interview_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .references(() => users.id)
    .notNull(),
  type: interviewTypeEnum("type").notNull(),
  status: interviewStatusEnum("status").default("waiting").notNull(),
  config: jsonb("config").$type<Record<string, unknown>>(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const interviewQuestions = pgTable("interview_questions", {
  id: uuid("id").primaryKey().defaultRandom(),
  sessionId: uuid("session_id")
    .references(() => interviewSessions.id)
    .notNull(),
  order: integer("order").notNull(),
  question: text("question").notNull(),
  category: varchar("category", { length: 255 }),
  difficulty: interviewDifficultyEnum("difficulty").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const interviewAnswers = pgTable("interview_answers", {
  id: uuid("id").primaryKey().defaultRandom(),
  questionId: uuid("question_id")
    .references(() => interviewQuestions.id)
    .notNull(),
  audioUrl: varchar("audio_url", { length: 1024 }),
  transcript: text("transcript"),
  aiFeedback: jsonb("ai_feedback").$type<Record<string, unknown>>(),
  score: integer("score"),
  answeredAt: timestamp("answered_at", { withTimezone: true }).defaultNow().notNull(),
});

export const interviewReports = pgTable("interview_reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  sessionId: uuid("session_id")
    .references(() => interviewSessions.id)
    .unique()
    .notNull(),
  overallScore: integer("overall_score").notNull(),
  strengths: jsonb("strengths").$type<string[]>().notNull(),
  improvements: jsonb("improvements").$type<string[]>().notNull(),
  detailedFeedback: jsonb("detailed_feedback").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
