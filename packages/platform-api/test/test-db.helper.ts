import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';

let container: StartedPostgreSqlContainer | undefined;
let pool: Pool | undefined;

/**
 * Provides a test database connection.
 * - If DATABASE_URL env var is set (CI service containers), uses that directly.
 * - Otherwise, starts a Testcontainer PostgreSQL instance.
 *
 * Call `setupTestDatabase()` in beforeAll and `teardownTestDatabase()` in afterAll.
 */
export async function setupTestDatabase(): Promise<{ pool: Pool; connectionUri: string }> {
  let connectionUri: string;

  if (process.env.DATABASE_URL) {
    connectionUri = process.env.DATABASE_URL;
  } else {
    container = await new PostgreSqlContainer('postgres:16-alpine')
      .withDatabase('debut_test')
      .withUsername('test')
      .withPassword('test')
      .start();
    connectionUri = container.getConnectionUri();
  }

  pool = new Pool({ connectionString: connectionUri });
  return { pool, connectionUri };
}

export async function teardownTestDatabase(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
  if (container) {
    await container.stop();
    container = undefined;
  }
}

export function getTestPool(): Pool | undefined {
  return pool;
}
