import {
  Controller, Get, Post,
  Param, Body, UseGuards, Query,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { CommunityService } from './community.service';

@Controller('communities')
export class CommunityController {
  constructor(
    private readonly communityService: CommunityService,
    private readonly identityService: IdentityService,
  ) {}

  @Get()
  async list() {
    return this.communityService.listPublic();
  }

  @Get(':slug')
  async findBySlug(@Param('slug') slug: string) {
    return this.communityService.findBySlug(slug);
  }

  @Post()
  @UseGuards(JwtAuthGuard)
  async create(
    @Principal() principal: PrincipalType,
    @Body() body: { name: string; slug: string; description?: string; isPublic?: boolean },
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.communityService.create(user.id, body);
  }

  @Get(':id/posts')
  async listPosts(@Param('id') id: string, @Query('limit') limit?: string) {
    return this.communityService.listPosts(id, limit ? parseInt(limit, 10) : 20);
  }

  @Post(':id/posts')
  @UseGuards(JwtAuthGuard)
  async createPost(
    @Principal() principal: PrincipalType,
    @Param('id') communityId: string,
    @Body() body: { title: string; content: string; type?: 'discussion' | 'question' | 'announcement' | 'resource' },
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.communityService.createPost(communityId, user.id, body);
  }

  @Post('posts/:postId/comments')
  @UseGuards(JwtAuthGuard)
  async addComment(
    @Principal() principal: PrincipalType,
    @Param('postId') postId: string,
    @Body() body: { content: string; parentId?: string },
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.communityService.addComment(postId, user.id, body.content, body.parentId);
  }
}
