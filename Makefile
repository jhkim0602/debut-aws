.PHONY: install dev test test-integration build lint typecheck db-migrate \
       docker-up docker-down docker-infra docker-clean \
       py-test clean

# Install dependencies
install:
	@cd packages && pnpm install

# Development - run API and web in parallel
dev:
	@cd packages && pnpm run dev:api & pnpm run dev:web

# Run all unit tests
test:
	@cd packages && pnpm -r test

# Run integration tests (requires database)
test-integration:
	@cd packages && pnpm --filter @aws-debut/platform-api test:e2e

# Build all packages
build:
	@cd packages && pnpm -r build

# Lint all packages
lint:
	@cd packages && pnpm -r lint

# Typecheck (skip infra which needs CDK context)
typecheck:
	@cd packages && pnpm -r --filter '!@aws-debut/infra' exec tsc --noEmit

# Run database migrations
db-migrate:
	@cd packages && pnpm --filter @aws-debut/data-contracts migrate

# Start all Docker services (including app services with hot-reload via override)
docker-up:
	docker compose up -d

# Start only infrastructure services (postgres, redis, localstack, otel)
docker-infra:
	docker compose up -d postgres redis localstack otel-collector

# Stop all Docker services
docker-down:
	docker compose down

# Stop and remove volumes
docker-clean:
	docker compose down -v

# Python packages - test
py-test:
	cd packages/ai-job-worker && pip install -e ".[dev]" && python -m pytest
	cd packages/crawler-task && pip install -e ".[dev]" && python -m pytest
	cd packages/interview-runtime && pip install -e ".[dev]" && python -m pytest

# Clean build artifacts
clean:
	@cd packages && pnpm -r exec rm -rf dist .next coverage
