"use client";

import { useRouter, usePathname, useSearchParams } from "next/navigation";
import type { RouterPort } from "@/ports/router.port";

export function useNextRouter(): RouterPort {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const query: Record<string, string | string[] | undefined> = {};
  searchParams.forEach((value, key) => {
    const existing = query[key];
    if (existing) {
      query[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
    } else {
      query[key] = value;
    }
  });

  return {
    push: (path: string) => router.push(path),
    replace: (path: string) => router.replace(path),
    back: () => router.back(),
    pathname,
    query,
  };
}
