import {
  Controller, Get, Post,
  Param, Body, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { WorkspaceService } from './workspace.service';
import { CreateWorkspaceDto } from './dto/create-workspace.dto';
import { CreateDocumentDto } from './dto/create-document.dto';
import { AddMemberDto } from './dto/add-member.dto';

@Controller('workspaces')
@UseGuards(JwtAuthGuard)
export class WorkspaceController {
  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly identityService: IdentityService,
  ) {}

  @Get()
  async list(@Principal() principal: PrincipalType) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.workspaceService.listByUser(user.id);
  }

  @Post()
  async create(
    @Principal() principal: PrincipalType,
    @Body() dto: CreateWorkspaceDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.workspaceService.create(user.id, dto.name, dto.type);
  }

  @Get(':id/documents')
  async getDocuments(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.workspaceService.getDocuments(id, user.id);
  }

  @Post(':id/documents')
  async createDocument(
    @Principal() principal: PrincipalType,
    @Param('id') workspaceId: string,
    @Body() dto: CreateDocumentDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.workspaceService.createDocument(workspaceId, user.id, dto.title, dto.contentType);
  }

  @Post(':id/members')
  async addMember(
    @Principal() principal: PrincipalType,
    @Param('id') workspaceId: string,
    @Body() dto: AddMemberDto,
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.workspaceService.addMember(workspaceId, user.id, dto.userId, dto.role);
  }
}
