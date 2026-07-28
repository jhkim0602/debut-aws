import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { AppModule } from '../../src/app.module';

/**
 * Integration test setup/teardown for platform-api.
 *
 * Provides:
 * - A running NestJS application instance connected to a real PostgreSQL database
 * - Database cleanup between test suites
 * - Shared configuration for all integration tests
 *
 * Requirements:
 * - Docker Compose services must be running (postgres, redis)
 * - DATABASE_URL must point to the test database
 * - Run `pnpm --filter @aws-debut/data-contracts migrate` before first run
 */

let app: INestApplication;
let moduleFixture: TestingModule;

/** Tables to truncate between test suites (order matters for FK constraints). */
const TRUNCATE_TABLES = [
  'job_applications',
  'jobs',
  'user_profiles',
  'refresh_tokens',
  'users',
];

/**
 * Create and start a NestJS application for integration testing.
 * Call in beforeAll() of each integration test suite.
 */
export async function setupIntegrationApp(): Promise<INestApplication> {
  moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  app = moduleFixture.createNestApplication();
  await app.init();
  return app;
}

/**
 * Clean up the application after all tests complete.
 * Call in afterAll() of each integration test suite.
 */
export async function teardownIntegrationApp(): Promise<void> {
  if (app) {
    await app.close();
  }
}

/**
 * Truncate all tables to reset state between test suites.
 * Uses TRUNCATE CASCADE to handle foreign key constraints.
 *
 * Call in beforeEach() or between describe blocks as needed.
 */
export async function resetDatabase(): Promise<void> {
  const { Pool } = await import('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
  });

  try {
    const tableList = TRUNCATE_TABLES.join(', ');
    await pool.query(`TRUNCATE TABLE ${tableList} CASCADE`);
  } finally {
    await pool.end();
  }
}

/**
 * Seed the test database with synthetic data for integration tests.
 * Uses deterministic IDs for predictable assertions.
 */
export async function seedTestData(): Promise<{
  userId: string;
  jobId: string;
  applicationId: string;
}> {
  const { Pool } = await import('pg');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
  });

  try {
    // Synthetic user
    const userResult = await pool.query(
      `INSERT INTO users (id, email, password_hash, created_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [
        '00000000-0000-0000-0000-000000000001',
        'integration@test.synthetic.local',
        '$2b$12$syntheticHashForTestingOnly.000000000000000000000000',
      ]
    );

    const userId = userResult.rows[0]?.id ?? '00000000-0000-0000-0000-000000000001';

    // Synthetic job listing
    const jobResult = await pool.query(
      `INSERT INTO jobs (id, title, company, description, status, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [
        '00000000-0000-0000-0000-000000000010',
        'Integration Test Position',
        'Synthetic Corp',
        'A synthetic job listing for integration testing.',
        'active',
      ]
    );

    const jobId = jobResult.rows[0]?.id ?? '00000000-0000-0000-0000-000000000010';

    // Synthetic application
    const appResult = await pool.query(
      `INSERT INTO job_applications (id, user_id, job_id, status, created_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [
        '00000000-0000-0000-0000-000000000100',
        userId,
        jobId,
        'applied',
      ]
    );

    const applicationId = appResult.rows[0]?.id ?? '00000000-0000-0000-0000-000000000100';

    return { userId, jobId, applicationId };
  } finally {
    await pool.end();
  }
}

/**
 * Get the application instance (must call setupIntegrationApp first).
 */
export function getApp(): INestApplication {
  if (!app) {
    throw new Error('Integration app not initialized. Call setupIntegrationApp() first.');
  }
  return app;
}

/**
 * Get the testing module (must call setupIntegrationApp first).
 */
export function getModule(): TestingModule {
  if (!moduleFixture) {
    throw new Error('Integration module not initialized. Call setupIntegrationApp() first.');
  }
  return moduleFixture;
}
