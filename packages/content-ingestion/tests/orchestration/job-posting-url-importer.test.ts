import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ok, err } from 'neverthrow';
import { JobPostingUrlImporter } from '../../src/orchestration/job-posting-url-importer.js';
import type { SafeFetchPort } from '../../src/safe-fetch/safe-fetch-port.js';
import type { ParserRegistry } from '../../src/parser/parser-registry.js';
import type { CanonicalContent, SourceParser } from '../../src/parser/types.js';
import { ContentTypeTag, EnrichmentStatus } from '../../src/parser/types.js';
import type { FetchedDocument, FetchProvenance } from '../../src/safe-fetch/types.js';
import { IngestionErrorCode } from '../../src/error/types.js';
import type { IngestionError } from '../../src/error/types.js';

function makeFakeProvenance(): FetchProvenance {
  return {
    requestedUrl: 'https://jobs.example.com/posting/123',
    finalUrl: 'https://jobs.example.com/posting/123',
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
    policyId: 'job-sites',
    parserId: null,
    correlationId: 'corr-1',
  };
}

function makeFakeDocument(): FetchedDocument {
  const bodyBytes = Buffer.from('<html></html>');
  return {
    url: 'https://jobs.example.com/posting/123',
    finalUrl: 'https://jobs.example.com/posting/123',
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
    policyId: 'job-sites',
    responseHeaders: {},
  };
}

function makeJobPostingCanonical(): CanonicalContent {
  return {
    contentId: 'job-123',
    sourceUrl: 'https://jobs.example.com/posting/123',
    contentHash: 'hash-job',
    title: 'Senior Engineer',
    description: 'A great job',
    bodyText: 'Full job description text here',
    bodyHtmlSanitised: '<p>Full job description</p>',
    structuredData: {
      '@type': 'JobPosting',
      'hiringOrganization': { name: 'TechCorp' },
      'jobLocation': {
        address: {
          addressLocality: 'San Francisco',
          addressRegion: 'CA',
          addressCountry: 'US',
        },
      },
      'employmentType': 'FULL_TIME',
      'baseSalary': {
        currency: 'USD',
        value: {
          minValue: 120000,
          maxValue: 180000,
          unitText: 'YEAR',
        },
      },
    },
    publishedAt: new Date('2024-01-15'),
    modifiedAt: null,
    author: null,
    contentTypeTag: ContentTypeTag.JOB_POSTING,
    language: 'en',
    parserId: 'html-jsonld-parser',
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

describe('JobPostingUrlImporter', () => {
  let mockFetchPort: SafeFetchPort;
  let mockParserRegistry: ParserRegistry;
  let mockParser: SourceParser;

  beforeEach(() => {
    mockParser = {
      parse: vi.fn().mockResolvedValue(ok([makeJobPostingCanonical()])),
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

  it('extracts job posting draft from URL', async () => {
    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.title).toBe('Senior Engineer');
      expect(result.value.company).toBe('TechCorp');
      expect(result.value.sourceUrl).toBe('https://jobs.example.com/posting/123');
    }
  });

  it('extracts salary information', async () => {
    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.salary).not.toBeNull();
      expect(result.value.salary!.min).toBe(120000);
      expect(result.value.salary!.max).toBe(180000);
      expect(result.value.salary!.currency).toBe('USD');
      expect(result.value.salary!.period).toBe('YEAR');
    }
  });

  it('extracts location from structured data', async () => {
    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.location).toContain('San Francisco');
      expect(result.value.location).toContain('CA');
    }
  });

  it('extracts employment type', async () => {
    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.employmentType).toBe('FULL_TIME');
    }
  });

  it('returns error when fetch fails', async () => {
    (mockFetchPort.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      err(makeFakeError('connection refused')),
    );

    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isErr()).toBe(true);
  });

  it('returns error when parser selection fails', async () => {
    (mockParserRegistry.select as ReturnType<typeof vi.fn>).mockReturnValue(
      err(makeFakeError('no parser')),
    );

    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isErr()).toBe(true);
  });

  it('returns error when parse yields zero items', async () => {
    (mockParser.parse as ReturnType<typeof vi.fn>).mockResolvedValue(ok([]));

    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe(IngestionErrorCode.INGESTION_PARSE_FAILED);
    }
  });

  it('uses first item when no JOB_POSTING type found', async () => {
    const genericContent = makeJobPostingCanonical();
    (genericContent as any).contentTypeTag = ContentTypeTag.UNKNOWN;
    (genericContent as any).title = 'Generic Page';
    (mockParser.parse as ReturnType<typeof vi.fn>).mockResolvedValue(ok([genericContent]));

    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.title).toBe('Generic Page');
    }
  });

  it('handles null salary when no baseSalary in structured data', async () => {
    const noPay = makeJobPostingCanonical();
    (noPay as any).structuredData = { '@type': 'JobPosting', 'hiringOrganization': { name: 'Corp' } };
    (mockParser.parse as ReturnType<typeof vi.fn>).mockResolvedValue(ok([noPay]));

    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/456',
      policyId: 'job-sites',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.salary).toBeNull();
    }
  });

  it('preserves content hash and ID from parsed content', async () => {
    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.contentId).toBe('job-123');
      expect(result.value.contentHash).toBe('hash-job');
    }
  });

  it('returns sanitized description HTML', async () => {
    const importer = new JobPostingUrlImporter(mockFetchPort, mockParserRegistry);
    const result = await importer.extractDraft('corr-1', {
      url: 'https://jobs.example.com/posting/123',
      policyId: 'job-sites',
    });

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      // descriptionHtml should be sanitized (no script tags etc)
      expect(result.value.descriptionHtml).not.toBeNull();
      expect(result.value.descriptionHtml).not.toContain('<script');
    }
  });
});
