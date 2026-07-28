import { Test, TestingModule } from '@nestjs/testing';
import { ResumeController } from './resume.controller';
import { ResumeService } from './resume.service';
import { IdentityService } from '../identity/identity.service';

describe('ResumeController', () => {
  let controller: ResumeController;
  let resumeService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  beforeEach(async () => {
    resumeService = {
      listByUser: jest.fn(),
      findById: jest.fn(),
      create: jest.fn(),
      setActive: jest.fn(),
      delete: jest.fn(),
    };
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ResumeController],
      providers: [
        { provide: ResumeService, useValue: resumeService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<ResumeController>(ResumeController);
  });

  describe('list', () => {
    it('should resolve user and return resumes', async () => {
      const resumes = [{ id: 'r1', title: 'My Resume' }];
      resumeService.listByUser.mockResolvedValue(resumes);

      const result = await controller.list(mockPrincipal);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(resumeService.listByUser).toHaveBeenCalledWith('user-id-1');
      expect(result).toEqual(resumes);
    });
  });

  describe('findOne', () => {
    it('should resolve user and return resume by id', async () => {
      const resume = { id: 'r1', title: 'My Resume' };
      resumeService.findById.mockResolvedValue(resume);

      const result = await controller.findOne(mockPrincipal, 'r1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(resumeService.findById).toHaveBeenCalledWith('r1', 'user-id-1');
      expect(result).toEqual(resume);
    });
  });

  describe('create', () => {
    it('should resolve user and create resume', async () => {
      const dto = { title: 'New Resume' };
      const created = { id: 'r-new', title: 'New Resume' };
      resumeService.create.mockResolvedValue(created);

      const result = await controller.create(mockPrincipal, dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(resumeService.create).toHaveBeenCalledWith('user-id-1', 'New Resume');
      expect(result).toEqual(created);
    });
  });

  describe('setActive', () => {
    it('should resolve user and set resume as active', async () => {
      const activated = { id: 'r1', isActive: true };
      resumeService.setActive.mockResolvedValue(activated);

      const result = await controller.setActive(mockPrincipal, 'r1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(resumeService.setActive).toHaveBeenCalledWith('r1', 'user-id-1');
      expect(result).toEqual(activated);
    });
  });

  describe('delete', () => {
    it('should resolve user and delete resume', async () => {
      resumeService.delete.mockResolvedValue(undefined);

      const result = await controller.delete(mockPrincipal, 'r1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(resumeService.delete).toHaveBeenCalledWith('r1', 'user-id-1');
      expect(result).toBeUndefined();
    });
  });
});
