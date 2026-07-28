import type { Result } from 'neverthrow';
import type { FetchedDocument, FetchProvenance } from '../safe-fetch/types.js';
import type { IngestionError } from '../error/types.js';

export enum ContentTypeTag {
  JOB_POSTING = 'JOB_POSTING',
  BLOG_POST = 'BLOG_POST',
  EVENT = 'EVENT',
  DOCUMENTATION = 'DOCUMENTATION',
  UNKNOWN = 'UNKNOWN',
}

export enum EnrichmentStatus {
  NONE = 'NONE',
  ENRICHMENT_PENDING = 'ENRICHMENT_PENDING',
  ENRICHED = 'ENRICHED',
  ENRICHMENT_FAILED = 'ENRICHMENT_FAILED',
}

export enum SourceType {
  HTML_PAGE = 'HTML_PAGE',
  RSS_FEED = 'RSS_FEED',
  ATOM_FEED = 'ATOM_FEED',
  JSON_LD = 'JSON_LD',
  SITEMAP = 'SITEMAP',
}

export interface CanonicalContent {
  contentId: string;
  sourceUrl: string;
  contentHash: string;
  title: string | null;
  description: string | null;
  bodyText: string | null;
  bodyHtmlSanitised: string | null;
  structuredData: Record<string, unknown> | null;
  publishedAt: Date | null;
  modifiedAt: Date | null;
  author: string | null;
  contentTypeTag: ContentTypeTag;
  language: string | null;
  parserId: string;
  parserVersion: string;
  provenance: FetchProvenance;
  enrichmentStatus: EnrichmentStatus;
  enrichmentMeta: AiInvocationMeta | null;
  enrichmentPayload: Record<string, unknown> | null;
  warnings: string[];
  partial: boolean;
  createdAt: Date;
}

export interface AiInvocationMeta {
  invocationId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  invokedAt: Date;
  completedAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  capability: string;
}

export interface SourceParser {
  parse(document: FetchedDocument): Promise<Result<CanonicalContent[], IngestionError>>;
}

export interface ParserDescriptor {
  parserId: string;
  parserVersion: string;
  priority: number;
  supportedContentTypes: Set<string>;
  urlPatterns: RegExp[] | null;
  structuralSignals: string[] | null;
  instance: SourceParser;
}
