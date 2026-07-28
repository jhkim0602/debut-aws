import { ok, err, type Result } from 'neverthrow';
import type { FetchedDocument } from '../safe-fetch/types.js';
import type { IngestionError } from '../error/types.js';
import { IngestionErrorCode } from '../error/types.js';
import { createIngestionError } from '../error/factories.js';
import { computeContentHash } from '../hashing/content-hasher.js';
import { generateContentId } from '../hashing/content-id-generator.js';
import {
  type CanonicalContent,
  type SourceParser,
  ContentTypeTag,
  EnrichmentStatus,
} from './types.js';

const PARSER_ID = 'json-parser';
const PARSER_VERSION = '1.0.0';

const JSON_LD_TYPE_MAP: Record<string, ContentTypeTag> = {
  'JobPosting': ContentTypeTag.JOB_POSTING,
  'BlogPosting': ContentTypeTag.BLOG_POST,
  'Article': ContentTypeTag.BLOG_POST,
  'NewsArticle': ContentTypeTag.BLOG_POST,
  'Event': ContentTypeTag.EVENT,
  'TechArticle': ContentTypeTag.DOCUMENTATION,
};

function classifyJsonLdType(type: unknown): ContentTypeTag {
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

function extractString(obj: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function extractDate(obj: Record<string, unknown>, ...keys: string[]): Date | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string') {
      const d = new Date(val);
      if (!isNaN(d.getTime())) return d;
    }
  }
  return null;
}

function buildFromJsonLd(doc: FetchedDocument, obj: Record<string, unknown>): CanonicalContent {
  const title = extractString(obj, 'name', 'headline');
  const description = extractString(obj, 'description');
  const contentHash = computeContentHash(doc.bodyBytes);
  const contentId = generateContentId(contentHash, doc.url);

  let author: string | null = null;
  const authorField = obj['author'];
  if (typeof authorField === 'string') {
    author = authorField;
  } else if (authorField && typeof authorField === 'object' && !Array.isArray(authorField)) {
    const name = (authorField as Record<string, unknown>)['name'];
    if (typeof name === 'string') author = name;
  }

  return {
    contentId,
    sourceUrl: doc.url,
    contentHash,
    title,
    description,
    bodyText: description,
    bodyHtmlSanitised: null,
    structuredData: obj,
    publishedAt: extractDate(obj, 'datePublished', 'startDate'),
    modifiedAt: extractDate(obj, 'dateModified'),
    author,
    contentTypeTag: classifyJsonLdType(obj['@type']),
    language: extractString(obj, 'inLanguage'),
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

function buildFromGenericJson(doc: FetchedDocument, obj: Record<string, unknown>): CanonicalContent {
  const title = extractString(obj, 'title', 'name', 'headline');
  const description = extractString(obj, 'description', 'summary', 'content', 'text');
  const contentHash = computeContentHash(doc.bodyBytes);
  const contentId = generateContentId(contentHash, doc.url);

  return {
    contentId,
    sourceUrl: doc.url,
    contentHash,
    title,
    description,
    bodyText: description,
    bodyHtmlSanitised: null,
    structuredData: obj,
    publishedAt: extractDate(obj, 'publishedAt', 'published_at', 'date', 'createdAt', 'created_at'),
    modifiedAt: extractDate(obj, 'modifiedAt', 'modified_at', 'updatedAt', 'updated_at'),
    author: extractString(obj, 'author', 'creator', 'by'),
    contentTypeTag: ContentTypeTag.UNKNOWN,
    language: extractString(obj, 'language', 'lang'),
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

export class JsonParser implements SourceParser {
  async parse(document: FetchedDocument): Promise<Result<CanonicalContent[], IngestionError>> {
    try {
      const text = document.bodyBytes.toString('utf-8');
      const parsed = JSON.parse(text) as unknown;

      if (parsed === null || typeof parsed !== 'object') {
        return err(createIngestionError({
          code: IngestionErrorCode.INGESTION_PARSE_FAILED,
          message: 'JSON root is not an object or array',
          correlationId: document.provenance.correlationId,
          url: document.url,
        }));
      }

      const results: CanonicalContent[] = [];

      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const obj = item as Record<string, unknown>;
            if ('@context' in obj) {
              results.push(buildFromJsonLd(document, obj));
            } else {
              results.push(buildFromGenericJson(document, obj));
            }
          }
        }
      } else {
        const obj = parsed as Record<string, unknown>;
        if ('@context' in obj) {
          // JSON-LD document
          if ('@graph' in obj && Array.isArray(obj['@graph'])) {
            for (const item of obj['@graph'] as unknown[]) {
              if (item && typeof item === 'object' && !Array.isArray(item)) {
                results.push(buildFromJsonLd(document, item as Record<string, unknown>));
              }
            }
          } else {
            results.push(buildFromJsonLd(document, obj));
          }
        } else {
          results.push(buildFromGenericJson(document, obj));
        }
      }

      if (results.length === 0) {
        return err(createIngestionError({
          code: IngestionErrorCode.INGESTION_PARSE_FAILED,
          message: 'No parseable content items found in JSON',
          correlationId: document.provenance.correlationId,
          url: document.url,
        }));
      }

      return ok(results);
    } catch (error) {
      return err(createIngestionError({
        code: IngestionErrorCode.INGESTION_PARSE_FAILED,
        message: `JSON parse failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        correlationId: document.provenance.correlationId,
        url: document.url,
      }));
    }
  }
}
