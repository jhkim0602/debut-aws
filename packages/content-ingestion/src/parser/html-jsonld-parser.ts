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

const PARSER_ID = 'html-jsonld-parser';
const PARSER_VERSION = '1.0.0';

const JSON_LD_TYPE_MAP: Record<string, ContentTypeTag> = {
  'JobPosting': ContentTypeTag.JOB_POSTING,
  'BlogPosting': ContentTypeTag.BLOG_POST,
  'Article': ContentTypeTag.BLOG_POST,
  'NewsArticle': ContentTypeTag.BLOG_POST,
  'Event': ContentTypeTag.EVENT,
  'TechArticle': ContentTypeTag.DOCUMENTATION,
  'WebPage': ContentTypeTag.UNKNOWN,
};

function classifyByJsonLdType(type: unknown): ContentTypeTag {
  if (typeof type === 'string') {
    return JSON_LD_TYPE_MAP[type] ?? ContentTypeTag.UNKNOWN;
  }
  if (Array.isArray(type)) {
    for (const t of type) {
      if (typeof t === 'string' && JSON_LD_TYPE_MAP[t] !== undefined) {
        return JSON_LD_TYPE_MAP[t]!;
      }
    }
  }
  return ContentTypeTag.UNKNOWN;
}

function extractStringField(obj: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function extractDateField(obj: Record<string, unknown>, ...keys: string[]): Date | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      const d = new Date(val);
      if (!isNaN(d.getTime())) return d;
    }
  }
  return null;
}

function extractAuthor(obj: Record<string, unknown>): string | null {
  const author = obj['author'];
  if (typeof author === 'string') return author;
  if (author && typeof author === 'object' && !Array.isArray(author)) {
    const name = (author as Record<string, unknown>)['name'];
    if (typeof name === 'string') return name;
  }
  if (Array.isArray(author) && author.length > 0) {
    const first = author[0];
    if (typeof first === 'string') return first;
    if (first && typeof first === 'object') {
      const name = (first as Record<string, unknown>)['name'];
      if (typeof name === 'string') return name;
    }
  }
  return null;
}

function buildCanonicalFromJsonLd(
  doc: FetchedDocument,
  jsonLd: Record<string, unknown>,
  bodyText: string | null,
  bodyHtml: string | null,
): CanonicalContent {
  const title = extractStringField(jsonLd, 'name', 'headline') ?? null;
  const description = extractStringField(jsonLd, 'description') ?? null;
  const contentHash = computeContentHash(doc.bodyBytes);
  const contentId = generateContentId(contentHash, doc.url);

  return {
    contentId,
    sourceUrl: doc.url,
    contentHash,
    title,
    description,
    bodyText,
    bodyHtmlSanitised: bodyHtml,
    structuredData: jsonLd,
    publishedAt: extractDateField(jsonLd, 'datePublished', 'startDate'),
    modifiedAt: extractDateField(jsonLd, 'dateModified'),
    author: extractAuthor(jsonLd),
    contentTypeTag: classifyByJsonLdType(jsonLd['@type']),
    language: extractStringField(jsonLd, 'inLanguage'),
    parserId: PARSER_ID,
    parserVersion: PARSER_VERSION,
    provenance: doc.provenance,
    enrichmentStatus: EnrichmentStatus.NONE,
    enrichmentMeta: null,
    enrichmentPayload: null,
    warnings: [],
    partial: false,
    createdAt: new Date(),
  };
}

function buildCanonicalFromMeta(
  doc: FetchedDocument,
  $: cheerio.CheerioAPI,
  bodyText: string | null,
  bodyHtml: string | null,
): CanonicalContent {
  const ogTitle = $('meta[property="og:title"]').attr('content') ?? null;
  const ogDescription = $('meta[property="og:description"]').attr('content') ?? null;
  const htmlTitle = $('title').first().text().trim() || null;
  const metaDescription = $('meta[name="description"]').attr('content') ?? null;
  const ogType = $('meta[property="og:type"]').attr('content') ?? null;
  const author = $('meta[name="author"]').attr('content') ?? null;
  const language = $('html').attr('lang') ?? null;
  const datePublished = $('meta[property="article:published_time"]').attr('content') ?? null;
  const dateModified = $('meta[property="article:modified_time"]').attr('content') ?? null;

  const title = ogTitle || htmlTitle;
  const description = ogDescription || metaDescription;

  let contentTypeTag = ContentTypeTag.UNKNOWN;
  if (ogType === 'article') contentTypeTag = ContentTypeTag.BLOG_POST;

  const contentHash = computeContentHash(doc.bodyBytes);
  const contentId = generateContentId(contentHash, doc.url);

  const structuredData: Record<string, unknown> = {};
  if (ogTitle) structuredData['og:title'] = ogTitle;
  if (ogDescription) structuredData['og:description'] = ogDescription;
  if (ogType) structuredData['og:type'] = ogType;

  return {
    contentId,
    sourceUrl: doc.url,
    contentHash,
    title,
    description,
    bodyText,
    bodyHtmlSanitised: bodyHtml,
    structuredData: Object.keys(structuredData).length > 0 ? structuredData : null,
    publishedAt: datePublished ? new Date(datePublished) : null,
    modifiedAt: dateModified ? new Date(dateModified) : null,
    author,
    contentTypeTag,
    language,
    parserId: PARSER_ID,
    parserVersion: PARSER_VERSION,
    provenance: doc.provenance,
    enrichmentStatus: EnrichmentStatus.NONE,
    enrichmentMeta: null,
    enrichmentPayload: null,
    warnings: [],
    partial: false,
    createdAt: new Date(),
  };
}

export class HtmlJsonLdParser implements SourceParser {
  async parse(document: FetchedDocument): Promise<Result<CanonicalContent[], IngestionError>> {
    try {
      const html = document.bodyBytes.toString('utf-8');
      const $ = cheerio.load(html);

      // Extract body text and sanitized HTML
      const bodyElement = $('body').clone();
      bodyElement.find('script, style, nav, header, footer').remove();
      const bodyText = bodyElement.text().replace(/\s+/g, ' ').trim() || null;
      const mainContent = $('main').html() || $('article').html() || $('body').html() || '';
      const bodyHtml = sanitizeHtml(mainContent);

      // Try JSON-LD first
      const jsonLdScripts = $('script[type="application/ld+json"]');
      const results: CanonicalContent[] = [];

      if (jsonLdScripts.length > 0) {
        jsonLdScripts.each((_, el) => {
          const text = $(el).text().trim();
          if (!text) return;
          try {
            const parsed = JSON.parse(text) as unknown;
            if (Array.isArray(parsed)) {
              for (const item of parsed) {
                if (item && typeof item === 'object' && '@context' in (item as object)) {
                  results.push(buildCanonicalFromJsonLd(document, item as Record<string, unknown>, bodyText, bodyHtml));
                }
              }
            } else if (parsed && typeof parsed === 'object') {
              const obj = parsed as Record<string, unknown>;
              if ('@graph' in obj && Array.isArray(obj['@graph'])) {
                for (const item of obj['@graph'] as unknown[]) {
                  if (item && typeof item === 'object') {
                    results.push(buildCanonicalFromJsonLd(document, item as Record<string, unknown>, bodyText, bodyHtml));
                  }
                }
              } else {
                results.push(buildCanonicalFromJsonLd(document, obj, bodyText, bodyHtml));
              }
            }
          } catch {
            // Invalid JSON-LD, skip this script tag
          }
        });
      }

      // If no JSON-LD found, fall back to Open Graph / meta tags
      if (results.length === 0) {
        results.push(buildCanonicalFromMeta(document, $, bodyText, bodyHtml));
      }

      return ok(results);
    } catch (error) {
      return err(createIngestionError({
        code: IngestionErrorCode.INGESTION_PARSE_FAILED,
        message: `HTML/JSON-LD parse failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        correlationId: document.provenance.correlationId,
        url: document.url,
      }));
    }
  }
}
