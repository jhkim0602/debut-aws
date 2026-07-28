import { Test, TestingModule } from '@nestjs/testing';
import { WorkspaceController } from './workspace.controller';
import { WorkspaceService } from './workspace.service';
import { IdentityService } from '../identity/identity.service';

describe('WorkspaceController', () => {
  let controller: WorkspaceController;
  let workspaceService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  const mockWorkspace = { id: 'ws-1', name: 'My Workspace', type: 'personal', ownerId: 'user-id-1' };
  const mockDocument = { id: 'doc-1', workspaceId: 'ws-1', title: 'Untitled', contentType: 'markdown' };
  const mockMember = { workspaceId: 'ws-1', userId: 'user-id-2', role: 'editor' };

  beforeEach(async () => {
    workspaceService = {
      listByUser: jest.fn().mockResolvedValue([mockWorkspace]),
      create: jest.fn().mockResolvedValue(mockWorkspace),
      getDocuments: jest.fn().mockResolvedValue([mockDocument]),
      createDocument: jest.fn().mockResolvedValue(mockDocument),
      addMember: jest.fn().mockResolvedValue(mockMember),
    };
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [WorkspaceController],
      providers: [
        { provide: WorkspaceService, useValue: workspaceService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<WorkspaceController>(WorkspaceController);
  });

  describe('list', () => {
    it('should resolve identity and list workspaces by user', async () => {
      const result = await controller.list(mockPrincipal);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(workspaceService.listByUser).toHaveBeenCalledWith('user-id-1');
      expect(result).toEqual([mockWorkspace]);
    });

    it('should propagate error if identity resolution fails', async () => {
      identityService.resolveOrCreate.mockRejectedValue(new Error('Auth error'));

      await expect(controller.list(mockPrincipal)).rejects.toThrow('Auth error');
      expect(workspaceService.listByUser).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('should resolve identity and create workspace with type', async () => {
      const dto = { name: 'Team Workspace', type: 'team' as const };

      const result = await controller.create(mockPrincipal, dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(workspaceService.create).toHaveBeenCalledWith('user-id-1', 'Team Workspace', 'team');
      expect(result).toEqual(mockWorkspace);
    });

    it('should pass undefined type when not provided', async () => {
      const dto = { name: 'Personal Workspace' };

      await controller.create(mockPrincipal, dto);

      expect(workspaceService.create).toHaveBeenCalledWith('user-id-1', 'Personal Workspace', undefined);
    });

    it('should propagate error if create fails', async () => {
      workspaceService.create.mockRejectedValue(new Error('Duplicate name'));

      await expect(controller.create(mockPrincipal, { name: 'x' })).rejects.toThrow('Duplicate name');
    });
  });

  describe('getDocuments', () => {
    it('should resolve identity and get documents for workspace', async () => {
      const result = await controller.getDocuments(mockPrincipal, 'ws-1');

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(workspaceService.getDocuments).toHaveBeenCalledWith('ws-1', 'user-id-1');
      expect(result).toEqual([mockDocument]);
    });
  });

  describe('createDocument', () => {
    it('should resolve identity and create document in workspace', async () => {
      const dto = { title: 'New Doc', contentType: 'markdown' };

      const result = await controller.createDocument(mockPrincipal, 'ws-1', dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(workspaceService.createDocument).toHaveBeenCalledWith('ws-1', 'user-id-1', 'New Doc', 'markdown');
      expect(result).toEqual(mockDocument);
    });

    it('should propagate error if createDocument fails', async () => {
      workspaceService.createDocument.mockRejectedValue(new Error('Workspace not found'));

      await expect(controller.createDocument(mockPrincipal, 'ws-999', { title: 'x', contentType: 'md' }))
        .rejects.toThrow('Workspace not found');
    });
  });

  describe('addMember', () => {
    it('should resolve identity and add member with role', async () => {
      const dto = { userId: 'user-id-2', role: 'editor' as const };

      const result = await controller.addMember(mockPrincipal, 'ws-1', dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(workspaceService.addMember).toHaveBeenCalledWith('ws-1', 'user-id-1', 'user-id-2', 'editor');
      expect(result).toEqual(mockMember);
    });

    it('should pass undefined role when not provided', async () => {
      const dto = { userId: 'user-id-3' };

      await controller.addMember(mockPrincipal, 'ws-1', dto);

      expect(workspaceService.addMember).toHaveBeenCalledWith('ws-1', 'user-id-1', 'user-id-3', undefined);
    });
  });
});
