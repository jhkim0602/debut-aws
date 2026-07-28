import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ok, err } from 'neverthrow';
import { ContentIngestionApp } from '../../src/orchestration/content-ingestion-app.js';
import { RunStatus } from '../../src/orchestration/types.js';
import type { IngestCommand } from '../../src/orchestration/types.js';
import type { SafeFetchPort } from '../../src/safe-fetch/safe-fetch-port.js';
import type { ParserRegistry } from '../../src/parser/parser-registry.js';
import type { EnrichmentPort } from '../../src/enrichment/types.js';
import { ContentTypeTag, EnrichmentStatus } from '../../src/parser/types.js';
import type { CanonicalContent, SourceParser } from '../../src/parser/types.js';
import type { FetchedDocument, FetchProvenance } from '../../src/safe-fetch/types.js';
import { IngestionErrorCode } from '../../src/error/types.js';
import type { IngestionError } from '../../src/error/types.js';

function makeFakeProvenance(): FetchProvenance {
  return {
    requestedUrl: 'https://example.com',
    finalUrl: 'https://example.com',
    redirectChain: [],
    resolvedIp: '93.184.216.34',
    tlsVerified: true,
    tlsProtocolVersion: null,
    tlsCipherSuite: null,
    certificateFingerprintSha256: null,
    dnsLookupMs: 5,
    connectMs: 20,
    ttfbMs: 50,
    totalMs: 100,
    contentHash: 'hash',
    compressedSize: 100,
    decompressedSize: 100,
    contentType: 'text/html',
    contentEncoding: null,
    httpVersion: 'HTTP/1.1',
    serverHeader: null,
    fetchedAt: new Date(),
    policyId: 'test',
    parserId: null,
    correlationId: 'corr-1',
  };
}

function makeFakeDocument(url = 'https://example.com'): FetchedDocument {
  const bodyBytes = Buffer.from('<html></html>');
  return {
    url,
    finalUrl: url,
    redirectChain: [],
    statusCode: 200,
    contentType: 'text/html',
    charset: 'utf-8',
    bodyBytes,
    compressedSize: bodyBytes.length,
    decompressedSize: bodyBytes.length,
    contentHash: 'hash',
    fetchedAt: new Date(),
    provenance: makeFakeProvenance(),
    policyId: 'test',
    responseHeaders: {},
  };
}

function makeFakeCanonical(url: string): CanonicalContent {
  return {
    contentId: `id-${url}`,
    sourceUrl: url,
    contentHash: 'hash',
    title: 'Title',
    description: null,
    bodyText: 'Body text content',
    bodyHtmlSanitised: '<p>Body text</p>',
    structuredData: null,
    publishedAt: null,
    modifiedAt: null,
    author: null,
    contentTypeTag: ContentTypeTag.UNKNOWN,
    language: null,
    parserId: 'test-parser',
    parserVersion: '1.0.0',
    provenance: makeFakeProvenance(),
    enrichmentStatus: EnrichmentStatus.NONE,
    enrichmentMeta: null,
    enrichmentPayload: null,
    warnings: [],
    partial: false,
    createdAt: new Date(),
  };
}

function makeFakeError(msg: string): IngestionError {
  return {
    code: IngestionErrorCode.INGESTION_HTTP_SERVER_ERROR,
    message: msg,
    retryable: true,
    correlation_id: 'corr-1',
    occurred_at: new Date(),
  };
}

describe('ContentIngestionApp', () => {
  let mockFetchPort: SafeFetchPort;
  let mockParserRegistry: ParserRegistry;
  let mockParser: SourceParser;

  beforeEach(() => {
    mockParser = {
      parse: vi.fn().mockResolvedValue(ok([makeFakeCanonical('https://example.com')])),
    };

    mockFetchPort = {
      fetch: vi.fn().mockResolvedValue(ok(makeFakeDocument())),
    } as unknown as SafeFetchPort;

    mockParserRegistry = {
      select: vi.fn().mockReturnValue(ok(mockParser)),
      register: vi.fn(),
      getRegisteredCount: vi.fn().mockReturnValue(1),
    } as unknown as ParserRegistry;
  });

  it('successfully ingests a single URL', async () => {
    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: ['https://example.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'ALLOW_PARTIAL' },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.status).toBe(RunStatus.SUCCESS);
      expect(result.value.canonicalItems.length).toBe(1);
    }
  });

  it('successfully ingests multiple URLs', async () => {
    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: ['https://example.com/a', 'https://example.com/b'],
      policyId: 'test',
      partialResultPolicy: { tag: 'ALLOW_PARTIAL' },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.canonicalItems.length).toBe(2);
    }
  });

  it('returns error when fetch fails with FAIL_ALL policy', async () => {
    (mockFetchPort.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      err(makeFakeError('fetch failed')),
    );

    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: ['https://example.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'FAIL_ALL_ON_ANY_ERROR' },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isErr()).toBe(true);
  });

  it('returns partial success when some URLs fail with ALLOW_PARTIAL', async () => {
    let callCount = 0;
    (mockFetchPort.fetch as ReturnType<typeof vi.fn>).mockImplementation(() => {
      callCount++;
      if (callCount === 2) {
        return Promise.resolve(err(makeFakeError('second failed')));
      }
      return Promise.resolve(ok(makeFakeDocument()));
    });

    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: ['https://example.com/a', 'https://example.com/b'],
      policyId: 'test',
      partialResultPolicy: { tag: 'ALLOW_PARTIAL' },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.status).toBe(RunStatus.PARTIAL_SUCCESS);
      expect(result.value.canonicalItems.length).toBe(1);
      expect(result.value.errors.length).toBe(1);
    }
  });

  it('returns error when parser selection fails', async () => {
    (mockParserRegistry.select as ReturnType<typeof vi.fn>).mockReturnValue(
      err(makeFakeError('no parser')),
    );

    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: ['https://example.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'FAIL_ALL_ON_ANY_ERROR' },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isErr()).toBe(true);
  });

  it('returns error when parser fails', async () => {
    (mockParser.parse as ReturnType<typeof vi.fn>).mockResolvedValue(
      err(makeFakeError('parse error')),
    );

    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: ['https://example.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'FAIL_ALL_ON_ANY_ERROR' },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isErr()).toBe(true);
  });

  it('generates run metadata on success', async () => {
    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: ['https://example.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'ALLOW_PARTIAL' },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.runId).toBeTruthy();
      expect(result.value.correlationId).toBe('corr-1');
      expect(result.value.startedAt).toBeInstanceOf(Date);
      expect(result.value.completedAt).toBeInstanceOf(Date);
      expect(result.value.totalDurationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('applies enrichment when configured', async () => {
    const mockEnrichment: EnrichmentPort = {
      enrich: vi.fn().mockResolvedValue({
        meta: {
          invocationId: 'inv-1',
          modelId: 'model-1',
          inputTokens: 100,
          outputTokens: 50,
          latencyMs: 200,
          invokedAt: new Date(),
          completedAt: new Date(),
          errorCode: null,
          errorMessage: null,
          capability: 'summarize',
        },
        payload: { summary: 'A summary' },
      }),
    };

    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry, mockEnrichment);
    const command: IngestCommand = {
      urls: ['https://example.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'ALLOW_PARTIAL' },
      enrichmentCapability: 'summarize',
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.canonicalItems[0]!.enrichmentStatus).toBe(EnrichmentStatus.ENRICHED);
      expect(result.value.canonicalItems[0]!.enrichmentPayload).toEqual({ summary: 'A summary' });
    }
  });

  it('marks enrichment failed but keeps item on enrichment error', async () => {
    const mockEnrichment: EnrichmentPort = {
      enrich: vi.fn().mockRejectedValue(new Error('LLM timeout')),
    };

    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry, mockEnrichment);
    const command: IngestCommand = {
      urls: ['https://example.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'ALLOW_PARTIAL' },
      enrichmentCapability: 'summarize',
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.canonicalItems[0]!.enrichmentStatus).toBe(EnrichmentStatus.ENRICHMENT_FAILED);
      expect(result.value.canonicalItems[0]!.warnings.length).toBeGreaterThan(0);
    }
  });

  it('does not enrich when no enrichmentCapability specified', async () => {
    const mockEnrichment: EnrichmentPort = {
      enrich: vi.fn(),
    };

    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry, mockEnrichment);
    const command: IngestCommand = {
      urls: ['https://example.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'ALLOW_PARTIAL' },
      // No enrichmentCapability
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isOk()).toBe(true);
    expect(mockEnrichment.enrich).not.toHaveBeenCalled();
  });

  it('handles empty URL list', async () => {
    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: [],
      policyId: 'test',
      partialResultPolicy: { tag: 'ALLOW_PARTIAL' },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.status).toBe(RunStatus.SUCCESS);
      expect(result.value.canonicalItems.length).toBe(0);
    }
  });

  it('REQUIRE_MINIMUM_N fails when not enough URLs succeed', async () => {
    let callCount = 0;
    (mockFetchPort.fetch as ReturnType<typeof vi.fn>).mockImplementation(() => {
      callCount++;
      if (callCount <= 2) {
        return Promise.resolve(err(makeFakeError('fail')));
      }
      return Promise.resolve(ok(makeFakeDocument()));
    });

    const app = new ContentIngestionApp(mockFetchPort, mockParserRegistry);
    const command: IngestCommand = {
      urls: ['https://a.com', 'https://b.com', 'https://c.com'],
      policyId: 'test',
      partialResultPolicy: { tag: 'REQUIRE_MINIMUM_N', minimumCount: 2 },
    };

    const result = await app.ingest('corr-1', command);
    expect(result.isErr()).toBe(true);
  });
});
