import { Inject, Injectable } from '@nestjs/common';
import { eq, desc, ilike } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { contentSources, contentItems, contentTags } from '@aws-debut/data-contracts';

@Injectable()
export class ContentCatalogService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listSources() {
    return this.db
      .select()
      .from(contentSources)
      .where(eq(contentSources.isActive, true))
      .orderBy(contentSources.name);
  }

  async listItems(sourceId?: string, limit = 50) {
    const query = this.db
      .select()
      .from(contentItems)
      .orderBy(desc(contentItems.scrapedAt))
      .limit(limit);

    if (sourceId) {
      return query.where(eq(contentItems.sourceId, sourceId));
    }

    return query;
  }

  async searchItems(query: string, limit = 20) {
    return this.db
      .select()
      .from(contentItems)
      .where(ilike(contentItems.title, `%${query}%`))
      .orderBy(desc(contentItems.scrapedAt))
      .limit(limit);
  }

  async getItemTags(itemId: string) {
    return this.db
      .select()
      .from(contentTags)
      .where(eq(contentTags.itemId, itemId));
  }
}
