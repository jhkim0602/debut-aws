import pg from 'pg';

const { Pool } = pg;

export type DatabasePool = pg.Pool;

export interface DatabasePoolConfig {
  connectionString: string;
  min?: number;
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  ssl?: boolean;
}

export function createDatabasePool(config?: Partial<DatabasePoolConfig>): DatabasePool {
  const connectionString = config?.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable or connectionString config is required');
  }

  return new Pool({
    connectionString,
    min: config?.min ?? 2,
    max: config?.max ?? 10,
    idleTimeoutMillis: config?.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: config?.connectionTimeoutMillis ?? 5_000,
    ssl: config?.ssl !== false ? { rejectUnauthorized: true } : undefined,
  });
}

export async function closeDatabasePool(pool: DatabasePool): Promise<void> {
  await pool.end();
}
