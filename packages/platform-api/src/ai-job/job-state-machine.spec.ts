import {
  isValidTransition,
  getValidTransitions,
  isTerminalStatus,
  isCancellableStatus,
  InvalidStateTransitionError,
  JobStatus,
} from './job-state-machine';

describe('JobStateMachine', () => {
  describe('isValidTransition', () => {
    // Valid transitions
    it('allows queue_pending → queued', () => {
      expect(isValidTransition('queue_pending', 'queued')).toBe(true);
    });

    it('allows queue_pending → cancelled', () => {
      expect(isValidTransition('queue_pending', 'cancelled')).toBe(true);
    });

    it('allows queued → running', () => {
      expect(isValidTransition('queued', 'running')).toBe(true);
    });

    it('allows queued → cancelled', () => {
      expect(isValidTransition('queued', 'cancelled')).toBe(true);
    });

    it('allows running → completed', () => {
      expect(isValidTransition('running', 'completed')).toBe(true);
    });

    it('allows running → failed', () => {
      expect(isValidTransition('running', 'failed')).toBe(true);
    });

    it('allows running → cancelled', () => {
      expect(isValidTransition('running', 'cancelled')).toBe(true);
    });

    it('allows failed → queue_pending (retry)', () => {
      expect(isValidTransition('failed', 'queue_pending')).toBe(true);
    });

    // Invalid transitions
    it('rejects queue_pending → running (must go through queued)', () => {
      expect(isValidTransition('queue_pending', 'running')).toBe(false);
    });

    it('rejects queue_pending → completed', () => {
      expect(isValidTransition('queue_pending', 'completed')).toBe(false);
    });

    it('rejects queued → completed (must go through running)', () => {
      expect(isValidTransition('queued', 'completed')).toBe(false);
    });

    it('rejects completed → anything (terminal)', () => {
      expect(isValidTransition('completed', 'running')).toBe(false);
      expect(isValidTransition('completed', 'failed')).toBe(false);
      expect(isValidTransition('completed', 'queue_pending')).toBe(false);
    });

    it('rejects cancelled → anything (terminal)', () => {
      expect(isValidTransition('cancelled', 'running')).toBe(false);
      expect(isValidTransition('cancelled', 'queue_pending')).toBe(false);
    });

    it('rejects running → queued (backward)', () => {
      expect(isValidTransition('running', 'queued')).toBe(false);
    });

    it('rejects running → queue_pending (backward)', () => {
      expect(isValidTransition('running', 'queue_pending')).toBe(false);
    });
  });

  describe('getValidTransitions', () => {
    it('returns correct transitions for queue_pending', () => {
      expect(getValidTransitions('queue_pending')).toEqual(['queued', 'cancelled']);
    });

    it('returns correct transitions for queued', () => {
      expect(getValidTransitions('queued')).toEqual(['running', 'cancelled']);
    });

    it('returns correct transitions for running', () => {
      expect(getValidTransitions('running')).toEqual(['completed', 'failed', 'cancelled']);
    });

    it('returns empty array for completed (terminal)', () => {
      expect(getValidTransitions('completed')).toEqual([]);
    });

    it('returns empty array for cancelled (terminal)', () => {
      expect(getValidTransitions('cancelled')).toEqual([]);
    });

    it('returns queue_pending for failed (retry)', () => {
      expect(getValidTransitions('failed')).toEqual(['queue_pending']);
    });
  });

  describe('isTerminalStatus', () => {
    it('returns true for completed', () => {
      expect(isTerminalStatus('completed')).toBe(true);
    });

    it('returns true for failed', () => {
      expect(isTerminalStatus('failed')).toBe(true);
    });

    it('returns true for cancelled', () => {
      expect(isTerminalStatus('cancelled')).toBe(true);
    });

    it('returns false for queue_pending', () => {
      expect(isTerminalStatus('queue_pending')).toBe(false);
    });

    it('returns false for queued', () => {
      expect(isTerminalStatus('queued')).toBe(false);
    });

    it('returns false for running', () => {
      expect(isTerminalStatus('running')).toBe(false);
    });
  });

  describe('isCancellableStatus', () => {
    it('returns true for queue_pending', () => {
      expect(isCancellableStatus('queue_pending')).toBe(true);
    });

    it('returns true for queued', () => {
      expect(isCancellableStatus('queued')).toBe(true);
    });

    it('returns true for running', () => {
      expect(isCancellableStatus('running')).toBe(true);
    });

    it('returns false for completed', () => {
      expect(isCancellableStatus('completed')).toBe(false);
    });

    it('returns false for failed', () => {
      expect(isCancellableStatus('failed')).toBe(false);
    });

    it('returns false for cancelled', () => {
      expect(isCancellableStatus('cancelled')).toBe(false);
    });
  });

  describe('InvalidStateTransitionError', () => {
    it('has correct properties', () => {
      const err = new InvalidStateTransitionError('job-123', 'completed', 'running');
      expect(err.jobId).toBe('job-123');
      expect(err.from).toBe('completed');
      expect(err.to).toBe('running');
      expect(err.name).toBe('InvalidStateTransitionError');
      expect(err.message).toContain('job-123');
      expect(err.message).toContain('completed');
      expect(err.message).toContain('running');
    });

    it('lists valid transitions in error message', () => {
      const err = new InvalidStateTransitionError('job-456', 'running', 'queue_pending');
      expect(err.message).toContain('completed');
      expect(err.message).toContain('failed');
      expect(err.message).toContain('cancelled');
    });
  });
});
