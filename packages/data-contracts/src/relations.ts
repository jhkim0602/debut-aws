import { relations } from "drizzle-orm";
import { users, userProfiles } from "./schema/user.js";
import { resumeDocuments, resumeSections } from "./schema/resume.js";
import { coverLetters, coverLetterItems } from "./schema/cover-letter.js";
import { portfolios, portfolioSections, portfolioAssets } from "./schema/portfolio.js";
import { jobPostings, jobApplications, jobBookmarks } from "./schema/job.js";
import {
  interviewSessions,
  interviewQuestions,
  interviewAnswers,
  interviewReports,
} from "./schema/interview.js";
import { workspaces, workspaceMembers, workspaceDocuments } from "./schema/workspace.js";
import { communities, communityPosts, communityComments } from "./schema/community.js";
import { notifications, notificationPreferences } from "./schema/notification.js";
import { contentSources, contentItems, contentTags } from "./schema/content.js";
import { aiJobs, aiJobResults } from "./schema/ai-job.js";
import { crawlerTasks, crawlerResults } from "./schema/crawler.js";

// ─── User Relations ──────────────────────────────────────────────────────────

export const usersRelations = relations(users, ({ one, many }) => ({
  profile: one(userProfiles, {
    fields: [users.id],
    references: [userProfiles.userId],
  }),
  resumeDocuments: many(resumeDocuments),
  coverLetters: many(coverLetters),
  portfolios: many(portfolios),
  jobPostings: many(jobPostings),
  jobBookmarks: many(jobBookmarks),
  interviewSessions: many(interviewSessions),
  workspacesOwned: many(workspaces),
  workspaceMemberships: many(workspaceMembers),
  communitiesOwned: many(communities),
  communityPosts: many(communityPosts),
  communityComments: many(communityComments),
  notifications: many(notifications),
  notificationPreferences: one(notificationPreferences, {
    fields: [users.id],
    references: [notificationPreferences.userId],
  }),
  aiJobs: many(aiJobs),
}));

export const userProfilesRelations = relations(userProfiles, ({ one }) => ({
  user: one(users, {
    fields: [userProfiles.userId],
    references: [users.id],
  }),
}));

// ─── Resume Relations ────────────────────────────────────────────────────────

export const resumeDocumentsRelations = relations(resumeDocuments, ({ one, many }) => ({
  user: one(users, {
    fields: [resumeDocuments.userId],
    references: [users.id],
  }),
  targetPosting: one(jobPostings, {
    fields: [resumeDocuments.targetPostingId],
    references: [jobPostings.id],
  }),
  sections: many(resumeSections),
  applications: many(jobApplications),
}));

export const resumeSectionsRelations = relations(resumeSections, ({ one }) => ({
  document: one(resumeDocuments, {
    fields: [resumeSections.documentId],
    references: [resumeDocuments.id],
  }),
}));

// ─── Cover Letter Relations ──────────────────────────────────────────────────

export const coverLettersRelations = relations(coverLetters, ({ one, many }) => ({
  user: one(users, {
    fields: [coverLetters.userId],
    references: [users.id],
  }),
  targetPosting: one(jobPostings, {
    fields: [coverLetters.targetPostingId],
    references: [jobPostings.id],
  }),
  items: many(coverLetterItems),
  applications: many(jobApplications),
}));

export const coverLetterItemsRelations = relations(coverLetterItems, ({ one }) => ({
  letter: one(coverLetters, {
    fields: [coverLetterItems.letterId],
    references: [coverLetters.id],
  }),
  sourceResume: one(resumeDocuments, {
    fields: [coverLetterItems.sourceResumeId],
    references: [resumeDocuments.id],
  }),
}));

// ─── Portfolio Relations ─────────────────────────────────────────────────────

export const portfoliosRelations = relations(portfolios, ({ one, many }) => ({
  user: one(users, {
    fields: [portfolios.userId],
    references: [users.id],
  }),
  sections: many(portfolioSections),
  assets: many(portfolioAssets),
}));

export const portfolioSectionsRelations = relations(portfolioSections, ({ one }) => ({
  portfolio: one(portfolios, {
    fields: [portfolioSections.portfolioId],
    references: [portfolios.id],
  }),
}));

export const portfolioAssetsRelations = relations(portfolioAssets, ({ one }) => ({
  portfolio: one(portfolios, {
    fields: [portfolioAssets.portfolioId],
    references: [portfolios.id],
  }),
}));

// ─── Job Relations ───────────────────────────────────────────────────────────

export const jobPostingsRelations = relations(jobPostings, ({ one, many }) => ({
  user: one(users, {
    fields: [jobPostings.userId],
    references: [users.id],
  }),
  applications: many(jobApplications),
  bookmarks: many(jobBookmarks),
}));

export const jobApplicationsRelations = relations(jobApplications, ({ one }) => ({
  posting: one(jobPostings, {
    fields: [jobApplications.postingId],
    references: [jobPostings.id],
  }),
  resume: one(resumeDocuments, {
    fields: [jobApplications.resumeId],
    references: [resumeDocuments.id],
  }),
  coverLetter: one(coverLetters, {
    fields: [jobApplications.coverLetterId],
    references: [coverLetters.id],
  }),
}));

export const jobBookmarksRelations = relations(jobBookmarks, ({ one }) => ({
  user: one(users, {
    fields: [jobBookmarks.userId],
    references: [users.id],
  }),
  posting: one(jobPostings, {
    fields: [jobBookmarks.postingId],
    references: [jobPostings.id],
  }),
}));

// ─── Interview Relations ─────────────────────────────────────────────────────

export const interviewSessionsRelations = relations(interviewSessions, ({ one, many }) => ({
  user: one(users, {
    fields: [interviewSessions.userId],
    references: [users.id],
  }),
  questions: many(interviewQuestions),
  report: one(interviewReports, {
    fields: [interviewSessions.id],
    references: [interviewReports.sessionId],
  }),
}));

export const interviewQuestionsRelations = relations(interviewQuestions, ({ one, many }) => ({
  session: one(interviewSessions, {
    fields: [interviewQuestions.sessionId],
    references: [interviewSessions.id],
  }),
  answers: many(interviewAnswers),
}));

export const interviewAnswersRelations = relations(interviewAnswers, ({ one }) => ({
  question: one(interviewQuestions, {
    fields: [interviewAnswers.questionId],
    references: [interviewQuestions.id],
  }),
}));

export const interviewReportsRelations = relations(interviewReports, ({ one }) => ({
  session: one(interviewSessions, {
    fields: [interviewReports.sessionId],
    references: [interviewSessions.id],
  }),
}));

// ─── Workspace Relations ─────────────────────────────────────────────────────

export const workspacesRelations = relations(workspaces, ({ one, many }) => ({
  owner: one(users, {
    fields: [workspaces.ownerId],
    references: [users.id],
  }),
  members: many(workspaceMembers),
  documents: many(workspaceDocuments),
}));

export const workspaceMembersRelations = relations(workspaceMembers, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [workspaceMembers.workspaceId],
    references: [workspaces.id],
  }),
  user: one(users, {
    fields: [workspaceMembers.userId],
    references: [users.id],
  }),
}));

export const workspaceDocumentsRelations = relations(workspaceDocuments, ({ one }) => ({
  workspace: one(workspaces, {
    fields: [workspaceDocuments.workspaceId],
    references: [workspaces.id],
  }),
}));

// ─── Community Relations ─────────────────────────────────────────────────────

export const communitiesRelations = relations(communities, ({ one, many }) => ({
  owner: one(users, {
    fields: [communities.ownerId],
    references: [users.id],
  }),
  posts: many(communityPosts),
}));

export const communityPostsRelations = relations(communityPosts, ({ one, many }) => ({
  community: one(communities, {
    fields: [communityPosts.communityId],
    references: [communities.id],
  }),
  author: one(users, {
    fields: [communityPosts.authorId],
    references: [users.id],
  }),
  comments: many(communityComments),
}));

export const communityCommentsRelations = relations(communityComments, ({ one, many }) => ({
  post: one(communityPosts, {
    fields: [communityComments.postId],
    references: [communityPosts.id],
  }),
  author: one(users, {
    fields: [communityComments.authorId],
    references: [users.id],
  }),
  parent: one(communityComments, {
    fields: [communityComments.parentId],
    references: [communityComments.id],
    relationName: "commentReplies",
  }),
  replies: many(communityComments, { relationName: "commentReplies" }),
}));

// ─── Notification Relations ──────────────────────────────────────────────────

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(users, {
    fields: [notifications.userId],
    references: [users.id],
  }),
}));

export const notificationPreferencesRelations = relations(notificationPreferences, ({ one }) => ({
  user: one(users, {
    fields: [notificationPreferences.userId],
    references: [users.id],
  }),
}));

// ─── Content Relations ───────────────────────────────────────────────────────

export const contentSourcesRelations = relations(contentSources, ({ many }) => ({
  items: many(contentItems),
  crawlerTasks: many(crawlerTasks),
}));

export const contentItemsRelations = relations(contentItems, ({ one, many }) => ({
  source: one(contentSources, {
    fields: [contentItems.sourceId],
    references: [contentSources.id],
  }),
  tags: many(contentTags),
}));

export const contentTagsRelations = relations(contentTags, ({ one }) => ({
  item: one(contentItems, {
    fields: [contentTags.itemId],
    references: [contentItems.id],
  }),
}));

// ─── AI Job Relations ────────────────────────────────────────────────────────

export const aiJobsRelations = relations(aiJobs, ({ one, many }) => ({
  user: one(users, {
    fields: [aiJobs.userId],
    references: [users.id],
  }),
  results: many(aiJobResults),
}));

export const aiJobResultsRelations = relations(aiJobResults, ({ one }) => ({
  job: one(aiJobs, {
    fields: [aiJobResults.jobId],
    references: [aiJobs.id],
  }),
}));

// ─── Crawler Relations ───────────────────────────────────────────────────────

export const crawlerTasksRelations = relations(crawlerTasks, ({ one, many }) => ({
  source: one(contentSources, {
    fields: [crawlerTasks.sourceId],
    references: [contentSources.id],
  }),
  results: many(crawlerResults),
}));

export const crawlerResultsRelations = relations(crawlerResults, ({ one }) => ({
  task: one(crawlerTasks, {
    fields: [crawlerResults.taskId],
    references: [crawlerTasks.id],
  }),
  item: one(contentItems, {
    fields: [crawlerResults.itemId],
    references: [contentItems.id],
  }),
}));
