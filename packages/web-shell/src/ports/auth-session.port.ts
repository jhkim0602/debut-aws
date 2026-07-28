/**
 * AuthSessionPort — session/auth state abstraction per components.md
 * Feature components must NOT import Cognito SDK directly.
 */
export interface AuthSession {
  userId: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
  accessToken: string;
}

export type AuthStatus = "loading" | "authenticated" | "unauthenticated" | "expired";

export interface AuthSessionPort {
  status: AuthStatus;
  session: AuthSession | null;
  signIn(provider?: string): Promise<void>;
  signOut(): Promise<void>;
}

export type UseAuthSessionPort = () => AuthSessionPort;
