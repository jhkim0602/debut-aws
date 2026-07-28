import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, ConflictException } from '@nestjs/common';
import { PortfolioService } from './portfolio.service';
import { DRIZZLE } from '../common/drizzle.provider';
import { PortfolioVisibility } from './portfolio.dto';

describe('PortfolioService', () => {
  let service: PortfolioService;
  let db: Record<string, jest.Mock>;

  const userId = 'user-uuid-1';
  const portfolioId = 'portfolio-uuid-1';

  const mockPortfolio = {
    id: portfolioId,
    userId,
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
    portfolioId,
    type: 'project',
    order: 0,
    content: {
      title: 'Project 1',
      description: 'Desc',
      imageUrl: null,
      techStack: ['TypeScript'],
      links: [],
    },
    createdAt: new Date('2026-01-01'),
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

  // --- Helper to build chain mocks ---
  function selectChain(result: unknown[]) {
    const chain = {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue(result),
    };
    return chain;
  }

  function selectChainNoLimit(result: unknown[]) {
    const chain = {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockResolvedValue(result),
    };
    return chain;
  }

  function insertChain(result: unknown[]) {
    const chain = {
      values: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue(result),
    };
    return chain;
  }

  function updateChain(result: unknown[]) {
    const chain = {
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue(result),
    };
    return chain;
  }

  function deleteChain() {
    const chain = {
      where: jest.fn().mockResolvedValue(undefined),
    };
    return chain;
  }

  describe('listByUser', () => {
    it('should return portfolios for a user ordered by createdAt desc', async () => {
      const chain = selectChainNoLimit([mockPortfolio]);
      // orderBy resolves the promise directly (no limit call)
      chain.orderBy = jest.fn().mockResolvedValue([mockPortfolio]);
      db.select.mockReturnValue(chain);

      const result = await service.listByUser(userId);

      expect(result).toEqual([mockPortfolio]);
      expect(db.select).toHaveBeenCalled();
    });

    it('should return empty array when user has no portfolios', async () => {
      const chain = selectChainNoLimit([]);
      chain.orderBy = jest.fn().mockResolvedValue([]);
      db.select.mockReturnValue(chain);

      const result = await service.listByUser(userId);

      expect(result).toEqual([]);
    });
  });

  describe('findById', () => {
    it('should return portfolio with sections and assets', async () => {
      const portfolioChain = selectChain([mockPortfolio]);
      const sectionsChain = selectChainNoLimit([mockSection]);
      sectionsChain.orderBy = jest.fn().mockResolvedValue([mockSection]);
      const assetsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([]),
      };

      db.select
        .mockReturnValueOnce(portfolioChain)
        .mockReturnValueOnce(sectionsChain)
        .mockReturnValueOnce(assetsChain);

      const result = await service.findById(portfolioId, userId);

      expect(result).toEqual({ ...mockPortfolio, sections: [mockSection], assets: [] });
    });

    it('should throw NotFoundException when portfolio not found', async () => {
      const chain = selectChain([]);
      db.select.mockReturnValue(chain);

      await expect(service.findById('nonexistent', userId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('findBySlug', () => {
    it('should return published portfolio by slug with sections', async () => {
      const published = { ...mockPortfolio, isPublished: true };
      const portfolioChain = selectChain([published]);
      const sectionsChain = selectChainNoLimit([mockSection]);
      sectionsChain.orderBy = jest.fn().mockResolvedValue([mockSection]);

      db.select
        .mockReturnValueOnce(portfolioChain)
        .mockReturnValueOnce(sectionsChain);

      const result = await service.findBySlug('my-portfolio');

      expect(result).toEqual({ ...published, sections: [mockSection] });
    });

    it('should throw NotFoundException when slug not found or not published', async () => {
      const chain = selectChain([]);
      db.select.mockReturnValue(chain);

      await expect(service.findBySlug('nonexistent')).rejects.toThrow(NotFoundException);
    });
  });

  describe('create', () => {
    it('should create portfolio with provided slug', async () => {
      // checkSlugAvailability -> no existing
      const slugCheck = selectChain([]);
      db.select.mockReturnValue(slugCheck);

      const created = { ...mockPortfolio, id: 'new-id' };
      const iChain = insertChain([created]);
      db.insert.mockReturnValue(iChain);

      const result = await service.create(userId, {
        title: 'My Portfolio',
        slug: 'my-portfolio',
        description: 'A portfolio',
      });

      expect(result).toEqual(created);
      expect(db.insert).toHaveBeenCalled();
    });

    it('should auto-generate slug from title when slug not provided', async () => {
      const slugCheck = selectChain([]);
      db.select.mockReturnValue(slugCheck);

      const created = { ...mockPortfolio, slug: 'hello-world' };
      const iChain = insertChain([created]);
      db.insert.mockReturnValue(iChain);

      const result = await service.create(userId, { title: 'Hello World!' });

      expect(result).toEqual(created);
    });

    it('should throw ConflictException when slug already taken', async () => {
      const slugCheck = selectChain([mockPortfolio]);
      db.select.mockReturnValue(slugCheck);

      await expect(
        service.create(userId, { title: 'Test', slug: 'my-portfolio' }),
      ).rejects.toThrow(ConflictException);
    });

    it('should set isPublished to true when visibility is public', async () => {
      const slugCheck = selectChain([]);
      db.select.mockReturnValue(slugCheck);

      const created = { ...mockPortfolio, isPublished: true };
      const iChain = insertChain([created]);
      db.insert.mockReturnValue(iChain);

      const result = await service.create(userId, {
        title: 'Public Portfolio',
        visibility: PortfolioVisibility.PUBLIC,
      });

      expect(result.isPublished).toBe(true);
    });
  });

  describe('update', () => {
    it('should update portfolio title', async () => {
      // assertOwnership
      const ownerChain = selectChain([mockPortfolio]);
      db.select.mockReturnValue(ownerChain);

      const updated = { ...mockPortfolio, title: 'Updated' };
      const uChain = updateChain([updated]);
      db.update.mockReturnValue(uChain);

      const result = await service.update(portfolioId, userId, { title: 'Updated' });

      expect(result.title).toBe('Updated');
    });

    it('should validate slug uniqueness on update', async () => {
      // assertOwnership
      const ownerChain = selectChain([mockPortfolio]);
      // slug check finds another portfolio
      const slugChain = selectChain([{ ...mockPortfolio, id: 'other-id' }]);
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(slugChain);

      await expect(
        service.update(portfolioId, userId, { slug: 'taken-slug' }),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw NotFoundException when portfolio not owned by user', async () => {
      const chain = selectChain([]);
      db.select.mockReturnValue(chain);

      await expect(
        service.update(portfolioId, userId, { title: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should update visibility and isPublished together', async () => {
      const ownerChain = selectChain([mockPortfolio]);
      db.select.mockReturnValue(ownerChain);

      const updated = { ...mockPortfolio, isPublished: true };
      const uChain = updateChain([updated]);
      db.update.mockReturnValue(uChain);

      const result = await service.update(portfolioId, userId, {
        visibility: PortfolioVisibility.PUBLIC,
      });

      expect(result.isPublished).toBe(true);
    });
  });

  describe('publish', () => {
    it('should set isPublished to true', async () => {
      const updated = { ...mockPortfolio, isPublished: true };
      const uChain = updateChain([updated]);
      db.update.mockReturnValue(uChain);

      const result = await service.publish(portfolioId, userId);

      expect(result.isPublished).toBe(true);
    });

    it('should throw NotFoundException when portfolio not found', async () => {
      const uChain = updateChain([]);
      db.update.mockReturnValue(uChain);

      await expect(service.publish('nonexistent', userId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('unpublish', () => {
    it('should set isPublished to false', async () => {
      const updated = { ...mockPortfolio, isPublished: false };
      const uChain = updateChain([updated]);
      db.update.mockReturnValue(uChain);

      const result = await service.unpublish(portfolioId, userId);

      expect(result.isPublished).toBe(false);
    });

    it('should throw NotFoundException when portfolio not found', async () => {
      const uChain = updateChain([]);
      db.update.mockReturnValue(uChain);

      await expect(service.unpublish('nonexistent', userId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('delete', () => {
    it('should delete portfolio and all related records', async () => {
      // assertOwnership
      const ownerChain = selectChain([mockPortfolio]);
      db.select.mockReturnValue(ownerChain);

      const dChain = deleteChain();
      db.delete.mockReturnValue(dChain);

      const result = await service.delete(portfolioId, userId);

      expect(result).toEqual({ deleted: true });
      expect(db.delete).toHaveBeenCalledTimes(3);
    });

    it('should throw NotFoundException when portfolio not found', async () => {
      const chain = selectChain([]);
      db.select.mockReturnValue(chain);

      await expect(service.delete('nonexistent', userId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('addShowcaseItem', () => {
    it('should add a showcase item with next order', async () => {
      // assertOwnership
      const ownerChain = selectChain([mockPortfolio]);
      // existing sections query (no limit, returns via where)
      const existingChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockSection]),
      };
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(existingChain);

      const newSection = { ...mockSection, id: 'section-uuid-2', order: 1 };
      const iChain = insertChain([newSection]);
      db.insert.mockReturnValue(iChain);

      const result = await service.addShowcaseItem(portfolioId, userId, {
        title: 'Project 2',
        description: 'Another project',
        techStack: ['React'],
      });

      expect(result).toEqual(newSection);
    });

    it('should start at order 0 when no existing items', async () => {
      const ownerChain = selectChain([mockPortfolio]);
      const existingChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([]),
      };
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(existingChain);

      const newSection = { ...mockSection, order: 0 };
      const iChain = insertChain([newSection]);
      db.insert.mockReturnValue(iChain);

      const result = await service.addShowcaseItem(portfolioId, userId, {
        title: 'First Project',
      });

      expect(result.order).toBe(0);
    });

    it('should throw NotFoundException when portfolio not owned', async () => {
      const chain = selectChain([]);
      db.select.mockReturnValue(chain);

      await expect(
        service.addShowcaseItem('nonexistent', userId, { title: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateShowcaseItem', () => {
    it('should update showcase item content fields', async () => {
      // assertOwnership
      const ownerChain = selectChain([mockPortfolio]);
      // find existing item
      const itemChain = selectChain([mockSection]);
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(itemChain);

      const updated = {
        ...mockSection,
        content: { ...mockSection.content, title: 'Updated Title' },
      };
      const uChain = updateChain([updated]);
      db.update.mockReturnValue(uChain);

      const result = await service.updateShowcaseItem(
        portfolioId, mockSection.id, userId,
        { title: 'Updated Title' },
      );

      expect(result.content).toEqual(expect.objectContaining({ title: 'Updated Title' }));
    });

    it('should throw NotFoundException when item not found', async () => {
      const ownerChain = selectChain([mockPortfolio]);
      const itemChain = selectChain([]);
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(itemChain);

      await expect(
        service.updateShowcaseItem(portfolioId, 'nonexistent', userId, { title: 'X' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('deleteShowcaseItem', () => {
    it('should delete the showcase item', async () => {
      const ownerChain = selectChain([mockPortfolio]);
      const itemChain = selectChain([mockSection]);
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(itemChain);

      const dChain = deleteChain();
      db.delete.mockReturnValue(dChain);

      const result = await service.deleteShowcaseItem(portfolioId, mockSection.id, userId);

      expect(result).toEqual({ deleted: true });
    });

    it('should throw NotFoundException when item not found', async () => {
      const ownerChain = selectChain([mockPortfolio]);
      const itemChain = selectChain([]);
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(itemChain);

      await expect(
        service.deleteShowcaseItem(portfolioId, 'nonexistent', userId),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('reorderShowcaseItems', () => {
    it('should reorder items based on provided order', async () => {
      const section2 = { ...mockSection, id: 'section-uuid-2', order: 1 };
      // assertOwnership
      const ownerChain = selectChain([mockPortfolio]);
      // get all sections
      const sectionsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockSection, section2]),
      };
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(sectionsChain);

      // update calls for reorder
      const uChain = updateChain([]);
      db.update.mockReturnValue(uChain);

      // final select for result
      const resultChain = selectChainNoLimit([section2, mockSection]);
      resultChain.orderBy = jest.fn().mockResolvedValue([section2, mockSection]);
      db.select.mockReturnValueOnce(resultChain);

      const result = await service.reorderShowcaseItems(
        portfolioId, userId, ['section-uuid-2', 'section-uuid-1'],
      );

      expect(result).toEqual([section2, mockSection]);
      expect(db.update).toHaveBeenCalledTimes(2);
    });

    it('should throw NotFoundException when item not in portfolio', async () => {
      const ownerChain = selectChain([mockPortfolio]);
      const sectionsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockSection]),
      };
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(sectionsChain);

      await expect(
        service.reorderShowcaseItems(portfolioId, userId, ['nonexistent-id']),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('getShowcaseItems', () => {
    it('should return items ordered by position', async () => {
      const ownerChain = selectChain([mockPortfolio]);
      const itemsChain = selectChainNoLimit([mockSection]);
      itemsChain.orderBy = jest.fn().mockResolvedValue([mockSection]);
      db.select
        .mockReturnValueOnce(ownerChain)
        .mockReturnValueOnce(itemsChain);

      const result = await service.getShowcaseItems(portfolioId, userId);

      expect(result).toEqual([mockSection]);
    });
  });

  describe('generateSlug', () => {
    it('should generate slug from title', () => {
      expect(service.generateSlug('Hello World')).toBe('hello-world');
    });

    it('should remove special characters', () => {
      expect(service.generateSlug('My Portfolio! @#$%')).toBe('my-portfolio');
    });

    it('should collapse multiple hyphens', () => {
      expect(service.generateSlug('one   two   three')).toBe('one-two-three');
    });

    it('should trim leading/trailing hyphens', () => {
      expect(service.generateSlug('  -hello-  ')).toBe('hello');
    });

    it('should truncate to 200 chars max', () => {
      const longTitle = 'a'.repeat(300);
      expect(service.generateSlug(longTitle).length).toBeLessThanOrEqual(200);
    });
  });

  describe('checkSlugAvailability', () => {
    it('should return true when slug not taken', async () => {
      const chain = selectChain([]);
      db.select.mockReturnValue(chain);

      const result = await service.checkSlugAvailability('available-slug');

      expect(result).toBe(true);
    });

    it('should return false when slug taken by another portfolio', async () => {
      const chain = selectChain([mockPortfolio]);
      db.select.mockReturnValue(chain);

      const result = await service.checkSlugAvailability('my-portfolio');

      expect(result).toBe(false);
    });

    it('should return true when slug belongs to excluded portfolio', async () => {
      const chain = selectChain([mockPortfolio]);
      db.select.mockReturnValue(chain);

      const result = await service.checkSlugAvailability('my-portfolio', portfolioId);

      expect(result).toBe(true);
    });
  });
});
