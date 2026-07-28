import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SafeFetchPort } from '../../src/safe-fetch/safe-fetch-port.js';
import { RateLimiter } from '../../src/safe-fetch/rate-limiter.js';
import { IngestionErrorCode } from '../../src/error/types.js';
import type { ApprovedDomainPolicy } from '../../src/policy/types.js';
import type { SafeFetchRequest } from '../../src/safe-fetch/types.js';

// Mock DNS resolver to avoid real network calls
vi.mock('../../src/safe-fetch/dns-resolver.js', () => ({
  resolveDns: vi.fn(),
}));

// Mock global fetch
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import { resolveDns } from '../../src/safe-fetch/dns-resolver.js';

const mockedResolveDns = vi.mocked(resolveDns);

const testPolicy: ApprovedDomainPolicy = {
  policy_id: 'test-policy',
  allowed_domains: new Set(['example.com', '.example.com']),
  scheme: 'https',
  allowed_ports: new Set([443]),
  max_redirect_hops: 3,
  max_compressed_bytes: 5242880,
  max_decompressed_bytes: 10485760,
  rate_limit_rps: 10,
  rate_limit_burst: 10,
  robots_txt_compliance: true,
  custom_headers: {},
  description: null,
};

function buildRequest(overrides: Partial<SafeFetchRequest> = {}): SafeFetchRequest {
  return {
    url: 'https://example.com/page',
    policyId: 'test-policy',
    allowedContentTypes: new Set(['text/html']),
    connectTimeoutMs: 10000,
    readTimeoutMs: 30000,
    totalTimeoutMs: 60000,
    maxCompressedBytes: 5242880,
    maxDecompressedBytes: 10485760,
    maxRedirectHops: 3,
    followRedirects: true,
    callerCorrelationId: 'corr-1',
    userAgent: 'TestBot/1.0',
    acceptEncoding: new Set(['gzip']),
    ...overrides,
  };
}

describe('SafeFetchPort', () => {
  let port: SafeFetchPort;
  let rateLimiter: RateLimiter;

  beforeEach(() => {
    vi.clearAllMocks();
    rateLimiter = new RateLimiter();
    const policies = new Map<string, ApprovedDomainPolicy>();
    policies.set('test-policy', testPolicy);
    port = new SafeFetchPort(policies, rateLimiter);
  });

  it('rejects unknown policy_id', async () => {
    const request = buildRequest({ policyId: 'unknown' });
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_URL_BLOCKED);
    }
  });

  it('rejects URL not in policy allowlist', async () => {
    const request = buildRequest({ url: 'https://evil.com/page' });
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_DOMAIN_NOT_ALLOWED);
    }
  });

  it('rejects URL with userinfo', async () => {
    const request = buildRequest({ url: 'https://user:pass@example.com/page' });
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_URL_BLOCKED);
    }
  });

  it('rejects private IP after DNS resolution', async () => {
    const { ok } = await import('neverthrow');
    mockedResolveDns.mockResolvedValue(ok(['192.168.1.1']));

    const request = buildRequest();
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_PRIVATE_IP_BLOCKED);
    }
  });

  it('rejects when DNS resolution fails', async () => {
    const { err } = await import('neverthrow');
    const { dnsResolutionFailed } = await import('../../src/error/factories.js');
    mockedResolveDns.mockResolvedValue(err(dnsResolutionFailed('corr-1', 'example.com')));

    const request = buildRequest();
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_DNS_RESOLUTION_FAILED);
    }
  });

  it('respects rate limiter', async () => {
    const { ok } = await import('neverthrow');
    mockedResolveDns.mockResolvedValue(ok(['93.184.216.34']));

    // Exhaust rate limiter for this policy
    for (let i = 0; i < 10; i++) {
      await rateLimiter.acquire('test-policy', 10, 10);
    }

    const request = buildRequest();
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_TIMEOUT);
      expect(result.error.message).toContain('Rate limit exceeded');
    }
  });

  it('propagates correlation_id in errors', async () => {
    const request = buildRequest({
      url: 'https://evil.com/page',
      callerCorrelationId: 'my-trace-id',
    });
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.correlation_id).toBe('my-trace-id');
    }
  });

  it('rejects non-allowed content type', async () => {
    const { ok } = await import('neverthrow');
    mockedResolveDns.mockResolvedValue(ok(['93.184.216.34']));

    const headers = new Headers({
      'content-type': 'image/png',
      'content-length': '1000',
    });
    mockFetch.mockResolvedValue(new Response(Buffer.from('png data'), {
      status: 200,
      headers,
    }));

    const request = buildRequest();
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_CONTENT_TYPE_REJECTED);
    }
  });

  it('rejects HTTP client error response', async () => {
    const { ok } = await import('neverthrow');
    mockedResolveDns.mockResolvedValue(ok(['93.184.216.34']));

    mockFetch.mockResolvedValue(new Response('Not Found', {
      status: 404,
      headers: { 'content-type': 'text/html' },
    }));

    const request = buildRequest();
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_HTTP_CLIENT_ERROR);
    }
  });

  it('rejects HTTP server error response', async () => {
    const { ok } = await import('neverthrow');
    mockedResolveDns.mockResolvedValue(ok(['93.184.216.34']));

    mockFetch.mockResolvedValue(new Response('Internal Server Error', {
      status: 500,
      headers: { 'content-type': 'text/html' },
    }));

    const request = buildRequest();
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_HTTP_SERVER_ERROR);
    }
  });

  it('handles timeout via abort', async () => {
    const { ok } = await import('neverthrow');
    mockedResolveDns.mockResolvedValue(ok(['93.184.216.34']));

    mockFetch.mockImplementation(() => {
      const abortError = new DOMException('signal is aborted', 'AbortError');
      return Promise.reject(abortError);
    });

    const request = buildRequest({ totalTimeoutMs: 100 });
    const result = await port.fetch(request);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_TIMEOUT);
    }
  });

  it('builds provenance on success', async () => {
    const { ok } = await import('neverthrow');
    mockedResolveDns.mockResolvedValue(ok(['93.184.216.34']));

    const body = '<html><body>Hello</body></html>';
    mockFetch.mockResolvedValue(new Response(body, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-length': String(body.length),
      },
    }));

    const request = buildRequest();
    const result = await port.fetch(request);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.provenance.policyId).toBe('test-policy');
      expect(result.value.provenance.correlationId).toBe('corr-1');
      expect(result.value.provenance.requestedUrl).toBe('https://example.com/page');
      expect(result.value.contentHash).toBeTruthy();
      expect(result.value.statusCode).toBe(200);
    }
  });
});
