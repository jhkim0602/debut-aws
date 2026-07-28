import { Test, TestingModule } from '@nestjs/testing';
import { CoverLetterController } from './cover-letter.controller';
import { CoverLetterService } from './cover-letter.service';
import { IdentityService } from '../identity/identity.service';

describe('CoverLetterController', () => {
  let controller: CoverLetterController;
  let coverLetterService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  beforeEach(async () => {
    coverLetterService = {
      listByUser: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
      complete: jest.fn(),
      delete: jest.fn(),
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
    it('should resolve user and return cover letters', async () => {
      const letters = [{ id: 'cl1', title: 'My Cover Letter' }];
      coverLetterService.listByUser.mockResolvedValue(letters);

      const result = await controller.list(mockPrincipal);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(coverLetterService.listByUser).toHaveBeenCalledWith('user-id-1');
      expect(result).toEqual(letters);
    });
  });

  describe('findOne', () => {
    it('should resolve user and return cover letter by id', async () => {
      const letter = { id: 'cl1', title: 'My Cover Letter' };
      coverLetterService.findById.mockResolvedValue(letter);

      const result = await controller.findOne(mockPrincipal, 'cl1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(coverLetterService.findById).toHaveBeenCalledWith('cl1', 'user-id-1');
      expect(result).toEqual(letter);
    });
  });

  describe('create', () => {
    it('should resolve user and create cover letter with targetPostingId', async () => {
      const dto = { title: 'New Letter', targetPostingId: 'posting-1' };
      const created = { id: 'cl-new', title: 'New Letter', targetPostingId: 'posting-1' };
      coverLetterService.create.mockResolvedValue(created);

      const result = await controller.create(mockPrincipal, dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(coverLetterService.create).toHaveBeenCalledWith('user-id-1', 'New Letter', 'posting-1');
      expect(result).toEqual(created);
    });

    it('should resolve user and create cover letter without targetPostingId', async () => {
      const dto = { title: 'General Letter' };
      const created = { id: 'cl-new', title: 'General Letter' };
      coverLetterService.create.mockResolvedValue(created);

      const result = await controller.create(mockPrincipal, dto as any);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(coverLetterService.create).toHaveBeenCalledWith('user-id-1', 'General Letter', undefined);
      expect(result).toEqual(created);
    });
  });

  describe('complete', () => {
    it('should resolve user and mark cover letter as complete', async () => {
      const completed = { id: 'cl1', status: 'completed' };
      coverLetterService.complete.mockResolvedValue(completed);

      const result = await controller.complete(mockPrincipal, 'cl1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(coverLetterService.complete).toHaveBeenCalledWith('cl1', 'user-id-1');
      expect(result).toEqual(completed);
    });
  });

  describe('delete', () => {
    it('should resolve user and delete cover letter', async () => {
      coverLetterService.delete.mockResolvedValue(undefined);

      const result = await controller.delete(mockPrincipal, 'cl1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(coverLetterService.delete).toHaveBeenCalledWith('cl1', 'user-id-1');
      expect(result).toBeUndefined();
    });
  });
});
