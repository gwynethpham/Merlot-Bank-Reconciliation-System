---
status: approved
feature: p3-import-identity
source_type: clickup
source_id: "1100320000234978"
source_url: "https://app.clickup.com/1100320000031059/v/l/li/1100320000234978"
security_signals:
  - Auth
  - Public API
  - PII
  - Sensitive Data
  - File Upload
  - Multi-client Ownership Isolation
---

# Specification: Phase 3 — Import & Identity Services (`P3-01`..`P3-09`)

## 1. Goal & Scope

Deliver the OAuth2 Identity Service (`identity-service`), shared RS256 JWKS authentication/authorization guard (`libs/common/src/auth`), complete public Import Service (`import-service`: streaming upload to S3, SHA-256 & `Idempotency-Key` & duplicate-file detection, job lifecycle CAS API, outbox relay, inbox/seq event consumer, stale-upload & idempotency-key reaper, streamed error report proxy), and production-ready multi-stage Dockerfiles + full `docker-compose.yml` one-command local run.

### In Scope

| Ticket | Area | Summary | Mapped ACs |
| --- | --- | --- | --- |
| `P3-01` (`z8qgvcru1g`) | Identity Service | `POST /oauth/token` (`client_credentials`, form/JSON or HTTP Basic Auth), bcrypt hashed secrets in `identity.oauth_clients`, `jose` RS256 JWT with `kid` + short TTL + scopes, `GET /.well-known/jwks.json`, demo client seed from env | AC-1, AC-2, AC-3 |
| `P3-02` (`z8qgvcru1h`) | Shared Auth Guard | `libs/common/src/auth`: `JwtAuthGuard` using `jose` `createRemoteJWKSet` (cached), `@Scopes(...)`, `@Public()`, `@CurrentPrincipal()`, 401/403 RFC 9457 responses, `client_id` exposed as `uploaded_by`, enabled by default (`AUTH_DISABLED` test-only and rejected in production) | AC-4, AC-5 |
| `P3-03` (`z8qgvcru1j`) | Streaming Upload | `POST /v1/imports` multipart field `file`: `busboy` → SHA-256 + byte counter + magic-byte sniff → `@aws-sdk/lib-storage` `Upload` to `imports/{jobId}/source`; 415 unsupported media, 413 > `MAX_FILE_SIZE` (abort + delete partial object), per-client 429 rate limiting (`application/problem+json`) | AC-6, AC-7, AC-8, AC-9 |
| `P3-04` (`z8qgvcru1k`) | Idempotency, Duplicate & Outbox | `Idempotency-Key` (`UNIQUE (uploaded_by, idempotency_key)`): same key + same checksum → `200` + `Idempotent-Replayed: true`, different checksum → `422`, still `UPLOADING` → `409`; file duplicate check under `pg_advisory_xact_lock(hashtext(checksum))` (incl. `FAILED` with rows) → `201 AWAITING_CONFIRMATION` + `duplicateOf`; else `202 QUEUED` + deterministic `uuidv5` command in `import.outbox` in same tx; wire shared `OutboxRelay` (`schema: 'import'`) | AC-10, AC-11, AC-12, AC-13 |
| `P3-05` (`z8qgvcru1m`) | Job Lifecycle API | `GET /v1/imports/:id`, `POST /v1/imports/:id/confirm`, `POST /v1/imports/:id/cancel`, `POST /v1/imports/:id/retry`; domain state machine + CAS SQL updates; idempotent repeats; strict `uploaded_by` owner isolation (`404` for non-owners) | AC-14, AC-15, AC-16, AC-17 |
| `P3-06` (`z8qgvcru1n`) | Event Consumer | Consume `import.events.import-service.q`; single tx `INSERT INTO import.inbox ... ON CONFLICT DO NOTHING` + `seq > last_event_seq` guard; apply progressed/completed/failed (including `valid_rows`/`invalid_rows` on failed); ack after commit | AC-18, AC-19 |
| `P3-07` (`z8qgvcru1p`) | Reaper | Periodic job (multi-replica safe via advisory lock + `SKIP LOCKED`): `UPLOADING` older than `UPLOAD_TIMEOUT` → `FAILED` (`UPLOAD_ABORTED`) + delete partial S3 object; `idempotency_key` older than `IDEMPOTENCY_TTL` (24h) → `NULL` | AC-20, AC-21 |
| `P3-08` (`z8qgvcru1q`) | Error Report Proxy | `GET /v1/imports/:id/errors` proxies Processing internal HTTP with `X-Internal-Token`; paged JSON (`?cursor=&limit=`) and streamed CSV (`?format=csv`) with columns `date,content,amount,type,error_codes,error_message`, raw `amount`, formula-injection `'` guard on `content` starting with `= + - @`, `Content-Disposition: attachment` | AC-22, AC-23 |
| `P3-09` (`z8qgvcru1r`) | Dockerfiles & Compose | Multi-stage Node 24 non-root Dockerfiles for `identity-service`, `import-service`, `processing-service`; all 3 wired into `docker-compose.yml` (`identity:3001`, `import:3002`, `processing:3003` internal-only) with `/health/ready` healthchecks and `migrate` dependency; updated `.env.example` | AC-24, AC-25 |

### Out of Scope
- Phase 4 deliverables: `scripts/demo.sh`, `scripts/generate-sample.ts`, 1M-row benchmark, README rewrite, Mermaid diagrams.
- Phase 5–6 deliverables: Terraform modules, GitHub Actions CI, Prometheus metrics, presigned multipart upload.
- Any modification to `processing-service` domain validation or batch writing logic (except adding `apps/processing-service/Dockerfile` and verifying it runs in `docker-compose.yml`).
- Any cross-schema DB queries (strict isolation: `identity_svc` → `identity`, `import_svc` → `import`, `ledger_svc` → `ledger`).

---

## 2. Acceptance Criteria

### Identity Service (`P3-01`)
- **AC-1 (Token issuance & JWKS verification)**:
  - **Given** a seeded active OAuth client (`demo-client`) in `identity.oauth_clients` with a bcrypt-hashed secret and scopes `['imports:write', 'imports:read']`
  - **When** a client sends `POST /oauth/token` with `grant_type=client_credentials` using either `application/x-www-form-urlencoded` body credentials or HTTP Basic Auth
  - **Then** the service returns `200 OK` with `{ access_token, token_type: 'Bearer', expires_in, scope }`, the JWT header carries `alg: 'RS256'` and `kid`, the claims contain `sub`, `client_id`, `scope`, `iss`, `aud`, `iat`, `exp`, `jti`, and the token verifies cleanly against the public JWK returned by `GET /.well-known/jwks.json`.
- **AC-2 (Invalid credentials, grant type, and unauthorized scope)**:
  - **Given** `identity-service` is running
  - **When** a request sends wrong `client_secret`, unknown `client_id`, inactive client, missing credentials, unsupported `grant_type`, or requests a scope not granted to the client
  - **Then** wrong/unknown/inactive/missing credentials return `401 Unauthorized` (`application/problem+json`), unsupported `grant_type` or disallowed scope returns `400 Bad Request` (`application/problem+json`), and no secret or hash is logged.
- **AC-3 (Idempotent demo client seeding)**:
  - **Given** `DEMO_CLIENT_ID`, `DEMO_CLIENT_SECRET`, and `DEMO_CLIENT_SCOPES` configured in env
  - **When** the seed routine runs twice (via `identity-service` startup in non-production or `scripts/seed-identity.ts`)
  - **Then** `identity.oauth_clients` has exactly one active row for `DEMO_CLIENT_ID` with a valid bcrypt hash (`$2a$` or `$2b$`) that authenticates via `POST /oauth/token`.

### Shared Auth Guard (`P3-02`)
- **AC-4 (JWT verification & scope enforcement)**:
  - **Given** a NestJS controller protected by `JwtAuthGuard` and `@Scopes('imports:write')` wired to a JWKS endpoint
  - **When** requests arrive with (a) no `Authorization` header, (b) malformed/invalid-signature JWT, (c) expired JWT, (d) valid JWT missing `imports:write` (has only `imports:read`), or (e) valid JWT with `imports:write`
  - **Then** (a), (b), (c) return `401 Unauthorized` (`application/problem+json`), (d) returns `403 Forbidden` (`application/problem+json`), and (e) returns `200 OK` with `principal.clientId` extracted into the controller.
- **AC-5 (Auth enabled by default & production guardrail)**:
  - **Given** `JwtAuthGuard` configuration
  - **When** `AUTH_DISABLED` is omitted, auth is enforced; when `NODE_ENV=production` and `AUTH_DISABLED=true`, startup config validation fails fast. Routes marked `@Public()` (e.g., `/health/live`, `/health/ready`) bypass JWT verification.

### Streaming Upload & Guardrails (`P3-03`)
- **AC-6 (Streaming upload to S3 with SHA-256)**:
  - **Given** an authenticated client with `imports:write` scope and a valid CSV or XLSX multipart upload (`field = file`)
  - **When** `POST /v1/imports` streams the file through `busboy` → SHA-256 + byte counter → `@aws-sdk/lib-storage` `Upload`
  - **Then** the exact file bytes exist in S3 at `imports/{jobId}/source`, `import.jobs.checksum` equals the 64-char hex SHA-256 of the file, `import.jobs.file_size` equals the exact byte count, and `import.jobs.uploaded_by` equals `principal.clientId`.
- **AC-7 (Magic-byte rejection -> 415)**:
  - **Given** an authenticated client uploading a non-CSV/non-XLSX file (e.g., legacy `.xls` magic bytes `D0 CF 11 E0 A1 B1 1A E1`, PDF `%PDF-1.7`, or binary NUL payload) even if named `fake.csv` or `fake.xlsx`
  - **When** `POST /v1/imports` inspects the opening stream bytes
  - **Then** the request returns `415 Unsupported Media Type` (`application/problem+json`), no job remains in `UPLOADING` or `QUEUED`, and no partial object remains in S3.
- **AC-8 (MAX_FILE_SIZE guardrail -> 413)**:
  - **Given** `MAX_FILE_SIZE` configured (e.g., 1024 bytes in test) and a streaming upload exceeding `MAX_FILE_SIZE`
  - **When** `POST /v1/imports` streams the upload
  - **Then** the upload aborts immediately upon crossing the limit, returns `413 Payload Too Large` (`application/problem+json`), cleans up the partial S3 object, and leaves no `UPLOADING` or `QUEUED` job.
- **AC-9 (Per-client rate limiting -> 429)**:
  - **Given** a client hitting `POST /v1/imports` beyond `RATE_LIMIT_MAX` requests within `RATE_LIMIT_WINDOW_MS`
  - **When** the `(RATE_LIMIT_MAX + 1)`-th request arrives for that `client_id`
  - **Then** it returns `429 Too Many Requests` (`application/problem+json`) with a `Retry-After` header, while a different `client_id` is unaffected.

### Idempotency-Key, Duplicate Detection & Outbox (`P3-04`)
- **AC-10 (Idempotency-Key replay, mismatch 422, and in-progress 409)**:
  - **Given** an authenticated client uploading a file with `Idempotency-Key: <key>`
  - **When** (a) the same key is sent with the identical file after completion, (b) the same key is sent with a different file content, and (c) the same key is sent while an existing job with that key is still `UPLOADING`
  - **Then** (a) returns `200 OK` with header `Idempotent-Replayed: true` and the original job response without creating a second job or outbox row, (b) returns `422 Unprocessable Entity` (`application/problem+json`), and (c) returns `409 Conflict` (`application/problem+json`).
- **AC-11 (Duplicate file detection -> 201 AWAITING_CONFIRMATION)**:
  - **Given** a file checksum already imported by an earlier job in status `QUEUED`, `PROCESSING`, `COMPLETED`, `COMPLETED_WITH_ERRORS`, or `FAILED` with `valid_rows > 0 OR invalid_rows > 0`
  - **When** the same file is uploaded again (with a different or no `Idempotency-Key`)
  - **Then** a new job is created in status `AWAITING_CONFIRMATION` with `duplicate_of` referencing the earlier job, no outbox command is written, and the response is `201 Created` matching `DuplicateWarningDto` (`{ jobId, status: 'AWAITING_CONFIRMATION', message, duplicateOf: { jobId, fileName, validRows } }`).
- **AC-12 (Concurrent identical uploads serialized via advisory lock)**:
  - **Given** two simultaneous `POST /v1/imports` requests uploading the exact same never-before-seen file (with distinct or absent `Idempotency-Key`)
  - **When** both finalize concurrently under `pg_advisory_xact_lock(hashtext(checksum))`
  - **Then** exactly one returns `202 Accepted` (`QUEUED`, with 1 outbox command) and the other returns `201 Created` (`AWAITING_CONFIRMATION`, with `duplicateOf.jobId` pointing to the first job and 0 outbox commands).
- **AC-13 (Atomic outbox enqueue + OutboxRelay publication)**:
  - **Given** a new non-duplicate file upload
  - **When** the upload finalizes
  - **Then** `import.jobs` (`QUEUED`) and `import.outbox` (`id = commandMessageId(jobId, 'import.process.requested', 1)`, `routing_key = 'import.process.requested'`, valid `ProcessRequestedEnvelope`) are committed in the same DB transaction, and the wired `OutboxRelay` (`schema: 'import'`) publishes the command to `import.commands` and stamps `published_at`.

### Job Lifecycle API (`P3-05`)
- **AC-14 (Get job status & owner isolation)**:
  - **Given** a job uploaded by `client-a`
  - **When** `client-a` calls `GET /v1/imports/:id` with `imports:read` vs `client-b` calling `GET /v1/imports/:id` or a non-existent UUID
  - **Then** `client-a` receives `200 OK` with `JobStatusDto`, while `client-b` and unknown UUIDs receive `404 Not Found` (`application/problem+json`). Invalid UUID returns `400 Bad Request`.
- **AC-15 (Confirm duplicate job — CAS + idempotent)**:
  - **Given** a job in `AWAITING_CONFIRMATION` owned by `client-a`
  - **When** `POST /v1/imports/:id/confirm` is called twice
  - **Then** the first call transitions `AWAITING_CONFIRMATION -> QUEUED` via CAS, inserts 1 deterministic `import.process.requested` (`attempt: 1`) outbox row in the same tx, and returns `202 Accepted`; the second call returns `200 OK` with current state and writes no extra outbox row. Calling `confirm` on `CANCELLED` or `FAILED` returns `409 Conflict`.
- **AC-16 (Cancel duplicate job — CAS + idempotent)**:
  - **Given** a job in `AWAITING_CONFIRMATION` owned by `client-a`
  - **When** `POST /v1/imports/:id/cancel` is called twice
  - **Then** the first call transitions `AWAITING_CONFIRMATION -> CANCELLED` via CAS and returns `200 OK`; the second call returns `200 OK` with `status: 'CANCELLED'`. Calling `cancel` on `QUEUED`, `PROCESSING`, `COMPLETED`, or `FAILED` returns `409 Conflict`.
- **AC-17 (Retry FAILED job — CAS + attempt increment + idempotent)**:
  - **Given** a job in `FAILED` (with a completed upload, i.e. `failure_reason !== 'UPLOAD_ABORTED'`) at `attempt = 1`
  - **When** `POST /v1/imports/:id/retry` is called twice
  - **Then** the first call transitions `FAILED -> QUEUED` with `attempt = 2`, `failure_reason = null`, `completed_at = null`, inserts a new outbox command with `id = commandMessageId(jobId, 'import.process.requested', 2)` in the same tx, and returns `202 Accepted`; repeating while `QUEUED`/`PROCESSING` at `attempt >= 2` returns `200 OK` without duplicating commands. Calling `retry` on `COMPLETED`, `CANCELLED`, `AWAITING_CONFIRMATION`, or `UPLOAD_ABORTED` returns `409 Conflict`.

### Event Consumer (`P3-06`)
- **AC-18 (Inbox deduplication & event application including FAILED row counts)**:
  - **Given** a `QUEUED` job in `import.jobs` and RabbitMQ delivering `import.process.progressed` (`seq=10`), duplicate `import.process.progressed` (same `messageId`), and `import.process.completed` (`seq=11`) or `import.process.failed` (`seq=11`, `validRows=5`, `invalidRows=2`, `failureReason='DELIVERY_LIMIT_EXCEEDED'`)
  - **When** `EventsConsumer` processes each message
  - **Then** duplicate `messageId` is ignored via `import.inbox` PK without re-updating `import.jobs`, `completed` sets `status`, counters, `last_event_seq`, and `completed_at`, and `failed` persists `status='FAILED'`, `failure_reason`, `completed_at`, AND final `valid_rows`/`invalid_rows` so `P3-04` duplicate detection sees jobs that wrote rows.
- **AC-19 (Monotonic `seq` ordering prevents regressions)**:
  - **Given** a job already updated to `last_event_seq = 20` (`COMPLETED`)
  - **When** a late/out-of-order `import.process.progressed` event with a new `messageId` and `seq = 15` arrives
  - **Then** the `messageId` is recorded in `import.inbox`, the message is acked, and `import.jobs` remains `COMPLETED` with `last_event_seq = 20` and unchanged counters.

### Reaper (`P3-07`)
- **AC-20 (Stale UPLOADING cleanup)**:
  - **Given** a job in `status = 'UPLOADING'` whose `updated_at` is older than `UPLOAD_TIMEOUT_MS` and whose partial object exists in S3 at `imports/{jobId}/source`, plus a fresh `UPLOADING` job younger than `UPLOAD_TIMEOUT_MS`
  - **When** the reaper executes one sweep
  - **Then** the stale job transitions to `FAILED` with `failure_reason = 'UPLOAD_ABORTED'`, `idempotency_key = NULL`, `completed_at` set, and its S3 object is deleted; the fresh `UPLOADING` job is untouched.
- **AC-21 (24-hour idempotency key expiry)**:
  - **Given** a finalized job with `idempotency_key` whose `created_at` is older than `IDEMPOTENCY_TTL_MS` (default 24h) and a recent finalized job younger than `IDEMPOTENCY_TTL_MS`
  - **When** the reaper executes one sweep
  - **Then** the expired job has `idempotency_key` set to `NULL` (allowing key reuse, while file checksum duplicate check still applies), and the recent job retains its `idempotency_key`.

### Error Report Proxy (`P3-08`)
- **AC-22 (Paged JSON error proxy & owner isolation)**:
  - **Given** a job owned by `client-a` with error rows stored in `ledger.row_errors` served by `processing-service`
  - **When** `client-a` calls `GET /v1/imports/:id/errors?limit=2` and follows `nextCursor`
  - **Then** `import-service` forwards `X-Internal-Token` to `processing-service`, returns `200 OK` `{ jobId, items, limit, nextCursor }` with deterministic `(sheetNo, rowNo)` order, and returns `404 Not Found` if called by `client-b`.
- **AC-23 (Streamed CSV error report with formula-injection guard & round-trip compatibility)**:
  - **Given** error rows containing `content` starting with `=SUM(A1:A2)`, `+1+1`, `-2+3`, `@cmd`, quotes/commas, and `amount` values `+100.000` / `-50.000`
  - **When** `client-a` calls `GET /v1/imports/:id/errors?format=csv`
  - **Then** the response has `Content-Type: text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="errors-<jobId>.csv"`, streams header `date,content,amount,type,error_codes,error_message`, prefixes `'` to `content` cells starting with `=`, `+`, `-`, or `@`, preserves `amount` raw text (`+100.000`, `-50.000`) without adding `'`, and outputs semicolon-joined `error_codes` and `error_message`.

### Dockerfiles & One-Command Stack (`P3-09`)
- **AC-24 (Multi-stage non-root Docker builds)**:
  - **Given** `apps/identity-service/Dockerfile`, `apps/import-service/Dockerfile`, and `apps/processing-service/Dockerfile`
  - **When** `docker compose build` runs
  - **Then** all 3 service images build cleanly on Node 24 Alpine, run as non-root `USER node`, and `docker-compose.yml` exposes `identity-service` (`127.0.0.1:3001`), `import-service` (`127.0.0.1:3002`), and keeps `processing-service` (`3003`) internal-only with no published host port.
- **AC-25 (End-to-end one-command stack health & flow)**:
  - **Given** `docker-compose.yml` and `.env.example` with all Phase 3 env vars documented
  - **When** `docker compose up --build -d --wait` runs
  - **Then** all services (`postgres`, `rabbitmq`, `seaweedfs`, `migrate`, `identity-service`, `import-service`, `processing-service`) become healthy (`/health/ready` 200 on `:3001` and `:3002`), and an end-to-end HTTP flow (token → upload CSV with valid+invalid rows → poll `COMPLETED_WITH_ERRORS` → download CSV error report → duplicate upload `201` → confirm `202` → `COMPLETED_WITH_ERRORS`) succeeds against the running containers.

---

## 3. Contracts

### 3.1 Identity Service API (`:3001`)
- `POST /oauth/token` (public):
  - Accepts `application/x-www-form-urlencoded` or `application/json`.
  - Client credentials from `Authorization: Basic <base64(client_id:client_secret)>` OR body `client_id` + `client_secret` (if both provided, Basic Auth takes precedence or must match; rejecting mismatched dual credentials with `400`).
  - Required: `grant_type=client_credentials`. Optional: `scope` (space-delimited).
  - `200 OK`: `{ "access_token": "<jwt>", "token_type": "Bearer", "expires_in": 900, "scope": "imports:write imports:read" }` with `Cache-Control: no-store`, `Pragma: no-cache`.
  - Errors (`application/problem+json`): `401` invalid/missing/inactive client; `400` unsupported grant_type or invalid_scope.
- `GET /.well-known/jwks.json` (public):
  - `200 OK`: `{ "keys": [{ "kty": "RSA", "use": "sig", "alg": "RS256", "kid": "...", "n": "...", "e": "..." }] }` with `Cache-Control: public, max-age=300`.
- `GET /health/live`, `GET /health/ready` (public): Postgres `identity` pool readiness check.

### 3.2 Import Service API (`:3002`)
All `/v1/*` routes require `Authorization: Bearer <jwt>` verified via `JWKS_URI`.
- `POST /v1/imports` (`@Scopes('imports:write')`):
  - Headers: `Content-Type: multipart/form-data`, optional `Idempotency-Key` (1–128 printable non-whitespace ASCII chars), optional `X-Correlation-Id`.
  - Multipart field: `file` (CSV UTF-8 or XLSX ZIP).
  - Responses: `202` `JobStatusDto`, `201` `DuplicateWarningDto`, `200` replay + `Idempotent-Replayed: true`, `400` missing `file`/bad header, `401`/`403` auth, `409` idempotency in-progress, `413` > `MAX_FILE_SIZE`, `415` unsupported media/magic bytes, `422` idempotency key checksum mismatch, `429` rate limit + `Retry-After`.
- `GET /v1/imports/:id` (`@Scopes('imports:read')`): `200` `JobStatusDto` | `400` | `404`.
- `POST /v1/imports/:id/confirm` (`@Scopes('imports:write')`): `202` `JobStatusDto` (transitioned) | `200` `JobStatusDto` (idempotent repeat) | `404` | `409`.
- `POST /v1/imports/:id/cancel` (`@Scopes('imports:write')`): `200` `JobStatusDto` | `404` | `409`.
- `POST /v1/imports/:id/retry` (`@Scopes('imports:write')`): `202` `JobStatusDto` (transitioned, `attempt + 1`) | `200` `JobStatusDto` (idempotent repeat) | `404` | `409`.
- `GET /v1/imports/:id/errors` (`@Scopes('imports:read')`):
  - Default / `?format=json`: `?cursor=&limit=` → `200` `{ jobId, items, limit, nextCursor }` | `400` | `404` | `502`.
  - `?format=csv`: `200` `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="errors-<jobId>.csv"` | `404` | `502`.

### 3.3 New Environment Variables (`.env.example`)
- Identity: `JWT_PRIVATE_KEY_PEM` (optional in dev/test; required in prod), `JWT_KEY_ID=bankrec-key-1`, `JWT_ISSUER=bankrec-identity`, `JWT_AUDIENCE=bankrec-api`, `JWT_TTL_SECONDS=900`, `DEMO_CLIENT_ID=demo-client`, `DEMO_CLIENT_SECRET=demo-secret-change-me`, `DEMO_CLIENT_SCOPES=imports:write imports:read`, `BCRYPT_COST=10`.
- Import: `JWKS_URI=http://127.0.0.1:3001/.well-known/jwks.json` (in compose: `http://identity-service:3001/.well-known/jwks.json`), `JWT_ISSUER=bankrec-identity`, `JWT_AUDIENCE=bankrec-api`, `AUTH_DISABLED=false`, `PROCESSING_SERVICE_URL=http://127.0.0.1:3003` (in compose: `http://processing-service:3003`), `MAX_FILE_SIZE=524288000`, `RATE_LIMIT_MAX=60`, `RATE_LIMIT_WINDOW_MS=60000`, `UPLOAD_TIMEOUT_MS=1800000`, `IDEMPOTENCY_TTL_MS=86400000`, `REAPER_INTERVAL_MS=60000`.

---

## 4. Verification Matrix

| AC | Layer | Target Test File / Command | Assertion Focus |
| --- | --- | --- | --- |
| AC-1 | integration | `tests/p3-import-identity/identity.integration.spec.ts` | Form + Basic Auth token issuance, RS256 `kid`, JWKS verification |
| AC-2 | integration | `tests/p3-import-identity/identity.integration.spec.ts` | 401 bad/missing/inactive creds, 400 bad grant_type & invalid_scope |
| AC-3 | integration | `tests/p3-import-identity/identity.integration.spec.ts` | Idempotent seed creates single bcrypt-hashed client, authenticates |
| AC-4 | unit | `libs/common/src/__tests__/jwt-auth.guard.spec.ts` | 401 missing/bad/expired JWT, 403 missing scope, 200 principal.clientId |
| AC-5 | unit | `libs/common/src/__tests__/jwt-auth.guard.spec.ts` | Default auth enabled, `@Public()` bypass, `AUTH_DISABLED` rejected in prod |
| AC-6 | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Streaming CSV+XLSX upload → S3 object + SHA-256 + fileSize + uploadedBy |
| AC-7 | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Magic-byte `.xls`/PDF/binary → 415, no S3 object, no job row |
| AC-8 | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Stream exceeding `MAX_FILE_SIZE` → 413, partial S3 object deleted |
| AC-9 | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Exceeding `RATE_LIMIT_MAX` → 429 + `Retry-After`; other client succeeds |
| AC-10 | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Same key+file → 200 `Idempotent-Replayed: true`; diff file → 422; UPLOADING → 409 |
| AC-11 | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Duplicate checksum (incl. FAILED w/ rows) → 201 `AWAITING_CONFIRMATION` + `duplicateOf` |
| AC-12 | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Concurrent identical uploads → 1x 202 `QUEUED`, 1x 201 `AWAITING_CONFIRMATION` |
| AC-13 | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Atomic `import.outbox` `uuidv5` row + `OutboxRelay` publish to RabbitMQ |
| AC-14 | integration | `tests/p3-import-identity/lifecycle-events.integration.spec.ts` | `GET /v1/imports/:id` owner 200 vs non-owner 404 vs bad UUID 400 |
| AC-15 | integration | `tests/p3-import-identity/lifecycle-events.integration.spec.ts` | `confirm` CAS `AWAITING_CONFIRMATION -> QUEUED` + idempotent repeat + 409 |
| AC-16 | integration | `tests/p3-import-identity/lifecycle-events.integration.spec.ts` | `cancel` CAS `AWAITING_CONFIRMATION -> CANCELLED` + idempotent repeat + 409 |
| AC-17 | integration | `tests/p3-import-identity/lifecycle-events.integration.spec.ts` | `retry` CAS `FAILED -> QUEUED` (`attempt+1`, new cmd id) + idempotent + 409 |
| AC-18 | integration | `tests/p3-import-identity/lifecycle-events.integration.spec.ts` | Inbox dedupe + progressed/completed/failed (with valid/invalid rows) |
| AC-19 | integration | `tests/p3-import-identity/lifecycle-events.integration.spec.ts` | Out-of-order `seq <= last_event_seq` ignored without regressing status/counts |
| AC-20 | integration | `tests/p3-import-identity/reaper-errors.integration.spec.ts` | Stale `UPLOADING` → `FAILED(UPLOAD_ABORTED)` + S3 delete; fresh untouched |
| AC-21 | integration | `tests/p3-import-identity/reaper-errors.integration.spec.ts` | Expired `idempotency_key` (>24h) → `NULL`; recent untouched |
| AC-22 | integration | `tests/p3-import-identity/reaper-errors.integration.spec.ts` | Paged JSON proxy via `X-Internal-Token` + cursor pagination + non-owner 404 |
| AC-23 | unit + integration | `apps/import-service/src/application/__tests__/csv-report.transform.spec.ts` & `reaper-errors.integration.spec.ts` | CSV headers, formula-injection `'` guard on `content`, raw `amount`, attachment header |
| AC-24 | cli | `docker compose build` & `docker compose config` | 3 multi-stage Node 24 non-root images build; processing has no host port |
| AC-25 | cli | `docker compose up --build -d --wait` + end-to-end HTTP smoke check | All services healthy + full token→upload→errors CSV→duplicate→confirm flow |

---

## 5. Preservation ACs (Regression Guard)
- All 21 existing test suites (52 tests) from Phases 1 and 2 continue to pass unchanged (`pnpm test --runInBand`).
- `libs/common` exports remain strictly backward compatible with `apps/processing-service`.

---

## 6. Assumptions

| ID | Assumption | Impact | Decided By |
| --- | --- | --- | --- |
| A-1 | Use `bcryptjs` (pure JS bcrypt, default cost 10) for hashing client secrets in `identity.oauth_clients` so `node:24-alpine` builds require no native C++ toolchain. | low | auto |
| A-2 | When `JWT_PRIVATE_KEY_PEM` is omitted in `development`/`test`, `identity-service` generates an ephemeral 2048-bit RSA keypair on startup (logging a warning); in `production`, `JWT_PRIVATE_KEY_PEM` is strictly required and startup fails if absent. | low | auto |
| A-3 | `identity-service` idempotently seeds the demo OAuth client on startup when `DEMO_CLIENT_ID` and `DEMO_CLIENT_SECRET` are set (in non-production), and `scripts/seed-identity.ts` provides a standalone CLI seeder too. | low | auto |
| A-4 | `import-service` ensures the configured S3 bucket exists (`HeadBucket` → `CreateBucket` if missing) on startup so fresh `docker compose up --build -d` against SeaweedFS works without manual bucket creation. | low | auto |
| A-5 | Per-client rate limiting on `POST /v1/imports` uses an in-memory fixed/sliding window map keyed by `client_id` with bounded cleanup (`RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS`). | low | auto |
| A-6 | CSV error report joins multiple error codes per row with `;` and messages with `; `, matching RFC 4180 quoting and `date,content,amount,type,error_codes,error_message` column order. | low | auto |

---

## 7. Spec Lint

| # | Check | Result |
| --- | --- | --- |
| L1 | Every In Scope item maps to ≥ 1 AC | PASS (all 9 tickets `P3-01`..`P3-09` mapped to AC-1..AC-25) |
| L2 | Every AC has concrete, observable Given/When/Then | PASS |
| L3 | Error/edge & auth coverage for every new entry point | PASS (400/401/403/404/409/413/415/422/429 covered) |
| L4 | Bug-fix reproduction ACs (N/A for greenfield phase) | PASS (N/A) |
| L5 | Preservation ACs included | PASS (§5) |
| L6 | Every AC in Verification Matrix with layer, file, focus | PASS (AC-1..AC-25) |
| L7 | Contracts concrete (fields, types, status codes) | PASS (§3) |
| L8 | `security_signals` explicitly set | PASS (`Auth`, `Public API`, `PII`, `Sensitive Data`, `File Upload`, `Multi-client Ownership Isolation`) |
| L9 | No AC conflicts with Out of Scope or another AC | PASS |
| L10 | Assumptions classified; 0 open high-impact assumptions | PASS (6 low-impact, 0 high-impact) |
