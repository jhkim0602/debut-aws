import { describe, it, expect, beforeEach } from "vitest";
import {
  buildUser,
  buildUserProfile,
  buildResumeDocument,
  buildResumeSection,
  buildCoverLetter,
  buildCoverLetterItem,
  buildPortfolio,
  buildPortfolioSection,
  buildPortfolioAsset,
  buildJobPosting,
  buildJobApplication,
  buildJobBookmark,
  buildInterviewSession,
  buildInterviewQuestion,
  buildInterviewAnswer,
  buildInterviewReport,
  buildWorkspace,
  buildWorkspaceMember,
  buildWorkspaceDocument,
  buildCommunity,
  buildCommunityPost,
  buildCommunityComment,
  buildNotification,
  buildNotificationPreference,
  buildContentSource,
  buildContentItem,
  buildContentTag,
  buildAiJob,
  buildAiJobResult,
  buildCrawlerTask,
  buildCrawlerResult,
  resetFactoryCounter,
} from "./test-utils.js";

describe("test-utils factories", () => {
  beforeEach(() => {
    resetFactoryCounter();
  });

  it("buildUser produces unique emails", () => {
    const u1 = buildUser();
    const u2 = buildUser();
    expect(u1.email).not.toBe(u2.email);
    expect(u1.cognitoSub).not.toBe(u2.cognitoSub);
  });

  it("buildUser accepts overrides", () => {
    const u = buildUser({ email: "custom@test.com" });
    expect(u.email).toBe("custom@test.com");
  });

  it("buildUserProfile has required fields", () => {
    const p = buildUserProfile();
    expect(p.userId).toBeDefined();
    expect(p.skills).toBeInstanceOf(Array);
  });

  it("buildResumeDocument has userId and title", () => {
    const r = buildResumeDocument();
    expect(r.userId).toBeDefined();
    expect(r.title).toContain("Resume");
  });

  it("buildResumeSection has content and type", () => {
    const s = buildResumeSection();
    expect(s.documentId).toBeDefined();
    expect(s.type).toBe("experience");
    expect(s.content).toBeDefined();
  });

  it("buildCoverLetter has default draft status", () => {
    const cl = buildCoverLetter();
    expect(cl.status).toBe("draft");
  });

  it("buildCoverLetterItem has question and answer", () => {
    const item = buildCoverLetterItem();
    expect(item.question).toBeDefined();
    expect(item.answer).toBeDefined();
  });

  it("buildPortfolio has slug", () => {
    const p = buildPortfolio();
    expect(p.slug).toContain("portfolio-");
  });

  it("buildPortfolioSection has content", () => {
    const s = buildPortfolioSection();
    expect(s.content).toBeDefined();
    expect(s.type).toBe("project");
  });

  it("buildPortfolioAsset has file metadata", () => {
    const a = buildPortfolioAsset();
    expect(a.mimeType).toBe("image/png");
    expect(a.sizeBytes).toBeGreaterThan(0);
  });

  it("buildJobPosting has company and position", () => {
    const j = buildJobPosting();
    expect(j.company).toContain("Company");
    expect(j.position).toContain("Engineer");
  });

  it("buildJobApplication has postingId", () => {
    const a = buildJobApplication();
    expect(a.postingId).toBeDefined();
  });

  it("buildJobBookmark has userId and postingId", () => {
    const b = buildJobBookmark();
    expect(b.userId).toBeDefined();
    expect(b.postingId).toBeDefined();
  });

  it("buildInterviewSession has type and status", () => {
    const s = buildInterviewSession();
    expect(s.type).toBe("technical");
    expect(s.status).toBe("waiting");
  });

  it("buildInterviewQuestion has difficulty", () => {
    const q = buildInterviewQuestion();
    expect(q.difficulty).toBe("medium");
    expect(q.question).toBeDefined();
  });

  it("buildInterviewAnswer has transcript", () => {
    const a = buildInterviewAnswer();
    expect(a.transcript).toBeDefined();
  });

  it("buildInterviewReport has scores", () => {
    const r = buildInterviewReport();
    expect(r.overallScore).toBe(75);
    expect(r.strengths).toBeInstanceOf(Array);
    expect(r.improvements).toBeInstanceOf(Array);
  });

  it("buildWorkspace has name and type", () => {
    const w = buildWorkspace();
    expect(w.name).toContain("Workspace");
    expect(w.type).toBe("personal");
  });

  it("buildWorkspaceMember has role", () => {
    const m = buildWorkspaceMember();
    expect(m.role).toBe("editor");
  });

  it("buildWorkspaceDocument has title and contentType", () => {
    const d = buildWorkspaceDocument();
    expect(d.title).toContain("Document");
    expect(d.contentType).toBe("text/markdown");
  });

  it("buildCommunity has slug", () => {
    const c = buildCommunity();
    expect(c.slug).toContain("community-");
    expect(c.isPublic).toBe(true);
  });

  it("buildCommunityPost has content", () => {
    const p = buildCommunityPost();
    expect(p.title).toContain("Post");
    expect(p.content).toBeDefined();
  });

  it("buildCommunityComment has content", () => {
    const c = buildCommunityComment();
    expect(c.content).toContain("Comment");
  });

  it("buildNotification has type and title", () => {
    const n = buildNotification();
    expect(n.type).toBe("job_update");
    expect(n.isRead).toBe(false);
  });

  it("buildNotificationPreference has channel config", () => {
    const p = buildNotificationPreference();
    expect(p.emailEnabled).toBe(true);
    expect(p.channels).toBeDefined();
  });

  it("buildContentSource has url and type", () => {
    const s = buildContentSource();
    expect(s.url).toContain("source");
    expect(s.type).toBe("blog");
  });

  it("buildContentItem has hash and externalId", () => {
    const i = buildContentItem();
    expect(i.externalId).toContain("ext-");
    expect(i.contentHash).toBeDefined();
  });

  it("buildContentTag has confidence", () => {
    const t = buildContentTag();
    expect(t.tag).toContain("tag-");
    expect(t.confidence).toBe(0.85);
  });

  it("buildAiJob has input and type", () => {
    const j = buildAiJob();
    expect(j.type).toBe("resume_tailor");
    expect(j.input).toBeDefined();
  });

  it("buildAiJobResult has data", () => {
    const r = buildAiJobResult();
    expect(r.resultType).toBe("tailored_resume");
    expect(r.data).toBeDefined();
  });

  it("buildCrawlerTask has sourceId", () => {
    const t = buildCrawlerTask();
    expect(t.sourceId).toBeDefined();
    expect(t.status).toBe("pending");
  });

  it("buildCrawlerResult has rawData", () => {
    const r = buildCrawlerResult();
    expect(r.rawData).toBeDefined();
    expect(r.status).toBe("new");
  });
});
