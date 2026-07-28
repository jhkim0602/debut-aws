import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, ConflictException } from '@nestjs/common';
import { PortfolioController } from './portfolio.controller';
import { PortfolioService } from './portfolio.service';
import { IdentityService } from '../identity/identity.service';
import { Principal } from '../auth/jwt.strategy';
import { PortfolioVisibility } from './portfolio.dto';

describe('PortfolioController', () => {
  let controller: PortfolioController;
  let portfolioService: jest.Mocked<PortfolioService>;
  let identityService: jest.Mocked<IdentityService>;

  const mockPrincipal: Principal = {
    sub: 'cognito-sub-123',
    email: 'test@example.com',
    cognitoUsername: 'testuser',
  };

  const mockUser = {
    id: 'user-uuid-1',
    cognitoSub: 'cognito-sub-123',
    email: 'test@example.com',
    displayName: 'testuser',
  };

  const mockPortfolio = {
    id: 'portfolio-uuid-1',
    userId: 'user-uuid-1',
    title: 'My Portfolio',
    slug: 'my-portfolio',
    description: 'A portfolio',
    isPublished: false,
    publishedUrl: null,
    theme: { visibility: 'private' },
    createdAt: new Date('2026-01-01'),
    updatedAt: null,
  };

  const mockSection = {
    id: 'section-uuid-1',
    portfolioId: 'portfolio-uuid-1',
    type: 'project' as const,
    order: 0,
    content: { title: 'Project 1', description: 'Desc', imageUrl: null, techStack: [] as string[], links: [] as unknown[] },
    createdAt: new Date('2026-01-01'),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PortfolioController],
      providers: [
        {
          provide: PortfolioService,
          useValue: {
            listByUser: jest.fn(),
            findById: jest.fn(),
            findBySlug: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            publish: jest.fn(),
            unpublish: jest.fn(),
            delete: jest.fn(),
            addShowcaseItem: jest.fn(),
            updateShowcaseItem: jest.fn(),
            deleteShowcaseItem: jest.fn(),
            reorderShowcaseItems: jest.fn(),
            getShowcaseItems: jest.fn(),
            checkSlugAvailability: jest.fn(),
          },
        },
        {
          provide: IdentityService,
          useValue: {
            resolveOrCreate: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<PortfolioController>(PortfolioController);
    portfolioService = module.get(PortfolioService) as jest.Mocked<PortfolioService>;
    identityService = module.get(IdentityService) as jest.Mocked<IdentityService>;

    identityService.resolveOrCreate.mockResolvedValue(mockUser as any);
  });

  describe('findBySlug (public)', () => {
    it('should return published portfolio without auth', async () => {
      const published = { ...mockPortfolio, isPublished: true, sections: [mockSection] };
      portfolioService.findBySlug.mockResolvedValue(published);

      const result = await controller.findBySlug('my-portfolio');

      expect(result).toEqual(published);
      expect(identityService.resolveOrCreate).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException for non-existent slug', async () => {
      portfolioService.findBySlug.mockRejectedValue(new NotFoundException());

      await expect(controller.findBySlug('nonexistent')).rejects.toThrow(NotFoundException);
    });
  });

  describe('list', () => {
    it('should return user portfolios', async () => {
      portfolioService.listByUser.mockResolvedValue([mockPortfolio] as any);

      const result = await controller.list(mockPrincipal);

      expect(result).toEqual([mockPortfolio]);
      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
    });
  });

  describe('findOne', () => {
    it('should return portfolio by id', async () => {
      const full = { ...mockPortfolio, sections: [], assets: [] };
      portfolioService.findById.mockResolvedValue(full);

      const result = await controller.findOne(mockPrincipal, 'portfolio-uuid-1');

      expect(result).toEqual(full);
    });
  });

  describe('create', () => {
    it('should create portfolio with provided data', async () => {
      portfolioService.create.mockResolvedValue(mockPortfolio as any);

      const result = await controller.create(mockPrincipal, {
        title: 'My Portfolio',
        slug: 'my-portfolio',
        description: 'A portfolio',
      });

      expect(result).toEqual(mockPortfolio);
      expect(portfolioService.create).toHaveBeenCalledWith(mockUser.id, {
        title: 'My Portfolio',
        slug: 'my-portfolio',
        description: 'A portfolio',
      });
    });

    it('should pass visibility to service', async () => {
      portfolioService.create.mockResolvedValue(mockPortfolio as any);

      await controller.create(mockPrincipal, {
        title: 'Public',
        visibility: PortfolioVisibility.PUBLIC,
      });

      expect(portfolioService.create).toHaveBeenCalledWith(mockUser.id, {
        title: 'Public',
        visibility: PortfolioVisibility.PUBLIC,
      });
    });
  });

  describe('update', () => {
    it('should update portfolio', async () => {
      const updated = { ...mockPortfolio, title: 'Updated' };
      portfolioService.update.mockResolvedValue(updated as any);

      const result = await controller.update(mockPrincipal, 'portfolio-uuid-1', {
        title: 'Updated',
      });

      expect(result.title).toBe('Updated');
    });
  });

  describe('publish', () => {
    it('should publish portfolio', async () => {
      const published = { ...mockPortfolio, isPublished: true };
      portfolioService.publish.mockResolvedValue(published as any);

      const result = await controller.publish(mockPrincipal, 'portfolio-uuid-1');

      expect(result.isPublished).toBe(true);
    });
  });

  describe('unpublish', () => {
    it('should unpublish portfolio', async () => {
      portfolioService.unpublish.mockResolvedValue(mockPortfolio as any);

      const result = await controller.unpublish(mockPrincipal, 'portfolio-uuid-1');

      expect(result.isPublished).toBe(false);
    });
  });

  describe('delete', () => {
    it('should delete portfolio', async () => {
      portfolioService.delete.mockResolvedValue({ deleted: true });

      const result = await controller.delete(mockPrincipal, 'portfolio-uuid-1');

      expect(result).toEqual({ deleted: true });
    });
  });

  describe('listItems', () => {
    it('should return showcase items', async () => {
      portfolioService.getShowcaseItems.mockResolvedValue([mockSection] as any);

      const result = await controller.listItems(mockPrincipal, 'portfolio-uuid-1');

      expect(result).toEqual([mockSection]);
    });
  });

  describe('addItem', () => {
    it('should add showcase item', async () => {
      portfolioService.addShowcaseItem.mockResolvedValue(mockSection as any);

      const result = await controller.addItem(mockPrincipal, 'portfolio-uuid-1', {
        title: 'Project 1',
        description: 'Desc',
        techStack: ['TypeScript'],
      });

      expect(result).toEqual(mockSection);
      expect(portfolioService.addShowcaseItem).toHaveBeenCalledWith(
        'portfolio-uuid-1', mockUser.id, {
          title: 'Project 1',
          description: 'Desc',
          techStack: ['TypeScript'],
        },
      );
    });
  });

  describe('updateItem', () => {
    it('should update showcase item', async () => {
      const updated = { ...mockSection, content: { ...mockSection.content, title: 'Updated' } };
      portfolioService.updateShowcaseItem.mockResolvedValue(updated as any);

      const result = await controller.updateItem(
        mockPrincipal, 'portfolio-uuid-1', 'section-uuid-1',
        { title: 'Updated' },
      );

      expect(result.content.title).toBe('Updated');
    });
  });

  describe('deleteItem', () => {
    it('should delete showcase item', async () => {
      portfolioService.deleteShowcaseItem.mockResolvedValue({ deleted: true });

      const result = await controller.deleteItem(
        mockPrincipal, 'portfolio-uuid-1', 'section-uuid-1',
      );

      expect(result).toEqual({ deleted: true });
    });
  });

  describe('reorderItems', () => {
    it('should reorder showcase items', async () => {
      const reordered = [mockSection];
      portfolioService.reorderShowcaseItems.mockResolvedValue(reordered as any);

      const result = await controller.reorderItems(
        mockPrincipal, 'portfolio-uuid-1',
        { itemIds: ['section-uuid-1'] },
      );

      expect(result).toEqual(reordered);
    });
  });

  describe('checkSlug', () => {
    it('should return available true when slug is free', async () => {
      portfolioService.checkSlugAvailability.mockResolvedValue(true);

      const result = await controller.checkSlug('available-slug');

      expect(result).toEqual({ slug: 'available-slug', available: true });
    });

    it('should return available false when slug is taken', async () => {
      portfolioService.checkSlugAvailability.mockResolvedValue(false);

      const result = await controller.checkSlug('taken-slug');

      expect(result).toEqual({ slug: 'taken-slug', available: false });
    });
  });
});
