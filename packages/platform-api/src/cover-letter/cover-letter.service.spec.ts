import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { CoverLetterService } from './cover-letter.service';
import { AiJobService } from '../ai-job/ai-job.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('CoverLetterService', () => {
  let service: CoverLetterService;
  let db: Record<string, jest.Mock>;
  let aiJobService: { create: jest.Mock };

  const userId = 'user-uuid-1';
  const letterId = 'letter-uuid-1';
  const itemId = 'item-uuid-1';

  const mockLetter = {
    id: letterId,
    userId,
    title: 'My Cover Letter',
    targetPostingId: 'posting-uuid-1',
    status: 'draft',
    createdAt: new Date('2026-01-01'),
    updatedAt: null,
  };

  const mockItem = {
    id: itemId,
    letterId,
    question: 'Why do you want this job?',
    answer: 'I am passionate about...',
    sourceResumeId: null,
    tag: 'motivation',
    order: 0,
    createdAt: new Date('2026-01-01'),
  };

  function createSelectChain(result: unknown[]) {
    return {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      offset: jest.fn().mockResolvedValue(result),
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

    aiJobService = {
      create: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoverLetterService,
        { provide: DRIZZLE, useValue: db },
        { provide: AiJobService, useValue: aiJobService },
      ],
    }).compile();

    service = module.get<CoverLetterService>(CoverLetterService);
  });

  describe('listByUser', () => {
    it('should return cover letters for a user with default query', async () => {
      const chain = createSelectChain([mockLetter]);
      db.select.mockReturnValue(chain);

      const result = await service.listByUser(userId);

      expect(result).toEqual([mockLetter]);
      expect(db.select).toHaveBeenCalled();
    });

    it('should apply targetPostingId filter when provided', async () => {
      const chain = createSelectChain([mockLetter]);
      db.select.mockReturnValue(chain);

      const result = await service.listByUser(userId, { targetPostingId: 'posting-uuid-1' });

      expect(result).toEqual([mockLetter]);
      expect(chain.where).toHaveBeenCalled();
    });

    it('should apply pagination parameters', async () => {
      const chain = createSelectChain([]);
      db.select.mockReturnValue(chain);

      await service.listByUser(userId, { limit: 5, offset: 10 });

      expect(chain.limit).toHaveBeenCalledWith(5);
      expect(chain.offset).toHaveBeenCalledWith(10);
    });

    it('should use default limit of 20 and offset of 0', async () => {
      const chain = createSelectChain([]);
      db.select.mockReturnValue(chain);

      await service.listByUser(userId, {});

      expect(chain.limit).toHaveBeenCalledWith(20);
      expect(chain.offset).toHaveBeenCalledWith(0);
    });

    it('should handle sortBy title', async () => {
      const chain = createSelectChain([mockLetter]);
      db.select.mockReturnValue(chain);

      await service.listByUser(userId, { sortBy: 'title', sortOrder: 'asc' });

      expect(chain.orderBy).toHaveBeenCalled();
    });

    it('should return empty array when no letters found', async () => {
      const chain = createSelectChain([]);
      db.select.mockReturnValue(chain);

      const result = await service.listByUser(userId);

      expect(result).toEqual([]);
    });
  });

  describe('findById', () => {
    it('should return letter with items when found', async () => {
      const letterChain = createSelectWithLimit([mockLetter]);
      const itemsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockItem]),
      };

      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemsChain);

      const result = await service.findById(letterId, userId);

      expect(result).toEqual({ ...mockLetter, items: [mockItem] });
    });

    it('should throw NotFoundException when letter not found', async () => {
      const chain = createSelectWithLimit([]);
      db.select.mockReturnValue(chain);

      await expect(service.findById('nonexistent', userId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should return letter with empty items array when no items exist', async () => {
      const letterChain = createSelectWithLimit([mockLetter]);
      const itemsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };

      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemsChain);

      const result = await service.findById(letterId, userId);

      expect(result).toEqual({ ...mockLetter, items: [] });
    });
  });

  describe('create', () => {
    it('should create a cover letter with title only', async () => {
      const insertChain = createInsertChain([mockLetter]);
      db.insert.mockReturnValue(insertChain);

      const result = await service.create(userId, { title: 'My Cover Letter' });

      expect(result).toEqual(mockLetter);
      expect(db.insert).toHaveBeenCalled();
    });

    it('should create a cover letter with targetPostingId', async () => {
      const insertChain = createInsertChain([mockLetter]);
      db.insert.mockReturnValue(insertChain);

      const result = await service.create(userId, {
        title: 'My Cover Letter',
        targetPostingId: 'posting-uuid-1',
      });

      expect(result).toEqual(mockLetter);
      expect(insertChain.values).toHaveBeenCalledWith({
        userId,
        title: 'My Cover Letter',
        targetPostingId: 'posting-uuid-1',
      });
    });
  });

  describe('update', () => {
    it('should update letter title', async () => {
      const selectChain = createSelectWithLimit([mockLetter]);
      db.select.mockReturnValue(selectChain);

      const updatedLetter = { ...mockLetter, title: 'Updated Title' };
      const updateChain = createUpdateChain([updatedLetter]);
      db.update.mockReturnValue(updateChain);

      const result = await service.update(letterId, userId, { title: 'Updated Title' });

      expect(result).toEqual(updatedLetter);
    });

    it('should update targetPostingId', async () => {
      const selectChain = createSelectWithLimit([mockLetter]);
      db.select.mockReturnValue(selectChain);

      const updatedLetter = { ...mockLetter, targetPostingId: 'new-posting-id' };
      const updateChain = createUpdateChain([updatedLetter]);
      db.update.mockReturnValue(updateChain);

      const result = await service.update(letterId, userId, { targetPostingId: 'new-posting-id' });

      expect(result).toEqual(updatedLetter);
    });

    it('should throw NotFoundException when letter not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select.mockReturnValue(selectChain);

      await expect(
        service.update('nonexistent', userId, { title: 'Updated' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('complete', () => {
    it('should mark a draft letter as completed', async () => {
      const selectChain = createSelectWithLimit([mockLetter]);
      db.select.mockReturnValue(selectChain);

      const completedLetter = { ...mockLetter, status: 'completed' };
      const updateChain = createUpdateChain([completedLetter]);
      db.update.mockReturnValue(updateChain);

      const result = await service.complete(letterId, userId);

      expect(result).toEqual(completedLetter);
    });

    it('should throw NotFoundException when letter not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select.mockReturnValue(selectChain);

      await expect(service.complete('nonexistent', userId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw BadRequestException when already completed', async () => {
      const completedLetter = { ...mockLetter, status: 'completed' };
      const selectChain = createSelectWithLimit([completedLetter]);
      db.select.mockReturnValue(selectChain);

      await expect(service.complete(letterId, userId)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('revertToDraft', () => {
    it('should revert a completed letter to draft', async () => {
      const completedLetter = { ...mockLetter, status: 'completed' };
      const selectChain = createSelectWithLimit([completedLetter]);
      db.select.mockReturnValue(selectChain);

      const draftLetter = { ...mockLetter, status: 'draft' };
      const updateChain = createUpdateChain([draftLetter]);
      db.update.mockReturnValue(updateChain);

      const result = await service.revertToDraft(letterId, userId);

      expect(result).toEqual(draftLetter);
    });

    it('should throw NotFoundException when letter not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select.mockReturnValue(selectChain);

      await expect(service.revertToDraft('nonexistent', userId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw BadRequestException when already a draft', async () => {
      const selectChain = createSelectWithLimit([mockLetter]);
      db.select.mockReturnValue(selectChain);

      await expect(service.revertToDraft(letterId, userId)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('duplicate', () => {
    it('should duplicate a cover letter with its items', async () => {
      const newLetterId = 'new-letter-uuid';
      const newLetter = { ...mockLetter, id: newLetterId, title: 'My Cover Letter (copy)' };

      // findById for source: select letter, then select items
      const letterChain = createSelectWithLimit([mockLetter]);
      const itemsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockItem]),
      };

      // findById for the new copy: select letter, then select items
      const newLetterChain = createSelectWithLimit([newLetter]);
      const newItemsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([{ ...mockItem, letterId: newLetterId }]),
      };

      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemsChain)
        .mockReturnValueOnce(newLetterChain)
        .mockReturnValueOnce(newItemsChain);

      // insert new letter
      const insertLetterChain = createInsertChain([newLetter]);
      // insert items (batch)
      const insertItemsChain = createInsertChain([]);
      db.insert
        .mockReturnValueOnce(insertLetterChain)
        .mockReturnValueOnce(insertItemsChain);

      const result = await service.duplicate(letterId, userId);

      expect(result.title).toBe('My Cover Letter (copy)');
      expect(db.insert).toHaveBeenCalledTimes(2);
    });

    it('should duplicate a cover letter without items', async () => {
      const newLetterId = 'new-letter-uuid';
      const newLetter = { ...mockLetter, id: newLetterId, title: 'My Cover Letter (copy)' };

      // findById for source: no items
      const letterChain = createSelectWithLimit([mockLetter]);
      const itemsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };

      // findById for the new copy
      const newLetterChain = createSelectWithLimit([newLetter]);
      const newItemsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };

      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemsChain)
        .mockReturnValueOnce(newLetterChain)
        .mockReturnValueOnce(newItemsChain);

      const insertLetterChain = createInsertChain([newLetter]);
      db.insert.mockReturnValue(insertLetterChain);

      const result = await service.duplicate(letterId, userId);

      expect(result.title).toBe('My Cover Letter (copy)');
      // Only 1 insert for the letter, no item insert
      expect(db.insert).toHaveBeenCalledTimes(1);
    });

    it('should throw NotFoundException when source letter not found', async () => {
      const chain = createSelectWithLimit([]);
      db.select.mockReturnValue(chain);

      await expect(service.duplicate('nonexistent', userId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('addItem', () => {
    it('should add an item to a cover letter', async () => {
      const selectChain = createSelectWithLimit([mockLetter]);
      db.select.mockReturnValue(selectChain);

      const insertChain = createInsertChain([mockItem]);
      db.insert.mockReturnValue(insertChain);

      const updateChain = createUpdateChain([mockLetter]);
      db.update.mockReturnValue(updateChain);

      const dto = {
        question: 'Why do you want this job?',
        answer: 'I am passionate about...',
        order: 0,
        tag: 'motivation',
      };

      const result = await service.addItem(letterId, userId, dto);

      expect(result).toEqual(mockItem);
      expect(db.insert).toHaveBeenCalled();
    });

    it('should throw NotFoundException when letter not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select.mockReturnValue(selectChain);

      const dto = { question: 'Q', answer: 'A', order: 0 };

      await expect(service.addItem('nonexistent', userId, dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should add item with sourceResumeId', async () => {
      const selectChain = createSelectWithLimit([mockLetter]);
      db.select.mockReturnValue(selectChain);

      const itemWithResume = { ...mockItem, sourceResumeId: 'resume-uuid-1' };
      const insertChain = createInsertChain([itemWithResume]);
      db.insert.mockReturnValue(insertChain);

      const updateChain = createUpdateChain([mockLetter]);
      db.update.mockReturnValue(updateChain);

      const dto = {
        question: 'Q',
        answer: 'A',
        order: 0,
        sourceResumeId: 'resume-uuid-1',
      };

      const result = await service.addItem(letterId, userId, dto);

      expect(result.sourceResumeId).toBe('resume-uuid-1');
    });
  });

  describe('updateItem', () => {
    it('should update a cover letter item', async () => {
      // select letter
      const letterChain = createSelectWithLimit([mockLetter]);
      // select item
      const itemChain = createSelectWithLimit([mockItem]);
      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemChain);

      const updatedItem = { ...mockItem, answer: 'Updated answer' };
      const updateItemChain = createUpdateChain([updatedItem]);
      const updateLetterChain = createUpdateChain([mockLetter]);
      db.update
        .mockReturnValueOnce(updateItemChain)
        .mockReturnValueOnce(updateLetterChain);

      const result = await service.updateItem(itemId, letterId, userId, { answer: 'Updated answer' });

      expect(result).toEqual(updatedItem);
    });

    it('should throw NotFoundException when letter not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select.mockReturnValue(selectChain);

      await expect(
        service.updateItem(itemId, 'nonexistent', userId, { answer: 'A' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when item not found', async () => {
      const letterChain = createSelectWithLimit([mockLetter]);
      const itemChain = createSelectWithLimit([]);
      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemChain);

      await expect(
        service.updateItem('nonexistent-item', letterId, userId, { answer: 'A' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should update item question and tag', async () => {
      const letterChain = createSelectWithLimit([mockLetter]);
      const itemChain = createSelectWithLimit([mockItem]);
      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemChain);

      const updatedItem = { ...mockItem, question: 'New Q', tag: 'newTag' };
      const updateItemChain = createUpdateChain([updatedItem]);
      const updateLetterChain = createUpdateChain([mockLetter]);
      db.update
        .mockReturnValueOnce(updateItemChain)
        .mockReturnValueOnce(updateLetterChain);

      const result = await service.updateItem(itemId, letterId, userId, { question: 'New Q', tag: 'newTag' });

      expect(result.question).toBe('New Q');
      expect(result.tag).toBe('newTag');
    });
  });

  describe('deleteItem', () => {
    it('should delete a cover letter item', async () => {
      const letterChain = createSelectWithLimit([mockLetter]);
      const itemChain = createSelectWithLimit([mockItem]);
      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemChain);

      const deleteChain = createDeleteChain();
      db.delete.mockReturnValue(deleteChain);

      const updateChain = createUpdateChain([mockLetter]);
      db.update.mockReturnValue(updateChain);

      const result = await service.deleteItem(itemId, letterId, userId);

      expect(result).toEqual({ deleted: true });
    });

    it('should throw NotFoundException when letter not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select.mockReturnValue(selectChain);

      await expect(
        service.deleteItem(itemId, 'nonexistent', userId),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when item not found', async () => {
      const letterChain = createSelectWithLimit([mockLetter]);
      const itemChain = createSelectWithLimit([]);
      db.select
        .mockReturnValueOnce(letterChain)
        .mockReturnValueOnce(itemChain);

      await expect(
        service.deleteItem('nonexistent-item', letterId, userId),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('delete', () => {
    it('should delete a cover letter and its items', async () => {
      const selectChain = createSelectWithLimit([mockLetter]);
      db.select.mockReturnValue(selectChain);

      const deleteChain = createDeleteChain();
      db.delete.mockReturnValue(deleteChain);

      const result = await service.delete(letterId, userId);

      expect(result).toEqual({ deleted: true });
      expect(db.delete).toHaveBeenCalledTimes(2);
    });

    it('should throw NotFoundException when letter not found', async () => {
      const selectChain = createSelectWithLimit([]);
      db.select.mockReturnValue(selectChain);

      await expect(service.delete('nonexistent', userId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('requestGeneration', () => {
    it('should create an AI job for cover letter generation', async () => {
      const mockJob = {
        id: 'job-uuid-1',
        userId,
        type: 'cover_letter_generate',
        status: 'pending',
        input: {
          targetPostingId: 'posting-uuid-1',
          tone: 'formal',
          lengthPreference: 'medium',
        },
      };
      aiJobService.create.mockResolvedValue(mockJob);

      const result = await service.requestGeneration(userId, {
        targetPostingId: 'posting-uuid-1',
      });

      expect(result).toEqual(mockJob);
      expect(aiJobService.create).toHaveBeenCalledWith({
        userId,
        type: 'cover_letter_generate',
        input: {
          targetPostingId: 'posting-uuid-1',
          sourceResumeId: undefined,
          tone: 'formal',
          lengthPreference: 'medium',
          additionalInstructions: undefined,
        },
      });
    });

    it('should pass tone and length options', async () => {
      const mockJob = { id: 'job-uuid-2', userId, type: 'cover_letter_generate', status: 'pending' };
      aiJobService.create.mockResolvedValue(mockJob);

      await service.requestGeneration(userId, {
        targetPostingId: 'posting-uuid-1',
        sourceResumeId: 'resume-uuid-1',
        tone: 'creative',
        lengthPreference: 'long',
        additionalInstructions: 'Focus on leadership skills',
      });

      expect(aiJobService.create).toHaveBeenCalledWith({
        userId,
        type: 'cover_letter_generate',
        input: {
          targetPostingId: 'posting-uuid-1',
          sourceResumeId: 'resume-uuid-1',
          tone: 'creative',
          lengthPreference: 'long',
          additionalInstructions: 'Focus on leadership skills',
        },
      });
    });

    it('should default to formal tone and medium length', async () => {
      const mockJob = { id: 'job-uuid-3', userId, type: 'cover_letter_generate', status: 'pending' };
      aiJobService.create.mockResolvedValue(mockJob);

      await service.requestGeneration(userId, {
        targetPostingId: 'posting-uuid-1',
      });

      expect(aiJobService.create).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            tone: 'formal',
            lengthPreference: 'medium',
          }),
        }),
      );
    });
  });
});
