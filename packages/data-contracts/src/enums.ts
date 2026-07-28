import { pgEnum } from "drizzle-orm/pg-core";

// Resume
export const resumeSectionTypeEnum = pgEnum("resume_section_type", [
  "summary",
  "experience",
  "education",
  "skills",
  "certifications",
  "custom",
]);

// Cover Letter
export const coverLetterStatusEnum = pgEnum("cover_letter_status", [
  "draft",
  "completed",
]);

// Portfolio
export const portfolioSectionTypeEnum = pgEnum("portfolio_section_type", [
  "intro",
  "project",
  "experience",
  "skills",
  "contact",
]);

// Job
export const jobPostingStatusEnum = pgEnum("job_posting_status", [
  "bookmarked",
  "applying",
  "applied",
  "interview",
  "offered",
  "rejected",
  "accepted",
]);

export const jobApplicationResultEnum = pgEnum("job_application_result", [
  "pending",
  "passed",
  "failed",
]);

// Interview
export const interviewTypeEnum = pgEnum("interview_type", [
  "behavioral",
  "technical",
  "portfolio",
]);

export const interviewStatusEnum = pgEnum("interview_status", [
  "waiting",
  "in_progress",
  "paused",
  "completed",
  "cancelled",
]);

export const interviewDifficultyEnum = pgEnum("interview_difficulty", [
  "easy",
  "medium",
  "hard",
]);

// Workspace
export const workspaceTypeEnum = pgEnum("workspace_type", [
  "personal",
  "team",
]);

export const workspaceMemberRoleEnum = pgEnum("workspace_member_role", [
  "owner",
  "editor",
  "viewer",
]);

// Community
export const communityPostTypeEnum = pgEnum("community_post_type", [
  "discussion",
  "question",
  "announcement",
  "resource",
]);

// AI Jobs
export const aiJobTypeEnum = pgEnum("ai_job_type", [
  "resume_tailor",
  "cover_letter_generate",
  "interview_feedback",
  "portfolio_generate",
  "content_enrich",
]);

export const aiJobStatusEnum = pgEnum("ai_job_status", [
  "queue_pending",
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

// Content
export const contentSourceTypeEnum = pgEnum("content_source_type", [
  "blog",
  "news",
  "job_board",
  "company",
  "educational",
]);

// Crawler
export const crawlerTaskStatusEnum = pgEnum("crawler_task_status", [
  "pending",
  "running",
  "completed",
  "failed",
]);

export const crawlerResultStatusEnum = pgEnum("crawler_result_status", [
  "new",
  "updated",
  "duplicate",
  "error",
]);
