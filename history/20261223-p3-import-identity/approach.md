---
status: approved
last_reviewed: 2026-12-23
superseded_by: []
related_code:
  - libs/common/src/auth/
  - apps/identity-service/src/
  - apps/import-service/src/
  - apps/processing-service/Dockerfile
  - docker-compose.yml
---

# Approach: Phase 3 — Import & Identity Services (`P3-01`..`P3-09`)

## Gap Analysis

| Component | Have | Need | Gap |
| --- | --- | --- | --- |
| Identity Service (`P3-01`) | NestJS stub + `identity.oauth_clients` table | `POST /oauth/token`, `GET /.well-known/jwks.json`, bcrypt secret verification, RS256 `jose` signing, demo client seed | Full hexagonal implementation + seed script |
| Shared Auth Guard (`P3-02`) | `libs/common` without `auth/` | `JwtAuthGuard` (`createRemoteJWKSet`), `@Scopes`, `@Public`, `@CurrentPrincipal`, 401/403 RFC 9457 | New `libs/common/src/auth/` module |
| Streaming Upload (`P3-03`) | NestJS stub + `import.jobs` table | `busboy` → magic-byte sniffer + byte-limit + SHA-256 → `@aws-sdk/lib-storage` `Upload` + per-client 429 rate limiter | Full streaming pipeline + S3 storage adapter + rate limiter |
| Idempotency & Duplicate (`P3-04`) | `import.jobs` + `import.outbox` tables + `OutboxRelay` | `Idempotency-Key` replay/422/409, `pg_advisory_xact_lock(hashtext(checksum))` duplicate check, atomic `import.outbox` `uuidv5` command, `OutboxRelay` wired | `FinalizeUploadUseCase` + repository + relay wiring |
| Job Lifecycle API (`P3-05`) | Contracts DTOs (`JobStatusDto`, `DuplicateWarningDto`) | `GET /v1/imports/:id`, `POST confirm/cancel/retry`, domain CAS state machine, owner isolation | Domain `job-state.ts`, use cases, `ImportsController` |
| Event Consumer (`P3-06`) | `import.inbox` table + `AmqpMessageBusAdapter` | Consume `import.events.import-service.q`, single-tx inbox insert + `seq > last_event_seq` update | `ApplyProcessingEventUseCase` + `EventsConsumer` |
| Reaper (`P3-07`) | `idx_import_jobs_status_updated_at` index | Minute scheduler with advisory lock / `SKIP LOCKED`: reap stale `UPLOADING` + delete S3 object, expire 24h `idempotency_key` | `ImportReaperJob` + repository methods |
| Error Report Proxy (`P3-08`) | `processing-service` internal JSON + NDJSON endpoints | `GET /v1/imports/:id/errors` paged JSON proxy + streamed NDJSON→CSV transform with formula-injection `'` guard | `ProcessingHttpClient` + `CsvErrorReportTransform` |
| Dockerfiles & Compose (`P3-09`) | Infra-only `docker-compose.yml` + `docker/migrate/Dockerfile` | 3 multi-stage non-root Node 24 Dockerfiles + full `docker-compose.yml` + `.env.example` | 3 Dockerfiles + compose wiring + healthchecks |

## Recommended Approach

1. **Identity Service (`apps/identity-service`)**:
   - Domain/Application: `IssueTokenUseCase` validates `grant_type=client_credentials`, verifies client via `OAuthClientRepositoryPort` (`bcryptjs.compare` with constant-time dummy compare on missing client to avoid timing oracle), intersects/validates requested scopes, and signs RS256 JWT via `JwtKeyService` (`jose` `SignJWT`, `exportJWK`, `importPKCS8` or ephemeral dev keypair when `JWT_PRIVATE_KEY_PEM` unset in non-production).
   - Infrastructure: `PostgresOAuthClientRepository` (`identity_svc` pool), `RsaKeyManager` (loads PEM or generates dev keypair, rejects missing PEM in `production`), `seedDemoClient` (idempotent upsert run on startup in non-production + standalone `scripts/seed-identity.ts`).
   - Interface: `TokenController` (`POST /oauth/token`, `GET /.well-known/jwks.json`), Postgres readiness indicator.
2. **Shared Auth (`libs/common/src/auth`)**:
   - `JwtAuthGuard` using `jose`'s `jwtVerify` + cached `createRemoteJWKSet(new URL(jwksUri))` (or custom `getKey` override for tests), checking `algorithms: ['RS256']`, `issuer`, `audience`, extracting `client_id` + `scope`.
   - `@Public()` bypasses auth (applied to `HealthController` as well!).
   - `@Scopes(...required)` enforces all required scopes (`403 Forbidden` if missing).
   - `@CurrentPrincipal()` extracts `request.principal`.
   - `AUTH_DISABLED=true` throws at module init if `NODE_ENV === 'production'`.
3. **Import Service (`apps/import-service`)**:
   - **Domain** (`src/domain/job-state.ts`): pure state transition definitions, CAS guards, and `CsvErrorReportTransform` formula-injection & RFC 4180 helper.
   - **Streaming Upload** (`src/infrastructure/upload/` + `src/infrastructure/s3/object-storage.ts`):
     - `PerClientRateLimiter` keyed by `uploadedBy` (429 + `Retry-After`).
     - Pre-check `Idempotency-Key` (409 if `UPLOADING`; if finalized, stream-hash without S3 upload and compare checksum → 200 replay with `Idempotent-Replayed: true` or 422 mismatch).
     - Otherwise insert `UPLOADING` row (handling `23505` race → re-check 409/replay/422), parse multipart via `busboy`, pipe through `UploadInspectTransform` (magic-byte check on first chunk(s): accept ZIP `PK..` or valid non-NUL UTF-8 text; reject `.xls`/`PDF`/binary with `415`; enforce `MAX_FILE_SIZE` with `413`; update `SHA-256` hash) into `@aws-sdk/lib-storage` `Upload` targeting `imports/{jobId}/source`.
     - On `413`/`415`/stream error: `upload.abort()`, best-effort `DeleteObject`, remove aborted `UPLOADING` row.
   - **Finalize & Lifecycle** (`src/application/` + `src/infrastructure/postgres/import-job.repository.ts`):
     - `FinalizeUploadUseCase`: `pg_advisory_xact_lock(hashtext(checksum))` → check earlier imported job (including `FAILED` with `valid_rows > 0 OR invalid_rows > 0`) → CAS to `AWAITING_CONFIRMATION` (201 `DuplicateWarningDto`) OR CAS to `QUEUED` + insert `import.outbox` with `commandMessageId(jobId, 'import.process.requested', 1)` (202 `JobStatusDto`).
     - `ConfirmImportUseCase`, `CancelImportUseCase`, `RetryImportUseCase`, `GetImportUseCase`: strict `uploaded_by` filter (`404` on mismatch), CAS SQL transitions, idempotent repeats, `409` on invalid states.
   - **Event Consumer & Outbox Relay**:
     - Reuse `@bankrec/common`'s `AmqpMessageBusAdapter` + `OutboxRelay({ schema: 'import' })`.
     - `EventsConsumer` consumes `QUEUES.IMPORT_EVENTS` and invokes `ApplyProcessingEventUseCase` (single-tx `import.inbox` insert + `seq > last_event_seq` conditional update; ack after commit).
   - **Reaper** (`src/interface/jobs/reaper.ts`):
     - Runs every `REAPER_INTERVAL_MS` under `pg_try_advisory_lock(hashtext('import.reaper'))`, transitions stale `UPLOADING` rows (`FOR UPDATE SKIP LOCKED`) to `FAILED` (`UPLOAD_ABORTED`, `idempotency_key = NULL`) and deletes partial S3 objects, and nulls `idempotency_key` on finalized jobs older than `IDEMPOTENCY_TTL_MS`.
   - **Error Proxy** (`src/infrastructure/http/processing.client.ts` + `src/application/csv-report.transform.ts`):
     - Uses Node 24 native `fetch` with `X-Internal-Token` and `AbortSignal` to proxy paged JSON or stream NDJSON → `CsvErrorReportTransform` → Express `Response` with backpressure, header-deferral before upstream 200, and abrupt socket destroy on mid-stream error.
4. **Dockerfiles & Compose (`P3-09`)**:
   - Multi-stage Node 24 Alpine Dockerfiles per app building `@bankrec/contracts`, `@bankrec/common`, and the target app, installing prod deps cleanly with `pnpm deploy` (or pruned workspace), running as `USER node`.
   - `docker-compose.yml` wires all 3 services with `/health/ready` healthchecks (`wget` or Node one-liner `fetch`), `depends_on` conditions, and internal-only network exposure for `processing-service`.

## Risk Map

| Component | Risk | Reason | Verification |
| --- | --- | --- | --- |
| `busboy` + `@aws-sdk/lib-storage` stream error/abort handling | MEDIUM | Backpressure and error propagation across `req → busboy → Transform → PassThrough → Upload` must never hang or leak unhandled rejections on 413/415/disconnect | Unit + integration tests for 413, 415, valid CSV, valid XLSX |
| `Idempotency-Key` race + `pg_advisory_xact_lock` concurrency | MEDIUM | Concurrent uploads with same key or same file must serialize cleanly without deadlocks | Integration tests for concurrent identical uploads & duplicate key races |
| `pnpm deploy` with pnpm v12 workspace:* in Alpine Docker | MEDIUM | pnpm v10+ changed `deploy` behavior for workspace packages unless `--legacy` or `inject-workspace-packages` is used | Verified directly via `docker compose build` & `docker compose up --build -d --wait` |
| `jose` JWKS caching + NestJS Express `HealthController` `@Public()` | LOW | Global `JwtAuthGuard` must not block `/health/live` or `/health/ready` | Unit + integration tests verifying unauthenticated `/health/*` stays 200 |
