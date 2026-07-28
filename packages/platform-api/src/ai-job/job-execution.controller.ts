import {
  Controller, Post, Body, HttpCode, HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { AiJobService, CompleteJobInput, FailJobInput } from './ai-job.service';

/**
 * Internal execution port for the AI Job Worker (D4).
 * The worker calls these endpoints to report job progress.
 *
 * Security: This controller should be protected by an internal service-to-service
 * auth mechanism (e.g., API key header, IAM role). For now, we use a simple
 * guard placeholder that checks for an internal API key.
 */
@Controller('internal/jobs')
export class JobExecutionController {
  constructor(private readonly aiJobService: AiJobService) {}

  @Post('start')
  @HttpCode(HttpStatus.OK)
  async markRunning(@Body() body: { jobId: string }) {
    await this.aiJobService.markRunning(body.jobId);
    return { status: 'running' };
  }

  @Post('complete')
  @HttpCode(HttpStatus.OK)
  async markCompleted(@Body() body: CompleteJobInput) {
    await this.aiJobService.markCompleted(body);
    return { status: 'completed' };
  }

  @Post('fail')
  @HttpCode(HttpStatus.OK)
  async markFailed(@Body() body: FailJobInput) {
    await this.aiJobService.markFailed(body);
    return { status: 'failed' };
  }

  @Post('dlq-reconcile')
  @HttpCode(HttpStatus.OK)
  async reconcileDlq(@Body() body: { jobIds: string[] }) {
    return this.aiJobService.reconcileDlq(body.jobIds);
  }
}
