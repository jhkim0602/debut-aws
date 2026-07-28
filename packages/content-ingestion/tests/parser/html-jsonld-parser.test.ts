import { describe, it, expect } from 'vitest';
import { HtmlJsonLdParser } from '../../src/parser/html-jsonld-parser.js';
import { ContentTypeTag } from '../../src/parser/types.js';
import type { FetchedDocument, FetchProvenance } from '../../src/safe-fetch/types.js';

function makeFetchedDocument(html: string, url = 'https://example.com/page'): FetchedDocument {
  const bodyBytes = Buffer.from(html, 'utf-8');
  const provenance: FetchProvenance = {
    requestedUrl: url,
    finalUrl: url,
    redirectChain: [],
    resolvedIp: '93.184.216.34',
    tlsVerified: true,
    tlsProtocolVersion: 'TLSv1.3',
    tlsCipherSuite: null,
    certificateFingerprintSha256: null,
    dnsLookupMs: 5,
    connectMs: 20,
    ttfbMs: 50,
    totalMs: 100,
    contentHash: 'abc123',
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
    url,
    finalUrl: url,
    redirectChain: [],
    statusCode: 200,
    contentType: 'text/html',
    charset: 'utf-8',
    bodyBytes,
    compressedSize: bodyBytes.length,
    decompressedSize: bodyBytes.length,
    contentHash: 'abc123',
    fetchedAt: new Date(),
    provenance,
    policyId: 'test',
    responseHeaders: {},
  };
}

describe('HTML JSON-LD Parser', () => {
  const parser = new HtmlJsonLdParser();

  it('extracts JSON-LD JobPosting data', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
        {"@context":"https://schema.org","@type":"JobPosting","name":"Engineer","description":"Build things"}
        </script>
      </head><body><p>Content</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.length).toBeGreaterThan(0);
      expect(result.value[0]!.contentTypeTag).toBe(ContentTypeTag.JOB_POSTING);
      expect(result.value[0]!.title).toBe('Engineer');
    }
  });

  it('extracts JSON-LD BlogPosting type', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
        {"@context":"https://schema.org","@type":"BlogPosting","headline":"My Blog","description":"A post"}
        </script>
      </head><body><p>Blog content</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.contentTypeTag).toBe(ContentTypeTag.BLOG_POST);
      expect(result.value[0]!.title).toBe('My Blog');
    }
  });

  it('falls back to OG meta tags when no JSON-LD present', async () => {
    const html = `
      <html><head>
        <meta property="og:title" content="OG Title">
        <meta property="og:description" content="OG Desc">
        <meta property="og:type" content="article">
      </head><body><p>Body text</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.title).toBe('OG Title');
      expect(result.value[0]!.description).toBe('OG Desc');
      expect(result.value[0]!.contentTypeTag).toBe(ContentTypeTag.BLOG_POST);
    }
  });

  it('extracts author from JSON-LD object', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
        {"@context":"https://schema.org","@type":"Article","author":{"name":"John Doe"},"headline":"Test"}
        </script>
      </head><body><p>Content</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.author).toBe('John Doe');
    }
  });

  it('extracts date fields from JSON-LD', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
        {"@context":"https://schema.org","@type":"Article","headline":"Dated","datePublished":"2024-01-15","dateModified":"2024-02-01"}
        </script>
      </head><body><p>Content</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.publishedAt).toBeInstanceOf(Date);
      expect(result.value[0]!.modifiedAt).toBeInstanceOf(Date);
    }
  });

  it('handles @graph arrays in JSON-LD', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
        {"@context":"https://schema.org","@graph":[
          {"@type":"Article","headline":"First"},
          {"@type":"Article","headline":"Second"}
        ]}
        </script>
      </head><body><p>Content</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.length).toBe(2);
      expect(result.value[0]!.title).toBe('First');
      expect(result.value[1]!.title).toBe('Second');
    }
  });

  it('skips invalid JSON-LD and falls back to meta tags', async () => {
    const html = `
      <html><head>
        <title>Page Title</title>
        <script type="application/ld+json">invalid json{{{</script>
      </head><body><p>Content</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      // Falls back to meta/title extraction
      expect(result.value.length).toBe(1);
      expect(result.value[0]!.title).toBe('Page Title');
    }
  });

  it('classifies Event type from JSON-LD', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
        {"@context":"https://schema.org","@type":"Event","name":"Conference","startDate":"2024-06-01"}
        </script>
      </head><body><p>Event details</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.contentTypeTag).toBe(ContentTypeTag.EVENT);
    }
  });

  it('returns sanitized body HTML', async () => {
    const html = `
      <html><head>
        <script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"T"}</script>
      </head><body><p>Safe</p><script>alert(1)</script></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.bodyHtmlSanitised).not.toContain('alert');
    }
  });

  it('extracts body text without scripts/styles/nav', async () => {
    const html = `
      <html><head></head><body>
        <nav>Nav content</nav>
        <p>Main paragraph</p>
        <script>var x = 1;</script>
      </body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.bodyText).toContain('Main paragraph');
      expect(result.value[0]!.bodyText).not.toContain('var x');
      expect(result.value[0]!.bodyText).not.toContain('Nav content');
    }
  });

  it('extracts language from html lang attribute on OG fallback', async () => {
    const html = `
      <html lang="ko"><head>
        <meta property="og:title" content="Korean Page">
      </head><body><p>Content</p></body></html>
    `;
    const result = await parser.parse(makeFetchedDocument(html));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.language).toBe('ko');
    }
  });
});
