import { describe, it, expect } from 'vitest';
import { isBlockedIp } from '../../src/safe-fetch/ip-range-checker.js';

describe('IP Range Checker', () => {
  // IPv4 loopback
  it('blocks 127.0.0.1 (loopback)', () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true);
  });
  it('blocks 127.255.255.255 (loopback range end)', () => {
    expect(isBlockedIp('127.255.255.255')).toBe(true);
  });

  // Private ranges
  it('blocks 10.0.0.1 (RFC-1918 A)', () => {
    expect(isBlockedIp('10.0.0.1')).toBe(true);
  });
  it('blocks 172.16.0.1 (RFC-1918 B)', () => {
    expect(isBlockedIp('172.16.0.1')).toBe(true);
  });
  it('blocks 172.31.255.255 (RFC-1918 B end)', () => {
    expect(isBlockedIp('172.31.255.255')).toBe(true);
  });
  it('blocks 192.168.1.1 (RFC-1918 C)', () => {
    expect(isBlockedIp('192.168.1.1')).toBe(true);
  });

  // Link-local and special
  it('blocks 169.254.169.254 (AWS metadata)', () => {
    expect(isBlockedIp('169.254.169.254')).toBe(true);
  });
  it('blocks 169.254.0.1 (link-local)', () => {
    expect(isBlockedIp('169.254.0.1')).toBe(true);
  });
  it('blocks 100.64.0.1 (CGNAT)', () => {
    expect(isBlockedIp('100.64.0.1')).toBe(true);
  });

  // IPv6
  it('blocks ::1 (IPv6 loopback)', () => {
    expect(isBlockedIp('::1')).toBe(true);
  });
  it('blocks fe80::1 (IPv6 link-local)', () => {
    expect(isBlockedIp('fe80::1')).toBe(true);
  });
  it('blocks fc00::1 (IPv6 ULA)', () => {
    expect(isBlockedIp('fc00::1')).toBe(true);
  });

  // IPv4-mapped IPv6
  it('blocks ::ffff:127.0.0.1 (IPv4-mapped loopback)', () => {
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
  });

  // Public IPs pass
  it('allows 8.8.8.8 (Google DNS)', () => {
    expect(isBlockedIp('8.8.8.8')).toBe(false);
  });
  it('allows 1.1.1.1 (Cloudflare)', () => {
    expect(isBlockedIp('1.1.1.1')).toBe(false);
  });
  it('allows 142.250.80.46 (public)', () => {
    expect(isBlockedIp('142.250.80.46')).toBe(false);
  });
});
