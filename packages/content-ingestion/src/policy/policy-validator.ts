import { ok, err, type Result } from 'neverthrow';
import type { ApprovedDomainPolicy, ConfigError } from './types.js';

const FORBIDDEN_HEADERS: ReadonlySet<string> = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
]);

export function validatePolicy(policy: ApprovedDomainPolicy): Result<void, ConfigError> {
  if (policy.allowed_domains.size === 0) {
    return err({ field: 'allowed_domains', message: 'allowed_domains must not be empty' });
  }

  for (const domain of policy.allowed_domains) {
    const parts = domain.split('.');
    const wildcardParts = parts.filter((p) => p === '*');
    if (wildcardParts.length > 1) {
      return err({
        field: 'allowed_domains',
        message: `Double wildcards not allowed: ${domain}`,
      });
    }
    if (wildcardParts.length === 1 && parts[0] !== '*') {
      return err({
        field: 'allowed_domains',
        message: `Wildcard must be leftmost label: ${domain}`,
      });
    }
  }

  for (const headerName of Object.keys(policy.custom_headers)) {
    if (FORBIDDEN_HEADERS.has(headerName.toLowerCase())) {
      return err({
        field: 'custom_headers',
        message: `Forbidden header: ${headerName}`,
      });
    }
  }

  const hasRps = policy.rate_limit_rps !== null;
  const hasBurst = policy.rate_limit_burst !== null;
  if (hasRps !== hasBurst) {
    return err({
      field: 'rate_limit_rps',
      message: 'rate_limit_rps and rate_limit_burst must both be set or both be null',
    });
  }

  if (policy.max_decompressed_bytes < policy.max_compressed_bytes) {
    return err({
      field: 'max_decompressed_bytes',
      message: 'max_decompressed_bytes must be >= max_compressed_bytes',
    });
  }

  return ok(undefined);
}

export function matchesDomain(hostname: string, allowedDomains: Set<string>): boolean {
  const normalizedHostname = hostname.toLowerCase();

  for (const domain of allowedDomains) {
    const normalizedDomain = domain.toLowerCase();

    if (normalizedDomain === normalizedHostname) {
      return true;
    }

    if (normalizedDomain.startsWith('*.')) {
      const suffix = normalizedDomain.slice(2);
      // Single-level wildcard: *.example.com matches sub.example.com
      // but NOT deep.sub.example.com
      if (
        normalizedHostname.endsWith(`.${suffix}`) &&
        normalizedHostname.slice(0, -(suffix.length + 1)).indexOf('.') === -1
      ) {
        return true;
      }
    }
  }

  return false;
}
