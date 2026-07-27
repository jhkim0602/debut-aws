import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, and, desc } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { communities, communityPosts, communityComments } from '@aws-debut/data-contracts';

@Injectable()
export class CommunityService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listPublic() {
    return this.db
      .select()
      .from(communities)
      .where(eq(communities.isPublic, true))
      .orderBy(desc(communities.createdAt));
  }

  async findBySlug(slug: string) {
    const [community] = await this.db
      .select()
      .from(communities)
      .where(eq(communities.slug, slug))
      .limit(1);

    if (!community) throw new NotFoundException('Community not found');
    return community;
  }

  async create(ownerId: string, data: { name: string; slug: string; description?: string; isPublic?: boolean }) {
    const [community] = await this.db
      .insert(communities)
      .values({ ownerId, ...data })
      .returning();

    return community;
  }

  async listPosts(communityId: string, limit = 20) {
    return this.db
      .select()
      .from(communityPosts)
      .where(eq(communityPosts.communityId, communityId))
      .orderBy(desc(communityPosts.createdAt))
      .limit(limit);
  }

  async createPost(communityId: string, authorId: string, data: { title: string; content: string; type?: 'discussion' | 'question' | 'announcement' | 'resource' }) {
    const [post] = await this.db
      .insert(communityPosts)
      .values({ communityId, authorId, ...data })
      .returning();

    return post;
  }

  async addComment(postId: string, authorId: string, content: string, parentId?: string) {
    const [comment] = await this.db
      .insert(communityComments)
      .values({ postId, authorId, content, parentId })
      .returning();

    return comment;
  }

  async getComments(postId: string) {
    return this.db
      .select()
      .from(communityComments)
      .where(eq(communityComments.postId, postId))
      .orderBy(communityComments.createdAt);
  }
}
