import { Test, TestingModule } from '@nestjs/testing';
import { NotificationService, CreateNotificationInput } from './notification.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('NotificationService', () => {
  let service: NotificationService;
  let db: Record<string, jest.Mock>;

  const mockNotification = {
    id: 'notif-uuid-1',
    userId: 'user-uuid-1',
    type: 'system',
    title: 'Welcome',
    body: 'Welcome to the platform',
    data: null,
    isRead: false,
    createdAt: new Date('2026-01-01'),
  };

  const mockPreferences = {
    id: 'pref-uuid-1',
    userId: 'user-uuid-1',
    emailEnabled: true,
    pushEnabled: false,
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
      update: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<NotificationService>(NotificationService);
  });

  describe('create', () => {
    it('should create and return a notification', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockNotification]),
      };
      db.insert.mockReturnValue(insertChain);

      const input: CreateNotificationInput = {
        userId: 'user-uuid-1',
        type: 'system',
        title: 'Welcome',
        body: 'Welcome to the platform',
      };

      const result = await service.create(input);

      expect(result).toEqual(mockNotification);
      expect(db.insert).toHaveBeenCalled();
    });

    it('should create notification without optional body', async () => {
      const noBodyNotif = { ...mockNotification, body: undefined };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([noBodyNotif]),
      };
      db.insert.mockReturnValue(insertChain);

      const input: CreateNotificationInput = {
        userId: 'user-uuid-1',
        type: 'system',
        title: 'Action Required',
      };

      const result = await service.create(input);

      expect(result).toEqual(noBodyNotif);
    });

    it('should create notification with data payload', async () => {
      const dataNotif = { ...mockNotification, data: { link: '/profile' } };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([dataNotif]),
      };
      db.insert.mockReturnValue(insertChain);

      const input: CreateNotificationInput = {
        userId: 'user-uuid-1',
        type: 'system',
        title: 'Welcome',
        data: { link: '/profile' },
      };

      const result = await service.create(input);

      expect(result).toEqual(dataNotif);
      expect(result.data).toEqual({ link: '/profile' });
    });
  });

  describe('listForUser', () => {
    it('should return notifications for a user', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockNotification]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listForUser('user-uuid-1');

      expect(result).toEqual([mockNotification]);
    });

    it('should use default limit of 50', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await service.listForUser('user-uuid-1');

      expect(selectChain.limit).toHaveBeenCalledWith(50);
    });

    it('should respect custom limit', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await service.listForUser('user-uuid-1', 10);

      expect(selectChain.limit).toHaveBeenCalledWith(10);
    });

    it('should return empty array when no notifications', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listForUser('user-uuid-1');

      expect(result).toEqual([]);
    });
  });

  describe('markAsRead', () => {
    it('should mark notification as read and return updated', async () => {
      const readNotif = { ...mockNotification, isRead: true };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([readNotif]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.markAsRead('notif-uuid-1', 'user-uuid-1');

      expect(result).toEqual(readNotif);
      expect(result.isRead).toBe(true);
    });

    it('should return undefined when notification not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.markAsRead('nonexistent', 'user-uuid-1');

      expect(result).toBeUndefined();
    });

    it('should not update notification belonging to different user', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.markAsRead('notif-uuid-1', 'other-user');

      expect(result).toBeUndefined();
    });
  });

  describe('markAllAsRead', () => {
    it('should call update for all unread notifications', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue(undefined),
      };
      db.update.mockReturnValue(updateChain);

      await service.markAllAsRead('user-uuid-1');

      expect(db.update).toHaveBeenCalled();
      expect(updateChain.set).toHaveBeenCalledWith({ isRead: true });
    });

    it('should not throw when no unread notifications', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue(undefined),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.markAllAsRead('user-uuid-1')).resolves.not.toThrow();
    });
  });

  describe('getPreferences', () => {
    it('should return preferences when found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPreferences]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.getPreferences('user-uuid-1');

      expect(result).toEqual(mockPreferences);
    });

    it('should return undefined when no preferences exist', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.getPreferences('user-uuid-1');

      expect(result).toBeUndefined();
    });
  });
});
