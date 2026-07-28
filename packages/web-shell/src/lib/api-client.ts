import { getSession } from "next-auth/react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public correlationId?: string
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function generateCorrelationId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export class ApiClient {
  private baseUrl: string;

  constructor(baseUrl: string = API_URL) {
    this.baseUrl = baseUrl;
  }

  private async request<T>(
    path: string,
    init?: RequestInit
  ): Promise<T> {
    const correlationId = generateCorrelationId();
    const session = await getSession();

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Correlation-ID": correlationId,
    };

    if (session?.accessToken) {
      headers["Authorization"] = `Bearer ${session.accessToken}`;
    }

    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        ...headers,
        ...(init?.headers as Record<string, string>),
      },
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      let message = `API error: ${res.status}`;
      try {
        const parsed = JSON.parse(body);
        if (parsed.message) message = parsed.message;
      } catch {
        if (body) message = body;
      }
      throw new ApiError(res.status, message, correlationId);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    return res.json() as Promise<T>;
  }

  async get<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: "GET" });
  }

  async post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: "POST",
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  async patch<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>(path, {
      method: "PATCH",
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  async delete<T>(path: string): Promise<T> {
    return this.request<T>(path, { method: "DELETE" });
  }
}

/** Singleton instance for general use */
export const apiClient = new ApiClient();

/**
 * React hook that returns the API client.
 * Can be extended in the future to incorporate per-component config.
 */
export function useApiClient(): ApiClient {
  return apiClient;
}
