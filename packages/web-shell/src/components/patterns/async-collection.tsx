"use client";

import { type ReactNode } from "react";

/**
 * AsyncCollection — per interaction-spec.md
 * States: loading | ready | empty | partial | error
 * Accessibility: ul/ol structure, state announcements via aria-live
 */
export type AsyncCollectionStatus = "loading" | "ready" | "empty" | "partial" | "error";

interface AsyncCollectionProps<T> {
  status: AsyncCollectionStatus;
  items: T[];
  renderItem: (item: T, index: number) => ReactNode;
  keyExtractor: (item: T) => string;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  errorMessage?: string;
  onRetry?: () => void;
  correlationId?: string;
  className?: string;
  gridCols?: string;
  ordered?: boolean;
}

function LoadingSkeleton({ count = 6, gridCols }: { count?: number; gridCols?: string }) {
  return (
    <div className={gridCols ?? "grid gap-4 sm:grid-cols-2 lg:grid-cols-3"} aria-busy="true" aria-label="Loading content">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="animate-pulse rounded-xl bg-white p-6 shadow-sm">
          <div className="h-5 w-3/4 rounded bg-gray-200" />
          <div className="mt-3 h-4 w-full rounded bg-gray-200" />
          <div className="mt-2 h-4 w-2/3 rounded bg-gray-200" />
          <div className="mt-4 h-3 w-1/4 rounded bg-gray-200" />
        </div>
      ))}
    </div>
  );
}

function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl bg-white p-12 text-center shadow-sm" role="status">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-gray-100">
        <svg className="h-6 w-6 text-gray-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5m6 4.125l2.25 2.25m0 0l2.25 2.25M12 13.875l2.25-2.25M12 13.875l-2.25 2.25M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" />
        </svg>
      </div>
      <h3 className="text-lg font-medium text-gray-900">{title}</h3>
      {description && (
        <p className="mt-2 text-sm text-gray-500">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

function ErrorState({
  message,
  onRetry,
  correlationId,
}: {
  message: string;
  onRetry?: () => void;
  correlationId?: string;
}) {
  return (
    <div className="rounded-xl border border-red-200 bg-red-50 p-8 text-center" role="alert">
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-red-100">
        <svg className="h-5 w-5 text-red-600" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
        </svg>
      </div>
      <p className="text-sm font-medium text-red-800">{message}</p>
      {correlationId && (
        <p className="mt-1 text-xs text-red-600">Reference: {correlationId}</p>
      )}
      {onRetry && (
        <button
          onClick={onRetry}
          className="mt-4 rounded-lg border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
        >
          Try Again
        </button>
      )}
    </div>
  );
}

function PartialState({ children, message }: { children: ReactNode; message?: string }) {
  return (
    <div>
      <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3" role="status" aria-live="polite">
        <p className="text-sm text-amber-800">
          {message ?? "Some results could not be loaded. Showing partial data."}
        </p>
      </div>
      {children}
    </div>
  );
}

export function AsyncCollection<T>({
  status,
  items,
  renderItem,
  keyExtractor,
  emptyTitle = "Nothing here yet",
  emptyDescription,
  emptyAction,
  errorMessage = "Failed to load data. Please try again.",
  onRetry,
  correlationId,
  className,
  gridCols,
  ordered = false,
}: AsyncCollectionProps<T>) {
  if (status === "loading") {
    return <LoadingSkeleton gridCols={gridCols} />;
  }

  if (status === "error") {
    return <ErrorState message={errorMessage} onRetry={onRetry} correlationId={correlationId} />;
  }

  if (status === "empty" || (status === "ready" && items.length === 0)) {
    return <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />;
  }

  const ListTag = ordered ? "ol" : "ul";
  const content = (
    <ListTag className={className ?? gridCols ?? "grid gap-4 sm:grid-cols-2 lg:grid-cols-3"} role="list">
      {items.map((item, index) => (
        <li key={keyExtractor(item)} role="listitem">
          {renderItem(item, index)}
        </li>
      ))}
    </ListTag>
  );

  if (status === "partial") {
    return <PartialState>{content}</PartialState>;
  }

  return (
    <div aria-live="polite" aria-atomic="false">
      {content}
    </div>
  );
}
