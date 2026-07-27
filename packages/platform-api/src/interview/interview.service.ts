import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { interviewSessions, interviewQuestions, interviewReports } from '@aws-debut/data-contracts';

@Injectable()
export class InterviewService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listSessions(userId: string) {
    return this.db
      .select()
      .from(interviewSessions)
      .where(eq(interviewSessions.userId, userId))
      .orderBy(desc(interviewSessions.createdAt));
  }

  async createSession(userId: string, type: 'behavioral' | 'technical' | 'portfolio', config: Record<string, unknown>) {
    const [session] = await this.db
      .insert(interviewSessions)
      .values({ userId, type, config })
      .returning();

    return session;
  }

  async getSession(id: string, userId: string) {
    const [session] = await this.db
      .select()
      .from(interviewSessions)
      .where(and(eq(interviewSessions.id, id), eq(interviewSessions.userId, userId)))
      .limit(1);

    if (!session) throw new NotFoundException('Session not found');

    const questions = await this.db
      .select()
      .from(interviewQuestions)
      .where(eq(interviewQuestions.sessionId, id))
      .orderBy(interviewQuestions.order);

    return { ...session, questions };
  }

  async getReport(sessionId: string, userId: string) {
    const [session] = await this.db
      .select()
      .from(interviewSessions)
      .where(and(eq(interviewSessions.id, sessionId), eq(interviewSessions.userId, userId)))
      .limit(1);

    if (!session) throw new NotFoundException('Session not found');

    const [report] = await this.db
      .select()
      .from(interviewReports)
      .where(eq(interviewReports.sessionId, sessionId))
      .limit(1);

    return report;
  }

  async cancelSession(id: string, userId: string) {
    const [updated] = await this.db
      .update(interviewSessions)
      .set({ status: 'cancelled' })
      .where(and(
        eq(interviewSessions.id, id),
        eq(interviewSessions.userId, userId),
      ))
      .returning();

    if (!updated) throw new NotFoundException('Session not found');
    return updated;
  }
}
