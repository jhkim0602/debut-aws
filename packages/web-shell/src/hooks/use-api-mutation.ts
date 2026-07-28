"use client";

import { useState, useCallback } from "react";

interface MutationState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
}

export function useApiMutation<T, P = unknown>(
  mutationFn: (params: P) => Promise<T>
) {
  const [state, setState] = useState<MutationState<T>>({
    data: null,
    error: null,
    loading: false,
  });

  const mutate = useCallback(
    async (params: P) => {
      setState({ data: null, error: null, loading: true });
      try {
        const data = await mutationFn(params);
        setState({ data, error: null, loading: false });
        return data;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Something went wrong";
        setState({ data: null, error: message, loading: false });
        throw err;
      }
    },
    [mutationFn]
  );

  const reset = useCallback(() => {
    setState({ data: null, error: null, loading: false });
  }, []);

  return { ...state, mutate, reset };
}
