import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AppError, ErrorCodes } from '../../../src/domain/errors.js';

// Mock jose before importing JwtVerifier
vi.mock('jose', () => ({
  createRemoteJWKSet: vi.fn().mockReturnValue('mock-jwks'),
  jwtVerify: vi.fn(),
}));

import { JwtVerifier } from '../../../src/auth/jwt-verifier.js';
import * as jose from 'jose';

const mockedJwtVerify = vi.mocked(jose.jwtVerify);
const mockedCreateRemoteJWKSet = vi.mocked(jose.createRemoteJWKSet);

const defaultConfig = {
  issuer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_test',
  audience: 'test-client-id',
  jwksUri: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_test/.well-known/jwks.json',
  clockSkewSeconds: 30,
};

describe('JwtVerifier', () => {
  let verifier: JwtVerifier;

  beforeEach(() => {
    vi.clearAllMocks();
    mockedCreateRemoteJWKSet.mockReturnValue('mock-jwks' as any);
    verifier = new JwtVerifier(defaultConfig);
  });

  describe('empty/missing token', () => {
    it('returns error result for empty string token', async () => {
      const result = await verifier.verify('');

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBeInstanceOf(AppError);
        expect(result.error.code).toBe(ErrorCodes.REALTIME_UNAUTHORIZED);
        expect(result.error.message).toBe('Authentication token required');
        expect(result.error.statusCode).toBe(401);
      }
    });

    it('does not call jwtVerify when token is empty', async () => {
      await verifier.verify('');
      expect(mockedJwtVerify).not.toHaveBeenCalled();
    });
  });

  describe('successful verification', () => {
    it('returns success result with correct claims structure', async () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      mockedJwtVerify.mockResolvedValue({
        payload: {
          sub: 'user-uuid-123',
          email: 'user@example.com',
          exp,
          iss: defaultConfig.issuer,
          aud: defaultConfig.audience,
        },
        protectedHeader: { alg: 'RS256' },
        key: {} as any,
      } as any);

      const result = await verifier.verify('valid-token');

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.claims.subject).toBe('user-uuid-123');
        expect(result.claims.email).toBe('user@example.com');
        expect(result.claims.tokenExpiresAt).toBeInstanceOf(Date);
        expect(result.claims.tokenExpiresAt.getTime()).toBe(exp * 1000);
      }
    });

    it('uses fallback email when email claim is absent', async () => {
      mockedJwtVerify.mockResolvedValue({
        payload: {
          sub: 'user-456',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        protectedHeader: { alg: 'RS256' },
        key: {} as any,
      } as any);

      const result = await verifier.verify('valid-token-no-email');

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.claims.email).toBe('user-456@unknown');
      }
    });

    it('uses fallback expiry when exp claim is absent', async () => {
      const before = Date.now();
      mockedJwtVerify.mockResolvedValue({
        payload: { sub: 'user-789' },
        protectedHeader: { alg: 'RS256' },
        key: {} as any,
      } as any);

      const result = await verifier.verify('token-no-exp');
      const after = Date.now();

      expect(result.success).toBe(true);
      if (result.success) {
        const expiryMs = result.claims.tokenExpiresAt.getTime();
        // Default is now + 1 hour
        expect(expiryMs).toBeGreaterThanOrEqual(before + 3600_000);
        expect(expiryMs).toBeLessThanOrEqual(after + 3600_000);
      }
    });

    it('passes correct options to jwtVerify', async () => {
      mockedJwtVerify.mockResolvedValue({
        payload: { sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 },
        protectedHeader: { alg: 'RS256' },
        key: {} as any,
      } as any);

      await verifier.verify('some-token');

      expect(mockedJwtVerify).toHaveBeenCalledWith(
        'some-token',
        expect.anything(),
        expect.objectContaining({
          issuer: defaultConfig.issuer,
          audience: defaultConfig.audience,
          algorithms: ['RS256'],
          clockTolerance: 30,
        }),
      );
    });
  });

  describe('failed verification', () => {
    it('returns error result when jwtVerify throws', async () => {
      mockedJwtVerify.mockRejectedValue(new Error('Token expired'));

      const result = await verifier.verify('expired-token');

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBeInstanceOf(AppError);
        expect(result.error.code).toBe(ErrorCodes.REALTIME_UNAUTHORIZED);
        expect(result.error.message).toContain('Authentication failed');
        expect(result.error.message).toContain('Token expired');
        expect(result.error.retryable).toBe(false);
      }
    });

    it('returns error when payload has no sub claim', async () => {
      mockedJwtVerify.mockResolvedValue({
        payload: { email: 'no-sub@example.com', exp: Math.floor(Date.now() / 1000) + 3600 },
        protectedHeader: { alg: 'RS256' },
        key: {} as any,
      } as any);

      const result = await verifier.verify('token-no-sub');

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.code).toBe(ErrorCodes.REALTIME_UNAUTHORIZED);
        expect(result.error.message).toBe('Token missing sub claim');
      }
    });

    it('handles non-Error thrown objects gracefully', async () => {
      mockedJwtVerify.mockRejectedValue('string-error');

      const result = await verifier.verify('bad-token');

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.message).toContain('Token verification failed');
      }
    });
  });

  describe('JWKS caching', () => {
    it('creates JWKS instance only once across multiple verify calls', async () => {
      mockedJwtVerify.mockResolvedValue({
        payload: { sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 },
        protectedHeader: { alg: 'RS256' },
        key: {} as any,
      } as any);

      await verifier.verify('token-1');
      await verifier.verify('token-2');
      await verifier.verify('token-3');

      // createRemoteJWKSet is called once in constructor context (lazy), then reused
      expect(mockedCreateRemoteJWKSet).toHaveBeenCalledTimes(1);
    });
  });
});
