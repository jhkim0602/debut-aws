"use client";

import { useState, useCallback, useRef } from "react";
import type { RealtimePort, RealtimeStatus } from "@/ports/realtime.port";

/**
 * Placeholder adapter for realtime collaboration (Socket.IO/Yjs).
 * Actual WebSocket connection will be implemented in the workspace-server integration.
 */
export function useRealtime(): RealtimePort {
  const [status, setStatus] = useState<RealtimeStatus>("offline");
  const [lastConfirmedAt, setLastConfirmedAt] = useState<Date | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);

  const connect = useCallback((documentId: string) => {
    setStatus("connecting");
    const wsUrl = process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:3002";
    try {
      const ws = new WebSocket(`${wsUrl}/documents/${documentId}`);
      wsRef.current = ws;
      ws.onopen = () => {
        setStatus("connected");
        setLastConfirmedAt(new Date());
      };
      ws.onclose = () => setStatus("offline");
      ws.onerror = () => setStatus("reconnecting");
    } catch {
      setStatus("offline");
    }
  }, []);

  const disconnect = useCallback(() => {
    wsRef.current?.close();
    wsRef.current = null;
    setStatus("offline");
    setPendingCount(0);
  }, []);

  const retry = useCallback(() => {
    if (wsRef.current) {
      const url = wsRef.current.url;
      disconnect();
      setStatus("reconnecting");
      const docId = url.split("/documents/")[1];
      if (docId) connect(docId);
    }
  }, [connect, disconnect]);

  return { status, lastConfirmedAt, pendingCount, connect, disconnect, retry };
}
