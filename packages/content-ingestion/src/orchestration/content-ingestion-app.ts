import { v4 as uuidv4 } from 'uuid';
import { ok, err, type Result } from 'neverthrow';
import type { IngestionError } from '../error/types.js';
import { IngestionErrorCode } from '../error/types.js';
import { createIngestionError } from '../error/factories.js';
import type { SafeFetchPort } from '../safe-fetch/safe-fetch-port.js';
import type { ParserRegistry } from '../parser/parser-registry.js';
import type { CanonicalContent } from '../parser/types.js';
import { EnrichmentStatus } from '../parser/types.js';
import type { EnrichmentPort } from '../enrichment/types.js';
import { type IngestionRun, type IngestCommand, RunStatus } from './types.js';
import { applyPartialResultPolicy } from './partial-result-policy.js';

const DEFAULT_ALLOWED_CONTENT_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'application/xml',
  'text/xml',
  'application/rss+xml',
  'application/atom+xml',
  'application/json',
  'application/ld+json',
]);

const DEFAULT_FETCH_REQUEST = {
  connectTimeoutMs: 10_000,
  readTimeoutMs: 30_000,
  totalTimeoutMs: 60_000,
  maxCompressedBytes: 10 * 1024 * 1024,
  maxDecompressedBytes: 50 * 1024 * 1024,
  maxRedirectHops: 5,
  followRedirects: true,
  userAgent: 'ContentIngestionBot/1.0',
  acceptEncoding: new Set(['gzip', 'deflate', 'br']),
} as const;

export class ContentIngestionApp {
  constructor(
    private safeFetchPort: SafeFetchPort,
    private parserRegistry: ParserRegistry,
    private enrichmentPort?: EnrichmentPort,
  ) {}

  async ingest(correlationId: string, command: IngestCommand): Promise<Result<IngestionRun, IngestionError>> {
    const startedAt = new Date();
    const runId = uuidv4();
    const successItems: CanonicalContent[] = [];
    const failedItems: IngestionError[] = [];

    for (const url of command.urls) {
      const result = await this.processUrl(correlationId, url, command);
      if (result.isOk()) {
        successItems.push(...result.value);
      } else {
        failedItems.push(result.error);
      }
    }

    // Apply enrichment if configured
    if (this.enrichmentPort && command.enrichmentCapability) {
      const enrichedItems: CanonicalContent[] = [];
      for (const item of successItems) {
        const enriched = await this.enrichItem(item, command.enrichmentCapability);
        enrichedItems.push(enriched);
      }
      successItems.length = 0;
      successItems.push(...enrichedItems);
    }

    const policyResult = applyPartialResultPolicy({
      successItems,
      failedItems,
      policy: command.partialResultPolicy,
      correlationId,
    });

    const completedAt = new Date();

    const run: IngestionRun = {
      runId,
      correlationId,
      status: policyResult.status,
      canonicalItems: policyResult.canonicalItems,
      errors: policyResult.errors,
      fatalError: policyResult.fatalError,
      startedAt,
      completedAt,
      totalDurationMs: completedAt.getTime() - startedAt.getTime(),
    };

    if (policyResult.status === RunStatus.FAILED && policyResult.fatalError) {
      return err(policyResult.fatalError);
    }

    return ok(run);
  }

  private async processUrl(
    correlationId: string,
    url: string,
    command: IngestCommand,
  ): Promise<Result<CanonicalContent[], IngestionError>> {
    // Fetch
    const fetchResult = await this.safeFetchPort.fetch({
      url,
      policyId: command.policyId,
      allowedContentTypes: DEFAULT_ALLOWED_CONTENT_TYPES,
      connectTimeoutMs: DEFAULT_FETCH_REQUEST.connectTimeoutMs,
      readTimeoutMs: DEFAULT_FETCH_REQUEST.readTimeoutMs,
      totalTimeoutMs: DEFAULT_FETCH_REQUEST.totalTimeoutMs,
      maxCompressedBytes: DEFAULT_FETCH_REQUEST.maxCompressedBytes,
      maxDecompressedBytes: DEFAULT_FETCH_REQUEST.maxDecompressedBytes,
      maxRedirectHops: DEFAULT_FETCH_REQUEST.maxRedirectHops,
      followRedirects: DEFAULT_FETCH_REQUEST.followRedirects,
      callerCorrelationId: correlationId,
      userAgent: DEFAULT_FETCH_REQUEST.userAgent,
      acceptEncoding: DEFAULT_FETCH_REQUEST.acceptEncoding,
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

    return ok(parseResult.value);
  }

  private async enrichItem(item: CanonicalContent, capability: string): Promise<CanonicalContent> {
    if (!this.enrichmentPort || !item.bodyText) {
      return item;
    }

    try {
      const response = await this.enrichmentPort.enrich({
        text: item.bodyText,
        capability,
      });

      return {
        ...item,
        enrichmentStatus: EnrichmentStatus.ENRICHED,
        enrichmentMeta: response.meta,
        enrichmentPayload: response.payload,
      };
    } catch {
      return {
        ...item,
        enrichmentStatus: EnrichmentStatus.ENRICHMENT_FAILED,
        warnings: [...item.warnings, `Enrichment failed for capability: ${capability}`],
      };
    }
  }
}
