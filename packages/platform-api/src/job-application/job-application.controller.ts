import {
  Controller, Get, Post, Patch, Delete,
  Param, Body, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { JobApplicationService } from './job-application.service';
import { CreatePostingDto } from './dto/create-posting.dto';
import { UpdateStatusDto } from './dto/update-status.dto';
import { ApplyJobDto } from './dto/apply-job.dto';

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
    @Body() dto: CreatePostingDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.createPosting(user.id, dto);
  }

  @Patch(':id/status')
  async updateStatus(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: UpdateStatusDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.updateStatus(id, user.id, dto.status);
  }

  @Post(':id/apply')
  async apply(
    @Param('id') postingId: string,
    @Body() dto: ApplyJobDto,
  ) {
    return this.jobService.apply(postingId, dto.resumeId, dto.coverLetterId);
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
