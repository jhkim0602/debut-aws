"use client";

import { type ReactNode } from "react";
import type { AuthStatus } from "@/ports/auth-session.port";

/**
 * AuthGuard — handles the A (Auth/Permission) state per mockups.md
 * Renders permission-denied UI when session is expired or unauthenticated.
 */
interface AuthGuardProps {
  status: AuthStatus;
  children: ReactNode;
  onSignIn?: () => void;
}

export function AuthGuard({ status, children, onSignIn }: AuthGuardProps) {
  if (status === "loading") {
    return (
      <div className="flex h-64 items-center justify-center" aria-busy="true" aria-label="Checking authentication">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
      </div>
    );
  }

  if (status === "unauthenticated" || status === "expired") {
    return (
      <div className="mx-auto max-w-md rounded-xl bg-white p-8 text-center shadow-sm" role="alert">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-amber-100">
          <svg className="h-6 w-6 text-amber-600" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-gray-900">
          {status === "expired" ? "Session Expired" : "Sign In Required"}
        </h2>
        <p className="mt-2 text-sm text-gray-600">
          {status === "expired"
            ? "Your session has expired. Please sign in again to continue."
            : "You need to sign in to access this page."}
        </p>
        {onSignIn && (
          <button
            onClick={onSignIn}
            className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Sign In
          </button>
        )}
      </div>
    );
  }

  return <>{children}</>;
}
