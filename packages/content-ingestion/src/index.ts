// Error module
export { IngestionErrorCode } from './error/types.js';
export type { IngestionError } from './error/types.js';
export { classifyRetryable } from './error/error-classifier.js';
export {
  createIngestionError,
  domainNotAllowed,
  privateIpBlocked,
  redirectBlocked,
  tooManyRedirects,
  tlsFailed,
  timeout,
  sizeExceeded,
  contentTypeRejected,
  httpClientError,
  httpServerError,
  parseFailed,
  enrichmentFailed,
  urlBlocked,
  dnsResolutionFailed,
  decompressionBomb,
} from './error/factories.js';
export type { CreateIngestionErrorParams } from './error/factories.js';

// Hashing module
export { computeContentHash } from './hashing/content-hasher.js';
export { generateContentId } from './hashing/content-id-generator.js';

// Policy module
export type { ApprovedDomainPolicy, PolicyReloadReport, ConfigError } from './policy/types.js';
export { validatePolicy, matchesDomain } from './policy/policy-validator.js';

// Safe-fetch module
export type {
  SafeFetchRequest,
  FetchedDocument,
  FetchProvenance,
  RedirectHop,
} from './safe-fetch/types.js';
export { SafeFetchPort } from './safe-fetch/safe-fetch-port.js';
export { RateLimiter } from './safe-fetch/rate-limiter.js';
export { isBlockedIp } from './safe-fetch/ip-range-checker.js';
export { validateUrl } from './safe-fetch/url-validator.js';
export { resolveDns } from './safe-fetch/dns-resolver.js';
export { validateRedirectHop } from './safe-fetch/redirect-follower.js';
export { validateStreamingBody, checkDecompressionBomb } from './safe-fetch/streaming-body-reader.js';
export { createSafeFetchPort } from './safe-fetch/factory.js';

// Parser module
export type {
  CanonicalContent,
  SourceParser,
  ParserDescriptor,
  AiInvocationMeta,
} from './parser/types.js';
export { ContentTypeTag, EnrichmentStatus, SourceType } from './parser/types.js';
export { ParserRegistry } from './parser/parser-registry.js';
export { sanitizeHtml } from './parser/html-sanitizer.js';
export { HtmlJsonLdParser } from './parser/html-jsonld-parser.js';
export { RssAtomParser } from './parser/rss-atom-parser.js';
export { JsonParser } from './parser/json-parser.js';

// Enrichment module
export type { EnrichmentPort, EnrichmentRequest, EnrichmentResponse } from './enrichment/types.js';
export { EnrichmentError } from './enrichment/types.js';

// Orchestration module
export type {
  IngestionRun,
  IngestCommand,
  JobPostingUrlRequest,
  JobPostingDraft,
  SalaryRange,
} from './orchestration/types.js';
export { RunStatus } from './orchestration/types.js';
export type { PartialResultPolicy } from './orchestration/types.js';
export { applyPartialResultPolicy } from './orchestration/partial-result-policy.js';
export { ContentIngestionApp } from './orchestration/content-ingestion-app.js';
export { JobPostingUrlImporter } from './orchestration/job-posting-url-importer.js';
export { createContentIngestionApp } from './orchestration/factory.js';
export type { CreateContentIngestionAppConfig } from './orchestration/factory.js';
