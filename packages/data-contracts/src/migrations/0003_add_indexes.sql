-- Migration: 0003_add_indexes
-- Adds indexes for foreign keys and common query patterns
-- These match the Drizzle schema index definitions added in Bolt 03

-- =============================================================================
-- USERS (email and cognito_sub already have unique indexes from 0001)
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_users_cognito_sub" ON "users"("cognito_sub");
CREATE INDEX IF NOT EXISTS "idx_users_email" ON "users"("email");

-- =============================================================================
-- RESUME (idx_resume_documents_user_id already in 0002, add if missing)
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_resume_documents_user_id" ON "resume_documents"("user_id");
CREATE INDEX IF NOT EXISTS "idx_resume_sections_document_id" ON "resume_sections"("document_id");

-- =============================================================================
-- COVER LETTER
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_cover_letters_user_id" ON "cover_letters"("user_id");
CREATE INDEX IF NOT EXISTS "idx_cover_letter_items_letter_id" ON "cover_letter_items"("letter_id");

-- =============================================================================
-- PORTFOLIO
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_portfolios_user_id" ON "portfolios"("user_id");
CREATE INDEX IF NOT EXISTS "idx_portfolio_sections_portfolio_id" ON "portfolio_sections"("portfolio_id");
CREATE INDEX IF NOT EXISTS "idx_portfolio_assets_portfolio_id" ON "portfolio_assets"("portfolio_id");

-- =============================================================================
-- JOB
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_job_postings_user_id" ON "job_postings"("user_id");
CREATE INDEX IF NOT EXISTS "idx_job_postings_status" ON "job_postings"("status");
CREATE INDEX IF NOT EXISTS "idx_job_applications_posting_id" ON "job_applications"("posting_id");
CREATE INDEX IF NOT EXISTS "idx_job_bookmarks_user_id" ON "job_bookmarks"("user_id");

-- =============================================================================
-- INTERVIEW
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_interview_sessions_user_id" ON "interview_sessions"("user_id");
CREATE INDEX IF NOT EXISTS "idx_interview_sessions_status" ON "interview_sessions"("status");
CREATE INDEX IF NOT EXISTS "idx_interview_questions_session_id" ON "interview_questions"("session_id");
CREATE INDEX IF NOT EXISTS "idx_interview_answers_question_id" ON "interview_answers"("question_id");

-- =============================================================================
-- WORKSPACE
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_workspaces_owner_id" ON "workspaces"("owner_id");
CREATE INDEX IF NOT EXISTS "idx_workspace_members_workspace_id" ON "workspace_members"("workspace_id");
CREATE INDEX IF NOT EXISTS "idx_workspace_members_user_id" ON "workspace_members"("user_id");
CREATE INDEX IF NOT EXISTS "idx_workspace_documents_workspace_id" ON "workspace_documents"("workspace_id");

-- =============================================================================
-- COMMUNITY
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_communities_owner_id" ON "communities"("owner_id");
CREATE INDEX IF NOT EXISTS "idx_community_posts_community_id" ON "community_posts"("community_id");
CREATE INDEX IF NOT EXISTS "idx_community_posts_author_id" ON "community_posts"("author_id");
CREATE INDEX IF NOT EXISTS "idx_community_comments_post_id" ON "community_comments"("post_id");
CREATE INDEX IF NOT EXISTS "idx_community_comments_author_id" ON "community_comments"("author_id");

-- =============================================================================
-- NOTIFICATION
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_notifications_user_id" ON "notifications"("user_id");
CREATE INDEX IF NOT EXISTS "idx_notifications_user_unread" ON "notifications"("user_id") WHERE "is_read" = false;

-- =============================================================================
-- CONTENT
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_content_items_source_id" ON "content_items"("source_id");
CREATE INDEX IF NOT EXISTS "idx_content_items_external_id" ON "content_items"("external_id");
CREATE INDEX IF NOT EXISTS "idx_content_items_content_hash" ON "content_items"("content_hash");
CREATE INDEX IF NOT EXISTS "idx_content_tags_item_id" ON "content_tags"("item_id");
CREATE INDEX IF NOT EXISTS "idx_content_tags_tag" ON "content_tags"("tag");

-- =============================================================================
-- AI JOBS
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_ai_jobs_user_id" ON "ai_jobs"("user_id");
CREATE INDEX IF NOT EXISTS "idx_ai_jobs_status" ON "ai_jobs"("status");
CREATE INDEX IF NOT EXISTS "idx_ai_jobs_type_status" ON "ai_jobs"("type", "status");
CREATE INDEX IF NOT EXISTS "idx_ai_job_results_job_id" ON "ai_job_results"("job_id");

-- =============================================================================
-- CRAWLER
-- =============================================================================

CREATE INDEX IF NOT EXISTS "idx_crawler_tasks_source_id" ON "crawler_tasks"("source_id");
CREATE INDEX IF NOT EXISTS "idx_crawler_tasks_status" ON "crawler_tasks"("status");
CREATE INDEX IF NOT EXISTS "idx_crawler_results_task_id" ON "crawler_results"("task_id");
