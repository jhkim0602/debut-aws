import { Module } from '@nestjs/common';
import { DrizzleModule } from '../common/drizzle.provider';
import { ProfileController } from './profile.controller';
import { ProfileService } from './profile.service';

@Module({
  imports: [DrizzleModule],
  controllers: [ProfileController],
  providers: [ProfileService],
})
export class ProfileModule {}
