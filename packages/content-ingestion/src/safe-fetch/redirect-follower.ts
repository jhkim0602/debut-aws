import { ok, err, type Result } from 'neverthrow';
import type { IngestionError } from '../error/types.js';
import { urlBlocked, domainNotAllowed } from '../error/factories.js';
import type { ApprovedDomainPolicy } from '../policy/types.js';

/**
 * Checks whether a hostname matches an entry in the allowed domains set.
 */
function matchesDomain(hostname: string, allowedDomains: Set<string>): boolean {
  const lower = hostname.toLowerCase();
  if (allowedDomains.has(lower)) return true;

  for (const domain of allowedDomains) {
    if (domain.startsWith('.') && lower.endsWith(domain)) return true;
    if (domain.startsWith('.') && lower === domain.slice(1)) return true;
  }
  return false;
}

export interface ValidateRedirectParams {
  fromUrl: string;
  toUrl: string;
  statusCode: number;
  policy: ApprovedDomainPolicy;
  correlationId: string;
}

/**
 * Validates a redirect hop against policy constraints.
 * Checks for scheme downgrades, userinfo leakage, and domain allowlist.
 * IP blocking is handled separately after DNS resolution by the caller.
 */
export function validateRedirectHop(params: ValidateRedirectParams): Result<URL, IngestionError> {
  const { fromUrl, toUrl, policy, correlationId } = params;

  let parsedFrom: URL;
  let parsedTo: URL;

  try {
    parsedFrom = new URL(fromUrl);
  } catch {
    return err(urlBlocked(correlationId, fromUrl));
  }

  try {
    parsedTo = new URL(toUrl);
  } catch {
    return err(urlBlocked(correlationId, toUrl));
  }

  // Check scheme downgrade (https -> http)
  if (parsedFrom.protocol === 'https:' && parsedTo.protocol === 'http:') {
    return err(urlBlocked(correlationId, toUrl));
  }

  // Reject non-http/https schemes in redirect target
  if (parsedTo.protocol !== 'https:' && parsedTo.protocol !== 'http:') {
    return err(urlBlocked(correlationId, toUrl));
  }

  // Reject userinfo in redirect target
  if (parsedTo.username !== '' || parsedTo.password !== '') {
    return err(urlBlocked(correlationId, toUrl));
  }

  // Check domain allowlist
  const targetHostname = parsedTo.hostname.toLowerCase();
  if (!matchesDomain(targetHostname, policy.allowed_domains)) {
    return err(domainNotAllowed(correlationId, targetHostname, toUrl));
  }

  return ok(parsedTo);
}
