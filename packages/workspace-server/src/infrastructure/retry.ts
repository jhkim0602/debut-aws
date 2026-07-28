export interface RetryConfig {
  maxAttempts: number;
  backoffMs: number;
  backoffStrategy: 'fixed' | 'exponential';
  retryable?: (error: unknown) => boolean;
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxAttempts: 3,
  backoffMs: 100,
  backoffStrategy: 'exponential',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withRetry<T>(
  operation: () => Promise<T>,
  config?: Partial<RetryConfig>,
): Promise<T> {
  const opts = { ...DEFAULT_RETRY_CONFIG, ...config };
  let lastError: unknown;

  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;

      if (opts.retryable && !opts.retryable(error)) {
        throw error;
      }

      if (attempt === opts.maxAttempts) {
        throw error;
      }

      const delay =
        opts.backoffStrategy === 'exponential'
          ? opts.backoffMs * Math.pow(2, attempt - 1)
          : opts.backoffMs;

      await sleep(delay);
    }
  }

  throw lastError;
}
