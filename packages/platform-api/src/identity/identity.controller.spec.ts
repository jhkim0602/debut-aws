import { Test, TestingModule } from '@nestjs/testing';
import { IdentityController } from './identity.controller';
import { IdentityService } from './identity.service';

describe('IdentityController', () => {
  let controller: IdentityController;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  beforeEach(async () => {
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [IdentityController],
      providers: [
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<IdentityController>(IdentityController);
  });

  describe('getMe', () => {
    it('should call resolveOrCreate with principal and return user', async () => {
      const result = await controller.getMe(mockPrincipal);

      expect(result).toEqual(mockUser);
      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
    });

    it('should propagate error if resolveOrCreate fails', async () => {
      identityService.resolveOrCreate.mockRejectedValue(new Error('DB connection lost'));

      await expect(controller.getMe(mockPrincipal)).rejects.toThrow('DB connection lost');
    });
  });
});
