import {
  Controller, Get, Post, Patch, Delete,
  Param, Body, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { CoverLetterService } from './cover-letter.service';
import { CreateCoverLetterDto } from './dto/create-cover-letter.dto';

@Controller('cover-letters')
@UseGuards(JwtAuthGuard)
export class CoverLetterController {
  constructor(
    private readonly coverLetterService: CoverLetterService,
    private readonly identityService: IdentityService,
  ) {}

  @Get()
  async list(@Principal() principal: PrincipalType) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.listByUser(user.id);
  }

  @Get(':id')
  async findOne(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.findById(id, user.id);
  }

  @Post()
  async create(
    @Principal() principal: PrincipalType,
    @Body() dto: CreateCoverLetterDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.create(user.id, dto.title, dto.targetPostingId);
  }

  @Patch(':id/complete')
  async complete(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.complete(id, user.id);
  }

  @Delete(':id')
  async delete(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.coverLetterService.delete(id, user.id);
  }
}
