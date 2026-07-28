export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerConfig {
  failureThreshold: number;
  openDurationMs: number;
  halfOpenProbeCount: number;
}

const DEFAULT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 5,
  openDurationMs: 10_000,
  halfOpenProbeCount: 1,
};

/** Transient error codes that should trip the circuit breaker */
const TRANSIENT_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ECONNRESET',
  '57P01', // admin_shutdown
  '08006', // connection_failure
]);

export function isTransientFailure(error: unknown): boolean {
  if (error instanceof Error) {
    const code = (error as { code?: string }).code;
    if (code && TRANSIENT_ERROR_CODES.has(code)) return true;
    if (error.message.includes('timeout') || error.message.includes('ECONNREFUSED')) return true;
  }
  return false;
}

export class DatabaseCircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private failureCount = 0;
  private lastFailureTime = 0;
  private halfOpenSuccessCount = 0;
  private readonly config: CircuitBreakerConfig;

  constructor(config?: Partial<CircuitBreakerConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  getState(): CircuitState {
    if (this.state === 'OPEN') {
      const elapsed = Date.now() - this.lastFailureTime;
      if (elapsed >= this.config.openDurationMs) {
        this.state = 'HALF_OPEN';
        this.halfOpenSuccessCount = 0;
      }
    }
    return this.state;
  }

  async execute<T>(operation: () => Promise<T>): Promise<T> {
    const currentState = this.getState();

    if (currentState === 'OPEN') {
      throw new Error('Circuit breaker is OPEN — request rejected');
    }

    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      if (isTransientFailure(error)) {
        this.onFailure();
      }
      throw error;
    }
  }

  private onSuccess(): void {
    if (this.state === 'HALF_OPEN') {
      this.halfOpenSuccessCount++;
      if (this.halfOpenSuccessCount >= this.config.halfOpenProbeCount) {
        this.state = 'CLOSED';
        this.failureCount = 0;
      }
    } else {
      this.failureCount = 0;
    }
  }

  private onFailure(): void {
    this.failureCount++;
    this.lastFailureTime = Date.now();
    if (this.failureCount >= this.config.failureThreshold) {
      this.state = 'OPEN';
    }
    if (this.state === 'HALF_OPEN') {
      this.state = 'OPEN';
    }
  }

  reset(): void {
    this.state = 'CLOSED';
    this.failureCount = 0;
    this.halfOpenSuccessCount = 0;
  }
}

export class CircuitBreakerRegistry {
  private readonly breakers = new Map<string, DatabaseCircuitBreaker>();

  getOrCreate(name: string, config?: Partial<CircuitBreakerConfig>): DatabaseCircuitBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new DatabaseCircuitBreaker(config);
      this.breakers.set(name, breaker);
    }
    return breaker;
  }

  getState(name: string): CircuitState | undefined {
    return this.breakers.get(name)?.getState();
  }

  getAllStates(): Record<string, CircuitState> {
    const states: Record<string, CircuitState> = {};
    for (const [name, breaker] of this.breakers) {
      states[name] = breaker.getState();
    }
    return states;
  }
}
