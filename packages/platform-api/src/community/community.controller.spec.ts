import { Test, TestingModule } from '@nestjs/testing';
import { CommunityController } from './community.controller';
import { CommunityService } from './community.service';
import { IdentityService } from '../identity/identity.service';

describe('CommunityController', () => {
  let controller: CommunityController;
  let communityService: Record<string, jest.Mock>;
  let identityService: Record<string, jest.Mock>;

  const mockPrincipal = { sub: 'sub-123', email: 'test@example.com', cognitoUsername: 'testuser' };
  const mockUser = { id: 'user-id-1', cognitoSub: 'sub-123', email: 'test@example.com', displayName: 'testuser' };

  const mockCommunity = { id: 'comm-1', name: 'Test Community', slug: 'test-community', isPublic: true };
  const mockPost = { id: 'post-1', title: 'Test Post', content: 'Hello', authorId: 'user-id-1' };
  const mockComment = { id: 'comment-1', postId: 'post-1', content: 'Nice', authorId: 'user-id-1' };

  beforeEach(async () => {
    communityService = {
      listPublic: jest.fn().mockResolvedValue([mockCommunity]),
      findBySlug: jest.fn().mockResolvedValue(mockCommunity),
      create: jest.fn().mockResolvedValue(mockCommunity),
      listPosts: jest.fn().mockResolvedValue([mockPost]),
      createPost: jest.fn().mockResolvedValue(mockPost),
      addComment: jest.fn().mockResolvedValue(mockComment),
    };
    identityService = {
      resolveOrCreate: jest.fn().mockResolvedValue(mockUser),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [CommunityController],
      providers: [
        { provide: CommunityService, useValue: communityService },
        { provide: IdentityService, useValue: identityService },
      ],
    }).compile();

    controller = module.get<CommunityController>(CommunityController);
  });

  describe('list', () => {
    it('should call listPublic and return communities', async () => {
      const result = await controller.list();

      expect(result).toEqual([mockCommunity]);
      expect(communityService.listPublic).toHaveBeenCalled();
    });
  });

  describe('findBySlug', () => {
    it('should call findBySlug with slug param', async () => {
      const result = await controller.findBySlug('test-community');

      expect(result).toEqual(mockCommunity);
      expect(communityService.findBySlug).toHaveBeenCalledWith('test-community');
    });
  });

  describe('create', () => {
    it('should resolve identity first then call service create', async () => {
      const dto = { name: 'New Community', slug: 'new-community', description: 'A new one', isPublic: true };

      const result = await controller.create(mockPrincipal, dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(communityService.create).toHaveBeenCalledWith('user-id-1', dto);
      expect(result).toEqual(mockCommunity);
    });

    it('should propagate error if identity resolution fails', async () => {
      identityService.resolveOrCreate.mockRejectedValue(new Error('Identity error'));

      await expect(controller.create(mockPrincipal, { name: 'x', slug: 'x' })).rejects.toThrow('Identity error');
      expect(communityService.create).not.toHaveBeenCalled();
    });
  });

  describe('listPosts', () => {
    it('should use default limit of 20 when no limit provided', async () => {
      const result = await controller.listPosts('comm-1', undefined);

      expect(result).toEqual([mockPost]);
      expect(communityService.listPosts).toHaveBeenCalledWith('comm-1', 20);
    });

    it('should parse and use custom limit', async () => {
      const result = await controller.listPosts('comm-1', '10');

      expect(result).toEqual([mockPost]);
      expect(communityService.listPosts).toHaveBeenCalledWith('comm-1', 10);
    });
  });

  describe('createPost', () => {
    it('should resolve identity then call createPost with communityId, userId, and dto', async () => {
      const dto = { title: 'New Post', content: 'Post content', type: 'discussion' as const };

      const result = await controller.createPost(mockPrincipal, 'comm-1', dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(communityService.createPost).toHaveBeenCalledWith('comm-1', 'user-id-1', dto);
      expect(result).toEqual(mockPost);
    });

    it('should propagate error if identity resolution fails', async () => {
      identityService.resolveOrCreate.mockRejectedValue(new Error('Auth error'));

      await expect(controller.createPost(mockPrincipal, 'comm-1', { title: 'x', content: 'y' })).rejects.toThrow('Auth error');
      expect(communityService.createPost).not.toHaveBeenCalled();
    });
  });

  describe('addComment', () => {
    it('should resolve identity then call addComment with postId, userId, content, and parentId', async () => {
      const dto = { content: 'Great post!', parentId: 'parent-comment-1' };

      const result = await controller.addComment(mockPrincipal, 'post-1', dto);

      expect(identityService.resolveOrCreate).toHaveBeenCalledWith(mockPrincipal);
      expect(communityService.addComment).toHaveBeenCalledWith('post-1', 'user-id-1', 'Great post!', 'parent-comment-1');
      expect(result).toEqual(mockComment);
    });

    it('should pass undefined parentId when not provided', async () => {
      const dto = { content: 'Top-level comment' };

      await controller.addComment(mockPrincipal, 'post-1', dto);

      expect(communityService.addComment).toHaveBeenCalledWith('post-1', 'user-id-1', 'Top-level comment', undefined);
    });
  });
});
