import { Test, TestingModule } from '@nestjs/testing';
import { NotificationController } from './notification.controller';
import { NotificationService } from './notification.service';
import { IdentityService } from '../identity/identity.service';

describe('NotificationController', () => {
  let controller: NotificationController;
  let notificationService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  const mockNotification = { id: 'notif-1', userId: 'user-id-1', type: 'info', message: 'Hello', read: false };

  beforeEach(async () => {
    notificationService = {
      listForUser: jest.fn().mockResolvedValue([mockNotification]),
      markAsRead: jest.fn().mockResolvedValue({ ...mockNotification, read: true }),
      markAllAsRead: jest.fn().mockResolvedValue(undefined),
    };
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [NotificationController],
      providers: [
        { provide: NotificationService, useValue: notificationService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<NotificationController>(NotificationController);
  });

  describe('list', () => {
    it('should resolve identity and list notifications with default limit of 50', async () => {
      const result = await controller.list(mockPrincipal, undefined);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(notificationService.listForUser).toHaveBeenCalledWith('user-id-1', 50);
      expect(result).toEqual([mockNotification]);
    });

    it('should parse and use custom limit', async () => {
      const result = await controller.list(mockPrincipal, '10');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(notificationService.listForUser).toHaveBeenCalledWith('user-id-1', 10);
      expect(result).toEqual([mockNotification]);
    });

    it('should propagate error if identity resolution fails', async () => {
      identityService.resolveOrCreate.mockRejectedValue(new Error('Auth error'));

      await expect(controller.list(mockPrincipal, undefined)).rejects.toThrow('Auth error');
      expect(notificationService.listForUser).not.toHaveBeenCalled();
    });
  });

  describe('markRead', () => {
    it('should resolve identity and mark notification as read', async () => {
      const readNotification = { ...mockNotification, read: true };
      notificationService.markAsRead.mockResolvedValue(readNotification);

      const result = await controller.markRead(mockPrincipal, 'notif-1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(notificationService.markAsRead).toHaveBeenCalledWith('notif-1', 'user-id-1');
      expect(result).toEqual(readNotification);
    });

    it('should propagate error if markAsRead fails', async () => {
      notificationService.markAsRead.mockRejectedValue(new Error('Not found'));

      await expect(controller.markRead(mockPrincipal, 'notif-999')).rejects.toThrow('Not found');
    });
  });

  describe('markAllRead', () => {
    it('should resolve identity, mark all as read, and return success', async () => {
      const result = await controller.markAllRead(mockPrincipal);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(notificationService.markAllAsRead).toHaveBeenCalledWith('user-id-1');
      expect(result).toEqual({ success: true });
    });

    it('should propagate error if markAllAsRead fails', async () => {
      notificationService.markAllAsRead.mockRejectedValue(new Error('DB error'));

      await expect(controller.markAllRead(mockPrincipal)).rejects.toThrow('DB error');
    });
  });
});
