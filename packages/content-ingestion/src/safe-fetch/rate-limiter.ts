/**
 * Token-bucket rate limiter keyed by policyId.
 * Each bucket refills at the configured rate (rps) and allows bursts up to `burst` tokens.
 */
export class RateLimiter {
  private buckets: Map<string, { tokens: number; lastRefill: number }>;

  constructor() {
    this.buckets = new Map();
  }

  /**
   * Attempts to acquire a token for the given policyId.
   * Returns true if the request is allowed, false if rate-limited.
   */
  async acquire(policyId: string, rps: number, burst: number): Promise<boolean> {
    const now = Date.now();
    let bucket = this.buckets.get(policyId);

    if (bucket === undefined) {
      this.buckets.set(policyId, { tokens: burst - 1, lastRefill: now });
      return true;
    }

    // Refill tokens based on elapsed time
    const elapsedMs = now - bucket.lastRefill;
    const tokensToAdd = (elapsedMs / 1000) * rps;
    bucket.tokens = Math.min(burst, bucket.tokens + tokensToAdd);
    bucket.lastRefill = now;

    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return true;
    }

    return false;
  }

  /**
   * Resets the bucket for a given policyId.
   */
  reset(policyId: string): void {
    this.buckets.delete(policyId);
  }
}
