import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { AiJobService } from './ai-job.service';
import { OutboxRelayService } from './outbox-relay.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('AiJobService', () => {
  let service: AiJobService;
  let db: any;
  let outboxRelay: { processOutbox: jest.Mock };

  const mockJob = {
    id: 'job-uuid-1',
    userId: 'user-uuid-1',
    type: 'resume_tailor' as const,
    status: 'queue_pending' as const,
    input: { resumeId: 'r1' },
    output: null,
    error: null,
    attempts: 0,
    maxAttempts: 3,
    version: 1,
    idempotencyKey: null,
    createdAt: new Date(),
    queuedAt: null,
    startedAt: null,
    completedAt: null,
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
      update: jest.fn(),
      transaction: jest.fn(),
    };

    outboxRelay = {
      processOutbox: jest.fn().mockResolvedValue(1),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AiJobService,
        { provide: DRIZZLE, useValue: db },
        { provide: OutboxRelayService, useValue: outboxRelay },
      ],
    }).compile();

    service = module.get<AiJobService>(AiJobService);
  });

  describe('create', () => {
    it('creates a job and outbox entry in a transaction', async () => {
      const txDb = {
        insert: jest.fn(),
      };
      const jobInsertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockJob]),
      };
      const outboxInsertChain = {
        values: jest.fn().mockResolvedValue(undefined),
      };

      txDb.insert
        .mockReturnValueOnce(jobInsertChain)
        .mockReturnValueOnce(outboxInsertChain);

      db.transaction.mockImplementation(async (fn: any) => fn(txDb));

      const result = await service.create({
        userId: 'user-uuid-1',
        type: 'resume_tailor',
        input: { resumeId: 'r1' },
      });

      expect(result).toEqual(mockJob);
      expect(db.transaction).toHaveBeenCalled();
      expect(txDb.insert).toHaveBeenCalledTimes(2);
      expect(outboxRelay.processOutbox).toHaveBeenCalledWith(1);
    });

    it('returns existing job when idempotency key matches non-terminal job', async () => {
      const existingJob = { ...mockJob, idempotencyKey: 'idem-1', status: 'queued' };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([existingJob]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.create({
        userId: 'user-uuid-1',
        type: 'resume_tailor',
        input: { resumeId: 'r1' },
        idempotencyKey: 'idem-1',
      });

      expect(result).toEqual(existingJob);
      expect(db.transaction).not.toHaveBeenCalled();
    });

    it('creates new job when idempotency key matches terminal job', async () => {
      const terminalJob = { ...mockJob, idempotencyKey: 'idem-2', status: 'completed' };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([terminalJob]),
      };
      db.select.mockReturnValue(selectChain);

      const txDb = {
        insert: jest.fn(),
      };
      const jobInsertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{ ...mockJob, idempotencyKey: 'idem-2' }]),
      };
      const outboxInsertChain = {
        values: jest.fn().mockResolvedValue(undefined),
      };
      txDb.insert
        .mockReturnValueOnce(jobInsertChain)
        .mockReturnValueOnce(outboxInsertChain);
      db.transaction.mockImplementation(async (fn: any) => fn(txDb));

      const result = await service.create({
        userId: 'user-uuid-1',
        type: 'resume_tailor',
        input: { resumeId: 'r1' },
        idempotencyKey: 'idem-2',
      });

      expect(db.transaction).toHaveBeenCalled();
      expect(result.idempotencyKey).toBe('idem-2');
    });

    it('still creates job if immediate relay fails', async () => {
      const txDb = { insert: jest.fn() };
      txDb.insert
        .mockReturnValueOnce({ values: jest.fn().mockReturnThis(), returning: jest.fn().mockResolvedValue([mockJob]) })
        .mockReturnValueOnce({ values: jest.fn().mockResolvedValue(undefined) });
      db.transaction.mockImplementation(async (fn: any) => fn(txDb));
      outboxRelay.processOutbox.mockRejectedValue(new Error('SQS timeout'));

      const result = await service.create({
        userId: 'user-uuid-1',
        type: 'resume_tailor',
        input: { resumeId: 'r1' },
      });

      expect(result).toEqual(mockJob);
    });
  });

  describe('findById', () => {
    it('returns job when found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockJob]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.findById('job-uuid-1', 'user-uuid-1');
      expect(result).toEqual(mockJob);
    });

    it('throws NotFoundException when job not found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.findById('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });
  });

  describe('listByUser', () => {
    it('returns paginated list of jobs', async () => {
      const jobs = [mockJob, { ...mockJob, id: 'job-uuid-2' }];
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue(jobs),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1', 20);
      expect(result).toEqual(jobs);
    });
  });

  describe('markRunning', () => {
    it('transitions queued job to running with CAS', async () => {
      const queuedJob = { ...mockJob, status: 'queued', version: 2 };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([queuedJob]),
      };
      db.select.mockReturnValue(selectChain);

      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{ ...queuedJob, status: 'running' }]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.markRunning('job-uuid-1')).resolves.not.toThrow();
    });

    it('throws on invalid transition (e.g., completed → running)', async () => {
      const completedJob = { ...mockJob, status: 'completed', version: 3 };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([completedJob]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.markRunning('job-uuid-1'))
        .rejects.toThrow(/Invalid state transition/);
    });

    it('throws ConflictException on CAS failure', async () => {
      const queuedJob = { ...mockJob, status: 'queued', version: 2 };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([queuedJob]),
      };
      db.select.mockReturnValue(selectChain);

      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.markRunning('job-uuid-1'))
        .rejects.toThrow(ConflictException);
    });
  });

  describe('markCompleted', () => {
    it('transitions running job to completed with output', async () => {
      const runningJob = { ...mockJob, status: 'running', version: 3 };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([runningJob]),
      };
      db.select.mockReturnValue(selectChain);

      const txDb = { update: jest.fn(), insert: jest.fn() };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{ ...runningJob, status: 'completed' }]),
      };
      txDb.update.mockReturnValue(updateChain);
      txDb.insert.mockReturnValue({ values: jest.fn().mockResolvedValue(undefined) });
      db.transaction.mockImplementation(async (fn: any) => fn(txDb));

      await expect(
        service.markCompleted({
          jobId: 'job-uuid-1',
          output: { result: 'success' },
          resultType: 'resume_tailor_result',
        }),
      ).resolves.not.toThrow();
    });

    it('throws on invalid transition', async () => {
      const pendingJob = { ...mockJob, status: 'queue_pending', version: 1 };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([pendingJob]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(
        service.markCompleted({ jobId: 'job-uuid-1', output: {} }),
      ).rejects.toThrow(/Invalid state transition/);
    });
  });

  describe('markFailed', () => {
    it('transitions running job to failed with error', async () => {
      const runningJob = { ...mockJob, status: 'running', version: 3 };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([runningJob]),
      };
      db.select.mockReturnValue(selectChain);

      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{ ...runningJob, status: 'failed' }]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(
        service.markFailed({
          jobId: 'job-uuid-1',
          error: { code: 'TIMEOUT', message: 'Job timed out' },
        }),
      ).resolves.not.toThrow();
    });
  });

  describe('cancel', () => {
    it('cancels a queue_pending job', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockJob]),
      };
      db.select.mockReturnValue(selectChain);

      const cancelledJob = { ...mockJob, status: 'cancelled' };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([cancelledJob]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.cancel('job-uuid-1', 'user-uuid-1');
      expect(result.status).toBe('cancelled');
    });

    it('throws ConflictException for completed job', async () => {
      const completedJob = { ...mockJob, status: 'completed' };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([completedJob]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.cancel('job-uuid-1', 'user-uuid-1'))
        .rejects.toThrow(ConflictException);
    });

    it('throws ConflictException on CAS failure (concurrent modification)', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockJob]),
      };
      db.select.mockReturnValue(selectChain);

      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.cancel('job-uuid-1', 'user-uuid-1'))
        .rejects.toThrow(ConflictException);
    });
  });

  describe('retry', () => {
    it('transitions failed job back to queue_pending with new outbox entry', async () => {
      const failedJob = { ...mockJob, status: 'failed', attempts: 1, version: 4 };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([failedJob]),
      };
      db.select.mockReturnValue(selectChain);

      const txDb = { update: jest.fn(), insert: jest.fn() };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{ ...failedJob, status: 'queue_pending' }]),
      };
      txDb.update.mockReturnValue(updateChain);
      txDb.insert.mockReturnValue({ values: jest.fn().mockResolvedValue(undefined) });
      db.transaction.mockImplementation(async (fn: any) => fn(txDb));

      await expect(service.retry('job-uuid-1')).resolves.not.toThrow();
      expect(outboxRelay.processOutbox).toHaveBeenCalled();
    });

    it('throws ConflictException for non-failed job', async () => {
      const runningJob = { ...mockJob, status: 'running' };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([runningJob]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.retry('job-uuid-1'))
        .rejects.toThrow(ConflictException);
    });

    it('throws ConflictException when max attempts reached', async () => {
      const failedJob = { ...mockJob, status: 'failed', attempts: 3, maxAttempts: 3 };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([failedJob]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.retry('job-uuid-1'))
        .rejects.toThrow(/max attempts/);
    });
  });

  describe('reconcileDlq', () => {
    it('marks non-terminal jobs as failed', async () => {
      const queuedJob = { ...mockJob, status: 'queued' };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([queuedJob]),
      };
      db.select.mockReturnValue(selectChain);

      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{ ...queuedJob, status: 'failed' }]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.reconcileDlq(['job-uuid-1']);
      expect(result.reconciled).toContain('job-uuid-1');
    });

    it('skips already terminal jobs', async () => {
      const completedJob = { ...mockJob, status: 'completed' };
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([completedJob]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.reconcileDlq(['job-uuid-1']);
      expect(result.skipped).toContain('job-uuid-1');
      expect(result.reconciled).toHaveLength(0);
    });

    it('handles not found jobs gracefully', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.reconcileDlq(['nonexistent']);
      expect(result.skipped).toContain('nonexistent');
    });
  });
});
