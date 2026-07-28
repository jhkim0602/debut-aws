import { randomUUID } from "crypto";
import type {
  NewUser,
  NewUserProfile,
  NewResumeDocument,
  NewResumeSection,
  NewCoverLetter,
  NewCoverLetterItem,
  NewPortfolio,
  NewPortfolioSection,
  NewPortfolioAsset,
  NewJobPosting,
  NewJobApplication,
  NewJobBookmark,
  NewInterviewSession,
  NewInterviewQuestion,
  NewInterviewAnswer,
  NewInterviewReport,
  NewWorkspace,
  NewWorkspaceMember,
  NewWorkspaceDocument,
  NewCommunity,
  NewCommunityPost,
  NewCommunityComment,
  NewNotification,
  NewNotificationPreference,
  NewContentSource,
  NewContentItem,
  NewContentTag,
  NewAiJob,
  NewAiJobResult,
  NewCrawlerTask,
  NewCrawlerResult,
} from "./index.js";

// ─── Counter for unique values ───────────────────────────────────────────────

let counter = 0;
function seq(): number {
  return ++counter;
}

export function resetFactoryCounter(): void {
  counter = 0;
}

// ─── Identity & Profile ──────────────────────────────────────────────────────

export function buildUser(overrides: Partial<NewUser> = {}): NewUser {
  const n = seq();
  return {
    cognitoSub: `cognito-sub-${n}`,
    email: `user${n}@test.example.com`,
    displayName: `Test User ${n}`,
    ...overrides,
  };
}

export function buildUserProfile(overrides: Partial<NewUserProfile> = {}): NewUserProfile {
  return {
    userId: randomUUID(),
    bio: "A test user bio",
    headline: "Software Engineer",
    location: "Seoul, KR",
    careerYears: 5,
    skills: ["TypeScript", "AWS", "React"],
    socialLinks: { github: "https://github.com/testuser" },
    ...overrides,
  };
}

// ─── Resume ──────────────────────────────────────────────────────────────────

export function buildResumeDocument(overrides: Partial<NewResumeDocument> = {}): NewResumeDocument {
  const n = seq();
  return {
    userId: randomUUID(),
    title: `Resume ${n}`,
    isActive: false,
    ...overrides,
  };
}

export function buildResumeSection(overrides: Partial<NewResumeSection> = {}): NewResumeSection {
  const n = seq();
  return {
    documentId: randomUUID(),
    type: "experience",
    order: n,
    content: { company: "Test Corp", role: "Engineer", years: "2020-2024" },
    ...overrides,
  };
}

// ─── Cover Letter ────────────────────────────────────────────────────────────

export function buildCoverLetter(overrides: Partial<NewCoverLetter> = {}): NewCoverLetter {
  const n = seq();
  return {
    userId: randomUUID(),
    title: `Cover Letter ${n}`,
    status: "draft",
    ...overrides,
  };
}

export function buildCoverLetterItem(overrides: Partial<NewCoverLetterItem> = {}): NewCoverLetterItem {
  const n = seq();
  return {
    letterId: randomUUID(),
    question: `Why do you want to work here? (${n})`,
    answer: "Because I'm passionate about the mission.",
    order: n,
    ...overrides,
  };
}

// ─── Portfolio ───────────────────────────────────────────────────────────────

export function buildPortfolio(overrides: Partial<NewPortfolio> = {}): NewPortfolio {
  const n = seq();
  return {
    userId: randomUUID(),
    title: `Portfolio ${n}`,
    slug: `portfolio-${n}`,
    isPublished: false,
    ...overrides,
  };
}

export function buildPortfolioSection(overrides: Partial<NewPortfolioSection> = {}): NewPortfolioSection {
  const n = seq();
  return {
    portfolioId: randomUUID(),
    type: "project",
    order: n,
    content: { title: `Project ${n}`, description: "A sample project" },
    ...overrides,
  };
}

export function buildPortfolioAsset(overrides: Partial<NewPortfolioAsset> = {}): NewPortfolioAsset {
  const n = seq();
  return {
    portfolioId: randomUUID(),
    key: `assets/image-${n}.png`,
    url: `https://cdn.example.com/assets/image-${n}.png`,
    mimeType: "image/png",
    sizeBytes: 1024 * n,
    ...overrides,
  };
}

// ─── Job ─────────────────────────────────────────────────────────────────────

export function buildJobPosting(overrides: Partial<NewJobPosting> = {}): NewJobPosting {
  const n = seq();
  return {
    userId: randomUUID(),
    company: `Company ${n}`,
    position: `Senior Engineer ${n}`,
    url: `https://jobs.example.com/posting/${n}`,
    status: "bookmarked",
    ...overrides,
  };
}

export function buildJobApplication(overrides: Partial<NewJobApplication> = {}): NewJobApplication {
  return {
    postingId: randomUUID(),
    ...overrides,
  };
}

export function buildJobBookmark(overrides: Partial<NewJobBookmark> = {}): NewJobBookmark {
  return {
    userId: randomUUID(),
    postingId: randomUUID(),
    ...overrides,
  };
}

// ─── Interview ───────────────────────────────────────────────────────────────

export function buildInterviewSession(overrides: Partial<NewInterviewSession> = {}): NewInterviewSession {
  return {
    userId: randomUUID(),
    type: "technical",
    status: "waiting",
    ...overrides,
  };
}

export function buildInterviewQuestion(overrides: Partial<NewInterviewQuestion> = {}): NewInterviewQuestion {
  const n = seq();
  return {
    sessionId: randomUUID(),
    order: n,
    question: `Tell me about a time you solved a hard problem (${n})`,
    difficulty: "medium",
    ...overrides,
  };
}

export function buildInterviewAnswer(overrides: Partial<NewInterviewAnswer> = {}): NewInterviewAnswer {
  return {
    questionId: randomUUID(),
    transcript: "I solved a complex distributed systems issue by...",
    score: 7,
    ...overrides,
  };
}

export function buildInterviewReport(overrides: Partial<NewInterviewReport> = {}): NewInterviewReport {
  return {
    sessionId: randomUUID(),
    overallScore: 75,
    strengths: ["Clear communication", "Technical depth"],
    improvements: ["Could be more concise"],
    detailedFeedback: { summary: "Strong candidate overall" },
    ...overrides,
  };
}

// ─── Workspace ───────────────────────────────────────────────────────────────

export function buildWorkspace(overrides: Partial<NewWorkspace> = {}): NewWorkspace {
  const n = seq();
  return {
    ownerId: randomUUID(),
    name: `Workspace ${n}`,
    type: "personal",
    ...overrides,
  };
}

export function buildWorkspaceMember(overrides: Partial<NewWorkspaceMember> = {}): NewWorkspaceMember {
  return {
    workspaceId: randomUUID(),
    userId: randomUUID(),
    role: "editor",
    ...overrides,
  };
}

export function buildWorkspaceDocument(overrides: Partial<NewWorkspaceDocument> = {}): NewWorkspaceDocument {
  const n = seq();
  return {
    workspaceId: randomUUID(),
    title: `Document ${n}`,
    contentType: "text/markdown",
    ...overrides,
  };
}

// ─── Community ───────────────────────────────────────────────────────────────

export function buildCommunity(overrides: Partial<NewCommunity> = {}): NewCommunity {
  const n = seq();
  return {
    name: `Community ${n}`,
    slug: `community-${n}`,
    ownerId: randomUUID(),
    isPublic: true,
    ...overrides,
  };
}

export function buildCommunityPost(overrides: Partial<NewCommunityPost> = {}): NewCommunityPost {
  const n = seq();
  return {
    communityId: randomUUID(),
    authorId: randomUUID(),
    title: `Post ${n}`,
    content: `This is the content of post ${n}`,
    type: "discussion",
    ...overrides,
  };
}

export function buildCommunityComment(overrides: Partial<NewCommunityComment> = {}): NewCommunityComment {
  const n = seq();
  return {
    postId: randomUUID(),
    authorId: randomUUID(),
    content: `Comment ${n} on this post`,
    ...overrides,
  };
}

// ─── Notification ────────────────────────────────────────────────────────────

export function buildNotification(overrides: Partial<NewNotification> = {}): NewNotification {
  const n = seq();
  return {
    userId: randomUUID(),
    type: "job_update",
    title: `Notification ${n}`,
    body: `Something happened (${n})`,
    isRead: false,
    ...overrides,
  };
}

export function buildNotificationPreference(overrides: Partial<NewNotificationPreference> = {}): NewNotificationPreference {
  return {
    userId: randomUUID(),
    emailEnabled: true,
    pushEnabled: true,
    channels: { job_updates: true, community: true },
    ...overrides,
  };
}

// ─── Content ─────────────────────────────────────────────────────────────────

export function buildContentSource(overrides: Partial<NewContentSource> = {}): NewContentSource {
  const n = seq();
  return {
    name: `Source ${n}`,
    url: `https://source${n}.example.com`,
    type: "blog",
    isActive: true,
    ...overrides,
  };
}

export function buildContentItem(overrides: Partial<NewContentItem> = {}): NewContentItem {
  const n = seq();
  return {
    sourceId: randomUUID(),
    externalId: `ext-${n}`,
    title: `Content Item ${n}`,
    url: `https://content.example.com/item/${n}`,
    contentHash: `hash-${n}-${Date.now()}`,
    ...overrides,
  };
}

export function buildContentTag(overrides: Partial<NewContentTag> = {}): NewContentTag {
  const n = seq();
  return {
    itemId: randomUUID(),
    tag: `tag-${n}`,
    confidence: 0.85,
    ...overrides,
  };
}

// ─── AI Jobs ─────────────────────────────────────────────────────────────────

export function buildAiJob(overrides: Partial<NewAiJob> = {}): NewAiJob {
  return {
    userId: randomUUID(),
    type: "resume_tailor",
    status: "pending",
    input: { resumeId: randomUUID(), postingId: randomUUID() },
    ...overrides,
  };
}

export function buildAiJobResult(overrides: Partial<NewAiJobResult> = {}): NewAiJobResult {
  return {
    jobId: randomUUID(),
    resultType: "tailored_resume",
    data: { sections: [] },
    ...overrides,
  };
}

// ─── Crawler ─────────────────────────────────────────────────────────────────

export function buildCrawlerTask(overrides: Partial<NewCrawlerTask> = {}): NewCrawlerTask {
  return {
    sourceId: randomUUID(),
    status: "pending",
    ...overrides,
  };
}

export function buildCrawlerResult(overrides: Partial<NewCrawlerResult> = {}): NewCrawlerResult {
  return {
    taskId: randomUUID(),
    status: "new",
    rawData: { url: "https://example.com", title: "Test" },
    ...overrides,
  };
}
