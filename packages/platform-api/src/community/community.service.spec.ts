import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { CommunityService } from './community.service';
import { DRIZZLE } from '../common/drizzle.provider';

describe('CommunityService', () => {
  let service: CommunityService;
  let db: Record<string, jest.Mock>;

  const mockCommunity = {
    id: 'comm-uuid-1',
    ownerId: 'user-uuid-1',
    name: 'Test Community',
    slug: 'test-community',
    description: 'A test community',
    isPublic: true,
    createdAt: new Date('2026-01-01'),
  };

  const mockPost = {
    id: 'post-uuid-1',
    communityId: 'comm-uuid-1',
    authorId: 'user-uuid-1',
    title: 'Test Post',
    content: 'Post content',
    type: 'discussion',
    createdAt: new Date('2026-01-02'),
  };

  const mockComment = {
    id: 'comment-uuid-1',
    postId: 'post-uuid-1',
    authorId: 'user-uuid-1',
    content: 'Test comment',
    parentId: null,
    createdAt: new Date('2026-01-03'),
  };

  beforeEach(async () => {
    db = {
      select: jest.fn(),
      insert: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CommunityService,
        { provide: DRIZZLE, useValue: db },
      ],
    }).compile();

    service = module.get<CommunityService>(CommunityService);
  });

  describe('listPublic', () => {
    it('should return array of public communities', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([mockCommunity]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listPublic();

      expect(result).toEqual([mockCommunity]);
      expect(db.select).toHaveBeenCalled();
    });

    it('should return empty array when no public communities exist', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listPublic();

      expect(result).toEqual([]);
    });
  });

  describe('findBySlug', () => {
    it('should return community when found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockCommunity]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.findBySlug('test-community');

      expect(result).toEqual(mockCommunity);
    });

    it('should throw NotFoundException when community not found', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.findBySlug('nonexistent')).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException with correct message', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([undefined]),
      };
      db.select.mockReturnValue(selectChain);

      await expect(service.findBySlug('nonexistent')).rejects.toThrow('Community not found');
    });
  });

  describe('create', () => {
    it('should create and return a new community', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockCommunity]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.create('user-uuid-1', {
        name: 'Test Community',
        slug: 'test-community',
        description: 'A test community',
        isPublic: true,
      });

      expect(result).toEqual(mockCommunity);
      expect(db.insert).toHaveBeenCalled();
    });

    it('should create community with minimal data', async () => {
      const minimalCommunity = { ...mockCommunity, description: undefined };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([minimalCommunity]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.create('user-uuid-1', {
        name: 'Minimal Community',
        slug: 'minimal-community',
      });

      expect(result).toEqual(minimalCommunity);
    });
  });

  describe('listPosts', () => {
    it('should return posts for a community', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPost]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.listPosts('comm-uuid-1');

      expect(result).toEqual([mockPost]);
    });

    it('should respect custom limit parameter', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([mockPost]),
      };
      db.select.mockReturnValue(selectChain);

      await service.listPosts('comm-uuid-1', 5);

      expect(selectChain.limit).toHaveBeenCalledWith(5);
    });

    it('should use default limit of 20', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      await service.listPosts('comm-uuid-1');

      expect(selectChain.limit).toHaveBeenCalledWith(20);
    });
  });

  describe('createPost', () => {
    it('should create and return a new post', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockPost]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.createPost('comm-uuid-1', 'user-uuid-1', {
        title: 'Test Post',
        content: 'Post content',
        type: 'discussion',
      });

      expect(result).toEqual(mockPost);
      expect(db.insert).toHaveBeenCalled();
    });

    it('should create post without type', async () => {
      const postNoType = { ...mockPost, type: undefined };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([postNoType]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.createPost('comm-uuid-1', 'user-uuid-1', {
        title: 'Test Post',
        content: 'Post content',
      });

      expect(result).toEqual(postNoType);
    });
  });

  describe('addComment', () => {
    it('should create a top-level comment without parentId', async () => {
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([mockComment]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addComment('post-uuid-1', 'user-uuid-1', 'Test comment');

      expect(result).toEqual(mockComment);
      expect(insertChain.values).toHaveBeenCalledWith({
        postId: 'post-uuid-1',
        authorId: 'user-uuid-1',
        content: 'Test comment',
        parentId: undefined,
      });
    });

    it('should create a reply with parentId', async () => {
      const replyComment = { ...mockComment, parentId: 'comment-uuid-0' };
      const insertChain = {
        values: jest.fn().mockReturnThis(),
        returning: jest.fn().mockResolvedValue([replyComment]),
      };
      db.insert.mockReturnValue(insertChain);

      const result = await service.addComment('post-uuid-1', 'user-uuid-1', 'Reply', 'comment-uuid-0');

      expect(result).toEqual(replyComment);
      expect(insertChain.values).toHaveBeenCalledWith({
        postId: 'post-uuid-1',
        authorId: 'user-uuid-1',
        content: 'Reply',
        parentId: 'comment-uuid-0',
      });
    });
  });

  describe('getComments', () => {
    it('should return ordered comments for a post', async () => {
      const comments = [mockComment, { ...mockComment, id: 'comment-uuid-2' }];
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue(comments),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.getComments('post-uuid-1');

      expect(result).toEqual(comments);
      expect(result).toHaveLength(2);
    });

    it('should return empty array when no comments exist', async () => {
      const selectChain = {
        from: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockResolvedValue([]),
      };
      db.select.mockReturnValue(selectChain);

      const result = await service.getComments('post-uuid-1');

      expect(result).toEqual([]);
    });
  });
});
