import { Test, TestingModule } from '@nestjs/testing';
import { JobApplicationController } from './job-application.controller';
import { JobApplicationService } from './job-application.service';
import { IdentityService } from '../identity/identity.service';

describe('JobApplicationController', () => {
  let controller: JobApplicationController;
  let jobService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  beforeEach(async () => {
    jobService = {
      listPostings: jest.fn(),
      createPosting: jest.fn(),
      updateStatus: jest.fn(),
      apply: jest.fn(),
      bookmark: jest.fn(),
      removeBookmark: jest.fn(),
    };
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [JobApplicationController],
      providers: [
        { provide: JobApplicationService, useValue: jobService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<JobApplicationController>(JobApplicationController);
  });

  describe('list', () => {
    it('should resolve user and return postings', async () => {
      const postings = [{ id: 'j1', company: 'Acme', position: 'Engineer' }];
      jobService.listPostings.mockResolvedValue(postings);

      const result = await controller.list(mockPrincipal);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(jobService.listPostings).toHaveBeenCalledWith('user-id-1');
      expect(result).toEqual(postings);
    });
  });

  describe('createPosting', () => {
    it('should resolve user and create posting', async () => {
      const dto = { company: 'Acme', position: 'Engineer', url: 'https://acme.com/jobs/1' };
      const created = { id: 'j-new', ...dto };
      jobService.createPosting.mockResolvedValue(created);

      const result = await controller.createPosting(mockPrincipal, dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(jobService.createPosting).toHaveBeenCalledWith('user-id-1', dto);
      expect(result).toEqual(created);
    });
  });

  describe('updateStatus', () => {
    it('should resolve user and update posting status', async () => {
      const dto = { status: 'applied' as const };
      const updated = { id: 'j1', status: 'applied' };
      jobService.updateStatus.mockResolvedValue(updated);

      const result = await controller.updateStatus(mockPrincipal, 'j1', dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(jobService.updateStatus).toHaveBeenCalledWith('j1', 'user-id-1', 'applied');
      expect(result).toEqual(updated);
    });
  });

  describe('apply', () => {
    it('should call apply without identity resolution', async () => {
      const dto = { resumeId: 'r1', coverLetterId: 'cl1' };
      const applied = { id: 'app-1', postingId: 'j1' };
      jobService.apply.mockResolvedValue(applied);

      const result = await controller.apply('j1', dto);

      expect(identityService.resolveOrCreate).not.toHaveBeenCalled();
      expect(jobService.apply).toHaveBeenCalledWith('j1', 'r1', 'cl1');
      expect(result).toEqual(applied);
    });

    it('should call apply with optional fields undefined', async () => {
      const dto = {};
      const applied = { id: 'app-2', postingId: 'j2' };
      jobService.apply.mockResolvedValue(applied);

      const result = await controller.apply('j2', dto as any);

      expect(identityService.resolveOrCreate).not.toHaveBeenCalled();
      expect(jobService.apply).toHaveBeenCalledWith('j2', undefined, undefined);
      expect(result).toEqual(applied);
    });
  });

  describe('bookmark', () => {
    it('should resolve user and bookmark posting', async () => {
      const bookmarked = { userId: 'user-id-1', postingId: 'j1' };
      jobService.bookmark.mockResolvedValue(bookmarked);

      const result = await controller.bookmark(mockPrincipal, 'j1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(jobService.bookmark).toHaveBeenCalledWith('user-id-1', 'j1');
      expect(result).toEqual(bookmarked);
    });
  });

  describe('removeBookmark', () => {
    it('should resolve user and remove bookmark', async () => {
      jobService.removeBookmark.mockResolvedValue(undefined);

      const result = await controller.removeBookmark(mockPrincipal, 'j1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(jobService.removeBookmark).toHaveBeenCalledWith('user-id-1', 'j1');
      expect(result).toBeUndefined();
    });
  });
});
