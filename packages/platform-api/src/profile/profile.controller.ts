import { Controller, Get, Patch, Body, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/auth.guard';
import { Principal } from '../auth/principal.decorator';
import { Principal as PrincipalType } from '../auth/jwt.strategy';
import { ProfileService } from './profile.service';
import { UpdateProfileDto } from './update-profile.dto';

@Controller('profile')
@UseGuards(JwtAuthGuard)
export class ProfileController {
  constructor(private readonly profileService: ProfileService) {}

  @Get()
  getProfile(@Principal() principal: PrincipalType) {
    return this.profileService.findOrCreate(principal);
  }

  @Patch()
  updateProfile(
    @Principal() principal: PrincipalType,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.profileService.update(principal.sub, dto);
  }
}
