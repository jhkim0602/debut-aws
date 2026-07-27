import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { aiJobs } from '@aws-debut/data-contracts';

export interface CreateJobInput {
  userId: string;
  type: 'resume_tailor' | 'cover_letter_generate' | 'interview_feedback' | 'portfolio_generate';
  input: Record<string, unknown>;
}

@Injectable()
export class AiJobService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async create(data: CreateJobInput) {
    const [job] = await this.db
      .insert(aiJobs)
      .values(data)
      .returning();

    // TODO: Publish to SQS for worker consumption
    return job;
  }

  async findById(id: string, userId: string) {
    const [job] = await this.db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.id, id), eq(aiJobs.userId, userId)))
      .limit(1);

    if (!job) throw new NotFoundException('Job not found');
    return job;
  }

  async listByUser(userId: string, limit = 20) {
    return this.db
      .select()
      .from(aiJobs)
      .where(eq(aiJobs.userId, userId))
      .orderBy(desc(aiJobs.createdAt))
      .limit(limit);
  }

  async cancel(id: string, userId: string) {
    const [updated] = await this.db
      .update(aiJobs)
      .set({ status: 'cancelled' })
      .where(and(
        eq(aiJobs.id, id),
        eq(aiJobs.userId, userId),
        eq(aiJobs.status, 'pending'),
      ))
      .returning();

    if (!updated) throw new NotFoundException('Job not found or not cancellable');
    return updated;
  }
}
