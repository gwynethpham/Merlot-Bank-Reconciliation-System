---
status: approved
last_reviewed: 2026-12-22
superseded_by: []
related_code: []
---

# Approach: Phase 1 — Foundation (P1-01..P1-05)

## Gap Analysis

| Component | Have | Need | Gap |
| --------- | ---- | ---- | --- |
| Monorepo scaffold (P1-01) | `.gitignore`, `docs/instruction.md` | pnpm workspace, NestJS 12 apps, strict TS, ESLint, Prettier, Jest, Makefile | Build complete skeleton |
| Shared contracts (P1-02) | None | `@bankrec/contracts` with Zod envelope, topology, 4 event schemas, UUIDv5 helpers, DTOs | Create package + unit tests |
| Shared common (P1-03) | None | `@bankrec/common` with Zod config, Pino + correlationId + redaction, HealthModule, RFC 9457 filter | Create package + unit/integration tests |
| SQL migrations & roles (P1-04) | None | Per-service SQL migrations (`identity`, `import`, `ledger`), least-privilege roles, `scripts/migrate.ts` | Create SQL files + runner + Postgres 18 integration tests |
| Local Docker Compose (P1-05) | None | `docker-compose.yml` (PG 18, RMQ 4.2, SeaweedFS, `migrate`), `rabbitmq.conf`, `.env.example` | Create compose/configs + live stack integration tests |

## Recommended Approach

1. **ESM-native TypeScript monorepo (`"type": "module"`, `module: "NodeNext"`)**: Matches `@nestjs/core@12` and `uuid@14` natively, avoiding CJS/ESM interop hacks. Workspace packages (`@bankrec/contracts`, `@bankrec/common`) compile via `tsc` to `dist/` and expose clean `exports` so apps and Jest resolve them deterministically. Jest runs via `NODE_OPTIONS=--experimental-vm-modules` with `ts-jest` ESM preset (`useESM: true`).
2. **Hexagonal app skeletons**: Each of `identity-service`, `import-service`, and `processing-service` has `src/{domain,application,infrastructure,interface}`, `AppModule` importing `LoggingModule` and `HealthModule`, global `ProblemDetailsExceptionFilter`, and fail-fast Zod env config.
3. **Plain SQL migrations + dedicated runner (`scripts/migrate.ts`)**:
   - Ordered migrations across `apps/identity-service/migrations`, `apps/import-service/migrations`, `apps/processing-service/migrations`, plus role/privilege bootstrap executed cleanly with parameterized role passwords from env (`IDENTITY_DB_PASSWORD`, `IMPORT_DB_PASSWORD`, `LEDGER_DB_PASSWORD`).
   - Tracks applied migrations in `public.schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())` inside a per-file transaction so re-runs are strictly idempotent.
   - `docker/migrate/Dockerfile` builds a lightweight `node:24-alpine` image running the exact same `scripts/migrate.ts` used by `make migrate`.
4. **Docker Compose (`docker-compose.yml`)**:
   - Pins `postgres:18` (volume at `/var/lib/postgresql`), `rabbitmq:4.2-management` with mounted `docker/rabbitmq/rabbitmq.conf` (`consumer_timeout = 3600000`), and `chrislusf/seaweedfs` (`server -s3 -dir=/data`, S3 config/auth optional or configured via env so S3 PUT/GET works out of the box on `127.0.0.1:8333`).
   - Every host port binds to `127.0.0.1` matching §10.3.

### Alternative Approaches

1. **CommonJS TypeScript compilation** — Rejected because `@nestjs/core@12` and `uuid@14` declare `"type": "module"`; fighting ESM in TS + Jest creates brittle bundler workarounds.
2. **ORM migrations (TypeORM/Prisma)** — Rejected because `docs/instruction.md` §6 and §8 explicitly require `pg`, `pg-copy-streams`, and plain SQL migrations per service without cross-schema coupling.

## Risk Map

| Component | Risk | Reason | Verification |
| --------- | ---- | ------ | ------------ |
| NestJS 12 + ESM + `ts-jest` + `emitDecoratorMetadata` | MEDIUM | NestJS 12 ESM + Jest 30 ESM config needs exact `moduleNameMapper` and `useESM` flags | Verified immediately in Wave 1 with `pnpm build && pnpm test` |
| PostgreSQL 18 role isolation + `REVOKE ALL ON SCHEMA` | MEDIUM | Default `PUBLIC` privileges and future table grants (`ALTER DEFAULT PRIVILEGES`) can leak access if misconfigured | Verified with real Postgres 18 cross-schema negative tests (`42501`) |
| SeaweedFS S3 healthcheck & auth | MEDIUM | `chrislusf/seaweedfs` image may not include `curl`; need reliable healthcheck (e.g., `wget` or SeaweedFS binary/TCP check) and working S3 endpoint | Verified live with `docker compose up -d --wait` and `@aws-sdk/client-s3` PutObject/GetObject |
| Pino redaction paths | LOW | Nested/top-level sensitive keys (`rawData`, `content`, `authorization`, `password`) must all be redacted | Verified with stream-captured JSON log unit tests |
