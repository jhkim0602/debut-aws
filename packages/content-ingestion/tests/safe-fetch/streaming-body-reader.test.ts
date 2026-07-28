import { describe, it, expect } from 'vitest';
import { validateStreamingBody, checkDecompressionBomb } from '../../src/safe-fetch/streaming-body-reader.js';

describe('Streaming Body Reader - validateStreamingBody', () => {
  const baseParams = {
    compressedSize: 1000,
    decompressedSize: 2000,
    maxCompressedBytes: 5000,
    maxDecompressedBytes: 10000,
    contentType: 'text/html',
    allowedContentTypes: new Set(['text/html', 'application/json']),
    correlationId: 'corr-1',
    url: 'https://example.com',
  };

  it('accepts within compressed limit', () => {
    const result = validateStreamingBody(baseParams);
    expect(result.isOk()).toBe(true);
  });

  it('rejects exceeding compressed limit', () => {
    const result = validateStreamingBody({
      ...baseParams,
      compressedSize: 6000,
    });
    expect(result.isErr()).toBe(true);
  });

  it('accepts within decompressed limit', () => {
    const result = validateStreamingBody({
      ...baseParams,
      decompressedSize: 9000,
    });
    expect(result.isOk()).toBe(true);
  });

  it('rejects exceeding decompressed limit', () => {
    const result = validateStreamingBody({
      ...baseParams,
      decompressedSize: 11000,
    });
    expect(result.isErr()).toBe(true);
  });

  it('accepts valid content type', () => {
    const result = validateStreamingBody({
      ...baseParams,
      contentType: 'application/json',
    });
    expect(result.isOk()).toBe(true);
  });

  it('rejects invalid content type', () => {
    const result = validateStreamingBody({
      ...baseParams,
      contentType: 'image/png',
    });
    expect(result.isErr()).toBe(true);
  });

  it('case-insensitive content type matching', () => {
    const result = validateStreamingBody({
      ...baseParams,
      contentType: 'Text/HTML',
    });
    expect(result.isOk()).toBe(true);
  });

  it('handles content type with parameters', () => {
    const result = validateStreamingBody({
      ...baseParams,
      contentType: 'text/html; charset=utf-8',
    });
    expect(result.isOk()).toBe(true);
  });

  it('accepts any content type when allowlist is empty', () => {
    const result = validateStreamingBody({
      ...baseParams,
      contentType: 'image/png',
      allowedContentTypes: new Set(),
    });
    expect(result.isOk()).toBe(true);
  });
});

describe('Decompression Bomb Check', () => {
  it('accepts normal ratio (5:1)', () => {
    expect(checkDecompressionBomb(1000, 5000, 'corr-1').isOk()).toBe(true);
  });

  it('accepts high but safe ratio (99:1)', () => {
    expect(checkDecompressionBomb(1000, 99000, 'corr-2').isOk()).toBe(true);
  });

  it('accepts ratio exactly at 100:1', () => {
    expect(checkDecompressionBomb(1000, 100000, 'corr-3').isOk()).toBe(true);
  });

  it('rejects ratio over 100:1', () => {
    expect(checkDecompressionBomb(1000, 100001, 'corr-4').isErr()).toBe(true);
  });

  it('rejects extreme ratio (1000:1)', () => {
    expect(checkDecompressionBomb(100, 100001, 'corr-5').isErr()).toBe(true);
  });

  it('accepts zero compressed size (no division by zero)', () => {
    expect(checkDecompressionBomb(0, 100000, 'corr-6').isOk()).toBe(true);
  });
});
