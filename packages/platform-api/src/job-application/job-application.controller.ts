import {
  Controller, Get, Post, Patch, Delete,
  Param, Body, Query, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { JobApplicationService } from './job-application.service';
import {
  CreatePostingDto,
  UpdatePostingDto,
  UpdateStatusDto,
  SearchPostingsDto,
  BulkUpdateStatusDto,
  BulkArchiveDto,
  ApplyDto,
  DeadlineQueryDto,
  AddTimelineNoteDto,
} from './dto';

@Controller('jobs')
@UseGuards(JwtAuthGuard)
export class JobApplicationController {
  constructor(
    private readonly jobService: JobApplicationService,
    private readonly identityService: IdentityService,
  ) {}

  // --- Posting CRUD ---

  @Get()
  async list(@Principal() principal: PrincipalType) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.listPostings(user.id);
  }

  @Get('search')
  async search(
    @Principal() principal: PrincipalType,
    @Query() query: SearchPostingsDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.search(user.id, query);
  }

  @Get('stats')
  async stats(@Principal() principal: PrincipalType) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.getStats(user.id);
  }

  @Get('deadlines')
  async deadlines(
    @Principal() principal: PrincipalType,
    @Query() query: DeadlineQueryDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.getUpcomingDeadlines(user.id, query.days ?? 7);
  }

  @Get(':id')
  async getOne(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.getPosting(id, user.id);
  }

  @Post()
  async createPosting(
    @Principal() principal: PrincipalType,
    @Body() dto: CreatePostingDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.createPosting(user.id, dto);
  }

  @Patch(':id')
  async updatePosting(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: UpdatePostingDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.updatePosting(id, user.id, dto);
  }

  @Delete(':id')
  async deletePosting(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.deletePosting(id, user.id);
  }

  // --- Status Machine ---

  @Patch(':id/status')
  async updateStatus(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: UpdateStatusDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.updateStatus(id, user.id, dto.status, dto.note);
  }

  // --- Application ---

  @Post(':id/apply')
  async apply(
    @Principal() principal: PrincipalType,
    @Param('id') postingId: string,
    @Body() dto: ApplyDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.apply(postingId, user.id, dto.resumeId, dto.coverLetterId);
  }

  // --- Timeline ---

  @Get(':id/timeline')
  async getTimeline(
    @Principal() principal: PrincipalType,
    @Param('id') postingId: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    // Verify ownership
    await this.jobService.getPosting(postingId, user.id);
    return this.jobService.getTimeline(postingId);
  }

  @Post(':id/timeline')
  async addTimelineNote(
    @Principal() principal: PrincipalType,
    @Param('id') postingId: string,
    @Body() dto: AddTimelineNoteDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    // Verify ownership
    await this.jobService.getPosting(postingId, user.id);
    return this.jobService.addTimelineNote(postingId, dto.content);
  }

  // --- Bookmarks ---

  @Post(':id/bookmark')
  async bookmark(
    @Principal() principal: PrincipalType,
    @Param('id') postingId: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.bookmark(user.id, postingId);
  }

  @Delete(':id/bookmark')
  async removeBookmark(
    @Principal() principal: PrincipalType,
    @Param('id') postingId: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.removeBookmark(user.id, postingId);
  }

  // --- Bulk Operations ---

  @Post('bulk/status')
  async bulkUpdateStatus(
    @Principal() principal: PrincipalType,
    @Body() dto: BulkUpdateStatusDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.bulkUpdateStatus(user.id, dto);
  }

  @Post('bulk/archive')
  async bulkArchive(
    @Principal() principal: PrincipalType,
    @Body() dto: BulkArchiveDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.jobService.archiveOld(user.id, dto.olderThanDays ?? 90);
  }
}
