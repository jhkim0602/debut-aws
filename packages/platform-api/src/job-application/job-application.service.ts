import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { jobPostings, jobApplications, jobBookmarks } from '@aws-debut/data-contracts';

@Injectable()
export class JobApplicationService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listPostings(userId: string) {
    return this.db
      .select()
      .from(jobPostings)
      .where(eq(jobPostings.userId, userId))
      .orderBy(desc(jobPostings.createdAt));
  }

  async createPosting(userId: string, data: {
    company: string;
    position: string;
    url: string;
    deadline?: string;
  }) {
    const [posting] = await this.db
      .insert(jobPostings)
      .values({ userId, ...data })
      .returning();

    return posting;
  }

  async updateStatus(id: string, userId: string, status: 'bookmarked' | 'applying' | 'applied' | 'interview' | 'offered' | 'rejected' | 'accepted') {
    const [updated] = await this.db
      .update(jobPostings)
      .set({ status, updatedAt: new Date() })
      .where(and(eq(jobPostings.id, id), eq(jobPostings.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Posting not found');
    return updated;
  }

  async apply(postingId: string, resumeId?: string, coverLetterId?: string) {
    const [application] = await this.db
      .insert(jobApplications)
      .values({ postingId, resumeId, coverLetterId, appliedAt: new Date() })
      .returning();

    return application;
  }

  async bookmark(userId: string, postingId: string) {
    const [bookmark] = await this.db
      .insert(jobBookmarks)
      .values({ userId, postingId })
      .onConflictDoNothing()
      .returning();

    return bookmark;
  }

  async removeBookmark(userId: string, postingId: string) {
    await this.db
      .delete(jobBookmarks)
      .where(and(eq(jobBookmarks.userId, userId), eq(jobBookmarks.postingId, postingId)));

    return { removed: true };
  }
}
