import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { coverLetters, coverLetterItems } from '@aws-debut/data-contracts';

@Injectable()
export class CoverLetterService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listByUser(userId: string) {
    return this.db
      .select()
      .from(coverLetters)
      .where(eq(coverLetters.userId, userId))
      .orderBy(desc(coverLetters.createdAt));
  }

  async findById(id: string, userId: string) {
    const [letter] = await this.db
      .select()
      .from(coverLetters)
      .where(and(eq(coverLetters.id, id), eq(coverLetters.userId, userId)))
      .limit(1);

    if (!letter) throw new NotFoundException('Cover letter not found');

    const items = await this.db
      .select()
      .from(coverLetterItems)
      .where(eq(coverLetterItems.letterId, id))
      .orderBy(coverLetterItems.order);

    return { ...letter, items };
  }

  async create(userId: string, title: string, targetPostingId?: string) {
    const [letter] = await this.db
      .insert(coverLetters)
      .values({ userId, title, targetPostingId })
      .returning();

    return letter;
  }

  async addItem(letterId: string, question: string, answer: string, order: number, tag?: string) {
    const [item] = await this.db
      .insert(coverLetterItems)
      .values({ letterId, question, answer, order, tag })
      .returning();

    return item;
  }

  async updateItem(itemId: string, answer: string) {
    const [updated] = await this.db
      .update(coverLetterItems)
      .set({ answer })
      .where(eq(coverLetterItems.id, itemId))
      .returning();

    return updated;
  }

  async complete(id: string, userId: string) {
    const [updated] = await this.db
      .update(coverLetters)
      .set({ status: 'completed', updatedAt: new Date() })
      .where(and(eq(coverLetters.id, id), eq(coverLetters.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Cover letter not found');
    return updated;
  }

  async delete(id: string, userId: string) {
    const [letter] = await this.db
      .select()
      .from(coverLetters)
      .where(and(eq(coverLetters.id, id), eq(coverLetters.userId, userId)))
      .limit(1);

    if (!letter) throw new NotFoundException('Cover letter not found');

    await this.db.delete(coverLetterItems).where(eq(coverLetterItems.letterId, id));
    await this.db.delete(coverLetters).where(eq(coverLetters.id, id));

    return { deleted: true };
  }
}
