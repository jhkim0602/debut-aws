import { Test, TestingModule } from '@nestjs/testing';
import { AiJobController } from './ai-job.controller';
import { AiJobService } from './ai-job.service';
import { IdentityService } from '../identity/identity.service';

describe('AiJobController', () => {
  let controller: AiJobController;
  let aiJobService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  beforeEach(async () => {
    aiJobService = {
      create: jest.fn(),
      listByUser: jest.fn(),
      findById: jest.fn(),
      cancel: jest.fn(),
    };
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AiJobController],
      providers: [
        { provide: AiJobService, useValue: aiJobService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<AiJobController>(AiJobController);
  });

  describe('create', () => {
    it('should resolve user and create an AI job', async () => {
      const dto = { type: 'resume_tailor' as const, input: { resumeId: 'r1' } };
      const created = { id: 'job-1', userId: 'user-id-1', type: dto.type, status: 'pending' };
      aiJobService.create.mockResolvedValue(created);

      const result = await controller.create(mockPrincipal, dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(aiJobService.create).toHaveBeenCalledWith({
        userId: 'user-id-1',
        type: 'resume_tailor',
        input: { resumeId: 'r1' },
      });
      expect(result).toEqual(created);
    });
  });

  describe('list', () => {
    it('should resolve user and list jobs with default limit', async () => {
      const jobs = [{ id: 'job-1' }, { id: 'job-2' }];
      aiJobService.listByUser.mockResolvedValue(jobs);

      const result = await controller.list(mockPrincipal, undefined);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(aiJobService.listByUser).toHaveBeenCalledWith('user-id-1', 20);
      expect(result).toEqual(jobs);
    });

    it('should resolve user and list jobs with custom limit', async () => {
      const jobs = [{ id: 'job-1' }];
      aiJobService.listByUser.mockResolvedValue(jobs);

      const result = await controller.list(mockPrincipal, '5');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(aiJobService.listByUser).toHaveBeenCalledWith('user-id-1', 5);
      expect(result).toEqual(jobs);
    });
  });

  describe('findOne', () => {
    it('should resolve user and return job by id', async () => {
      const job = { id: 'job-1', type: 'resume_tailor', status: 'completed' };
      aiJobService.findById.mockResolvedValue(job);

      const result = await controller.findOne(mockPrincipal, 'job-1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(aiJobService.findById).toHaveBeenCalledWith('job-1', 'user-id-1');
      expect(result).toEqual(job);
    });
  });

  describe('cancel', () => {
    it('should resolve user and cancel job', async () => {
      const cancelled = { id: 'job-1', status: 'cancelled' };
      aiJobService.cancel.mockResolvedValue(cancelled);

      const result = await controller.cancel(mockPrincipal, 'job-1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(aiJobService.cancel).toHaveBeenCalledWith('job-1', 'user-id-1');
      expect(result).toEqual(cancelled);
    });
  });
});
