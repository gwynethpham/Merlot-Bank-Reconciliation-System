# Execution Plan: Phase 1 — Foundation (P1-01..P1-05)

## Wave Overview

| Wave | Tasks | Parallel? | ACs Covered |
| ---- | ----- | --------- | ----------- |
| Wave 1 | T1 (P1-01 Monorepo Scaffold) | No (root foundation) | AC-1, AC-2, AC-3, AC-4 |
| Wave 2 | T2 (P1-02 `libs/contracts`), T3 (P1-03 `libs/common`) | Yes (disjoint `fileScope`) | AC-5..AC-8, AC-9..AC-12 |
| Wave 3 | T4 (P1-04 SQL Migrations & Roles), T5 (P1-05 Docker Compose & Env) | Sequential (T5 `migrate` service depends on T4 `scripts/migrate.ts`) | AC-13, AC-14, AC-15, AC-16 |

---

## Task T1 — [P1-01] Monorepo Scaffold (Wave 1)
- **Blocked By**: none
- **Priority**: 1
- **ClickUp Ticket**: `z8qgvcru12`
- **ACs Served**: AC-1, AC-2, AC-3, AC-4
- **fileScope**: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `jest.config.ts`, `Makefile`, `.env.example`, `apps/identity-service/**`, `apps/import-service/**`, `apps/processing-service/**`, `libs/contracts/package.json`, `libs/contracts/tsconfig.json`, `libs/common/package.json`, `libs/common/tsconfig.json`

### Goal
Create the pnpm workspace monorepo with NestJS 12 apps, strict TypeScript, ESLint, Prettier, Jest, and `Makefile`.

### Context
Every subsequent Phase 1–4 task builds on this workspace, compiler configuration, and test/lint tooling.

### Requirements
- Configure `pnpm-workspace.yaml` with `apps/*` and `libs/*`.
- Create root `package.json` with scripts: `build`, `typecheck`, `lint`, `format:check`, `test`, `test:unit`, `test:integration`, `start:dev`, `migrate`.
- Install NestJS 12 (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`, `@nestjs/testing`), `reflect-metadata`, `rxjs`, `typescript@~5.9.3`, `eslint`, `typescript-eslint`, `prettier`, `jest`, `ts-jest`, `tsx`, `zod`, `uuid`, `pino`, `pino-http`, `nestjs-pino`, `pg`, `@aws-sdk/client-s3`, `amqplib`, `supertest`.
- Create `tsconfig.base.json` with `"strict": true`, `"noUncheckedIndexedAccess": true`, `"noImplicitOverride": true`, `"emitDecoratorMetadata": true`, `"experimentalDecorators": true`, `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`.
- Create ESLint flat config (`eslint.config.mjs`) and `.prettierrc`.
- Create Jest ESM configuration (`jest.config.ts`) supporting unit and integration tests.
- Create empty NestJS 12 apps (`identity-service`, `import-service`, `processing-service`), each with `src/domain`, `src/application`, `src/infrastructure`, `src/interface`, `src/app.module.ts`, `src/main.ts`.
- Create `Makefile` (`infra-up`, `infra-down`, `compose-up`, `compose-down`, `migrate`, `build`, `lint`, `test`) and `.env.example`.

### Implementation Hints
- Use `"type": "module"` in root and every workspace `package.json`.
- Keep `.gitkeep` in empty hexagonal directories (`domain`, `application`, `infrastructure`, `interface`) so git tracks the layout cleanly.

### Constraints
- Do not modify `.gitignore` unless missing a §10.2 pattern (already complete).
- Do not add business logic or Docker Compose services in T1.

### Acceptance Criteria
- [ ] `pnpm install && pnpm build` exits 0 for all 3 apps and 2 libs.
- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm test` exit 0.
- [ ] Strict mode active across all tsconfigs.

### Verification Steps
- `pnpm install`
- `pnpm build && pnpm typecheck && pnpm lint && pnpm test -- --passWithNoTests`

---

## Task T2 — [P1-02] `libs/contracts` (Wave 2)
- **Blocked By**: T1
- **Priority**: 1
- **ClickUp Ticket**: `z8qgvcru13`
- **ACs Served**: AC-5, AC-6, AC-7, AC-8
- **fileScope**: `libs/contracts/**`

### Goal
Implement `@bankrec/contracts` with Zod-validated envelope, RabbitMQ topology constants, all 4 event/command payloads, deterministic UUIDv5 helpers, and API DTOs.

### Context
Shared typed contracts prevent drift between Import Service and Processing Service.

### Requirements
- `src/topology.ts`: `EXCHANGES`, `QUEUES`, `ROUTING_KEYS`, `DELIVERY_LIMIT = 3`, `QUEUE_TYPE = 'quorum'`.
- `src/envelope.ts`: `EnvelopeSchema`, `createEnvelopeSchema(payloadSchema)`, `MessageEnvelope<T>`.
- `src/events/`: `process-requested.event.ts`, `process-progressed.event.ts`, `process-completed.event.ts`, `process-failed.event.ts`, `index.ts`.
- `src/ids.ts`: `BANKREC_UUID_NAMESPACE`, `commandMessageId(jobId, type, attempt)`, `resumeMessageId(jobId, attempt, lastSheetNo, lastRowNo)` using `uuid` v5 with input validation.
- `src/dto/`: `job-status.dto.ts`, `duplicate-warning.dto.ts`, `error-row.dto.ts`, `index.ts`.
- `src/index.ts`: barrel exports.

### Implementation Hints
- Match `docs/instruction.md` §4, §5.1 rules 2 & 8, §3.3, and §7 field names exactly.

### Constraints
- Do not implement AMQP transport or NestJS modules inside `libs/contracts` (pure TypeScript + `zod` + `uuid`).

### Acceptance Criteria
- [ ] All 4 routing keys, topology constants, envelope, and DTOs compile and export cleanly.
- [ ] `commandMessageId` and `resumeMessageId` produce deterministic RFC 4122 UUIDv5 strings.

### Verification Steps
- `pnpm --filter @bankrec/contracts build && pnpm typecheck && pnpm lint`

---

## Task T3 — [P1-03] `libs/common` (Wave 2)
- **Blocked By**: T1
- **Priority**: 1
- **ClickUp Ticket**: `z8qgvcru14`
- **ACs Served**: AC-9, AC-10, AC-11, AC-12
- **fileScope**: `libs/common/**`, `apps/identity-service/src/app.module.ts`, `apps/import-service/src/app.module.ts`, `apps/processing-service/src/app.module.ts`, `apps/identity-service/src/main.ts`, `apps/import-service/src/main.ts`, `apps/processing-service/src/main.ts`

### Goal
Implement `@bankrec/common` (Zod config, Pino logging with correlationId & redaction, HealthModule, RFC 9457 ProblemDetails filter) and wire them into the 3 NestJS apps.

### Context
All three services share uniform env validation, structured JSON logging, health probes, and RFC 9457 error formatting.

### Requirements
- `src/config/`: `parseConfig(schema, env)`, `ConfigValidationError`, `EnvConfigModule.forRoot(schema)`.
- `src/logging/`: `correlationStorage` (`AsyncLocalStorage`), `runWithCorrelationId`, `getCorrelationId`, `DEFAULT_REDACT_PATHS` (secrets, auth headers, passwords, `rawData`, `raw_data`, `content`, `row`), `createPinoLogger`, `AppLoggerService`, `LoggingModule`, `CorrelationIdMiddleware`.
- `src/health/`: `HealthIndicator` interface, `HealthService`, `HealthController` (`GET /health/live`, `GET /health/ready`), `HealthModule.forRoot(...)`, plus built-in indicator factories (`createPostgresHealthIndicator`, `createRabbitMqHealthIndicator`, `createS3HealthIndicator`).
- `src/http/problem.filter.ts`: `ProblemDetailsExceptionFilter` returning `Content-Type: application/problem+json` and RFC 9457 body for `HttpException` and non-leaking 500 for unknown errors.
- Wire `LoggingModule`, `HealthModule`, and `ProblemDetailsExceptionFilter` into all 3 app skeletons.

### Implementation Hints
- Use `pino` destination stream injection so unit tests can capture JSON output synchronously without mocking pino internals.
- Redact both top-level and nested (`*.<field>`) sensitive keys.

### Constraints
- Do not implement JWT auth guards (P3-02).
- Never log row content or secrets.

### Acceptance Criteria
- [ ] Invalid env fails fast with clear `ConfigValidationError`.
- [ ] Logs emit JSON with `correlationId` and redacted sensitive/row fields.
- [ ] `/health/live` returns 200; `/health/ready` returns 200 when healthy and 503 when an indicator fails.
- [ ] Exceptions return `application/problem+json` conforming to RFC 9457.

### Verification Steps
- `pnpm --filter @bankrec/common build && pnpm build && pnpm typecheck && pnpm lint`

---

## Task T4 — [P1-04] SQL Migrations & Per-Schema Roles (Wave 3)
- **Blocked By**: T1, T3
- **Priority**: 1
- **ClickUp Ticket**: `z8qgvcru15`
- **ACs Served**: AC-13, AC-14
- **fileScope**: `apps/identity-service/migrations/**`, `apps/import-service/migrations/**`, `apps/processing-service/migrations/**`, `scripts/migrate.ts`, `scripts/tsconfig.json`

### Goal
Author per-service SQL migrations for `identity`, `import`, and `ledger` schemas with least-privilege DB roles and an idempotent TypeScript migration runner.

### Context
Services share one PostgreSQL 18 instance locally while strict schema ownership is enforced at the database privilege level.

### Requirements
- `apps/identity-service/migrations/001_init_identity.sql`: `CREATE SCHEMA IF NOT EXISTS identity`, `identity.oauth_clients`.
- `apps/import-service/migrations/001_init_import.sql`: `CREATE SCHEMA IF NOT EXISTS import`, `import.jobs`, `import.outbox`, `import.inbox` + indexes + `UNIQUE (uploaded_by, idempotency_key)` matching §6 verbatim.
- `apps/processing-service/migrations/001_init_ledger.sql`: `CREATE SCHEMA IF NOT EXISTS ledger`, `ledger.processing_jobs`, `ledger.transactions` (with `UNIQUE (job_id, sheet_no, row_no)` and `CHECK ((type = 'DEPOSIT' AND amount > 0) OR (type = 'WITHDRAW' AND amount < 0))`), `ledger.row_errors`, and explicit `ledger.outbox` (no `LIKE import.outbox`) + indexes matching §6 verbatim.
- `scripts/migrate.ts`: idempotent runner using `pg`:
  - Creates `public.schema_migrations` tracking table.
  - Discovers and runs per-service `*.sql` migrations in deterministic order inside transactions.
  - Ensures roles `identity_svc`, `import_svc`, `ledger_svc` exist (passwords from env vars `IDENTITY_DB_PASSWORD`, `IMPORT_DB_PASSWORD`, `LEDGER_DB_PASSWORD`), revokes `PUBLIC` access on service schemas, and grants each role `USAGE`, `SELECT/INSERT/UPDATE/DELETE` on tables, `USAGE/SELECT` on sequences, and `ALTER DEFAULT PRIVILEGES` exclusively on its own schema.

### Implementation Hints
- Quote password literals safely using PostgreSQL `format('%L', ...)` via `DO $$ ... $$` or parameterized helper — never raw string interpolation of passwords in SQL!
- Avoid `CREATE ROLE` errors on re-run by checking `pg_roles` and updating password idempotently.

### Constraints
- Do not seed demo OAuth clients (P3-01).
- Never use `LIKE import.outbox` in `ledger` migrations.

### Acceptance Criteria
- [ ] Migrations run cleanly on empty Postgres 18 and create every §6 table, constraint, and index.
- [ ] Re-running migrations applies 0 new files.
- [ ] Role isolation enforces cross-schema `permission denied`.

### Verification Steps
- `pnpm typecheck && pnpm lint` (and full live Postgres 18 verification once T5 starts Docker stack).

---

## Task T5 — [P1-05] Docker Compose & Backing Services Config (Wave 3)
- **Blocked By**: T4
- **Priority**: 1
- **ClickUp Ticket**: `z8qgvcru16`
- **ACs Served**: AC-15, AC-16
- **fileScope**: `docker-compose.yml`, `docker/rabbitmq/rabbitmq.conf`, `docker/migrate/Dockerfile`, `.env.example`, `Makefile`

### Goal
Deliver one-command local backing services (`postgres:18`, `rabbitmq:4.2-management`, `chrislusf/seaweedfs`) and one-shot `migrate` service with healthchecks and localhost-only port bindings.

### Context
Reviewers and developers need one command (`docker compose up -d --wait`) to boot healthy infrastructure with migrated schemas matching the Terraform local path.

### Requirements
- `docker/rabbitmq/rabbitmq.conf`: `consumer_timeout = 3600000` (60 min, above default 30 min).
- `docker/migrate/Dockerfile`: multi-stage/minimal `node:24-alpine` image installing runner deps and executing `scripts/migrate.ts` against `postgres`.
- `docker-compose.yml`:
  - `postgres` (`postgres:18`), volume at `/var/lib/postgresql`, port `127.0.0.1:${POSTGRES_PORT:-5432}:5432`, `pg_isready` healthcheck.
  - `rabbitmq` (`rabbitmq:4.2-management`), mounted `rabbitmq.conf`, ports `127.0.0.1:${RABBITMQ_PORT:-5672}:5672` and `127.0.0.1:${RABBITMQ_MGMT_PORT:-15672}:15672`, `rabbitmq-diagnostics -q ping` healthcheck.
  - `seaweedfs` (`chrislusf/seaweedfs`), command `server -s3 -dir=/data -s3.port=8333`, port `127.0.0.1:${S3_PORT:-8333}:8333`, healthcheck verifying S3 port readiness.
  - `migrate` one-shot container (`restart: "no"`), `depends_on: postgres: condition: service_healthy`.
- `.env.example`: complete non-secret local defaults for Postgres, per-service DB passwords, RabbitMQ, SeaweedFS S3, and service ports.

### Implementation Hints
- Check what utilities exist inside `chrislusf/seaweedfs` (`wget` vs `nc` vs `weed`) so its healthcheck actually turns `healthy` reliably.

### Constraints
- Do not add app containers (`identity-service`, `import-service`, `processing-service`) yet (P3-09).
- Never bind ports to `0.0.0.0`; always bind to `127.0.0.1`.
- Never commit `.env`.

### Acceptance Criteria
- [ ] `docker compose up -d --wait` exits `0` with `postgres`, `rabbitmq`, `seaweedfs` healthy and `migrate` exited `0`.
- [ ] All published ports bind strictly to `127.0.0.1` and match §10.3.

### Verification Steps
- `cp .env.example .env && docker compose up --build -d --wait && docker compose ps`

---

## Task Readiness Lint Report

| Task | Status | Notes |
| ---- | ------ | ----- |
| T1 (P1-01) | PASS | All required sections, explicit `fileScope`, runnable verification |
| T2 (P1-02) | PASS | Disjoint `fileScope` (`libs/contracts/**`), traces AC-5..AC-8 |
| T3 (P1-03) | PASS | Disjoint `fileScope` from T2, traces AC-9..AC-12 |
| T4 (P1-04) | PASS | Explicit `blockedBy: T1, T3`, traces AC-13..AC-14 |
| T5 (P1-05) | PASS | Explicit `blockedBy: T4`, traces AC-15..AC-16 |

**AC Traceability**: 16/16 ACs (`AC-1`..`AC-16`) traced to tasks T1–T5.
**Decision**: PASS — proceeding directly to Stage 3 (Build) in `auto` mode.
