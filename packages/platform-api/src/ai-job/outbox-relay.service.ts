import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq, and, lte } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { aiJobOutbox, aiJobs } from '@aws-debut/data-contracts';
import { SqsRelayService } from './sqs-relay.service';

const MAX_RELAY_BATCH = 10;
const MAX_RELAY_RETRIES = 5;

@Injectable()
export class OutboxRelayService {
  private readonly logger = new Logger(OutboxRelayService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly sqsRelay: SqsRelayService,
  ) {}

  /**
   * Process unpublished outbox entries.
   * Called by a scheduled task or on-demand after job creation.
   * Returns the number of entries successfully relayed.
   */
  async processOutbox(batchSize: number = MAX_RELAY_BATCH): Promise<number> {
    const entries = await this.db
      .select()
      .from(aiJobOutbox)
      .where(
        and(
          eq(aiJobOutbox.published, false),
          lte(aiJobOutbox.retryCount, MAX_RELAY_RETRIES),
        ),
      )
      .limit(batchSize);

    if (entries.length === 0) {
      return 0;
    }

    let successCount = 0;

    for (const entry of entries) {
      try {
        await this.sqsRelay.publish({
          jobId: entry.jobId,
          eventType: entry.eventType,
          payload: entry.payload as Record<string, unknown>,
          deduplicationId: entry.id,
        });

        // Mark as published and transition job to QUEUED
        await this.db
          .update(aiJobOutbox)
          .set({ published: true, publishedAt: new Date() })
          .where(eq(aiJobOutbox.id, entry.id));

        await this.db
          .update(aiJobs)
          .set({ status: 'queued', queuedAt: new Date() })
          .where(
            and(
              eq(aiJobs.id, entry.jobId),
              eq(aiJobs.status, 'queue_pending'),
            ),
          );

        successCount++;
      } catch (error) {
        this.logger.error(
          `Failed to relay outbox entry ${entry.id} for job ${entry.jobId}`,
          error instanceof Error ? error.stack : String(error),
        );

        // Increment retry count
        await this.db
          .update(aiJobOutbox)
          .set({ retryCount: entry.retryCount + 1 })
          .where(eq(aiJobOutbox.id, entry.id));
      }
    }

    this.logger.log(`Outbox relay: ${successCount}/${entries.length} entries published`);
    return successCount;
  }

  /**
   * Get count of unpublished entries (for health checks / monitoring).
   */
  async getBacklogCount(): Promise<number> {
    const result = await this.db
      .select()
      .from(aiJobOutbox)
      .where(eq(aiJobOutbox.published, false));
    return result.length;
  }
}
