/**
 * seed: Populates the local development database with synthetic test data.
 *
 * Usage: DATABASE_URL=postgres://... tsx scripts/seed.ts
 *
 * Uses the factory functions from test-utils to generate realistic data.
 */

import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../src/schema/index.js";
import {
  buildUser,
  buildUserProfile,
  buildResumeDocument,
  buildResumeSection,
  buildCoverLetter,
  buildCoverLetterItem,
  buildPortfolio,
  buildPortfolioSection,
  buildJobPosting,
  buildJobApplication,
  buildInterviewSession,
  buildInterviewQuestion,
  buildWorkspace,
  buildWorkspaceMember,
  buildCommunity,
  buildCommunityPost,
  buildNotification,
  buildContentSource,
  buildContentItem,
  buildAiJob,
  resetFactoryCounter,
} from "../src/test-utils.js";

const { Pool } = pg;

async function seed() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL environment variable is required");
    process.exit(1);
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool);

  resetFactoryCounter();
  console.log("Seeding database...\n");

  // Create users
  const userIds: string[] = [];
  for (let i = 0; i < 5; i++) {
    const [user] = await db
      .insert(schema.users)
      .values(buildUser())
      .returning();
    userIds.push(user.id);

    await db.insert(schema.userProfiles).values(
      buildUserProfile({ userId: user.id }),
    );
  }
  console.log(`  Created ${userIds.length} users with profiles`);

  // Create resumes
  const resumeIds: string[] = [];
  for (const userId of userIds.slice(0, 3)) {
    const [resume] = await db
      .insert(schema.resumeDocuments)
      .values(buildResumeDocument({ userId, isActive: true }))
      .returning();
    resumeIds.push(resume.id);

    for (let i = 0; i < 3; i++) {
      await db
        .insert(schema.resumeSections)
        .values(buildResumeSection({ documentId: resume.id }));
    }
  }
  console.log(`  Created ${resumeIds.length} resumes with sections`);

  // Create cover letters
  for (const userId of userIds.slice(0, 2)) {
    const [letter] = await db
      .insert(schema.coverLetters)
      .values(buildCoverLetter({ userId }))
      .returning();

    for (let i = 0; i < 2; i++) {
      await db
        .insert(schema.coverLetterItems)
        .values(buildCoverLetterItem({ letterId: letter.id }));
    }
  }
  console.log("  Created cover letters with items");

  // Create portfolios
  for (const userId of userIds.slice(0, 2)) {
    const [portfolio] = await db
      .insert(schema.portfolios)
      .values(buildPortfolio({ userId }))
      .returning();

    for (let i = 0; i < 3; i++) {
      await db
        .insert(schema.portfolioSections)
        .values(buildPortfolioSection({ portfolioId: portfolio.id }));
    }
  }
  console.log("  Created portfolios with sections");

  // Create job postings and applications
  const postingIds: string[] = [];
  for (const userId of userIds) {
    const [posting] = await db
      .insert(schema.jobPostings)
      .values(buildJobPosting({ userId }))
      .returning();
    postingIds.push(posting.id);
  }

  for (let i = 0; i < 3; i++) {
    await db.insert(schema.jobApplications).values(
      buildJobApplication({
        postingId: postingIds[i],
        resumeId: resumeIds[i % resumeIds.length],
      }),
    );
  }
  console.log(`  Created ${postingIds.length} job postings with applications`);

  // Create interview sessions
  for (const userId of userIds.slice(0, 2)) {
    const [session] = await db
      .insert(schema.interviewSessions)
      .values(buildInterviewSession({ userId }))
      .returning();

    for (let i = 0; i < 3; i++) {
      await db
        .insert(schema.interviewQuestions)
        .values(buildInterviewQuestion({ sessionId: session.id }));
    }
  }
  console.log("  Created interview sessions with questions");

  // Create workspaces
  const [workspace] = await db
    .insert(schema.workspaces)
    .values(buildWorkspace({ ownerId: userIds[0] }))
    .returning();

  await db.insert(schema.workspaceMembers).values(
    buildWorkspaceMember({ workspaceId: workspace.id, userId: userIds[1] }),
  );
  console.log("  Created workspace with members");

  // Create community
  const [community] = await db
    .insert(schema.communities)
    .values(buildCommunity({ ownerId: userIds[0] }))
    .returning();

  for (const userId of userIds.slice(0, 3)) {
    await db.insert(schema.communityPosts).values(
      buildCommunityPost({ communityId: community.id, authorId: userId }),
    );
  }
  console.log("  Created community with posts");

  // Create notifications
  for (const userId of userIds) {
    await db
      .insert(schema.notifications)
      .values(buildNotification({ userId }));
  }
  console.log("  Created notifications");

  // Create content sources and items
  const [source] = await db
    .insert(schema.contentSources)
    .values(buildContentSource())
    .returning();

  for (let i = 0; i < 5; i++) {
    await db
      .insert(schema.contentItems)
      .values(buildContentItem({ sourceId: source.id }));
  }
  console.log("  Created content sources with items");

  // Create AI jobs
  for (const userId of userIds.slice(0, 2)) {
    await db.insert(schema.aiJobs).values(buildAiJob({ userId }));
  }
  console.log("  Created AI jobs");

  console.log("\nSeed complete!");
  await pool.end();
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
