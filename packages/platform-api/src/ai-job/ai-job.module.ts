import { Module } from '@nestjs/common';
import { AiJobService } from './ai-job.service';
import { AiJobController } from './ai-job.controller';
import { IdentityModule } from '../identity/identity.module';

@Module({
  imports: [IdentityModule],
  controllers: [AiJobController],
  providers: [AiJobService],
  exports: [AiJobService],
})
export class AiJobModule {}
