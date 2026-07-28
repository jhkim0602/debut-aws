import {
  Controller, Get, Post, Patch, Delete,
  Param, Body, Query, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { CoverLetterService } from './cover-letter.service';
import {
  CreateCoverLetterDto,
  UpdateCoverLetterDto,
  AddCoverLetterItemDto,
  UpdateCoverLetterItemDto,
  GenerateCoverLetterDto,
  ListCoverLettersQueryDto,
} from './cover-letter.dto';

@Controller('cover-letters')
@UseGuards(JwtAuthGuard)
export class CoverLetterController {
  constructor(
    private readonly coverLetterService: CoverLetterService,
    private readonly identityService: IdentityService,
  ) {}

  @Get()
  async list(@Principal() principal: PrincipalType, @Query() query: ListCoverLettersQueryDto) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.listByUser(user.id, query);
  }

  @Get(':id')
  async findOne(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.findById(id, user.id);
  }

  @Post()
  async create(@Principal() principal: PrincipalType, @Body() dto: CreateCoverLetterDto) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.create(user.id, dto);
  }

  @Patch(':id')
  async update(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: UpdateCoverLetterDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.update(id, user.id, dto);
  }

  @Patch(':id/complete')
  async complete(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.complete(id, user.id);
  }

  @Patch(':id/revert-to-draft')
  async revertToDraft(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.revertToDraft(id, user.id);
  }

  @Post(':id/duplicate')
  async duplicate(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.duplicate(id, user.id);
  }

  @Post(':id/items')
  async addItem(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Body() dto: AddCoverLetterItemDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.addItem(id, user.id, dto);
  }

  @Patch(':id/items/:itemId')
  async updateItem(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateCoverLetterItemDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.updateItem(itemId, id, user.id, dto);
  }

  @Delete(':id/items/:itemId')
  async deleteItem(
    @Principal() principal: PrincipalType,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.deleteItem(itemId, id, user.id);
  }

  @Delete(':id')
  async delete(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.delete(id, user.id);
  }

  @Post('generate')
  async generate(@Principal() principal: PrincipalType, @Body() dto: GenerateCoverLetterDto) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.requestGeneration(user.id, dto);
  }
}
