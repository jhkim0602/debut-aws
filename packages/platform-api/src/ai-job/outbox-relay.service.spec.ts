import { Test, TestingModule } from '@nestjs/testing';
import { OutboxRelayService } from './outbox-relay.service';
import { SqsRelayService } from './sqs-relay.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('OutboxRelayService', () => {
  let service: OutboxRelayService;
  let db: any;
  let sqsRelay: { publish: jest.Mock };

  const mockOutboxEntry = {
    id: 'outbox-1',
    jobId: 'job-1',
    eventType: 'job.created',
    payload: { type: 'resume_tailor', userId: 'user-1' },
    published: false,
    publishedAt: null,
    retryCount: 0,
    createdAt: new Date(),
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      update: jest.fn(),
    };

    sqsRelay = {
      publish: jest.fn().mockResolvedValue('msg-id-1'),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OutboxRelayService,
        { provide: DRIZZLE, useValue: db },
        { provide: SqsRelayService, useValue: sqsRelay },
      ],
    }).compile();

    service = module.get<OutboxRelayService>(OutboxRelayService);
  });

  describe('processOutbox', () => {
    it('publishes unpublished entries and marks them as published', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockOutboxEntry]),
      };
      db.select.mockReturnValue(selectChain);

      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{}]),
      };
      db.update.mockReturnValue(updateChain);

      const count = await service.processOutbox();

      expect(count).toBe(1);
      expect(sqsRelay.publish).toHaveBeenCalledWith({
        jobId: 'job-1',
        eventType: 'job.created',
        payload: mockOutboxEntry.payload,
        deduplicationId: 'outbox-1',
      });
      expect(db.update).toHaveBeenCalled();
    });

    it('returns 0 when no unpublished entries exist', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const count = await service.processOutbox();
      expect(count).toBe(0);
      expect(sqsRelay.publish).not.toHaveBeenCalled();
    });

    it('increments retry count on publish failure', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockOutboxEntry]),
      };
      db.select.mockReturnValue(selectChain);

      sqsRelay.publish.mockRejectedValue(new Error('SQS down'));

      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{}]),
      };
      db.update.mockReturnValue(updateChain);

      const count = await service.processOutbox();

      expect(count).toBe(0);
      expect(db.update).toHaveBeenCalled();
    });

    it('processes multiple entries and handles partial failures', async () => {
      const entries = [
        { ...mockOutboxEntry, id: 'outbox-1', jobId: 'job-1' },
        { ...mockOutboxEntry, id: 'outbox-2', jobId: 'job-2' },
        { ...mockOutboxEntry, id: 'outbox-3', jobId: 'job-3' },
      ];

      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue(entries),
      };
      db.select.mockReturnValue(selectChain);

      sqsRelay.publish
        .mockResolvedValueOnce('msg-1')
        .mockRejectedValueOnce(new Error('fail'))
        .mockResolvedValueOnce('msg-3');

      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([{}]),
      };
      db.update.mockReturnValue(updateChain);

      const count = await service.processOutbox();
      expect(count).toBe(2);
    });

    it('respects batch size parameter', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await service.processOutbox(5);

      expect(selectChain.limit).toHaveBeenCalledWith(5);
    });
  });

  describe('getBacklogCount', () => {
    it('returns count of unpublished entries', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([{}, {}, {}]),
      };
      db.select.mockReturnValue(selectChain);

      const count = await service.getBacklogCount();
      expect(count).toBe(3);
    });

    it('returns 0 when no backlog', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const count = await service.getBacklogCount();
      expect(count).toBe(0);
    });
  });
});
