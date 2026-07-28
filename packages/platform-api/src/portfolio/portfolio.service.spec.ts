import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, ConflictException } from '@nestjs/common';
import { PortfolioService } from './portfolio.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('PortfolioService', () => {
  let service: PortfolioService;
  let db: Record<string, jest.Mock>;

  const mockPortfolio = {
    id: 'port-uuid-1',
    userId: 'user-uuid-1',
    title: 'My Portfolio',
    slug: 'my-portfolio',
    description: 'A showcase portfolio',
    isPublished: false,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  };

  const mockSection = {
    id: 'sec-uuid-1',
    portfolioId: 'port-uuid-1',
    type: 'intro',
    order: 0,
    content: { heading: 'Hello' },
  };

  const mockAsset = {
    id: 'asset-uuid-1',
    portfolioId: 'port-uuid-1',
    url: 'https://cdn.example.com/image.png',
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PortfolioService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<PortfolioService>(PortfolioService);
  });

  describe('listByUser', () => {
    it('should return portfolios for a user', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockPortfolio]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual([mockPortfolio]);
    });

    it('should return empty array when user has no portfolios', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual([]);
    });
  });

  describe('findById', () => {
    it('should return portfolio with sections and assets', async () => {
      // portfolio select
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPortfolio]),
      };
      // sections select
      const sectionsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockSection]),
      };
      // assets select
      const assetsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockAsset]),
      };
      db.select
        .mockReturnValueOnce(portfolioChain)
        .mockReturnValueOnce(sectionsChain)
        .mockReturnValueOnce(assetsChain);

      const result = await service.findById('port-uuid-1', 'user-uuid-1');

      expect(result).toEqual({ ...mockPortfolio, sections: [mockSection], assets: [mockAsset] });
    });

    it('should throw NotFoundException when portfolio not found', async () => {
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(portfolioChain);

      await expect(service.findById('nonexistent', 'user-uuid-1')).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException with correct message', async () => {
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(portfolioChain);

      await expect(service.findById('nonexistent', 'user-uuid-1')).rejects.toThrow('Portfolio not found');
    });
  });

  describe('findBySlug', () => {
    it('should return published portfolio with sections', async () => {
      const publishedPortfolio = { ...mockPortfolio, isPublished: true };
      // portfolio select
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([publishedPortfolio]),
      };
      // sections select
      const sectionsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockSection]),
      };
      db.select
        .mockReturnValueOnce(portfolioChain)
        .mockReturnValueOnce(sectionsChain);

      const result = await service.findBySlug('my-portfolio');

      expect(result).toEqual({ ...publishedPortfolio, sections: [mockSection] });
    });

    it('should throw NotFoundException for unpublished portfolio', async () => {
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(portfolioChain);

      await expect(service.findBySlug('unpublished-slug')).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when slug does not exist', async () => {
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(portfolioChain);

      await expect(service.findBySlug('nonexistent')).rejects.toThrow('Portfolio not found');
    });
  });

  describe('create', () => {
    it('should create and return new portfolio', async () => {
      // slug check select
      const slugCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(slugCheckChain);

      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockPortfolio]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.create('user-uuid-1', {
        title: 'My Portfolio',
        slug: 'my-portfolio',
        description: 'A showcase portfolio',
      });

      expect(result).toEqual(mockPortfolio);
    });

    it('should throw ConflictException when slug already exists', async () => {
      const slugCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPortfolio]),
      };
      db.select.mockReturnValue(slugCheckChain);

      await expect(
        service.create('user-uuid-1', { title: 'Another', slug: 'my-portfolio' }),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw ConflictException with correct message', async () => {
      const slugCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPortfolio]),
      };
      db.select.mockReturnValue(slugCheckChain);

      await expect(
        service.create('user-uuid-1', { title: 'Another', slug: 'my-portfolio' }),
      ).rejects.toThrow('Slug already taken');
    });
  });

  describe('publish', () => {
    it('should publish and return updated portfolio', async () => {
      const published = { ...mockPortfolio, isPublished: true };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([published]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.publish('port-uuid-1', 'user-uuid-1');

      expect(result).toEqual(published);
      expect(result.isPublished).toBe(true);
    });

    it('should throw NotFoundException when portfolio not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.publish('nonexistent', 'user-uuid-1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('unpublish', () => {
    it('should unpublish and return updated portfolio', async () => {
      const unpublished = { ...mockPortfolio, isPublished: false };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([unpublished]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.unpublish('port-uuid-1', 'user-uuid-1');

      expect(result).toEqual(unpublished);
      expect(result.isPublished).toBe(false);
    });

    it('should throw NotFoundException when portfolio not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.unpublish('nonexistent', 'user-uuid-1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('addSection', () => {
    it('should add and return a new section', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockSection]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addSection('port-uuid-1', 'intro', 0, { heading: 'Hello' });

      expect(result).toEqual(mockSection);
    });

    it('should create section with different type and order', async () => {
      const projectSection = { ...mockSection, type: 'project', order: 1 };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([projectSection]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addSection('port-uuid-1', 'project', 1, { title: 'My Project' });

      expect(result).toEqual(projectSection);
    });
  });

  describe('delete', () => {
    it('should delete assets, sections, and portfolio', async () => {
      // portfolio check select
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPortfolio]),
      };
      db.select.mockReturnValue(portfolioChain);

      const deleteChain = {
        where: jest.fn().mockResolvedValue(undefined),
      };
      db.delete.mockReturnValue(deleteChain);

      const result = await service.delete('port-uuid-1', 'user-uuid-1');

      expect(result).toEqual({ deleted: true });
      expect(db.delete).toHaveBeenCalledTimes(3);
    });

    it('should throw NotFoundException when portfolio not found', async () => {
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(portfolioChain);

      await expect(service.delete('nonexistent', 'user-uuid-1')).rejects.toThrow(NotFoundException);
    });

    it('should not call delete when portfolio not found', async () => {
      const portfolioChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(portfolioChain);

      try {
        await service.delete('nonexistent', 'user-uuid-1');
      } catch {
        // expected
      }

      expect(db.delete).not.toHaveBeenCalled();
    });
  });
});
