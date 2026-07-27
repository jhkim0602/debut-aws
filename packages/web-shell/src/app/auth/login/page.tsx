"use client";

import { signIn } from "next-auth/react";

export default function LoginPage() {
  const isDev = process.env.NODE_ENV === "development";

  return (
    <main className="flex min-h-screen items-center justify-center">
      <div className="w-full max-w-sm rounded-xl bg-white p-8 shadow-md">
        <h1 className="mb-6 text-center text-2xl font-bold text-gray-900">
          Sign In
        </h1>
        {isDev && (
          <button
            onClick={() => signIn("dev-login", { callbackUrl: "/profile" })}
            className="mb-3 w-full rounded-lg bg-green-600 px-4 py-3 text-white hover:bg-green-700"
          >
            Dev Login (Test Mode)
          </button>
        )}
        <button
          onClick={() => signIn("cognito", { callbackUrl: "/profile" })}
          className="w-full rounded-lg bg-blue-600 px-4 py-3 text-white hover:bg-blue-700"
        >
          Sign in with Cognito
        </button>
      </div>
    </main>
  );
}
