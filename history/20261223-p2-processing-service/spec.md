---
feature: "p2-processing-service"
title: "Phase 2 — Processing Service (P2-01..P2-09)"
status: "approved"
created_at: "2026-12-23"
source_type: "clickup"
source_id: "1100320000234977"
source_url: "https://app.clickup.com/1100320000031059/v/l/li/1100320000234977"
security_signals: ["auth", "pii", "file_parsing", "raw_sql"]
change_type: "feature"
---

# Specification: Phase 2 — Processing Service (P2-01..P2-09)

## 1. Problem & Goal

- **Problem**: Phase 1 scaffolded the monorepo, contracts, common utilities, SQL schemas (`identity`, `import`, `ledger`), and local Docker Compose infrastructure, but `processing-service` has no domain validation, streaming CSV/XLSX parsers, RabbitMQ messaging adapter, fenced PostgreSQL batch writer, command/DLQ consumers, outbox relay, graceful shutdown, or internal streamed error-report API.
- **Goal**: Deliver the full Phase 2 (`P2-01`..`P2-09`) Processing Service and shared `libs/common` messaging/outbox primitives so a published `import.process.requested` command streams a CSV or multi-sheet XLSX from SeaweedFS/S3, validates every row per `docs/instruction.md` §6.1, bulk-commits valid and invalid rows in fenced batches of 10,000 rows with `(sheet_no, row_no)` checkpointing, emits progress/terminal events via the `SKIP LOCKED` outbox relay, handles redelivery/DLQ/graceful `SIGTERM` shutdown safely, and serves errors via the `X-Internal-Token`-guarded internal HTTP endpoint.
- **Target Users / Callers**: `import-service` (via RabbitMQ `import.commands` / `import.events` and internal HTTP `GET /internal/jobs/:jobId/errors`), operators, and automated unit/integration test suites.

## 2. Scope & Non-Goals

### In Scope
1. **P2-01 (`z8qgvcru17`)**: Pure, framework-free domain row validator in `apps/processing-service/src/domain/` covering every `docs/instruction.md` §6.1 rule (`date`, `content`, `amount`, `type`, `sign vs type`) and collecting all errors per row, with comprehensive unit tests.
2. **P2-02 (`z8qgvcru18`)**: `FileParser` strategy port and streaming `CsvFileParser` (`csv-parse`) supporting UTF-8 BOM, case-insensitive/trimmed headers, extra columns ignored, empty rows skipped with accurate physical `row_no`, missing header → `INVALID_HEADER`, flat memory.
3. **P2-03 (`z8qgvcru19`)**: Streaming `XlsxFileParser` (`exceljs` `WorkbookReader`) across all sheets (`sheet_no` 1..n, `row_no` restarts per sheet), cell type preservation (`text` / `number` / `date`), magic-byte file type detection (rejecting legacy `.xls` OLE2 and disguised binary files), and ZIP central directory zip-bomb guard (`XLSX_MAX_UNCOMPRESSED_BYTES`, `XLSX_MAX_ENTRIES`).
4. **P2-04 (`z8qgvcru1a`)**: Shared `MessageBus` port and `amqplib` adapter in `libs/common/src/messaging/` with idempotent topology declaration (`import.commands`, `import.events`, `import.dlx`, quorum queues `import.commands.q` with `x-delivery-limit=3`, `import.events.import-service.q`, `import.commands.dlq`), publisher confirms, persistent messages + AMQP properties, manual ack, and `prefetch = 1` for commands.
5. **P2-05 (`z8qgvcru1b`)**: Fenced PostgreSQL `BatchWriter` in `apps/processing-service/src/infrastructure/postgres/batch-writer.ts` executing fencing `UPDATE ledger.processing_jobs` first, aborting with zero writes on lost lease, then streaming `pg-copy-streams` `COPY` into `ledger.transactions` and `ledger.row_errors` in one transaction with configurable `BATCH_SIZE=10000`.
6. **P2-06 (`z8qgvcru1c`)**: `ProcessImportUseCase`, S3 streaming `ObjectReader`, and `ProcessCommandConsumer` implementing `processing_jobs` upsert, lease acquisition, terminal re-emission, live-lock drop, resume skipping rows `<= (last_sheet_no, last_row_no)` across sheet boundaries, throttled progress events (`<= 1/s` per job with monotonic `seq`), unrecoverable file → immediate `FAILED` + ack, and atomic terminal outbox write + post-commit ack.
7. **P2-07 (`z8qgvcru1d`)**: Shared schema-parameterized `OutboxRelay` in `libs/common/src/outbox/` using `SELECT ... FOR UPDATE SKIP LOCKED`, routing-key → exchange mapping, publisher confirms, `published_at` update, wired to `ledger.outbox` in `processing-service`.
8. **P2-08 (`z8qgvcru1e`)**: `DlqConsumer` on `import.commands.dlq` marking jobs `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) + outbox failed event, plus `ShutdownCoordinator` (`enableShutdownHooks()`) handling `SIGTERM` by stopping consumption, finishing/rolling back the current batch, atomically releasing lease + writing deterministic `resume` command to `ledger.outbox`, and acking without `nack`.
9. **P2-09 (`z8qgvcru1f`)**: Internal `GET /internal/jobs/:jobId/errors` endpoint in `processing-service` guarded by constant-time `X-Internal-Token` comparison, supporting keyset-paged JSON (`?cursor=&limit=`) and backpressure-aware NDJSON streaming (`?stream=ndjson`) backed by `pg-cursor`.

### Out of Scope (Non-Goals)
- `identity-service` OAuth2/JWKS and `libs/common` JWT guard (Phase 3: `P3-01`, `P3-02`).
- `import-service` upload API, duplicate check, lifecycle API, inbox consumer, reaper, and public CSV proxy (Phase 3: `P3-03`..`P3-08`).
- Application Dockerfiles and adding the 3 NestJS apps to `docker-compose.yml` (Phase 3: `P3-09`).
- 1M-row benchmark script, demo script, README, diagrams (Phase 4).
- Terraform modules and GitHub Actions CI (Phase 5).
- Database schema changes or new SQL migrations (existing `ledger.*` tables from Phase 1 are used verbatim).

### Scope → AC Traceability
| In Scope Item | Covered by ACs |
| ------------- | -------------- |
| P2-01 Domain row validator | AC-1, AC-2, AC-3, AC-4 |
| P2-02 CSV streaming parser | AC-5, AC-6 |
| P2-03 XLSX streaming parser + magic bytes + zip-bomb guard | AC-7, AC-8, AC-9 |
| P2-04 RabbitMQ MessageBus + topology | AC-10, AC-11 |
| P2-05 Fenced batch writer + COPY | AC-12, AC-13 |
| P2-06 Command consumer, lease, resume, progress throttle, corrupt file | AC-14, AC-15, AC-16, AC-17 |
| P2-07 Shared OutboxRelay | AC-18 |
| P2-08 DLQ consumer + graceful shutdown | AC-19, AC-20 |
| P2-09 Internal streamed errors endpoint + X-Internal-Token | AC-21 |

## 3. Codebase Anchor & Contracts

### Affected Modules / Files
- `libs/common/src/messaging/` — `message-bus.port.ts`, `topology.ts`, `amqp.adapter.ts`, `index.ts`
- `libs/common/src/outbox/` — `outbox-relay.ts`, `index.ts`
- `libs/common/src/index.ts` — export messaging and outbox modules
- `apps/processing-service/package.json` — add `csv-parse`, `exceljs`, `pg-copy-streams`, `pg-cursor`, `pg`, `@aws-sdk/client-s3`, `@types/pg`, `@types/pg-copy-streams`, `@types/pg-cursor`
- `apps/processing-service/src/domain/` — `types.ts`, `date.ts`, `amount.ts`, `content.ts`, `type.ts`, `row-validator.ts`, `index.ts`
- `apps/processing-service/src/application/` — `errors.ts`, `ports/file-parser.port.ts`, `ports/batch-writer.port.ts`, `ports/object-reader.port.ts`, `ports/processing-job.repository.port.ts`, `progress-throttle.ts`, `process-import.use-case.ts`, `handle-dlq.use-case.ts`
- `apps/processing-service/src/infrastructure/` — `parsers/file-type.ts`, `parsers/csv.parser.ts`, `parsers/xlsx.parser.ts`, `parsers/parser.registry.ts`, `postgres/pg.pool.ts`, `postgres/batch-writer.ts`, `postgres/processing-job.repository.ts`, `postgres/row-errors.reader.ts`, `s3/object-reader.ts`
- `apps/processing-service/src/interface/` — `consumers/process-command.consumer.ts`, `consumers/dlq.consumer.ts`, `http/internal-token.guard.ts`, `http/internal-errors.controller.ts`, `shutdown.ts`
- `apps/processing-service/src/app.module.ts`, `apps/processing-service/src/main.ts` — wire env config, PostgreSQL (`ledger_svc`), S3, RabbitMQ, OutboxRelay, consumers, internal errors controller, health indicators, and `enableShutdownHooks()`
- `.env.example` — add optional Processing Service tuning defaults (`BATCH_SIZE`, `OUTBOX_POLL_MS`, `OUTBOX_BATCH`, `PREFETCH`, `LEASE_DURATION_MS`, `XLSX_MAX_UNCOMPRESSED_BYTES`, `XLSX_MAX_ENTRIES`)

### Data / API / Messaging Contracts
- **Messaging Envelope & Topology** (existing `@bankrec/contracts`):
  - Exchanges: `import.commands` (`direct`), `import.events` (`topic`), `import.dlx` (`direct`).
  - Quorum queues: `import.commands.q` (`x-queue-type: quorum`, `x-delivery-limit: 3`, `x-dead-letter-exchange: import.dlx`, `x-dead-letter-routing-key: import.process.requested`), `import.events.import-service.q` (`x-queue-type: quorum`, bound to `import.events` with `import.process.*`), `import.commands.dlq` (`x-queue-type: quorum`, bound to `import.dlx` with `import.process.requested`).
  - AMQP publish properties: `persistent: true`, `deliveryMode: 2`, `contentType: 'application/json'`, `messageId`, `correlationId`, `type`.
- **PostgreSQL Schema (`ledger`, read/write via `ledger_svc`)**:
  - `ledger.processing_jobs`: statuses `QUEUED`, `PROCESSING`, `COMPLETED`, `COMPLETED_WITH_ERRORS`, `FAILED`; checkpoint `(last_sheet_no, last_row_no)`; lease `(locked_by, lease_until)`; counters `(valid_rows, invalid_rows)`.
  - `ledger.transactions`: `UNIQUE (job_id, sheet_no, row_no)`, `CHECK ((type = 'DEPOSIT' AND amount > 0) OR (type = 'WITHDRAW' AND amount < 0))`.
  - `ledger.row_errors`: `PRIMARY KEY (job_id, sheet_no, row_no)`, `raw_data jsonb`, `errors jsonb` (`[{field, code, message}]`).
  - `ledger.outbox`: `id uuid PK`, `routing_key text`, `payload jsonb`, `created_at`, `published_at`.
- **Internal HTTP Contract (`apps/processing-service`, internal port `PROCESSING_SERVICE_PORT=3003`)**:
  - Header: `X-Internal-Token: <INTERNAL_API_TOKEN>` (required, constant-time verified). Missing or mismatch → `401` `application/problem+json`.
  - `GET /internal/jobs/:jobId/errors?cursor=<base64url>&limit=<1..1000>`:
    - Invalid UUID `jobId`, malformed `cursor`, or out-of-range `limit` → `400` `application/problem+json`.
    - `200 application/json`: `{ jobId: string, items: ErrorRowDto[], limit: number, nextCursor: string | null }` ordered by `(sheet_no ASC, row_no ASC)`.
  - `GET /internal/jobs/:jobId/errors?stream=ndjson`:
    - `200 application/x-ndjson; charset=utf-8`: newline-delimited `ErrorRowDto` JSON lines streamed from `pg-cursor` in `(sheet_no ASC, row_no ASC)` order with backpressure.
- **Logging & Privacy Contract**:
  - Application logs include `correlationId = jobId`, `sheetNo`, `rowNo`, and error `code`, NEVER raw row `content`, `rawData`, or secrets.

## 4. Acceptance Criteria

### AC-1: Domain validator — valid VND amounts, unsigned sign inference, and strict formatting (P2-01)
- **Given**: Raw rows with `date = "21/03/2020 10:20:11"`, `content = "Transfer"`, and varied `amount`/`type` inputs.
- **When**: `validateRow` evaluates `+100.000` + `Deposit`, `1.250.000` + `Deposit`, `100.000` + `Withdraw`, `-50.000` + `Withdraw`, plain digits `50000` + `Deposit`, integer XLSX numeric `100000` + `Withdraw`, and invalid amounts (`0`, `+0`, `1.00.000`, `100.5` numeric, `9223372036854775808` + `Deposit`, `-9223372036854775809` + `Withdraw`, `abc`).
- **Then**: Valid rows produce signed `bigint` values (`100000n`, `1250000n`, `-100000n`, `-50000n`, `50000n`, `-100000n`) with normalized `DEPOSIT`/`WITHDRAW`, and every invalid amount produces `INVALID_AMOUNT`.

### AC-2: Domain validator — sign vs type mismatch and invalid type (P2-01)
- **Given**: Rows with `+100.000` + `Withdraw`, `-100.000` + `Deposit`, numeric `-100` + `Deposit`, and `type = "Transfer"` or `""`.
- **When**: `validateRow` runs.
- **Then**: Sign conflicts produce `SIGN_TYPE_MISMATCH`; invalid types produce `INVALID_TYPE`; case-insensitive trimmed `  dEpOsIt  ` and `WITHDRAW` succeed.

### AC-3: Domain validator — calendar dates, `+07:00` timezone, XLSX Date & serial numbers (P2-01)
- **Given**: Date inputs `"21/03/2020 10:20:11"`, `"29/02/2020 23:59:59"`, `"31/02/2020 10:00:00"`, `"29/02/2021 10:00:00"`, XLSX native `Date(Date.UTC(2020, 2, 21, 10, 20, 11))`, and XLSX Excel serial number `43911.43068287037` (`21/03/2020 10:20:11`).
- **When**: `validateRow` runs.
- **Then**: Valid dates convert to exact UTC instant `2020-03-21T03:20:11.000Z` (Vietnam `+07:00` wall-clock, never UTC); `29/02/2020` succeeds; `31/02/2020` and `29/02/2021` fail with `INVALID_DATE`.

### AC-4: Domain validator — content rules and multi-error collection (P2-01)
- **Given**: Content values `"'=SUM(A1)"`, `"'@cmd"`, `"'+1"`, `"'-1"`, `"'normal"`, `""`, `"   "`, `"a".repeat(2001)`, and a row with invalid date, empty content, zero amount, and invalid type simultaneously.
- **When**: `validateRow` runs.
- **Then**: One leading `'` before `=`, `+`, `-`, `@` is stripped (`=SUM(A1)`, `@cmd`, `+1`, `-1`); `"'normal"` keeps its leading `'`; empty/whitespace/>2000-char content fails with `INVALID_CONTENT`; the multi-error row returns ALL four error codes (`INVALID_DATE`, `INVALID_CONTENT`, `INVALID_AMOUNT`, `INVALID_TYPE`) in one pass.

### AC-5: CSV parser — BOM, case-insensitive header, extra columns, empty row skipping with physical `row_no` (P2-02)
- **Given**: A UTF-8 CSV stream starting with BOM (`\uFEFF`), mixed-case spaced headers (`" Date , CONTENT , Amount , Type , error_codes , error_message "`), extra columns, and blank rows between data rows.
- **When**: `CsvFileParser.parse()` iterates the stream.
- **Then**: Rows yield `sheetNo = 1`, exact physical file `rowNo` (e.g. header=1, row=2, blank line=3 skipped, next data row has `rowNo = 4`), extra columns ignored, and all 4 raw cells extracted.

### AC-6: CSV parser — missing header rejection (P2-02)
- **Given**: A CSV stream missing one or more required header columns (`date`, `content`, `amount`, `type`) or containing only whitespace.
- **When**: `CsvFileParser.parse()` runs.
- **Then**: It throws `UnrecoverableFileError` with `code === 'INVALID_HEADER'`.

### AC-7: XLSX parser — multi-sheet iteration and cell type preservation (P2-03)
- **Given**: A 2-sheet `.xlsx` workbook where Sheet 1 has text, numeric amount, and native Date cells, and Sheet 2 has its own header and data rows.
- **When**: `XlsxFileParser.parse()` iterates the workbook.
- **Then**: Every sheet is read in order (`sheetNo = 1`, then `sheetNo = 2`), `rowNo` restarts per sheet, `sheetName` matches the worksheet name, numeric cells yield `kind = 'number'`, native date cells yield `kind = 'date'`, and text cells yield `kind = 'text'`.

### AC-8: File type detection — magic-byte verification rejects legacy `.xls` and binary files (P2-03)
- **Given**: Buffers with OLE2 `.xls` magic bytes (`D0 CF 11 E0 A1 B1 1A E1`) renamed to `.xlsx`, PDF magic bytes (`%PDF-1.7`), and valid PK zip `.xlsx` / UTF-8 CSV inputs.
- **When**: `detectFileType()` inspects the leading bytes.
- **Then**: Legacy `.xls` and PDF/binary inputs throw `UnrecoverableFileError` with `code === 'UNSUPPORTED_FILE_TYPE'`, independent of filename extension.

### AC-9: Zip-bomb guard — rejects excessive entry count or uncompressed size before decompression (P2-03)
- **Given**: A crafted ZIP archive whose central directory declares uncompressed size exceeding `XLSX_MAX_UNCOMPRESSED_BYTES` or entry count exceeding `XLSX_MAX_ENTRIES`.
- **When**: `inspectZipLimits()` / `XlsxFileParser` validates the file before streaming.
- **Then**: It throws `UnrecoverableFileError` with `code === 'ZIP_BOMB_DETECTED'` before ExcelJS decompresses the archive.

### AC-10: RabbitMQ MessageBus — idempotent topology declaration with quorum queues and `x-delivery-limit=3` (P2-04)
- **Given**: A running RabbitMQ 4.2 broker.
- **When**: `AmqpMessageBusAdapter.assertTopology()` is called twice in succession.
- **Then**: Both calls succeed without `PRECONDITION_FAILED`, and RabbitMQ reports `import.commands.q`, `import.events.import-service.q`, and `import.commands.dlq` as `quorum` queues with `import.commands.q` having `x-delivery-limit = 3` and dead-letter exchange `import.dlx`.

### AC-11: RabbitMQ MessageBus — publisher confirms, AMQP properties, and manual ack (P2-04)
- **Given**: A connected `AmqpMessageBusAdapter`.
- **When**: A message is published to `import.commands` with `import.process.requested` and consumed with `prefetch = 1`.
- **Then**: Publish awaits broker confirm, the delivered message carries `deliveryMode = 2`, `messageId`, `correlationId`, and `type` AMQP properties, and remains unacked until `ack()` is explicitly invoked.

### AC-12: BatchWriter — atomic fenced batch commit via PostgreSQL `COPY` (P2-05)
- **Given**: A `ledger.processing_jobs` row in `PROCESSING` status locked by `worker-A` at checkpoint `(0, 0)`.
- **When**: `PostgresBatchWriter.writeBatch()` commits valid rows and invalid rows with new checkpoint `(1, 10)`.
- **Then**: In one transaction, `ledger.transactions`, `ledger.row_errors`, and `ledger.processing_jobs` (`last_sheet_no = 1`, `last_row_no = 10`, `valid_rows`, `invalid_rows`, renewed `lease_until`) are all committed atomically; a unique `(job_id, sheet_no, row_no)` violation rolls back the entire batch leaving zero new rows and unchanged checkpoint.

### AC-13: BatchWriter — zombie worker fencing aborts before `COPY` (P2-05)
- **Given**: A `ledger.processing_jobs` row whose `locked_by` has changed to `worker-B` (or whose checkpoint already advanced).
- **When**: Zombie `worker-A` invokes `PostgresBatchWriter.writeBatch()`.
- **Then**: The fencing `UPDATE` affects 0 rows, transaction rolls back, `LeaseLostError` is thrown, and zero rows are inserted into `ledger.transactions` or `ledger.row_errors`.

### AC-14: Command processing — end-to-end 10k-row CSV & 2-sheet XLSX + redelivery idempotency (P2-06)
- **Given**: A 10,000-row CSV (with mixed valid and invalid rows) and a 2-sheet XLSX uploaded to SeaweedFS S3.
- **When**: `import.process.requested` is delivered to `processing-service` (and delivered a second time after completion).
- **Then**: All valid rows land in `ledger.transactions`, all invalid rows land in `ledger.row_errors`, `ledger.processing_jobs` transitions to `COMPLETED` / `COMPLETED_WITH_ERRORS`, `import.process.completed` is written to `ledger.outbox`, and the duplicate command delivery writes zero duplicate rows and re-emits the terminal result.

### AC-15: Command processing — crash mid-file and resume across a sheet boundary (P2-06)
- **Given**: A 2-sheet XLSX where a job already committed checkpoint `(1, N)` (mid-sheet 1 or end of sheet 1) with an expired lease.
- **When**: A new worker consumes the command and resumes processing.
- **Then**: Rows with `(sheet_no, row_no) <= checkpoint` are skipped, remaining rows on Sheet 1 and all rows on Sheet 2 are committed with zero gaps and zero duplicates, and final `valid_rows` / `invalid_rows` match exact totals.

### AC-16: Command processing — progress event throttling (`<= 1/s`) and monotonic `seq` (P2-06)
- **Given**: A file producing multiple batches within < 1 second.
- **When**: `ProgressThrottle` / `ProcessImportUseCase` runs across batches.
- **Then**: At most 1 `import.process.progressed` event is written per second per job (never one per row), with strictly increasing `seq`, and the terminal event has `seq` strictly greater than the last progress event.

### AC-17: Command processing — unrecoverable file fails immediately and acks (P2-06)
- **Given**: An S3 object containing a corrupt zip, legacy `.xls`, zip bomb, or CSV missing required headers.
- **When**: `ProcessCommandConsumer` consumes `import.process.requested`.
- **Then**: `ledger.processing_jobs` transitions to `FAILED` with the matching `failure_reason` (`INVALID_HEADER`, `UNSUPPORTED_FILE_TYPE`, `ZIP_BOMB_DETECTED`, or `CORRUPT_FILE`), `import.process.failed` (with final `validRows`/`invalidRows`) is written to `ledger.outbox`, and the AMQP message is **acked** (no redelivery).

### AC-18: OutboxRelay — concurrent `SKIP LOCKED` safety and crash-before-update idempotent republish (P2-07)
- **Given**: Unpublished rows in `ledger.outbox` with routing keys for both `import.commands` (`import.process.requested`) and `import.events` (`import.process.progressed|completed|failed`).
- **When**: Two `OutboxRelay` instances poll concurrently, and a simulated publish-then-crash leaves `published_at IS NULL`.
- **Then**: Concurrent polls never publish the same row twice simultaneously, each routing key routes to its mapped exchange, `published_at` is set after confirm, and after a crash before update the row is republished with the identical `messageId`.

### AC-19: DLQ consumer — dead-lettered command marks job `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) (P2-08)
- **Given**: A command that exceeds `x-delivery-limit = 3` and is dead-lettered to `import.commands.dlq`.
- **When**: `DlqConsumer` consumes the message.
- **Then**: `ledger.processing_jobs` is updated to `status = 'FAILED'`, `failure_reason = 'DELIVERY_LIMIT_EXCEEDED'`, `import.process.failed` is inserted into `ledger.outbox` in the same transaction, and the DLQ message is acked after commit.

### AC-20: Graceful shutdown (`SIGTERM`) — lease release + deterministic resume command without `nack` (P2-08)
- **Given**: A worker processing a multi-batch file when shutdown is triggered mid-file.
- **When**: `ShutdownCoordinator` triggers graceful shutdown.
- **Then**: The worker finishes/rolls back its current batch, atomically clears `locked_by` / `lease_until` and inserts an `import.process.requested` (`payload.resume = true`) command into `ledger.outbox` with `resumeMessageId(jobId, attempt, lastSheetNo, lastRowNo)`, acks the original message (never `nack`s, leaving delivery count untouched), and repeated shutdown at the same checkpoint creates no duplicate outbox row.

### AC-21: Internal errors HTTP endpoint — `X-Internal-Token` guard, keyset JSON, and cursor-backed NDJSON stream (P2-09)
- **Given**: A job with multiple `ledger.row_errors` spanning multiple sheets.
- **When**: Clients call `GET /internal/jobs/:jobId/errors` with missing/wrong `X-Internal-Token`, invalid `jobId`, valid token + `?limit=2` + `?cursor=...`, and valid token + `?stream=ndjson`.
- **Then**: Missing/wrong token returns `401` `application/problem+json`; invalid UUID returns `400` `application/problem+json`; keyset JSON pages return all error rows in `(sheet_no ASC, row_no ASC)` order with `nextCursor`; `?stream=ndjson` streams every row in `(sheet_no ASC, row_no ASC)` order as `application/x-ndjson` via `pg-cursor`.

## 5. Verification Matrix

| AC ID | Scenario Summary | Test Layer | Target Test File / Command | Expected Assertion |
| ----- | ---------------- | ---------- | -------------------------- | ------------------ |
| AC-1 | VND amount parsing, unsigned sign inference, bigint bounds | `unit` | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | Exact `bigint` values & `INVALID_AMOUNT` on bad inputs |
| AC-2 | Sign vs type mismatch & type normalization | `unit` | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | `SIGN_TYPE_MISMATCH` and `INVALID_TYPE` codes |
| AC-3 | Calendar date, `+07:00`, XLSX Date & Excel serial | `unit` | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | Exact UTC ISO timestamp for `+07:00`, `31/02/2020` rejected |
| AC-4 | Content stripping leading `'` & multi-error row | `unit` | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | Single `'` stripped before `=+-@`, all 4 codes collected |
| AC-5 | CSV BOM, case-insensitive header, extra cols, blank rows | `unit` | `apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts` | Exact `sheetNo=1`, physical `rowNo`, 4 cells extracted |
| AC-6 | CSV missing header error | `unit` | `apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts` | Throws `UnrecoverableFileError('INVALID_HEADER')` |
| AC-7 | XLSX 2-sheet parsing & cell types | `unit` | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | Both sheets, restarted `rowNo`, text/number/date kinds |
| AC-8 | Magic-byte rejection of `.xls` / binary | `unit` | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | Throws `UnrecoverableFileError('UNSUPPORTED_FILE_TYPE')` |
| AC-9 | ZIP central directory zip-bomb guard | `unit` | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | Throws `UnrecoverableFileError('ZIP_BOMB_DETECTED')` |
| AC-10 | Idempotent RabbitMQ topology & quorum/delivery-limit | `integration` | `tests/p2-processing/messaging-outbox.integration.spec.ts` | Double `assertTopology()` succeeds; RMQ API confirms quorum + limit 3 |
| AC-11 | Publisher confirms, AMQP properties, manual ack | `integration` | `tests/p2-processing/messaging-outbox.integration.spec.ts` | Confirmed message delivers with `deliveryMode=2`, IDs, manual ack |
| AC-12 | Atomic fenced batch `COPY` + unique rollback | `integration` | `tests/p2-processing/batch-writer.integration.spec.ts` | Rows + checkpoint commit atomically; duplicate key rolls back batch |
| AC-13 | Zombie worker blocked by fencing before `COPY` | `integration` | `tests/p2-processing/batch-writer.integration.spec.ts` | Throws `LeaseLostError`, 0 rows inserted |
| AC-14 | 10k-row CSV + 2-sheet XLSX end-to-end & duplicate command | `integration` | `tests/p2-processing/command-processing.integration.spec.ts` | Exact row counts in `ledger.*`; 2nd delivery writes 0 duplicates |
| AC-15 | Crash mid-file & resume across sheet boundary | `integration` | `tests/p2-processing/command-processing.integration.spec.ts` | Exact total rows across 2 sheets with 0 gaps and 0 duplicates |
| AC-16 | Progress throttle `<= 1/s` & monotonic `seq` | `unit` | `apps/processing-service/src/application/__tests__/progress-throttle.spec.ts` | <=1 emission per 1000ms window; monotonic `seq` across batches/resume |
| AC-17 | Unrecoverable file → `FAILED` + ack | `integration` | `tests/p2-processing/command-processing.integration.spec.ts` | `status='FAILED'`, matching `failure_reason`, failed outbox event, acked |
| AC-18 | OutboxRelay concurrent `SKIP LOCKED` & crash republish | `integration` | `tests/p2-processing/messaging-outbox.integration.spec.ts` | Parallel relays publish each row once; crash republishes same `messageId` |
| AC-19 | DLQ consumer → `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) | `integration` | `tests/p2-processing/dlq-shutdown.integration.spec.ts` | 3 redeliveries land on DLQ → job `FAILED`, outbox failed event, acked |
| AC-20 | Graceful shutdown → lease released + resume cmd, no nack | `integration` | `tests/p2-processing/dlq-shutdown.integration.spec.ts` | Lease cleared, deterministic `resume` in outbox, acked, idempotent on repeat |
| AC-21 | Internal errors API auth, keyset JSON, NDJSON cursor stream | `integration` | `tests/p2-processing/internal-errors.integration.spec.ts` | `401` bad token, `400` bad UUID, ordered keyset pages & NDJSON stream |

## 6. Assumptions & Constraints

### Assumptions
| ID | Assumption | Impact | Basis | Decided By |
| -- | ---------- | ------ | ----- | ---------- |
| A-1 | Support `INTERNAL_API_TOKEN` (from `.env.example`) with fallback to `INTERNAL_TOKEN` (from `P2-09`) | low | `.env.example` line 44 vs P2-09 description | auto |
| A-2 | Monotonic `seq = attempt * 1_000_000_000_000 + (validRows + invalidRows)` (and `+1` for terminal events) | low | Ensures `seq` survives crash/resume/retry without schema changes | auto |
| A-3 | Pure-TypeScript ZIP EOCD/CD inspector for zip-bomb guard (default 500 MiB uncompressed, 1000 entries) over temp file spilled from S3 | low | Zero extra zip dependency; flat RAM | auto |
| A-4 | Keyset cursor encodes `{sheetNo, rowNo}` as `base64url` JSON; `limit` default 100, max 1000 | low | Matches `PRIMARY KEY (job_id, sheet_no, row_no)` | auto |
| A-5 | Package as 9 Conventional Commits on `feat/p2-processing-service` with 9 ClickUp task reports | low | Matches Phase 1 user preference | auto |

### Constraints
- Pure ESM (`"type": "module"`, `NodeNext`), TypeScript strict mode (`noUncheckedIndexedAccess`, no `any`).
- `apps/processing-service/src/domain/` must have ZERO framework/driver imports.
- `processing-service` connects to PostgreSQL ONLY as `ledger_svc` and NEVER touches `identity` or `import` schemas.
- Never log raw row `content`, `rawData`, tokens, or credentials.
- No error suppressions (`@ts-ignore`, `eslint-disable`, `as any`, `.skip`).

## 7. Spec Lint

| # | Check | Result | Note |
| - | ----- | ------ | ---- |
| L1 | Scope → AC traceability complete | PASS | All 9 tasks (P2-01..P2-09) mapped to AC-1..AC-21 |
| L2 | Every Then is concrete & observable | PASS | Exact values, status codes, DB states, AMQP properties, error codes |
| L3 | Error/unauthorized ACs per entry point | PASS | Invalid rows (AC-1..4), bad CSV/XLSX/zip-bomb (AC-6,8,9,17), zombie (AC-13), DLQ (AC-19), 401/400 internal HTTP (AC-21) |
| L4 | Reproduction AC (bugfix) | N/A | Feature implementation |
| L5 | Preservation ACs (behavior change) | N/A | Additive Phase 2 implementation; all 24 Phase 1 tests run in regression |
| L6 | Every AC in Verification Matrix | PASS | AC-1..AC-21 all mapped with layer, test file, and assertions |
| L7 | Contracts testable without guessing | PASS | Exact schemas, SQL constraints, headers, query params, response shapes |
| L8 | security_signals checked | PASS | `["auth", "pii", "file_parsing", "raw_sql"]` set — triggers `tp-security-review` |
| L9 | No AC conflicts with scope/other ACs | PASS | Clean Phase 2 boundaries; Phase 3/4/5 excluded |
| L10 | No undecided high-impact assumption | PASS | All assumptions A-1..A-5 are low impact |
