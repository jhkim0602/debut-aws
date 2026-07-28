/**
 * RouterPort — navigation abstraction per components.md
 * Feature components must NOT import next/navigation directly.
 */
export interface RouterPort {
  push(path: string): void;
  replace(path: string): void;
  back(): void;
  pathname: string;
  query: Record<string, string | string[] | undefined>;
}

export type UseRouterPort = () => RouterPort;
