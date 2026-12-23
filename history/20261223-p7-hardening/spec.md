---
feature: "p7-hardening"
title: "Phase 7 — Reliability, Security & Release Hardening (All 20 Tickets: Waves 1–3)"
status: "approved"
created_at: "2026-12-23"
source_type: "clickup"
source_id: "1100320000236298"
source_url: "https://app.clickup.com/1100320000031059/v/l/li/1100320000236298"
security_signals:
  - "auth"
  - "pii"
  - "public_api"
change_type: "behavior-change"
---

# Specification: Phase 7 — Reliability, Security & Release Hardening (Waves 1–3)

## 1. Problem & Goal

- **Problem**: A senior source review of `f66bc3a` against `docs/instruction.md` identified 20 reliability, parsing, security, contract, and deployment gaps spanning job lease recovery, repeated graceful shutdowns, AMQP consumer reconnection, attempt fencing, Excel 1904 date systems, multi-sheet XLSX header preflight, UTF-8 NDJSON streaming, host dev `.env` bootstrapping, ECS S3 task roles & migration TLS, CSV formula injection guards, cross-client duplicate warning documentation, SeaweedFS authentication, Terraform PR plan OIDC trust, non-local service TLS, multi-replica upload/token/CSV resource bounds, HTTP idempotency/lifecycle/error-page DTO alignment, retryable S3 upload cleanup, XLSX multi-sheet metadata overhead, AWS rollout workflow/backend wiring, and ExcelJS transitive `uuid@8.3.2` advisory `GHSA-w5hq-g745-h8pq`.
- **Goal**: Remediate all 20 ClickUp Phase 7 tickets (`P7-01` through `P7-20`, with `P7-02` merged into `P7-01` and honoring all 23/12 second-review comments, including rewritten scopes for `P7-06`, `P7-10`, and `P7-11`) while preserving at-least-once delivery with idempotent processing, strict per-schema DB isolation, and zero regressions.
- **Target Users / Callers**: OAuth2 API clients (`imports:write`, `imports:read`), local/VPS/AWS operators, CI/CD pipelines, and BankRec internal services (`identity-service`, `import-service`, `processing-service`, `migrate`).

## 2. Scope & Non-Goals

### In Scope
- **Wave 1 (T1 Submission Hardening)**:
  1. `P7-01` + `P7-02`: Durable processing lease sweeper (`LeaseRecovery`), re-arming deterministic resume outbox (`ON CONFLICT (id) DO UPDATE SET published_at = NULL`), shutdown-aware transient error disposition without explicit NACK, and `docs/instruction.md` §3.3 & §5 updates.
  2. `P7-03`: Automatic AMQP connection/channel reconnection with consumer re-registration (preserving prefetch & handlers), shutdown cancellation, and consumer-aware `/health/ready`.
  3. `P7-06`: Preflight every non-blank XLSX worksheet header before yielding rows (fail whole file with `INVALID_HEADER` and 0 rows committed); preserve skipping fully blank worksheets.
  4. `P7-07`: Incremental `StringDecoder('utf8')` with `_flush` in `NdjsonToCsvReportTransform` to preserve Vietnamese multibyte characters across chunk boundaries.
  5. `P7-08`: Host development mode (`README` Path B) loads `.env` before Nest `EnvConfigModule` validation (`--env-file-if-exists=../../.env`) while explicit process env overrides `.env`.
  6. `P7-10`: Field-specific CSV spreadsheet text guard (`date`, `type`, `content` including `\t`/`\r`, and non-literal `amount`), preserving signed/unsigned VND literals (`^[+-]?(\d{1,3}(\.\d{3})+|\d+)$`) verbatim, plus `domain/content.ts` & `docs/instruction.md` §6.1/§7 & `README.md` updates.
- **Wave 2 (Reliability, Contracts & Security Buffer)**:
  7. `P7-04`: Attempt-aware CAS fencing in `acquireLease`, `markFailedFromDlq`, and `import.applyProcessingEvent`.
  8. `P7-05`: Support both Excel 1900 and 1904 date systems for numeric serials and native date cells in `xlsx.parser.ts` and `domain/date.ts`, plus `README.md` §2 Assumptions note.
  9. `P7-09`: Optional static S3 credentials (default AWS SDK credential chain for ECS Task Roles; reject incomplete pairs; require explicit creds when `S3_ENDPOINT` is set) and verified PostgreSQL TLS (`POSTGRES_SSL=true`, optional `POSTGRES_SSL_CA_PATH`, `rejectUnauthorized: true`) in `scripts/migrate.ts` and all 3 services.
  10. `P7-11` *(PO decision by user)*: Keep current `duplicateOf` fields (`jobId`, `fileName`, `validRows`), document uploader-scoped `404` lookup in `docs/instruction.md` §7, and cover same-client & cross-client warning/replay/lookup in integration tests.
  11. `P7-15`: Shared PostgreSQL-backed per-client upload rate limiter in `import` schema for multi-replica quota enforcement (`429` + `Retry-After`), bounded token-issuance policy (`POST /oauth/token` rate limit & credential length cap), and CSV per-record (`max_record_size`) + batch byte budget (`BATCH_MAX_BYTES`).
  12. `P7-16` *(user decision: keep ASCII <= 128 compat)*: Document `Idempotency-Key` compatibility, include `FAILED` in `isConfirmIdempotent` per §5.1 rule 6, align cursor-paged error DTO in `@bankrec/contracts` (`CursorPagedErrorRowsDtoSchema`), and include source `fileName` in JSON error-page responses.
  13. `P7-17` *(user approved new import migration)*: Forward-compatible migration `apps/import-service/migrations/002_upload_cleanup_and_rate_limits.sql` adding `import.object_cleanups` & `import.upload_rate_limits`; durable retryable S3 cleanup intents in reaper & upload failure paths; reconcile committed job state before deleting source objects on ambiguous finalization failure.
- **Wave 3 (Infrastructure, Performance & Dependency Hardening)**:
  14. `P7-12`: Pin SeaweedFS container image (no `:latest`), fail-closed SeaweedFS S3 identity config with least-privilege `import` (read/write/delete) and `processing` (read/list) identities in `docker-compose.yml`, `.env.example`, and `infra/terraform/modules/runtime_docker/main.tf`, plus docs.
  15. `P7-13`: Keep untrusted PR Terraform checks credentialless (no AWS OIDC); restrict credentialed Terraform plan to trusted `workflow_dispatch` with per-environment OIDC plan roles (`environment:<env>-plan`), scoped state keys, and least-privilege describe/list read policy (no blanket `ReadOnlyAccess`).
  16. `P7-14`: Verified non-local service TLS configuration in `runtime_docker` (VPS internal TLS option), `aws_app` (ECS Service Connect TLS support + trust boundary docs), `docs/instruction.md` §11, `docs/vps-dev-deployment.md`, `.env.example`, and verified HTTPS client tests.
  17. `P7-18`: Parse XLSX workbook metadata (`workbook.xml`, `sharedStrings.xml`, `styles.xml`) once per workbook instead of reparsing per sheet twice, keeping streaming/ZIP limits/sheet order/resume intact; benchmark multi-sheet shared-string workbook and record measured metrics in `README.md`.
  18. `P7-19`: Parameterized S3 remote state backend (`-backend-config` without `<account-id>` placeholder), separate Terraform provisioning vs rollout OIDC roles in `bootstrap/main.tf` and `deploy-aws.yml`, migration-before-rollout & production approval gate, and rollback docs.
  19. `P7-20`: Resolve `GHSA-w5hq-g745-h8pq` (`exceljs>uuid@8.3.2`) via compatible override (`uuid >= 11.1.1`) verified with `pnpm install --frozen-lockfile`, `pnpm audit --prod` (0 advisories), XLSX parser tests, and deterministic UUIDv5 tests.

### Out of Scope (Non-Goals)
- Applying Terraform against live AWS accounts or remote VPS hosts (remains validate-only).
- Multi-tenant data model redesign or historical data backfill for prior 1904 workbooks.
- Changing GitHub repository visibility or sending submission emails (manual user tasks).

### Scope → AC Traceability
| In Scope Item | Covered by ACs |
| ------------- | -------------- |
| P7-01 / P7-02 Lease recovery & repeat SIGTERM | AC-1, AC-2 |
| P7-03 AMQP consumer reconnection & readiness | AC-3 |
| P7-04 Attempt-fenced commands, DLQ & events | AC-4 |
| P7-05 Excel 1900 & 1904 date systems | AC-5 |
| P7-06 XLSX non-blank worksheet header preflight | AC-6 |
| P7-07 Streamed UTF-8 error CSV decoding | AC-7 |
| P7-08 Host development mode (.env before Nest init) | AC-8 |
| P7-09 ECS S3 task roles & migration TLS | AC-9 |
| P7-10 Field-specific CSV formula guard | AC-10 |
| P7-11 Cross-client duplicate warning metadata & §7 | AC-11 |
| P7-12 SeaweedFS identities & pinned image | AC-12 |
| P7-13 Credentialless PR checks & trusted plan OIDC | AC-13 |
| P7-14 Verified TLS on non-local service links | AC-14 |
| P7-15 Shared upload quota, token guard & CSV byte bounds | AC-15 |
| P7-16 HTTP idempotency, lifecycle & error-page DTO | AC-16 |
| P7-17 Retryable S3 cleanup & finalization reconciliation | AC-17 |
| P7-18 XLSX single-pass metadata & benchmark | AC-18 |
| P7-19 AWS rollout backend wiring & split roles | AC-19 |
| P7-20 Transitive `uuid` advisory (`GHSA-w5hq-g745-h8pq`) | AC-20 |

## 3. Codebase Anchor & Contracts

### Affected Modules / Files
- `libs/contracts/src/dto/error-row.dto.ts` — add `CursorPagedErrorRowsDtoSchema` (`jobId`, `fileName?`, `items`, `limit`, `nextCursor`).
- `libs/common/src/messaging/amqp.adapter.ts`, `libs/common/src/health/health.indicators.ts` — reconnectable AMQP subscriptions & consumer-aware readiness.
- `apps/identity-service/src/{app.module.ts,application/issue-token.use-case.ts,interface/http/token.controller.ts,infrastructure/postgres/pg.pool.ts}` — token rate limit & length cap, verified Postgres TLS CA support, host dev script.
- `apps/import-service/migrations/002_upload_cleanup_and_rate_limits.sql` — `import.object_cleanups` & `import.upload_rate_limits` tables.
- `apps/import-service/src/{app.module.ts,domain/job-state.ts,application/csv-report.transform.ts,application/upload-import.use-case.ts,application/ports/import-job.repository.port.ts,infrastructure/postgres/import-job.repository.ts,infrastructure/postgres/pg.pool.ts,infrastructure/s3/object-storage.ts,infrastructure/http/processing.client.ts,interface/http/imports.controller.ts,interface/http/rate-limiter.ts,interface/jobs/reaper.ts}` — P7-03, P7-04, P7-07, P7-09, P7-10, P7-11, P7-15, P7-16, P7-17.
- `apps/processing-service/src/{app.module.ts,main.ts,domain/content.ts,domain/date.ts,domain/types.ts,application/process-import.use-case.ts,application/resume-command.ts,application/ports/processing-job.repository.port.ts,infrastructure/parsers/csv.parser.ts,infrastructure/parsers/xlsx.parser.ts,infrastructure/parsers/file-type.ts,infrastructure/postgres/processing-job.repository.ts,infrastructure/postgres/pg.pool.ts,infrastructure/s3/object-reader.ts,interface/consumers/process-command.consumer.ts,interface/lease-recovery.ts}` — P7-01, P7-02, P7-03, P7-04, P7-05, P7-06, P7-08, P7-09, P7-10, P7-15, P7-18.
- `scripts/migrate.ts` — verified `POSTGRES_SSL` + optional `POSTGRES_SSL_CA_PATH`.
- `docker-compose.yml`, `.env.example`, `docker/seaweedfs/*`, `infra/terraform/**`, `.github/workflows/{terraform-plan.yml,deploy-aws.yml,ci.yml}` — P7-09, P7-12, P7-13, P7-14, P7-19.
- `package.json`, `pnpm-lock.yaml` — P7-20 scoped `exceljs>uuid` override.
- `docs/instruction.md`, `docs/vps-dev-deployment.md`, `README.md` — aligned contracts, assumptions, benchmarks, runbooks.

### Data / API / UI Contracts
- **Error page JSON (`GET /v1/imports/:id/errors?format=json`)**:
  ```json
  { "jobId": "<uuid>", "fileName": "statement.csv", "items": [ErrorRowDto], "limit": 100, "nextCursor": "<opaque|null>" }
  ```
- **Lifecycle confirm (`POST /v1/imports/:id/confirm`)**: `AWAITING_CONFIRMATION -> 202 QUEUED`; already `QUEUED | PROCESSING | COMPLETED | COMPLETED_WITH_ERRORS | FAILED -> 200` current state; `CANCELLED | UPLOADING -> 409`.
- **Rate limits (`POST /v1/imports`, `POST /oauth/token`)**: HTTP `429 application/problem+json` with `Retry-After` header when client/caller exceeds window quota.
- **Migration `002_upload_cleanup_and_rate_limits.sql`**: Forward-only tables in `import` schema (`import.object_cleanups`, `import.upload_rate_limits`); `scripts/migrate.ts` grants `import_svc` permissions and keeps `identity_svc`/`ledger_svc` cross-revoked.

## 4. Acceptance Criteria

- **AC-1 (P7-01 — Lease Recovery)**: Given a worker crashes after committing a batch and redelivery arrives before lease expiry (acked as live duplicate), when the lease expires and `LeaseRecovery` sweeps, then a deterministic resume command is durably enqueued in `ledger.outbox` and another worker completes the job from the committed checkpoint with exact row counts and zero duplicates.
- **AC-2 (P7-02 — Repeat Graceful Shutdown)**: Given a job whose first shutdown resume command was already published, when a second worker receives `SIGTERM` at the same checkpoint (including during a transient error), then the resume outbox row is re-armed (`published_at = NULL`), lease is released before ACK, no explicit NACK occurs, and a third worker completes the job cleanly.
- **AC-3 (P7-03 — AMQP Consumer Recovery)**: Given running Import and Processing services whose RabbitMQ connection or consumer channel closes, when RabbitMQ recovers, then `/health/ready` transitions from `503` back to `200` and all command, event, and DLQ consumers resume processing with original prefetch and clean shutdown cancellation.
- **AC-4 (P7-04 — Attempt Fencing)**: Given a job retried to `attempt = 2`, when a stale command, stale DLQ delivery, or stale processing event from `attempt = 1` arrives, then `acquireLease` rejects the stale command, `markFailedFromDlq` does not fail `attempt = 2`, and `applyProcessingEvent` ignores the stale event while `attempt = 2` completes normally.
- **AC-5 (P7-05 — Excel 1900 & 1904 Dates)**: Given equivalent modern dates in 1900 and 1904 XLSX workbooks (both native date cells and unstyled numeric serials), when parsed by `XlsxFileParser` + `parseTransactionDate`, then both produce the identical Vietnam `+07:00` timestamp; 1904 serial `0` maps to `01/01/1904 00:00:00+07:00`; 1900 serial `60` is rejected with `INVALID_DATE`; CSV dates are unchanged.
- **AC-6 (P7-06 — XLSX Header Preflight)**: Given an XLSX workbook whose Sheet 1 has > 1 batch of valid rows and Sheet 2 is non-blank without required headers, when processed, then the job reaches `FAILED` (`INVALID_HEADER`) with `0` rows in `ledger.transactions` and `0` rows in `ledger.row_errors`; fully empty sheets between valid sheets are skipped while preserving `sheetNo`.
- **AC-7 (P7-07 — UTF-8 Streamed CSV)**: Given NDJSON chunks splitting multibyte Vietnamese UTF-8 characters at every byte offset (including a final line without trailing newline), when transformed by `NdjsonToCsvReportTransform`, then the emitted CSV preserves the exact original UTF-8 text and headers.
- **AC-8 (P7-08 — Host Dev Mode)**: Given a clean process environment and a repo `.env` file, when services start via `pnpm start:dev` scripts, then `.env` is loaded before Nest `EnvConfigModule` validation, explicit process env overrides `.env`, and missing required vars fail with sanitized config errors.
- **AC-9 (P7-09 — ECS Credentials & Migration TLS)**: Given AWS-shaped env (`S3_ENDPOINT` unset, `S3_ACCESS_KEY`/`S3_SECRET_KEY` unset), when Import & Processing validate config and instantiate S3 clients, then startup succeeds using the default SDK credential chain; incomplete S3 key pairs are rejected; `scripts/migrate.ts` and services negotiate verified TLS (`rejectUnauthorized: true`, optional `POSTGRES_SSL_CA_PATH`) when `POSTGRES_SSL=true` and reject untrusted certs.
- **AC-10 (P7-10 — Scoped CSV Formula Guard)**: Given invalid rows with leading `=`, `+`, `-`, `@`, `\t`, `\r` in `date`, `type`, `content`, or non-literal `amount`, when serialized by `NdjsonToCsvReportTransform`, then those fields are prefixed with `'`, while recognized signed/unsigned VND literals (`^[+-]?(\d{1,3}(\.\d{3})+|\d+)$`) are emitted verbatim; `parseContent` strips leading guard apostrophe for `=+-@\t\r` and `docs/instruction.md` §6.1/§7 & `README.md` match.
- **AC-11 (P7-11 — Cross-Client Duplicate Warning)**: Given Client A uploads a file and Client B uploads the same file (and replays with `Idempotency-Key`), then Client B receives `duplicateOf` (`jobId`, `fileName`, `validRows`) on initial warning and replay, receives `404` when querying Client A's `duplicateOf.jobId`, can confirm its own job, and `docs/instruction.md` §7 documents this behavior.
- **AC-12 (P7-12 — SeaweedFS Auth & Pinned Image)**: Given `docker-compose.yml` and `infra/terraform/modules/runtime_docker/main.tf`, then SeaweedFS uses a pinned version tag (not `:latest`), starts with fail-closed S3 identity configuration (`import` write/read/delete, `processing` read/list), rejects unauthenticated requests, and allows normal upload/read/cleanup flows.
- **AC-13 (P7-13 — Trusted Terraform Plans)**: Given `.github/workflows/terraform-plan.yml` and `infra/terraform/bootstrap/main.tf`, then PR runs execute credentialless validation with no AWS OIDC credentials; credentialed `terraform plan` runs only via trusted `workflow_dispatch` bound to environment-scoped OIDC roles (`environment:<env>-plan`) with scoped state keys and least-privilege read permissions (no `ReadOnlyAccess`).
- **AC-14 (P7-14 — Non-Local Verified TLS)**: Given non-local `runtime_docker` (`enable_internal_tls = true`) and `aws_app` configurations plus `docs/instruction.md` §11 / `docs/vps-dev-deployment.md`, then non-local trust boundaries are documented and configured for verified TLS, and HTTP clients (`ProcessingHttpClient` / JWKS fetch) succeed against a trusted CA cert and reject untrusted self-signed certs.
- **AC-15 (P7-15 — Resource Bounds)**: Given two Import instances sharing Postgres, when a client sends requests across both instances exceeding `RATE_LIMIT_MAX`, then the shared quota enforces `429` + `Retry-After`; `POST /oauth/token` enforces bounded rate limit and credential length cap (`<= 256` chars); `CsvFileParser` rejects records exceeding `CSV_MAX_RECORD_BYTES` (`CORRUPT_FILE`); `ProcessImportUseCase` flushes batches when row count >= `BATCH_SIZE` OR buffered bytes >= `BATCH_MAX_BYTES`.
- **AC-16 (P7-16 — HTTP Contracts & Error DTO)**: Given `Idempotency-Key` (printable ASCII <= 128), `POST /v1/imports/:id/confirm` on a `FAILED` job returns `200` with current state; `GET /v1/imports/:id/errors?format=json` returns `{ jobId, fileName, items, limit, nextCursor }` validated by `CursorPagedErrorRowsDtoSchema` in `@bankrec/contracts`; `docs/instruction.md` §5.1/§7 & `README.md` match.
- **AC-17 (P7-17 — Retryable S3 Cleanup & Safe Finalization)**: Given an S3 delete failure during stale upload reaping, when a subsequent reaper sweep runs (including after restart), then the persisted `import.object_cleanups` intent is retried and deleted cleanly; when `finalizeUpload` throws ambiguously after committing `QUEUED`/`AWAITING_CONFIRMATION`, the source object is NOT deleted.
- **AC-18 (P7-18 — XLSX Single-Pass Metadata)**: Given a multi-sheet XLSX workbook with shared strings and styles, when parsed by `XlsxFileParser`, then workbook metadata (`workbook.xml`, `sharedStrings.xml`, `styles.xml`) is parsed once per workbook rather than reparsed per worksheet; measured before/after benchmark metrics are recorded in `README.md` without weakening ZIP limits or header preflight.
- **AC-19 (P7-19 — AWS Rollout & Backend Wiring)**: Given `.github/workflows/deploy-aws.yml`, `infra/terraform/envs/{staging,production}/main.tf`, and `infra/terraform/bootstrap/main.tf`, then staging/production backends contain no `<account-id>` placeholder and accept explicit `-backend-config` args, provisioning and rollout OIDC roles are separated, migration runs before rollout and blocks on failure, and all 5 Terraform roots pass `terraform validate`.
- **AC-20 (P7-20 — `uuid` Dependency Advisory)**: Given the updated `package.json` and `pnpm-lock.yaml`, when running `pnpm install --frozen-lockfile`, `pnpm audit --prod`, XLSX parser tests, and deterministic UUIDv5 tests, then `GHSA-w5hq-g745-h8pq` is eliminated (`0` vulnerabilities) and all tests pass.

## 5. Verification Matrix

| AC ID | Ticket | Test Layer | Target Test File / Command | Expected Assertion |
| ----- | ------ | ---------- | -------------------------- | ------------------ |
| AC-1  | P7-01  | integration | `tests/p7-hardening/lease-recovery.testcontainers.integration.spec.ts` | Crash + early redelivery + lease expiry sweeper completes from checkpoint |
| AC-2  | P7-02  | unit + integration | `apps/processing-service/src/application/__tests__/process-import-shutdown.spec.ts`, `tests/p7-hardening/lease-recovery.testcontainers.integration.spec.ts` | Repeat SIGTERM re-arms resume outbox; no NACK on shutdown transient error |
| AC-3  | P7-03  | integration | `tests/p7-hardening/amqp-recovery.testcontainers.integration.spec.ts` | Readiness 503→200 and consumer recovery across broker restart |
| AC-4  | P7-04  | unit + integration | `tests/p7-hardening/attempt-fencing.integration.spec.ts` (and unit) | Stale attempt command/DLQ/event ignored while current attempt completes |
| AC-5  | P7-05  | unit | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts`, `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | 1900 & 1904 native + serial dates yield identical `+07:00` instant; boundary checks |
| AC-6  | P7-06  | unit + integration | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts`, `tests/p2-processing/command-processing.integration.spec.ts` | Missing header on Sheet 2 → `INVALID_HEADER`, 0 rows written; blank sheets skipped |
| AC-7  | P7-07  | unit | `apps/import-service/src/application/__tests__/csv-report.transform.spec.ts` | Vietnamese multibyte characters preserved across every split byte boundary |
| AC-8  | P7-08  | unit + smoke | `tests/p7-hardening/host-env-and-tls.spec.ts` | `--env-file-if-exists` loads `.env` before Nest init; explicit env wins |
| AC-9  | P7-09  | unit + integration | `tests/p7-hardening/host-env-and-tls.spec.ts` | AWS config without S3 keys succeeds; incomplete keys rejected; Postgres TLS rejects untrusted CA |
| AC-10 | P7-10  | unit | `apps/import-service/src/application/__tests__/csv-report.transform.spec.ts`, `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | Scoped guards on date/type/content/non-literal amount; VND literals verbatim |
| AC-11 | P7-11  | integration | `tests/p3-import-identity/upload-idempotency.integration.spec.ts` | Cross-client duplicate warning + replay retain summary; earlier job returns 404 |
| AC-12 | P7-12  | unit + integration | `tests/p7-hardening/infra-and-security-contracts.spec.ts` + live Compose check | Pinned SeaweedFS image + fail-closed identities + least-privilege access |
| AC-13 | P7-13  | unit + cli | `tests/p7-hardening/infra-and-security-contracts.spec.ts`, `terraform validate` | PR plan credentialless; trusted plan env-scoped OIDC without `ReadOnlyAccess` |
| AC-14 | P7-14  | unit + cli | `tests/p7-hardening/host-env-and-tls.spec.ts`, `tests/p7-hardening/infra-and-security-contracts.spec.ts` | HTTPS client verifies CA and rejects untrusted cert; Terraform/docs TLS inventory |
| AC-15 | P7-15  | unit + integration | `tests/p7-hardening/resource-bounds-and-cleanup.integration.spec.ts`, `apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts` | Shared multi-replica 429, token rate limit/length cap, CSV record & batch byte caps |
| AC-16 | P7-16  | unit + integration | `libs/contracts/src/__tests__/`, `tests/p3-import-identity/lifecycle-events.integration.spec.ts` | `confirm` on FAILED→200; JSON errors match `CursorPagedErrorRowsDtoSchema` with `fileName` |
| AC-17 | P7-17  | integration | `tests/p7-hardening/resource-bounds-and-cleanup.integration.spec.ts` | Failed S3 delete retried durably; ambiguous finalization keeps committed source object |
| AC-18 | P7-18  | unit + benchmark | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` + benchmark script | Single metadata parse per workbook; measured benchmark recorded in `README.md` |
| AC-19 | P7-19  | unit + cli | `tests/p6-could-have/phase6-infra-and-docs.spec.ts`, `tests/p7-hardening/infra-and-security-contracts.spec.ts`, `terraform validate` (5 roots) | Parameterized backend, split provision/rollout roles, migration-before-rollout |
| AC-20 | P7-20  | cli + unit | `pnpm install --frozen-lockfile && pnpm audit --prod`, `xlsx.parser.spec.ts`, `ids.spec.ts` | 0 prod advisories; ExcelJS and UUIDv5 tests green |

## 6. Assumptions & Constraints

### Assumptions
| ID | Assumption | Impact | Basis | Decided By |
| -- | ---------- | ------ | ----- | ---------- |
| A-1 | Scope covers all 20 Phase 7 tickets (Waves 1–3) on branch `feat/p7-hardening` adopting the existing Wave 1 worktree | low | User answer A1 + A2 | user |
| A-2 | `P7-11`: Keep current `duplicateOf` fields (`jobId`, `fileName`, `validRows`) and document uploader-scoped `404` lookup in §7 | high | User PO decision A3 | user |
| A-3 | `P7-16`: Retain printable non-whitespace ASCII `<= 128` `Idempotency-Key` compatibility while recommending UUIDs in §5.1/§7 | high | User decision A4 | user |
| A-4 | `P7-17` & `P7-15`: Add forward-only migration `apps/import-service/migrations/002_upload_cleanup_and_rate_limits.sql` in `import` schema | high | User approval A4 | user |
| A-5 | `P7-20`: Apply `pnpm.overrides` for `exceljs>uuid` to `^11.1.1` after verifying ExcelJS CJS `require('uuid')` works on Node 24 | low | Verified ExcelJS only calls `v4` | auto |

### Constraints
- Strict schema isolation (`identity_svc`, `import_svc`, `ledger_svc`), never read/write across schemas.
- At-least-once delivery with idempotent processing (never claim "exactly once").
- Never run `terraform apply` against AWS or live VPS; never commit `.env`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `history/`, or `.terraform.lock.hcl`.
- Zero unjustified lint/TS suppressions (`@ts-ignore`, `eslint-disable`, `as any`).

## 7. Spec Lint

| # | Check | Result | Note |
| - | ----- | ------ | ---- |
| L1 | Scope → AC traceability complete | PASS | All 20 tickets mapped to AC-1..AC-20 |
| L2 | Every Then is concrete & observable | PASS | Explicit HTTP statuses, DB tables/counts, exit codes, schemas |
| L3 | Error/unauthorized ACs per entry point | PASS | Invalid headers, untrusted TLS, 429 rate limits, stale attempts, 404 cross-client |
| L4 | Reproduction ACs (bugfix) | PASS | AC-1..AC-10, AC-15..AC-20 reproduce concrete review defects |
| L5 | Preservation ACs (behavior change) | PASS | Preserves VND literals, blank sheets, CSV dates, local Compose demo, at-least-once delivery |
| L6 | Every AC in Verification Matrix | PASS | AC-1..AC-20 all mapped to concrete test files & commands |
| L7 | Contracts testable without guessing | PASS | Exact JSON shapes, regexes, SQL tables, status codes |
| L8 | `security_signals` checked | PASS | `["auth", "pii", "public_api"]` — triggers `tp-security-review` in Stage 5 |
| L9 | No AC conflicts with scope/other ACs | PASS | P7-06/P7-10/P7-11 follow updated review comments |
| L10 | No undecided high-impact assumption | PASS | All 3 high-impact items (A-2, A-3, A-4) explicitly decided by user |
