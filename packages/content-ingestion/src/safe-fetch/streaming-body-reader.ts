import { ok, err, type Result } from 'neverthrow';
import type { IngestionError } from '../error/types.js';
import { sizeExceeded, contentTypeRejected, decompressionBomb } from '../error/factories.js';

const DECOMPRESSION_RATIO_LIMIT = 100;

export interface ValidateStreamingBodyParams {
  compressedSize: number;
  decompressedSize: number;
  maxCompressedBytes: number;
  maxDecompressedBytes: number;
  contentType: string;
  allowedContentTypes: Set<string>;
  correlationId: string;
  url?: string;
}

/**
 * Validates streaming body constraints: size limits, content-type, and decompression ratio.
 */
export function validateStreamingBody(params: ValidateStreamingBodyParams): Result<void, IngestionError> {
  const {
    compressedSize,
    decompressedSize,
    maxCompressedBytes,
    maxDecompressedBytes,
    contentType,
    allowedContentTypes,
    correlationId,
    url,
  } = params;

  // Check content-type allowlist
  const normalizedType = contentType.split(';')[0]!.trim().toLowerCase();
  if (allowedContentTypes.size > 0 && !allowedContentTypes.has(normalizedType)) {
    return err(contentTypeRejected(correlationId, contentType, url));
  }

  // Check compressed size
  if (compressedSize > maxCompressedBytes) {
    return err(sizeExceeded(correlationId, compressedSize, maxCompressedBytes, url));
  }

  // Check decompressed size
  if (decompressedSize > maxDecompressedBytes) {
    return err(sizeExceeded(correlationId, decompressedSize, maxDecompressedBytes, url));
  }

  // Check decompression bomb ratio
  const bombCheck = checkDecompressionBomb(compressedSize, decompressedSize, correlationId, url);
  if (bombCheck.isErr()) return bombCheck;

  return ok(undefined);
}

/**
 * Checks if the ratio between compressed and decompressed sizes indicates a decompression bomb.
 * Ratio > 100:1 is considered a bomb.
 */
export function checkDecompressionBomb(
  compressed: number,
  decompressed: number,
  correlationId: string,
  url?: string,
): Result<void, IngestionError> {
  if (compressed === 0) return ok(undefined);
  const ratio = decompressed / compressed;
  if (ratio > DECOMPRESSION_RATIO_LIMIT) {
    return err(decompressionBomb(correlationId, ratio, url));
  }
  return ok(undefined);
}
