import { Module } from '@nestjs/common';
import { ContentCatalogService } from './content-catalog.service';
import { ContentCatalogController } from './content-catalog.controller';

@Module({
  controllers: [ContentCatalogController],
  providers: [ContentCatalogService],
  exports: [ContentCatalogService],
})
export class ContentCatalogModule {}
