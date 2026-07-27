import { Inject, Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { eq, and } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { workspaces, workspaceMembers, workspaceDocuments } from '@aws-debut/data-contracts';

@Injectable()
export class WorkspaceService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async listByUser(userId: string) {
    const memberships = await this.db
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, userId));

    if (memberships.length === 0) return [];

    const workspaceIds = memberships.map(m => m.workspaceId);
    return this.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, workspaceIds[0]));
  }

  async create(ownerId: string, name: string, type: 'personal' | 'team' = 'personal') {
    const [workspace] = await this.db
      .insert(workspaces)
      .values({ ownerId, name, type })
      .returning();

    await this.db
      .insert(workspaceMembers)
      .values({ workspaceId: workspace.id, userId: ownerId, role: 'owner' as const });

    return workspace;
  }

  async getDocuments(workspaceId: string, userId: string) {
    await this.assertMember(workspaceId, userId);

    return this.db
      .select()
      .from(workspaceDocuments)
      .where(eq(workspaceDocuments.workspaceId, workspaceId));
  }

  async createDocument(workspaceId: string, userId: string, title: string, contentType: string) {
    await this.assertMember(workspaceId, userId);

    const [doc] = await this.db
      .insert(workspaceDocuments)
      .values({ workspaceId, title, contentType })
      .returning();

    return doc;
  }

  async addMember(workspaceId: string, requesterId: string, newUserId: string, role: 'owner' | 'editor' | 'viewer' = 'editor') {
    await this.assertOwner(workspaceId, requesterId);

    const [member] = await this.db
      .insert(workspaceMembers)
      .values({ workspaceId, userId: newUserId, role })
      .onConflictDoNothing()
      .returning();

    return member;
  }

  private async assertMember(workspaceId: string, userId: string) {
    const [member] = await this.db
      .select()
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
      .limit(1);

    if (!member) throw new ForbiddenException('Not a workspace member');
    return member;
  }

  private async assertOwner(workspaceId: string, userId: string) {
    const member = await this.assertMember(workspaceId, userId);
    if (member.role !== 'owner') throw new ForbiddenException('Not workspace owner');
  }
}
