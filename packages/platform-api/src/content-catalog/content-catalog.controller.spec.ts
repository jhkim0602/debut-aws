import { Test, TestingModule } from '@nestjs/testing';
import { ContentCatalogController } from './content-catalog.controller';
import { ContentCatalogService } from './content-catalog.service';

describe('ContentCatalogController', () => {
  let controller: ContentCatalogController;
  let contentCatalogService: Record<string, jest.Mock>;

  const mockSource = { id: 'source-1', name: 'YouTube', type: 'video' };
  const mockItem = { id: 'item-1', sourceId: 'source-1', title: 'Learn TypeScript', url: 'https://example.com' };
  const mockTag = { id: 'tag-1', name: 'typescript', itemId: 'item-1' };

  beforeEach(async () => {
    contentCatalogService = {
      listSources: jest.fn().mockResolvedValue([mockSource]),
      listItems: jest.fn().mockResolvedValue([mockItem]),
      searchItems: jest.fn().mockResolvedValue([mockItem]),
      getItemTags: jest.fn().mockResolvedValue([mockTag]),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ContentCatalogController],
      providers: [
        { provide: ContentCatalogService, useValue: contentCatalogService },
      ],
    }).compile();

    controller = module.get<ContentCatalogController>(ContentCatalogController);
  });

  describe('listSources', () => {
    it('should call listSources and return sources', async () => {
      const result = await controller.listSources();

      expect(result).toEqual([mockSource]);
      expect(contentCatalogService.listSources).toHaveBeenCalled();
    });
  });

  describe('listItems', () => {
    it('should call listItems with no sourceId and default limit of 50', async () => {
      const result = await controller.listItems(undefined, undefined);

      expect(result).toEqual([mockItem]);
      expect(contentCatalogService.listItems).toHaveBeenCalledWith(undefined, 50);
    });

    it('should call listItems with sourceId filter', async () => {
      const result = await controller.listItems('source-1', undefined);

      expect(result).toEqual([mockItem]);
      expect(contentCatalogService.listItems).toHaveBeenCalledWith('source-1', 50);
    });

    it('should parse and use custom limit', async () => {
      const result = await controller.listItems('source-1', '25');

      expect(result).toEqual([mockItem]);
      expect(contentCatalogService.listItems).toHaveBeenCalledWith('source-1', 25);
    });
  });

  describe('search', () => {
    it('should call searchItems with query and default limit of 20', async () => {
      const result = await controller.search('typescript', undefined);

      expect(result).toEqual([mockItem]);
      expect(contentCatalogService.searchItems).toHaveBeenCalledWith('typescript', 20);
    });

    it('should parse and use custom limit', async () => {
      const result = await controller.search('nestjs', '5');

      expect(result).toEqual([mockItem]);
      expect(contentCatalogService.searchItems).toHaveBeenCalledWith('nestjs', 5);
    });
  });

  describe('getItemTags', () => {
    it('should call getItemTags with item id', async () => {
      const result = await controller.getItemTags('item-1');

      expect(result).toEqual([mockTag]);
      expect(contentCatalogService.getItemTags).toHaveBeenCalledWith('item-1');
    });
  });
});
