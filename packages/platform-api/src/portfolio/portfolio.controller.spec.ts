import { Test, TestingModule } from '@nestjs/testing';
import { PortfolioController } from './portfolio.controller';
import { PortfolioService } from './portfolio.service';
import { IdentityService } from '../identity/identity.service';

describe('PortfolioController', () => {
  let controller: PortfolioController;
  let portfolioService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  beforeEach(async () => {
    portfolioService = {
      listByUser: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
      publish: jest.fn(),
      unpublish: jest.fn(),
      delete: jest.fn(),
    };
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PortfolioController],
      providers: [
        { provide: PortfolioService, useValue: portfolioService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<PortfolioController>(PortfolioController);
  });

  describe('list', () => {
    it('should resolve user and return portfolios', async () => {
      const portfolios = [{ id: 'p1', title: 'My Portfolio' }];
      portfolioService.listByUser.mockResolvedValue(portfolios);

      const result = await controller.list(mockPrincipal);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(portfolioService.listByUser).toHaveBeenCalledWith('user-id-1');
      expect(result).toEqual(portfolios);
    });
  });

  describe('findOne', () => {
    it('should resolve user and return portfolio by id', async () => {
      const portfolio = { id: 'p1', title: 'My Portfolio' };
      portfolioService.findById.mockResolvedValue(portfolio);

      const result = await controller.findOne(mockPrincipal, 'p1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(portfolioService.findById).toHaveBeenCalledWith('p1', 'user-id-1');
      expect(result).toEqual(portfolio);
    });
  });

  describe('create', () => {
    it('should resolve user and create portfolio', async () => {
      const dto = { title: 'New Portfolio', slug: 'new-portfolio', description: 'A description' };
      const created = { id: 'p-new', ...dto };
      portfolioService.create.mockResolvedValue(created);

      const result = await controller.create(mockPrincipal, dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(portfolioService.create).toHaveBeenCalledWith('user-id-1', dto);
      expect(result).toEqual(created);
    });
  });

  describe('publish', () => {
    it('should resolve user and publish portfolio', async () => {
      const published = { id: 'p1', isPublished: true };
      portfolioService.publish.mockResolvedValue(published);

      const result = await controller.publish(mockPrincipal, 'p1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(portfolioService.publish).toHaveBeenCalledWith('p1', 'user-id-1');
      expect(result).toEqual(published);
    });
  });

  describe('unpublish', () => {
    it('should resolve user and unpublish portfolio', async () => {
      const unpublished = { id: 'p1', isPublished: false };
      portfolioService.unpublish.mockResolvedValue(unpublished);

      const result = await controller.unpublish(mockPrincipal, 'p1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(portfolioService.unpublish).toHaveBeenCalledWith('p1', 'user-id-1');
      expect(result).toEqual(unpublished);
    });
  });

  describe('delete', () => {
    it('should resolve user and delete portfolio', async () => {
      portfolioService.delete.mockResolvedValue(undefined);

      const result = await controller.delete(mockPrincipal, 'p1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(portfolioService.delete).toHaveBeenCalledWith('p1', 'user-id-1');
      expect(result).toBeUndefined();
    });
  });
});
