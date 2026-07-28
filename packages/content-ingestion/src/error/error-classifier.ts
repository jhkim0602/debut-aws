import { IngestionErrorCode } from './types.js';

const RETRYABLE_CODES: ReadonlySet<IngestionErrorCode> = new Set([
  IngestionErrorCode.INGESTION_TIMEOUT,
  IngestionErrorCode.INGESTION_HTTP_SERVER_ERROR,
  IngestionErrorCode.INGESTION_ENRICHMENT_FAILED,
  IngestionErrorCode.INGESTION_DNS_RESOLUTION_FAILED,
]);

export function classifyRetryable(code: IngestionErrorCode): boolean {
  return RETRYABLE_CODES.has(code);
}
