import { describe, it, expect } from 'vitest';
import { computeContentHash } from '../../src/hashing/content-hasher.js';

describe('Content Hasher', () => {
  it('produces deterministic output for same string input', () => {
    expect(computeContentHash('hello')).toBe(computeContentHash('hello'));
  });

  it('produces 64-char lowercase hex string', () => {
    const hash = computeContentHash('test');
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('produces different hashes for different inputs', () => {
    expect(computeContentHash('a')).not.toBe(computeContentHash('b'));
  });

  it('handles empty string input', () => {
    const hash = computeContentHash('');
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('handles Buffer input', () => {
    const str = 'hello world';
    expect(computeContentHash(Buffer.from(str))).toBe(computeContentHash(str));
  });

  it('produces known SHA-256 for known input', () => {
    // SHA-256 of empty string
    expect(computeContentHash('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });
});
