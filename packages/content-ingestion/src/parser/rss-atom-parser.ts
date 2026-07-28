import * as cheerio from 'cheerio';
import { ok, err, type Result } from 'neverthrow';
import type { FetchedDocument } from '../safe-fetch/types.js';
import type { IngestionError } from '../error/types.js';
import { IngestionErrorCode } from '../error/types.js';
import { createIngestionError } from '../error/factories.js';
import { computeContentHash } from '../hashing/content-hasher.js';
import { generateContentId } from '../hashing/content-id-generator.js';
import { sanitizeHtml } from './html-sanitizer.js';
import {
  type CanonicalContent,
  type SourceParser,
  ContentTypeTag,
  EnrichmentStatus,
} from './types.js';

const PARSER_ID = 'rss-atom-parser';
const PARSER_VERSION = '1.0.0';

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value.trim());
  return isNaN(d.getTime()) ? null : d;
}

function textContent($: cheerio.CheerioAPI, parent: cheerio.Cheerio<any>, selector: string): string | null {
  const el = parent.find(selector).first();
  if (el.length === 0) return null;
  const text = el.text().trim();
  return text.length > 0 ? text : null;
}

function parseRssItems(doc: FetchedDocument, $: cheerio.CheerioAPI): CanonicalContent[] {
  const results: CanonicalContent[] = [];
  const items = $('item');

  items.each((_, el) => {
    const item = $(el);
    const title = textContent($, item, 'title');
    const link = textContent($, item, 'link');
    const description = textContent($, item, 'description');
    const pubDate = textContent($, item, 'pubDate');
    const author = textContent($, item, 'author') ?? textContent($, item, 'dc\\:creator');
    const category = textContent($, item, 'category');

    const sourceUrl = link || doc.url;
    const bodyText = description ? cheerio.load(description).text().trim() || null : null;
    const bodyHtml = description ? sanitizeHtml(description) : null;

    const itemContent = `${title ?? ''}:${link ?? ''}:${description ?? ''}`;
    const contentHash = computeContentHash(itemContent);
    const contentId = generateContentId(contentHash, sourceUrl);

    const structuredData: Record<string, unknown> = {};
    if (category) structuredData['category'] = category;

    results.push({
      contentId,
      sourceUrl,
      contentHash,
      title,
      description: description ? cheerio.load(description).text().trim() || null : null,
      bodyText,
      bodyHtmlSanitised: bodyHtml,
      structuredData: Object.keys(structuredData).length > 0 ? structuredData : null,
      publishedAt: parseDate(pubDate),
      modifiedAt: null,
      author,
      contentTypeTag: ContentTypeTag.BLOG_POST,
      language: $('channel > language').first().text().trim() || null,
      parserId: PARSER_ID,
      parserVersion: PARSER_VERSION,
      provenance: doc.provenance,
      enrichmentStatus: EnrichmentStatus.NONE,
      enrichmentMeta: null,
      enrichmentPayload: null,
      warnings: [],
      partial: false,
      createdAt: new Date(),
    });
  });

  return results;
}

function parseAtomEntries(doc: FetchedDocument, $: cheerio.CheerioAPI): CanonicalContent[] {
  const results: CanonicalContent[] = [];
  const entries = $('entry');

  entries.each((_, el) => {
    const entry = $(el);
    const title = textContent($, entry, 'title');
    const linkEl = entry.find('link[rel="alternate"]').first();
    const link = linkEl.attr('href') ?? entry.find('link').first().attr('href') ?? null;
    const summary = textContent($, entry, 'summary');
    const content = textContent($, entry, 'content');
    const updated = textContent($, entry, 'updated');
    const published = textContent($, entry, 'published');
    const authorName = textContent($, entry, 'author > name');
    const category = entry.find('category').first().attr('term') ?? null;

    const sourceUrl = link || doc.url;
    const bodySource = content || summary || '';
    const bodyText = bodySource ? cheerio.load(bodySource).text().trim() || null : null;
    const bodyHtml = bodySource ? sanitizeHtml(bodySource) : null;

    const entryContent = `${title ?? ''}:${link ?? ''}:${bodySource}`;
    const contentHash = computeContentHash(entryContent);
    const contentId = generateContentId(contentHash, sourceUrl);

    const structuredData: Record<string, unknown> = {};
    if (category) structuredData['category'] = category;

    results.push({
      contentId,
      sourceUrl,
      contentHash,
      title,
      description: summary,
      bodyText,
      bodyHtmlSanitised: bodyHtml,
      structuredData: Object.keys(structuredData).length > 0 ? structuredData : null,
      publishedAt: parseDate(published) ?? parseDate(updated),
      modifiedAt: parseDate(updated),
      author: authorName,
      contentTypeTag: ContentTypeTag.BLOG_POST,
      language: $('feed').attr('xml:lang') ?? null,
      parserId: PARSER_ID,
      parserVersion: PARSER_VERSION,
      provenance: doc.provenance,
      enrichmentStatus: EnrichmentStatus.NONE,
      enrichmentMeta: null,
      enrichmentPayload: null,
      warnings: [],
      partial: false,
      createdAt: new Date(),
    });
  });

  return results;
}

export class RssAtomParser implements SourceParser {
  async parse(document: FetchedDocument): Promise<Result<CanonicalContent[], IngestionError>> {
    try {
      const xml = document.bodyBytes.toString('utf-8');
      const $ = cheerio.load(xml, { xml: true });

      // Detect feed type
      const isAtom = $('feed').length > 0;
      const isRss = $('rss').length > 0 || $('channel').length > 0;

      let results: CanonicalContent[];

      if (isAtom) {
        results = parseAtomEntries(document, $);
      } else if (isRss) {
        results = parseRssItems(document, $);
      } else {
        return err(createIngestionError({
          code: IngestionErrorCode.INGESTION_PARSE_FAILED,
          message: 'Document is neither RSS nor Atom feed',
          correlationId: document.provenance.correlationId,
          url: document.url,
        }));
      }

      if (results.length === 0) {
        return err(createIngestionError({
          code: IngestionErrorCode.INGESTION_PARSE_FAILED,
          message: 'Feed contains no items or entries',
          correlationId: document.provenance.correlationId,
          url: document.url,
        }));
      }

      return ok(results);
    } catch (error) {
      return err(createIngestionError({
        code: IngestionErrorCode.INGESTION_PARSE_FAILED,
        message: `RSS/Atom parse failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        correlationId: document.provenance.correlationId,
        url: document.url,
      }));
    }
  }
}
