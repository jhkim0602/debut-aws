import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabasePool } from '../infrastructure/database.pool.js';
import type { CircuitBreakerRegistry } from '../infrastructure/circuit-breaker.js';
import type { PresenceStore } from '../services/presence.store.js';

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'unhealthy';
  checks: Record<string, { status: string; details?: unknown }>;
  uptime: number;
  timestamp: string;
}

export class HealthController {
  private readonly startTime = Date.now();

  constructor(
    private readonly pool: DatabasePool,
    private readonly circuitBreakers: CircuitBreakerRegistry,
    private readonly presenceStore: PresenceStore,
  ) {}

  async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

    if (url.pathname === '/health' || url.pathname === '/health/ready') {
      const health = await this.getHealth();
      const status = health.status === 'healthy' ? 200 : 503;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(health));
      return;
    }

    if (url.pathname === '/health/live') {
      // Liveness: always 200 if the process is running
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'alive', uptime: this.getUptime() }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }

  private async getHealth(): Promise<HealthStatus> {
    const checks: Record<string, { status: string; details?: unknown }> = {};

    // Database connectivity
    try {
      const client = await this.pool.connect();
      await client.query('SELECT 1');
      client.release();
      checks.database = { status: 'healthy' };
    } catch (error) {
      checks.database = {
        status: 'unhealthy',
        details: error instanceof Error ? error.message : 'Connection failed',
      };
    }

    // Circuit breaker states
    const cbStates = this.circuitBreakers.getAllStates();
    const hasOpenCircuit = Object.values(cbStates).some((s) => s === 'OPEN');
    checks.circuitBreakers = {
      status: hasOpenCircuit ? 'degraded' : 'healthy',
      details: cbStates,
    };

    // Memory usage
    const memUsage = process.memoryUsage();
    const heapUsedMB = Math.round(memUsage.heapUsed / 1024 / 1024);
    const heapTotalMB = Math.round(memUsage.heapTotal / 1024 / 1024);
    checks.memory = {
      status: heapUsedMB / heapTotalMB > 0.9 ? 'degraded' : 'healthy',
      details: { heapUsedMB, heapTotalMB },
    };

    // Presence store
    checks.presence = {
      status: 'healthy',
      details: { connections: this.presenceStore.size() },
    };

    // Overall status
    const statuses = Object.values(checks).map((c) => c.status);
    let overallStatus: 'healthy' | 'degraded' | 'unhealthy' = 'healthy';
    if (statuses.includes('unhealthy')) overallStatus = 'unhealthy';
    else if (statuses.includes('degraded')) overallStatus = 'degraded';

    return {
      status: overallStatus,
      checks,
      uptime: this.getUptime(),
      timestamp: new Date().toISOString(),
    };
  }

  private getUptime(): number {
    return Math.round((Date.now() - this.startTime) / 1000);
  }
}
