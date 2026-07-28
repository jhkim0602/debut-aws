"use client";

import { useSession, signIn, signOut } from "next-auth/react";
import type { AuthSessionPort, AuthStatus } from "@/ports/auth-session.port";

export function useNextAuthSession(): AuthSessionPort {
  const { data: sessionData, status: nextStatus } = useSession();

  let status: AuthStatus;
  switch (nextStatus) {
    case "loading":
      status = "loading";
      break;
    case "authenticated":
      status = "authenticated";
      break;
    case "unauthenticated":
    default:
      status = "unauthenticated";
      break;
  }

  const session = sessionData
    ? {
        userId: (sessionData as unknown as Record<string, unknown>).userId as string ?? "",
        email: sessionData.user?.email ?? "",
        displayName: sessionData.user?.name ?? "",
        avatarUrl: sessionData.user?.image ?? undefined,
        accessToken: (sessionData as unknown as Record<string, unknown>).accessToken as string ?? "",
      }
    : null;

  return {
    status,
    session,
    signIn: async (provider?: string) => {
      await signIn(provider ?? "cognito");
    },
    signOut: async () => {
      await signOut({ callbackUrl: "/" });
    },
  };
}
