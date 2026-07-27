import { Controller, Get, Param, Query } from '@nestjs/common';
import { ContentCatalogService } from './content-catalog.service';

@Controller('content')
export class ContentCatalogController {
  constructor(private readonly contentCatalogService: ContentCatalogService) {}

  @Get('sources')
  async listSources() {
    return this.contentCatalogService.listSources();
  }

  @Get('items')
  async listItems(@Query('sourceId') sourceId?: string, @Query('limit') limit?: string) {
    return this.contentCatalogService.listItems(sourceId, limit ? parseInt(limit, 10) : 50);
  }

  @Get('search')
  async search(@Query('q') query: string, @Query('limit') limit?: string) {
    return this.contentCatalogService.searchItems(query, limit ? parseInt(limit, 10) : 20);
  }

  @Get('items/:id/tags')
  async getItemTags(@Param('id') id: string) {
    return this.contentCatalogService.getItemTags(id);
  }
}
