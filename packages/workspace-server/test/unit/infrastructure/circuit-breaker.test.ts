import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  DatabaseCircuitBreaker,
  CircuitBreakerRegistry,
  isTransientFailure,
} from '../../../src/infrastructure/circuit-breaker.js';

describe('isTransientFailure', () => {
  it('returns true for ECONNREFUSED code', () => {
    const err = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
    expect(isTransientFailure(err)).toBe(true);
  });

  it('returns true for ETIMEDOUT code', () => {
    const err = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
    expect(isTransientFailure(err)).toBe(true);
  });

  it('returns true for message containing "timeout"', () => {
    const err = new Error('query timeout exceeded');
    expect(isTransientFailure(err)).toBe(true);
  });

  it('returns false for non-transient error', () => {
    const err = new Error('unique constraint violation');
    expect(isTransientFailure(err)).toBe(false);
  });

  it('returns false for non-Error values', () => {
    expect(isTransientFailure('string error')).toBe(false);
    expect(isTransientFailure(null)).toBe(false);
    expect(isTransientFailure(42)).toBe(false);
  });
});

describe('DatabaseCircuitBreaker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts in CLOSED state', () => {
    const breaker = new DatabaseCircuitBreaker();
    expect(breaker.getState()).toBe('CLOSED');
  });

  it('passes through successful operations in CLOSED state', async () => {
    const breaker = new DatabaseCircuitBreaker();
    const result = await breaker.execute(() => Promise.resolve('ok'));
    expect(result).toBe('ok');
    expect(breaker.getState()).toBe('CLOSED');
  });

  it('transitions to OPEN after threshold transient failures', async () => {
    const breaker = new DatabaseCircuitBreaker({ failureThreshold: 3 });
    const transientErr = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });

    for (let i = 0; i < 3; i++) {
      await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();
    }

    expect(breaker.getState()).toBe('OPEN');
  });

  it('rejects immediately when OPEN', async () => {
    const breaker = new DatabaseCircuitBreaker({ failureThreshold: 1 });
    const transientErr = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });

    await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();
    expect(breaker.getState()).toBe('OPEN');

    await expect(breaker.execute(() => Promise.resolve('never'))).rejects.toThrow(
      'Circuit breaker is OPEN'
    );
  });

  it('transitions to HALF_OPEN after cooldown', async () => {
    const breaker = new DatabaseCircuitBreaker({
      failureThreshold: 1,
      openDurationMs: 5000,
    });
    const transientErr = Object.assign(new Error('conn'), { code: 'ECONNRESET' });

    await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();
    expect(breaker.getState()).toBe('OPEN');

    vi.advanceTimersByTime(5000);
    expect(breaker.getState()).toBe('HALF_OPEN');
  });

  it('does not increment failure counter for non-transient errors', async () => {
    const breaker = new DatabaseCircuitBreaker({ failureThreshold: 2 });
    const nonTransient = new Error('unique constraint');

    // Two non-transient failures should not open the circuit
    await expect(breaker.execute(() => Promise.reject(nonTransient))).rejects.toThrow();
    await expect(breaker.execute(() => Promise.reject(nonTransient))).rejects.toThrow();

    expect(breaker.getState()).toBe('CLOSED');
  });

  it('resets failure counter on success', async () => {
    const breaker = new DatabaseCircuitBreaker({ failureThreshold: 3 });
    const transientErr = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });

    // Two failures, then success
    await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();
    await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();
    await breaker.execute(() => Promise.resolve('ok'));

    // Two more failures should not trip it (counter was reset)
    await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();
    await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();

    expect(breaker.getState()).toBe('CLOSED');
  });

  it('transitions from HALF_OPEN to CLOSED after successful probe', async () => {
    const breaker = new DatabaseCircuitBreaker({
      failureThreshold: 1,
      openDurationMs: 1000,
      halfOpenProbeCount: 1,
    });
    const transientErr = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });

    await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();
    vi.advanceTimersByTime(1000);
    expect(breaker.getState()).toBe('HALF_OPEN');

    await breaker.execute(() => Promise.resolve('recovered'));
    expect(breaker.getState()).toBe('CLOSED');
  });

  it('reset() returns breaker to CLOSED state', async () => {
    const breaker = new DatabaseCircuitBreaker({ failureThreshold: 1 });
    const transientErr = Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });

    await expect(breaker.execute(() => Promise.reject(transientErr))).rejects.toThrow();
    expect(breaker.getState()).toBe('OPEN');

    breaker.reset();
    expect(breaker.getState()).toBe('CLOSED');
  });
});

describe('CircuitBreakerRegistry', () => {
  it('creates and retrieves breakers by name', () => {
    const registry = new CircuitBreakerRegistry();
    const breaker = registry.getOrCreate('db-main');
    expect(breaker).toBeInstanceOf(DatabaseCircuitBreaker);
    expect(registry.getOrCreate('db-main')).toBe(breaker);
  });

  it('returns all states', () => {
    const registry = new CircuitBreakerRegistry();
    registry.getOrCreate('a');
    registry.getOrCreate('b');
    const states = registry.getAllStates();
    expect(states).toEqual({ a: 'CLOSED', b: 'CLOSED' });
  });
});
