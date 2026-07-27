.PHONY: dev test build lint db-migrate docker-up docker-down

dev:
	@cd packages && pnpm install && pnpm run dev:api & pnpm run dev:web

test:
	@cd packages && pnpm -r test

build:
	@cd packages && pnpm -r build

lint:
	@cd packages && pnpm -r lint

db-migrate:
	@cd packages && pnpm --filter @aws-debut/data-contracts migrate

docker-up:
	docker compose up -d

docker-down:
	docker compose down
