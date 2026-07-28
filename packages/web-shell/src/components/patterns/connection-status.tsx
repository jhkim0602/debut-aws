"use client";

import { useEffect, useState } from "react";
import type { RealtimeStatus } from "@/ports/realtime.port";

/**
 * ConnectionStatus — per interaction-spec.md
 * States: connecting | connected | degraded | reconnecting | denied | offline
 * Accessibility: debounced live region, color + text
 */
interface ConnectionStatusProps {
  status: RealtimeStatus;
  lastConfirmedAt: Date | null;
  pendingCount: number;
  onRetry?: () => void;
}

const STATUS_CONFIG: Record<RealtimeStatus, { label: string; color: string; icon: string }> = {
  connecting: { label: "Connecting...", color: "text-amber-600 bg-amber-50", icon: "animate-pulse" },
  connected: { label: "Connected", color: "text-green-600 bg-green-50", icon: "" },
  degraded: { label: "Connection unstable", color: "text-amber-600 bg-amber-50", icon: "" },
  reconnecting: { label: "Reconnecting...", color: "text-amber-600 bg-amber-50", icon: "animate-pulse" },
  denied: { label: "Access denied", color: "text-red-600 bg-red-50", icon: "" },
  offline: { label: "Offline", color: "text-gray-600 bg-gray-100", icon: "" },
};

export function ConnectionStatus({
  status,
  lastConfirmedAt,
  pendingCount,
  onRetry,
}: ConnectionStatusProps) {
  // Debounce announcements to avoid screen reader noise
  const [announced, setAnnounced] = useState(status);
  useEffect(() => {
    const timeout = setTimeout(() => setAnnounced(status), 1000);
    return () => clearTimeout(timeout);
  }, [status]);

  const config = STATUS_CONFIG[status];
  const showRetry = status === "offline" || status === "denied" || status === "degraded";

  // Don't show when connected and no pending
  if (status === "connected" && pendingCount === 0) return null;

  return (
    <div
      className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium ${config.color}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {/* Status dot */}
      <span
        className={`h-2 w-2 rounded-full ${
          status === "connected"
            ? "bg-green-500"
            : status === "offline" || status === "denied"
              ? "bg-red-500"
              : "bg-amber-500"
        } ${config.icon}`}
        aria-hidden="true"
      />

      {/* Label — use announced for screen readers */}
      <span aria-label={STATUS_CONFIG[announced].label}>
        {config.label}
      </span>

      {/* Pending changes indicator */}
      {pendingCount > 0 && (
        <span className="text-xs opacity-70">
          ({pendingCount} pending)
        </span>
      )}

      {/* Last confirmed time */}
      {lastConfirmedAt && status !== "connected" && (
        <span className="text-xs opacity-60">
          Last sync: {lastConfirmedAt.toLocaleTimeString()}
        </span>
      )}

      {/* Retry button */}
      {showRetry && onRetry && (
        <button
          onClick={onRetry}
          className="ml-1 underline hover:no-underline"
          aria-label="Retry connection"
        >
          Retry
        </button>
      )}
    </div>
  );
}
