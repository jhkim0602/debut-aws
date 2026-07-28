import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { JobApplicationController } from './job-application.controller';
import { JobApplicationService } from './job-application.service';
import { IdentityService } from '../identity/identity.service';
import { Principal } from '../auth/jwt.strategy';

describe('JobApplicationController', () => {
  let controller: JobApplicationController;
  let jobService: jest.Mocked<JobApplicationService>;
  let identityService: jest.Mocked<IdentityService>;

  const mockPrincipal: Principal = {
    sub: 'cognito-sub-123',
    email: 'test@example.com',
    cognitoUsername: 'testuser',
  };

  const mockUser = { id: 'user-uuid-1', cognitoSub: 'cognito-sub-123', email: 'test@example.com' };

  const mockPosting = {
    id: 'posting-uuid-1',
    userId: 'user-uuid-1',
    company: 'Acme Corp',
    position: 'Developer',
    url: 'https://example.com/job/1',
    deadline: '2026-08-15',
    status: 'bookmarked' as const,
    notes: null as string | null,
    createdAt: new Date(),
    updatedAt: null as Date | null,
  };

  beforeEach(async () => {
    const mockJobService = {
      listPostings: jest.fn(),
      getPosting: jest.fn(),
      createPosting: jest.fn(),
      updatePosting: jest.fn(),
      deletePosting: jest.fn(),
      updateStatus: jest.fn(),
      apply: jest.fn(),
      getTimeline: jest.fn(),
      addTimelineNote: jest.fn(),
      getStats: jest.fn(),
      getUpcomingDeadlines: jest.fn(),
      search: jest.fn(),
      bulkUpdateStatus: jest.fn(),
      archiveOld: jest.fn(),
      bookmark: jest.fn(),
      removeBookmark: jest.fn(),
    };

    const mockIdentityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [JobApplicationController],
      providers: [
        { provide: JobApplicationService, useValue: mockJobService },
        { provide: IdentityService, useValue: mockIdentityService },
      ],
    }).compile();

    controller = module.get<JobApplicationController>(JobApplicationController);
    jobService = module.get(JobApplicationService);
    identityService = module.get(IdentityService);
  });

  describe('list', () => {
    it('should return all postings for the authenticated user', async () => {
      jobService.listPostings.mockResolvedValue([mockPosting]);

      const result = await controller.list(mockPrincipal);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(jobService.listPostings).toHaveBeenCalledWith('user-uuid-1');
      expect(result).toEqual([mockPosting]);
    });
  });

  describe('getOne', () => {
    it('should return a single posting', async () => {
      jobService.getPosting.mockResolvedValue(mockPosting);

      const result = await controller.getOne(mockPrincipal, 'posting-uuid-1');

      expect(jobService.getPosting).toHaveBeenCalledWith('posting-uuid-1', 'user-uuid-1');
      expect(result).toEqual(mockPosting);
    });
  });

  describe('createPosting', () => {
    it('should create a new posting', async () => {
      jobService.createPosting.mockResolvedValue(mockPosting);
      const dto = { company: 'Acme Corp', position: 'Developer', url: 'https://example.com/job/1' };

      const result = await controller.createPosting(mockPrincipal, dto);

      expect(jobService.createPosting).toHaveBeenCalledWith('user-uuid-1', dto);
      expect(result).toEqual(mockPosting);
    });
  });

  describe('updatePosting', () => {
    it('should update a posting', async () => {
      const updated = { ...mockPosting, company: 'New Corp' };
      jobService.updatePosting.mockResolvedValue(updated);

      const result = await controller.updatePosting(mockPrincipal, 'posting-uuid-1', {
        company: 'New Corp',
      });

      expect(jobService.updatePosting).toHaveBeenCalledWith('posting-uuid-1', 'user-uuid-1', {
        company: 'New Corp',
      });
      expect(result.company).toBe('New Corp');
    });
  });

  describe('deletePosting', () => {
    it('should delete a posting', async () => {
      jobService.deletePosting.mockResolvedValue({ deleted: true });

      const result = await controller.deletePosting(mockPrincipal, 'posting-uuid-1');

      expect(jobService.deletePosting).toHaveBeenCalledWith('posting-uuid-1', 'user-uuid-1');
      expect(result).toEqual({ deleted: true });
    });
  });

  describe('updateStatus', () => {
    it('should update posting status with note', async () => {
      const updated = { ...mockPosting, status: 'applying' as const };
      jobService.updateStatus.mockResolvedValue(updated);

      const result = await controller.updateStatus(mockPrincipal, 'posting-uuid-1', {
        status: 'applying',
        note: 'Starting process',
      });

      expect(jobService.updateStatus).toHaveBeenCalledWith(
        'posting-uuid-1',
        'user-uuid-1',
        'applying',
        'Starting process',
      );
      expect(result.status).toBe('applying');
    });
  });

  describe('apply', () => {
    it('should create an application', async () => {
      const application = {
        id: 'app-1',
        postingId: 'posting-uuid-1',
        resumeId: 'resume-1' as string | null,
        coverLetterId: null as string | null,
        appliedAt: new Date(),
        result: null as 'pending' | 'passed' | 'failed' | null,
      };
      jobService.apply.mockResolvedValue(application);

      const result = await controller.apply(mockPrincipal, 'posting-uuid-1', {
        resumeId: 'resume-1',
      });

      expect(jobService.apply).toHaveBeenCalledWith(
        'posting-uuid-1',
        'user-uuid-1',
        'resume-1',
        undefined,
      );
      expect(result).toEqual(application);
    });
  });

  describe('getTimeline', () => {
    it('should return timeline events for a posting', async () => {
      jobService.getPosting.mockResolvedValue(mockPosting);
      const events = [{ id: 'ev-1', type: 'note', content: 'Test', createdAt: new Date() }];
      jobService.getTimeline.mockReturnValue(events as any);

      const result = await controller.getTimeline(mockPrincipal, 'posting-uuid-1');

      expect(jobService.getPosting).toHaveBeenCalledWith('posting-uuid-1', 'user-uuid-1');
      expect(result).toEqual(events);
    });

    it('should throw if posting not owned by user', async () => {
      jobService.getPosting.mockRejectedValue(new NotFoundException());

      await expect(controller.getTimeline(mockPrincipal, 'other-posting')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('addTimelineNote', () => {
    it('should add a note to timeline', async () => {
      jobService.getPosting.mockResolvedValue(mockPosting);
      const event = { id: 'ev-1', type: 'note', content: 'Great call', createdAt: new Date() };
      jobService.addTimelineNote.mockReturnValue(event as any);

      const result = await controller.addTimelineNote(mockPrincipal, 'posting-uuid-1', {
        content: 'Great call',
      });

      expect(result).toEqual(event);
    });
  });

  describe('stats', () => {
    it('should return application statistics', async () => {
      const stats = {
        total: 10,
        byStatus: { bookmarked: 2, applying: 0, applied: 3, interview: 2, offered: 1, rejected: 1, accepted: 1 },
        responseRate: 0.67,
        interviewConversion: 0.5,
      };
      jobService.getStats.mockResolvedValue(stats);

      const result = await controller.stats(mockPrincipal);
      expect(result).toEqual(stats);
    });
  });

  describe('deadlines', () => {
    it('should return upcoming deadlines with default 7 days', async () => {
      jobService.getUpcomingDeadlines.mockResolvedValue([mockPosting]);

      const result = await controller.deadlines(mockPrincipal, { days: 7 });

      expect(jobService.getUpcomingDeadlines).toHaveBeenCalledWith('user-uuid-1', 7);
      expect(result).toEqual([mockPosting]);
    });

    it('should accept custom days parameter', async () => {
      jobService.getUpcomingDeadlines.mockResolvedValue([]);

      await controller.deadlines(mockPrincipal, { days: 30 });

      expect(jobService.getUpcomingDeadlines).toHaveBeenCalledWith('user-uuid-1', 30);
    });
  });

  describe('search', () => {
    it('should search postings with filters', async () => {
      const searchResult = { results: [mockPosting], limit: 20, offset: 0 };
      jobService.search.mockResolvedValue(searchResult);

      const result = await controller.search(mockPrincipal, { company: 'Acme' });

      expect(jobService.search).toHaveBeenCalledWith('user-uuid-1', { company: 'Acme' });
      expect(result).toEqual(searchResult);
    });
  });

  describe('bulkUpdateStatus', () => {
    it('should perform bulk status update', async () => {
      const bulkResult = { updated: 2, failed: [] };
      jobService.bulkUpdateStatus.mockResolvedValue(bulkResult);

      const result = await controller.bulkUpdateStatus(mockPrincipal, {
        ids: ['id-1', 'id-2'],
        status: 'applying',
      });

      expect(jobService.bulkUpdateStatus).toHaveBeenCalledWith('user-uuid-1', {
        ids: ['id-1', 'id-2'],
        status: 'applying',
      });
      expect(result).toEqual(bulkResult);
    });
  });

  describe('bulkArchive', () => {
    it('should archive old postings', async () => {
      jobService.archiveOld.mockResolvedValue({ archivedCount: 5 });

      const result = await controller.bulkArchive(mockPrincipal, { olderThanDays: 60 });

      expect(jobService.archiveOld).toHaveBeenCalledWith('user-uuid-1', 60);
      expect(result).toEqual({ archivedCount: 5 });
    });

    it('should use default 90 days when not specified', async () => {
      jobService.archiveOld.mockResolvedValue({ archivedCount: 3 });

      const result = await controller.bulkArchive(mockPrincipal, {});

      expect(jobService.archiveOld).toHaveBeenCalledWith('user-uuid-1', 90);
    });
  });

  describe('bookmark', () => {
    it('should create a bookmark', async () => {
      const bookmark = { id: 'bm-1', userId: 'user-uuid-1', postingId: 'posting-uuid-1', createdAt: new Date() };
      jobService.bookmark.mockResolvedValue(bookmark);

      const result = await controller.bookmark(mockPrincipal, 'posting-uuid-1');
      expect(result).toEqual(bookmark);
    });
  });

  describe('removeBookmark', () => {
    it('should remove a bookmark', async () => {
      jobService.removeBookmark.mockResolvedValue({ removed: true });

      const result = await controller.removeBookmark(mockPrincipal, 'posting-uuid-1');
      expect(result).toEqual({ removed: true });
    });
  });
});
