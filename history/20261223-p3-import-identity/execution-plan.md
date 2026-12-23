# Execution Plan: Phase 3 — Import & Identity Services (`P3-01`..`P3-09`)

## Dependency & Wave Overview

| Wave | Tasks | Tickets | Parallel? |
| --- | --- | --- | --- |
| Wave 1 | T1 (Deps + `@Public()` on Health + Auth Guard), T2 (Identity Service) | `P3-02`, `P3-01` | Sequential T1→T2 (T1 installs workspace deps & `libs/common/src/auth`) |
| Wave 2 | T3 (Import Domain, PG Repo, S3 Storage, Rate Limiter, Streaming Upload), T4 (Idempotency, Duplicate Detection, Finalize & Outbox) | `P3-03`, `P3-04` | Sequential (shared `import-service` core) |
| Wave 3 | T5 (Job Lifecycle API), T6 (Event Consumer), T7 (Reaper), T8 (Error Report Proxy & CSV Transform) | `P3-05`, `P3-06`, `P3-07`, `P3-08` | Sequential wiring into `import-service` `AppModule` |
| Wave 4 | T9 (Dockerfiles, `docker-compose.yml`, `.env.example`, `Makefile`) | `P3-09` | Final packaging wave |

## Traceability Matrix (AC -> Task)

- `AC-1`, `AC-2`, `AC-3` → **T2** (`P3-01`)
- `AC-4`, `AC-5` → **T1** (`P3-02`)
- `AC-6`, `AC-7`, `AC-8`, `AC-9` → **T3** (`P3-03`)
- `AC-10`, `AC-11`, `AC-12`, `AC-13` → **T4** (`P3-04`)
- `AC-14`, `AC-15`, `AC-16`, `AC-17` → **T5** (`P3-05`)
- `AC-18`, `AC-19` → **T6** (`P3-06`)
- `AC-20`, `AC-21` → **T7** (`P3-07`)
- `AC-22`, `AC-23` → **T8** (`P3-08`)
- `AC-24`, `AC-25` → **T9** (`P3-09`)

All 25 ACs (`AC-1`..`AC-25`) are mapped 100%.

---

## Tasks

### T1 — Shared Auth Guard (`P3-02`) + Workspace Dependencies
- **ACs**: AC-4, AC-5
- **Blocked By**: —
- **fileScope**: `package.json`, `pnpm-lock.yaml`, `libs/common/package.json`, `libs/common/src/auth/**`, `libs/common/src/health/health.controller.ts`, `libs/common/src/index.ts`, `libs/common/src/__tests__/jwt-auth.guard.spec.ts`, `apps/identity-service/package.json`, `apps/import-service/package.json`
- **Goal**: Install Phase 3 dependencies and implement reusable RS256 JWKS `JwtAuthGuard`, `@Scopes`, `@Public`, `@CurrentPrincipal` in `libs/common/src/auth`.
- **Requirements**:
  - Add `jose` to `libs/common` and `apps/identity-service`; `bcryptjs` + `@types/bcryptjs` + `pg` + `@types/pg` to `apps/identity-service`; `busboy` + `@types/busboy` + `@aws-sdk/client-s3` + `@aws-sdk/lib-storage` + `pg` + `@types/pg` + `@types/express` to `apps/import-service`; `jose` and `bcryptjs` to root devDependencies for integration tests & seed script.
  - Mark `HealthController` routes with `@Public()` so services using `APP_GUARD = JwtAuthGuard` keep `/health/live` and `/health/ready` open.
  - Reject `AUTH_DISABLED=true` when `NODE_ENV === 'production'`.
- **Verification**: `pnpm build && pnpm typecheck && pnpm test -- libs/common/src/__tests__/jwt-auth.guard.spec.ts`

### T2 — Identity Service (`P3-01`)
- **ACs**: AC-1, AC-2, AC-3
- **Blocked By**: T1
- **fileScope**: `apps/identity-service/src/**`, `scripts/seed-identity.ts`, `tests/p3-import-identity/identity.integration.spec.ts`, `tests/p3-import-identity/test-helpers.ts`
- **Goal**: Implement OAuth2 `client_credentials` token endpoint, RS256 JWKS publisher, bcrypt client repository, and idempotent demo client seeding.
- **Requirements**:
  - `POST /oauth/token` supports form-urlencoded + JSON + HTTP Basic Auth, `grant_type=client_credentials`, scope intersection/validation, `401` on bad/missing/inactive client (timing-safe dummy bcrypt compare), `400` on unsupported grant or disallowed scope.
  - `GET /.well-known/jwks.json` serves public RSA JWK with `kid`, `use: 'sig'`, `alg: 'RS256'`.
  - Ephemeral RSA-2048 key fallback allowed only when `NODE_ENV !== 'production'`.
  - Idempotent demo client seeding on startup (non-production when `DEMO_CLIENT_ID` & `DEMO_CLIENT_SECRET` set) + `scripts/seed-identity.ts` (`pnpm seed`).
  - Postgres readiness healthcheck using `identity_svc` pool; `app.enableShutdownHooks()`.
- **Verification**: `pnpm build && pnpm typecheck && pnpm test -- tests/p3-import-identity/identity.integration.spec.ts`

### T3 — Import Service Core & Streaming Upload (`P3-03`)
- **ACs**: AC-6, AC-7, AC-8, AC-9
- **Blocked By**: T1
- **fileScope**: `apps/import-service/src/domain/**`, `apps/import-service/src/application/ports/**`, `apps/import-service/src/application/errors.ts`, `apps/import-service/src/infrastructure/postgres/pg.pool.ts`, `apps/import-service/src/infrastructure/s3/object-storage.ts`, `apps/import-service/src/infrastructure/upload/**`, `apps/import-service/src/interface/http/rate-limiter.ts`
- **Goal**: Build streaming multipart upload (`busboy` → magic-byte sniffer + byte counter + SHA-256 → `@aws-sdk/lib-storage` `Upload` to `imports/{jobId}/source`), 413/415 abort + S3 cleanup, and per-client 429 rate limiter.
- **Requirements**:
  - Zero full-file buffering in memory.
  - Magic-byte inspection accepts ZIP/XLSX and valid non-NUL UTF-8 CSV (with optional BOM); rejects `.xls`, PDF, images, binaries with `415`.
  - Aborts upload and deletes partial S3 object on `> MAX_FILE_SIZE` (`413`).
  - Per-client sliding/fixed window rate limiter keyed by `principal.clientId`, returning `429` + `Retry-After`.
  - Ensure S3 bucket exists on startup (auto-create if missing).
- **Verification**: `pnpm build && pnpm typecheck`

### T4 — Idempotency-Key, Duplicate Detection & Outbox (`P3-04`)
- **ACs**: AC-10, AC-11, AC-12, AC-13
- **Blocked By**: T3
- **fileScope**: `apps/import-service/src/application/upload-import.use-case.ts`, `apps/import-service/src/application/finalize-upload.use-case.ts`, `apps/import-service/src/infrastructure/postgres/import-job.repository.ts`, `apps/import-service/src/interface/http/imports.controller.ts`
- **Goal**: Implement `Idempotency-Key` replay/422/409, advisory-locked file duplicate detection (including `FAILED` jobs with rows), atomic `import.outbox` `uuidv5` command enqueue, and shared `OutboxRelay` wiring.
- **Requirements**:
  - `UNIQUE (uploaded_by, idempotency_key)` enforced with race recovery (`23505`).
  - `pg_advisory_xact_lock(hashtext(checksum))` serializes concurrent identical uploads.
  - `DuplicateWarningDto` returned on `201 AWAITING_CONFIRMATION`; `JobStatusDto` on `202 QUEUED`; `Idempotent-Replayed: true` on `200` replay.
- **Verification**: `pnpm build && pnpm typecheck && pnpm test -- tests/p3-import-identity/upload-idempotency.integration.spec.ts`

### T5 — Job Lifecycle API (`P3-05`)
- **ACs**: AC-14, AC-15, AC-16, AC-17
- **Blocked By**: T4
- **fileScope**: `apps/import-service/src/domain/job-state.ts`, `apps/import-service/src/application/job-lifecycle.use-case.ts`, `apps/import-service/src/interface/http/imports.controller.ts`
- **Goal**: Implement `GET /v1/imports/:id`, `POST confirm`, `POST cancel`, `POST retry` with pure domain transition rules, CAS SQL updates, idempotent repeats, and owner isolation (`uploaded_by`).
- **Verification**: `pnpm build && pnpm typecheck`

### T6 — Event Consumer (`P3-06`)
- **ACs**: AC-18, AC-19
- **Blocked By**: T4
- **fileScope**: `apps/import-service/src/application/apply-processing-event.use-case.ts`, `apps/import-service/src/interface/consumers/events.consumer.ts`
- **Goal**: Consume `import.events.import-service.q` with single-transaction `import.inbox` dedupe and `seq > last_event_seq` monotonic ordering, updating counters on `progressed`, `completed`, and `failed`.
- **Verification**: `pnpm build && pnpm typecheck && pnpm test -- tests/p3-import-identity/lifecycle-events.integration.spec.ts`

### T7 — Reaper (`P3-07`)
- **ACs**: AC-20, AC-21
- **Blocked By**: T4
- **fileScope**: `apps/import-service/src/interface/jobs/reaper.ts`, `apps/import-service/src/infrastructure/postgres/import-job.repository.ts`
- **Goal**: Implement multi-replica-safe periodic reaper for stale `UPLOADING` jobs (`FAILED`/`UPLOAD_ABORTED` + S3 delete) and 24h `idempotency_key` expiry.
- **Verification**: `pnpm build && pnpm typecheck`

### T8 — Error Report Proxy & Streamed CSV (`P3-08`) + `AppModule` Wiring
- **ACs**: AC-22, AC-23
- **Blocked By**: T5, T6, T7
- **fileScope**: `apps/import-service/src/application/csv-report.transform.ts`, `apps/import-service/src/application/__tests__/csv-report.transform.spec.ts`, `apps/import-service/src/infrastructure/http/processing.client.ts`, `apps/import-service/src/interface/http/imports.controller.ts`, `apps/import-service/src/app.module.ts`, `apps/import-service/src/main.ts`, `tests/p3-import-identity/reaper-errors.integration.spec.ts`
- **Goal**: Proxy `GET /v1/imports/:id/errors` (paged JSON and streamed NDJSON→CSV with formula-injection `'` guard on `content` and raw `amount`) with `X-Internal-Token`, and wire all `import-service` modules, healthchecks, outbox relay, consumer, reaper, and graceful shutdown in `AppModule`.
- **Verification**: `pnpm build && pnpm typecheck && pnpm test -- apps/import-service/src/application/__tests__/csv-report.transform.spec.ts tests/p3-import-identity/reaper-errors.integration.spec.ts`

### T9 — Dockerfiles & Full `docker-compose.yml` (`P3-09`)
- **ACs**: AC-24, AC-25
- **Blocked By**: T2, T8
- **fileScope**: `apps/identity-service/Dockerfile`, `apps/import-service/Dockerfile`, `apps/processing-service/Dockerfile`, `docker-compose.yml`, `.env.example`, `Makefile`, `package.json`
- **Goal**: Add multi-stage Node 24 non-root Dockerfiles for all 3 apps, wire all 3 apps into `docker-compose.yml` (processing internal-only) with `/health/ready` healthchecks and `migrate` dependency, update `.env.example` and `Makefile`, and verify full `docker compose up --build -d --wait` end-to-end flow.
- **Verification**: `docker compose build && docker compose up --build -d --wait` + end-to-end HTTP smoke flow

## Readiness Lint
- All 9 tasks have Goal, ACs, Blocked By, fileScope, Requirements, Verification: **PASS**
- No circular dependencies, no parallel fileScope overlaps: **PASS**
- 25/25 ACs mapped to tasks: **PASS**
