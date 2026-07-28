import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IngestionErrorCode } from '../../src/error/types.js';
import { classifyRetryable } from '../../src/error/error-classifier.js';
import { createIngestionError } from '../../src/error/factories.js';

describe('Error Classifier', () => {
  // Test retryable codes
  it('classifies TIMEOUT as retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_TIMEOUT)).toBe(true);
  });

  it('classifies HTTP_SERVER_ERROR as retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_HTTP_SERVER_ERROR)).toBe(true);
  });

  it('classifies ENRICHMENT_FAILED as retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_ENRICHMENT_FAILED)).toBe(true);
  });

  it('classifies DNS_RESOLUTION_FAILED as retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_DNS_RESOLUTION_FAILED)).toBe(true);
  });

  // Test non-retryable codes
  it('classifies DOMAIN_NOT_ALLOWED as non-retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_DOMAIN_NOT_ALLOWED)).toBe(false);
  });

  it('classifies PRIVATE_IP_BLOCKED as non-retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_PRIVATE_IP_BLOCKED)).toBe(false);
  });

  it('classifies REDIRECT_BLOCKED as non-retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_REDIRECT_BLOCKED)).toBe(false);
  });

  it('classifies TLS_FAILED as non-retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_TLS_FAILED)).toBe(false);
  });

  it('classifies SIZE_EXCEEDED as non-retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_SIZE_EXCEEDED)).toBe(false);
  });

  it('classifies DECOMPRESSION_BOMB as non-retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_DECOMPRESSION_BOMB)).toBe(false);
  });

  it('classifies URL_BLOCKED as non-retryable', () => {
    expect(classifyRetryable(IngestionErrorCode.INGESTION_URL_BLOCKED)).toBe(false);
  });
});

describe('Error Factory', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-28T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('strips PII from message (home paths)', () => {
    const error = createIngestionError({
      code: IngestionErrorCode.INGESTION_TIMEOUT,
      message: 'Failed at /home/user/secret/path',
      correlationId: 'test-123',
    });
    expect(error.message).not.toContain('/home/');
    expect(error.message).toContain('[REDACTED]');
  });

  it('strips PII from message (Users paths)', () => {
    const error = createIngestionError({
      code: IngestionErrorCode.INGESTION_TIMEOUT,
      message: 'Error reading /Users/alice/Documents/file.txt',
      correlationId: 'test-456',
    });
    expect(error.message).not.toContain('/Users/');
    expect(error.message).toContain('[REDACTED]');
  });

  it('strips stack traces from message', () => {
    const error = createIngestionError({
      code: IngestionErrorCode.INGESTION_PARSE_FAILED,
      message: 'Parse error at Object.parse (internal/parse.js:42:15)',
      correlationId: 'test-789',
    });
    expect(error.message).not.toContain('internal/parse.js:42:15');
    expect(error.message).toContain('[REDACTED]');
  });

  it('sets retry_after_ms only when retryable', () => {
    const retryable = createIngestionError({
      code: IngestionErrorCode.INGESTION_TIMEOUT,
      message: 'timeout',
      correlationId: 'c1',
      retryAfterMs: 5000,
    });
    expect(retryable.retry_after_ms).toBe(5000);

    const nonRetryable = createIngestionError({
      code: IngestionErrorCode.INGESTION_URL_BLOCKED,
      message: 'blocked',
      correlationId: 'c2',
      retryAfterMs: 5000,
    });
    expect(nonRetryable.retry_after_ms).toBeUndefined();
  });

  it('sets occurred_at to current time', () => {
    const error = createIngestionError({
      code: IngestionErrorCode.INGESTION_TIMEOUT,
      message: 'timeout',
      correlationId: 'c3',
    });
    expect(error.occurred_at).toEqual(new Date('2026-07-28T12:00:00.000Z'));
  });

  it('propagates correlation_id', () => {
    const error = createIngestionError({
      code: IngestionErrorCode.INGESTION_TIMEOUT,
      message: 'timeout',
      correlationId: 'my-correlation-id-99',
    });
    expect(error.correlation_id).toBe('my-correlation-id-99');
  });
});
