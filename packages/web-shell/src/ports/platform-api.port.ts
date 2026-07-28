/**
 * PlatformApiPort — API communication abstraction per components.md
 * Feature components must NOT use raw fetch directly.
 */
export interface ApiError {
  status: number;
  code: string;
  message: string;
  correlationId?: string;
}

export interface ApiResponse<T> {
  data: T;
  meta?: { total?: number; page?: number; pageSize?: number };
}

export interface PlatformApiPort {
  get<T>(path: string, params?: Record<string, string>): Promise<T>;
  post<T>(path: string, body?: unknown): Promise<T>;
  put<T>(path: string, body?: unknown): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  delete(path: string): Promise<void>;
}

export type UsePlatformApiPort = () => PlatformApiPort;
