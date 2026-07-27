import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import pg from 'pg';

const { Pool } = pg;

export interface TestDb {
  db: ReturnType<typeof drizzle>;
  pool: InstanceType<typeof Pool>;
  schema: string;
  teardown: () => Promise<void>;
}

export async function createTestDb(suiteName: string): Promise<TestDb> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required for test database');
  }

  const schema = `test_${suiteName}_${Date.now()}`.replace(/[^a-z0-9_]/gi, '_');

  const pool = new Pool({ connectionString: databaseUrl });
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  await pool.query(`SET search_path TO "${schema}"`);

  const db = drizzle(pool, { logger: false });
  await db.execute(sql.raw(`SET search_path TO "${schema}"`));

  const teardown = async () => {
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  };

  return { db, pool, schema, teardown };
}
