import { Test, TestingModule } from '@nestjs/testing';
import { InterviewController } from './interview.controller';
import { InterviewService } from './interview.service';
import { IdentityService } from '../identity/identity.service';

describe('InterviewController', () => {
  let controller: InterviewController;
  let interviewService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  beforeEach(async () => {
    interviewService = {
      listSessions: jest.fn(),
      createSession: jest.fn(),
      getSession: jest.fn(),
      getReport: jest.fn(),
      cancelSession: jest.fn(),
    };
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InterviewController],
      providers: [
        { provide: InterviewService, useValue: interviewService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<InterviewController>(InterviewController);
  });

  describe('list', () => {
    it('should resolve user and return sessions', async () => {
      const sessions = [{ id: 's1', type: 'behavioral' }];
      interviewService.listSessions.mockResolvedValue(sessions);

      const result = await controller.list(mockPrincipal);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(interviewService.listSessions).toHaveBeenCalledWith('user-id-1');
      expect(result).toEqual(sessions);
    });
  });

  describe('create', () => {
    it('should resolve user and create session', async () => {
      const dto = { type: 'technical' as const, config: { difficulty: 'medium' } };
      const created = { id: 's-new', type: dto.type, status: 'active' };
      interviewService.createSession.mockResolvedValue(created);

      const result = await controller.create(mockPrincipal, dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(interviewService.createSession).toHaveBeenCalledWith('user-id-1', 'technical', { difficulty: 'medium' });
      expect(result).toEqual(created);
    });
  });

  describe('getSession', () => {
    it('should resolve user and return session by id', async () => {
      const session = { id: 's1', type: 'behavioral', status: 'active' };
      interviewService.getSession.mockResolvedValue(session);

      const result = await controller.getSession(mockPrincipal, 's1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(interviewService.getSession).toHaveBeenCalledWith('s1', 'user-id-1');
      expect(result).toEqual(session);
    });
  });

  describe('getReport', () => {
    it('should resolve user and return report', async () => {
      const report = { sessionId: 's1', score: 85, feedback: 'Good performance' };
      interviewService.getReport.mockResolvedValue(report);

      const result = await controller.getReport(mockPrincipal, 's1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(interviewService.getReport).toHaveBeenCalledWith('s1', 'user-id-1');
      expect(result).toEqual(report);
    });
  });

  describe('cancel', () => {
    it('should resolve user and cancel session', async () => {
      const cancelled = { id: 's1', status: 'cancelled' };
      interviewService.cancelSession.mockResolvedValue(cancelled);

      const result = await controller.cancel(mockPrincipal, 's1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(interviewService.cancelSession).toHaveBeenCalledWith('s1', 'user-id-1');
      expect(result).toEqual(cancelled);
    });
  });
});
