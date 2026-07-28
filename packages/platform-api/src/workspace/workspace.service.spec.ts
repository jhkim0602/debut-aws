import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { WorkspaceService } from './workspace.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('WorkspaceService', () => {
  let service: WorkspaceService;
  let db: Record<string, jest.Mock>;

  const mockWorkspace = {
    id: 'ws-uuid-1',
    ownerId: 'user-uuid-1',
    name: 'My Workspace',
    type: 'personal',
    createdAt: new Date('2026-01-01'),
  };

  const mockMembership = {
    workspaceId: 'ws-uuid-1',
    userId: 'user-uuid-1',
    role: 'owner',
  };

  const mockDocument = {
    id: 'doc-uuid-1',
    workspaceId: 'ws-uuid-1',
    title: 'Test Document',
    contentType: 'markdown',
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkspaceService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<WorkspaceService>(WorkspaceService);
  });

  describe('listByUser', () => {
    it('should return empty array when user has no memberships', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual([]);
    });

    it('should return workspaces for a member', async () => {
      // First select: memberships
      const membershipChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockMembership]),
      };
      // Second select: workspaces
      const workspaceChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockWorkspace]),
      };
      db.select
        .mockReturnValueOnce(membershipChain)
        .mockReturnValueOnce(workspaceChain);

      const result = await service.listByUser('user-uuid-1');

      expect(result).toEqual([mockWorkspace]);
    });

    it('should query workspaces table after finding memberships', async () => {
      const membershipChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockMembership]),
      };
      const workspaceChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockWorkspace]),
      };
      db.select
        .mockReturnValueOnce(membershipChain)
        .mockReturnValueOnce(workspaceChain);

      await service.listByUser('user-uuid-1');

      expect(db.select).toHaveBeenCalledTimes(2);
    });
  });

  describe('create', () => {
    it('should create workspace and add owner as member', async () => {
      // First insert: workspace
      db.insert.mockReturnValueOnce({
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockWorkspace]),
      });
      // Second insert: member
      db.insert.mockReturnValueOnce({
        values: jest.fn().mockResolvedValue(undefined),
      });

      const result = await service.create('user-uuid-1', 'My Workspace', 'personal');

      expect(result).toEqual(mockWorkspace);
      expect(db.insert).toHaveBeenCalledTimes(2);
    });

    it('should default type to personal', async () => {
      db.insert.mockReturnValueOnce({
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockWorkspace]),
      });
      db.insert.mockReturnValueOnce({
        values: jest.fn().mockResolvedValue(undefined),
      });

      const result = await service.create('user-uuid-1', 'My Workspace');

      expect(result).toEqual(mockWorkspace);
    });

    it('should create team workspace when type specified', async () => {
      const teamWorkspace = { ...mockWorkspace, type: 'team' };
      db.insert.mockReturnValueOnce({
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([teamWorkspace]),
      });
      db.insert.mockReturnValueOnce({
        values: jest.fn().mockResolvedValue(undefined),
      });

      const result = await service.create('user-uuid-1', 'Team Workspace', 'team');

      expect(result).toEqual(teamWorkspace);
    });
  });

  describe('getDocuments', () => {
    it('should return documents when user is a member', async () => {
      // assertMember select
      const memberCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockMembership]),
      };
      // documents select
      const docsChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockResolvedValue([mockDocument]),
      };
      db.select
        .mockReturnValueOnce(memberCheckChain)
        .mockReturnValueOnce(docsChain);

      const result = await service.getDocuments('ws-uuid-1', 'user-uuid-1');

      expect(result).toEqual([mockDocument]);
    });

    it('should throw ForbiddenException when user is not a member', async () => {
      const memberCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(memberCheckChain);

      await expect(service.getDocuments('ws-uuid-1', 'stranger')).rejects.toThrow(ForbiddenException);
    });

    it('should throw with correct message when not a member', async () => {
      const memberCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(memberCheckChain);

      await expect(service.getDocuments('ws-uuid-1', 'stranger')).rejects.toThrow('Not a workspace member');
    });
  });

  describe('createDocument', () => {
    it('should create document when user is a member', async () => {
      // assertMember select
      const memberCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockMembership]),
      };
      db.select.mockReturnValue(memberCheckChain);

      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockDocument]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.createDocument('ws-uuid-1', 'user-uuid-1', 'Test Document', 'markdown');

      expect(result).toEqual(mockDocument);
    });

    it('should throw ForbiddenException when user is not a member', async () => {
      const memberCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(memberCheckChain);

      await expect(
        service.createDocument('ws-uuid-1', 'stranger', 'Doc', 'markdown'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('addMember', () => {
    it('should add member when requester is owner', async () => {
      // assertOwner -> assertMember select
      const ownerCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockMembership]),
      };
      db.select.mockReturnValue(ownerCheckChain);

      const newMember = { workspaceId: 'ws-uuid-1', userId: 'user-uuid-2', role: 'editor' };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        onConflictDoNothing: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([newMember]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addMember('ws-uuid-1', 'user-uuid-1', 'user-uuid-2', 'editor');

      expect(result).toEqual(newMember);
    });

    it('should throw ForbiddenException when requester is not a member', async () => {
      const memberCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(memberCheckChain);

      await expect(
        service.addMember('ws-uuid-1', 'stranger', 'user-uuid-2', 'editor'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException when requester is member but not owner', async () => {
      const editorMembership = { ...mockMembership, role: 'editor' };
      const memberCheckChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([editorMembership]),
      };
      db.select.mockReturnValue(memberCheckChain);

      await expect(
        service.addMember('ws-uuid-1', 'user-uuid-1', 'user-uuid-2', 'editor'),
      ).rejects.toThrow('Not workspace owner');
    });
  });
});
