-- Migration: 0002_full_schema
-- Adds all domain tables for the 15 UoW

-- =============================================================================
-- ENUM TYPES
-- =============================================================================

CREATE TYPE "resume_section_type" AS ENUM (
  'summary', 'experience', 'education', 'skills', 'certifications', 'custom'
);

CREATE TYPE "cover_letter_status" AS ENUM ('draft', 'completed');

CREATE TYPE "portfolio_section_type" AS ENUM (
  'intro', 'project', 'experience', 'skills', 'contact'
);

CREATE TYPE "job_posting_status" AS ENUM (
  'bookmarked', 'applying', 'applied', 'interview', 'offered', 'rejected', 'accepted'
);

CREATE TYPE "job_application_result" AS ENUM ('pending', 'passed', 'failed');

CREATE TYPE "interview_type" AS ENUM ('behavioral', 'technical', 'portfolio');

CREATE TYPE "interview_status" AS ENUM (
  'waiting', 'in_progress', 'paused', 'completed', 'cancelled'
);

CREATE TYPE "interview_difficulty" AS ENUM ('easy', 'medium', 'hard');

CREATE TYPE "workspace_type" AS ENUM ('personal', 'team');

CREATE TYPE "workspace_member_role" AS ENUM ('owner', 'editor', 'viewer');

CREATE TYPE "community_post_type" AS ENUM (
  'discussion', 'question', 'announcement', 'resource'
);

CREATE TYPE "ai_job_type" AS ENUM (
  'resume_tailor', 'cover_letter_generate', 'interview_feedback',
  'portfolio_generate', 'content_enrich'
);

CREATE TYPE "ai_job_status" AS ENUM (
  'pending', 'running', 'completed', 'failed', 'cancelled'
);

CREATE TYPE "content_source_type" AS ENUM (
  'blog', 'news', 'job_board', 'company', 'educational'
);

CREATE TYPE "crawler_task_status" AS ENUM ('pending', 'running', 'completed', 'failed');

CREATE TYPE "crawler_result_status" AS ENUM ('new', 'updated', 'duplicate', 'error');

-- =============================================================================
-- RESUME
-- =============================================================================

CREATE TABLE "resume_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "title" varchar(255) NOT NULL,
  "is_active" boolean NOT NULL DEFAULT false,
  "target_posting_id" uuid,
  "source_metadata" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz
);

CREATE INDEX "idx_resume_documents_user_id" ON "resume_documents"("user_id");

CREATE TABLE "resume_sections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "document_id" uuid NOT NULL REFERENCES "resume_documents"("id"),
  "type" "resume_section_type" NOT NULL,
  "order" integer NOT NULL,
  "content" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz
);

CREATE INDEX "idx_resume_sections_document_id" ON "resume_sections"("document_id");

-- =============================================================================
-- COVER LETTER
-- =============================================================================

CREATE TABLE "cover_letters" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "title" varchar(255) NOT NULL,
  "target_posting_id" uuid,
  "status" "cover_letter_status" NOT NULL DEFAULT 'draft',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz
);

CREATE INDEX "idx_cover_letters_user_id" ON "cover_letters"("user_id");

CREATE TABLE "cover_letter_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "letter_id" uuid NOT NULL REFERENCES "cover_letters"("id"),
  "question" text NOT NULL,
  "answer" text NOT NULL,
  "source_resume_id" uuid REFERENCES "resume_documents"("id"),
  "tag" varchar(255),
  "order" integer NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_cover_letter_items_letter_id" ON "cover_letter_items"("letter_id");

-- =============================================================================
-- PORTFOLIO
-- =============================================================================

CREATE TABLE "portfolios" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "title" varchar(255) NOT NULL,
  "slug" varchar(255) UNIQUE NOT NULL,
  "description" text,
  "is_published" boolean NOT NULL DEFAULT false,
  "published_url" varchar(1024),
  "theme" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz
);

CREATE INDEX "idx_portfolios_user_id" ON "portfolios"("user_id");

CREATE TABLE "portfolio_sections" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "portfolio_id" uuid NOT NULL REFERENCES "portfolios"("id"),
  "type" "portfolio_section_type" NOT NULL,
  "order" integer NOT NULL,
  "content" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_portfolio_sections_portfolio_id" ON "portfolio_sections"("portfolio_id");

CREATE TABLE "portfolio_assets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "portfolio_id" uuid NOT NULL REFERENCES "portfolios"("id"),
  "key" varchar(512) NOT NULL,
  "url" varchar(1024) NOT NULL,
  "mime_type" varchar(255) NOT NULL,
  "size_bytes" integer NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_portfolio_assets_portfolio_id" ON "portfolio_assets"("portfolio_id");

-- =============================================================================
-- JOB
-- =============================================================================

CREATE TABLE "job_postings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "company" varchar(255) NOT NULL,
  "position" varchar(255) NOT NULL,
  "url" varchar(1024) NOT NULL,
  "deadline" date,
  "status" "job_posting_status" NOT NULL DEFAULT 'bookmarked',
  "notes" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz
);

CREATE INDEX "idx_job_postings_user_id" ON "job_postings"("user_id");
CREATE INDEX "idx_job_postings_status" ON "job_postings"("status");

CREATE TABLE "job_applications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "posting_id" uuid NOT NULL REFERENCES "job_postings"("id"),
  "resume_id" uuid REFERENCES "resume_documents"("id"),
  "cover_letter_id" uuid REFERENCES "cover_letters"("id"),
  "applied_at" timestamptz NOT NULL DEFAULT now(),
  "result" "job_application_result"
);

CREATE INDEX "idx_job_applications_posting_id" ON "job_applications"("posting_id");

CREATE TABLE "job_bookmarks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "posting_id" uuid NOT NULL REFERENCES "job_postings"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "job_bookmarks_user_posting_unique" UNIQUE ("user_id", "posting_id")
);

CREATE INDEX "idx_job_bookmarks_user_id" ON "job_bookmarks"("user_id");

-- =============================================================================
-- INTERVIEW
-- =============================================================================

CREATE TABLE "interview_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "type" "interview_type" NOT NULL,
  "status" "interview_status" NOT NULL DEFAULT 'waiting',
  "config" jsonb,
  "started_at" timestamptz,
  "ended_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_interview_sessions_user_id" ON "interview_sessions"("user_id");
CREATE INDEX "idx_interview_sessions_status" ON "interview_sessions"("status");

CREATE TABLE "interview_questions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "session_id" uuid NOT NULL REFERENCES "interview_sessions"("id"),
  "order" integer NOT NULL,
  "question" text NOT NULL,
  "category" varchar(255),
  "difficulty" "interview_difficulty" NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_interview_questions_session_id" ON "interview_questions"("session_id");

CREATE TABLE "interview_answers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "question_id" uuid NOT NULL REFERENCES "interview_questions"("id"),
  "audio_url" varchar(1024),
  "transcript" text,
  "ai_feedback" jsonb,
  "score" integer,
  "answered_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_interview_answers_question_id" ON "interview_answers"("question_id");

CREATE TABLE "interview_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "session_id" uuid UNIQUE NOT NULL REFERENCES "interview_sessions"("id"),
  "overall_score" integer NOT NULL,
  "strengths" jsonb NOT NULL,
  "improvements" jsonb NOT NULL,
  "detailed_feedback" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

-- =============================================================================
-- WORKSPACE
-- =============================================================================

CREATE TABLE "workspaces" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "owner_id" uuid NOT NULL REFERENCES "users"("id"),
  "name" varchar(255) NOT NULL,
  "type" "workspace_type" NOT NULL DEFAULT 'personal',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz
);

CREATE INDEX "idx_workspaces_owner_id" ON "workspaces"("owner_id");

CREATE TABLE "workspace_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id"),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "role" "workspace_member_role" NOT NULL DEFAULT 'viewer',
  "joined_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "workspace_members_workspace_user_unique" UNIQUE ("workspace_id", "user_id")
);

CREATE INDEX "idx_workspace_members_workspace_id" ON "workspace_members"("workspace_id");
CREATE INDEX "idx_workspace_members_user_id" ON "workspace_members"("user_id");

CREATE TABLE "workspace_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces"("id"),
  "title" varchar(255) NOT NULL,
  "content_type" varchar(255) NOT NULL,
  "yjs_state" bytea,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz
);

CREATE INDEX "idx_workspace_documents_workspace_id" ON "workspace_documents"("workspace_id");

-- =============================================================================
-- COMMUNITY
-- =============================================================================

CREATE TABLE "communities" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" varchar(255) NOT NULL,
  "slug" varchar(255) UNIQUE NOT NULL,
  "description" text,
  "owner_id" uuid NOT NULL REFERENCES "users"("id"),
  "is_public" boolean NOT NULL DEFAULT true,
  "member_count" integer NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_communities_owner_id" ON "communities"("owner_id");

CREATE TABLE "community_posts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "community_id" uuid NOT NULL REFERENCES "communities"("id"),
  "author_id" uuid NOT NULL REFERENCES "users"("id"),
  "title" varchar(255) NOT NULL,
  "content" text NOT NULL,
  "type" "community_post_type" NOT NULL DEFAULT 'discussion',
  "like_count" integer NOT NULL DEFAULT 0,
  "comment_count" integer NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz
);

CREATE INDEX "idx_community_posts_community_id" ON "community_posts"("community_id");
CREATE INDEX "idx_community_posts_author_id" ON "community_posts"("author_id");

CREATE TABLE "community_comments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "post_id" uuid NOT NULL REFERENCES "community_posts"("id"),
  "author_id" uuid NOT NULL REFERENCES "users"("id"),
  "content" text NOT NULL,
  "parent_id" uuid REFERENCES "community_comments"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_community_comments_post_id" ON "community_comments"("post_id");
CREATE INDEX "idx_community_comments_author_id" ON "community_comments"("author_id");

-- =============================================================================
-- NOTIFICATION
-- =============================================================================

CREATE TABLE "notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "type" varchar(255) NOT NULL,
  "title" varchar(255) NOT NULL,
  "body" text,
  "data" jsonb DEFAULT '{}'::jsonb,
  "is_read" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_notifications_user_id" ON "notifications"("user_id");
CREATE INDEX "idx_notifications_user_unread" ON "notifications"("user_id") WHERE "is_read" = false;

CREATE TABLE "notification_preferences" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid UNIQUE NOT NULL REFERENCES "users"("id"),
  "email_enabled" boolean NOT NULL DEFAULT true,
  "push_enabled" boolean NOT NULL DEFAULT true,
  "channels" jsonb DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

-- =============================================================================
-- CONTENT
-- =============================================================================

CREATE TABLE "content_sources" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" varchar(255) NOT NULL,
  "url" varchar(1024) NOT NULL,
  "type" "content_source_type" NOT NULL,
  "scrape_config" jsonb,
  "is_active" boolean NOT NULL DEFAULT true,
  "last_scraped_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE "content_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "source_id" uuid NOT NULL REFERENCES "content_sources"("id"),
  "external_id" varchar(512) NOT NULL,
  "title" varchar(512) NOT NULL,
  "url" varchar(1024) NOT NULL,
  "content" text,
  "content_hash" varchar(128) NOT NULL,
  "metadata" jsonb,
  "published_at" timestamptz,
  "scraped_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_content_items_source_id" ON "content_items"("source_id");
CREATE INDEX "idx_content_items_external_id" ON "content_items"("external_id");
CREATE INDEX "idx_content_items_content_hash" ON "content_items"("content_hash");

CREATE TABLE "content_tags" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "item_id" uuid NOT NULL REFERENCES "content_items"("id"),
  "tag" varchar(255) NOT NULL,
  "confidence" real
);

CREATE INDEX "idx_content_tags_item_id" ON "content_tags"("item_id");
CREATE INDEX "idx_content_tags_tag" ON "content_tags"("tag");

-- =============================================================================
-- AI JOBS
-- =============================================================================

CREATE TABLE "ai_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "type" "ai_job_type" NOT NULL,
  "status" "ai_job_status" NOT NULL DEFAULT 'pending',
  "input" jsonb NOT NULL,
  "output" jsonb,
  "error" jsonb,
  "attempts" integer NOT NULL DEFAULT 0,
  "max_attempts" integer NOT NULL DEFAULT 3,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "started_at" timestamptz,
  "completed_at" timestamptz
);

CREATE INDEX "idx_ai_jobs_user_id" ON "ai_jobs"("user_id");
CREATE INDEX "idx_ai_jobs_status" ON "ai_jobs"("status");
CREATE INDEX "idx_ai_jobs_type_status" ON "ai_jobs"("type", "status");

CREATE TABLE "ai_job_results" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "job_id" uuid NOT NULL REFERENCES "ai_jobs"("id"),
  "result_type" varchar(255) NOT NULL,
  "data" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_ai_job_results_job_id" ON "ai_job_results"("job_id");

-- =============================================================================
-- CRAWLER
-- =============================================================================

CREATE TABLE "crawler_tasks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "source_id" uuid NOT NULL REFERENCES "content_sources"("id"),
  "status" "crawler_task_status" NOT NULL DEFAULT 'pending',
  "config" jsonb,
  "result_count" integer NOT NULL DEFAULT 0,
  "error" text,
  "started_at" timestamptz,
  "completed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_crawler_tasks_source_id" ON "crawler_tasks"("source_id");
CREATE INDEX "idx_crawler_tasks_status" ON "crawler_tasks"("status");

CREATE TABLE "crawler_results" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "task_id" uuid NOT NULL REFERENCES "crawler_tasks"("id"),
  "item_id" uuid REFERENCES "content_items"("id"),
  "status" "crawler_result_status" NOT NULL,
  "raw_data" jsonb NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_crawler_results_task_id" ON "crawler_results"("task_id");

-- =============================================================================
-- DEFERRED FK: resume_documents.target_posting_id -> job_postings.id
-- (Added after job_postings table exists)
-- =============================================================================

ALTER TABLE "resume_documents"
  ADD CONSTRAINT "fk_resume_documents_target_posting"
  FOREIGN KEY ("target_posting_id") REFERENCES "job_postings"("id");

ALTER TABLE "cover_letters"
  ADD CONSTRAINT "fk_cover_letters_target_posting"
  FOREIGN KEY ("target_posting_id") REFERENCES "job_postings"("id");
