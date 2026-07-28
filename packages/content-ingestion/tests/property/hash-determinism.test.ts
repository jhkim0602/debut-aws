import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { computeContentHash } from '../../src/hashing/content-hasher.js';
import { generateContentId } from '../../src/hashing/content-id-generator.js';

const hexHash64 = fc.stringMatching(/^[0-9a-f]{64}$/);

describe('Property-Based: Hash Determinism', () => {
  it('hash(x) === hash(x) for any Buffer', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 10000 }), (bytes: Uint8Array) => {
        const buf = Buffer.from(bytes);
        return computeContentHash(buf) === computeContentHash(buf);
      }),
      { numRuns: 200 },
    );
  });

  it('hash output is always 64 lowercase hex chars', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 5000 }), (input: string) => {
        const hash = computeContentHash(input);
        return hash.length === 64 && /^[0-9a-f]{64}$/.test(hash);
      }),
      { numRuns: 200 },
    );
  });

  it('content_id is idempotent', () => {
    fc.assert(
      fc.property(
        hexHash64,
        fc.webUrl(),
        (hash: string, url: string) => {
          return generateContentId(hash, url) === generateContentId(hash, url);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('different (hash, url) pairs produce different content_ids with high probability', () => {
    fc.assert(
      fc.property(
        hexHash64,
        hexHash64,
        fc.webUrl(),
        (hash1: string, hash2: string, url: string) => {
          fc.pre(hash1 !== hash2);
          return generateContentId(hash1, url) !== generateContentId(hash2, url);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('content_id format is valid UUID', () => {
    fc.assert(
      fc.property(
        hexHash64,
        fc.webUrl(),
        (hash: string, url: string) => {
          const id = generateContentId(hash, url);
          return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
        },
      ),
      { numRuns: 200 },
    );
  });
});
