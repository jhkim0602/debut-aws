import {
  Controller, Get, Post, Patch, Delete,
  Param, Body, Query, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { ResumeService } from './resume.service';
import { CreateResumeDto } from './dto/create-resume.dto';
import { UpdateResumeDto } from './dto/update-resume.dto';
import { CreateSectionDto } from './dto/create-section.dto';
import { UpdateSectionDto } from './dto/update-section.dto';
import { ExportResumeDto } from './dto/export-resume.dto';
import { ListResumesQueryDto } from './dto/list-resumes-query.dto';

@Controller('resumes')
@UseGuards(JwtAuthGuard)
export class ResumeController {
  constructor(
    private readonly resumeService: ResumeService,
    private readonly identityService: IdentityService,
  ) {}

  @Get()
  async list(@Principal() principal: PrincipalType, @Query() query: ListResumesQueryDto) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.listByUser(user.id, query);
  }

  @Get(':id')
  async findOne(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.findById(id, user.id);
  }

  @Post()
  async create(@Principal() principal: PrincipalType, @Body() dto: CreateResumeDto) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.create(user.id, dto);
  }

  @Patch(':id')
  async update(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: UpdateResumeDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.update(id, user.id, dto);
  }

  @Patch(':id/activate')
  async setActive(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.setActive(id, user.id);
  }

  @Delete(':id')
  async delete(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.delete(id, user.id);
  }

  // --- Version Management ---

  @Post(':id/versions')
  async createVersion(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body('title') title?: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.createVersion(id, user.id, title);
  }

  @Get(':id/versions')
  async listVersions(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.listVersions(id, user.id);
  }

  @Post(':id/revert/:versionId')
  async revertToVersion(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.revertToVersion(id, versionId, user.id);
  }

  // --- Section CRUD ---

  @Post(':id/sections')
  async addSection(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: CreateSectionDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.addSection(id, user.id, dto);
  }

  @Patch(':id/sections/:sectionId')
  async updateSection(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Param('sectionId') sectionId: string,
    @Body() dto: UpdateSectionDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.updateSection(id, sectionId, user.id, dto);
  }

  @Delete(':id/sections/:sectionId')
  async removeSection(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Param('sectionId') sectionId: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.removeSection(id, sectionId, user.id);
  }

  // --- Export ---

  @Post(':id/export')
  async exportResume(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: ExportResumeDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.resumeService.triggerExport(id, user.id, dto.templateId, dto.format);
  }
}
