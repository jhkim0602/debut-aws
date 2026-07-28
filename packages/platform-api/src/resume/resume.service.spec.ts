import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { ResumeService } from './resume.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('ResumeService', () => {
  let service: ResumeService;
  let db: Record<string, jest.Mock>;

  const mockUserId = 'user-uuid-1';

  const mockResume = {
    id: 'resume-uuid-1',
    userId: mockUserId,
    title: 'My Resume',
    isActive: false,
    targetPostingId: null,
    sourceMetadata: null,
    createdAt: new Date('2024-01-01'),
    updatedAt: null,
  };

  const mockSection = {
    id: 'section-uuid-1',
    documentId: 'resume-uuid-1',
    type: 'experience',
    order: 0,
    content: { company: 'Acme', role: 'Engineer' },
    createdAt: new Date('2024-01-01'),
    updatedAt: null,
  };

  function createSelectChain(result: unknown[]) {
    return {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnValue({
        offset: jest.fn().mockResolvedValue(result),
      }),
    };
  }

  function createSelectWithLimit(result: unknown[]) {
    return {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue(result),
    };
  }

  function createInsertChain(result: unknown[]) {
    return {
      values: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue(result),
    };
  }

  function createUpdateChain(result: unknown[]) {
    return {
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue(result),
    };
  }

  function createDeleteChain() {
    return {
      where: jest.fn().mockResolvedValue(undefined),
    };
  }

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ResumeService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<ResumeService>(ResumeService);
  });

  describe('listByUser', () => {
    it('should return paginated resumes with default params', async () => {
      const listChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        offset: jest.fn().mockResolvedValue([mockResume]),
      };
      const countChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([{ count: 1 }]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(listChain)
        .mockReturnValueOnce(countChain);

      const result = await service.listByUser(mockUserId);

      expect(result.items).toEqual([mockResume]);
      expect(result.total).toBe(1);
      expect(result.limit).toBe(20);
      expect(result.offset).toBe(0);
    });

    it('should apply custom pagination params', async () => {
      const listChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        offset: jest.fn().mockResolvedValue([]),
      };
      const countChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([{ count: 0 }]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(listChain)
        .mockReturnValueOnce(countChain);

      const result = await service.listByUser(mockUserId, { limit: 5, offset: 10 });

      expect(result.limit).toBe(5);
      expect(result.offset).toBe(10);
      expect(listChain.limit).toHaveBeenCalledWith(5);
      expect(listChain.offset).toHaveBeenCalledWith(10);
    });

    it('should filter by active status', async () => {
      const listChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        offset: jest.fn().mockResolvedValue([mockResume]),
      };
      const countChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([{ count: 1 }]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(listChain)
        .mockReturnValueOnce(countChain);

      const result = await service.listByUser(mockUserId, { status: 'active' });

      expect(result.items).toHaveLength(1);
      expect(listChain.where).toHaveBeenCalled();
    });

    it('should sort by title ascending', async () => {
      const listChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        offset: jest.fn().mockResolvedValue([]),
      };
      const countChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([{ count: 0 }]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(listChain)
        .mockReturnValueOnce(countChain);

      await service.listByUser(mockUserId, { sortBy: 'title', sortOrder: 'asc' });

      expect(listChain.orderBy).toHaveBeenCalled();
    });
  });

  describe('findById', () => {
    it('should return resume with sections', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      const sectionChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockSection]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(docChain)
        .mockReturnValueOnce(sectionChain);

      const result = await service.findById('resume-uuid-1', mockUserId);

      expect(result).toEqual({ ...mockResume, sections: [mockSection] });
    });

    it('should throw NotFoundException when resume not found', async () => {
      const docChain = createSelectWithLimit([]);

      db.select = jest.fn().mockReturnValue(docChain);

      await expect(service.findById('nonexistent', mockUserId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('create', () => {
    it('should create a resume with basic fields', async () => {
      const insertChain = createInsertChain([mockResume]);
      db.insert = jest.fn().mockReturnValue(insertChain);

      const result = await service.create(mockUserId, { title: 'My Resume' });

      expect(result).toEqual(mockResume);
      expect(db.insert).toHaveBeenCalled();
    });

    it('should create a resume with templateId in sourceMetadata', async () => {
      const resumeWithMeta = { ...mockResume, sourceMetadata: { templateId: 'tmpl-1' } };
      const insertChain = createInsertChain([resumeWithMeta]);
      db.insert = jest.fn().mockReturnValue(insertChain);

      const result = await service.create(mockUserId, { title: 'My Resume', templateId: 'tmpl-1' });

      expect(result.sourceMetadata).toEqual({ templateId: 'tmpl-1' });
    });

    it('should create a resume with targetPostingId', async () => {
      const resumeWithPosting = { ...mockResume, targetPostingId: 'posting-1' };
      const insertChain = createInsertChain([resumeWithPosting]);
      db.insert = jest.fn().mockReturnValue(insertChain);

      const result = await service.create(mockUserId, { title: 'My Resume', targetPostingId: 'posting-1' });

      expect(result.targetPostingId).toBe('posting-1');
    });
  });

  describe('update', () => {
    it('should update resume title', async () => {
      const selectChain = createSelectWithLimit([mockResume]);
      const updated = { ...mockResume, title: 'Updated Title' };
      const updateChain = createUpdateChain([updated]);

      db.select = jest.fn().mockReturnValue(selectChain);
      db.update = jest.fn().mockReturnValue(updateChain);

      const result = await service.update('resume-uuid-1', mockUserId, { title: 'Updated Title' });

      expect(result.title).toBe('Updated Title');
    });

    it('should throw NotFoundException when resume not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(selectChain);

      await expect(service.update('nonexistent', mockUserId, { title: 'X' })).rejects.toThrow(NotFoundException);
    });

    it('should merge templateId into sourceMetadata', async () => {
      const existingWithMeta = { ...mockResume, sourceMetadata: { existingKey: 'val' } };
      const selectChain = createSelectWithLimit([existingWithMeta]);
      const updated = { ...existingWithMeta, sourceMetadata: { existingKey: 'val', templateId: 'new-tmpl' } };
      const updateChain = createUpdateChain([updated]);

      db.select = jest.fn().mockReturnValue(selectChain);
      db.update = jest.fn().mockReturnValue(updateChain);

      const result = await service.update('resume-uuid-1', mockUserId, { templateId: 'new-tmpl' });

      expect(result.sourceMetadata).toEqual({ existingKey: 'val', templateId: 'new-tmpl' });
    });
  });

  describe('setActive', () => {
    it('should deactivate all and activate specified resume', async () => {
      const deactivateChain = createUpdateChain([]);
      const activateChain = createUpdateChain([{ ...mockResume, isActive: true }]);

      db.update = jest.fn()
        .mockReturnValueOnce(deactivateChain)
        .mockReturnValueOnce(activateChain);

      const result = await service.setActive('resume-uuid-1', mockUserId);

      expect(result.isActive).toBe(true);
      expect(db.update).toHaveBeenCalledTimes(2);
    });

    it('should throw NotFoundException when resume not found', async () => {
      const deactivateChain = createUpdateChain([]);
      const activateChain = createUpdateChain([]);

      db.update = jest.fn()
        .mockReturnValueOnce(deactivateChain)
        .mockReturnValueOnce(activateChain);

      await expect(service.setActive('nonexistent', mockUserId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('delete', () => {
    it('should delete resume and its sections', async () => {
      const selectChain = createSelectWithLimit([mockResume]);
      const deleteChain = createDeleteChain();

      db.select = jest.fn().mockReturnValue(selectChain);
      db.delete = jest.fn().mockReturnValue(deleteChain);

      const result = await service.delete('resume-uuid-1', mockUserId);

      expect(result).toEqual({ deleted: true });
      expect(db.delete).toHaveBeenCalledTimes(2);
    });

    it('should throw NotFoundException when resume not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(selectChain);

      await expect(service.delete('nonexistent', mockUserId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('createVersion', () => {
    it('should create a copy of the resume with sections', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      const sectionChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockSection]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(docChain)
        .mockReturnValueOnce(sectionChain);

      const newDoc = { ...mockResume, id: 'resume-uuid-2', title: 'My Resume (copy)' };
      const insertDocChain = createInsertChain([newDoc]);
      const insertSectionsChain = createInsertChain([mockSection]);

      db.insert = jest.fn()
        .mockReturnValueOnce(insertDocChain)
        .mockReturnValueOnce(insertSectionsChain);

      const result = await service.createVersion('resume-uuid-1', mockUserId);

      expect(result.id).toBe('resume-uuid-2');
      expect(db.insert).toHaveBeenCalledTimes(2);
    });

    it('should use custom title when provided', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      const sectionChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(docChain)
        .mockReturnValueOnce(sectionChain);

      const newDoc = { ...mockResume, id: 'resume-uuid-2', title: 'Version 2' };
      const insertDocChain = createInsertChain([newDoc]);

      db.insert = jest.fn().mockReturnValue(insertDocChain);

      const result = await service.createVersion('resume-uuid-1', mockUserId, 'Version 2');

      expect(result.title).toBe('Version 2');
    });

    it('should throw NotFoundException for non-existent resume', async () => {
      const docChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(docChain);

      await expect(service.createVersion('nonexistent', mockUserId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('listVersions', () => {
    it('should return all versions of a resume', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      const versionsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([
          mockResume,
          { ...mockResume, id: 'resume-uuid-2', sourceMetadata: { versionedFrom: 'resume-uuid-1' } },
        ]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(docChain)
        .mockReturnValueOnce(versionsChain);

      const result = await service.listVersions('resume-uuid-1', mockUserId);

      expect(result).toHaveLength(2);
    });

    it('should throw NotFoundException if source resume not found', async () => {
      const docChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(docChain);

      await expect(service.listVersions('nonexistent', mockUserId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('revertToVersion', () => {
    it('should copy sections from version to target and update metadata', async () => {
      // First select: target document
      const targetChain = createSelectWithLimit([mockResume]);
      // Second select: version document (findById)
      const versionDocChain = createSelectWithLimit([{ ...mockResume, id: 'version-uuid' }]);
      const versionSectionsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockSection]),
      };

      db.select = jest.fn()
        .mockReturnValueOnce(targetChain)
        .mockReturnValueOnce(versionDocChain)
        .mockReturnValueOnce(versionSectionsChain);

      const deleteChain = createDeleteChain();
      db.delete = jest.fn().mockReturnValue(deleteChain);

      const insertChain = createInsertChain([mockSection]);
      db.insert = jest.fn().mockReturnValue(insertChain);

      const updateChain = createUpdateChain([{ ...mockResume, sourceMetadata: { revertedFrom: 'version-uuid' } }]);
      db.update = jest.fn().mockReturnValue(updateChain);

      const result = await service.revertToVersion('resume-uuid-1', 'version-uuid', mockUserId);

      expect(db.delete).toHaveBeenCalled();
      expect(db.insert).toHaveBeenCalled();
      expect(db.update).toHaveBeenCalled();
      expect(result.sourceMetadata).toHaveProperty('revertedFrom');
    });

    it('should throw NotFoundException if target resume not found', async () => {
      const targetChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(targetChain);

      await expect(service.revertToVersion('nonexistent', 'version-uuid', mockUserId)).rejects.toThrow(NotFoundException);
    });
  });

  describe('addSection', () => {
    it('should add a section to a resume', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      db.select = jest.fn().mockReturnValue(docChain);

      const insertChain = createInsertChain([mockSection]);
      db.insert = jest.fn().mockReturnValue(insertChain);

      const updateChain = createUpdateChain([mockResume]);
      db.update = jest.fn().mockReturnValue(updateChain);

      const result = await service.addSection('resume-uuid-1', mockUserId, {
        type: 'experience',
        order: 0,
        content: { company: 'Acme', role: 'Engineer' },
      });

      expect(result).toEqual(mockSection);
      expect(db.insert).toHaveBeenCalled();
      expect(db.update).toHaveBeenCalled();
    });

    it('should throw NotFoundException when resume not found', async () => {
      const docChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(docChain);

      await expect(
        service.addSection('nonexistent', mockUserId, { type: 'skills', order: 0, content: {} }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateSection', () => {
    it('should update section content and order', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      const sectionSelectChain = createSelectWithLimit([mockSection]);

      db.select = jest.fn()
        .mockReturnValueOnce(docChain)
        .mockReturnValueOnce(sectionSelectChain);

      const updatedSection = { ...mockSection, content: { company: 'New Co' }, order: 1 };
      const updateSectionChain = createUpdateChain([updatedSection]);
      const updateDocChain = createUpdateChain([mockResume]);

      db.update = jest.fn()
        .mockReturnValueOnce(updateSectionChain)
        .mockReturnValueOnce(updateDocChain);

      const result = await service.updateSection('resume-uuid-1', 'section-uuid-1', mockUserId, {
        content: { company: 'New Co' },
        order: 1,
      });

      expect(result.content).toEqual({ company: 'New Co' });
    });

    it('should throw NotFoundException when resume not found', async () => {
      const docChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(docChain);

      await expect(
        service.updateSection('nonexistent', 'section-uuid-1', mockUserId, { content: {} }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when section not found', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      const sectionSelectChain = createSelectWithLimit([]);

      db.select = jest.fn()
        .mockReturnValueOnce(docChain)
        .mockReturnValueOnce(sectionSelectChain);

      await expect(
        service.updateSection('resume-uuid-1', 'nonexistent', mockUserId, { content: {} }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('removeSection', () => {
    it('should remove a section from the resume', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      const sectionSelectChain = createSelectWithLimit([mockSection]);

      db.select = jest.fn()
        .mockReturnValueOnce(docChain)
        .mockReturnValueOnce(sectionSelectChain);

      const deleteChain = createDeleteChain();
      db.delete = jest.fn().mockReturnValue(deleteChain);

      const updateChain = createUpdateChain([mockResume]);
      db.update = jest.fn().mockReturnValue(updateChain);

      const result = await service.removeSection('resume-uuid-1', 'section-uuid-1', mockUserId);

      expect(result).toEqual({ deleted: true });
      expect(db.delete).toHaveBeenCalled();
    });

    it('should throw NotFoundException when resume not found', async () => {
      const docChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(docChain);

      await expect(
        service.removeSection('nonexistent', 'section-uuid-1', mockUserId),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when section not found', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      const sectionSelectChain = createSelectWithLimit([]);

      db.select = jest.fn()
        .mockReturnValueOnce(docChain)
        .mockReturnValueOnce(sectionSelectChain);

      await expect(
        service.removeSection('resume-uuid-1', 'nonexistent', mockUserId),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('triggerExport', () => {
    it('should create an ai job for PDF export', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      db.select = jest.fn().mockReturnValue(docChain);

      const mockJob = { id: 'job-uuid-1', status: 'pending', type: 'resume_tailor' };
      const insertChain = createInsertChain([mockJob]);
      db.insert = jest.fn().mockReturnValue(insertChain);

      const result = await service.triggerExport('resume-uuid-1', mockUserId);

      expect(result.jobId).toBe('job-uuid-1');
      expect(result.status).toBe('pending');
      expect(result.resumeId).toBe('resume-uuid-1');
    });

    it('should use provided templateId', async () => {
      const docChain = createSelectWithLimit([mockResume]);
      db.select = jest.fn().mockReturnValue(docChain);

      const mockJob = { id: 'job-uuid-2', status: 'pending', type: 'resume_tailor' };
      const insertChain = createInsertChain([mockJob]);
      db.insert = jest.fn().mockReturnValue(insertChain);

      const result = await service.triggerExport('resume-uuid-1', mockUserId, 'custom-template');

      expect(result.jobId).toBe('job-uuid-2');
      expect(db.insert).toHaveBeenCalled();
    });

    it('should throw NotFoundException when resume not found', async () => {
      const docChain = createSelectWithLimit([]);
      db.select = jest.fn().mockReturnValue(docChain);

      await expect(service.triggerExport('nonexistent', mockUserId)).rejects.toThrow(NotFoundException);
    });
  });
});
