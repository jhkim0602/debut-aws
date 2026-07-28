import { Test, TestingModule } from '@nestjs/testing';
import { ProfileController } from './profile.controller';
import { ProfileService } from './profile.service';

describe('ProfileController', () => {
  let controller: ProfileController;
  let profileService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockProfile = {
    id: 'profile-1',
    userId: 'user-id-1',
    displayName: 'testuser',
    bio: 'Hello world',
    avatarUrl: null,
  };

  beforeEach(async () => {
    profileService = {
      findOrCreate: jest.fn().mockResolvedValue(mockProfile),
      update: jest.fn().mockResolvedValue({ ...mockProfile, bio: 'Updated bio' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ProfileController],
      providers: [
        { provide: ProfileService, useValue: profileService },
      ],
    }).compile();

    controller = module.get<ProfileController>(ProfileController);
  });

  describe('getProfile', () => {
    it('should call findOrCreate with principal and return profile', async () => {
      const result = await controller.getProfile(mockPrincipal);

      expect(result).toEqual(mockProfile);
      expect(profileService.findOrCreate).toHaveBeenCalledWith(mockPrincipal);
    });

    it('should propagate error if findOrCreate fails', async () => {
      profileService.findOrCreate.mockRejectedValue(new Error('DB error'));

      await expect(controller.getProfile(mockPrincipal)).rejects.toThrow('DB error');
    });
  });

  describe('updateProfile', () => {
    it('should call update with sub and dto', async () => {
      const dto = { bio: 'Updated bio' };
      const updatedProfile = { ...mockProfile, bio: 'Updated bio' };
      profileService.update.mockResolvedValue(updatedProfile);

      const result = await controller.updateProfile(mockPrincipal, dto);

      expect(result).toEqual(updatedProfile);
      expect(profileService.update).toHaveBeenCalledWith('sub-123', dto);
    });

    it('should pass all optional fields in dto', async () => {
      const dto = { displayName: 'New Name', bio: 'New bio', avatarUrl: 'https://example.com/avatar.png' };
      const updatedProfile = { ...mockProfile, ...dto };
      profileService.update.mockResolvedValue(updatedProfile);

      const result = await controller.updateProfile(mockPrincipal, dto);

      expect(result).toEqual(updatedProfile);
      expect(profileService.update).toHaveBeenCalledWith('sub-123', dto);
    });

    it('should propagate error if update fails', async () => {
      profileService.update.mockRejectedValue(new Error('Update failed'));

      await expect(controller.updateProfile(mockPrincipal, { bio: 'x' })).rejects.toThrow('Update failed');
    });
  });
});
