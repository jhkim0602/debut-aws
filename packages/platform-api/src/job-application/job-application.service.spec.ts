import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { JobApplicationService } from './job-application.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('JobApplicationService', () => {
  let service: JobApplicationService;
  let db: Record<string, jest.Mock>;

  const mockPosting = {
    id: 'posting-uuid-1',
    userId: 'user-uuid-1',
    company: 'Acme Corp',
    position: 'Senior Engineer',
    url: 'https://jobs.example.com/123',
    status: 'bookmarked',
    deadline: '2026-03-01',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  };

  const mockApplication = {
    id: 'app-uuid-1',
    postingId: 'posting-uuid-1',
    resumeId: 'resume-uuid-1',
    coverLetterId: 'cl-uuid-1',
    appliedAt: new Date('2026-01-15'),
  };

  const mockBookmark = {
    id: 'bm-uuid-1',
    userId: 'user-uuid-1',
    postingId: 'posting-uuid-1',
  };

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
    it('should return postings for a user', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockPosting]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listPostings('user-uuid-1');

      expect(result).toEqual([mockPosting]);
    });

    it('should return empty array when user has no postings', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listPostings('user-uuid-1');

      expect(result).toEqual([]);
    });

    it('should return multiple postings ordered by creation date', async () => {
      const postings = [mockPosting, { ...mockPosting, id: 'posting-uuid-2', company: 'Beta Inc' }];
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue(postings),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listPostings('user-uuid-1');

      expect(result).toHaveLength(2);
    });
  });

  describe('createPosting', () => {
    it('should create and return a new posting', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockPosting]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.createPosting('user-uuid-1', {
        company: 'Acme Corp',
        position: 'Senior Engineer',
        url: 'https://jobs.example.com/123',
        deadline: '2026-03-01',
      });

      expect(result).toEqual(mockPosting);
      expect(db.insert).toHaveBeenCalled();
    });

    it('should create posting without optional deadline', async () => {
      const noDeadline = { ...mockPosting, deadline: undefined };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([noDeadline]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.createPosting('user-uuid-1', {
        company: 'Acme Corp',
        position: 'Senior Engineer',
        url: 'https://jobs.example.com/123',
      });

      expect(result).toEqual(noDeadline);
    });
  });

  describe('updateStatus', () => {
    it('should update and return posting with new status', async () => {
      const updated = { ...mockPosting, status: 'applied' };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([updated]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.updateStatus('posting-uuid-1', 'user-uuid-1', 'applied');

      expect(result).toEqual(updated);
      expect(result.status).toBe('applied');
    });

    it('should throw NotFoundException when posting not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(
        service.updateStatus('nonexistent', 'user-uuid-1', 'applied'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw with correct message when posting not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(
        service.updateStatus('nonexistent', 'user-uuid-1', 'interview'),
      ).rejects.toThrow('Posting not found');
    });
  });

  describe('apply', () => {
    it('should create application with resumeId and coverLetterId', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockApplication]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.apply('posting-uuid-1', 'resume-uuid-1', 'cl-uuid-1');

      expect(result).toEqual(mockApplication);
    });

    it('should create application without optional ids', async () => {
      const minimalApp = { ...mockApplication, resumeId: undefined, coverLetterId: undefined };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([minimalApp]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.apply('posting-uuid-1');

      expect(result).toEqual(minimalApp);
    });

    it('should create application with only resumeId', async () => {
      const resumeOnlyApp = { ...mockApplication, coverLetterId: undefined };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([resumeOnlyApp]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.apply('posting-uuid-1', 'resume-uuid-1');

      expect(result).toEqual(resumeOnlyApp);
    });
  });

  describe('bookmark', () => {
    it('should create and return bookmark', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        onConflictDoNothing: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockBookmark]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.bookmark('user-uuid-1', 'posting-uuid-1');

      expect(result).toEqual(mockBookmark);
    });

    it('should handle duplicate bookmark gracefully via onConflictDoNothing', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        onConflictDoNothing: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.bookmark('user-uuid-1', 'posting-uuid-1');

      expect(result).toBeUndefined();
      expect(insertChain.onConflictDoNothing).toHaveBeenCalled();
    });
  });

  describe('removeBookmark', () => {
    it('should remove bookmark and return success', async () => {
      const deleteChain = {
        where: jest.fn().mockResolvedValue(undefined),
      };
      db.delete.mockReturnValue(deleteChain);

      const result = await service.removeBookmark('user-uuid-1', 'posting-uuid-1');

      expect(result).toEqual({ removed: true });
      expect(db.delete).toHaveBeenCalled();
    });

    it('should not throw when bookmark does not exist', async () => {
      const deleteChain = {
        where: jest.fn().mockResolvedValue(undefined),
      };
      db.delete.mockReturnValue(deleteChain);

      await expect(
        service.removeBookmark('user-uuid-1', 'nonexistent'),
      ).resolves.toEqual({ removed: true });
    });
  });
});
