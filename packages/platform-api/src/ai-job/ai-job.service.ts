import { Inject, Injectable, Logger, NotFoundException, ConflictException } from '@nestjs/common';
import { eq, and, desc, sql } from 'drizzle-orm';
import { DRIZZLE, DrizzleDB } from '../common/drizzle.provider';
import { aiJobs, aiJobOutbox, aiJobResults } from '@aws-debut/data-contracts';
import {
  JobStatus,
  isValidTransition,
  isCancellableStatus,
  isTerminalStatus,
  InvalidStateTransitionError,
} from './job-state-machine';
import { OutboxRelayService } from './outbox-relay.service';

export interface CreateJobInput {
  userId: string;
  type: 'resume_tailor' | 'cover_letter_generate' | 'interview_feedback' | 'portfolio_generate' | 'content_enrich';
  input: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface CompleteJobInput {
  jobId: string;
  output: Record<string, unknown>;
  resultType?: string;
}

export interface FailJobInput {
  jobId: string;
  error: { code: string; message: string; details?: unknown };
}

@Injectable()
export class AiJobService {
  private readonly logger = new Logger(AiJobService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly outboxRelay: OutboxRelayService,
  ) {}

  /**
   * Create a new job with transactional outbox entry.
   * Idempotency: if a job with the same idempotency key exists and is not terminal,
   * return the existing job instead of creating a duplicate.
   */
  async create(data: CreateJobInput) {
    // Idempotency check
    if (data.idempotencyKey) {
      const existing = await this.findByIdempotencyKey(data.idempotencyKey, data.userId);
      if (existing && !isTerminalStatus(existing.status as JobStatus)) {
        return existing;
      }
    }

    // Insert job + outbox entry in same transaction
    const result = await this.db.transaction(async (tx) => {
      const [job] = await tx
        .insert(aiJobs)
        .values({
          userId: data.userId,
          type: data.type,
          status: 'queue_pending',
          input: data.input,
          idempotencyKey: data.idempotencyKey,
        })
        .returning();

      await tx.insert(aiJobOutbox).values({
        jobId: job.id,
        eventType: 'job.created',
        payload: {
          jobId: job.id,
          type: job.type,
          userId: job.userId,
          input: job.input,
        },
      });

      return job;
    });

    // Attempt immediate relay (best-effort; background poller catches failures)
    try {
      await this.outboxRelay.processOutbox(1);
    } catch (error) {
      this.logger.warn(`Immediate relay failed for job ${result.id}, will retry via poller`);
    }

    return result;
  }

  /**
   * Find a job by ID, scoped to user.
   */
  async findById(id: string, userId: string) {
    const [job] = await this.db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.id, id), eq(aiJobs.userId, userId)))
      .limit(1);

    if (!job) throw new NotFoundException('Job not found');
    return job;
  }

  /**
   * Find a job by ID without user scope (for internal/worker use).
   */
  async findByIdInternal(id: string) {
    const [job] = await this.db
      .select()
      .from(aiJobs)
      .where(eq(aiJobs.id, id))
      .limit(1);

    if (!job) throw new NotFoundException('Job not found');
    return job;
  }

  /**
   * Find job by idempotency key for a specific user.
   */
  async findByIdempotencyKey(key: string, userId: string) {
    const [job] = await this.db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.idempotencyKey, key), eq(aiJobs.userId, userId)))
      .limit(1);
    return job ?? null;
  }

  /**
   * List jobs for a user, most recent first.
   */
  async listByUser(userId: string, limit = 20) {
    return this.db
      .select()
      .from(aiJobs)
      .where(eq(aiJobs.userId, userId))
      .orderBy(desc(aiJobs.createdAt))
      .limit(limit);
  }

  /**
   * Transition job to RUNNING (worker picks up).
   * Uses Compare-And-Set (CAS) on version to prevent concurrent transitions.
   */
  async markRunning(jobId: string): Promise<void> {
    const job = await this.findByIdInternal(jobId);
    this.assertTransition(job.id, job.status as JobStatus, 'running');

    const [updated] = await this.db
      .update(aiJobs)
      .set({
        status: 'running',
        startedAt: new Date(),
        attempts: sql`${aiJobs.attempts} + 1`,
        version: sql`${aiJobs.version} + 1`,
      })
      .where(
        and(
          eq(aiJobs.id, jobId),
          eq(aiJobs.version, job.version),
        ),
      )
      .returning();

    if (!updated) {
      throw new ConflictException(`CAS conflict: job ${jobId} was modified concurrently`);
    }
  }

  /**
   * Mark job as completed with output data.
   * Optionally stores a result record.
   */
  async markCompleted(input: CompleteJobInput): Promise<void> {
    const job = await this.findByIdInternal(input.jobId);
    this.assertTransition(job.id, job.status as JobStatus, 'completed');

    await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(aiJobs)
        .set({
          status: 'completed',
          output: input.output,
          completedAt: new Date(),
          version: sql`${aiJobs.version} + 1`,
        })
        .where(
          and(
            eq(aiJobs.id, input.jobId),
            eq(aiJobs.version, job.version),
          ),
        )
        .returning();

      if (!updated) {
        throw new ConflictException(`CAS conflict: job ${input.jobId} was modified concurrently`);
      }

      if (input.resultType) {
        await tx.insert(aiJobResults).values({
          jobId: input.jobId,
          resultType: input.resultType,
          data: input.output,
        });
      }
    });
  }

  /**
   * Mark job as failed with error info.
   */
  async markFailed(input: FailJobInput): Promise<void> {
    const job = await this.findByIdInternal(input.jobId);
    this.assertTransition(job.id, job.status as JobStatus, 'failed');

    const [updated] = await this.db
      .update(aiJobs)
      .set({
        status: 'failed',
        error: input.error,
        completedAt: new Date(),
        version: sql`${aiJobs.version} + 1`,
      })
      .where(
        and(
          eq(aiJobs.id, input.jobId),
          eq(aiJobs.version, job.version),
        ),
      )
      .returning();

    if (!updated) {
      throw new ConflictException(`CAS conflict: job ${input.jobId} was modified concurrently`);
    }
  }

  /**
   * Cancel a job (user-initiated).
   * Can cancel in queue_pending, queued, or running states.
   */
  async cancel(id: string, userId: string) {
    const job = await this.findById(id, userId);

    if (!isCancellableStatus(job.status as JobStatus)) {
      throw new ConflictException(
        `Job ${id} cannot be cancelled in status '${job.status}'`,
      );
    }

    const [updated] = await this.db
      .update(aiJobs)
      .set({
        status: 'cancelled',
        completedAt: new Date(),
        version: sql`${aiJobs.version} + 1`,
      })
      .where(
        and(
          eq(aiJobs.id, id),
          eq(aiJobs.userId, userId),
          eq(aiJobs.version, job.version),
        ),
      )
      .returning();

    if (!updated) {
      throw new ConflictException(`Job ${id} was modified concurrently, please retry`);
    }

    return updated;
  }

  /**
   * Retry a failed job (operator action).
   * Resets status to queue_pending and creates a new outbox entry.
   */
  async retry(jobId: string): Promise<void> {
    const job = await this.findByIdInternal(jobId);

    if (job.status !== 'failed') {
      throw new ConflictException(`Only failed jobs can be retried. Current status: ${job.status}`);
    }

    if (job.attempts >= job.maxAttempts) {
      throw new ConflictException(
        `Job ${jobId} has reached max attempts (${job.maxAttempts})`,
      );
    }

    await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(aiJobs)
        .set({
          status: 'queue_pending',
          error: null,
          completedAt: null,
          version: sql`${aiJobs.version} + 1`,
        })
        .where(
          and(
            eq(aiJobs.id, jobId),
            eq(aiJobs.version, job.version),
          ),
        )
        .returning();

      if (!updated) {
        throw new ConflictException(`CAS conflict: job ${jobId} was modified concurrently`);
      }

      await tx.insert(aiJobOutbox).values({
        jobId,
        eventType: 'job.retry',
        payload: {
          jobId,
          type: job.type,
          userId: job.userId,
          input: job.input as Record<string, unknown>,
          attempt: job.attempts + 1,
        },
      });
    });

    // Best-effort immediate relay
    try {
      await this.outboxRelay.processOutbox(1);
    } catch {
      this.logger.warn(`Immediate relay failed for retried job ${jobId}`);
    }
  }

  /**
   * DLQ Reconciliation: mark jobs as failed when their SQS messages hit DLQ.
   * Called by a DLQ consumer or scheduled reconciliation task.
   */
  async reconcileDlq(jobIds: string[]): Promise<{ reconciled: string[]; skipped: string[] }> {
    const reconciled: string[] = [];
    const skipped: string[] = [];

    for (const jobId of jobIds) {
      try {
        const job = await this.findByIdInternal(jobId);

        // Only reconcile jobs that are still in a non-terminal state
        if (isTerminalStatus(job.status as JobStatus)) {
          skipped.push(jobId);
          continue;
        }

        await this.db
          .update(aiJobs)
          .set({
            status: 'failed',
            error: { code: 'DLQ_RECONCILED', message: 'Message exhausted retries and moved to DLQ' },
            completedAt: new Date(),
            version: sql`${aiJobs.version} + 1`,
          })
          .where(eq(aiJobs.id, jobId));

        reconciled.push(jobId);
      } catch (error) {
        this.logger.error(`DLQ reconciliation failed for job ${jobId}`, error);
        skipped.push(jobId);
      }
    }

    this.logger.log(`DLQ reconciliation: ${reconciled.length} reconciled, ${skipped.length} skipped`);
    return { reconciled, skipped };
  }

  private assertTransition(jobId: string, from: JobStatus, to: JobStatus): void {
    if (!isValidTransition(from, to)) {
      throw new InvalidStateTransitionError(jobId, from, to);
    }
  }
}
