"use client";

import { useEffect } from "react";

export default function AuthError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Auth error:", error);
  }, [error]);

  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center px-4"
      role="alert"
      aria-live="assertive"
    >
      <div className="text-center">
        <div
          className="mx-auto mb-6 flex h-14 w-14 items-center justify-center rounded-full bg-red-100"
          aria-hidden="true"
        >
          <svg
            className="h-7 w-7 text-red-600"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={1.5}
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z"
            />
          </svg>
        </div>
        <h1 className="mb-2 text-2xl font-semibold text-gray-900">
          Authentication error
        </h1>
        <p className="mb-6 text-gray-600">
          There was a problem signing you in. Please try again.
        </p>
        {process.env.NODE_ENV === "development" && (
          <p className="mb-6 max-w-md rounded-md bg-gray-100 p-3 text-left text-sm text-gray-700">
            {error.message}
          </p>
        )}
        <button
          onClick={reset}
          className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-gray-900 focus:ring-offset-2"
        >
          Try signing in again
        </button>
      </div>
    </div>
  );
}
