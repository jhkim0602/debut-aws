import { createHash } from 'node:crypto';

export function computeContentHash(input: Buffer | string): string {
  const data = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return createHash('sha256').update(data).digest('hex');
}
