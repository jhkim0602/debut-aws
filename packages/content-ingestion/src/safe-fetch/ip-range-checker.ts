/**
 * SSRF defense: blocks requests to private, reserved, and link-local IP ranges.
 * Checks both IPv4 and IPv6 addresses, including IPv4-mapped IPv6.
 */

interface CidrV4 {
  network: number;
  mask: number;
}

interface CidrV6 {
  network: bigint;
  mask: bigint;
}

const BLOCKED_V4: readonly CidrV4[] = [
  parseCidrV4('127.0.0.0/8'),
  parseCidrV4('10.0.0.0/8'),
  parseCidrV4('172.16.0.0/12'),
  parseCidrV4('192.168.0.0/16'),
  parseCidrV4('169.254.0.0/16'),
  parseCidrV4('224.0.0.0/4'),
  parseCidrV4('100.64.0.0/10'),
  parseCidrV4('169.254.169.254/32'),
  parseCidrV4('0.0.0.0/8'),
  parseCidrV4('192.0.0.0/24'),
  parseCidrV4('192.0.2.0/24'),
  parseCidrV4('198.51.100.0/24'),
  parseCidrV4('203.0.113.0/24'),
  parseCidrV4('240.0.0.0/4'),
];

const BLOCKED_V6: readonly CidrV6[] = [
  parseCidrV6('::1/128'),
  parseCidrV6('fe80::/10'),
  parseCidrV6('ff00::/8'),
  parseCidrV6('fd00:ec2::254/128'),
  parseCidrV6('fc00::/7'),
  parseCidrV6('2001:db8::/32'),
];

function parseCidrV4(cidr: string): CidrV4 {
  const [addr, prefix] = cidr.split('/') as [string, string];
  const bits = Number(prefix);
  const parts = addr.split('.');
  const network =
    ((Number(parts[0]) << 24) |
      (Number(parts[1]) << 16) |
      (Number(parts[2]) << 8) |
      Number(parts[3])) >>> 0;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return { network: (network & mask) >>> 0, mask };
}

function parseCidrV6(cidr: string): CidrV6 {
  const [addr, prefix] = cidr.split('/') as [string, string];
  const bits = Number(prefix);
  const network = ipv6ToBigInt(addr);
  const mask = bits === 0 ? 0n : (~0n << BigInt(128 - bits)) & ((1n << 128n) - 1n);
  return { network: network & mask, mask };
}

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    result = (result << 8) | num;
  }
  return result >>> 0;
}

function ipv6ToBigInt(ip: string): bigint {
  const expanded = expandIPv6(ip);
  if (expanded === null) return 0n;
  const groups = expanded.split(':');
  let result = 0n;
  for (const group of groups) {
    result = (result << 16n) | BigInt(parseInt(group, 16));
  }
  return result;
}

function expandIPv6(ip: string): string | null {
  // Handle IPv4-mapped IPv6 (::ffff:1.2.3.4)
  const v4Suffix = ip.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4Suffix) {
    const v4 = ipv4ToNumber(v4Suffix[1]!);
    if (v4 === null) return null;
    const hi = (v4 >>> 16) & 0xffff;
    const lo = v4 & 0xffff;
    ip = ip.replace(/::ffff:(\d+\.\d+\.\d+\.\d+)$/i, `::ffff:${hi.toString(16)}:${lo.toString(16)}`);
  }

  let sections: string[];
  if (ip.includes('::')) {
    const [left, right] = ip.split('::') as [string, string];
    const leftParts = left === '' ? [] : left.split(':');
    const rightParts = right === '' ? [] : right.split(':');
    const missing = 8 - leftParts.length - rightParts.length;
    if (missing < 0) return null;
    sections = [...leftParts, ...Array(missing).fill('0') as string[], ...rightParts];
  } else {
    sections = ip.split(':');
  }

  if (sections.length !== 8) return null;

  return sections.map((s) => s.padStart(4, '0')).join(':');
}

function isIPv4MappedIPv6(ip: string): string | null {
  // Match forms like ::ffff:192.168.1.1 or ::ffff:c0a8:0101
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1]!;

  // Hex form: ::ffff:XXXX:XXXX
  const hexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1]!, 16);
    const lo = parseInt(hexMapped[2]!, 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }

  return null;
}

export function isBlockedIp(ip: string): boolean {
  // Check IPv4-mapped IPv6 first
  const mappedV4 = isIPv4MappedIPv6(ip);
  if (mappedV4 !== null) {
    return isBlockedV4(mappedV4);
  }

  // Try as IPv4
  const v4 = ipv4ToNumber(ip);
  if (v4 !== null) {
    return isBlockedV4(ip);
  }

  // IPv6
  return isBlockedV6(ip);
}

function isBlockedV4(ip: string): boolean {
  const num = ipv4ToNumber(ip);
  if (num === null) return true; // invalid = blocked
  for (const cidr of BLOCKED_V4) {
    if ((num & cidr.mask) >>> 0 === cidr.network) return true;
  }
  return false;
}

function isBlockedV6(ip: string): boolean {
  const expanded = expandIPv6(ip);
  if (expanded === null) return true; // invalid = blocked
  const num = ipv6ToBigInt(ip);
  for (const cidr of BLOCKED_V6) {
    if ((num & cidr.mask) === cidr.network) return true;
  }
  return false;
}
