import { describe, it, expect } from 'vitest';
import { validateUrl } from '../../src/safe-fetch/url-validator.js';
import type { ApprovedDomainPolicy } from '../../src/policy/types.js';

const testPolicy: ApprovedDomainPolicy = {
  policy_id: 'test',
  allowed_domains: new Set(['example.com', '*.example.com']),
  scheme: 'https',
  allowed_ports: new Set([443]),
  max_redirect_hops: 3,
  max_compressed_bytes: 5242880,
  max_decompressed_bytes: 10485760,
  rate_limit_rps: null,
  rate_limit_burst: null,
  robots_txt_compliance: true,
  custom_headers: {},
  description: null,
};

describe('URL Validator', () => {
  it('accepts valid HTTPS URL in allowlist', () => {
    const result = validateUrl('https://example.com/page', testPolicy, 'corr-1');
    expect(result.isOk()).toBe(true);
  });

  it('rejects userinfo (user:pass@host)', () => {
    const result = validateUrl('https://user:pass@example.com/page', testPolicy, 'corr-2');
    expect(result.isErr()).toBe(true);
  });

  it('rejects non-allowed scheme (ftp://)', () => {
    const result = validateUrl('ftp://example.com/file', testPolicy, 'corr-3');
    expect(result.isErr()).toBe(true);
  });

  it('rejects disallowed port', () => {
    const result = validateUrl('https://example.com:8080/page', testPolicy, 'corr-4');
    expect(result.isErr()).toBe(true);
  });

  it('rejects domain not in allowlist', () => {
    const result = validateUrl('https://evil.com/page', testPolicy, 'corr-5');
    expect(result.isErr()).toBe(true);
  });

  it('accepts subdomain matching wildcard', () => {
    const result = validateUrl('https://sub.example.com/page', testPolicy, 'corr-6');
    expect(result.isOk()).toBe(true);
  });

  it('rejects IP literal in blocked range', () => {
    const result = validateUrl('https://127.0.0.1/page', testPolicy, 'corr-7');
    expect(result.isErr()).toBe(true);
  });

  it('rejects invalid URL', () => {
    const result = validateUrl('not a valid url', testPolicy, 'corr-8');
    expect(result.isErr()).toBe(true);
  });

  it('rejects http scheme when policy requires https', () => {
    const result = validateUrl('http://example.com/page', testPolicy, 'corr-9');
    expect(result.isErr()).toBe(true);
  });

  it('accepts valid URL with default port (443)', () => {
    const result = validateUrl('https://example.com/', testPolicy, 'corr-10');
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.hostname).toBe('example.com');
    }
  });

  it('rejects URL with empty hostname', () => {
    const result = validateUrl('https:///path', testPolicy, 'corr-11');
    expect(result.isErr()).toBe(true);
  });
});
