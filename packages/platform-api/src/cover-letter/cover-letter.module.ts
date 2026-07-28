import { Module } from '@nestjs/common';
import { CoverLetterService } from './cover-letter.service';
import { CoverLetterController } from './cover-letter.controller';
import { IdentityModule } from '../identity/identity.module';
import { AiJobModule } from '../ai-job/ai-job.module';

@Module({
  imports: [IdentityModule, AiJobModule],
  controllers: [CoverLetterController],
  providers: [CoverLetterService],
  exports: [CoverLetterService],
})
export class CoverLetterModule {}
