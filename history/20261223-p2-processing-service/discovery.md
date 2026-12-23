# Discovery Report: Phase 2 — Processing Service

## Architecture Snapshot

- **Monorepo**: pnpm workspaces (`apps/*`, `libs/*`), pure ESM (`"type": "module"`, `module: "NodeNext"`), TypeScript `~5.9.3` strict mode, NestJS `12.7.6`.
- **Existing packages**:
  - `libs/contracts`: `MessageEnvelope`, `EnvelopeSchema`, `ProcessRequested/Progressed/Completed/Failed` schemas, `EXCHANGES`, `EXCHANGE_TYPES`, `QUEUES`, `ROUTING_KEYS`, `DELIVERY_LIMIT=3`, `commandMessageId`, `resumeMessageId`, `ErrorRowDto`, `ROW_ERROR_CODES`.
  - `libs/common`: `EnvConfigModule`/`parseConfig`, `LoggingModule`/`AppLoggerService`/`runWithCorrelationId`, `HealthModule` (`createPostgresHealthIndicator`, `createRabbitMqHealthIndicator`, `createS3HealthIndicator`), `ProblemDetailsExceptionFilter`.
  - `apps/processing-service`: Skeleton NestJS app (`app.module.ts`, `main.ts`) with clean hexagonal directories (`domain/`, `application/`, `infrastructure/`, `interface/`) and `migrations/001_init_ledger.sql` defining `ledger.processing_jobs`, `ledger.transactions`, `ledger.row_errors`, `ledger.outbox`.
- **Running Local Backing Services**: PostgreSQL 18 (`127.0.0.1:5432`, migrated with `ledger_svc`), RabbitMQ 4.2 (`127.0.0.1:5672`, UI `127.0.0.1:15672`, `consumer_timeout=3600000`), SeaweedFS S3 (`127.0.0.1:8333`).

## Existing Patterns

- **Config**: `BaseServiceEnvSchema.extend(...)` passed to `EnvConfigModule.forRoot(...)`.
- **Logging**: `AppLoggerService` backed by Pino with `AsyncLocalStorage` `runWithCorrelationId` and secret redaction.
- **Errors**: `ProblemDetailsExceptionFilter` formats Nest `HttpException` into RFC 9457 `application/problem+json` and sanitizes 5xx errors.
- **Tests**: Jest 30 with `NODE_OPTIONS=--experimental-vm-modules` + `ts-jest` ESM; unit tests in `**/__tests__/*.spec.ts`, integration tests in `tests/<phase>/*.integration.spec.ts`.
- **Semantic search**: none (skipped — small focused monorepo already fully inspected).

## Technical Constraints

- Node.js 24 LTS runtime target (host Node v26.13.1, pnpm 12.23.0).
- New runtime dependencies for `apps/processing-service`: `csv-parse@^7.0.3`, `exceljs@^4.4.0`, `pg-copy-streams@^7.0.0`, `pg-cursor@^2.22.1`, `pg@^8.23.1`, `@aws-sdk/client-s3@^3.1195.0` (plus `@types/pg`, `@types/pg-copy-streams`, `@types/pg-cursor`).
- `libs/common` already has `amqplib@^2.4.4`, `pg@^8.23.1`, `@aws-sdk/client-s3@^3.1195.0`.
- `apps/processing-service` uses `ledger_svc` DB credentials (never superuser `postgres` in app runtime).
- ESLint enforces `@typescript-eslint/no-explicit-any: error` and `consistent-type-imports: error`.

## UI Work Detected

- UI patterns identified: none (backend worker & internal API only).
