import { Controller, Get, Patch, Param, UseGuards, Query } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { NotificationService } from './notification.service';
import { IdentityService } from '../identity/identity.service';

@Controller('notifications')
@UseGuards(JwtAuthGuard)
export class NotificationController {
  constructor(
    private readonly notificationService: NotificationService,
    private readonly identityService: IdentityService,
  ) {}

  @Get()
  async list(@Principal() principal: PrincipalType, @Query('limit') limit?: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.notificationService.listForUser(user.id, limit ? parseInt(limit, 10) : 50);
  }

  @Patch(':id/read')
  async markRead(@Principal() principal: PrincipalType, @Param('id') id: string) {
    const user = await this.identityService.resolveOrCreate(principal);
    return this.notificationService.markAsRead(id, user.id);
  }

  @Patch('read-all')
  async markAllRead(@Principal() principal: PrincipalType) {
    const user = await this.identityService.resolveOrCreate(principal);
    await this.notificationService.markAllAsRead(user.id);
    return { success: true };
  }
}
