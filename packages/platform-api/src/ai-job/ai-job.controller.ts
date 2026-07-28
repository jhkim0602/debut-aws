import {
  Controller, Get, Post, Patch,
  Param, Body, UseGuards, Query, HttpCode, HttpStatus,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { IdentityService } from '../identity/identity.service';
import { AiJobService, CreateJobInput } from './ai-job.service';

@Controller('ai-jobs')
@UseGuards(JwtAuthGuard)
export class AiJobController {
  constructor(
    private readonly aiJobService: AiJobService,
    private readonly identityService: IdentityService,
  ) {}

  @Post()
  async create(
    @Principal() principal: PrincipalType,
    @Body() body: {
      type: CreateJobInput['type'];
      input: Record<string, unknown>;
      idempotencyKey?: string;
    },
  ) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.aiJobService.create({
      userId: user.id,
      type: body.type,
      input: body.input,
      idempotencyKey: body.idempotencyKey,
    });
  }

  @Get()
  async list(@Principal() principal: PrincipalType, @Query('limit') limit?: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.aiJobService.listByUser(user.id, limit ? parseInt(limit, 10) : 20);
  }

  @Get(':id')
  async findOne(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.aiJobService.findById(id, user.id);
  }

  @Patch(':id/cancel')
  async cancel(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.aiJobService.cancel(id, user.id);
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  async retry(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    // Verify ownership
    await this.aiJobService.findById(id, user.id);
    await this.aiJobService.retry(id);
    return { message: 'Job queued for retry' };
  }
}
