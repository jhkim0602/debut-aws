import { Test, TestingModule } from '@nestjs/testing';
import { CoverLetterController } from './cover-letter.controller';
import { CoverLetterService } from './cover-letter.service';
import { IdentityService } from '../identity/identity.service';
import { Principal } from '../auth/jwt.strategy';

describe('CoverLetterController', () => {
  let controller: CoverLetterController;
  let coverLetterService: Record<string, jest.Mock>;
  let identityService: { resolveOrCreate: jest.Mock };

  const mockPrincipal: Principal = {
    sub: 'cognito-sub-123',
    email: 'test@example.com',
    cognitoUsername: 'testuser',
  };

  const mockUser = {
    id: 'user-uuid-1',
    cognitoSub: 'cognito-sub-123',
    email: 'test@example.com',
  };

  const mockLetter = {
    id: 'letter-uuid-1',
    userId: 'user-uuid-1',
    title: 'My Cover Letter',
    targetPostingId: 'posting-uuid-1',
    status: 'draft',
    createdAt: new Date(),
    updatedAt: null,
  };

  const mockItem = {
    id: 'item-uuid-1',
    letterId: 'letter-uuid-1',
    question: 'Why this role?',
    answer: 'Because...',
    order: 0,
    tag: 'motivation',
  };

  beforeEach(async () => {
    coverLetterService = {
      listByUser: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      complete: jest.fn(),
      revertToDraft: jest.fn(),
      duplicate: jest.fn(),
      addItem: jest.fn(),
      updateItem: jest.fn(),
      deleteItem: jest.fn(),
      delete: jest.fn(),
      requestGeneration: jest.fn(),
    };

    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CoverLetterController],
      providers: [
        { provide: CoverLetterService, useValue: coverLetterService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<CoverLetterController>(CoverLetterController);
  });

  describe('list', () => {
    it('should resolve identity and list cover letters', async () => {
      coverLetterService.listByUser.mockResolvedValue([mockLetter]);

      const query = { limit: 10, offset: 0 };
      const result = await controller.list(mockPrincipal, query);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(coverLetterService.listByUser).toHaveBeenCalledWith(mockUser.id, query);
      expect(result).toEqual([mockLetter]);
    });

    it('should pass targetPostingId filter', async () => {
      coverLetterService.listByUser.mockResolvedValue([mockLetter]);

      const query = { targetPostingId: 'posting-uuid-1' };
      await controller.list(mockPrincipal, query);

      expect(coverLetterService.listByUser).toHaveBeenCalledWith(mockUser.id, query);
    });
  });

  describe('findOne', () => {
    it('should resolve identity and find cover letter by id', async () => {
      coverLetterService.findById.mockResolvedValue({ ...mockLetter, items: [] });

      const result = await controller.findOne(mockPrincipal, 'letter-uuid-1');

      expect(coverLetterService.findById).toHaveBeenCalledWith('letter-uuid-1', mockUser.id);
      expect(result).toEqual({ ...mockLetter, items: [] });
    });
  });

  describe('create', () => {
    it('should resolve identity and create cover letter', async () => {
      coverLetterService.create.mockResolvedValue(mockLetter);

      const dto = { title: 'My Cover Letter', targetPostingId: 'posting-uuid-1' };
      const result = await controller.create(mockPrincipal, dto);

      expect(coverLetterService.create).toHaveBeenCalledWith(mockUser.id, dto);
      expect(result).toEqual(mockLetter);
    });
  });

  describe('update', () => {
    it('should resolve identity and update cover letter', async () => {
      const updatedLetter = { ...mockLetter, title: 'Updated' };
      coverLetterService.update.mockResolvedValue(updatedLetter);

      const dto = { title: 'Updated' };
      const result = await controller.update(mockPrincipal, 'letter-uuid-1', dto);

      expect(coverLetterService.update).toHaveBeenCalledWith('letter-uuid-1', mockUser.id, dto);
      expect(result).toEqual(updatedLetter);
    });
  });

  describe('complete', () => {
    it('should resolve identity and complete cover letter', async () => {
      const completedLetter = { ...mockLetter, status: 'completed' };
      coverLetterService.complete.mockResolvedValue(completedLetter);

      const result = await controller.complete(mockPrincipal, 'letter-uuid-1');

      expect(coverLetterService.complete).toHaveBeenCalledWith('letter-uuid-1', mockUser.id);
      expect(result.status).toBe('completed');
    });
  });

  describe('revertToDraft', () => {
    it('should resolve identity and revert to draft', async () => {
      const draftLetter = { ...mockLetter, status: 'draft' };
      coverLetterService.revertToDraft.mockResolvedValue(draftLetter);

      const result = await controller.revertToDraft(mockPrincipal, 'letter-uuid-1');

      expect(coverLetterService.revertToDraft).toHaveBeenCalledWith('letter-uuid-1', mockUser.id);
      expect(result.status).toBe('draft');
    });
  });

  describe('duplicate', () => {
    it('should resolve identity and duplicate cover letter', async () => {
      const duplicated = { ...mockLetter, id: 'new-uuid', title: 'My Cover Letter (copy)', items: [] };
      coverLetterService.duplicate.mockResolvedValue(duplicated);

      const result = await controller.duplicate(mockPrincipal, 'letter-uuid-1');

      expect(coverLetterService.duplicate).toHaveBeenCalledWith('letter-uuid-1', mockUser.id);
      expect(result.title).toContain('(copy)');
    });
  });

  describe('addItem', () => {
    it('should resolve identity and add item to letter', async () => {
      coverLetterService.addItem.mockResolvedValue(mockItem);

      const dto = { question: 'Why this role?', answer: 'Because...', order: 0, tag: 'motivation' };
      const result = await controller.addItem(mockPrincipal, 'letter-uuid-1', dto);

      expect(coverLetterService.addItem).toHaveBeenCalledWith('letter-uuid-1', mockUser.id, dto);
      expect(result).toEqual(mockItem);
    });
  });

  describe('updateItem', () => {
    it('should resolve identity and update item', async () => {
      const updatedItem = { ...mockItem, answer: 'Updated' };
      coverLetterService.updateItem.mockResolvedValue(updatedItem);

      const dto = { answer: 'Updated' };
      const result = await controller.updateItem(mockPrincipal, 'letter-uuid-1', 'item-uuid-1', dto);

      expect(coverLetterService.updateItem).toHaveBeenCalledWith('item-uuid-1', 'letter-uuid-1', mockUser.id, dto);
      expect(result.answer).toBe('Updated');
    });
  });

  describe('deleteItem', () => {
    it('should resolve identity and delete item', async () => {
      coverLetterService.deleteItem.mockResolvedValue({ deleted: true });

      const result = await controller.deleteItem(mockPrincipal, 'letter-uuid-1', 'item-uuid-1');

      expect(coverLetterService.deleteItem).toHaveBeenCalledWith('item-uuid-1', 'letter-uuid-1', mockUser.id);
      expect(result).toEqual({ deleted: true });
    });
  });

  describe('delete', () => {
    it('should resolve identity and delete cover letter', async () => {
      coverLetterService.delete.mockResolvedValue({ deleted: true });

      const result = await controller.delete(mockPrincipal, 'letter-uuid-1');

      expect(coverLetterService.delete).toHaveBeenCalledWith('letter-uuid-1', mockUser.id);
      expect(result).toEqual({ deleted: true });
    });
  });

  describe('generate', () => {
    it('should resolve identity and request AI generation', async () => {
      const mockJob = { id: 'job-uuid-1', type: 'cover_letter_generate', status: 'pending' };
      coverLetterService.requestGeneration.mockResolvedValue(mockJob);

      const dto = {
        targetPostingId: 'posting-uuid-1',
        tone: 'formal' as const,
        lengthPreference: 'medium' as const,
      };
      const result = await controller.generate(mockPrincipal, dto);

      expect(coverLetterService.requestGeneration).toHaveBeenCalledWith(mockUser.id, dto);
      expect(result).toEqual(mockJob);
    });

    it('should pass all generation options', async () => {
      const mockJob = { id: 'job-uuid-2', type: 'cover_letter_generate', status: 'pending' };
      coverLetterService.requestGeneration.mockResolvedValue(mockJob);

      const dto = {
        targetPostingId: 'posting-uuid-1',
        sourceResumeId: 'resume-uuid-1',
        tone: 'creative' as const,
        lengthPreference: 'long' as const,
        additionalInstructions: 'Emphasize leadership',
      };
      await controller.generate(mockPrincipal, dto);

      expect(coverLetterService.requestGeneration).toHaveBeenCalledWith(mockUser.id, dto);
    });
  });
});
