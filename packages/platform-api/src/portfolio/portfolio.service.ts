import { Inject, Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { portfolios, portfolioSections, portfolioAssets } from '@aws-debut/data-contracts';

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

  async create(userId: string, data: { title: string; slug: string; description?: string }) {
    const [existing] = await this.db
      .select()
      .from(portfolios)
      .where(eq(portfolios.slug, data.slug))
      .limit(1);

    if (existing) throw new ConflictException('Slug already taken');

    const [portfolio] = await this.db
      .insert(portfolios)
      .values({ userId, ...data })
      .returning();

    return portfolio;
  }

  async publish(id: string, userId: string) {
    const [updated] = await this.db
      .update(portfolios)
      .set({ isPublished: true, updatedAt: new Date() })
      .where(and(eq(portfolios.id, id), eq(portfolios.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Portfolio not found');
    return updated;
  }

  async unpublish(id: string, userId: string) {
    const [updated] = await this.db
      .update(portfolios)
      .set({ isPublished: false, updatedAt: new Date() })
      .where(and(eq(portfolios.id, id), eq(portfolios.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Portfolio not found');
    return updated;
  }

  async addSection(portfolioId: string, type: 'intro' | 'project' | 'experience' | 'skills' | 'contact', order: number, content: Record<string, unknown>) {
    const [section] = await this.db
      .insert(portfolioSections)
      .values({ portfolioId, type, order, content })
      .returning();

    return section;
  }

  async delete(id: string, userId: string) {
    const [portfolio] = await this.db
      .select()
      .from(portfolios)
      .where(and(eq(portfolios.id, id), eq(portfolios.userId, userId)))
      .limit(1);

    if (!portfolio) throw new NotFoundException('Portfolio not found');

    await this.db.delete(portfolioAssets).where(eq(portfolioAssets.portfolioId, id));
    await this.db.delete(portfolioSections).where(eq(portfolioSections.portfolioId, id));
    await this.db.delete(portfolios).where(eq(portfolios.id, id));

    return { deleted: true };
  }
}
