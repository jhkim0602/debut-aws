import type { Config } from 'jest';

/**
 * Jest configuration for integration tests.
 * Separate from unit test config to allow independent execution.
 *
 * Usage:
 *   DATABASE_URL=postgresql://... pnpm jest --config test/integration/jest.integration.config.ts
 *   or: pnpm run test:integration
 */
const config: Config = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '../..',
  testRegex: '.*\\.integration-spec\\.ts$',
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  testEnvironment: 'node',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@aws-debut/data-contracts$': '<rootDir>/../data-contracts/src/index.ts',
    '(.*)\\.js$': '$1',
  },
  // Integration tests need more time for DB operations
  testTimeout: 30_000,
  // Run serially to avoid DB contention
  maxWorkers: 1,
  // Setup and teardown
  globalSetup: undefined,
  globalTeardown: undefined,
};

export default config;
