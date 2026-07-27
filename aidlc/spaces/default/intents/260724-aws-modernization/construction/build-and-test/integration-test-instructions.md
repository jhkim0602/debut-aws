# Integration Test Instructions

Integration tests validate behavior across package boundaries and against real infrastructure (PostgreSQL, Redis, SQS). These tests require Docker Compose or live AWS services. They complement the 59 skipped unit-test stubs described in `unit-test-instructions.md`. The services each integration test exercises are documented in the relevant unit's `code-summary.md`.

## Docker Compose Setup for Local Integration

Start all required backing services:

```bash
cd /Users/junghwan/Desktop/aws-debut
docker compose up -d
```

Verify all services are healthy before running integration tests:

```bash
docker compose ps
```

Expected output — all services must show `healthy` or `running`:

```
NAME                    STATUS          PORTS
aws-debut-postgres-1    running (healthy)   0.0.0.0:5432->5432/tcp
aws-debut-redis-1       running (healthy)   0.0.0.0:6379->6379/tcp
aws-debut-localstack-1  running (healthy)   0.0.0.0:4566->4566/tcp
```

Run database migrations before the first integration test run:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/awsdebut \
  pnpm run migrate
```

Tear down when finished:

```bash
cd /Users/junghwan/Desktop/aws-debut
docker compose down -v   # -v removes named volumes (resets DB state)
```

## Running the 59 Skipped Integration Tests

### platform-api integration tests (52 tests)

The 52 skipped tests in `platform-api` are NestJS module integration tests in files named `*.integration-spec.ts`. They spin up the full NestJS application context with a real PostgreSQL connection.

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/awsdebut \
NODE_ENV=test \
  pnpm jest --testPathPattern="integration-spec"
```

These tests cover:
- `AuthModule` — full JWT issue/verify/revoke cycle against the `users` and `refresh_tokens` tables
- `UserProfilesModule` — CRUD operations against `user_profiles` table with JSONB validation
- `JobsModule` — job listing queries with pagination against `jobs` table
- `ApplicationsModule` — application state machine transitions persisted to `job_applications`

Expected: 52 passing when the Docker Compose database is healthy and migrated.

### data-contracts integration tests (7 tests)

The 7 skipped tests in `data-contracts` are Drizzle ORM schema integration tests. They run DDL against a test database and verify that the generated TypeScript types match the actual PostgreSQL column types.

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/data-contracts
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/awsdebut_test \
  pnpm vitest run --reporter=verbose src/schema/*.integration.test.ts
```

These tests require a separate `awsdebut_test` database to avoid polluting the development database:

```bash
docker compose exec postgres \
  psql -U postgres -c "CREATE DATABASE awsdebut_test;"
```

## Cross-Package Integration Tests

Cross-package integration tests validate the request path from the HTTP boundary through service layer to the database. These live in `platform-api/test/` and use supertest against a running NestJS server.

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/awsdebut \
REDIS_URL=redis://localhost:6379 \
JWT_SECRET=integration-test-secret-min-32-chars \
NODE_ENV=test \
  pnpm jest --testPathPattern="test/e2e"
```

Critical paths covered (derived from user stories in `code-generation-plan.md` for `platform-core` and `web-shell-core` units):

- `POST /auth/register` → user created → profile scaffold created → JWT returned
- `POST /auth/login` → credentials validated → JWT + refresh token returned
- `GET /jobs` → paginated job list with filters → correct DTO shape
- `POST /applications` → application created → status set to `applied` → SQS message enqueued
- `GET /users/me/profile` → authenticated → full profile with JSONB skills returned

## SQS and AI Worker Integration Tests

The `ai-job-worker` package processes SQS messages using LocalStack for local testing. Ensure LocalStack is running and the queue exists:

```bash
# Create the SQS queue in LocalStack
aws --endpoint-url=http://localhost:4566 sqs create-queue \
  --queue-name ai-job-queue \
  --region us-east-1

# Verify queue exists
aws --endpoint-url=http://localhost:4566 sqs list-queues --region us-east-1
```

Run ai-job-worker integration tests:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/ai-job-worker
AWS_REGION=us-east-1 \
SQS_QUEUE_URL=http://localhost:4566/000000000000/ai-job-queue \
AWS_ENDPOINT_URL=http://localhost:4566 \
AWS_ACCESS_KEY_ID=test \
AWS_SECRET_ACCESS_KEY=test \
  pnpm vitest run src/**/*.integration.test.ts
```

These tests send synthetic job-processing messages to LocalStack SQS and verify that the worker correctly dequeues, processes, and acknowledges them without calling real AI APIs (mocked via `vi.mock`).

## workspace-server WebSocket Integration Tests

The `workspace-server` package has real-time collaboration tests that require a running Redis instance for pub/sub:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/workspace-server
REDIS_URL=redis://localhost:6379 \
JWT_SECRET=integration-test-secret-min-32-chars \
  pnpm vitest run src/**/*.integration.test.ts
```

These tests validate Socket.IO room join/leave/broadcast against a live Redis adapter, exercising the Yjs CRDT synchronization path defined in the `workspace-collaboration` unit's `code-summary.md`.

## Running Against Real AWS Services

For pre-deployment validation against the shared AWS environment, replace LocalStack endpoints with real AWS endpoints. Requires credentials with the roles defined in `packages/infra/`:

```bash
# Unset LocalStack overrides
unset AWS_ENDPOINT_URL
unset AWS_ACCESS_KEY_ID
unset AWS_SECRET_ACCESS_KEY

# Set real AWS context
export AWS_REGION=us-east-1
export AWS_PROFILE=aws-debut-dev   # or use instance profile

# Run ai-job-worker against real SQS
cd /Users/junghwan/Desktop/aws-debut/packages/ai-job-worker
SQS_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/123456789012/ai-job-queue \
  pnpm vitest run src/**/*.integration.test.ts
```

Real AWS integration tests run in the isolated validation window before deployment to the shared environment. They must not run against the shared environment's production queue — use a dedicated test queue provisioned by the `delivery-platform` CDK stack.

## Integration Test Data

All integration tests use synthetic data only. Real user personal data, resumes, or interview recordings must never be introduced into test fixtures. Seed scripts are in `packages/platform-api/test/fixtures/`:

```bash
cd /Users/junghwan/Desktop/aws-debut/packages/platform-api
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/awsdebut \
  pnpm run db:seed:test
```

Seed data includes 5 synthetic user accounts, 10 synthetic job listings, and 3 synthetic applications covering all state machine transitions.
