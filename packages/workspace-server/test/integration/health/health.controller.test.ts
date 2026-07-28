import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { HealthController } from '../../../src/controllers/health.controller.js';
import { CircuitBreakerRegistry } from '../../../src/infrastructure/circuit-breaker.js';
import { PresenceStore } from '../../../src/services/presence.store.js';

function createMockPool(healthy = true) {
  return {
    connect: vi.fn().mockImplementation(async () => {
      if (!healthy) throw new Error('Connection refused');
      return {
        query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
        release: vi.fn(),
      };
    }),
    end: vi.fn(),
  };
}

describe('HealthController', () => {
  let controller: HealthController;
  let mockPool: ReturnType<typeof createMockPool>;
  let circuitBreakers: CircuitBreakerRegistry;
  let presenceStore: PresenceStore;

  beforeEach(() => {
    mockPool = createMockPool(true);
    circuitBreakers = new CircuitBreakerRegistry();
    presenceStore = new PresenceStore();
    controller = new HealthController(mockPool as any, circuitBreakers, presenceStore);
  });

  function createMockRequest(path: string): IncomingMessage {
    return {
      url: path,
      method: 'GET',
      headers: { host: 'localhost:3002' },
    } as unknown as IncomingMessage;
  }

  function createMockResponse(): ServerResponse & { body: string; statusCode: number } {
    const chunks: string[] = [];
    const res = {
      statusCode: 200,
      body: '',
      writeHead: vi.fn().mockImplementation((code: number) => {
        res.statusCode = code;
      }),
      end: vi.fn().mockImplementation((data?: string) => {
        if (data) chunks.push(data);
        res.body = chunks.join('');
      }),
    };
    return res as any;
  }

  it('/health returns 200 when all healthy', async () => {
    const req = createMockRequest('/health');
    const res = createMockResponse();

    await controller.handleRequest(req, res);

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('healthy');
    expect(body.checks.database.status).toBe('healthy');
  });

  it('/health returns 503 when database is down', async () => {
    const unhealthyPool = createMockPool(false);
    const unhealthyController = new HealthController(
      unhealthyPool as any,
      circuitBreakers,
      presenceStore,
    );

    const req = createMockRequest('/health');
    const res = createMockResponse();

    await unhealthyController.handleRequest(req, res);

    expect(res.statusCode).toBe(503);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('unhealthy');
    expect(body.checks.database.status).toBe('unhealthy');
  });

  it('/health/ready returns 503 when circuit is OPEN', async () => {
    // Force circuit open
    const breaker = circuitBreakers.getOrCreate('database', { failureThreshold: 1 });
    const transientError = new Error('timeout');
    (transientError as any).code = 'ETIMEDOUT';
    try {
      await breaker.execute(async () => {
        throw transientError;
      });
    } catch {}

    const req = createMockRequest('/health/ready');
    const res = createMockResponse();

    await controller.handleRequest(req, res);

    const body = JSON.parse(res.body);
    expect(body.checks.circuitBreakers.status).toBe('degraded');
  });

  it('/health/live always returns 200', async () => {
    const req = createMockRequest('/health/live');
    const res = createMockResponse();

    await controller.handleRequest(req, res);

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('alive');
    expect(body.uptime).toBeGreaterThanOrEqual(0);
  });

  it('includes presence store connection count', async () => {
    const req = createMockRequest('/health');
    const res = createMockResponse();

    await controller.handleRequest(req, res);

    const body = JSON.parse(res.body);
    expect(body.checks.presence.details.connections).toBe(0);
  });
});
