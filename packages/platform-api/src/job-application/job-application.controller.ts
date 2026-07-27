import {
  Controller, Get, Post, Patch, Delete,
  Param, Body, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { JobApplicationService } from './job-application.service';

@Controller('jobs')
@UseGuards(JwtAuthGuard)
export class JobApplicationController {
  constructor(
    private readonly jobService: JobApplicationService,
    private readonly identityService: IdentityService,
  ) {}

  @Get()
  async list(@Principal() principal: PrincipalType) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.listPostings(user.id);
  }

  @Post()
  async createPosting(
    @Principal() principal: PrincipalType,
    @Body() body: { company: string; position: string; url: string; deadline?: string },
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.createPosting(user.id, body);
  }

  @Patch(':id/status')
  async updateStatus(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body('status') status: 'bookmarked' | 'applying' | 'applied' | 'interview' | 'offered' | 'rejected' | 'accepted',
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.updateStatus(id, user.id, status);
  }

  @Post(':id/apply')
  async apply(
    @Param('id') postingId: string,
    @Body() body: { resumeId?: string; coverLetterId?: string },
  ) {
    return this.jobService.apply(postingId, body.resumeId, body.coverLetterId);
  }

  @Post(':id/bookmark')
  async bookmark(@Principal() principal: PrincipalType, @Param('id') postingId: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.bookmark(user.id, postingId);
  }

  @Delete(':id/bookmark')
  async removeBookmark(@Principal() principal: PrincipalType, @Param('id') postingId: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.removeBookmark(user.id, postingId);
  }
}
