---
feature: "p1-foundation"
title: "Phase 1 — Foundation (P1-01..P1-05)"
status: "approved"
created_at: "2026-12-22"
source_type: "clickup"
source_id: "1100320000234976"
source_url: "https://app.clickup.com/1100320000031059/v/l/li/1100320000234976"
security_signals: ["auth", "pii"]
change_type: "feature"
---

# Specification: Phase 1 — Foundation (P1-01..P1-05)

## 1. Problem & Goal

- **Problem**: The repository currently contains only `docs/instruction.md` and `.gitignore`. There is no monorepo structure, shared message/DTO contracts, cross-cutting service utilities (config, logging, health, RFC 9457 errors), database schemas/roles, or local backing infrastructure.
- **Goal**: Deliver the complete Phase 1 Foundation (`P1-01` through `P1-05`) so that `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `docker compose up -d --wait` bring up healthy PostgreSQL 18, RabbitMQ 4.2, and SeaweedFS backing services with migrated, role-isolated `identity`, `import`, and `ledger` schemas, ready for Phase 2 and Phase 3 service implementation.
- **Target Users / Callers**: Backend engineers implementing Phase 2–4 services, local reviewers running `docker compose up`, and CI pipelines.

## 2. Scope & Non-Goals

### In Scope
- **P1-01 (`z8qgvcru12`)**: pnpm workspace monorepo (`apps/*`, `libs/*`), NestJS 12 (latest stable major), strict TypeScript (`tsconfig.base.json`), ESLint + Prettier, Jest + `ts-jest`, empty NestJS apps (`identity-service`, `import-service`, `processing-service`) with hexagonal folder layout (`domain`, `application`, `infrastructure`, `interface`), `.env.example`, `Makefile`, verified `.gitignore`.
- **P1-02 (`z8qgvcru13`)**: `@bankrec/contracts` (`libs/contracts`) containing Zod-validated message envelope, RabbitMQ topology constants (exchanges, quorum queues, DLQ, routing keys, `x-delivery-limit`), event/command payload schemas, deterministic UUIDv5 ID helpers (`commandMessageId`, `resumeMessageId`), and API response DTO schemas/types.
- **P1-03 (`z8qgvcru14`)**: `@bankrec/common` (`libs/common`) containing Zod env config validation helper/module, Pino JSON logger with `correlationId` AsyncLocalStorage context and secret/row-content redaction, Health module (`GET /health/live`, `GET /health/ready` + pluggable Postgres/RabbitMQ/S3 indicators), and global RFC 9457 `application/problem+json` exception filter.
- **P1-04 (`z8qgvcru15`)**: Plain SQL migrations per service (`apps/identity-service/migrations`, `apps/import-service/migrations`, `apps/processing-service/migrations`) creating `identity`, `import`, and `ledger` schemas, all §6 tables/constraints/indexes (with explicit `ledger.outbox`), least-privilege DB roles (`identity_svc`, `import_svc`, `ledger_svc`), and idempotent migration runner (`scripts/migrate.ts` + `make migrate`).
- **P1-05 (`z8qgvcru16`)**: `docker-compose.yml` (PostgreSQL 18, RabbitMQ 4.2 management, SeaweedFS S3, one-shot `migrate` service with healthchecks and `127.0.0.1` port bindings), `docker/rabbitmq/rabbitmq.conf` (raised `consumer_timeout`), `docker/migrate/Dockerfile`, and complete `.env.example`.

### Out of Scope (Non-Goals)
- Domain business logic for CSV/XLSX parsing, row validation, RabbitMQ transport/outbox relay, and upload endpoints (Phase 2 / Phase 3).
- Auth guard / JWT verification and OAuth client seeding (P3-01, P3-02).
- Application service containers in `docker-compose.yml` (P3-09).
- Terraform modules and CI/CD workflows (T2 / T3).

### Scope → AC Traceability
| In Scope Item | Covered by ACs |
| ------------- | -------------- |
| P1-01 Monorepo scaffold, TS strict, lint, Jest, `.gitignore`, `Makefile` | AC-1, AC-2, AC-3, AC-4 |
| P1-02 `libs/contracts` envelope, topology, events, uuidv5 IDs, DTOs | AC-5, AC-6, AC-7, AC-8 |
| P1-03 `libs/common` config, pino logging, health endpoints, problem+json filter | AC-9, AC-10, AC-11, AC-12 |
| P1-04 SQL migrations, §6 tables/constraints, per-schema DB roles, `scripts/migrate.ts` | AC-13, AC-14 |
| P1-05 `docker-compose.yml`, RabbitMQ config, SeaweedFS, `migrate` service, `.env.example` | AC-15, AC-16 |

## 3. Codebase Anchor & Contracts

### Affected Modules / Files
- Root: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `jest.config.ts`, `Makefile`, `.env.example`, `docker-compose.yml`, `.gitignore` (verified unchanged/complete).
- `libs/contracts/`: `package.json`, `tsconfig.json`, `src/envelope.ts`, `src/topology.ts`, `src/ids.ts`, `src/events/*.ts`, `src/dto/*.ts`, `src/index.ts`.
- `libs/common/`: `package.json`, `tsconfig.json`, `src/config/*`, `src/logging/*`, `src/health/*`, `src/http/problem.filter.ts`, `src/index.ts`.
- `apps/identity-service/`: NestJS app skeleton (`src/{domain,application,infrastructure,interface}`, `src/app.module.ts`, `src/main.ts`), `migrations/*.sql`.
- `apps/import-service/`: NestJS app skeleton (`src/{domain,application,infrastructure,interface}`, `src/app.module.ts`, `src/main.ts`), `migrations/*.sql`.
- `apps/processing-service/`: NestJS app skeleton (`src/{domain,application,infrastructure,interface}`, `src/app.module.ts`, `src/main.ts`), `migrations/*.sql`.
- `scripts/migrate.ts`, `docker/rabbitmq/rabbitmq.conf`, `docker/migrate/Dockerfile`.

### Data / API / UI Contracts
- **Message Envelope (`libs/contracts`)**:
  ```ts
  {
    messageId: string;      // UUID
    type: RoutingKey;       // 'import.process.requested' | 'import.process.progressed' | 'import.process.completed' | 'import.process.failed'
    version: 1;             // positive integer, default 1
    correlationId: string;  // UUID (jobId)
    causationId: string | null; // UUID or null for root command
    seq: number;            // non-negative integer
    occurredAt: string;     // ISO-8601 UTC datetime string
    payload: T;
  }
  ```
- **Deterministic IDs (`libs/contracts`)**:
  - `commandMessageId(jobId: string, type: string, attempt: number): string` → `uuidv5(`${jobId}:${type}:${attempt}`, BANKREC_UUID_NAMESPACE)`
  - `resumeMessageId(jobId: string, attempt: number, lastSheetNo: number, lastRowNo: number): string` → `uuidv5(`${jobId}:resume:${attempt}:${lastSheetNo}:${lastRowNo}`, BANKREC_UUID_NAMESPACE)`
- **Health API (`libs/common`)**:
  - `GET /health/live` → `200 OK` `{ "status": "ok" }`
  - `GET /health/ready` → `200 OK` `{ "status": "ok", "checks": { ... } }` when all indicators pass; `503 Service Unavailable` `{ "status": "error", "checks": { "<name>": { "status": "down", "message": "..." } } }` when any indicator fails.
- **RFC 9457 Error Format (`libs/common`)**:
  - Header: `Content-Type: application/problem+json`
  - Body: `{ "type": string, "title": string, "status": number, "detail": string, "instance": string, "correlationId"?: string, "errors"?: unknown }`
- **Database Schemas & Roles (`P1-04`)**:
  - Schemas: `identity`, `import`, `ledger`, plus migration tracking table `public.schema_migrations`.
  - Roles: `identity_svc` (schema `identity` only), `import_svc` (schema `import` only), `ledger_svc` (schema `ledger` only). `PUBLIC` revoked from `identity`, `import`, `ledger`.
  - Tables:
    - `identity.oauth_clients (client_id text PRIMARY KEY, client_secret_hash text NOT NULL, scopes text[] NOT NULL, active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`
    - `import.jobs`, `import.outbox`, `import.inbox` matching `docs/instruction.md` §6 exactly.
    - `ledger.processing_jobs`, `ledger.transactions`, `ledger.row_errors`, `ledger.outbox` matching `docs/instruction.md` §6 exactly (including `CHECK ((type = 'DEPOSIT' AND amount > 0) OR (type = 'WITHDRAW' AND amount < 0))`, `UNIQUE (job_id, sheet_no, row_no)`, explicit `ledger.outbox`).
- **Docker Compose Ports & Images (`P1-05`)**:
  - `postgres:18` → `127.0.0.1:${POSTGRES_PORT:-5432}:5432`, volume at `/var/lib/postgresql`
  - `rabbitmq:4.2-management` → `127.0.0.1:${RABBITMQ_PORT:-5672}:5672`, `127.0.0.1:${RABBITMQ_MGMT_PORT:-15672}:15672`, `consumer_timeout = 3600000`
  - `chrislusf/seaweedfs` (`server -s3 -dir=/data`) → `127.0.0.1:${S3_PORT:-8333}:8333`
  - `migrate` one-shot container running `scripts/migrate.ts` after `postgres` is healthy.

## 4. Acceptance Criteria

### AC-1: Monorepo Build & NestJS Hexagonal Scaffold
- **Given**: A clean checkout of the repository on `feat/p1-foundation`.
- **When**: Running `pnpm install && pnpm build`.
- **Then**: Exit code is `0`; `dist/` outputs are produced for `libs/contracts`, `libs/common`, `apps/identity-service`, `apps/import-service`, and `apps/processing-service`; `@nestjs/core` major version is `12`; each app has `src/domain`, `src/application`, `src/infrastructure`, and `src/interface` directories.

### AC-2: Root Typecheck, Lint, and Test Scripts
- **Given**: Dependencies installed via `pnpm install`.
- **When**: Running `pnpm typecheck`, `pnpm lint`, and `pnpm test` from the repository root.
- **Then**: All three commands exit with code `0` and zero lint/type errors.

### AC-3: TypeScript Strict Mode Everywhere
- **Given**: `tsconfig.base.json` and per-workspace `tsconfig.json` files across all apps and libs.
- **When**: Inspecting resolved TypeScript compiler options (`tsc --showConfig`).
- **Then**: `"strict": true` is active in `tsconfig.base.json` and in every app and lib workspace config without disabling strict flags.

### AC-4: `.gitignore` Secret, State, and Tfvars Protection
- **Given**: The repository `.gitignore`.
- **When**: Checking `git check-ignore` against `.env`, `infra/terraform/envs/local/terraform.tfvars`, `infra/terraform/envs/local/terraform.tfstate`, and `infra/terraform/.terraform/x`, and checking `.env.example` and `foo.tfvars.example`.
- **Then**: `.env`, `terraform.tfvars`, `terraform.tfstate`, and `.terraform/x` are ignored (exit `0`), while `.env.example` and `foo.tfvars.example` are NOT ignored (exit `1`).

### AC-5: Message Envelope Schema Validation
- **Given**: `EnvelopeSchema` / `createEnvelopeSchema` from `@bankrec/contracts`.
- **When**: Parsing a valid envelope vs envelopes missing `messageId`, missing `correlationId`, or having invalid `seq` (`-1`) or `occurredAt`.
- **Then**: Valid envelopes parse cleanly with typed fields; missing/invalid `messageId`, `correlationId`, `seq`, or `occurredAt` fail validation with explicit Zod issue paths.

### AC-6: RabbitMQ Topology Constants & All 4 Event Schemas
- **Given**: `EXCHANGES`, `QUEUES`, `ROUTING_KEYS`, `DELIVERY_LIMIT`, and event payload schemas from `@bankrec/contracts`.
- **When**: Inspecting topology constants and validating valid + malformed payloads for `import.process.requested`, `import.process.progressed`, `import.process.completed`, and `import.process.failed`.
- **Then**: Exchanges (`import.commands`, `import.events`, `import.dlx`), queues (`import.commands.q`, `import.events.import-service.q`, `import.commands.dlq`), `DELIVERY_LIMIT === 3`, and all 4 routing keys match §4 verbatim; valid payloads pass and invalid payloads are rejected.

### AC-7: Deterministic UUIDv5 Command & Resume Message IDs
- **Given**: `commandMessageId(jobId, type, attempt)` and `resumeMessageId(jobId, attempt, lastSheetNo, lastRowNo)` from `@bankrec/contracts`.
- **When**: Invoking them with identical arguments twice, then varying `attempt`, `lastSheetNo`, or `lastRowNo`.
- **Then**: Both return RFC 4122 version-5 UUIDs (`xxxxxxxx-xxxx-5xxx-[89ab]xxx-xxxxxxxxxxxx`); identical inputs always produce identical UUIDs; changing `attempt`, `lastSheetNo`, or `lastRowNo` produces a distinct UUID; invalid inputs (empty `jobId`, non-positive `attempt`, negative sheet/row) throw an error.

### AC-8: API Response DTO Schemas
- **Given**: DTO schemas (`JobStatusDtoSchema`, `DuplicateWarningDtoSchema`, `ErrorRowDtoSchema`, `PagedErrorRowsDtoSchema`) from `@bankrec/contracts`.
- **When**: Parsing valid responses matching §3.3 and §7 and invalid status values or missing required fields.
- **Then**: Valid DTOs parse cleanly; unknown job statuses or missing required fields are rejected.

### AC-9: Zod Config Fail-Fast Validation
- **Given**: `parseConfig(schema, env)` and `EnvConfigModule` from `@bankrec/common`.
- **When**: Loading valid env variables vs missing required vars or invalid port/URL values.
- **Then**: Valid env returns coerced typed config; invalid/missing env throws a `ConfigValidationError` naming every invalid key and reason, aborting bootstrap.

### AC-10: Pino JSON Logging with `correlationId` & Redaction
- **Given**: `createPinoLogger` / `CorrelationContext` from `@bankrec/common` writing to a captured stream.
- **When**: Logging inside `runWithCorrelationId(jobId, ...)` with sensitive fields (`password`, `authorization`, `token`, `secret`, `rawData`, `raw_data`, `content`, `row`).
- **Then**: Output is valid JSON containing `"correlationId": jobId`, and all sensitive/row-content fields are redacted (`"[Redacted]"`) and never appear in plaintext.

### AC-11: Health Endpoints (`/health/live` & `/health/ready`)
- **Given**: A NestJS application importing `HealthModule` with registered indicators.
- **When**: All indicators resolve healthy vs one indicator fails/throws.
- **Then**: `GET /health/live` returns HTTP `200` `{ status: "ok" }` in both cases; `GET /health/ready` returns HTTP `200` `{ status: "ok", checks: ... }` when all indicators succeed and HTTP `503` `{ status: "error", checks: ... }` when any indicator fails.

### AC-12: RFC 9457 `application/problem+json` Global Exception Filter
- **Given**: A NestJS application with `ProblemDetailsExceptionFilter` registered globally.
- **When**: A controller throws `BadRequestException`, `UnauthorizedException`, `UnprocessableEntityException`, or an unexpected `Error("db secret leak")`.
- **Then**: Every error response sets `Content-Type: application/problem+json` with RFC 9457 fields (`type`, `title`, `status`, `detail`, `instance`), and unexpected `500` errors return a generic detail without leaking internal error messages or stack traces.

### AC-13: Idempotent SQL Migrations Creating All §6 Schemas, Tables, Constraints, Indexes
- **Given**: A fresh PostgreSQL 18 instance and `scripts/migrate.ts`.
- **When**: Running `scripts/migrate.ts` once, inspecting `pg_tables`/`pg_indexes`/`pg_constraint`, and running `scripts/migrate.ts` a second time.
- **Then**: First run applies all migrations and creates `identity.oauth_clients`, `import.jobs`, `import.outbox`, `import.inbox`, `ledger.processing_jobs`, `ledger.transactions`, `ledger.row_errors`, `ledger.outbox` with all §6 constraints and indexes; second run reports `0` newly applied migrations and exits `0`.

### AC-14: Per-Schema Role Isolation & Database Constraint Enforcement
- **Given**: Migrated PostgreSQL 18 database with roles `identity_svc`, `import_svc`, and `ledger_svc`.
- **When**: Connecting as `import_svc` to query/insert `import.jobs` and `ledger.transactions`; connecting as `ledger_svc` to query `import.jobs` and insert valid/invalid `ledger.transactions`; inserting two `import.jobs` rows with `idempotency_key IS NULL` vs duplicate `(uploaded_by, idempotency_key)` vs duplicate `(job_id, sheet_no, row_no)`.
- **Then**: Each role succeeds on its own schema and receives PostgreSQL `permission denied` (`42501`) on other schemas; `CHECK` rejects `('DEPOSIT', 0)` and `('WITHDRAW', 100)`; `UNIQUE` allows multiple `NULL` `idempotency_key`s while rejecting duplicate non-null `(uploaded_by, idempotency_key)` and duplicate `(job_id, sheet_no, row_no)` (`23505`).

### AC-15: Docker Compose One-Command Backing Services + Migrate
- **Given**: `.env` copied from `.env.example` and Docker running.
- **When**: Running `docker compose up -d --wait`.
- **Then**: Command exits `0`; `postgres` (`postgres:18`), `rabbitmq` (`rabbitmq:4.2-management`), and `seaweedfs` (`chrislusf/seaweedfs`) report `healthy`; `migrate` service completes with exit code `0`; RabbitMQ `consumer_timeout` config is active (`3600000`).

### AC-16: Docker Compose Localhost Port Binding & Service Parity
- **Given**: `docker-compose.yml` and running containers.
- **When**: Inspecting compose port bindings and probing PostgreSQL (`127.0.0.1:5432`), RabbitMQ AMQP/HTTP (`127.0.0.1:5672` / `15672`), and SeaweedFS S3 (`127.0.0.1:8333`).
- **Then**: Every published port binds to `127.0.0.1` only (never `0.0.0.0`); images/ports match §10.3; RabbitMQ management API authenticates with `.env` credentials; SeaweedFS S3 accepts bucket creation and object PUT/GET via `@aws-sdk/client-s3`.

## 5. Verification Matrix

| AC ID | Scenario Summary | Test Layer | Target Test File / Command | Expected Assertion |
| ----- | ---------------- | ---------- | -------------------------- | ------------------ |
| AC-1 | Monorepo install, build, NestJS 12, hexagonal folders | `cli` / `unit` | `pnpm build` + `tests/p1-foundation/scaffold.spec.ts` | Exit 0, `dist/` exists for 3 apps + 2 libs, hexagonal dirs present |
| AC-2 | Root typecheck, lint, test scripts | `cli` | `pnpm typecheck && pnpm lint && pnpm test` | All exit 0 with 0 errors |
| AC-3 | Strict TS compiler options across all workspaces | `unit` | `tests/p1-foundation/scaffold.spec.ts` | `strict: true` verified in base & workspace tsconfigs |
| AC-4 | `.gitignore` ignores secrets/state/tfvars, keeps `.example` | `unit` | `tests/p1-foundation/scaffold.spec.ts` | `git check-ignore` matches expected exit codes |
| AC-5 | Envelope schema valid + invalid cases | `unit` | `libs/contracts/src/__tests__/envelope.spec.ts` | Valid parses; missing `messageId`/`correlationId` fails |
| AC-6 | Topology constants + all 4 event payload schemas | `unit` | `libs/contracts/src/__tests__/topology-events.spec.ts` | Exact §4 strings, `DELIVERY_LIMIT=3`, valid/invalid payloads |
| AC-7 | Deterministic UUIDv5 command & resume IDs | `unit` | `libs/contracts/src/__tests__/ids.spec.ts` | Deterministic UUIDv5; changes on attempt/sheet/row; rejects bad args |
| AC-8 | Job/duplicate/error DTO schemas | `unit` | `libs/contracts/src/__tests__/dto.spec.ts` | Valid §7 shapes pass; invalid statuses rejected |
| AC-9 | Zod config fail-fast validation | `unit` | `libs/common/src/__tests__/config.spec.ts` | Valid env parsed; missing/invalid throws `ConfigValidationError` |
| AC-10 | Pino JSON output, `correlationId`, field redaction | `unit` | `libs/common/src/__tests__/logging.spec.ts` | Valid JSON with `correlationId`; secrets/row content redacted |
| AC-11 | `/health/live` 200 and `/health/ready` 200/503 | `integration` | `libs/common/src/__tests__/health.spec.ts` | Supertest/HTTP assertions for healthy (200) and failing (503) states |
| AC-12 | RFC 9457 `application/problem+json` filter | `integration` | `libs/common/src/__tests__/problem-filter.spec.ts` | `Content-Type: application/problem+json`, 4xx & 500 non-leak assertions |
| AC-13 | Idempotent SQL migrations on Postgres 18 | `integration` | `tests/p1-foundation/migrations.integration.spec.ts` | All tables/indexes exist; 2nd run applies 0 migrations |
| AC-14 | Per-schema DB role isolation + CHECK/UNIQUE constraints | `integration` | `tests/p1-foundation/migrations.integration.spec.ts` | Cross-schema returns PG `42501`; CHECK/UNIQUE enforced (`23505`/`23514`) |
| AC-15 | `docker compose up -d --wait` healthy + migrate exit 0 | `cli` / `integration` | `tests/p1-foundation/compose.integration.spec.ts` + CLI | Compose exits 0, all backing services healthy, RabbitMQ `consumer_timeout` set |
| AC-16 | Localhost port bindings + RabbitMQ & SeaweedFS S3 probes | `integration` | `tests/p1-foundation/compose.integration.spec.ts` | `127.0.0.1` bindings only; RabbitMQ UI auth 200; S3 PutObject/GetObject works |

## 6. Assumptions & Constraints

### Assumptions
| ID | Assumption | Impact | Basis | Decided By |
| -- | ---------- | ------ | ----- | ---------- |
| A-1 | Use ESM (`"type": "module"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`) across workspace packages | low | `@nestjs/core@12.7.6`, `uuid@14.0.3`, `zod@4.6.7` publish native ESM; Node 24 LTS / 26 support ESM natively | auto |
| A-2 | Pin `typescript` to `~5.9.3` (not 7.x) | low | `typescript-eslint@8.77.0` requires `typescript < 6.1.0` and `ts-jest@29.4.15` requires `typescript < 7` | auto |
| A-3 | Fixed UUIDv5 namespace constant `BANKREC_UUID_NAMESPACE` exported from `@bankrec/contracts` | low | RFC 4122 UUIDv5 requires a namespace UUID; a dedicated constant UUID guarantees determinism across all services | auto |
| A-4 | `identity.oauth_clients` stores `client_id`, `client_secret_hash`, `scopes`, `active`, timestamps | low | Aligns with `docs/instruction.md` §2, §11, P1-04 (`identity schema: oauth clients`), P3-01 | auto |
| A-5 | `docker/rabbitmq/rabbitmq.conf` sets `consumer_timeout = 3600000` (60 min) | low | `docs/instruction.md` §4 requires raising `consumer_timeout` above default ~30 min | auto |
| A-6 | DB schemas, tables, per-schema roles, and Docker images follow `docs/instruction.md` §6, §8, §10.3 verbatim | high | Explicitly specified in `docs/instruction.md` and ClickUp tasks P1-01..P1-05 | user |
| A-7 | Commit baseline to `develop`, package P1-01..P1-05 on `feat/p1-foundation` with per-task commits, launch Docker for verification | high | User explicitly selected these choices in Q&A | user |

### Constraints
- Node.js 24 LTS in Docker containers (`node:24-alpine`); host Node `v26.13.1` must also pass all checks.
- No secrets committed; `.env.example` contains placeholder local-only defaults clearly marked for local dev.
- `ledger.outbox` must be defined explicitly without `LIKE import.outbox`.
- `postgres:18` volume mounts at `/var/lib/postgresql` (PG 18 layout).
- Zero error suppressions (`@ts-ignore`, `eslint-disable`, `as any`, `.skip`).

## 7. Spec Lint

| # | Check | Result | Note |
| - | ----- | ------ | ---- |
| L1 | Scope → AC traceability complete | PASS | All 5 tickets (P1-01..P1-05) mapped to AC-1..AC-16 |
| L2 | Every Then is concrete & observable | PASS | Exit codes, status codes, PG error codes (`42501`, `23505`, `23514`), JSON fields, exact strings |
| L3 | Error/unauthorized ACs per entry point | PASS | Invalid inputs covered in AC-5, AC-6, AC-7, AC-8, AC-9, AC-12; unauthorized DB access in AC-14; failing health in AC-11 |
| L4 | Reproduction AC (bugfix) | N/A | Greenfield feature (`change_type: feature`) |
| L5 | Preservation ACs (behavior change) | N/A | Greenfield feature (`change_type: feature`) |
| L6 | Every AC in Verification Matrix | PASS | AC-1..AC-16 all mapped to concrete test files and assertions |
| L7 | Contracts testable without guessing | PASS | Envelope fields, UUIDv5 inputs, HTTP status/headers, SQL tables/roles, compose ports specified |
| L8 | `security_signals` checked | PASS | Set to `["auth", "pii"]` (triggers `tp-security-review` in Stage 5) |
| L9 | No AC conflicts with scope/other ACs | PASS | Business logic, auth guard, OAuth seed, app containers explicitly excluded |
| L10 | No undecided high-impact assumption | PASS | All high-impact choices (`A-6`, `A-7`) decided by user |
