import { Inject, Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { eq, and, desc, asc, sql } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { resumeDocuments, resumeSections, aiJobs } from '@aws-debut/data-contracts';
import { CreateResumeDto } from './dto/create-resume.dto';
import { UpdateResumeDto } from './dto/update-resume.dto';
import { CreateSectionDto } from './dto/create-section.dto';
import { UpdateSectionDto } from './dto/update-section.dto';
import { ListResumesQueryDto } from './dto/list-resumes-query.dto';

@Injectable()
export class ResumeService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listByUser(userId: string, query: ListResumesQueryDto = {}) {
    const { limit = 20, offset = 0, sortBy = 'updated_at', sortOrder = 'desc', status } = query;

    let conditions = eq(resumeDocuments.userId, userId);
    if (status === 'active') {
      conditions = and(conditions, eq(resumeDocuments.isActive, true))!;
    } else if (status === 'inactive') {
      conditions = and(conditions, eq(resumeDocuments.isActive, false))!;
    }

    const orderColumn = sortBy === 'title'
      ? resumeDocuments.title
      : sortBy === 'created_at'
        ? resumeDocuments.createdAt
        : resumeDocuments.updatedAt;

    const orderFn = sortOrder === 'asc' ? asc : desc;

    const items = await this.db
      .select()
      .from(resumeDocuments)
      .where(conditions)
      .orderBy(orderFn(orderColumn))
      .limit(limit)
      .offset(offset);

    const [countResult] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(resumeDocuments)
      .where(conditions);

    return {
      items,
      total: Number(countResult.count),
      limit,
      offset,
    };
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
      .orderBy(asc(resumeSections.order));

    return { ...doc, sections };
  }

  async create(userId: string, dto: CreateResumeDto) {
    const sourceMetadata: Record<string, unknown> = {};
    if (dto.templateId) {
      sourceMetadata.templateId = dto.templateId;
    }

    const [doc] = await this.db
      .insert(resumeDocuments)
      .values({
        userId,
        title: dto.title,
        targetPostingId: dto.targetPostingId,
        sourceMetadata: Object.keys(sourceMetadata).length > 0 ? sourceMetadata : undefined,
      })
      .returning();

    return doc;
  }

  async update(id: string, userId: string, dto: UpdateResumeDto) {
    const [existing] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, id), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!existing) throw new NotFoundException('Resume not found');

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.title !== undefined) updateData.title = dto.title;
    if (dto.targetPostingId !== undefined) updateData.targetPostingId = dto.targetPostingId;
    if (dto.sourceMetadata !== undefined) updateData.sourceMetadata = dto.sourceMetadata;
    if (dto.templateId !== undefined) {
      updateData.sourceMetadata = { ...(existing.sourceMetadata || {}), templateId: dto.templateId };
    }

    const [updated] = await this.db
      .update(resumeDocuments)
      .set(updateData)
      .where(and(eq(resumeDocuments.id, id), eq(resumeDocuments.userId, userId)))
      .returning();

    return updated;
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

  // --- Version Management ---

  async createVersion(id: string, userId: string, title?: string) {
    const existing = await this.findById(id, userId);

    const versionTitle = title || `${existing.title} (copy)`;
    const [newDoc] = await this.db
      .insert(resumeDocuments)
      .values({
        userId,
        title: versionTitle,
        targetPostingId: existing.targetPostingId,
        sourceMetadata: {
          ...(existing.sourceMetadata || {}),
          versionedFrom: id,
          versionedAt: new Date().toISOString(),
        },
      })
      .returning();

    // Copy sections to new document
    if (existing.sections.length > 0) {
      const sectionValues = existing.sections.map((section) => ({
        documentId: newDoc.id,
        type: section.type as 'summary' | 'experience' | 'education' | 'skills' | 'certifications' | 'custom',
        order: section.order,
        content: section.content,
      }));

      await this.db.insert(resumeSections).values(sectionValues);
    }

    return newDoc;
  }

  async listVersions(id: string, userId: string) {
    // Verify user owns the source document
    const [doc] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, id), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!doc) throw new NotFoundException('Resume not found');

    // Find all documents versioned from this one
    const versions = await this.db
      .select()
      .from(resumeDocuments)
      .where(eq(resumeDocuments.userId, userId))
      .orderBy(desc(resumeDocuments.createdAt));

    // Filter to those that are versions of the given document
    return versions.filter(
      (v) =>
        v.id === id ||
        (v.sourceMetadata as Record<string, unknown>)?.versionedFrom === id,
    );
  }

  async revertToVersion(id: string, versionId: string, userId: string) {
    // Verify ownership of both documents
    const [target] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, id), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!target) throw new NotFoundException('Resume not found');

    const version = await this.findById(versionId, userId);

    // Delete current sections
    await this.db.delete(resumeSections).where(eq(resumeSections.documentId, id));

    // Copy sections from version
    if (version.sections.length > 0) {
      const sectionValues = version.sections.map((section) => ({
        documentId: id,
        type: section.type as 'summary' | 'experience' | 'education' | 'skills' | 'certifications' | 'custom',
        order: section.order,
        content: section.content,
      }));

      await this.db.insert(resumeSections).values(sectionValues);
    }

    // Update metadata
    const [updated] = await this.db
      .update(resumeDocuments)
      .set({
        updatedAt: new Date(),
        sourceMetadata: {
          ...(target.sourceMetadata || {}),
          revertedFrom: versionId,
          revertedAt: new Date().toISOString(),
        },
      })
      .where(eq(resumeDocuments.id, id))
      .returning();

    return updated;
  }

  // --- Section CRUD ---

  async addSection(documentId: string, userId: string, dto: CreateSectionDto) {
    // Verify ownership
    const [doc] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, documentId), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!doc) throw new NotFoundException('Resume not found');

    const [section] = await this.db
      .insert(resumeSections)
      .values({
        documentId,
        type: dto.type,
        order: dto.order,
        content: dto.content,
      })
      .returning();

    // Update document timestamp
    await this.db
      .update(resumeDocuments)
      .set({ updatedAt: new Date() })
      .where(eq(resumeDocuments.id, documentId));

    return section;
  }

  async updateSection(documentId: string, sectionId: string, userId: string, dto: UpdateSectionDto) {
    // Verify ownership
    const [doc] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, documentId), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!doc) throw new NotFoundException('Resume not found');

    // Verify section belongs to document
    const [existingSection] = await this.db
      .select()
      .from(resumeSections)
      .where(and(eq(resumeSections.id, sectionId), eq(resumeSections.documentId, documentId)))
      .limit(1);

    if (!existingSection) throw new NotFoundException('Section not found');

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (dto.content !== undefined) updateData.content = dto.content;
    if (dto.order !== undefined) updateData.order = dto.order;

    const [updated] = await this.db
      .update(resumeSections)
      .set(updateData)
      .where(eq(resumeSections.id, sectionId))
      .returning();

    // Update document timestamp
    await this.db
      .update(resumeDocuments)
      .set({ updatedAt: new Date() })
      .where(eq(resumeDocuments.id, documentId));

    return updated;
  }

  async removeSection(documentId: string, sectionId: string, userId: string) {
    // Verify ownership
    const [doc] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, documentId), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!doc) throw new NotFoundException('Resume not found');

    // Verify section belongs to document
    const [existingSection] = await this.db
      .select()
      .from(resumeSections)
      .where(and(eq(resumeSections.id, sectionId), eq(resumeSections.documentId, documentId)))
      .limit(1);

    if (!existingSection) throw new NotFoundException('Section not found');

    await this.db.delete(resumeSections).where(eq(resumeSections.id, sectionId));

    // Update document timestamp
    await this.db
      .update(resumeDocuments)
      .set({ updatedAt: new Date() })
      .where(eq(resumeDocuments.id, documentId));

    return { deleted: true };
  }

  // --- Export ---

  async triggerExport(id: string, userId: string, templateId?: string, format?: string) {
    // Verify ownership
    const [doc] = await this.db
      .select()
      .from(resumeDocuments)
      .where(and(eq(resumeDocuments.id, id), eq(resumeDocuments.userId, userId)))
      .limit(1);

    if (!doc) throw new NotFoundException('Resume not found');

    // Create ai_job entry for PDF generation
    const [job] = await this.db
      .insert(aiJobs)
      .values({
        userId,
        type: 'resume_tailor',
        input: {
          resumeId: id,
          templateId: templateId || (doc.sourceMetadata as Record<string, unknown>)?.templateId || 'default',
          format: format || 'pdf',
          action: 'export',
        },
      })
      .returning();

    return {
      jobId: job.id,
      status: job.status,
      resumeId: id,
    };
  }
}
