import { ok, err, type Result } from 'neverthrow';
import type { IngestionError } from '../error/types.js';
import { IngestionErrorCode } from '../error/types.js';
import { createIngestionError } from '../error/factories.js';
import type { SafeFetchPort } from '../safe-fetch/safe-fetch-port.js';
import type { ParserRegistry } from '../parser/parser-registry.js';
import { ContentTypeTag } from '../parser/types.js';
import { sanitizeHtml } from '../parser/html-sanitizer.js';
import type { JobPostingUrlRequest, JobPostingDraft, SalaryRange } from './types.js';

const ALLOWED_CONTENT_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'application/json',
  'application/ld+json',
]);

export class JobPostingUrlImporter {
  constructor(
    private safeFetchPort: SafeFetchPort,
    private parserRegistry: ParserRegistry,
  ) {}

  async extractDraft(
    correlationId: string,
    request: JobPostingUrlRequest,
  ): Promise<Result<JobPostingDraft, IngestionError>> {
    // Fetch the URL
    const fetchResult = await this.safeFetchPort.fetch({
      url: request.url,
      policyId: request.policyId,
      allowedContentTypes: ALLOWED_CONTENT_TYPES,
      connectTimeoutMs: 10_000,
      readTimeoutMs: 30_000,
      totalTimeoutMs: 60_000,
      maxCompressedBytes: 10 * 1024 * 1024,
      maxDecompressedBytes: 50 * 1024 * 1024,
      maxRedirectHops: 5,
      followRedirects: true,
      callerCorrelationId: correlationId,
      userAgent: 'ContentIngestionBot/1.0',
      acceptEncoding: new Set(['gzip', 'deflate', 'br']),
    });

    if (fetchResult.isErr()) {
      return err(fetchResult.error);
    }

    const document = fetchResult.value;

    // Select parser
    const parserResult = this.parserRegistry.select(document);
    if (parserResult.isErr()) {
      return err(parserResult.error);
    }

    // Parse
    const parseResult = await parserResult.value.parse(document);
    if (parseResult.isErr()) {
      return err(parseResult.error);
    }

    const items = parseResult.value;
    if (items.length === 0) {
      return err(createIngestionError({
        code: IngestionErrorCode.INGESTION_PARSE_FAILED,
        message: 'No content items extracted from job posting URL',
        correlationId,
        url: request.url,
      }));
    }

    // Prefer item tagged as JOB_POSTING, otherwise use first item
    const jobItem = items.find(i => i.contentTypeTag === ContentTypeTag.JOB_POSTING) ?? items[0]!;

    // Extract job-posting-specific fields from structured data
    const structuredData = jobItem.structuredData ?? {};
    const salary = extractSalary(structuredData);
    const company = extractCompany(structuredData);
    const location = extractLocation(structuredData);
    const employmentType = extractEmploymentType(structuredData);

    // Sanitize description HTML
    const descriptionHtml = jobItem.bodyHtmlSanitised
      ? sanitizeHtml(jobItem.bodyHtmlSanitised)
      : null;

    const draft: JobPostingDraft = {
      sourceUrl: request.url,
      title: jobItem.title,
      company,
      location,
      descriptionText: jobItem.bodyText,
      descriptionHtml,
      salary,
      employmentType,
      publishedAt: jobItem.publishedAt,
      contentId: jobItem.contentId,
      contentHash: jobItem.contentHash,
      structuredData: jobItem.structuredData,
    };

    return ok(draft);
  }
}

function extractSalary(data: Record<string, unknown>): SalaryRange | null {
  const baseSalary = data['baseSalary'];
  if (!baseSalary || typeof baseSalary !== 'object') return null;

  const salary = baseSalary as Record<string, unknown>;
  const value = salary['value'];

  if (value && typeof value === 'object') {
    const valueObj = value as Record<string, unknown>;
    return {
      min: typeof valueObj['minValue'] === 'number' ? valueObj['minValue'] : null,
      max: typeof valueObj['maxValue'] === 'number' ? valueObj['maxValue'] : null,
      currency: typeof salary['currency'] === 'string' ? salary['currency'] : null,
      period: typeof valueObj['unitText'] === 'string' ? valueObj['unitText'] : null,
    };
  }

  if (typeof value === 'number') {
    return {
      min: value,
      max: value,
      currency: typeof salary['currency'] === 'string' ? salary['currency'] : null,
      period: null,
    };
  }

  return null;
}

function extractCompany(data: Record<string, unknown>): string | null {
  const org = data['hiringOrganization'];
  if (typeof org === 'string') return org;
  if (org && typeof org === 'object') {
    const name = (org as Record<string, unknown>)['name'];
    if (typeof name === 'string') return name;
  }
  return null;
}

function extractLocation(data: Record<string, unknown>): string | null {
  const loc = data['jobLocation'];
  if (typeof loc === 'string') return loc;
  if (loc && typeof loc === 'object') {
    const address = (loc as Record<string, unknown>)['address'];
    if (typeof address === 'string') return address;
    if (address && typeof address === 'object') {
      const addr = address as Record<string, unknown>;
      const parts: string[] = [];
      if (typeof addr['addressLocality'] === 'string') parts.push(addr['addressLocality']);
      if (typeof addr['addressRegion'] === 'string') parts.push(addr['addressRegion']);
      if (typeof addr['addressCountry'] === 'string') parts.push(addr['addressCountry']);
      return parts.length > 0 ? parts.join(', ') : null;
    }
    const name = (loc as Record<string, unknown>)['name'];
    if (typeof name === 'string') return name;
  }
  return null;
}

function extractEmploymentType(data: Record<string, unknown>): string | null {
  const type = data['employmentType'];
  if (typeof type === 'string') return type;
  if (Array.isArray(type) && type.length > 0 && typeof type[0] === 'string') {
    return type[0];
  }
  return null;
}
