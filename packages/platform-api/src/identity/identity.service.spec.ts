import { Test, TestingModule } from '@nestjs/testing';
import { IdentityService } from './identity.service';
import { DRIZZLE } from '../common/drizzle.provider';
import { Principal } from '../auth/jwt.strategy';

describe('IdentityService', () => {
  let service: IdentityService;
  let db: Record<string, jest.Mock>;

  const mockPrincipal: Principal = {
    sub: 'cognito-sub-456',
    email: 'user@example.com',
    cognitoUsername: 'cognitouser',
  };

  const mockUser = {
    id: 'user-uuid-2',
    cognitoSub: 'cognito-sub-456',
    email: 'user@example.com',
    displayName: 'cognitouser',
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IdentityService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<IdentityService>(IdentityService);
  });

  describe('resolveOrCreate', () => {
    it('should return existing user when found by sub', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockUser]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.resolveOrCreate(mockPrincipal);

      expect(result).toEqual(mockUser);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('should create and return new user when not found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(selectChain);

      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockUser]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.resolveOrCreate(mockPrincipal);

      expect(result).toEqual(mockUser);
      expect(db.insert).toHaveBeenCalled();
    });
  });

  describe('findBySub', () => {
    it('should return user when found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockUser]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.findBySub('cognito-sub-456');

      expect(result).toEqual(mockUser);
    });

    it('should return null when user not found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.findBySub('nonexistent-sub');

      expect(result).toBeNull();
    });
  });

  describe('findById', () => {
    it('should return user when found by id', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockUser]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.findById('user-uuid-2');

      expect(result).toEqual(mockUser);
    });

    it('should return null when user not found by id', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.findById('nonexistent-id');

      expect(result).toBeNull();
    });
  });
});
