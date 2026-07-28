import { ok, err, type Result } from 'neverthrow';
import type { IngestionError } from '../error/types.js';
import { urlBlocked, domainNotAllowed } from '../error/factories.js';
import type { ApprovedDomainPolicy } from '../policy/types.js';
import { matchesDomain } from '../policy/policy-validator.js';
import { isBlockedIp } from './ip-range-checker.js';

const DEFAULT_PORTS: Record<string, number> = {
  'https:': 443,
  'http:': 80,
};

/**
 * Determines if a string is an IP literal (IPv4 or bracket-enclosed IPv6).
 */
function isIpLiteral(hostname: string): boolean {
  // IPv4
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return true;
  // Bracketed IPv6 will already be stripped by URL parser, so bare IPv6
  if (hostname.includes(':')) return true;
  return false;
}

/**
 * Validates a URL against an approved domain policy.
 * Returns parsed URL on success, IngestionError on failure.
 */
export function validateUrl(
  url: string,
  policy: ApprovedDomainPolicy,
  correlationId: string,
): Result<URL, IngestionError> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err(urlBlocked(correlationId, url));
  }

  // Reject non-http/https schemes
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return err(urlBlocked(correlationId, url));
  }

  // Reject userinfo (username/password in URL)
  if (parsed.username !== '' || parsed.password !== '') {
    return err(urlBlocked(correlationId, url));
  }

  // Check scheme matches policy
  const expectedScheme = policy.scheme + ':';
  if (parsed.protocol !== expectedScheme) {
    return err(urlBlocked(correlationId, url));
  }

  // Check port against policy
  const effectivePort = parsed.port !== ''
    ? Number(parsed.port)
    : (DEFAULT_PORTS[parsed.protocol] ?? 0);
  if (!policy.allowed_ports.has(effectivePort)) {
    return err(urlBlocked(correlationId, url));
  }

  // Check hostname
  const hostname = parsed.hostname;

  // If hostname is an IP literal, check against blocked ranges
  if (isIpLiteral(hostname)) {
    if (isBlockedIp(hostname)) {
      return err(urlBlocked(correlationId, url));
    }
    // IP literals must still be in allowed_domains if the policy requires it
    if (!matchesDomain(hostname, policy.allowed_domains)) {
      return err(domainNotAllowed(correlationId, hostname, url));
    }
    return ok(parsed);
  }

  // Check hostname against allowed domains
  if (!matchesDomain(hostname, policy.allowed_domains)) {
    return err(domainNotAllowed(correlationId, hostname, url));
  }

  return ok(parsed);
}
