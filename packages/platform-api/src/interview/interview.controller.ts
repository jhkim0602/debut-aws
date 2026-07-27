import {
  Controller, Get, Post, Patch,
  Param, Body, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { InterviewService } from './interview.service';

@Controller('interviews')
@UseGuards(JwtAuthGuard)
export class InterviewController {
  constructor(
    private readonly interviewService: InterviewService,
    private readonly identityService: IdentityService,
  ) {}

  @Get()
  async list(@Principal() principal: PrincipalType) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.interviewService.listSessions(user.id);
  }

  @Post()
  async create(
    @Principal() principal: PrincipalType,
    @Body() body: { type: 'behavioral' | 'technical' | 'portfolio'; config: Record<string, unknown> },
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.interviewService.createSession(user.id, body.type, body.config);
  }

  @Get(':id')
  async getSession(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.interviewService.getSession(id, user.id);
  }

  @Get(':id/report')
  async getReport(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.interviewService.getReport(id, user.id);
  }

  @Patch(':id/cancel')
  async cancel(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.interviewService.cancelSession(id, user.id);
  }
}
