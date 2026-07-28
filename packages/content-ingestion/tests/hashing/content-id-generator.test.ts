import { describe, it, expect } from 'vitest';
import { generateContentId } from '../../src/hashing/content-id-generator.js';

describe('Content ID Generator', () => {
  it('produces deterministic UUID for same inputs', () => {
    const id1 = generateContentId('abc123', 'https://example.com/page');
    const id2 = generateContentId('abc123', 'https://example.com/page');
    expect(id1).toBe(id2);
  });

  it('produces different UUIDs for different hashes', () => {
    const id1 = generateContentId('hash1', 'https://example.com');
    const id2 = generateContentId('hash2', 'https://example.com');
    expect(id1).not.toBe(id2);
  });

  it('produces different UUIDs for different URLs', () => {
    const id1 = generateContentId('samehash', 'https://a.com');
    const id2 = generateContentId('samehash', 'https://b.com');
    expect(id1).not.toBe(id2);
  });

  it('produces valid UUID v5 format', () => {
    const id = generateContentId('test', 'https://example.com');
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('is idempotent across multiple calls', () => {
    const results = Array.from({ length: 100 }, () =>
      generateContentId('x', 'y'),
    );
    expect(new Set(results).size).toBe(1);
  });
});
