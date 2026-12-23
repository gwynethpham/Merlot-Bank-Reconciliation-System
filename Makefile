.PHONY: build typecheck lint test test-unit test-integration migrate seed compose-up compose-down infra-up infra-down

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

migrate:
	pnpm migrate

seed:
	pnpm seed

compose-up:
	docker compose up --build -d --wait

compose-down:
	docker compose down -v

infra-up:
	terraform -chdir=infra/terraform/envs/local init && terraform -chdir=infra/terraform/envs/local apply -auto-approve

infra-down:
	terraform -chdir=infra/terraform/envs/local destroy -auto-approve
