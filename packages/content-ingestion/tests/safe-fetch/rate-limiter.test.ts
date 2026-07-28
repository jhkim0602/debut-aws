import { describe, it, expect } from 'vitest';
import { RateLimiter } from '../../src/safe-fetch/rate-limiter.js';

describe('Rate Limiter', () => {
  it('acquires token when bucket is full', async () => {
    const limiter = new RateLimiter();
    expect(await limiter.acquire('p1', 10, 10)).toBe(true);
  });

  it('allows burst up to capacity', async () => {
    const limiter = new RateLimiter();
    for (let i = 0; i < 5; i++) {
      expect(await limiter.acquire('p1', 10, 5)).toBe(true);
    }
  });

  it('rejects when tokens exhausted', async () => {
    const limiter = new RateLimiter();
    // First call initializes with burst-1 tokens remaining
    for (let i = 0; i < 5; i++) {
      await limiter.acquire('p1', 10, 5);
    }
    expect(await limiter.acquire('p1', 10, 5)).toBe(false);
  });

  it('isolates policies (different policy_ids)', async () => {
    const limiter = new RateLimiter();
    for (let i = 0; i < 5; i++) {
      await limiter.acquire('p1', 10, 5);
    }
    // p1 exhausted, but p2 should be fresh
    expect(await limiter.acquire('p2', 10, 5)).toBe(true);
  });

  it('resets specific policy', async () => {
    const limiter = new RateLimiter();
    for (let i = 0; i < 5; i++) {
      await limiter.acquire('p1', 10, 5);
    }
    // Exhausted
    expect(await limiter.acquire('p1', 10, 5)).toBe(false);
    // Reset restores capacity
    limiter.reset('p1');
    expect(await limiter.acquire('p1', 10, 5)).toBe(true);
  });

  it('does not affect other policies on reset', async () => {
    const limiter = new RateLimiter();
    await limiter.acquire('p1', 10, 5);
    await limiter.acquire('p2', 10, 5);
    limiter.reset('p1');
    // p2 should still have its state
    expect(await limiter.acquire('p2', 10, 5)).toBe(true);
  });

  it('first acquire always succeeds for new policy', async () => {
    const limiter = new RateLimiter();
    expect(await limiter.acquire('new-policy', 1, 1)).toBe(true);
  });

  it('single-token burst rejects on second call', async () => {
    const limiter = new RateLimiter();
    expect(await limiter.acquire('single', 1, 1)).toBe(true);
    expect(await limiter.acquire('single', 1, 1)).toBe(false);
  });
});
