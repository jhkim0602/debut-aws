import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PresenceStore } from '../../../src/services/presence.store.js';
import type { UUID } from '../../../src/domain/types.js';
import type { PresenceState } from '../../../src/domain/presence.js';

function makeUUID(val: string): UUID {
  return val as unknown as UUID;
}

function makePresence(overrides: Partial<PresenceState> = {}): PresenceState {
  return {
    connectionId: 'conn-1',
    socketId: 'sock-1',
    userId: makeUUID('user-1'),
    workspaceId: makeUUID('ws-1'),
    displayName: 'Alice',
    color: '#ff0000',
    status: 'ONLINE',
    activeDocumentId: null,
    cursor: null,
    lastHeartbeat: new Date(),
    ...overrides,
  };
}

describe('PresenceStore', () => {
  let store: PresenceStore;

  beforeEach(() => {
    store = new PresenceStore();
  });

  afterEach(() => {
    store.stopCleanup();
    store.clear();
  });

  it('upsert creates a new entry', () => {
    const state = makePresence();
    store.upsert(state);

    expect(store.size()).toBe(1);
    expect(store.getByConnection('conn-1')).toEqual(state);
  });

  it('upsert updates existing entry', () => {
    store.upsert(makePresence({ status: 'ONLINE' }));
    store.upsert(makePresence({ status: 'AWAY' }));

    expect(store.size()).toBe(1);
    expect(store.getByConnection('conn-1')?.status).toBe('AWAY');
  });

  it('upsert handles workspace change correctly', () => {
    store.upsert(makePresence({ connectionId: 'conn-1', workspaceId: makeUUID('ws-1') }));
    store.upsert(makePresence({ connectionId: 'conn-1', workspaceId: makeUUID('ws-2') }));

    expect(store.getForWorkspace(makeUUID('ws-1'))).toHaveLength(0);
    expect(store.getForWorkspace(makeUUID('ws-2'))).toHaveLength(1);
  });

  it('remove by connectionId returns removed state', () => {
    const state = makePresence();
    store.upsert(state);

    const removed = store.remove('conn-1');
    expect(removed).toEqual(state);
    expect(store.size()).toBe(0);
  });

  it('remove returns undefined for non-existent connectionId', () => {
    expect(store.remove('non-existent')).toBeUndefined();
  });

  it('removeBySocket removes entry matching socketId', () => {
    store.upsert(makePresence({ connectionId: 'conn-1', socketId: 'sock-1' }));
    store.upsert(makePresence({ connectionId: 'conn-2', socketId: 'sock-2', userId: makeUUID('user-2') }));

    const removed = store.removeBySocket('sock-1');
    expect(removed?.connectionId).toBe('conn-1');
    expect(store.size()).toBe(1);
  });

  it('getForWorkspace returns all connections in a workspace', () => {
    store.upsert(makePresence({ connectionId: 'conn-1', workspaceId: makeUUID('ws-1') }));
    store.upsert(makePresence({ connectionId: 'conn-2', workspaceId: makeUUID('ws-1'), userId: makeUUID('user-2') }));
    store.upsert(makePresence({ connectionId: 'conn-3', workspaceId: makeUUID('ws-2'), userId: makeUUID('user-3') }));

    const wsMembers = store.getForWorkspace(makeUUID('ws-1'));
    expect(wsMembers).toHaveLength(2);
    expect(wsMembers.map((s) => s.connectionId).sort()).toEqual(['conn-1', 'conn-2']);
  });

  it('getForWorkspace returns empty array for unknown workspace', () => {
    expect(store.getForWorkspace(makeUUID('unknown'))).toEqual([]);
  });

  it('findStale returns entries older than threshold', () => {
    const fresh = makePresence({ connectionId: 'conn-fresh', lastHeartbeat: new Date() });
    const stale = makePresence({
      connectionId: 'conn-stale',
      userId: makeUUID('user-2'),
      lastHeartbeat: new Date(Date.now() - 60_000),
    });

    store.upsert(fresh);
    store.upsert(stale);

    const staleEntries = store.findStale(30_000);
    expect(staleEntries).toHaveLength(1);
    expect(staleEntries[0].connectionId).toBe('conn-stale');
  });

  it('supports multi-tab: same user, multiple connectionIds', () => {
    const userId = makeUUID('user-1');
    store.upsert(makePresence({ connectionId: 'conn-tab1', socketId: 'sock-tab1', userId }));
    store.upsert(makePresence({ connectionId: 'conn-tab2', socketId: 'sock-tab2', userId }));

    const userPresences = store.getByUser(userId);
    expect(userPresences).toHaveLength(2);
    expect(userPresences.map((s) => s.connectionId).sort()).toEqual(['conn-tab1', 'conn-tab2']);
  });

  it('byUser index is cleaned up on remove', () => {
    const userId = makeUUID('user-1');
    store.upsert(makePresence({ connectionId: 'conn-1', userId }));
    store.upsert(makePresence({ connectionId: 'conn-2', socketId: 'sock-2', userId }));

    store.remove('conn-1');
    const remaining = store.getByUser(userId);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].connectionId).toBe('conn-2');
  });

  it('clear removes all entries and indexes', () => {
    store.upsert(makePresence({ connectionId: 'conn-1' }));
    store.upsert(makePresence({ connectionId: 'conn-2', userId: makeUUID('user-2') }));

    store.clear();
    expect(store.size()).toBe(0);
    expect(store.getForWorkspace(makeUUID('ws-1'))).toEqual([]);
    expect(store.getByUser(makeUUID('user-1'))).toEqual([]);
  });
});
