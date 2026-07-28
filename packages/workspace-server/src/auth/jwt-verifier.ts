import * as jose from 'jose';
import type { PrincipalVerifierPort, VerifyResult, VerifiedClaims } from '../ports/principal-verifier.port.js';
import { AppError, ErrorCodes } from '../domain/errors.js';
import { logger } from '../infrastructure/logger.js';

export interface JwtVerifierConfig {
  issuer: string;
  audience: string;
  jwksUri: string;
  clockSkewSeconds?: number;
}

export class JwtVerifier implements PrincipalVerifierPort {
  private jwks: ReturnType<typeof jose.createRemoteJWKSet> | null = null;
  private readonly config: JwtVerifierConfig;

  constructor(config: JwtVerifierConfig) {
    this.config = config;
  }

  private getJWKS() {
    if (!this.jwks) {
      this.jwks = jose.createRemoteJWKSet(new URL(this.config.jwksUri), {
        cacheMaxAge: 60 * 60 * 1000, // 60 min
        cooldownDuration: 30_000, // 30s between fetches
      });
    }
    return this.jwks;
  }

  async verify(token: string): Promise<VerifyResult> {
    if (!token) {
      return {
        success: false,
        error: new AppError({
          code: ErrorCodes.REALTIME_UNAUTHORIZED,
          message: 'Authentication token required',
          retryable: false,
          statusCode: 401,
        }),
      };
    }

    try {
      const jwks = this.getJWKS();
      const { payload } = await jose.jwtVerify(token, jwks as Parameters<typeof jose.jwtVerify>[1], {
        issuer: this.config.issuer,
        audience: this.config.audience,
        algorithms: ['RS256'],
        clockTolerance: this.config.clockSkewSeconds ?? 30,
      });

      const sub = payload.sub;
      const email = (payload as Record<string, unknown>).email as string | undefined;
      const exp = payload.exp;

      if (!sub) {
        return {
          success: false,
          error: new AppError({
            code: ErrorCodes.REALTIME_UNAUTHORIZED,
            message: 'Token missing sub claim',
            retryable: false,
            statusCode: 401,
          }),
        };
      }

      const claims: VerifiedClaims = {
        subject: sub,
        email: email ?? `${sub}@unknown`,
        tokenExpiresAt: exp ? new Date(exp * 1000) : new Date(Date.now() + 3600_000),
      };

      return { success: true, claims };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Token verification failed';
      logger.warn({ event: 'jwt_verification_failed', error: message });

      return {
        success: false,
        error: new AppError({
          code: ErrorCodes.REALTIME_UNAUTHORIZED,
          message: `Authentication failed: ${message}`,
          retryable: false,
          statusCode: 401,
          cause: error,
        }),
      };
    }
  }
}

/** Create a JwtVerifier from environment variables (Cognito) */
export function createCognitoJwtVerifier(): JwtVerifier {
  const userPoolId = process.env.COGNITO_USER_POOL_ID;
  const region = process.env.COGNITO_REGION || 'ap-northeast-2';
  const clientId = process.env.COGNITO_CLIENT_ID;

  if (!userPoolId || !clientId) {
    throw new Error('COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID must be set');
  }

  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;

  return new JwtVerifier({
    issuer,
    audience: clientId,
    jwksUri: `${issuer}/.well-known/jwks.json`,
    clockSkewSeconds: 30,
  });
}
