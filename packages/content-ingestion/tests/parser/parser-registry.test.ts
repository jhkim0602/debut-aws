import { describe, it, expect } from 'vitest';
import { ParserRegistry } from '../../src/parser/parser-registry.js';
import type { ParserDescriptor, SourceParser, CanonicalContent } from '../../src/parser/types.js';
import type { FetchedDocument, FetchProvenance } from '../../src/safe-fetch/types.js';
import type { Result } from 'neverthrow';
import { ok } from 'neverthrow';
import type { IngestionError } from '../../src/error/types.js';

class MockParser implements SourceParser {
  constructor(public readonly name: string) {}
  async parse(_document: FetchedDocument): Promise<Result<CanonicalContent[], IngestionError>> {
    return ok([]);
  }
}

function makeDescriptor(overrides: Partial<ParserDescriptor> & { parserId: string }): ParserDescriptor {
  return {
    parserVersion: '1.0.0',
    priority: 10,
    supportedContentTypes: new Set(['text/html']),
    urlPatterns: null,
    structuralSignals: null,
    instance: new MockParser(overrides.parserId),
    ...overrides,
  };
}

function makeFetchedDocument(overrides: Partial<FetchedDocument> = {}): FetchedDocument {
  const bodyBytes = Buffer.from('<html><body>test</body></html>', 'utf-8');
  const provenance: FetchProvenance = {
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
    compressedSize: bodyBytes.length,
    decompressedSize: bodyBytes.length,
    contentType: 'text/html',
    contentEncoding: null,
    httpVersion: 'HTTP/1.1',
    serverHeader: null,
    fetchedAt: new Date(),
    policyId: 'test',
    parserId: null,
    correlationId: 'corr-1',
  };

  return {
    url: 'https://example.com',
    finalUrl: 'https://example.com',
    redirectChain: [],
    statusCode: 200,
    contentType: 'text/html',
    charset: 'utf-8',
    bodyBytes,
    compressedSize: bodyBytes.length,
    decompressedSize: bodyBytes.length,
    contentHash: 'hash',
    fetchedAt: new Date(),
    provenance,
    policyId: 'test',
    responseHeaders: {},
    ...overrides,
  };
}

describe('Parser Registry', () => {
  it('selects parser by content type match', () => {
    const registry = new ParserRegistry();
    registry.register(makeDescriptor({
      parserId: 'html-parser',
      supportedContentTypes: new Set(['text/html']),
    }));

    const doc = makeFetchedDocument({ contentType: 'text/html' });
    const result = registry.select(doc);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect((result.value as MockParser).name).toBe('html-parser');
    }
  });

  it('selects higher priority parser when multiple match content type', () => {
    const registry = new ParserRegistry();
    registry.register(makeDescriptor({
      parserId: 'low-priority',
      priority: 20,
      supportedContentTypes: new Set(['text/html']),
    }));
    registry.register(makeDescriptor({
      parserId: 'high-priority',
      priority: 5,
      supportedContentTypes: new Set(['text/html']),
    }));

    const doc = makeFetchedDocument({ contentType: 'text/html' });
    const result = registry.select(doc);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect((result.value as MockParser).name).toBe('high-priority');
    }
  });

  it('selects by URL pattern when content type also matches', () => {
    const registry = new ParserRegistry();
    registry.register(makeDescriptor({
      parserId: 'generic-html',
      priority: 10,
      supportedContentTypes: new Set(['text/html']),
      urlPatterns: null,
    }));
    registry.register(makeDescriptor({
      parserId: 'feed-parser',
      priority: 10,
      supportedContentTypes: new Set(['text/html']),
      urlPatterns: [/\/feed$/],
    }));

    const doc = makeFetchedDocument({
      url: 'https://example.com/feed',
      contentType: 'text/html',
    });
    const result = registry.select(doc);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect((result.value as MockParser).name).toBe('feed-parser');
    }
  });

  it('selects by URL pattern when content type does not match', () => {
    const registry = new ParserRegistry();
    registry.register(makeDescriptor({
      parserId: 'json-parser',
      supportedContentTypes: new Set(['application/json']),
      urlPatterns: [/\.json$/],
    }));

    const doc = makeFetchedDocument({
      url: 'https://example.com/data.json',
      contentType: 'text/plain',
    });
    const result = registry.select(doc);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect((result.value as MockParser).name).toBe('json-parser');
    }
  });

  it('selects by structural signal in body', () => {
    const registry = new ParserRegistry();
    registry.register(makeDescriptor({
      parserId: 'rss-parser',
      supportedContentTypes: new Set(['application/rss+xml']),
      structuralSignals: ['<rss', '<channel>'],
    }));

    const doc = makeFetchedDocument({
      url: 'https://example.com/unknown',
      contentType: 'text/xml',
      bodyBytes: Buffer.from('<rss version="2.0"><channel><item></item></channel></rss>'),
    });
    const result = registry.select(doc);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect((result.value as MockParser).name).toBe('rss-parser');
    }
  });

  it('returns error when no parser matches', () => {
    const registry = new ParserRegistry();
    // No parsers registered

    const doc = makeFetchedDocument({ contentType: 'application/octet-stream' });
    const result = registry.select(doc);
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.message).toContain('No parser found');
    }
  });

  it('falls back to first registered parser as last resort', () => {
    const registry = new ParserRegistry();
    registry.register(makeDescriptor({
      parserId: 'fallback',
      priority: 100,
      supportedContentTypes: new Set(['application/octet-stream']),
    }));

    const doc = makeFetchedDocument({
      contentType: 'text/csv',
      url: 'https://example.com/data.csv',
      bodyBytes: Buffer.from('a,b,c'),
    });
    // No content-type, URL, or structural match - falls back to first descriptor
    const result = registry.select(doc);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect((result.value as MockParser).name).toBe('fallback');
    }
  });

  it('tracks registered count', () => {
    const registry = new ParserRegistry();
    expect(registry.getRegisteredCount()).toBe(0);
    registry.register(makeDescriptor({ parserId: 'a' }));
    registry.register(makeDescriptor({ parserId: 'b' }));
    expect(registry.getRegisteredCount()).toBe(2);
  });

  it('normalizes content type for matching', () => {
    const registry = new ParserRegistry();
    registry.register(makeDescriptor({
      parserId: 'html-parser',
      supportedContentTypes: new Set(['text/html']),
    }));

    const doc = makeFetchedDocument({ contentType: 'text/html; charset=utf-8' });
    const result = registry.select(doc);
    expect(result.isOk()).toBe(true);
  });
});
