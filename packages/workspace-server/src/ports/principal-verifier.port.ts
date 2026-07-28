import type { AppError } from '../domain/errors.js';

export interface VerifiedClaims {
  subject: string;
  email: string;
  tokenExpiresAt: Date;
}

export type VerifyResult =
  | { success: true; claims: VerifiedClaims }
  | { success: false; error: AppError };

export interface PrincipalVerifierPort {
  verify(token: string): Promise<VerifyResult>;
}

export const PRINCIPAL_VERIFIER_PORT = 'PrincipalVerifierPort';
