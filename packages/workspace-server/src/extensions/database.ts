import { Database } from '@hocuspocus/extension-database';
import { Pool } from 'pg';

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
});

async function ensureTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS workspace_documents (
      document_name TEXT PRIMARY KEY,
      yjs_state BYTEA NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

let tableReady = false;

export const databaseExtension = new Database({
  async fetch({ documentName }) {
    if (!tableReady) {
      await ensureTable();
      tableReady = true;
    }

    const result = await pool.query(
      'SELECT yjs_state FROM workspace_documents WHERE document_name = $1',
      [documentName],
    );

    if (result.rows.length === 0) {
      return null;
    }

    return result.rows[0].yjs_state;
  },

  async store({ documentName, state }) {
    if (!tableReady) {
      await ensureTable();
      tableReady = true;
    }

    await pool.query(
      `INSERT INTO workspace_documents (document_name, yjs_state, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (document_name)
       DO UPDATE SET yjs_state = $2, updated_at = NOW()`,
      [documentName, Buffer.from(state)],
    );
  },
});

export async function closeDatabasePool(): Promise<void> {
  await pool.end();
}
