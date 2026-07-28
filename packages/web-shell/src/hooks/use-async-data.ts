"use client";

import { useState, useEffect, useCallback } from "react";
import type { AsyncCollectionStatus } from "@/components/patterns/async-collection";

/**
 * Hook for async data fetching aligned with AsyncCollection states.
 * Uses PlatformApiPort indirectly via a fetcher function.
 */
interface UseAsyncDataResult<T> {
  data: T[];
  status: AsyncCollectionStatus;
  error: string | null;
  correlationId: string | null;
  retry: () => void;
}

export function useAsyncData<T>(
  fetcher: () => Promise<T[]>,
  deps: unknown[] = []
): UseAsyncDataResult<T> {
  const [data, setData] = useState<T[]>([]);
  const [status, setStatus] = useState<AsyncCollectionStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [correlationId, setCorrelationId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setStatus("loading");
    setError(null);
    try {
      const result = await fetcher();
      setData(result);
      setStatus(result.length === 0 ? "empty" : "ready");
    } catch (err: unknown) {
      const apiErr = err as { message?: string; correlationId?: string };
      setError(apiErr.message ?? "Failed to load data");
      setCorrelationId(apiErr.correlationId ?? null);
      setStatus("error");
    }
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load();
  }, [load]);

  return { data, status, error, correlationId, retry: load };
}
