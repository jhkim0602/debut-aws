import {
  Inject,
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { portfolios, portfolioSections, portfolioAssets } from '@aws-debut/data-contracts';
import {
  CreatePortfolioDto,
  UpdatePortfolioDto,
  CreateShowcaseItemDto,
  UpdateShowcaseItemDto,
  PortfolioVisibility,
} from './portfolio.dto';

@Injectable()
export class PortfolioService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listByUser(userId: string) {
    return this.db
      .select()
      .from(portfolios)
      .where(eq(portfolios.userId, userId))
      .orderBy(desc(portfolios.createdAt));
  }

  async findById(id: string, userId: string) {
    const [portfolio] = await this.db
      .select()
      .from(portfolios)
      .where(and(eq(portfolios.id, id), eq(portfolios.userId, userId)))
      .limit(1);

    if (!portfolio) throw new NotFoundException('Portfolio not found');

    const sections = await this.db
      .select()
      .from(portfolioSections)
      .where(eq(portfolioSections.portfolioId, id))
      .orderBy(portfolioSections.order);

    const assets = await this.db
      .select()
      .from(portfolioAssets)
      .where(eq(portfolioAssets.portfolioId, id));

    return { ...portfolio, sections, assets };
  }

  async findBySlug(slug: string) {
    const [portfolio] = await this.db
      .select()
      .from(portfolios)
      .where(and(eq(portfolios.slug, slug), eq(portfolios.isPublished, true)))
      .limit(1);

    if (!portfolio) throw new NotFoundException('Portfolio not found');

    const sections = await this.db
      .select()
      .from(portfolioSections)
      .where(eq(portfolioSections.portfolioId, portfolio.id))
      .orderBy(portfolioSections.order);

    return { ...portfolio, sections };
  }

  async create(userId: string, dto: CreatePortfolioDto) {
    const slug = dto.slug || this.generateSlug(dto.title);
    await this.ensureSlugAvailable(slug);

    const visibility = dto.visibility || PortfolioVisibility.PRIVATE;
    const isPublished = visibility === PortfolioVisibility.PUBLIC;

    const [portfolio] = await this.db
      .insert(portfolios)
      .values({
        userId,
        title: dto.title,
        slug,
        description: dto.description || null,
        isPublished,
        theme: { visibility },
      })
      .returning();

    return portfolio;
  }

  async update(id: string, userId: string, dto: UpdatePortfolioDto) {
    await this.assertOwnership(id, userId);

    if (dto.slug) {
      await this.ensureSlugAvailable(dto.slug, id);
    }

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.title !== undefined) updateData.title = dto.title;
    if (dto.slug !== undefined) updateData.slug = dto.slug;
    if (dto.description !== undefined) updateData.description = dto.description;
    if (dto.visibility !== undefined) {
      updateData.isPublished = dto.visibility === PortfolioVisibility.PUBLIC;
      updateData.theme = { visibility: dto.visibility };
    }

    const [updated] = await this.db
      .update(portfolios)
      .set(updateData)
      .where(and(eq(portfolios.id, id), eq(portfolios.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Portfolio not found');
    return updated;
  }

  async publish(id: string, userId: string) {
    const [updated] = await this.db
      .update(portfolios)
      .set({
        isPublished: true,
        theme: { visibility: PortfolioVisibility.PUBLIC },
        updatedAt: new Date(),
      })
      .where(and(eq(portfolios.id, id), eq(portfolios.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Portfolio not found');
    return updated;
  }

  async unpublish(id: string, userId: string) {
    const [updated] = await this.db
      .update(portfolios)
      .set({
        isPublished: false,
        theme: { visibility: PortfolioVisibility.PRIVATE },
        updatedAt: new Date(),
      })
      .where(and(eq(portfolios.id, id), eq(portfolios.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Portfolio not found');
    return updated;
  }

  async delete(id: string, userId: string) {
    await this.assertOwnership(id, userId);

    await this.db.delete(portfolioAssets).where(eq(portfolioAssets.portfolioId, id));
    await this.db.delete(portfolioSections).where(eq(portfolioSections.portfolioId, id));
    await this.db.delete(portfolios).where(eq(portfolios.id, id));

    return { deleted: true };
  }

  // --- Showcase Items (stored as portfolio sections of type 'project') ---

  async addShowcaseItem(portfolioId: string, userId: string, dto: CreateShowcaseItemDto) {
    await this.assertOwnership(portfolioId, userId);

    const existingSections = await this.db
      .select()
      .from(portfolioSections)
      .where(eq(portfolioSections.portfolioId, portfolioId));

    const maxOrder = existingSections.reduce(
      (max, s) => Math.max(max, s.order),
      -1,
    );

    const content: Record<string, unknown> = {
      title: dto.title,
      description: dto.description || null,
      imageUrl: dto.imageUrl || null,
      techStack: dto.techStack || [],
      links: dto.links || [],
    };

    const [section] = await this.db
      .insert(portfolioSections)
      .values({
        portfolioId,
        type: 'project',
        order: maxOrder + 1,
        content,
      })
      .returning();

    return section;
  }

  async updateShowcaseItem(
    portfolioId: string,
    itemId: string,
    userId: string,
    dto: UpdateShowcaseItemDto,
  ) {
    await this.assertOwnership(portfolioId, userId);

    const [existing] = await this.db
      .select()
      .from(portfolioSections)
      .where(
        and(
          eq(portfolioSections.id, itemId),
          eq(portfolioSections.portfolioId, portfolioId),
        ),
      )
      .limit(1);

    if (!existing) throw new NotFoundException('Showcase item not found');

    const content = { ...(existing.content as Record<string, unknown>) };
    if (dto.title !== undefined) content.title = dto.title;
    if (dto.description !== undefined) content.description = dto.description;
    if (dto.imageUrl !== undefined) content.imageUrl = dto.imageUrl;
    if (dto.techStack !== undefined) content.techStack = dto.techStack;
    if (dto.links !== undefined) content.links = dto.links;

    const [updated] = await this.db
      .update(portfolioSections)
      .set({ content })
      .where(eq(portfolioSections.id, itemId))
      .returning();

    return updated;
  }

  async deleteShowcaseItem(portfolioId: string, itemId: string, userId: string) {
    await this.assertOwnership(portfolioId, userId);

    const [existing] = await this.db
      .select()
      .from(portfolioSections)
      .where(
        and(
          eq(portfolioSections.id, itemId),
          eq(portfolioSections.portfolioId, portfolioId),
        ),
      )
      .limit(1);

    if (!existing) throw new NotFoundException('Showcase item not found');

    await this.db.delete(portfolioSections).where(eq(portfolioSections.id, itemId));

    return { deleted: true };
  }

  async reorderShowcaseItems(portfolioId: string, userId: string, itemIds: string[]) {
    await this.assertOwnership(portfolioId, userId);

    const sections = await this.db
      .select()
      .from(portfolioSections)
      .where(eq(portfolioSections.portfolioId, portfolioId));

    const sectionMap = new Map(sections.map((s) => [s.id, s]));

    for (const id of itemIds) {
      if (!sectionMap.has(id)) {
        throw new NotFoundException(`Showcase item ${id} not found in this portfolio`);
      }
    }

    for (let i = 0; i < itemIds.length; i++) {
      await this.db
        .update(portfolioSections)
        .set({ order: i })
        .where(eq(portfolioSections.id, itemIds[i]));
    }

    return this.db
      .select()
      .from(portfolioSections)
      .where(eq(portfolioSections.portfolioId, portfolioId))
      .orderBy(portfolioSections.order);
  }

  async getShowcaseItems(portfolioId: string, userId: string) {
    await this.assertOwnership(portfolioId, userId);

    return this.db
      .select()
      .from(portfolioSections)
      .where(eq(portfolioSections.portfolioId, portfolioId))
      .orderBy(portfolioSections.order);
  }

  // --- Slug helpers ---

  generateSlug(title: string): string {
    return title
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 200);
  }

  async checkSlugAvailability(slug: string, excludeId?: string): Promise<boolean> {
    const query = this.db
      .select()
      .from(portfolios)
      .where(eq(portfolios.slug, slug))
      .limit(1);

    const [existing] = await query;

    if (!existing) return true;
    if (excludeId && existing.id === excludeId) return true;
    return false;
  }

  // --- Private helpers ---

  private async ensureSlugAvailable(slug: string, excludeId?: string) {
    const available = await this.checkSlugAvailability(slug, excludeId);
    if (!available) {
      throw new ConflictException('Slug already taken');
    }
  }

  private async assertOwnership(portfolioId: string, userId: string) {
    const [portfolio] = await this.db
      .select()
      .from(portfolios)
      .where(and(eq(portfolios.id, portfolioId), eq(portfolios.userId, userId)))
      .limit(1);

    if (!portfolio) throw new NotFoundException('Portfolio not found');
    return portfolio;
  }
}
