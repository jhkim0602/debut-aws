import { ok, err, type Result } from 'neverthrow';
import type { FetchedDocument } from '../safe-fetch/types.js';
import type { IngestionError } from '../error/types.js';
import { IngestionErrorCode } from '../error/types.js';
import { createIngestionError } from '../error/factories.js';
import type { SourceParser, ParserDescriptor } from './types.js';

export class ParserRegistry {
  private descriptors: ParserDescriptor[] = [];

  register(descriptor: ParserDescriptor): void {
    this.descriptors.push(descriptor);
    // Keep sorted by priority (lower number = higher priority)
    this.descriptors.sort((a, b) => a.priority - b.priority);
  }

  select(document: FetchedDocument): Result<SourceParser, IngestionError> {
    // Strategy 1: content-type match
    const contentTypeBase = document.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
    const byContentType = this.descriptors.filter(d =>
      d.supportedContentTypes.has(contentTypeBase),
    );

    if (byContentType.length > 0) {
      // Among content-type matches, try url pattern match
      const withUrlPattern = byContentType.filter(d =>
        d.urlPatterns !== null && d.urlPatterns.some(p => p.test(document.url)),
      );
      if (withUrlPattern.length > 0) {
        return ok(withUrlPattern[0]!.instance);
      }
      return ok(byContentType[0]!.instance);
    }

    // Strategy 2: url pattern match
    const byUrlPattern = this.descriptors.filter(d =>
      d.urlPatterns !== null && d.urlPatterns.some(p => p.test(document.url)),
    );
    if (byUrlPattern.length > 0) {
      return ok(byUrlPattern[0]!.instance);
    }

    // Strategy 3: structural signal match (check document body)
    const bodyPreview = document.bodyBytes.toString('utf-8', 0, Math.min(document.bodyBytes.length, 4096));
    const byStructural = this.descriptors.filter(d =>
      d.structuralSignals !== null && d.structuralSignals.some(signal => bodyPreview.includes(signal)),
    );
    if (byStructural.length > 0) {
      return ok(byStructural[0]!.instance);
    }

    // Strategy 4: priority tiebreaker (first registered with lowest priority number)
    if (this.descriptors.length > 0) {
      return ok(this.descriptors[0]!.instance);
    }

    return err(createIngestionError({
      code: IngestionErrorCode.INGESTION_PARSE_FAILED,
      message: `No parser found for content-type "${contentTypeBase}" and url "${document.url}"`,
      correlationId: document.provenance.correlationId,
      url: document.url,
    }));
  }

  getRegisteredCount(): number {
    return this.descriptors.length;
  }
}
