import { promises as dns } from 'node:dns';
import { ok, err, type Result } from 'neverthrow';
import type { IngestionError } from '../error/types.js';
import { dnsResolutionFailed, privateIpBlocked } from '../error/factories.js';
import { isBlockedIp } from './ip-range-checker.js';

/**
 * Resolves a hostname to IP addresses and validates each against the blocked IP list.
 * Returns all validated public IPs or an error if resolution fails or any IP is blocked.
 */
export async function resolveDns(
  hostname: string,
  correlationId: string,
  url?: string,
): Promise<Result<string[], IngestionError>> {
  let addresses: string[];

  try {
    // Resolve both IPv4 and IPv6
    const [v4Results, v6Results] = await Promise.allSettled([
      dns.resolve4(hostname),
      dns.resolve6(hostname),
    ]);

    const v4 = v4Results.status === 'fulfilled' ? v4Results.value : [];
    const v6 = v6Results.status === 'fulfilled' ? v6Results.value : [];
    addresses = [...v4, ...v6];
  } catch {
    return err(dnsResolutionFailed(correlationId, hostname, url));
  }

  if (addresses.length === 0) {
    return err(dnsResolutionFailed(correlationId, hostname, url));
  }

  // Check every resolved IP against blocked ranges
  for (const ip of addresses) {
    if (isBlockedIp(ip)) {
      return err(privateIpBlocked(correlationId, ip, url));
    }
  }

  return ok(addresses);
}
