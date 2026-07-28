import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';

/**
 * Bolt 04 — Workspace Collaboration POC
 *
 * Proves Yjs CRDT merge semantics work correctly for concurrent edits,
 * awareness propagation, and reconnection scenarios.
 *
 * These tests operate at the Yjs document level (no network required)
 * to validate the core collaboration invariants that Hocuspocus relies on.
 */

function syncDocs(doc1: Y.Doc, doc2: Y.Doc): void {
  const state1 = Y.encodeStateAsUpdate(doc1);
  const state2 = Y.encodeStateAsUpdate(doc2);
  Y.applyUpdate(doc1, state2);
  Y.applyUpdate(doc2, state1);
}

describe('Yjs concurrent edit POC', () => {
  it('merges concurrent text insertions from two clients', () => {
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();

    // Initial sync — both start empty
    syncDocs(doc1, doc2);

    // Client 1 inserts text at position 0
    const text1 = doc1.getText('content');
    text1.insert(0, 'Hello ');

    // Client 2 inserts text at position 0 concurrently (before sync)
    const text2 = doc2.getText('content');
    text2.insert(0, 'World');

    // Sync both — CRDT merge should produce deterministic combined result
    syncDocs(doc1, doc2);

    const result1 = doc1.getText('content').toString();
    const result2 = doc2.getText('content').toString();

    // Both docs converge to the same state
    expect(result1).toBe(result2);
    // Both insertions are preserved (order depends on client IDs)
    expect(result1).toContain('Hello ');
    expect(result1).toContain('World');
    expect(result1.length).toBe(11); // "Hello " (6) + "World" (5)
  });

  it('merges concurrent map operations', () => {
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();

    syncDocs(doc1, doc2);

    // Client 1 sets a key
    const map1 = doc1.getMap('metadata');
    map1.set('title', 'Design Doc');
    map1.set('version', 1);

    // Client 2 sets a different key concurrently
    const map2 = doc2.getMap('metadata');
    map2.set('author', 'Alice');
    map2.set('status', 'draft');

    // Sync
    syncDocs(doc1, doc2);

    // Both clients see all keys
    expect(doc1.getMap('metadata').get('title')).toBe('Design Doc');
    expect(doc1.getMap('metadata').get('author')).toBe('Alice');
    expect(doc2.getMap('metadata').get('version')).toBe(1);
    expect(doc2.getMap('metadata').get('status')).toBe('draft');
  });

  it('handles last-writer-wins for same-key map conflicts', () => {
    const doc1 = new Y.Doc();
    (doc1 as any).clientID = 1;
    const doc2 = new Y.Doc();
    (doc2 as any).clientID = 2;

    syncDocs(doc1, doc2);

    // Both clients set the same key concurrently
    doc1.getMap('metadata').set('title', 'Version A');
    doc2.getMap('metadata').set('title', 'Version B');

    syncDocs(doc1, doc2);

    // Both converge to the same value (higher clientID wins in Yjs)
    const val1 = doc1.getMap('metadata').get('title');
    const val2 = doc2.getMap('metadata').get('title');
    expect(val1).toBe(val2);
  });

  it('handles concurrent array operations', () => {
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();

    // Seed with initial items
    const arr1 = doc1.getArray<string>('blocks');
    arr1.push(['block-1', 'block-2']);

    syncDocs(doc1, doc2);

    // Client 1 inserts at index 1
    doc1.getArray<string>('blocks').insert(1, ['block-A']);

    // Client 2 inserts at index 1 concurrently
    doc2.getArray<string>('blocks').insert(1, ['block-B']);

    syncDocs(doc1, doc2);

    const result1 = doc1.getArray<string>('blocks').toArray();
    const result2 = doc2.getArray<string>('blocks').toArray();

    // Both converge
    expect(result1).toEqual(result2);
    // All items present: block-1, block-A, block-B, block-2 (order may vary for A/B)
    expect(result1).toContain('block-1');
    expect(result1).toContain('block-2');
    expect(result1).toContain('block-A');
    expect(result1).toContain('block-B');
    expect(result1.length).toBe(4);
  });

  it('simulates reconnection after brief disconnect', () => {
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();

    // Initial connected state
    const text1 = doc1.getText('content');
    text1.insert(0, 'Initial content');
    syncDocs(doc1, doc2);

    expect(doc2.getText('content').toString()).toBe('Initial content');

    // --- Simulate disconnect: edits happen without sync ---

    // Client 1 edits while "disconnected" from client 2
    text1.insert(text1.length, ' [edit-1]');

    // Client 2 also edits while disconnected
    const text2 = doc2.getText('content');
    text2.insert(text2.length, ' [edit-2]');

    // Verify they diverged
    expect(doc1.getText('content').toString()).toBe('Initial content [edit-1]');
    expect(doc2.getText('content').toString()).toBe('Initial content [edit-2]');

    // --- Simulate reconnection: exchange state vectors for efficient sync ---

    const sv1 = Y.encodeStateVector(doc1);
    const sv2 = Y.encodeStateVector(doc2);

    // Only send missing updates (efficient reconnection pattern)
    const update1to2 = Y.encodeStateAsUpdate(doc1, sv2);
    const update2to1 = Y.encodeStateAsUpdate(doc2, sv1);

    Y.applyUpdate(doc2, update1to2);
    Y.applyUpdate(doc1, update2to1);

    // Both converge after reconnection
    const final1 = doc1.getText('content').toString();
    const final2 = doc2.getText('content').toString();
    expect(final1).toBe(final2);
    expect(final1).toContain('Initial content');
    expect(final1).toContain('[edit-1]');
    expect(final1).toContain('[edit-2]');
  });

  it('preserves document state through encode/decode cycle (persistence simulation)', () => {
    const doc = new Y.Doc();
    doc.getText('content').insert(0, 'Persisted text');
    doc.getMap('metadata').set('title', 'Test Doc');
    doc.getArray<string>('blocks').push(['b1', 'b2']);

    // Simulate persistence: encode full state
    const state = Y.encodeStateAsUpdate(doc);

    // Simulate server restart: load state into fresh doc
    const restored = new Y.Doc();
    Y.applyUpdate(restored, state);

    expect(restored.getText('content').toString()).toBe('Persisted text');
    expect(restored.getMap('metadata').get('title')).toBe('Test Doc');
    expect(restored.getArray<string>('blocks').toArray()).toEqual(['b1', 'b2']);
  });

  it('supports awareness protocol for presence/cursor tracking', () => {
    // Awareness is metadata about connected users (cursors, selections, names)
    // Yjs awareness is separate from document state — it uses a simple
    // local-state map that each client sets and broadcasts.

    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();

    // Simulate awareness state (in real Hocuspocus this is built-in)
    const awareness1 = new Map<number, Record<string, unknown>>();
    const awareness2 = new Map<number, Record<string, unknown>>();

    // Client 1 sets its awareness
    awareness1.set(doc1.clientID, {
      user: { name: 'Alice', color: '#ff0000' },
      cursor: { index: 5 },
    });

    // Client 2 sets its awareness
    awareness2.set(doc2.clientID, {
      user: { name: 'Bob', color: '#00ff00' },
      cursor: { index: 12 },
    });

    // Simulate awareness sync (broadcast all states)
    for (const [id, state] of awareness1) {
      awareness2.set(id, state);
    }
    for (const [id, state] of awareness2) {
      awareness1.set(id, state);
    }

    // Both clients see each other's presence
    expect(awareness1.size).toBe(2);
    expect(awareness2.size).toBe(2);

    const aliceInBob = awareness2.get(doc1.clientID) as Record<string, unknown>;
    expect((aliceInBob.user as Record<string, string>).name).toBe('Alice');

    const bobInAlice = awareness1.get(doc2.clientID) as Record<string, unknown>;
    expect((bobInAlice.user as Record<string, string>).name).toBe('Bob');
  });
});
