import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { CoverLetterService } from './cover-letter.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('CoverLetterService', () => {
  let service: CoverLetterService;
  let db: Record<string, jest.Mock>;

  const mockLetter = {
    id: 'letter-uuid-1',
    userId: 'user-uuid-1',
    title: 'Cover Letter for Company A',
    status: 'draft',
    targetPostingId: null,
    createdAt: new Date('2026-07-01'),
    updatedAt: new Date('2026-07-01'),
  };

  const mockItems = [
    { id: 'item-1', letterId: 'letter-uuid-1', question: 'Why this company?', answer: 'Because...', order: 1, tag: 'motivation' },
    { id: 'item-2', letterId: 'letter-uuid-1', question: 'Your strengths?', answer: 'I am...', order: 2, tag: null },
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
        CoverLetterService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<CoverLetterService>(CoverLetterService);
  });

  describe('listByUser', () => {
    it('should return cover letters ordered by createdAt desc', async () => {
      const letters = [mockLetter, { ...mockLetter, id: 'letter-uuid-2' }];
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue(letters),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual(letters);
    });

    it('should return empty array when user has no cover letters', async () => {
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
    it('should return cover letter with items', async () => {
      // First select: letter
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockLetter]),
          }),
        }),
      });
      // Second select: items
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            orderBy: jest.fn().mockResolvedValue(mockItems),
          }),
        }),
      });

      const result = await service.findById('letter-uuid-1', 'user-uuid-1');

      expect(result).toEqual({ ...mockLetter, items: mockItems });
    });

    it('should throw NotFoundException when cover letter not found', async () => {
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

    it('should return letter with empty items when none exist', async () => {
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockLetter]),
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

      const result = await service.findById('letter-uuid-1', 'user-uuid-1');

      expect(result.items).toEqual([]);
    });
  });

  describe('create', () => {
    it('should insert and return new cover letter', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockLetter]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.create('user-uuid-1', 'Cover Letter for Company A');

      expect(result).toEqual(mockLetter);
      expect(insertChain.values).toHaveBeenCalledWith({
        userId: 'user-uuid-1',
        title: 'Cover Letter for Company A',
        targetPostingId: undefined,
      });
    });

    it('should create with targetPostingId when provided', async () => {
      const letterWithPosting = { ...mockLetter, targetPostingId: 'posting-123' };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([letterWithPosting]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.create('user-uuid-1', 'Cover Letter', 'posting-123');

      expect(result.targetPostingId).toBe('posting-123');
      expect(insertChain.values).toHaveBeenCalledWith({
        userId: 'user-uuid-1',
        title: 'Cover Letter',
        targetPostingId: 'posting-123',
      });
    });
  });

  describe('addItem', () => {
    it('should insert and return new item', async () => {
      const newItem = mockItems[0];
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([newItem]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addItem('letter-uuid-1', 'Why this company?', 'Because...', 1, 'motivation');

      expect(result).toEqual(newItem);
      expect(insertChain.values).toHaveBeenCalledWith({
        letterId: 'letter-uuid-1',
        question: 'Why this company?',
        answer: 'Because...',
        order: 1,
        tag: 'motivation',
      });
    });

    it('should handle item without tag', async () => {
      const noTagItem = mockItems[1];
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([noTagItem]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addItem('letter-uuid-1', 'Your strengths?', 'I am...', 2);

      expect(result).toEqual(noTagItem);
      expect(insertChain.values).toHaveBeenCalledWith({
        letterId: 'letter-uuid-1',
        question: 'Your strengths?',
        answer: 'I am...',
        order: 2,
        tag: undefined,
      });
    });
  });

  describe('updateItem', () => {
    it('should update item answer and return updated', async () => {
      const updatedItem = { ...mockItems[0], answer: 'Updated answer' };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([updatedItem]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.updateItem('item-1', 'Updated answer');

      expect(result).toEqual(updatedItem);
      expect(updateChain.set).toHaveBeenCalledWith({ answer: 'Updated answer' });
    });

    it('should return undefined when item not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.updateItem('nonexistent', 'answer');

      expect(result).toBeUndefined();
    });
  });

  describe('complete', () => {
    it('should mark cover letter as completed', async () => {
      const completed = { ...mockLetter, status: 'completed' };
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([completed]),
      };
      db.update.mockReturnValue(updateChain);

      const result = await service.complete('letter-uuid-1', 'user-uuid-1');

      expect(result).toEqual(completed);
      expect(result.status).toBe('completed');
    });

    it('should throw NotFoundException when cover letter not found', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.complete('nonexistent', 'user-uuid-1'))
        .rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when userId does not match', async () => {
      const updateChain = {
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([undefined]),
      };
      db.update.mockReturnValue(updateChain);

      await expect(service.complete('letter-uuid-1', 'wrong-user'))
        .rejects.toThrow('Cover letter not found');
    });
  });

  describe('delete', () => {
    it('should delete items and letter when found', async () => {
      // Select: find letter
      db.select.mockReturnValueOnce({
        from: jest.fn().mockReturnValue({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([mockLetter]),
          }),
        }),
      });
      // Delete items
      db.delete.mockReturnValueOnce({
        where: jest.fn().mockResolvedValue(undefined),
      });
      // Delete letter
      db.delete.mockReturnValueOnce({
        where: jest.fn().mockResolvedValue(undefined),
      });

      const result = await service.delete('letter-uuid-1', 'user-uuid-1');

      expect(result).toEqual({ deleted: true });
      expect(db.delete).toHaveBeenCalledTimes(2);
    });

    it('should throw NotFoundException when cover letter not found', async () => {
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

      await expect(service.delete('letter-uuid-1', 'wrong-user'))
        .rejects.toThrow('Cover letter not found');
    });
  });
});
