.PHONY: build typecheck lint test test-unit test-integration test-testcontainers migrate seed demo compose-up compose-down infra-up infra-down

build:
	pnpm build

typecheck:
	pnpm typecheck

lint:
	pnpm lint

test:
	pnpm test

test-unit:
	pnpm test:unit

test-integration:
	pnpm test:integration

test-testcontainers:
	pnpm test:testcontainers

migrate:
	pnpm migrate

seed:
	pnpm seed

demo:
	./scripts/demo.sh

compose-up:
	docker compose up --build -d --wait

compose-down:
	docker compose down -v

infra-up:
	terraform -chdir=infra/terraform/envs/local init && terraform -chdir=infra/terraform/envs/local apply -auto-approve

infra-down:
	terraform -chdir=infra/terraform/envs/local destroy -auto-approve
