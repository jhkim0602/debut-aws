import { v5 as uuidv5 } from 'uuid';

const NAMESPACE_CONTENT = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

export function generateContentId(contentHash: string, sourceUrl: string): string {
  return uuidv5(`${contentHash}:${sourceUrl}`, NAMESPACE_CONTENT);
}
