import { describe, it, expect } from "vitest";
import { getTableName, getTableColumns } from "drizzle-orm";
import * as schema from "./schema/index.js";
import * as relations from "./relations.js";

describe("schema tables", () => {
  const tables = [
    { name: "users", table: schema.users },
    { name: "user_profiles", table: schema.userProfiles },
    { name: "resume_documents", table: schema.resumeDocuments },
    { name: "resume_sections", table: schema.resumeSections },
    { name: "cover_letters", table: schema.coverLetters },
    { name: "cover_letter_items", table: schema.coverLetterItems },
    { name: "portfolios", table: schema.portfolios },
    { name: "portfolio_sections", table: schema.portfolioSections },
    { name: "portfolio_assets", table: schema.portfolioAssets },
    { name: "job_postings", table: schema.jobPostings },
    { name: "job_applications", table: schema.jobApplications },
    { name: "job_bookmarks", table: schema.jobBookmarks },
    { name: "interview_sessions", table: schema.interviewSessions },
    { name: "interview_questions", table: schema.interviewQuestions },
    { name: "interview_answers", table: schema.interviewAnswers },
    { name: "interview_reports", table: schema.interviewReports },
    { name: "workspaces", table: schema.workspaces },
    { name: "workspace_members", table: schema.workspaceMembers },
    { name: "workspace_documents", table: schema.workspaceDocuments },
    { name: "communities", table: schema.communities },
    { name: "community_posts", table: schema.communityPosts },
    { name: "community_comments", table: schema.communityComments },
    { name: "notifications", table: schema.notifications },
    { name: "notification_preferences", table: schema.notificationPreferences },
    { name: "content_sources", table: schema.contentSources },
    { name: "content_items", table: schema.contentItems },
    { name: "content_tags", table: schema.contentTags },
    { name: "ai_jobs", table: schema.aiJobs },
    { name: "ai_job_results", table: schema.aiJobResults },
    { name: "crawler_tasks", table: schema.crawlerTasks },
    { name: "crawler_results", table: schema.crawlerResults },
  ];

  it("exports all 31 tables", () => {
    expect(tables).toHaveLength(31);
  });

  for (const { name, table } of tables) {
    it(`${name} has correct table name`, () => {
      expect(getTableName(table)).toBe(name);
    });

    it(`${name} has an id column`, () => {
      const cols = getTableColumns(table);
      expect(cols).toHaveProperty("id");
    });

    it(`${name} uses snake_case column names`, () => {
      const cols = getTableColumns(table);
      for (const [, col] of Object.entries(cols)) {
        expect((col as any).name).toMatch(/^[a-z][a-z0-9_]*$/);
      }
    });
  }
});

describe("relations", () => {
  it("exports relation definitions for all tables", () => {
    const relationExports = Object.keys(relations);
    // Each table with relations should have a corresponding export
    expect(relationExports).toContain("usersRelations");
    expect(relationExports).toContain("userProfilesRelations");
    expect(relationExports).toContain("resumeDocumentsRelations");
    expect(relationExports).toContain("coverLettersRelations");
    expect(relationExports).toContain("portfoliosRelations");
    expect(relationExports).toContain("jobPostingsRelations");
    expect(relationExports).toContain("interviewSessionsRelations");
    expect(relationExports).toContain("workspacesRelations");
    expect(relationExports).toContain("communitiesRelations");
    expect(relationExports).toContain("notificationsRelations");
    expect(relationExports).toContain("contentSourcesRelations");
    expect(relationExports).toContain("contentItemsRelations");
    expect(relationExports).toContain("aiJobsRelations");
    expect(relationExports).toContain("crawlerTasksRelations");
  });
});
