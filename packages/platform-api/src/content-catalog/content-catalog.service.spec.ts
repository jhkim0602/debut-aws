import { Test, TestingModule } from '@nestjs/testing';
import { ContentCatalogService } from './content-catalog.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('ContentCatalogService', () => {
  let service: ContentCatalogService;
  let db: Record<string, jest.Mock>;

  const mockSource = {
    id: 'source-uuid-1',
    name: 'Tech Blog',
    url: 'https://techblog.example.com',
    isActive: true,
  };

  const mockItem = {
    id: 'item-uuid-1',
    sourceId: 'source-uuid-1',
    title: 'Learning TypeScript',
    url: 'https://techblog.example.com/ts',
    scrapedAt: new Date('2026-01-01'),
  };

  const mockTag = {
    id: 'tag-uuid-1',
    itemId: 'item-uuid-1',
    tag: 'typescript',
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContentCatalogService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<ContentCatalogService>(ContentCatalogService);
  });

  describe('listSources', () => {
    it('should return active sources ordered by name', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockSource]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listSources();

      expect(result).toEqual([mockSource]);
      expect(db.select).toHaveBeenCalled();
    });

    it('should return empty array when no active sources', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listSources();

      expect(result).toEqual([]);
    });
  });

  describe('listItems', () => {
    it('should return items without sourceId filter', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockItem]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listItems();

      expect(result).toEqual([mockItem]);
    });

    it('should filter items by sourceId when provided', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockItem]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listItems('source-uuid-1');

      expect(result).toEqual([mockItem]);
      expect(selectChain.where).toHaveBeenCalled();
    });

    it('should use default limit of 50', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await service.listItems();

      expect(selectChain.limit).toHaveBeenCalledWith(50);
    });

    it('should respect custom limit', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await service.listItems(undefined, 10);

      expect(selectChain.limit).toHaveBeenCalledWith(10);
    });
  });

  describe('searchItems', () => {
    it('should return items matching search query', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockItem]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.searchItems('TypeScript');

      expect(result).toEqual([mockItem]);
    });

    it('should return empty array when no items match', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.searchItems('nonexistent-term');

      expect(result).toEqual([]);
    });

    it('should use default limit of 20', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await service.searchItems('query');

      expect(selectChain.limit).toHaveBeenCalledWith(20);
    });

    it('should respect custom limit', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await service.searchItems('query', 5);

      expect(selectChain.limit).toHaveBeenCalledWith(5);
    });
  });

  describe('getItemTags', () => {
    it('should return tags for an item', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockTag, { ...mockTag, id: 'tag-uuid-2', tag: 'web' }]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.getItemTags('item-uuid-1');

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual(mockTag);
    });

    it('should return empty array when item has no tags', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.getItemTags('item-uuid-1');

      expect(result).toEqual([]);
    });
  });
});
