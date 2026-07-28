/**
 * Job State Machine
 *
 * Valid transitions:
 *   QUEUE_PENDING → QUEUED      (outbox relay published to SQS)
 *   QUEUE_PENDING → CANCELLED   (user cancel before queued)
 *   QUEUED → RUNNING            (worker picks up the job)
 *   QUEUED → CANCELLED          (user cancel before processing)
 *   RUNNING → COMPLETED         (worker reports success)
 *   RUNNING → FAILED            (worker reports failure or max attempts exceeded)
 *   RUNNING → CANCELLED         (user cancel during processing)
 *   FAILED → QUEUE_PENDING      (operator retry — resets for re-queue)
 */

export type JobStatus =
  | 'queue_pending'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

const VALID_TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  queue_pending: ['queued', 'cancelled'],
  queued: ['running', 'cancelled'],
  running: ['completed', 'failed', 'cancelled'],
  completed: [],
  failed: ['queue_pending'],
  cancelled: [],
};

export function isValidTransition(from: JobStatus, to: JobStatus): boolean {
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

export function getValidTransitions(from: JobStatus): JobStatus[] {
  return VALID_TRANSITIONS[from] ?? [];
}

export function isTerminalStatus(status: JobStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

export function isCancellableStatus(status: JobStatus): boolean {
  return status === 'queue_pending' || status === 'queued' || status === 'running';
}

export class InvalidStateTransitionError extends Error {
  constructor(
    public readonly jobId: string,
    public readonly from: JobStatus,
    public readonly to: JobStatus,
  ) {
    super(
      `Invalid state transition for job ${jobId}: ${from} → ${to}. ` +
      `Valid transitions from '${from}': [${getValidTransitions(from).join(', ')}]`,
    );
    this.name = 'InvalidStateTransitionError';
  }
}
