import { Test, TestingModule } from '@nestjs/testing';
import { ResumeController } from './resume.controller';
import { ResumeService } from './resume.service';
import { IdentityService } from '../identity/identity.service';
import { Principal } from '../auth/jwt.strategy';

describe('ResumeController', () => {
  let controller: ResumeController;
  let resumeService: jest.Mocked<ResumeService>;
  let identityService: jest.Mocked<IdentityService>;

  const mockPrincipal: Principal = {
    sub: 'cognito-sub-123',
    email: 'test@example.com',
    cognitoUsername: 'testuser',
  };

  const mockUser = {
    id: 'user-uuid-1',
    cognitoSub: 'cognito-sub-123',
    email: 'test@example.com',
    displayName: 'testuser',
  };

  const mockResume = {
    id: 'resume-uuid-1',
    userId: 'user-uuid-1',
    title: 'My Resume',
    isActive: false,
    targetPostingId: null as string | null,
    sourceMetadata: null as Record<string, unknown> | null,
    createdAt: new Date('2024-01-01'),
    updatedAt: null as Date | null,
  };

  const mockSection = {
    id: 'section-uuid-1',
    documentId: 'resume-uuid-1',
    type: 'experience' as const,
    order: 0,
    content: { company: 'Acme' } as Record<string, unknown>,
    createdAt: new Date('2024-01-01'),
    updatedAt: null as Date | null,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ResumeController],
      providers: [
        {
          provide: ResumeService,
          useValue: {
            listByUser: jest.fn(),
            findById: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            setActive: jest.fn(),
            delete: jest.fn(),
            createVersion: jest.fn(),
            listVersions: jest.fn(),
            revertToVersion: jest.fn(),
            addSection: jest.fn(),
            updateSection: jest.fn(),
            removeSection: jest.fn(),
            triggerExport: jest.fn(),
          },
        },
        {
          provide: IdentityService,
          useValue: {
            resolveOrCreate: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<ResumeController>(ResumeController);
    resumeService = module.get(ResumeService);
    identityService = module.get(IdentityService);

    identityService.resolveOrCreate.mockResolvedValue(mockUser as any);
  });

  describe('list', () => {
    it('should delegate to service with query params', async () => {
      const query = { limit: 10, offset: 0 };
      const expected = { items: [mockResume], total: 1, limit: 10, offset: 0 };
      resumeService.listByUser.mockResolvedValue(expected);

      const result = await controller.list(mockPrincipal, query);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(resumeService.listByUser).toHaveBeenCalledWith('user-uuid-1', query);
      expect(result).toEqual(expected);
    });
  });

  describe('findOne', () => {
    it('should delegate to service', async () => {
      const expected = { ...mockResume, sections: [mockSection] };
      resumeService.findById.mockResolvedValue(expected);

      const result = await controller.findOne(mockPrincipal, 'resume-uuid-1');

      expect(resumeService.findById).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1');
      expect(result).toEqual(expected);
    });
  });

  describe('create', () => {
    it('should delegate to service with dto', async () => {
      const dto = { title: 'New Resume' };
      resumeService.create.mockResolvedValue(mockResume as any);

      const result = await controller.create(mockPrincipal, dto);

      expect(resumeService.create).toHaveBeenCalledWith('user-uuid-1', dto);
      expect(result).toEqual(mockResume);
    });
  });

  describe('update', () => {
    it('should delegate to service with id and dto', async () => {
      const dto = { title: 'Updated' };
      const updated = { ...mockResume, title: 'Updated' };
      resumeService.update.mockResolvedValue(updated as any);

      const result = await controller.update(mockPrincipal, 'resume-uuid-1', dto);

      expect(resumeService.update).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1', dto);
      expect(result.title).toBe('Updated');
    });
  });

  describe('setActive', () => {
    it('should delegate to service', async () => {
      const activated = { ...mockResume, isActive: true };
      resumeService.setActive.mockResolvedValue(activated as any);

      const result = await controller.setActive(mockPrincipal, 'resume-uuid-1');

      expect(resumeService.setActive).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1');
      expect(result.isActive).toBe(true);
    });
  });

  describe('delete', () => {
    it('should delegate to service', async () => {
      resumeService.delete.mockResolvedValue({ deleted: true });

      const result = await controller.delete(mockPrincipal, 'resume-uuid-1');

      expect(resumeService.delete).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1');
      expect(result).toEqual({ deleted: true });
    });
  });

  describe('createVersion', () => {
    it('should delegate to service with optional title', async () => {
      const versionDoc = { ...mockResume, id: 'version-uuid', title: 'v2' };
      resumeService.createVersion.mockResolvedValue(versionDoc as any);

      const result = await controller.createVersion(mockPrincipal, 'resume-uuid-1', 'v2');

      expect(resumeService.createVersion).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1', 'v2');
      expect(result.id).toBe('version-uuid');
    });
  });

  describe('listVersions', () => {
    it('should delegate to service', async () => {
      resumeService.listVersions.mockResolvedValue([mockResume] as any);

      const result = await controller.listVersions(mockPrincipal, 'resume-uuid-1');

      expect(resumeService.listVersions).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1');
      expect(result).toHaveLength(1);
    });
  });

  describe('revertToVersion', () => {
    it('should delegate to service', async () => {
      resumeService.revertToVersion.mockResolvedValue(mockResume as any);

      const result = await controller.revertToVersion(mockPrincipal, 'resume-uuid-1', 'version-uuid');

      expect(resumeService.revertToVersion).toHaveBeenCalledWith('resume-uuid-1', 'version-uuid', 'user-uuid-1');
      expect(result).toEqual(mockResume);
    });
  });

  describe('addSection', () => {
    it('should delegate to service with dto', async () => {
      const dto = { type: 'experience' as const, order: 0, content: { company: 'Acme' } };
      resumeService.addSection.mockResolvedValue(mockSection as any);

      const result = await controller.addSection(mockPrincipal, 'resume-uuid-1', dto);

      expect(resumeService.addSection).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1', dto);
      expect(result).toEqual(mockSection);
    });
  });

  describe('updateSection', () => {
    it('should delegate to service', async () => {
      const dto = { content: { company: 'New' } };
      const updatedSection = { ...mockSection, content: { company: 'New' } };
      resumeService.updateSection.mockResolvedValue(updatedSection as any);

      const result = await controller.updateSection(mockPrincipal, 'resume-uuid-1', 'section-uuid-1', dto);

      expect(resumeService.updateSection).toHaveBeenCalledWith('resume-uuid-1', 'section-uuid-1', 'user-uuid-1', dto);
      expect(result.content).toEqual({ company: 'New' });
    });
  });

  describe('removeSection', () => {
    it('should delegate to service', async () => {
      resumeService.removeSection.mockResolvedValue({ deleted: true });

      const result = await controller.removeSection(mockPrincipal, 'resume-uuid-1', 'section-uuid-1');

      expect(resumeService.removeSection).toHaveBeenCalledWith('resume-uuid-1', 'section-uuid-1', 'user-uuid-1');
      expect(result).toEqual({ deleted: true });
    });
  });

  describe('exportResume', () => {
    it('should delegate to service with export params', async () => {
      const exportResult = { jobId: 'job-1', status: 'pending' as const, resumeId: 'resume-uuid-1' };
      resumeService.triggerExport.mockResolvedValue(exportResult);

      const result = await controller.exportResume(mockPrincipal, 'resume-uuid-1', { templateId: 'tmpl', format: 'pdf' });

      expect(resumeService.triggerExport).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1', 'tmpl', 'pdf');
      expect(result).toEqual(exportResult);
    });

    it('should work with empty dto', async () => {
      const exportResult = { jobId: 'job-2', status: 'pending' as const, resumeId: 'resume-uuid-1' };
      resumeService.triggerExport.mockResolvedValue(exportResult);

      const result = await controller.exportResume(mockPrincipal, 'resume-uuid-1', {});

      expect(resumeService.triggerExport).toHaveBeenCalledWith('resume-uuid-1', 'user-uuid-1', undefined, undefined);
      expect(result.jobId).toBe('job-2');
    });
  });
});
