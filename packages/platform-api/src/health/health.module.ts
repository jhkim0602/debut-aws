import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { DrizzleModule } from '../common/drizzle.provider';
import { HealthController } from './health.controller';

@Module({
  imports: [TerminusModule, DrizzleModule],
  controllers: [HealthController],
})
export class HealthModule {}
