import { Database } from '@hocuspocus/extension-database';

/**
 * In-memory database extension for integration tests.
 * Stores Yjs document state in a Map, simulating persistent storage.
 * Exposes the store for assertions (e.g., verifying data was saved).
 */
export class MemoryDatabase {
  readonly store = new Map<string, Uint8Array>();
  readonly extension: Database;

  constructor() {
    this.extension = new Database({
      fetch: async ({ documentName }) => {
        const data = this.store.get(documentName);
        return data ?? null;
      },
      store: async ({ documentName, state }) => {
        this.store.set(documentName, new Uint8Array(state));
      },
    });
  }

  clear(): void {
    this.store.clear();
  }

  has(documentName: string): boolean {
    return this.store.has(documentName);
  }

  get(documentName: string): Uint8Array | undefined {
    return this.store.get(documentName);
  }
}
