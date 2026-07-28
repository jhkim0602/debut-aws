import { Module } from '@nestjs/common';
import { AiJobService } from './ai-job.service';
import { AiJobController } from './ai-job.controller';
import { JobExecutionController } from './job-execution.controller';
import { SqsRelayService } from './sqs-relay.service';
import { OutboxRelayService } from './outbox-relay.service';
import { IdentityModule } from '../identity/identity.module';

@Module({
  imports: [IdentityModule],
  controllers: [AiJobController, JobExecutionController],
  providers: [AiJobService, SqsRelayService, OutboxRelayService],
  exports: [AiJobService],
})
export class AiJobModule {}
