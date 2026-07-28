import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { ResumeService } from './resume.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('ResumeService', () => {
  let service: ResumeService;
  let db: Record<string, jest.Mock>;

  const mockDoc = {
    id: 'resume-uuid-1',
    userId: 'user-uuid-1',
    title: 'My Resume',
    isActive: false,
    createdAt: new Date('2026-07-01'),
    updatedAt: new Date('2026-07-01'),
  };

  const mockSections = [
    { id: 'sec-1', documentId: 'resume-uuid-1', type: 'summary', order: 1, content: { text: 'Summary' } },
    { id: 'sec-2', documentId: 'resume-uuid-1', type: 'experience', order: 2, content: { items: [] } },
  ];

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
    it('should return resumes ordered by createdAt desc', async () => {
      const docs = [mockDoc, { ...mockDoc, id: 'resume-uuid-2' }];
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue(docs),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual(docs);
    });

    it('should return empty array when user has no resumes', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual([]);
    });
  });

  describe('findById', () => {
    it('should return resume with sections', async () => {
      // First select: document
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockDoc]),
          }),
        }),
      });
      // Second select: sections
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            orderBy: jest.fn().mockResolvedValue(mockSections),
          }),
        }),
      });

      const result = await service.findById('resume-uuid-1', 'user-uuid-1');

      expect(result).toEqual({ ...mockDoc, sections: mockSections });
    });

    it('should throw NotFoundException when resume not found', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([undefined]),
          }),
        }),
      });

      await expect(service.findById('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should return resume with empty sections when none exist', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockDoc]),
          }),
        }),
      });
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            orderBy: jest.fn().mockResolvedValue([]),
          }),
        }),
      });

      const result = await service.findById('resume-uuid-1', 'user-uuid-1');

      expect(result.sections).toEqual([]);
    });
  });

  describe('create', () => {
    it('should insert and return new resume document', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockDoc]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.create('user-uuid-1', 'My Resume');

      expect(result).toEqual(mockDoc);
      expect(insertChain.values).toHaveBeenCalledWith({ userId: 'user-uuid-1', title: 'My Resume' });
    });
  });

  describe('setActive', () => {
    it('should deactivate all then activate target resume', async () => {
      const activeDoc = { ...mockDoc, isActive: true };
      // First update: set all inactive
      db.update.mockReturnValueOnce({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockResolvedValue(undefined),
        }),
      });
      // Second update: set target active
      db.update.mockReturnValueOnce({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            returning: jest.fn().mockResolvedValue([activeDoc]),
          }),
        }),
      });

      const result = await service.setActive('resume-uuid-1', 'user-uuid-1');

      expect(result).toEqual(activeDoc);
      expect(db.update).toHaveBeenCalledTimes(2);
    });

    it('should throw NotFoundException when target resume not found', async () => {
      // First update: set all inactive
      db.update.mockReturnValueOnce({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockResolvedValue(undefined),
        }),
      });
      // Second update: target not found
      db.update.mockReturnValueOnce({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            returning: jest.fn().mockResolvedValue([undefined]),
          }),
        }),
      });

      await expect(service.setActive('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when userId does not own the resume', async () => {
      db.update.mockReturnValueOnce({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockResolvedValue(undefined),
        }),
      });
      db.update.mockReturnValueOnce({
        set: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            returning: jest.fn().mockResolvedValue([undefined]),
          }),
        }),
      });

      await expect(service.setActive('resume-uuid-1', 'wrong-user'))
        .rejects.toThrow('Resume not found');
    });
  });

  describe('updateSection', () => {
    it('should update section content and return updated', async () => {
      const updatedSection = { ...mockSections[0], content: { text: 'Updated' } };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([updatedSection]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.updateSection('sec-1', { text: 'Updated' });

      expect(result).toEqual(updatedSection);
    });

    it('should return undefined when section not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.updateSection('nonexistent', { text: 'x' });

      expect(result).toBeUndefined();
    });
  });

  describe('addSection', () => {
    it('should insert and return new section', async () => {
      const newSection = mockSections[0];
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([newSection]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addSection('resume-uuid-1', 'summary', 1, { text: 'Summary' });

      expect(result).toEqual(newSection);
      expect(insertChain.values).toHaveBeenCalledWith({
        documentId: 'resume-uuid-1',
        type: 'summary',
        order: 1,
        content: { text: 'Summary' },
      });
    });

    it('should handle different section types', async () => {
      const skillsSection = { id: 'sec-3', documentId: 'resume-uuid-1', type: 'skills', order: 3, content: { items: ['ts'] } };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([skillsSection]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addSection('resume-uuid-1', 'skills', 3, { items: ['ts'] });

      expect(result.type).toBe('skills');
    });
  });

  describe('delete', () => {
    it('should delete sections and document when found', async () => {
      // Select: find document
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockDoc]),
          }),
        }),
      });
      // Delete sections
      db.delete.mockReturnValueOnce({
        where: jest.fn().mockResolvedValue(undefined),
      });
      // Delete document
      db.delete.mockReturnValueOnce({
        where: jest.fn().mockResolvedValue(undefined),
      });

      const result = await service.delete('resume-uuid-1', 'user-uuid-1');

      expect(result).toEqual({ deleted: true });
      expect(db.delete).toHaveBeenCalledTimes(2);
    });

    it('should throw NotFoundException when resume not found', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([undefined]),
          }),
        }),
      });

      await expect(service.delete('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when userId does not match', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([undefined]),
          }),
        }),
      });

      await expect(service.delete('resume-uuid-1', 'wrong-user'))
        .rejects.toThrow('Resume not found');
    });
  });
});
