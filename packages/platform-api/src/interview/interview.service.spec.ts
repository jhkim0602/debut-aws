import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { InterviewService } from './interview.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('InterviewService', () => {
  let service: InterviewService;
  let db: Record<string, jest.Mock>;

  const mockSession = {
    id: 'session-uuid-1',
    userId: 'user-uuid-1',
    type: 'behavioral',
    status: 'active',
    config: { difficulty: 'medium' },
    createdAt: new Date('2026-07-01'),
  };

  const mockQuestions = [
    { id: 'q1', sessionId: 'session-uuid-1', order: 1, content: 'Tell me about yourself' },
    { id: 'q2', sessionId: 'session-uuid-1', order: 2, content: 'Describe a challenge' },
  ];

  const mockReport = {
    id: 'report-uuid-1',
    sessionId: 'session-uuid-1',
    overallScore: 85,
    feedback: 'Good performance',
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
      update: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InterviewService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<InterviewService>(InterviewService);
  });

  describe('listSessions', () => {
    it('should return sessions ordered by createdAt desc', async () => {
      const sessions = [mockSession, { ...mockSession, id: 'session-uuid-2' }];
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue(sessions),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listSessions('user-uuid-1');

      expect(result).toEqual(sessions);
    });

    it('should return empty array when user has no sessions', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listSessions('user-uuid-1');

      expect(result).toEqual([]);
    });
  });

  describe('createSession', () => {
    it('should insert and return new session', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockSession]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.createSession('user-uuid-1', 'behavioral', { difficulty: 'medium' });

      expect(result).toEqual(mockSession);
      expect(insertChain.values).toHaveBeenCalledWith({
        userId: 'user-uuid-1',
        type: 'behavioral',
        config: { difficulty: 'medium' },
      });
    });

    it('should handle technical session type', async () => {
      const techSession = { ...mockSession, type: 'technical' };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([techSession]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.createSession('user-uuid-1', 'technical', {});

      expect(result.type).toBe('technical');
    });
  });

  describe('getSession', () => {
    it('should return session with questions', async () => {
      // First select: session
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockSession]),
          }),
        }),
      });
      // Second select: questions
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            orderBy: jest.fn().mockResolvedValue(mockQuestions),
          }),
        }),
      });

      const result = await service.getSession('session-uuid-1', 'user-uuid-1');

      expect(result).toEqual({ ...mockSession, questions: mockQuestions });
    });

    it('should throw NotFoundException when session not found', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([undefined]),
          }),
        }),
      });

      await expect(service.getSession('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should return session with empty questions array', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockSession]),
          }),
        }),
      });
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            orderBy: jest.fn().mockResolvedValue([]),
          }),
        }),
      });

      const result = await service.getSession('session-uuid-1', 'user-uuid-1');

      expect(result.questions).toEqual([]);
    });
  });

  describe('getReport', () => {
    it('should return report for session', async () => {
      // First select: session
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockSession]),
          }),
        }),
      });
      // Second select: report
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockReport]),
          }),
        }),
      });

      const result = await service.getReport('session-uuid-1', 'user-uuid-1');

      expect(result).toEqual(mockReport);
    });

    it('should throw NotFoundException when session not found', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([undefined]),
          }),
        }),
      });

      await expect(service.getReport('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should return undefined when report does not exist yet', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockSession]),
          }),
        }),
      });
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([undefined]),
          }),
        }),
      });

      const result = await service.getReport('session-uuid-1', 'user-uuid-1');

      expect(result).toBeUndefined();
    });
  });

  describe('cancelSession', () => {
    it('should cancel session and return updated', async () => {
      const cancelled = { ...mockSession, status: 'cancelled' };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([cancelled]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.cancelSession('session-uuid-1', 'user-uuid-1');

      expect(result).toEqual(cancelled);
      expect(updateChain.set).toHaveBeenCalledWith({ status: 'cancelled' });
    });

    it('should throw NotFoundException when session not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.cancelSession('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when userId does not match', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.cancelSession('session-uuid-1', 'wrong-user'))
        .rejects.toThrow('Session not found');
    });
  });
});
