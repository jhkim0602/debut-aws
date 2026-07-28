import { cn } from "@/lib/cn";

export type SkeletonVariant = "text" | "circle" | "rect";

export interface SkeletonProps {
  /** Shape variant */
  variant?: SkeletonVariant;
  /** Width (CSS value or Tailwind class). For circle, sets both width and height. */
  width?: string;
  /** Height (CSS value or Tailwind class). Ignored for circle (uses width). */
  height?: string;
  /** Additional className */
  className?: string;
}

const variantDefaults: Record<SkeletonVariant, string> = {
  text: "h-4 w-full rounded",
  circle: "h-10 w-10 rounded-full",
  rect: "h-24 w-full rounded-lg",
};

/**
 * Loading skeleton placeholder with pulse animation.
 *
 * @example
 * ```tsx
 * <Skeleton variant="text" width="w-3/4" />
 * <Skeleton variant="circle" width="w-12 h-12" />
 * <Skeleton variant="rect" height="h-32" />
 * ```
 */
export function Skeleton({
  variant = "text",
  width,
  height,
  className,
}: SkeletonProps) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className={cn(
        "animate-pulse bg-gray-200",
        variantDefaults[variant],
        width,
        height,
        className
      )}
    />
  );
}
