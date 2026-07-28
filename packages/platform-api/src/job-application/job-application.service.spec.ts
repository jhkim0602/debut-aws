import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { JobApplicationService } from './job-application.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('JobApplicationService', () => {
  let service: JobApplicationService;
  let db: Record<string, jest.Mock>;

  const userId = 'user-uuid-1';

  const mockPosting = {
    id: 'posting-uuid-1',
    userId,
    company: 'Acme Corp',
    position: 'Senior Developer',
    url: 'https://example.com/job/1',
    deadline: '2026-08-15',
    status: 'bookmarked',
    notes: null,
    createdAt: new Date('2026-07-01'),
    updatedAt: null,
  };

  function createSelectChain(result: unknown[]) {
    // Create a promise-like chain that resolves to result when awaited
    const resolvedPromise = Promise.resolve(result);
    const chain: Record<string, jest.Mock | ((onFulfilled?: any, onRejected?: any) => any)> = {};
    chain.from = jest.fn().mockReturnValue(chain);
    chain.where = jest.fn().mockReturnValue(chain);
    chain.orderBy = jest.fn().mockReturnValue(chain);
    chain.limit = jest.fn().mockReturnValue(chain);
    chain.offset = jest.fn().mockReturnValue(chain);
    // Thenable: allows `await` to resolve the chain
    chain.then = (onFulfilled?: any, onRejected?: any) => resolvedPromise.then(onFulfilled, onRejected);
    return chain;
  }

  function createInsertChain(result: unknown[]) {
    const chain = {
      values: jest.fn().mockReturnThis(),
      onConflictDoNothing: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue(result),
    };
    return chain;
  }

  function createUpdateChain(result: unknown[]) {
    const resolvedPromise = Promise.resolve(result);
    const chain: Record<string, any> = {};
    chain.set = jest.fn().mockReturnValue(chain);
    chain.where = jest.fn().mockReturnValue(chain);
    chain.returning = jest.fn().mockResolvedValue(result);
    chain.then = (onFulfilled?: any, onRejected?: any) => resolvedPromise.then(onFulfilled, onRejected);
    return chain;
  }

  function createDeleteChain(result: unknown[]) {
    const resolvedPromise = Promise.resolve(result);
    const chain: Record<string, any> = {};
    chain.where = jest.fn().mockReturnValue(chain);
    chain.returning = jest.fn().mockResolvedValue(result);
    chain.then = (onFulfilled?: any, onRejected?: any) => resolvedPromise.then(onFulfilled, onRejected);
    return chain;
  }

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JobApplicationService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<JobApplicationService>(JobApplicationService);
  });

  describe('listPostings', () => {
    it('should return all postings for a user ordered by createdAt desc', async () => {
      const chain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(chain);

      const result = await service.listPostings(userId);
      expect(result).toEqual([mockPosting]);
      expect(db.select).toHaveBeenCalled();
    });

    it('should return empty array when user has no postings', async () => {
      const chain = createSelectChain([]);
      db.select.mockReturnValue(chain);

      const result = await service.listPostings(userId);
      expect(result).toEqual([]);
    });
  });

  describe('getPosting', () => {
    it('should return a posting by id and userId', async () => {
      const chain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(chain);

      const result = await service.getPosting('posting-uuid-1', userId);
      expect(result).toEqual(mockPosting);
    });

    it('should throw NotFoundException when posting not found', async () => {
      const chain = createSelectChain([]);
      db.select.mockReturnValue(chain);

      await expect(service.getPosting('nonexistent', userId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('createPosting', () => {
    it('should create a posting and add timeline event', async () => {
      const chain = createInsertChain([mockPosting]);
      db.insert.mockReturnValue(chain);

      const result = await service.createPosting(userId, {
        company: 'Acme Corp',
        position: 'Senior Developer',
        url: 'https://example.com/job/1',
        deadline: '2026-08-15',
      });

      expect(result).toEqual(mockPosting);
      expect(db.insert).toHaveBeenCalled();

      // Verify timeline event was created
      const timeline = service.getTimeline(mockPosting.id);
      expect(timeline).toHaveLength(1);
      expect(timeline[0].type).toBe('status_change');
      expect(timeline[0].toStatus).toBe('bookmarked');
    });

    it('should create a posting without optional fields', async () => {
      const postingWithoutOptionals = { ...mockPosting, deadline: null, notes: null };
      const chain = createInsertChain([postingWithoutOptionals]);
      db.insert.mockReturnValue(chain);

      const result = await service.createPosting(userId, {
        company: 'Acme Corp',
        position: 'Developer',
        url: 'https://example.com/job/2',
      });

      expect(result.company).toBe('Acme Corp');
    });
  });

  describe('updatePosting', () => {
    it('should update posting fields', async () => {
      const updated = { ...mockPosting, company: 'New Corp', updatedAt: new Date() };
      const chain = createUpdateChain([updated]);
      db.update.mockReturnValue(chain);

      const result = await service.updatePosting('posting-uuid-1', userId, {
        company: 'New Corp',
      });

      expect(result.company).toBe('New Corp');
    });

    it('should throw NotFoundException when posting not found', async () => {
      const chain = createUpdateChain([]);
      db.update.mockReturnValue(chain);

      await expect(
        service.updatePosting('nonexistent', userId, { company: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('deletePosting', () => {
    it('should delete a posting and clean up timeline', async () => {
      // First create a timeline entry
      const insertChain = createInsertChain([mockPosting]);
      db.insert.mockReturnValue(insertChain);
      await service.createPosting(userId, {
        company: 'Acme Corp',
        position: 'Dev',
        url: 'https://example.com/j',
      });

      const chain = createDeleteChain([mockPosting]);
      db.delete.mockReturnValue(chain);

      const result = await service.deletePosting('posting-uuid-1', userId);
      expect(result).toEqual({ deleted: true });

      // Timeline should be cleared
      const timeline = service.getTimeline('posting-uuid-1');
      expect(timeline).toHaveLength(0);
    });

    it('should throw NotFoundException when posting not found', async () => {
      const chain = createDeleteChain([]);
      db.delete.mockReturnValue(chain);

      await expect(service.deletePosting('nonexistent', userId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('updateStatus', () => {
    it('should transition from bookmarked to applying', async () => {
      // getPosting
      const selectChain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(selectChain);

      // update
      const updated = { ...mockPosting, status: 'applying' };
      const updateChain = createUpdateChain([updated]);
      db.update.mockReturnValue(updateChain);

      const result = await service.updateStatus('posting-uuid-1', userId, 'applying');
      expect(result.status).toBe('applying');
    });

    it('should add note to timeline on status change', async () => {
      const selectChain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(selectChain);

      const updated = { ...mockPosting, status: 'applying' };
      const updateChain = createUpdateChain([updated]);
      db.update.mockReturnValue(updateChain);

      await service.updateStatus('posting-uuid-1', userId, 'applying', 'Starting application process');

      const timeline = service.getTimeline('posting-uuid-1');
      const lastEvent = timeline[timeline.length - 1];
      expect(lastEvent.content).toBe('Starting application process');
      expect(lastEvent.fromStatus).toBe('bookmarked');
      expect(lastEvent.toStatus).toBe('applying');
    });

    it('should reject invalid transition from bookmarked to interview', async () => {
      const selectChain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(selectChain);

      await expect(
        service.updateStatus('posting-uuid-1', userId, 'interview'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject transitions from terminal state (accepted)', async () => {
      const acceptedPosting = { ...mockPosting, status: 'accepted' };
      const selectChain = createSelectChain([acceptedPosting]);
      db.select.mockReturnValue(selectChain);

      await expect(
        service.updateStatus('posting-uuid-1', userId, 'interview'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should allow transition from applied to interview', async () => {
      const appliedPosting = { ...mockPosting, status: 'applied' };
      const selectChain = createSelectChain([appliedPosting]);
      db.select.mockReturnValue(selectChain);

      const updated = { ...mockPosting, status: 'interview' };
      const updateChain = createUpdateChain([updated]);
      db.update.mockReturnValue(updateChain);

      const result = await service.updateStatus('posting-uuid-1', userId, 'interview');
      expect(result.status).toBe('interview');
    });

    it('should allow transition from interview to offered', async () => {
      const interviewPosting = { ...mockPosting, status: 'interview' };
      const selectChain = createSelectChain([interviewPosting]);
      db.select.mockReturnValue(selectChain);

      const updated = { ...mockPosting, status: 'offered' };
      const updateChain = createUpdateChain([updated]);
      db.update.mockReturnValue(updateChain);

      const result = await service.updateStatus('posting-uuid-1', userId, 'offered');
      expect(result.status).toBe('offered');
    });
  });

  describe('apply', () => {
    it('should create application and auto-transition status from bookmarked to applied', async () => {
      // getPosting returns bookmarked posting
      const selectChain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(selectChain);

      // update status to applied
      const updateChain = createUpdateChain([{ ...mockPosting, status: 'applied' }]);
      db.update.mockReturnValue(updateChain);

      // insert application
      const application = {
        id: 'app-uuid-1',
        postingId: 'posting-uuid-1',
        resumeId: 'resume-1',
        coverLetterId: null,
        appliedAt: new Date(),
        result: null,
      };
      const insertChain = createInsertChain([application]);
      db.insert.mockReturnValue(insertChain);

      const result = await service.apply('posting-uuid-1', userId, 'resume-1');
      expect(result).toEqual(application);
      expect(db.update).toHaveBeenCalled();
    });

    it('should not re-transition status if already applied or beyond', async () => {
      const appliedPosting = { ...mockPosting, status: 'applied' };
      const selectChain = createSelectChain([appliedPosting]);
      db.select.mockReturnValue(selectChain);

      const application = {
        id: 'app-uuid-2',
        postingId: 'posting-uuid-1',
        resumeId: null,
        coverLetterId: null,
        appliedAt: new Date(),
        result: null,
      };
      const insertChain = createInsertChain([application]);
      db.insert.mockReturnValue(insertChain);

      const result = await service.apply('posting-uuid-1', userId);
      expect(result).toEqual(application);
      // update should not have been called since status is already 'applied'
      expect(db.update).not.toHaveBeenCalled();
    });
  });

  describe('getTimeline', () => {
    it('should return empty array for posting with no events', () => {
      const timeline = service.getTimeline('nonexistent-posting');
      expect(timeline).toEqual([]);
    });

    it('should return timeline events in order', async () => {
      // Create a posting to generate first timeline event
      const insertChain = createInsertChain([mockPosting]);
      db.insert.mockReturnValue(insertChain);
      await service.createPosting(userId, {
        company: 'X',
        position: 'Y',
        url: 'https://x.com',
      });

      // Add a note
      service.addTimelineNote(mockPosting.id, 'Applied via referral');

      const timeline = service.getTimeline(mockPosting.id);
      expect(timeline).toHaveLength(2);
      expect(timeline[0].type).toBe('status_change');
      expect(timeline[1].type).toBe('note');
      expect(timeline[1].content).toBe('Applied via referral');
    });
  });

  describe('addTimelineNote', () => {
    it('should add a note to the timeline', () => {
      const event = service.addTimelineNote('posting-uuid-1', 'Had a great phone screen');

      expect(event.type).toBe('note');
      expect(event.content).toBe('Had a great phone screen');
      expect(event.postingId).toBe('posting-uuid-1');
      expect(event.id).toBeDefined();
      expect(event.createdAt).toBeInstanceOf(Date);
    });

    it('should append multiple notes without overwriting', () => {
      service.addTimelineNote('posting-uuid-1', 'Note 1');
      service.addTimelineNote('posting-uuid-1', 'Note 2');
      service.addTimelineNote('posting-uuid-1', 'Note 3');

      const timeline = service.getTimeline('posting-uuid-1');
      expect(timeline).toHaveLength(3);
      expect(timeline[0].content).toBe('Note 1');
      expect(timeline[2].content).toBe('Note 3');
    });
  });

  describe('getStats', () => {
    it('should calculate statistics correctly', async () => {
      const postings = [
        { ...mockPosting, id: '1', status: 'bookmarked' },
        { ...mockPosting, id: '2', status: 'applied' },
        { ...mockPosting, id: '3', status: 'applied' },
        { ...mockPosting, id: '4', status: 'interview' },
        { ...mockPosting, id: '5', status: 'offered' },
        { ...mockPosting, id: '6', status: 'rejected' },
        { ...mockPosting, id: '7', status: 'accepted' },
      ];

      const chain = createSelectChain(postings);
      db.select.mockReturnValue(chain);

      const stats = await service.getStats(userId);

      expect(stats.total).toBe(7);
      expect(stats.byStatus.bookmarked).toBe(1);
      expect(stats.byStatus.applied).toBe(2);
      expect(stats.byStatus.interview).toBe(1);
      expect(stats.byStatus.offered).toBe(1);
      expect(stats.byStatus.rejected).toBe(1);
      expect(stats.byStatus.accepted).toBe(1);

      // applied+ = 6 (applied, applied, interview, offered, rejected, accepted)
      // gotResponse = 4 (interview, offered, rejected, accepted)
      // responseRate = 4/6 ≈ 0.67
      expect(stats.responseRate).toBe(0.67);

      // interviews+ = 3 (interview, offered, accepted)
      // interviewConversion = 3/6 = 0.5
      expect(stats.interviewConversion).toBe(0.5);
    });

    it('should return zero rates when no applications', async () => {
      const postings = [{ ...mockPosting, status: 'bookmarked' }];
      const chain = createSelectChain(postings);
      db.select.mockReturnValue(chain);

      const stats = await service.getStats(userId);
      expect(stats.responseRate).toBe(0);
      expect(stats.interviewConversion).toBe(0);
    });

    it('should return empty stats when user has no postings', async () => {
      const chain = createSelectChain([]);
      db.select.mockReturnValue(chain);

      const stats = await service.getStats(userId);
      expect(stats.total).toBe(0);
      expect(stats.responseRate).toBe(0);
      expect(stats.interviewConversion).toBe(0);
    });
  });

  describe('getUpcomingDeadlines', () => {
    it('should query postings with deadlines within N days', async () => {
      const postingWithDeadline = { ...mockPosting, deadline: '2026-08-01' };
      const chain = createSelectChain([postingWithDeadline]);
      db.select.mockReturnValue(chain);

      const result = await service.getUpcomingDeadlines(userId, 7);
      expect(result).toEqual([postingWithDeadline]);
      expect(db.select).toHaveBeenCalled();
    });

    it('should return empty array when no deadlines within range', async () => {
      const chain = createSelectChain([]);
      db.select.mockReturnValue(chain);

      const result = await service.getUpcomingDeadlines(userId, 3);
      expect(result).toEqual([]);
    });
  });

  describe('search', () => {
    it('should search by company name', async () => {
      const chain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(chain);

      const result = await service.search(userId, { company: 'Acme' });
      expect(result.results).toEqual([mockPosting]);
    });

    it('should search by status', async () => {
      const chain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(chain);

      const result = await service.search(userId, { status: 'bookmarked' });
      expect(result.results).toEqual([mockPosting]);
    });

    it('should paginate results', async () => {
      const chain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(chain);

      const result = await service.search(userId, { limit: 10, offset: 5 });
      expect(result.limit).toBe(10);
      expect(result.offset).toBe(5);
    });

    it('should use default pagination when not specified', async () => {
      const chain = createSelectChain([]);
      db.select.mockReturnValue(chain);

      const result = await service.search(userId, {});
      expect(result.limit).toBe(20);
      expect(result.offset).toBe(0);
    });

    it('should filter by date range', async () => {
      const chain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(chain);

      const result = await service.search(userId, {
        dateFrom: '2026-06-01',
        dateTo: '2026-08-01',
      });
      expect(result.results).toEqual([mockPosting]);
    });
  });

  describe('bulkUpdateStatus', () => {
    it('should update valid postings and report failures', async () => {
      const postings = [
        { ...mockPosting, id: 'id-1', status: 'bookmarked' },
        { ...mockPosting, id: 'id-2', status: 'bookmarked' },
        { ...mockPosting, id: 'id-3', status: 'accepted' }, // terminal, can't transition
      ];

      const selectChain = createSelectChain(postings);
      db.select.mockReturnValue(selectChain);

      const updateChain = createUpdateChain([]);
      db.update.mockReturnValue(updateChain);

      const result = await service.bulkUpdateStatus(userId, {
        ids: ['id-1', 'id-2', 'id-3', 'id-4'],
        status: 'applying',
      });

      expect(result.updated).toBe(2);
      expect(result.failed).toHaveLength(2); // id-3 invalid transition, id-4 not found
      expect(result.failed[0].id).toBe('id-3');
      expect(result.failed[1].id).toBe('id-4');
      expect(result.failed[1].reason).toBe('Posting not found');
    });

    it('should return all failed when no valid transitions', async () => {
      const postings = [{ ...mockPosting, id: 'id-1', status: 'accepted' }];
      const selectChain = createSelectChain(postings);
      db.select.mockReturnValue(selectChain);

      const result = await service.bulkUpdateStatus(userId, {
        ids: ['id-1'],
        status: 'interview',
      });

      expect(result.updated).toBe(0);
      expect(result.failed).toHaveLength(1);
    });
  });

  describe('archiveOld', () => {
    it('should archive old inactive postings', async () => {
      const updateChain = createUpdateChain([mockPosting]);
      db.update.mockReturnValue(updateChain);

      // Second query for counting
      const selectChain = createSelectChain([mockPosting]);
      db.select.mockReturnValue(selectChain);

      const result = await service.archiveOld(userId, 90);
      expect(result).toHaveProperty('archivedCount');
      expect(db.update).toHaveBeenCalled();
    });
  });

  describe('bookmark', () => {
    it('should create a bookmark', async () => {
      const bookmark = { id: 'bm-1', userId, postingId: 'posting-uuid-1', createdAt: new Date() };
      const chain = createInsertChain([bookmark]);
      db.insert.mockReturnValue(chain);

      const result = await service.bookmark(userId, 'posting-uuid-1');
      expect(result).toEqual(bookmark);
    });
  });

  describe('removeBookmark', () => {
    it('should remove a bookmark', async () => {
      const chain = createDeleteChain([]);
      db.delete.mockReturnValue(chain);

      const result = await service.removeBookmark(userId, 'posting-uuid-1');
      expect(result).toEqual({ removed: true });
    });
  });
});
