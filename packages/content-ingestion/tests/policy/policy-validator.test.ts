import { describe, it, expect } from 'vitest';
import { validatePolicy, matchesDomain } from '../../src/policy/policy-validator.js';
import type { ApprovedDomainPolicy } from '../../src/policy/types.js';

function makePolicy(overrides: Partial<ApprovedDomainPolicy> = {}): ApprovedDomainPolicy {
  return {
    policy_id: 'test-policy',
    allowed_domains: new Set(['example.com']),
    scheme: 'https' as const,
    allowed_ports: new Set([443]),
    max_redirect_hops: 3,
    max_compressed_bytes: 5242880,
    max_decompressed_bytes: 10485760,
    rate_limit_rps: null,
    rate_limit_burst: null,
    robots_txt_compliance: true,
    custom_headers: {},
    description: null,
    ...overrides,
  };
}

describe('Policy Validator', () => {
  it('accepts a valid policy', () => {
    expect(validatePolicy(makePolicy()).isOk()).toBe(true);
  });

  it('rejects empty allowed_domains', () => {
    const result = validatePolicy(makePolicy({ allowed_domains: new Set() }));
    expect(result.isErr()).toBe(true);
  });

  it('rejects double wildcards', () => {
    const result = validatePolicy(
      makePolicy({ allowed_domains: new Set(['*.*.example.com']) }),
    );
    expect(result.isErr()).toBe(true);
  });

  it('rejects Authorization in custom_headers', () => {
    const result = validatePolicy(
      makePolicy({ custom_headers: { Authorization: 'Bearer x' } }),
    );
    expect(result.isErr()).toBe(true);
  });

  it('rejects Cookie in custom_headers', () => {
    const result = validatePolicy(
      makePolicy({ custom_headers: { Cookie: 'session=abc' } }),
    );
    expect(result.isErr()).toBe(true);
  });

  it('rejects Proxy-Authorization in custom_headers', () => {
    const result = validatePolicy(
      makePolicy({ custom_headers: { 'Proxy-Authorization': 'Basic xyz' } }),
    );
    expect(result.isErr()).toBe(true);
  });

  it('rejects Set-Cookie in custom_headers', () => {
    const result = validatePolicy(
      makePolicy({ custom_headers: { 'Set-Cookie': 'foo=bar' } }),
    );
    expect(result.isErr()).toBe(true);
  });

  it('rejects rate_limit_rps without rate_limit_burst', () => {
    const result = validatePolicy(
      makePolicy({ rate_limit_rps: 10, rate_limit_burst: null }),
    );
    expect(result.isErr()).toBe(true);
  });

  it('rejects rate_limit_burst without rate_limit_rps', () => {
    const result = validatePolicy(
      makePolicy({ rate_limit_rps: null, rate_limit_burst: 20 }),
    );
    expect(result.isErr()).toBe(true);
  });

  it('rejects max_decompressed < max_compressed', () => {
    const result = validatePolicy(
      makePolicy({ max_compressed_bytes: 100000, max_decompressed_bytes: 50000 }),
    );
    expect(result.isErr()).toBe(true);
  });

  it('accepts single wildcard domain', () => {
    const result = validatePolicy(
      makePolicy({ allowed_domains: new Set(['*.example.com']) }),
    );
    expect(result.isOk()).toBe(true);
  });

  it('accepts valid rate limits when both are set', () => {
    const result = validatePolicy(
      makePolicy({ rate_limit_rps: 10, rate_limit_burst: 20 }),
    );
    expect(result.isOk()).toBe(true);
  });
});

describe('Domain Matching', () => {
  it('matches exact domain', () => {
    expect(matchesDomain('example.com', new Set(['example.com']))).toBe(true);
  });

  it('matches wildcard subdomain', () => {
    expect(matchesDomain('sub.example.com', new Set(['*.example.com']))).toBe(true);
  });

  it('does NOT match deep subdomain with single wildcard', () => {
    expect(matchesDomain('deep.sub.example.com', new Set(['*.example.com']))).toBe(false);
  });

  it('does NOT match unrelated domain', () => {
    expect(matchesDomain('evil.com', new Set(['example.com']))).toBe(false);
  });
});
