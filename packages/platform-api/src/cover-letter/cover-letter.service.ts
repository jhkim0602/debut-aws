import { Inject, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { eq, and, desc, asc, SQL } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { coverLetters, coverLetterItems } from '@aws-debut/data-contracts';
import {
  CreateCoverLetterDto,
  UpdateCoverLetterDto,
  AddCoverLetterItemDto,
  UpdateCoverLetterItemDto,
  ListCoverLettersQueryDto,
  GenerateCoverLetterDto,
} from './cover-letter.dto';
import { AiJobService } from '../ai-job/ai-job.service';

@Injectable()
export class CoverLetterService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly aiJobService: AiJobService,
  ) {}

  async listByUser(userId: string, query: ListCoverLettersQueryDto = {}) {
    const { targetPostingId, limit = 20, offset = 0, sortBy = 'createdAt', sortOrder = 'desc' } = query;

    const conditions: SQL[] = [eq(coverLetters.userId, userId)];
    if (targetPostingId) {
      conditions.push(eq(coverLetters.targetPostingId, targetPostingId));
    }

    const orderFn = sortOrder === 'asc' ? asc : desc;
    const orderColumn = sortBy === 'title' ? coverLetters.title
      : sortBy === 'updatedAt' ? coverLetters.updatedAt
      : coverLetters.createdAt;

    const results = await this.db
      .select()
      .from(coverLetters)
      .where(and(...conditions))
      .orderBy(orderFn(orderColumn))
      .limit(limit)
      .offset(offset);

    return results;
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
      .orderBy(asc(coverLetterItems.order));

    return { ...letter, items };
  }

  async create(userId: string, dto: CreateCoverLetterDto) {
    const [letter] = await this.db
      .insert(coverLetters)
      .values({
        userId,
        title: dto.title,
        targetPostingId: dto.targetPostingId,
      })
      .returning();

    return letter;
  }

  async update(id: string, userId: string, dto: UpdateCoverLetterDto) {
    const [existing] = await this.db
      .select()
      .from(coverLetters)
      .where(and(eq(coverLetters.id, id), eq(coverLetters.userId, userId)))
      .limit(1);

    if (!existing) throw new NotFoundException('Cover letter not found');

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.title !== undefined) updateData.title = dto.title;
    if (dto.targetPostingId !== undefined) updateData.targetPostingId = dto.targetPostingId;

    const [updated] = await this.db
      .update(coverLetters)
      .set(updateData)
      .where(eq(coverLetters.id, id))
      .returning();

    return updated;
  }

  async complete(id: string, userId: string) {
    const [existing] = await this.db
      .select()
      .from(coverLetters)
      .where(and(eq(coverLetters.id, id), eq(coverLetters.userId, userId)))
      .limit(1);

    if (!existing) throw new NotFoundException('Cover letter not found');
    if (existing.status === 'completed') {
      throw new BadRequestException('Cover letter is already completed');
    }

    const [updated] = await this.db
      .update(coverLetters)
      .set({ status: 'completed', updatedAt: new Date() })
      .where(eq(coverLetters.id, id))
      .returning();

    return updated;
  }

  async revertToDraft(id: string, userId: string) {
    const [existing] = await this.db
      .select()
      .from(coverLetters)
      .where(and(eq(coverLetters.id, id), eq(coverLetters.userId, userId)))
      .limit(1);

    if (!existing) throw new NotFoundException('Cover letter not found');
    if (existing.status === 'draft') {
      throw new BadRequestException('Cover letter is already a draft');
    }

    const [updated] = await this.db
      .update(coverLetters)
      .set({ status: 'draft', updatedAt: new Date() })
      .where(eq(coverLetters.id, id))
      .returning();

    return updated;
  }

  async duplicate(id: string, userId: string) {
    const source = await this.findById(id, userId);

    const [newLetter] = await this.db
      .insert(coverLetters)
      .values({
        userId,
        title: `${source.title} (copy)`,
        targetPostingId: source.targetPostingId,
      })
      .returning();

    if (source.items.length > 0) {
      const itemValues = source.items.map((item: { question: string; answer: string; sourceResumeId: string | null; tag: string | null; order: number }) => ({
        letterId: newLetter.id,
        question: item.question,
        answer: item.answer,
        sourceResumeId: item.sourceResumeId,
        tag: item.tag,
        order: item.order,
      }));
      await this.db
        .insert(coverLetterItems)
        .values(itemValues);
    }

    return this.findById(newLetter.id, userId);
  }

  async addItem(letterId: string, userId: string, dto: AddCoverLetterItemDto) {
    const [letter] = await this.db
      .select()
      .from(coverLetters)
      .where(and(eq(coverLetters.id, letterId), eq(coverLetters.userId, userId)))
      .limit(1);

    if (!letter) throw new NotFoundException('Cover letter not found');

    const [item] = await this.db
      .insert(coverLetterItems)
      .values({
        letterId,
        question: dto.question,
        answer: dto.answer,
        order: dto.order,
        tag: dto.tag,
        sourceResumeId: dto.sourceResumeId,
      })
      .returning();

    await this.db
      .update(coverLetters)
      .set({ updatedAt: new Date() })
      .where(eq(coverLetters.id, letterId));

    return item;
  }

  async updateItem(itemId: string, letterId: string, userId: string, dto: UpdateCoverLetterItemDto) {
    const [letter] = await this.db
      .select()
      .from(coverLetters)
      .where(and(eq(coverLetters.id, letterId), eq(coverLetters.userId, userId)))
      .limit(1);

    if (!letter) throw new NotFoundException('Cover letter not found');

    const [existing] = await this.db
      .select()
      .from(coverLetterItems)
      .where(and(eq(coverLetterItems.id, itemId), eq(coverLetterItems.letterId, letterId)))
      .limit(1);

    if (!existing) throw new NotFoundException('Cover letter item not found');

    const updateData: Record<string, unknown> = {};
    if (dto.answer !== undefined) updateData.answer = dto.answer;
    if (dto.question !== undefined) updateData.question = dto.question;
    if (dto.tag !== undefined) updateData.tag = dto.tag;
    if (dto.order !== undefined) updateData.order = dto.order;

    const [updated] = await this.db
      .update(coverLetterItems)
      .set(updateData)
      .where(eq(coverLetterItems.id, itemId))
      .returning();

    await this.db
      .update(coverLetters)
      .set({ updatedAt: new Date() })
      .where(eq(coverLetters.id, letterId));

    return updated;
  }

  async deleteItem(itemId: string, letterId: string, userId: string) {
    const [letter] = await this.db
      .select()
      .from(coverLetters)
      .where(and(eq(coverLetters.id, letterId), eq(coverLetters.userId, userId)))
      .limit(1);

    if (!letter) throw new NotFoundException('Cover letter not found');

    const [item] = await this.db
      .select()
      .from(coverLetterItems)
      .where(and(eq(coverLetterItems.id, itemId), eq(coverLetterItems.letterId, letterId)))
      .limit(1);

    if (!item) throw new NotFoundException('Cover letter item not found');

    await this.db.delete(coverLetterItems).where(eq(coverLetterItems.id, itemId));

    await this.db
      .update(coverLetters)
      .set({ updatedAt: new Date() })
      .where(eq(coverLetters.id, letterId));

    return { deleted: true };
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

  async requestGeneration(userId: string, dto: GenerateCoverLetterDto) {
    const job = await this.aiJobService.create({
      userId,
      type: 'cover_letter_generate',
      input: {
        targetPostingId: dto.targetPostingId,
        sourceResumeId: dto.sourceResumeId,
        tone: dto.tone ?? 'formal',
        lengthPreference: dto.lengthPreference ?? 'medium',
        additionalInstructions: dto.additionalInstructions,
      },
    });

    return job;
  }
}
