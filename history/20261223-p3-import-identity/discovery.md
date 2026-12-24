# Discovery Report: Phase 3 — Import & Identity Services (`P3-01`..`P3-09`)

## Architecture Snapshot
- **Relevant packages**:
  - `apps/identity-service` (`@bankrec/identity-service`): scaffolded with `app.module.ts`, `main.ts`, `migrations/001_init_identity.sql` (`identity.oauth_clients`).
  - `apps/import-service` (`@bankrec/import-service`): scaffolded with `app.module.ts`, `main.ts`, `migrations/001_init_import.sql` (`import.jobs`, `import.outbox`, `import.inbox`).
  - `libs/common` (`@bankrec/common`): exports `EnvConfigModule`, `LoggingModule`, `HealthModule`, `ProblemDetailsExceptionFilter`, `AmqpMessageBusAdapter`, `OutboxRelay` (already allowlisted for `'ledger' | 'import'`).
  - `libs/contracts` (`@bankrec/contracts`): exports `ROUTING_KEYS`, `QUEUES`, `EXCHANGES`, `commandMessageId`, `JobStatusDto`, `DuplicateWarningDto`, `ErrorRowDto`, and all 4 event envelope schemas.
  - `apps/processing-service`: already implements `GET /internal/jobs/:jobId/errors?cursor=&limit=` and `?stream=ndjson` guarded by `X-Internal-Token` (`INTERNAL_API_TOKEN` / `INTERNAL_TOKEN`).
- **Entry points**:
  - `apps/identity-service/src/main.ts` (`:3001`)
  - `apps/import-service/src/main.ts` (`:3002`)
  - `apps/processing-service/src/main.ts` (`:3003`, internal only)
  - `docker-compose.yml`, `docker/migrate/Dockerfile`, `scripts/migrate.ts`

## Existing Patterns
- **Hexagonal layout**: `src/{domain, application, infrastructure, interface}` (see `apps/processing-service`).
- **PostgreSQL pools**: `createLedgerPgPool` pattern (`pg.Pool` with optional `POSTGRES_SSL`, role-isolated credentials `identity_svc` / `import_svc` / `ledger_svc`).
- **NestJS DI & lifecycle**: `EnvConfigModule.forRoot(Schema)`, `LoggingModule.forRoot(...)`, `HealthController` + `HealthService` + `HEALTH_INDICATORS_TOKEN` (`createPostgresHealthIndicator`, `createRabbitMqHealthIndicator`, `createS3HealthIndicator`), `APP_FILTER` -> `ProblemDetailsExceptionFilter`, `app.enableShutdownHooks()`.
- **Messaging & Outbox**: `AmqpMessageBusAdapter` + `OutboxRelay({ schema: 'import', ... })` from `@bankrec/common`.
- **Logging hygiene**: Pino redacts `password`, `client_secret`, `authorization`, `x-internal-token`, `rawData`, `content`, `err.where`, `err.detail`, `err.internalQuery`, `err.parameters`.
- **Semantic search**: none (skipped — codebase layout and existing patterns fully known).

## Technical Constraints
- Node.js 24 LTS (`node:24-alpine` in Docker), pnpm workspaces (`pnpm@12.23.0`), strict TypeScript (`~5.9.3`), ESM (`"type": "module"`, `.js` relative import extensions).
- Jest 30 with `ts-jest` ESM (`NODE_OPTIONS=--experimental-vm-modules`).
- New packages needed (all specified in `docs/instruction.md` §8 & tickets):
  - `jose` (`^6.3.1`) in `libs/common` and `apps/identity-service`
  - `bcryptjs` (`^3.0.3`) + `@types/bcryptjs` (`^3.0.0`) in `apps/identity-service` (and root devDependencies if used by `scripts/seed-identity.ts` / tests)
  - `pg` (`^8.23.1`) + `@types/pg` in `apps/identity-service` and `apps/import-service`
  - `busboy` (`^1.6.0`) + `@types/busboy` (`^1.5.5`), `@aws-sdk/client-s3` (`^3.1195.0`), `@aws-sdk/lib-storage` (`^3.1195.0`) in `apps/import-service`
- Strict schema isolation enforced by PostgreSQL grants in `scripts/migrate.ts`: `identity_svc` can only access `identity.*`, `import_svc` only `import.*`, `ledger_svc` only `ledger.*`.

## UI Work Detected
- UI patterns identified: none (backend API services and Docker infrastructure only).
