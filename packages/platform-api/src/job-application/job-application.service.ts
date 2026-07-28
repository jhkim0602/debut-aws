import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, and, desc, gte, lte, like, inArray, sql, count } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { jobPostings, jobApplications, jobBookmarks } from '@aws-debut/data-contracts';
import {
  CreatePostingDto,
  UpdatePostingDto,
  PostingStatus,
  SearchPostingsDto,
  BulkUpdateStatusDto,
  BulkArchiveDto,
} from './dto';
import { validateTransition } from './status-machine';

export interface TimelineEvent {
  id: string;
  postingId: string;
  type: 'status_change' | 'note' | 'application';
  fromStatus?: PostingStatus;
  toStatus?: PostingStatus;
  content?: string;
  createdAt: Date;
}

export interface ApplicationStats {
  total: number;
  byStatus: Record<PostingStatus, number>;
  responseRate: number;
  interviewConversion: number;
}

@Injectable()
export class JobApplicationService {
  // In-memory timeline storage (append-only per posting)
  // In production this would be a separate table; uses Map for compatibility with existing schema constraint
  private timelines: Map<string, TimelineEvent[]> = new Map();

  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  // --- Posting CRUD ---

  async listPostings(userId: string) {
    return this.db
      .select()
      .from(jobPostings)
      .where(eq(jobPostings.userId, userId))
      .orderBy(desc(jobPostings.createdAt));
  }

  async getPosting(id: string, userId: string) {
    const [posting] = await this.db
      .select()
      .from(jobPostings)
      .where(and(eq(jobPostings.id, id), eq(jobPostings.userId, userId)))
      .limit(1);

    if (!posting) throw new NotFoundException('Posting not found');
    return posting;
  }

  async createPosting(userId: string, data: CreatePostingDto) {
    const [posting] = await this.db
      .insert(jobPostings)
      .values({
        userId,
        company: data.company,
        position: data.position,
        url: data.url,
        deadline: data.deadline,
        notes: data.notes,
      })
      .returning();

    this.appendTimelineEvent(posting.id, {
      type: 'status_change',
      toStatus: 'bookmarked',
    });

    return posting;
  }

  async updatePosting(id: string, userId: string, data: UpdatePostingDto) {
    const [updated] = await this.db
      .update(jobPostings)
      .set({ ...data, updatedAt: new Date() })
      .where(and(eq(jobPostings.id, id), eq(jobPostings.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Posting not found');
    return updated;
  }

  async deletePosting(id: string, userId: string) {
    const [deleted] = await this.db
      .delete(jobPostings)
      .where(and(eq(jobPostings.id, id), eq(jobPostings.userId, userId)))
      .returning();

    if (!deleted) throw new NotFoundException('Posting not found');
    this.timelines.delete(id);
    return { deleted: true };
  }

  // --- Status Machine ---

  async updateStatus(id: string, userId: string, newStatus: PostingStatus, note?: string) {
    const posting = await this.getPosting(id, userId);
    const currentStatus = posting.status as PostingStatus;

    validateTransition(currentStatus, newStatus);

    const [updated] = await this.db
      .update(jobPostings)
      .set({ status: newStatus, updatedAt: new Date() })
      .where(and(eq(jobPostings.id, id), eq(jobPostings.userId, userId)))
      .returning();

    this.appendTimelineEvent(id, {
      type: 'status_change',
      fromStatus: currentStatus,
      toStatus: newStatus,
      content: note,
    });

    return updated;
  }

  // --- Application Tracking ---

  async apply(postingId: string, userId: string, resumeId?: string, coverLetterId?: string) {
    // Verify posting exists and belongs to user
    const posting = await this.getPosting(postingId, userId);

    // Auto-transition status to 'applied' if currently bookmarked or applying
    if (posting.status === 'bookmarked' || posting.status === 'applying') {
      await this.db
        .update(jobPostings)
        .set({ status: 'applied', updatedAt: new Date() })
        .where(eq(jobPostings.id, postingId));
    }

    const [application] = await this.db
      .insert(jobApplications)
      .values({ postingId, resumeId, coverLetterId, appliedAt: new Date() })
      .returning();

    this.appendTimelineEvent(postingId, {
      type: 'application',
      toStatus: 'applied',
      content: 'Application submitted',
    });

    return application;
  }

  // --- Timeline ---

  getTimeline(postingId: string): TimelineEvent[] {
    return this.timelines.get(postingId) || [];
  }

  addTimelineNote(postingId: string, content: string): TimelineEvent {
    const event = this.appendTimelineEvent(postingId, {
      type: 'note',
      content,
    });
    return event;
  }

  private appendTimelineEvent(
    postingId: string,
    data: Omit<TimelineEvent, 'id' | 'postingId' | 'createdAt'>,
  ): TimelineEvent {
    const events = this.timelines.get(postingId) || [];
    const event: TimelineEvent = {
      id: crypto.randomUUID(),
      postingId,
      createdAt: new Date(),
      ...data,
    };
    events.push(event);
    this.timelines.set(postingId, events);
    return event;
  }

  // --- Statistics ---

  async getStats(userId: string): Promise<ApplicationStats> {
    const postings = await this.db
      .select()
      .from(jobPostings)
      .where(eq(jobPostings.userId, userId));

    const total = postings.length;
    const byStatus: Record<string, number> = {};

    for (const posting of postings) {
      byStatus[posting.status] = (byStatus[posting.status] || 0) + 1;
    }

    // Response rate: postings that moved past 'applied' / total applied
    const applied = postings.filter((p) =>
      ['applied', 'interview', 'offered', 'accepted', 'rejected'].includes(p.status),
    ).length;
    const gotResponse = postings.filter((p) =>
      ['interview', 'offered', 'accepted', 'rejected'].includes(p.status),
    ).length;
    const responseRate = applied > 0 ? gotResponse / applied : 0;

    // Interview conversion: interviews / applied
    const interviews = postings.filter((p) =>
      ['interview', 'offered', 'accepted'].includes(p.status),
    ).length;
    const interviewConversion = applied > 0 ? interviews / applied : 0;

    return {
      total,
      byStatus: byStatus as Record<PostingStatus, number>,
      responseRate: Math.round(responseRate * 100) / 100,
      interviewConversion: Math.round(interviewConversion * 100) / 100,
    };
  }

  // --- Deadline Alerts ---

  async getUpcomingDeadlines(userId: string, withinDays: number) {
    const now = new Date();
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + withinDays);

    const nowStr = now.toISOString().split('T')[0];
    const futureStr = futureDate.toISOString().split('T')[0];

    return this.db
      .select()
      .from(jobPostings)
      .where(
        and(
          eq(jobPostings.userId, userId),
          gte(jobPostings.deadline, nowStr),
          lte(jobPostings.deadline, futureStr),
        ),
      )
      .orderBy(jobPostings.deadline);
  }

  // --- Search & Filter ---

  async search(userId: string, query: SearchPostingsDto) {
    const conditions = [eq(jobPostings.userId, userId)];

    if (query.company) {
      conditions.push(like(jobPostings.company, `%${query.company}%`));
    }

    if (query.status) {
      conditions.push(eq(jobPostings.status, query.status));
    }

    if (query.dateFrom) {
      conditions.push(gte(jobPostings.createdAt, new Date(query.dateFrom)));
    }

    if (query.dateTo) {
      conditions.push(lte(jobPostings.createdAt, new Date(query.dateTo)));
    }

    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;

    const results = await this.db
      .select()
      .from(jobPostings)
      .where(and(...conditions))
      .orderBy(desc(jobPostings.createdAt))
      .limit(limit)
      .offset(offset);

    return { results, limit, offset };
  }

  // --- Bulk Operations ---

  async bulkUpdateStatus(userId: string, dto: BulkUpdateStatusDto) {
    const { ids, status } = dto;

    // Fetch all postings to validate transitions
    const postings = await this.db
      .select()
      .from(jobPostings)
      .where(and(eq(jobPostings.userId, userId), inArray(jobPostings.id, ids)));

    const updated: string[] = [];
    const failed: { id: string; reason: string }[] = [];

    for (const posting of postings) {
      try {
        validateTransition(posting.status as PostingStatus, status);
        updated.push(posting.id);
      } catch (err) {
        failed.push({
          id: posting.id,
          reason: err instanceof Error ? err.message : 'Invalid transition',
        });
      }
    }

    // Check for IDs not found
    const foundIds = new Set(postings.map((p) => p.id));
    for (const id of ids) {
      if (!foundIds.has(id)) {
        failed.push({ id, reason: 'Posting not found' });
      }
    }

    if (updated.length > 0) {
      await this.db
        .update(jobPostings)
        .set({ status, updatedAt: new Date() })
        .where(and(eq(jobPostings.userId, userId), inArray(jobPostings.id, updated)));

      for (const id of updated) {
        const posting = postings.find((p) => p.id === id)!;
        this.appendTimelineEvent(id, {
          type: 'status_change',
          fromStatus: posting.status as PostingStatus,
          toStatus: status,
          content: 'Bulk status update',
        });
      }
    }

    return { updated: updated.length, failed };
  }

  async archiveOld(userId: string, olderThanDays: number) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - olderThanDays);

    // Archive = set status to 'rejected' for inactive old postings
    // Only archive postings in non-terminal states that haven't been updated
    const [result] = await this.db
      .update(jobPostings)
      .set({ status: 'rejected', updatedAt: new Date() })
      .where(
        and(
          eq(jobPostings.userId, userId),
          lte(jobPostings.createdAt, cutoff),
          inArray(jobPostings.status, ['bookmarked', 'applying']),
        ),
      )
      .returning();

    // Count archived by querying again
    const archived = await this.db
      .select()
      .from(jobPostings)
      .where(
        and(
          eq(jobPostings.userId, userId),
          lte(jobPostings.createdAt, cutoff),
          eq(jobPostings.status, 'rejected'),
          gte(jobPostings.updatedAt!, new Date(Date.now() - 1000)), // updated within last second
        ),
      );

    return { archivedCount: archived.length };
  }

  // --- Bookmarks ---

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
