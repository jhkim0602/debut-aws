import { describe, it, expect } from 'vitest';
import { applyPartialResultPolicy } from '../../src/orchestration/partial-result-policy.js';
import { RunStatus } from '../../src/orchestration/types.js';
import type { CanonicalContent } from '../../src/parser/types.js';
import { ContentTypeTag, EnrichmentStatus } from '../../src/parser/types.js';
import type { IngestionError } from '../../src/error/types.js';
import { IngestionErrorCode } from '../../src/error/types.js';

function makeFakeCanonical(id: string): CanonicalContent {
  return {
    contentId: id,
    sourceUrl: `https://example.com/${id}`,
    contentHash: `hash-${id}`,
    title: `Title ${id}`,
    description: null,
    bodyText: 'body',
    bodyHtmlSanitised: '<p>body</p>',
    structuredData: null,
    publishedAt: null,
    modifiedAt: null,
    author: null,
    contentTypeTag: ContentTypeTag.UNKNOWN,
    language: null,
    parserId: 'test',
    parserVersion: '1.0.0',
    provenance: {} as any,
    enrichmentStatus: EnrichmentStatus.NONE,
    enrichmentMeta: null,
    enrichmentPayload: null,
    warnings: [],
    partial: false,
    createdAt: new Date(),
  };
}

function makeFakeError(url: string): IngestionError {
  return {
    code: IngestionErrorCode.INGESTION_HTTP_SERVER_ERROR,
    message: `Server error for ${url}`,
    retryable: true,
    correlation_id: 'corr-1',
    url,
    occurred_at: new Date(),
  };
}

describe('Partial Result Policy - FAIL_ALL_ON_ANY_ERROR', () => {
  const policy = { tag: 'FAIL_ALL_ON_ANY_ERROR' as const };

  it('returns SUCCESS when all items succeed', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1'), makeFakeCanonical('2')],
      failedItems: [],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.SUCCESS);
    expect(result.canonicalItems.length).toBe(2);
    expect(result.fatalError).toBeNull();
  });

  it('returns FAILED when any item fails', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1')],
      failedItems: [makeFakeError('https://bad.com')],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.FAILED);
    expect(result.canonicalItems.length).toBe(0);
    expect(result.fatalError).not.toBeNull();
  });

  it('discards all success items on failure', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1'), makeFakeCanonical('2')],
      failedItems: [makeFakeError('https://bad.com')],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.canonicalItems).toEqual([]);
  });
});

describe('Partial Result Policy - ALLOW_PARTIAL', () => {
  const policy = { tag: 'ALLOW_PARTIAL' as const };

  it('returns SUCCESS when all succeed', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1')],
      failedItems: [],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.SUCCESS);
    expect(result.canonicalItems.length).toBe(1);
  });

  it('returns PARTIAL_SUCCESS when some fail', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1')],
      failedItems: [makeFakeError('https://bad.com')],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.PARTIAL_SUCCESS);
    expect(result.canonicalItems.length).toBe(1);
    expect(result.errors.length).toBe(1);
    expect(result.fatalError).toBeNull();
  });

  it('returns FAILED when all fail (zero successes)', () => {
    const result = applyPartialResultPolicy({
      successItems: [],
      failedItems: [makeFakeError('https://a.com'), makeFakeError('https://b.com')],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.FAILED);
    expect(result.fatalError).not.toBeNull();
  });
});

describe('Partial Result Policy - REQUIRE_MINIMUM_N', () => {
  const policy = { tag: 'REQUIRE_MINIMUM_N' as const, minimumCount: 3 };

  it('returns SUCCESS when count meets minimum with no failures', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1'), makeFakeCanonical('2'), makeFakeCanonical('3')],
      failedItems: [],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.SUCCESS);
    expect(result.canonicalItems.length).toBe(3);
  });

  it('returns PARTIAL_SUCCESS when count meets minimum with some failures', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1'), makeFakeCanonical('2'), makeFakeCanonical('3')],
      failedItems: [makeFakeError('https://bad.com')],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.PARTIAL_SUCCESS);
    expect(result.canonicalItems.length).toBe(3);
  });

  it('returns FAILED when count below minimum', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1'), makeFakeCanonical('2')],
      failedItems: [makeFakeError('https://bad.com')],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.FAILED);
    expect(result.canonicalItems).toEqual([]);
    expect(result.fatalError).not.toBeNull();
    expect(result.fatalError!.message).toContain('minimum 3 required');
  });

  it('returns FAILED with descriptive error on insufficient results', () => {
    const result = applyPartialResultPolicy({
      successItems: [makeFakeCanonical('1')],
      failedItems: [],
      policy,
      correlationId: 'corr-1',
    });
    expect(result.status).toBe(RunStatus.FAILED);
    expect(result.fatalError!.message).toContain('Only 1 items succeeded');
  });
});
