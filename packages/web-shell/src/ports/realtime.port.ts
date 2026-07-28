/**
 * RealtimePort — workspace/collaboration real-time connection per components.md
 */
export type RealtimeStatus = "connecting" | "connected" | "degraded" | "reconnecting" | "denied" | "offline";

export interface RealtimePort {
  status: RealtimeStatus;
  lastConfirmedAt: Date | null;
  pendingCount: number;
  connect(documentId: string): void;
  disconnect(): void;
  retry(): void;
}

export type UseRealtimePort = () => RealtimePort;
