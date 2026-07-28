/**
 * Bolt 04 — Workspace Collaboration POC Integration Tests
 *
 * Proves ALL FOUR required POC scenarios over real WebSocket connections:
 * 1. Yjs document SAVE to database
 * 2. Client RECONNECT recovery (state preserved after disconnect/reconnect)
 * 3. Server RESTART persistence (state survives server shutdown+restart)
 * 4. CONCURRENT editing conflict resolution (multiple clients, CRDT merge)
 *
 * Uses:
 * - Real Hocuspocus server (not mocked)
 * - Real HocuspocusProvider clients over WebSocket
 * - In-memory database extension (MemoryDatabase) to avoid PostgreSQL dependency
 * - `ws` as the WebSocket implementation for Node.js
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Hocuspocus } from '@hocuspocus/server';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import WebSocket from 'ws';
import { MemoryDatabase } from '../src/extensions/memory-database';

// Helper: wait for provider to sync
function waitForSync(provider: HocuspocusProvider, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (provider.isSynced) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error(`Provider did not sync within ${timeoutMs}ms`));
    }, timeoutMs);
    provider.on('synced', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// Helper: wait for a condition with polling
function waitFor(
  fn: () => boolean,
  { interval = 50, timeout = 5000 } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;
    const check = () => {
      if (fn()) {
        resolve();
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error('waitFor timed out'));
        return;
      }
      setTimeout(check, interval);
    };
    check();
  });
}

// Helper: create a provider connected to our test server
function createTestProvider(
  port: number,
  documentName: string,
  doc?: Y.Doc,
): HocuspocusProvider {
  const ydoc = doc ?? new Y.Doc();
  return new HocuspocusProvider({
    url: `ws://127.0.0.1:${port}`,
    name: documentName,
    document: ydoc,
    token: 'test-token',
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    connect: true,
    broadcast: false,
    quiet: true,
  });
}

describe('Bolt 04 POC: Hocuspocus/Yjs Integration', () => {
  let server: Hocuspocus;
  let memDb: MemoryDatabase;
  let port: number;
  const providers: HocuspocusProvider[] = [];

  beforeEach(async () => {
    memDb = new MemoryDatabase();
    // Use port 0 so the OS assigns a free port
    server = new Hocuspocus({
      port: 0,
      extensions: [memDb.extension],
      quiet: true,
    });
    await server.listen();
    port = server.address.port;
  });

  afterEach(async () => {
    // Destroy all providers first
    for (const p of providers) {
      p.destroy();
    }
    providers.length = 0;
    // Then destroy the server
    await server.destroy();
  });

  // ─────────────────────────────────────────────────────────────────────────
  // SCENARIO 1: Yjs document SAVE to database
  // ─────────────────────────────────────────────────────────────────────────
  describe('Scenario 1: Document save to database', () => {
    it('persists Yjs document state to the database extension on change', async () => {
      const docName = 'test-save-doc';
      const provider = createTestProvider(port, docName);
      providers.push(provider);

      await waitForSync(provider);

      // Make a change via the Yjs document
      const text = provider.document.getText('content');
      text.insert(0, 'Hello from Bolt 04');

      // Wait for the store callback to fire (debounced by Hocuspocus)
      await waitFor(() => memDb.has(docName), { timeout: 3000 });

      // Verify data was persisted
      expect(memDb.has(docName)).toBe(true);
      const stored = memDb.get(docName)!;
      expect(stored.byteLength).toBeGreaterThan(0);

      // Verify the stored state decodes correctly
      const verifyDoc = new Y.Doc();
      Y.applyUpdate(verifyDoc, stored);
      expect(verifyDoc.getText('content').toString()).toBe('Hello from Bolt 04');
    });

    it('persists complex document structures (map + array + text)', async () => {
      const docName = 'test-complex-save';
      const provider = createTestProvider(port, docName);
      providers.push(provider);

      await waitForSync(provider);

      // Insert multiple data types
      provider.document.getText('title').insert(0, 'My Workspace');
      provider.document.getMap('metadata').set('version', 1);
      provider.document.getMap('metadata').set('author', 'test-user');
      provider.document.getArray('blocks').push(['block-1', 'block-2']);

      await waitFor(() => memDb.has(docName), { timeout: 3000 });

      // Verify full state was persisted
      const verifyDoc = new Y.Doc();
      Y.applyUpdate(verifyDoc, memDb.get(docName)!);
      expect(verifyDoc.getText('title').toString()).toBe('My Workspace');
      expect(verifyDoc.getMap('metadata').get('version')).toBe(1);
      expect(verifyDoc.getMap('metadata').get('author')).toBe('test-user');
      expect(verifyDoc.getArray('blocks').toArray()).toEqual(['block-1', 'block-2']);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // SCENARIO 2: Client RECONNECT recovery
  // ─────────────────────────────────────────────────────────────────────────
  describe('Scenario 2: Reconnect recovery', () => {
    it('restores full document state after client disconnect and reconnect', async () => {
      const docName = 'test-reconnect-doc';

      // Client 1: write data, then disconnect
      const provider1 = createTestProvider(port, docName);
      providers.push(provider1);
      await waitForSync(provider1);

      provider1.document.getText('content').insert(0, 'Persisted across reconnect');
      await waitFor(() => memDb.has(docName), { timeout: 3000 });

      // Disconnect client 1
      provider1.disconnect();

      // Wait a beat for cleanup
      await new Promise((r) => setTimeout(r, 200));

      // Client 2: new connection to same document — should load saved state
      const doc2 = new Y.Doc();
      const provider2 = createTestProvider(port, docName, doc2);
      providers.push(provider2);
      await waitForSync(provider2);

      // The new client receives the full persisted state
      expect(doc2.getText('content').toString()).toBe('Persisted across reconnect');
    });

    it('merges offline edits after reconnection', async () => {
      const docName = 'test-offline-merge';

      // Client connects, writes, then server stores
      const doc1 = new Y.Doc();
      const provider1 = createTestProvider(port, docName, doc1);
      providers.push(provider1);
      await waitForSync(provider1);

      doc1.getText('content').insert(0, 'Initial');
      await waitFor(() => memDb.has(docName), { timeout: 3000 });

      // Disconnect
      provider1.disconnect();
      await new Promise((r) => setTimeout(r, 200));

      // Edit offline (directly on the Y.Doc, which accumulates local state)
      doc1.getText('content').insert(doc1.getText('content').length, ' + offline');

      // Reconnect — provider should sync the offline changes
      provider1.connect();
      await waitForSync(provider1);

      // Give Hocuspocus time to process and store
      await waitFor(
        () => {
          const stored = memDb.get(docName);
          if (!stored) return false;
          const d = new Y.Doc();
          Y.applyUpdate(d, stored);
          return d.getText('content').toString().includes('offline');
        },
        { timeout: 5000 },
      );

      // Verify another client sees the merged state
      const doc3 = new Y.Doc();
      const provider3 = createTestProvider(port, docName, doc3);
      providers.push(provider3);
      await waitForSync(provider3);

      const finalText = doc3.getText('content').toString();
      expect(finalText).toContain('Initial');
      expect(finalText).toContain('offline');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // SCENARIO 3: Server RESTART persistence
  // ─────────────────────────────────────────────────────────────────────────
  describe('Scenario 3: Server restart persistence', () => {
    it('restores document state after server stop and restart', async () => {
      const docName = 'test-restart-doc';

      // Write data to the server
      const provider1 = createTestProvider(port, docName);
      providers.push(provider1);
      await waitForSync(provider1);

      provider1.document.getText('content').insert(0, 'Survives restart');
      provider1.document.getMap('meta').set('key', 'value');

      await waitFor(() => memDb.has(docName), { timeout: 3000 });

      // Capture the stored state before shutdown
      const savedState = new Uint8Array(memDb.get(docName)!);

      // Kill provider and server
      provider1.destroy();
      providers.length = 0;
      await server.destroy();

      // Simulate restart: create NEW server with the SAME database state
      // (MemoryDatabase retains its Map across server lifecycle)
      server = new Hocuspocus({
        port: 0,
        extensions: [memDb.extension],
        quiet: true,
      });
      await server.listen();
      const newPort = server.address.port;

      // New client connects to restarted server
      const doc2 = new Y.Doc();
      const provider2 = createTestProvider(newPort, docName, doc2);
      providers.push(provider2);
      await waitForSync(provider2);

      // Document state was recovered from persistence
      expect(doc2.getText('content').toString()).toBe('Survives restart');
      expect(doc2.getMap('meta').get('key')).toBe('value');
    });

    it('multiple documents survive restart independently', async () => {
      const names = ['doc-alpha', 'doc-beta', 'doc-gamma'];

      // Write to 3 different documents
      for (const name of names) {
        const p = createTestProvider(port, name);
        providers.push(p);
        await waitForSync(p);
        p.document.getText('content').insert(0, `Content of ${name}`);
      }

      // Wait for all to persist
      await waitFor(() => names.every((n) => memDb.has(n)), { timeout: 5000 });

      // Destroy all providers and server
      for (const p of providers) p.destroy();
      providers.length = 0;
      await server.destroy();

      // Restart
      server = new Hocuspocus({
        port: 0,
        extensions: [memDb.extension],
        quiet: true,
      });
      await server.listen();
      const newPort = server.address.port;

      // Verify each document independently
      for (const name of names) {
        const doc = new Y.Doc();
        const p = createTestProvider(newPort, name, doc);
        providers.push(p);
        await waitForSync(p);
        expect(doc.getText('content').toString()).toBe(`Content of ${name}`);
      }
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // SCENARIO 4: CONCURRENT editing conflict resolution
  // ─────────────────────────────────────────────────────────────────────────
  describe('Scenario 4: Concurrent editing conflict resolution', () => {
    it('two clients editing the same text converge via CRDT', async () => {
      const docName = 'test-concurrent-text';

      // Client A connects
      const docA = new Y.Doc();
      const providerA = createTestProvider(port, docName, docA);
      providers.push(providerA);
      await waitForSync(providerA);

      // Client B connects to the same document
      const docB = new Y.Doc();
      const providerB = createTestProvider(port, docName, docB);
      providers.push(providerB);
      await waitForSync(providerB);

      // Both clients edit concurrently
      docA.getText('content').insert(0, 'Alice ');
      docB.getText('content').insert(0, 'Bob ');

      // Wait for sync propagation
      await waitFor(
        () => {
          const textA = docA.getText('content').toString();
          const textB = docB.getText('content').toString();
          return textA === textB && textA.includes('Alice') && textA.includes('Bob');
        },
        { timeout: 5000 },
      );

      // Verify convergence
      const finalA = docA.getText('content').toString();
      const finalB = docB.getText('content').toString();
      expect(finalA).toBe(finalB);
      expect(finalA).toContain('Alice');
      expect(finalA).toContain('Bob');
      expect(finalA.length).toBe(10); // 'Alice ' (6) + 'Bob ' (4)
    });

    it('three clients with map operations converge', async () => {
      const docName = 'test-concurrent-map';

      const docs = [new Y.Doc(), new Y.Doc(), new Y.Doc()];
      const provs = docs.map((d) => {
        const p = createTestProvider(port, docName, d);
        providers.push(p);
        return p;
      });

      // Wait for all to sync
      await Promise.all(provs.map((p) => waitForSync(p)));

      // Each client sets different keys concurrently
      docs[0].getMap('config').set('theme', 'dark');
      docs[1].getMap('config').set('language', 'ko');
      docs[2].getMap('config').set('fontSize', 14);

      // Wait for convergence
      await waitFor(
        () => {
          return docs.every((d) => {
            const m = d.getMap('config');
            return m.get('theme') === 'dark' && m.get('language') === 'ko' && m.get('fontSize') === 14;
          });
        },
        { timeout: 5000 },
      );

      // All three clients have identical state
      for (const d of docs) {
        const m = d.getMap('config');
        expect(m.get('theme')).toBe('dark');
        expect(m.get('language')).toBe('ko');
        expect(m.get('fontSize')).toBe(14);
      }
    });

    it('concurrent array inserts from multiple clients are all preserved', async () => {
      const docName = 'test-concurrent-array';

      const docA = new Y.Doc();
      const docB = new Y.Doc();
      const providerA = createTestProvider(port, docName, docA);
      const providerB = createTestProvider(port, docName, docB);
      providers.push(providerA, providerB);

      await waitForSync(providerA);
      await waitForSync(providerB);

      // Both push items to the same array concurrently
      docA.getArray('items').push(['item-from-A']);
      docB.getArray('items').push(['item-from-B']);

      // Wait for convergence
      await waitFor(
        () => {
          const arrA = docA.getArray('items').toArray();
          const arrB = docB.getArray('items').toArray();
          return arrA.length === 2 && arrB.length === 2;
        },
        { timeout: 5000 },
      );

      const resultA = docA.getArray<string>('items').toArray();
      const resultB = docB.getArray<string>('items').toArray();

      expect(resultA).toEqual(resultB);
      expect(resultA).toContain('item-from-A');
      expect(resultA).toContain('item-from-B');
    });

    it('last-writer-wins for same-key conflicts with convergence', async () => {
      const docName = 'test-lww-conflict';

      const docA = new Y.Doc();
      const docB = new Y.Doc();
      const providerA = createTestProvider(port, docName, docA);
      const providerB = createTestProvider(port, docName, docB);
      providers.push(providerA, providerB);

      await waitForSync(providerA);
      await waitForSync(providerB);

      // Both set the same key — Yjs CRDT guarantees convergence
      docA.getMap('settings').set('title', 'From A');
      docB.getMap('settings').set('title', 'From B');

      // Wait until both have the same value (whichever wins)
      await waitFor(
        () => {
          const a = docA.getMap('settings').get('title');
          const b = docB.getMap('settings').get('title');
          return a !== undefined && a === b;
        },
        { timeout: 5000 },
      );

      const titleA = docA.getMap('settings').get('title');
      const titleB = docB.getMap('settings').get('title');
      expect(titleA).toBe(titleB);
      // The important thing: they converged (the value is deterministic per CRDT rules)
      expect(typeof titleA).toBe('string');
    });
  });
});
