# Unit Test Instructions

These instructions cover the unit test suite for all 8 packages in the pnpm workspace. All tests listed here run without any external services (no database, no AWS, no Redis). The test strategy is Comprehensive: 80% line coverage floor per package, with BDD/ATDD for critical user behavior and unit+contract tests for domain logic boundaries — consistent with `code-generation-plan.md` entries for each unit.

## Per-Package Test Commands

Run all unit tests across the entire workspace:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm -r run test
```

Run a single package by name:

```bash
pnpm --filter platform-api run test
pnpm --filter data-contracts run test
pnpm --filter content-ingestion run test
pnpm --filter features run test
pnpm --filter web-shell run test
pnpm --filter workspace-server run test
pnpm --filter infra run test
pnpm --filter ai-job-worker run test
```

### Package test runners and baseline counts (2026-07-28)

| Package | Runner | Passing | Skipped | Notes |
|---------|--------|---------|---------|-------|
| `platform-api` | Jest 29 | 761 | 52 | 52 skipped = integration/DB tests |
| `data-contracts` | Vitest | 34 | 7 | 7 skipped = real DB required |
| `content-ingestion` | Vitest | 239 | 0 | |
| `features` | Vitest | 146 | 0 | |
| `web-shell` | Vitest | 204 | 0 | `--passWithNoTests` enabled |
| `workspace-server` | Vitest | 201 | 0 | |
| `infra` | Vitest | 155 | 0 | CDK snapshot tests |
| `ai-job-worker` | Vitest | 245 | 0 | |

Total passing: ~1,985 assertions. Total skipped: 59 (all integration, see `integration-test-instructions.md`).

## Coverage Requirements

The team Testing Posture mandates a minimum 80% line coverage floor per workload. A high aggregate score cannot hide an undertested package.

Generate coverage for all packages:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages
pnpm -r run test --coverage
```

Generate coverage for a single package (vitest):

```bash
pnpm --filter content-ingestion run test --coverage
pnpm --filter ai-job-worker run test --coverage
```

Generate coverage for platform-api (Jest):

```bash
pnpm --filter platform-api run test -- --coverage
```

Coverage thresholds are configured in each package's `vitest.config.ts` or `jest.config.ts`. The CI gate rejects any package whose `lines` coverage falls below 80%. Changed-code coverage must not regress — a PR that introduces new uncovered lines in an otherwise-covered module will fail the coverage gate even if the package-wide percentage stays above 80%.

Coverage reports are written to each package's `coverage/` directory:

```
packages/platform-api/coverage/lcov-report/index.html
packages/content-ingestion/coverage/lcov-report/index.html
# etc.
```

## Running Specific Test Files

### Vitest (all packages except platform-api)

Run a single test file:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/content-ingestion
pnpm vitest run src/parsers/resume-parser.test.ts
```

Run tests matching a name pattern:

```bash
pnpm vitest run --reporter=verbose -t "should parse PDF"
```

### Jest (platform-api)

Run a single test file:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
pnpm jest src/auth/auth.service.spec.ts
```

Run tests matching a describe block or test name:

```bash
pnpm jest --testNamePattern="AuthService"
pnpm jest --testNamePattern="should return 401"
```

Run all tests in a directory:

```bash
pnpm jest src/jobs/
```

## Watch Mode for Development

### Vitest watch (default)

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/ai-job-worker
pnpm vitest
```

Vitest starts in watch mode by default in a TTY. It re-runs only affected tests on file save. Press `h` for the interactive help menu, `a` to run all tests, `f` to run only failing tests.

### Vitest UI (browser-based)

```bash
pnpm --filter content-ingestion exec vitest --ui
```

Opens a browser UI at `http://localhost:51204` showing test tree, coverage, and module graph.

### Jest watch

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
pnpm jest --watch
```

In watch mode, press `p` to filter by filename pattern, `t` to filter by test name, `u` to update snapshots.

## Test Environment Variables

Unit tests mock all external services. The following environment variables control mock behavior:

```bash
# platform-api Jest — unit test mode (no real DB)
NODE_ENV=test
DATABASE_URL=postgresql://test:test@localhost:5432/test_db   # Not used in unit tests (mocked)
JWT_SECRET=test-secret-at-least-32-chars-for-unit-tests

# vitest packages — no env vars required for unit tests
# Vitest automatically loads .env.test if present
```

For packages with a `.env.test.example`, copy it before running:

```bash
cp packages/platform-api/.env.test.example packages/platform-api/.env.test
```

## Skipped Tests Rationale

59 tests are currently skipped. All are integration tests that require a real database or external service. They are not unit test failures.

**platform-api (52 skipped)**: These are `@nestjs/testing` module integration tests in files named `*.integration-spec.ts`. They require a live PostgreSQL connection and run in the Docker Compose integration environment. Commands to run them are in `integration-test-instructions.md`.

**data-contracts (7 skipped)**: Drizzle ORM migration tests that execute `CREATE TABLE` and verify schema round-trips against a real PostgreSQL instance. These are skipped with `it.skip` when `DATABASE_URL` points to a non-existent host. Commands to run them are in `integration-test-instructions.md`.

No unit test is skipped due to incomplete implementation. The `code-summary.md` for each unit confirms all public interfaces have corresponding unit test coverage.

## Test Tagging and Selective Runs

Unit tests in vitest packages are tagged with comments for selective filtering:

```bash
# Run only auth-related unit tests across all vitest packages
pnpm -r run test -- --reporter=verbose -t "auth"

# Run only schema validation tests in data-contracts
pnpm --filter data-contracts run test -- -t "schema"
```

For platform-api (Jest), use `--testPathPattern` to restrict to a domain:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
pnpm jest --testPathPattern="src/auth"
pnpm jest --testPathPattern="src/jobs"
pnpm jest --testPathPattern="src/users"
```
