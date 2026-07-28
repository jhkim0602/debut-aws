import type { UUID } from '../domain/types.js';
import type { PresenceState } from '../domain/presence.js';
import type { PresenceUpdate } from '../domain/commands.js';

/**
 * In-memory presence store with O(1) operations.
 * Three indexes: byConnection, byWorkspace, byUser.
 */
export class PresenceStore {
  /** Primary index: connectionId -> PresenceState */
  private readonly byConnection = new Map<string, PresenceState>();
  /** Secondary index: workspaceId -> Set<connectionId> */
  private readonly byWorkspace = new Map<UUID, Set<string>>();
  /** Secondary index: userId -> Set<connectionId> (multi-tab support) */
  private readonly byUser = new Map<UUID, Set<string>>();

  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

  /** Start periodic stale cleanup (interval: 10s, threshold: 30s) */
  startCleanup(intervalMs = 10_000, thresholdMs = 30_000): void {
    this.cleanupInterval = setInterval(() => {
      const stale = this.findStale(thresholdMs);
      for (const state of stale) {
        this.remove(state.connectionId);
      }
    }, intervalMs);
  }

  stopCleanup(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  upsert(state: PresenceState): void {
    const existing = this.byConnection.get(state.connectionId);

    // Update primary index
    this.byConnection.set(state.connectionId, state);

    // If workspace changed, update secondary index
    if (existing && existing.workspaceId !== state.workspaceId) {
      const oldSet = this.byWorkspace.get(existing.workspaceId);
      oldSet?.delete(state.connectionId);
      if (oldSet?.size === 0) this.byWorkspace.delete(existing.workspaceId);
    }

    // Update workspace index
    if (!this.byWorkspace.has(state.workspaceId)) {
      this.byWorkspace.set(state.workspaceId, new Set());
    }
    this.byWorkspace.get(state.workspaceId)!.add(state.connectionId);

    // Update user index
    if (!this.byUser.has(state.userId)) {
      this.byUser.set(state.userId, new Set());
    }
    this.byUser.get(state.userId)!.add(state.connectionId);
  }

  remove(connectionId: string): PresenceState | undefined {
    const state = this.byConnection.get(connectionId);
    if (!state) return undefined;

    // Remove from primary
    this.byConnection.delete(connectionId);

    // Remove from workspace index
    const wsSet = this.byWorkspace.get(state.workspaceId);
    wsSet?.delete(connectionId);
    if (wsSet?.size === 0) this.byWorkspace.delete(state.workspaceId);

    // Remove from user index
    const userSet = this.byUser.get(state.userId);
    userSet?.delete(connectionId);
    if (userSet?.size === 0) this.byUser.delete(state.userId);

    return state;
  }

  removeBySocket(socketId: string): PresenceState | undefined {
    for (const [connectionId, state] of this.byConnection) {
      if (state.socketId === socketId) {
        return this.remove(connectionId);
      }
    }
    return undefined;
  }

  getForWorkspace(workspaceId: UUID): PresenceState[] {
    const connectionIds = this.byWorkspace.get(workspaceId);
    if (!connectionIds) return [];

    const result: PresenceState[] = [];
    for (const connId of connectionIds) {
      const state = this.byConnection.get(connId);
      if (state) result.push(state);
    }
    return result;
  }

  getByUser(userId: UUID): PresenceState[] {
    const connectionIds = this.byUser.get(userId);
    if (!connectionIds) return [];

    const result: PresenceState[] = [];
    for (const connId of connectionIds) {
      const state = this.byConnection.get(connId);
      if (state) result.push(state);
    }
    return result;
  }

  getByConnection(connectionId: string): PresenceState | undefined {
    return this.byConnection.get(connectionId);
  }

  findStale(thresholdMs: number): PresenceState[] {
    const now = Date.now();
    const stale: PresenceState[] = [];
    for (const state of this.byConnection.values()) {
      if (now - state.lastHeartbeat.getTime() > thresholdMs) {
        stale.push(state);
      }
    }
    return stale;
  }

  size(): number {
    return this.byConnection.size;
  }

  clear(): void {
    this.byConnection.clear();
    this.byWorkspace.clear();
    this.byUser.clear();
  }
}
