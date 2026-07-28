// Schema tables
export {
  users,
  userProfiles,
  resumeDocuments,
  resumeSections,
  coverLetters,
  coverLetterItems,
  portfolios,
  portfolioSections,
  portfolioAssets,
  jobPostings,
  jobApplications,
  jobBookmarks,
  interviewSessions,
  interviewQuestions,
  interviewAnswers,
  interviewReports,
  workspaces,
  workspaceMembers,
  workspaceDocuments,
  communities,
  communityPosts,
  communityComments,
  notifications,
  notificationPreferences,
  contentSources,
  contentItems,
  contentTags,
  aiJobs,
  aiJobResults,
  crawlerTasks,
  crawlerResults,
} from "./schema/index.js";

// Relations
export {
  usersRelations,
  userProfilesRelations,
  resumeDocumentsRelations,
  resumeSectionsRelations,
  coverLettersRelations,
  coverLetterItemsRelations,
  portfoliosRelations,
  portfolioSectionsRelations,
  portfolioAssetsRelations,
  jobPostingsRelations,
  jobApplicationsRelations,
  jobBookmarksRelations,
  interviewSessionsRelations,
  interviewQuestionsRelations,
  interviewAnswersRelations,
  interviewReportsRelations,
  workspacesRelations,
  workspaceMembersRelations,
  workspaceDocumentsRelations,
  communitiesRelations,
  communityPostsRelations,
  communityCommentsRelations,
  notificationsRelations,
  notificationPreferencesRelations,
  contentSourcesRelations,
  contentItemsRelations,
  contentTagsRelations,
  aiJobsRelations,
  aiJobResultsRelations,
  crawlerTasksRelations,
  crawlerResultsRelations,
} from "./relations.js";

// Enums
export {
  resumeSectionTypeEnum,
  coverLetterStatusEnum,
  portfolioSectionTypeEnum,
  jobPostingStatusEnum,
  jobApplicationResultEnum,
  interviewTypeEnum,
  interviewStatusEnum,
  interviewDifficultyEnum,
  workspaceTypeEnum,
  workspaceMemberRoleEnum,
  communityPostTypeEnum,
  aiJobTypeEnum,
  aiJobStatusEnum,
  contentSourceTypeEnum,
  crawlerTaskStatusEnum,
  crawlerResultStatusEnum,
} from "./enums.js";

// Drizzle type utilities
export type { InferSelectModel, InferInsertModel } from "drizzle-orm";

import type { InferSelectModel, InferInsertModel } from "drizzle-orm";
import type {
  users,
  userProfiles,
  resumeDocuments,
  resumeSections,
  coverLetters,
  coverLetterItems,
  portfolios,
  portfolioSections,
  portfolioAssets,
  jobPostings,
  jobApplications,
  jobBookmarks,
  interviewSessions,
  interviewQuestions,
  interviewAnswers,
  interviewReports,
  workspaces,
  workspaceMembers,
  workspaceDocuments,
  communities,
  communityPosts,
  communityComments,
  notifications,
  notificationPreferences,
  contentSources,
  contentItems,
  contentTags,
  aiJobs,
  aiJobResults,
  crawlerTasks,
  crawlerResults,
} from "./schema/index.js";

// ─── Select Types (read from DB) ────────────────────────────────────────────

// Identity & Profile
export type User = InferSelectModel<typeof users>;
export type NewUser = InferInsertModel<typeof users>;
export type UserProfile = InferSelectModel<typeof userProfiles>;
export type NewUserProfile = InferInsertModel<typeof userProfiles>;

// Resume
export type ResumeDocument = InferSelectModel<typeof resumeDocuments>;
export type NewResumeDocument = InferInsertModel<typeof resumeDocuments>;
export type ResumeSection = InferSelectModel<typeof resumeSections>;
export type NewResumeSection = InferInsertModel<typeof resumeSections>;

// Cover Letter
export type CoverLetter = InferSelectModel<typeof coverLetters>;
export type NewCoverLetter = InferInsertModel<typeof coverLetters>;
export type CoverLetterItem = InferSelectModel<typeof coverLetterItems>;
export type NewCoverLetterItem = InferInsertModel<typeof coverLetterItems>;

// Portfolio
export type Portfolio = InferSelectModel<typeof portfolios>;
export type NewPortfolio = InferInsertModel<typeof portfolios>;
export type PortfolioSection = InferSelectModel<typeof portfolioSections>;
export type NewPortfolioSection = InferInsertModel<typeof portfolioSections>;
export type PortfolioAsset = InferSelectModel<typeof portfolioAssets>;
export type NewPortfolioAsset = InferInsertModel<typeof portfolioAssets>;

// Job
export type JobPosting = InferSelectModel<typeof jobPostings>;
export type NewJobPosting = InferInsertModel<typeof jobPostings>;
export type JobApplication = InferSelectModel<typeof jobApplications>;
export type NewJobApplication = InferInsertModel<typeof jobApplications>;
export type JobBookmark = InferSelectModel<typeof jobBookmarks>;
export type NewJobBookmark = InferInsertModel<typeof jobBookmarks>;

// Interview
export type InterviewSession = InferSelectModel<typeof interviewSessions>;
export type NewInterviewSession = InferInsertModel<typeof interviewSessions>;
export type InterviewQuestion = InferSelectModel<typeof interviewQuestions>;
export type NewInterviewQuestion = InferInsertModel<typeof interviewQuestions>;
export type InterviewAnswer = InferSelectModel<typeof interviewAnswers>;
export type NewInterviewAnswer = InferInsertModel<typeof interviewAnswers>;
export type InterviewReport = InferSelectModel<typeof interviewReports>;
export type NewInterviewReport = InferInsertModel<typeof interviewReports>;

// Workspace
export type Workspace = InferSelectModel<typeof workspaces>;
export type NewWorkspace = InferInsertModel<typeof workspaces>;
export type WorkspaceMember = InferSelectModel<typeof workspaceMembers>;
export type NewWorkspaceMember = InferInsertModel<typeof workspaceMembers>;
export type WorkspaceDocument = InferSelectModel<typeof workspaceDocuments>;
export type NewWorkspaceDocument = InferInsertModel<typeof workspaceDocuments>;

// Community
export type Community = InferSelectModel<typeof communities>;
export type NewCommunity = InferInsertModel<typeof communities>;
export type CommunityPost = InferSelectModel<typeof communityPosts>;
export type NewCommunityPost = InferInsertModel<typeof communityPosts>;
export type CommunityComment = InferSelectModel<typeof communityComments>;
export type NewCommunityComment = InferInsertModel<typeof communityComments>;

// Notification
export type Notification = InferSelectModel<typeof notifications>;
export type NewNotification = InferInsertModel<typeof notifications>;
export type NotificationPreference = InferSelectModel<typeof notificationPreferences>;
export type NewNotificationPreference = InferInsertModel<typeof notificationPreferences>;

// Content
export type ContentSource = InferSelectModel<typeof contentSources>;
export type NewContentSource = InferInsertModel<typeof contentSources>;
export type ContentItem = InferSelectModel<typeof contentItems>;
export type NewContentItem = InferInsertModel<typeof contentItems>;
export type ContentTag = InferSelectModel<typeof contentTags>;
export type NewContentTag = InferInsertModel<typeof contentTags>;

// AI Jobs
export type AiJob = InferSelectModel<typeof aiJobs>;
export type NewAiJob = InferInsertModel<typeof aiJobs>;
export type AiJobResult = InferSelectModel<typeof aiJobResults>;
export type NewAiJobResult = InferInsertModel<typeof aiJobResults>;

// Crawler
export type CrawlerTask = InferSelectModel<typeof crawlerTasks>;
export type NewCrawlerTask = InferInsertModel<typeof crawlerTasks>;
export type CrawlerResult = InferSelectModel<typeof crawlerResults>;
export type NewCrawlerResult = InferInsertModel<typeof crawlerResults>;
