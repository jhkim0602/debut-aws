import { IngestionErrorCode, type IngestionError } from './types.js';
import { classifyRetryable } from './error-classifier.js';

const MAX_MESSAGE_LENGTH = 1024;

const PII_PATTERNS: readonly RegExp[] = [
  /\/home\/[^\s/]+/g,
  /\/Users\/[^\s/]+/g,
  /C:\\Users\\[^\s\\]+/g,
  /at\s+.+\(.+:\d+:\d+\)/g,
  /at\s+.+\s+\(.+\)/g,
  /\s+at\s+\S+\s*$/gm,
];

function stripPii(message: string): string {
  let sanitized = message;
  for (const pattern of PII_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }
  return sanitized.slice(0, MAX_MESSAGE_LENGTH);
}

export interface CreateIngestionErrorParams {
  code: IngestionErrorCode;
  message: string;
  correlationId: string;
  url?: string | undefined;
  details?: Record<string, unknown> | undefined;
  retryAfterMs?: number | undefined;
}

export function createIngestionError(params: CreateIngestionErrorParams): IngestionError {
  const retryable = classifyRetryable(params.code);

  return {
    code: params.code,
    message: stripPii(params.message),
    retryable,
    correlation_id: params.correlationId,
    url: params.url,
    occurred_at: new Date(),
    details: params.details,
    retry_after_ms: retryable ? params.retryAfterMs : undefined,
  };
}

export function domainNotAllowed(correlationId: string, domain: string, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_DOMAIN_NOT_ALLOWED,
    message: `Domain not in allowlist: ${domain}`,
    correlationId,
    url,
  });
}

export function privateIpBlocked(correlationId: string, ip: string, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_PRIVATE_IP_BLOCKED,
    message: `Private/reserved IP blocked: ${ip}`,
    correlationId,
    url,
  });
}

export function redirectBlocked(correlationId: string, target: string, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_REDIRECT_BLOCKED,
    message: `Redirect to disallowed target: ${target}`,
    correlationId,
    url,
  });
}

export function tooManyRedirects(correlationId: string, count: number, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_TOO_MANY_REDIRECTS,
    message: `Exceeded maximum redirect hops: ${count}`,
    correlationId,
    url,
  });
}

export function tlsFailed(correlationId: string, reason: string, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_TLS_FAILED,
    message: `TLS verification failed: ${reason}`,
    correlationId,
    url,
  });
}

export function timeout(correlationId: string, timeoutMs: number, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_TIMEOUT,
    message: `Request timed out after ${timeoutMs}ms`,
    correlationId,
    url,
    retryAfterMs: Math.min(timeoutMs * 2, 30000),
  });
}

export function sizeExceeded(correlationId: string, size: number, maxSize: number, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_SIZE_EXCEEDED,
    message: `Response size ${size} exceeds maximum ${maxSize} bytes`,
    correlationId,
    url,
  });
}

export function contentTypeRejected(correlationId: string, contentType: string, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_CONTENT_TYPE_REJECTED,
    message: `Content-Type rejected: ${contentType}`,
    correlationId,
    url,
  });
}

export function httpClientError(correlationId: string, status: number, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_HTTP_CLIENT_ERROR,
    message: `HTTP client error: ${status}`,
    correlationId,
    url,
    details: { status_code: status },
  });
}

export function httpServerError(correlationId: string, status: number, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_HTTP_SERVER_ERROR,
    message: `HTTP server error: ${status}`,
    correlationId,
    url,
    details: { status_code: status },
    retryAfterMs: 1000,
  });
}

export function parseFailed(correlationId: string, reason: string, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_PARSE_FAILED,
    message: `Content parsing failed: ${reason}`,
    correlationId,
    url,
  });
}

export function enrichmentFailed(correlationId: string, reason: string, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_ENRICHMENT_FAILED,
    message: `Content enrichment failed: ${reason}`,
    correlationId,
    url,
    retryAfterMs: 2000,
  });
}

export function urlBlocked(correlationId: string, url: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_URL_BLOCKED,
    message: `URL blocked by policy`,
    correlationId,
    url,
  });
}

export function dnsResolutionFailed(correlationId: string, hostname: string, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_DNS_RESOLUTION_FAILED,
    message: `DNS resolution failed for: ${hostname}`,
    correlationId,
    url,
    retryAfterMs: 5000,
  });
}

export function decompressionBomb(correlationId: string, ratio: number, url?: string): IngestionError {
  return createIngestionError({
    code: IngestionErrorCode.INGESTION_DECOMPRESSION_BOMB,
    message: `Decompression ratio ${ratio} exceeds safe threshold`,
    correlationId,
    url,
  });
}
