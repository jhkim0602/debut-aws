import { describe, it, expect } from 'vitest';
import { RssAtomParser } from '../../src/parser/rss-atom-parser.js';
import { ContentTypeTag } from '../../src/parser/types.js';
import type { FetchedDocument, FetchProvenance } from '../../src/safe-fetch/types.js';

function makeFetchedDocument(xml: string, url = 'https://example.com/feed.xml'): FetchedDocument {
  const bodyBytes = Buffer.from(xml, 'utf-8');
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
    contentHash: 'feed-hash',
    compressedSize: bodyBytes.length,
    decompressedSize: bodyBytes.length,
    contentType: 'application/rss+xml',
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
    contentType: 'application/rss+xml',
    charset: 'utf-8',
    bodyBytes,
    compressedSize: bodyBytes.length,
    decompressedSize: bodyBytes.length,
    contentHash: 'feed-hash',
    fetchedAt: new Date(),
    provenance,
    policyId: 'test',
    responseHeaders: {},
  };
}

describe('RSS/Atom Parser', () => {
  const parser = new RssAtomParser();

  it('parses RSS 2.0 feed with items', async () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0">
        <channel>
          <title>Test Feed</title>
          <language>en</language>
          <item>
            <title>Post One</title>
            <link>https://example.com/post-1</link>
            <description>First post body</description>
            <pubDate>Mon, 15 Jan 2024 00:00:00 GMT</pubDate>
          </item>
        </channel>
      </rss>`;
    const result = await parser.parse(makeFetchedDocument(rss));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.length).toBe(1);
      expect(result.value[0]!.title).toBe('Post One');
      expect(result.value[0]!.sourceUrl).toBe('https://example.com/post-1');
      expect(result.value[0]!.contentTypeTag).toBe(ContentTypeTag.BLOG_POST);
    }
  });

  it('parses RSS feed language', async () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0">
        <channel>
          <language>fr</language>
          <item><title>French Post</title><link>https://ex.com/fr</link><description>Bonjour</description></item>
        </channel>
      </rss>`;
    const result = await parser.parse(makeFetchedDocument(rss));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.language).toBe('fr');
    }
  });

  it('parses Atom 1.0 feed with entries', async () => {
    const atom = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">
        <title>Atom Feed</title>
        <entry>
          <title>Atom Entry</title>
          <link rel="alternate" href="https://example.com/entry-1"/>
          <summary>Short summary</summary>
          <content>Full content here</content>
          <published>2024-01-15T00:00:00Z</published>
          <updated>2024-01-16T00:00:00Z</updated>
          <author><name>Jane</name></author>
        </entry>
      </feed>`;
    const result = await parser.parse(makeFetchedDocument(atom));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.length).toBe(1);
      expect(result.value[0]!.title).toBe('Atom Entry');
      expect(result.value[0]!.author).toBe('Jane');
      expect(result.value[0]!.publishedAt).toBeInstanceOf(Date);
      expect(result.value[0]!.modifiedAt).toBeInstanceOf(Date);
    }
  });

  it('parses multiple RSS items', async () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <item><title>A</title><link>https://ex.com/a</link><description>Desc A</description></item>
        <item><title>B</title><link>https://ex.com/b</link><description>Desc B</description></item>
        <item><title>C</title><link>https://ex.com/c</link><description>Desc C</description></item>
      </channel></rss>`;
    const result = await parser.parse(makeFetchedDocument(rss));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.length).toBe(3);
    }
  });

  it('returns error for non-feed XML', async () => {
    const xml = `<?xml version="1.0"?><root><data>Not a feed</data></root>`;
    const result = await parser.parse(makeFetchedDocument(xml));
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.message).toContain('neither RSS nor Atom');
    }
  });

  it('returns error for empty feed (no items)', async () => {
    const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Empty</title></channel></rss>`;
    const result = await parser.parse(makeFetchedDocument(rss));
    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.message).toContain('no items');
    }
  });

  it('extracts pubDate from RSS items', async () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <item><title>Dated</title><link>https://ex.com/d</link><description>body</description><pubDate>Tue, 01 Feb 2024 12:00:00 GMT</pubDate></item>
      </channel></rss>`;
    const result = await parser.parse(makeFetchedDocument(rss));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.publishedAt).toBeInstanceOf(Date);
      expect(result.value[0]!.publishedAt!.getFullYear()).toBe(2024);
    }
  });

  it('extracts category from RSS item', async () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <item><title>Cat</title><link>https://ex.com/c</link><description>body</description><category>Tech</category></item>
      </channel></rss>`;
    const result = await parser.parse(makeFetchedDocument(rss));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.structuredData).toEqual({ category: 'Tech' });
    }
  });

  it('sanitizes HTML in RSS description', async () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <item><title>XSS</title><link>https://ex.com/x</link><description>&lt;p&gt;safe&lt;/p&gt;&lt;script&gt;evil&lt;/script&gt;</description></item>
      </channel></rss>`;
    const result = await parser.parse(makeFetchedDocument(rss));
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value[0]!.bodyHtmlSanitised).not.toContain('script');
    }
  });
});
