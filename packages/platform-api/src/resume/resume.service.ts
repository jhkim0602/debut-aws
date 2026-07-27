import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { resumeDocuments, resumeSections } from '@aws-debut/data-contracts';

@Injectable()
export class ResumeService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listByUser(userId: string) {
    return this.db
      .select()
      .from(resumeDocuments)
      .where(eq(resumeDocuments.userId, userId))
      .orderBy(desc(resumeDocuments.createdAt));
  }

  async findById(id: string, userId: string) {
    const [doc] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, id), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!doc) throw new NotFoundException('Resume not found');

    const sections = await this.db
      .select()
      .from(resumeSections)
      .where(eq(resumeSections.documentId, id))
      .orderBy(resumeSections.order);

    return { ...doc, sections };
  }

  async create(userId: string, title: string) {
    const [doc] = await this.db
      .insert(resumeDocuments)
      .values({ userId, title })
      .returning();

    return doc;
  }

  async setActive(id: string, userId: string) {
    await this.db
      .update(resumeDocuments)
      .set({ isActive: false })
      .where(eq(resumeDocuments.userId, userId));

    const [updated] = await this.db
      .update(resumeDocuments)
      .set({ isActive: true, updatedAt: new Date() })
      .where(and(eq(resumeDocuments.id, id), eq(resumeDocuments.userId, userId)))
      .returning();

    if (!updated) throw new NotFoundException('Resume not found');
    return updated;
  }

  async updateSection(sectionId: string, content: Record<string, unknown>) {
    const [updated] = await this.db
      .update(resumeSections)
      .set({ content, updatedAt: new Date() })
      .where(eq(resumeSections.id, sectionId))
      .returning();

    return updated;
  }

  async addSection(documentId: string, type: 'summary' | 'experience' | 'education' | 'skills' | 'certifications' | 'custom', order: number, content: Record<string, unknown>) {
    const [section] = await this.db
      .insert(resumeSections)
      .values({ documentId, type, order, content })
      .returning();

    return section;
  }

  async delete(id: string, userId: string) {
    const [doc] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, id), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!doc) throw new NotFoundException('Resume not found');

    await this.db.delete(resumeSections).where(eq(resumeSections.documentId, id));
    await this.db.delete(resumeDocuments).where(eq(resumeDocuments.id, id));

    return { deleted: true };
  }
}
