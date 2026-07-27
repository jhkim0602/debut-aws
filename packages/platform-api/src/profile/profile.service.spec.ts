import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { ProfileService } from './profile.service';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { Principal } from '../auth/jwt.strategy';
import { UpdateProfileDto } from './update-profile.dto';

describe('ProfileService', () => {
  let service: ProfileService;
  let db: jest.Mocked<Record<string, jest.Mock>>;

  const mockPrincipal: Principal = {
    sub: 'cognito-sub-123',
    email: 'test@example.com',
    cognitoUsername: 'testuser',
  };

  const mockUser = {
    id: 'user-uuid-1',
    cognitoSub: 'cognito-sub-123',
    email: 'test@example.com',
    displayName: 'test',
  };

  const mockProfile = {
    id: 'profile-uuid-1',
    userId: 'user-uuid-1',
    bio: null,
    avatarUrl: null,
  };

  // Drizzle query builder chain mock
  function createChainMock(result: unknown[]) {
    const chain = {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue(result),
    };
    return { select: jest.fn().mockReturnValue(chain), ...chain };
  }

  function createInsertMock(result: unknown[]) {
    const chain = {
      values: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue(result),
    };
    return { insert: jest.fn().mockReturnValue(chain), ...chain };
  }

  function createUpdateMock(result: unknown[]) {
    const chain = {
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue(result),
    };
    return { update: jest.fn().mockReturnValue(chain), ...chain };
  }

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
      update: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProfileService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<ProfileService>(ProfileService);
  });

  describe('findOrCreate', () => {
    it('should return existing user and profile when user exists', async () => {
      // First select: find user by cognitoSub
      const userChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockUser]),
      };
      // Second select: find profile by userId
      const profileChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockProfile]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(userChain)
        .mockReturnValueOnce(profileChain);

      const result = await service.findOrCreate(mockPrincipal);

      expect(result).toEqual({ user: mockUser, profile: mockProfile });
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('should return existing user with null profile when profile does not exist', async () => {
      const userChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockUser]),
      };
      const profileChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(userChain)
        .mockReturnValueOnce(profileChain);

      const result = await service.findOrCreate(mockPrincipal);

      expect(result).toEqual({ user: mockUser, profile: null });
    });

    it('should create new user and profile when user does not exist', async () => {
      const newUser = { ...mockUser, id: 'new-user-uuid' };
      const newProfile = { ...mockProfile, userId: 'new-user-uuid' };

      // select returns empty
      const userChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select = jest.fn().mockReturnValue(userChain);

      // insert user
      const insertUserChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([newUser]),
      };
      // insert profile
      const insertProfileChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([newProfile]),
      };

      db.insert = jest.fn()
        .mockReturnValueOnce(insertUserChain)
        .mockReturnValueOnce(insertProfileChain);

      const result = await service.findOrCreate(mockPrincipal);

      expect(result).toEqual({ user: newUser, profile: newProfile });
      expect(db.insert).toHaveBeenCalledTimes(2);
    });
  });

  describe('update', () => {
    it('should update profile and return user with updated profile', async () => {
      const dto: UpdateProfileDto = { bio: 'Updated bio' };
      const updatedProfile = { ...mockProfile, bio: 'Updated bio' };

      // select to find user
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockUser]),
      };
      db.select = jest.fn().mockReturnValue(selectChain);

      // update profile
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([updatedProfile]),
      };
      db.update = jest.fn().mockReturnValue(updateChain);

      const result = await service.update(mockPrincipal.sub, dto);

      expect(result).toEqual({ user: mockUser, profile: updatedProfile });
    });

    it('should throw NotFoundException when user does not exist', async () => {
      const dto: UpdateProfileDto = { bio: 'Updated bio' };

      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select = jest.fn().mockReturnValue(selectChain);

      await expect(service.update('nonexistent-sub', dto)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
