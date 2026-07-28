import type { ApprovedDomainPolicy } from '../policy/types.js';
import { SafeFetchPort } from './safe-fetch-port.js';
import { RateLimiter } from './rate-limiter.js';

/**
 * Creates a SafeFetchPort instance from an array of approved domain policies.
 * Policies are indexed by policy_id for O(1) lookup.
 */
export function createSafeFetchPort(policies: ApprovedDomainPolicy[]): SafeFetchPort {
  const policyMap = new Map<string, ApprovedDomainPolicy>();
  for (const policy of policies) {
    policyMap.set(policy.policy_id, policy);
  }
  const rateLimiter = new RateLimiter();
  return new SafeFetchPort(policyMap, rateLimiter);
}
