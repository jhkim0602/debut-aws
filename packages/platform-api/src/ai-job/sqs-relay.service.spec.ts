import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SqsRelayService } from './sqs-relay.service';

// Mock the entire @aws-sdk/client-sqs module
jest.mock('@aws-sdk/client-sqs', () => {
  const mockSend = jest.fn();
  return {
    SQSClient: jest.fn().mockImplementation(() => ({ send: mockSend })),
    SendMessageCommand: jest.fn().mockImplementation((input) => ({ input })),
    SendMessageBatchCommand: jest.fn().mockImplementation((input) => ({ input })),
    __mockSend: mockSend,
  };
});

const { __mockSend: mockSqsSend } = jest.requireMock('@aws-sdk/client-sqs');

describe('SqsRelayService', () => {
  let service: SqsRelayService;
  let configService: { get: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();

    configService = {
      get: jest.fn((key: string, defaultValue?: string) => {
        if (key === 'SQS_AI_JOB_QUEUE_URL') return 'https://sqs.us-east-1.amazonaws.com/123456/ai-jobs.fifo';
        if (key === 'AWS_REGION') return 'us-east-1';
        return defaultValue;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SqsRelayService,
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get<SqsRelayService>(SqsRelayService);
  });

  describe('publish', () => {
    it('publishes a message to SQS and returns MessageId', async () => {
      mockSqsSend.mockResolvedValue({ MessageId: 'msg-123' });

      const result = await service.publish({
        jobId: 'job-1',
        eventType: 'job.created',
        payload: { type: 'resume_tailor' },
      });

      expect(result).toBe('msg-123');
      expect(mockSqsSend).toHaveBeenCalledTimes(1);
    });

    it('uses jobId as MessageGroupId for FIFO ordering', async () => {
      mockSqsSend.mockResolvedValue({ MessageId: 'msg-456' });

      await service.publish({
        jobId: 'job-fifo-test',
        eventType: 'job.created',
        payload: {},
      });

      const { SendMessageCommand } = jest.requireMock('@aws-sdk/client-sqs');
      expect(SendMessageCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          MessageGroupId: 'job-fifo-test',
        }),
      );
    });

    it('uses provided deduplicationId', async () => {
      mockSqsSend.mockResolvedValue({ MessageId: 'msg-789' });

      await service.publish({
        jobId: 'job-1',
        eventType: 'job.created',
        payload: {},
        deduplicationId: 'dedup-custom',
      });

      const { SendMessageCommand } = jest.requireMock('@aws-sdk/client-sqs');
      expect(SendMessageCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          MessageDeduplicationId: 'dedup-custom',
        }),
      );
    });

    it('throws on SQS failure', async () => {
      mockSqsSend.mockRejectedValue(new Error('SQS unavailable'));

      await expect(
        service.publish({
          jobId: 'job-1',
          eventType: 'job.created',
          payload: {},
        }),
      ).rejects.toThrow('SQS unavailable');
    });

    it('returns undefined when queue URL is not configured', async () => {
      configService.get.mockImplementation((key: string) => {
        if (key === 'SQS_AI_JOB_QUEUE_URL') return '';
        return 'us-east-1';
      });

      // Re-create service with empty queue URL
      const module = await Test.createTestingModule({
        providers: [
          SqsRelayService,
          { provide: ConfigService, useValue: configService },
        ],
      }).compile();

      const svc = module.get<SqsRelayService>(SqsRelayService);
      const result = await svc.publish({
        jobId: 'job-1',
        eventType: 'job.created',
        payload: {},
      });

      expect(result).toBeUndefined();
      expect(mockSqsSend).not.toHaveBeenCalled();
    });
  });

  describe('publishBatch', () => {
    it('publishes batch and returns successful/failed ids', async () => {
      mockSqsSend.mockResolvedValue({
        Successful: [{ Id: 'job-1' }, { Id: 'job-2' }],
        Failed: [{ Id: 'job-3' }],
      });

      const result = await service.publishBatch([
        { jobId: 'job-1', eventType: 'job.created', payload: {} },
        { jobId: 'job-2', eventType: 'job.created', payload: {} },
        { jobId: 'job-3', eventType: 'job.created', payload: {} },
      ]);

      expect(result.successful).toEqual(['job-1', 'job-2']);
      expect(result.failed).toEqual(['job-3']);
    });

    it('throws on complete batch failure', async () => {
      mockSqsSend.mockRejectedValue(new Error('Batch failed'));

      await expect(
        service.publishBatch([
          { jobId: 'job-1', eventType: 'job.created', payload: {} },
        ]),
      ).rejects.toThrow('Batch failed');
    });
  });
});
