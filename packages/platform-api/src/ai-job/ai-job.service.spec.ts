import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { AiJobService } from './ai-job.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('AiJobService', () => {
  let service: AiJobService;
  let db: Record<string, jest.Mock>;

  const mockJob = {
    id: 'job-uuid-1',
    userId: 'user-uuid-1',
    type: 'resume_tailor',
    status: 'pending',
    input: { resumeId: 'r1' },
    createdAt: new Date('2026-07-01'),
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
      update: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AiJobService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<AiJobService>(AiJobService);
  });

  describe('create', () => {
    it('should insert and return the new job', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockJob]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.create({
        userId: 'user-uuid-1',
        type: 'resume_tailor',
        input: { resumeId: 'r1' },
      });

      expect(result).toEqual(mockJob);
      expect(db.insert).toHaveBeenCalled();
      expect(insertChain.values).toHaveBeenCalled();
    });
  });

  describe('findById', () => {
    it('should return job when found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockJob]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.findById('job-uuid-1', 'user-uuid-1');

      expect(result).toEqual(mockJob);
    });

    it('should throw NotFoundException when job not found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.findById('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when userId does not match', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.findById('job-uuid-1', 'wrong-user'))
        .rejects.toThrow(NotFoundException);
    });
  });

  describe('listByUser', () => {
    it('should return jobs ordered by createdAt desc with default limit 20', async () => {
      const jobs = [mockJob, { ...mockJob, id: 'job-uuid-2' }];
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue(jobs),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual(jobs);
      expect(selectChain.limit).toHaveBeenCalledWith(20);
    });

    it('should respect custom limit parameter', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockJob]),
      };
      db.select.mockReturnValue(selectChain);

      await service.listByUser('user-uuid-1', 5);

      expect(selectChain.limit).toHaveBeenCalledWith(5);
    });

    it('should return empty array when user has no jobs', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual([]);
    });
  });

  describe('cancel', () => {
    it('should cancel pending job and return updated', async () => {
      const cancelledJob = { ...mockJob, status: 'cancelled' };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([cancelledJob]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.cancel('job-uuid-1', 'user-uuid-1');

      expect(result).toEqual(cancelledJob);
      expect(updateChain.set).toHaveBeenCalledWith({ status: 'cancelled' });
    });

    it('should throw NotFoundException when job not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.cancel('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when job is not in pending status', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.cancel('job-uuid-1', 'user-uuid-1'))
        .rejects.toThrow('Job not found or not cancellable');
    });
  });
});
