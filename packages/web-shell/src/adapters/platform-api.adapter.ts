"use client";

import { useSession } from "next-auth/react";
import { useMemo } from "react";
import type { PlatformApiPort, ApiError } from "@/ports/platform-api.port";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

function createApiError(status: number, body: string): ApiError {
  try {
    const parsed = JSON.parse(body);
    return {
      status,
      code: parsed.code ?? `HTTP_${status}`,
      message: parsed.message ?? body,
      correlationId: parsed.correlationId,
    };
  } catch {
    return {
      status,
      code: `HTTP_${status}`,
      message: body || `API error: ${status}`,
    };
  }
}

async function request<T>(
  method: string,
  path: string,
  token: string | undefined,
  body?: unknown
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    credentials: "include",
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw createApiError(res.status, text);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export function usePlatformApi(): PlatformApiPort {
  const { data: sessionData } = useSession();
  const token = (sessionData as Record<string, unknown> | null)?.accessToken as string | undefined;

  return useMemo(
    () => ({
      get: <T>(path: string, params?: Record<string, string>) => {
        const url = params
          ? `${path}?${new URLSearchParams(params).toString()}`
          : path;
        return request<T>("GET", url, token);
      },
      post: <T>(path: string, body?: unknown) =>
        request<T>("POST", path, token, body),
      put: <T>(path: string, body?: unknown) =>
        request<T>("PUT", path, token, body),
      patch: <T>(path: string, body?: unknown) =>
        request<T>("PATCH", path, token, body),
      delete: (path: string) => request<void>("DELETE", path, token),
    }),
    [token]
  );
}
