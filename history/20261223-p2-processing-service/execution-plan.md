# Execution Plan: Phase 2 — Processing Service (P2-01..P2-09)

## Wave Overview

| Wave | Tasks | Parallelism | Purpose |
| ---- | ----- | ----------- | ------- |
| 1 | T1 (`P2-01`), T4 (`P2-04`) | Independent scopes (`apps/processing-service/src/domain` vs `libs/common/src/messaging`) + install Phase 2 deps | Pure domain validator + RabbitMQ MessageBus adapter |
| 2 | T2 (`P2-02`), T3 (`P2-03`), T5 (`P2-05`), T7 (`P2-07`) | Non-overlapping scopes (`parsers`, `postgres/batch-writer`, `libs/common/src/outbox`) | CSV & XLSX streaming parsers, fenced COPY batch writer, shared OutboxRelay |
| 3 | T6 (`P2-06`), T9 (`P2-09`) | Non-overlapping scopes (`application/consumers/s3` vs `http/row-errors.reader`) | Command consumer + S3 reader + ProcessImportUseCase; Internal streamed errors API |
| 4 | T8 (`P2-08`) + NestJS `AppModule` / `main.ts` wiring | Depends on T4, T5, T6, T7, T9 | DLQ consumer, graceful shutdown coordinator, full `processing-service` wiring & `.env.example` |

## Task Graph & AC Traceability

| Task | ClickUp | Blocked By | ACs Served | File Scope | Verification Command |
| ---- | ------- | ---------- | ---------- | ---------- | -------------------- |
| T1 | P2-01 (`z8qgvcru17`) | — | AC-1, AC-2, AC-3, AC-4 | `apps/processing-service/src/domain/**` | `pnpm typecheck && pnpm test --runInBand apps/processing-service/src/domain` |
| T2 | P2-02 (`z8qgvcru18`) | T1 | AC-5, AC-6 | `apps/processing-service/package.json`, `pnpm-lock.yaml`, `apps/processing-service/src/application/errors.ts`, `apps/processing-service/src/application/ports/file-parser.port.ts`, `apps/processing-service/src/infrastructure/parsers/csv.parser.ts` | `pnpm typecheck && pnpm test --runInBand apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts` |
| T3 | P2-03 (`z8qgvcru19`) | T2 | AC-7, AC-8, AC-9 | `apps/processing-service/src/infrastructure/parsers/file-type.ts`, `apps/processing-service/src/infrastructure/parsers/xlsx.parser.ts`, `apps/processing-service/src/infrastructure/parsers/parser.registry.ts` | `pnpm typecheck && pnpm test --runInBand apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` |
| T4 | P2-04 (`z8qgvcru1a`) | — | AC-10, AC-11 | `libs/common/src/messaging/**`, `libs/common/src/index.ts` | `pnpm build && pnpm typecheck` |
| T5 | P2-05 (`z8qgvcru1b`) | T1 | AC-12, AC-13 | `apps/processing-service/src/application/ports/batch-writer.port.ts`, `apps/processing-service/src/infrastructure/postgres/pg.pool.ts`, `apps/processing-service/src/infrastructure/postgres/batch-writer.ts` | `pnpm build && pnpm typecheck` |
| T6 | P2-06 (`z8qgvcru1c`) | T3, T4, T5 | AC-14, AC-15, AC-16, AC-17 | `apps/processing-service/src/application/ports/object-reader.port.ts`, `apps/processing-service/src/application/ports/processing-job.repository.port.ts`, `apps/processing-service/src/application/progress-throttle.ts`, `apps/processing-service/src/application/process-import.use-case.ts`, `apps/processing-service/src/infrastructure/s3/object-reader.ts`, `apps/processing-service/src/infrastructure/postgres/processing-job.repository.ts`, `apps/processing-service/src/interface/consumers/process-command.consumer.ts` | `pnpm build && pnpm typecheck && pnpm test --runInBand apps/processing-service/src/application` |
| T7 | P2-07 (`z8qgvcru1d`) | T4 | AC-18 | `libs/common/src/outbox/**`, `libs/common/src/index.ts` | `pnpm build && pnpm typecheck` |
| T8 | P2-08 (`z8qgvcru1e`) | T6, T7, T9 | AC-19, AC-20 | `apps/processing-service/src/application/handle-dlq.use-case.ts`, `apps/processing-service/src/interface/consumers/dlq.consumer.ts`, `apps/processing-service/src/interface/shutdown.ts`, `apps/processing-service/src/app.module.ts`, `apps/processing-service/src/main.ts`, `.env.example` | `pnpm build && pnpm typecheck && pnpm lint` |
| T9 | P2-09 (`z8qgvcru1f`) | T5 | AC-21 | `apps/processing-service/src/infrastructure/postgres/row-errors.reader.ts`, `apps/processing-service/src/interface/http/internal-token.guard.ts`, `apps/processing-service/src/interface/http/internal-errors.controller.ts` | `pnpm build && pnpm typecheck` |

## Task Definitions

### T1 — Domain row validator (`P2-01`)
- **Goal**: Implement pure, framework-free domain parsers and row validator covering all §6.1 rules.
- **Context**: Core business validation of bank transactions before bulk PostgreSQL writes.
- **Requirements**: Parse `date` (`dd/MM/yyyy HH:mm:ss` real calendar date `+07:00`, XLSX `Date` wall-clock `+07:00`, Excel serial `+07:00`), `content` (trim, non-empty, `<= 2000`, strip one leading `'` before `=+-@`), `amount` (optional sign, `.` thousands in 3s or plain digits, integer XLSX numeric, non-zero, signed `bigint` bounds), `type` (`Deposit`/`Withdraw` case-insensitive), and sign vs type mismatch. Collect all errors per row.
- **Implementation Hints**: Import only `RowErrorCode`/`RowFieldError` types from `@bankrec/contracts`; keep zero runtime framework imports in `apps/processing-service/src/domain/`.
- **Constraints**: Do not import NestJS, `pg`, `exceljs`, or `csv-parse`.
- **Acceptance Criteria**:
  - [ ] All §6.1 valid and invalid cases handled cleanly (AC-1..AC-4)
  - [ ] Multi-error rows return every applicable error code
- **Verification Steps**: `pnpm typecheck && pnpm test --runInBand apps/processing-service/src/domain`

### T2 — CSV streaming parser (`P2-02`)
- **Goal**: Define `FileParser` strategy port and implement streaming `CsvFileParser`.
- **Context**: Stream CSVs of arbitrary size with flat memory and accurate physical line tracking.
- **Requirements**: Install `csv-parse`, `exceljs`, `pg-copy-streams`, `pg-cursor`, `pg`, `@aws-sdk/client-s3` (and types) in `apps/processing-service`; define `FileParser` async iterable port and `UnrecoverableFileError`; parse UTF-8 with BOM stripped, case-insensitive/trimmed headers, extra columns ignored, empty rows skipped with accurate physical `rowNo`, missing header throws `INVALID_HEADER`.
- **Implementation Hints**: Use `csv-parse` `parse({ bom: true, relax_column_count: true, skip_empty_lines: false })` tracking 1-based physical line counter.
- **Constraints**: Do not load full file into memory.
- **Acceptance Criteria**:
  - [ ] BOM, mixed-case header, extra columns, and blank rows handled with accurate `rowNo` (AC-5)
  - [ ] Missing header throws `UnrecoverableFileError('INVALID_HEADER')` (AC-6)
- **Verification Steps**: `pnpm typecheck && pnpm test --runInBand apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts`

### T3 — XLSX streaming parser, magic bytes & zip-bomb guard (`P2-03`)
- **Goal**: Implement magic-byte detection, ZIP Central Directory zip-bomb guard, and multi-sheet streaming `XlsxFileParser`.
- **Context**: Safely ingest multi-sheet `.xlsx` files while rejecting legacy `.xls`, disguised binaries, and zip bombs before decompression.
- **Requirements**: Inspect leading magic bytes (`D0 CF 11 E0 A1 B1 1A E1` OLE2 `.xls` and binaries rejected with `UNSUPPORTED_FILE_TYPE`); parse ZIP EOCD/CD (including ZIP64) verifying entry count `<= XLSX_MAX_ENTRIES` and total uncompressed bytes `<= XLSX_MAX_UNCOMPRESSED_BYTES` (`ZIP_BOMB_DETECTED`); stream all worksheets via `ExcelJS.stream.xlsx.WorkbookReader` restarting `rowNo` per sheet and preserving `text`/`number`/`date` cell kinds.
- **Implementation Hints**: Use `fs.promises.open` random-access reads on temp file (or Buffer) for ZIP EOCD/CD inspection before passing to `WorkbookReader`.
- **Constraints**: Reject zip bombs before decompression; never trust file extension.
- **Acceptance Criteria**:
  - [ ] 2-sheet workbook reads all sheets with restarted `rowNo` and preserved cell types (AC-7)
  - [ ] `.xls` and binary files rejected by magic bytes (AC-8)
  - [ ] Oversized/too-many-entry zip rejected with `ZIP_BOMB_DETECTED` before decompression (AC-9)
- **Verification Steps**: `pnpm typecheck && pnpm test --runInBand apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts`

### T4 — RabbitMQ `MessageBus` adapter & idempotent topology (`P2-04`)
- **Goal**: Implement reusable `MessageBus` port, `assertBankRecTopology`, and `AmqpMessageBusAdapter` in `libs/common`.
- **Context**: Shared broker adapter for both `processing-service` and `import-service`.
- **Requirements**: Declare `import.commands` (direct), `import.events` (topic), `import.dlx` (direct), and quorum queues `import.commands.q` (`x-delivery-limit=3`, DLX `import.dlx`), `import.events.import-service.q`, `import.commands.dlq` idempotently. Confirm channel for persistent (`deliveryMode: 2`) publishing with `messageId`, `correlationId`, `type`. Manual ack only, configurable `prefetch` (`1` for commands), `cancelConsumer` for graceful shutdown.
- **Implementation Hints**: Import topology constants from `@bankrec/contracts`; reuse `amqplib` already in `libs/common/package.json`.
- **Constraints**: Never use `noAck: true`; never emit unhandled connection/channel `'error'` events.
- **Acceptance Criteria**:
  - [ ] Double topology declaration succeeds with quorum queues and `x-delivery-limit=3` (AC-10)
  - [ ] Confirm publishing sets AMQP properties and manual ack works (AC-11)
- **Verification Steps**: `pnpm build && pnpm typecheck`

### T5 — Fenced PostgreSQL `BatchWriter` (`P2-05`)
- **Goal**: Implement fenced transaction + `pg-copy-streams` `COPY` batch writer for `ledger.transactions` and `ledger.row_errors`.
- **Context**: Guarantees atomic 10,000-row commits and blocks zombie workers before streaming rows.
- **Requirements**: `BEGIN` → fencing `UPDATE ledger.processing_jobs` checking `job_id`, `locked_by`, `status = 'PROCESSING'`, and `(last_sheet_no, last_row_no)` → 0 rows rolls back and throws `LeaseLostError` → `COPY` valid rows into `ledger.transactions` and error rows into `ledger.row_errors` with proper PostgreSQL TEXT escaping → `COMMIT`.
- **Implementation Hints**: Use `pg-copy-streams` `from()` with `pipeline()` over a single `PoolClient` inside an explicit transaction.
- **Constraints**: Fencing `UPDATE` MUST execute before any `COPY`; never touch schemas outside `ledger`.
- **Acceptance Criteria**:
  - [ ] Valid + invalid rows and checkpoint commit atomically; duplicate key rolls back batch (AC-12)
  - [ ] Lost lease / stale checkpoint throws `LeaseLostError` with 0 rows written (AC-13)
- **Verification Steps**: `pnpm build && pnpm typecheck`

### T6 — Command consumer, S3 reader & `ProcessImportUseCase` (`P2-06`)
- **Goal**: Implement S3 streaming reader, `ProcessImportUseCase`, `ProgressThrottle`, and `ProcessCommandConsumer`.
- **Context**: Orchestrates end-to-end file ingestion with lease fencing, crash resume, progress throttling, and unrecoverable error handling.
- **Requirements**: Upsert `ledger.processing_jobs`, re-emit terminal results, drop live-locked jobs, acquire lease, stream from S3 (`@aws-sdk/client-s3`), skip rows `<= (last_sheet_no, last_row_no)`, validate & commit batches, emit throttled `import.process.progressed` (`<= 1/s`, monotonic `seq`), handle `UnrecoverableFileError` → immediate `FAILED` + ack, handle transient error → release own lease + `nack(true)`, commit terminal status + outbox event before `ack`.
- **Implementation Hints**: Use `runWithCorrelationId(envelope.correlationId, ...)` and `@bankrec/contracts` Zod schemas; never log raw row content.
- **Constraints**: Ack only after DB commit; never log row data.
- **Acceptance Criteria**:
  - [ ] 10k-row CSV and 2-sheet XLSX processed; duplicate command writes 0 duplicate rows (AC-14)
  - [ ] Mid-file crash resumes across sheet boundary with 0 gaps/duplicates (AC-15)
  - [ ] Progress events throttled to `<= 1/s` with monotonic `seq` (AC-16)
  - [ ] Corrupt/unrecoverable files fail immediately and ack (AC-17)
- **Verification Steps**: `pnpm build && pnpm typecheck && pnpm test --runInBand apps/processing-service/src/application`

### T7 — Shared `OutboxRelay` (`P2-07`)
- **Goal**: Implement schema-parameterized `OutboxRelay` in `libs/common/src/outbox/`.
- **Context**: Reliably publishes outbox rows to RabbitMQ across multiple service replicas.
- **Requirements**: Whitelist schema (`'ledger' | 'import'`); poll `SELECT id, routing_key, payload, created_at FROM <schema>.outbox WHERE published_at IS NULL ORDER BY created_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED`; map `routing_key` to exchange; publish with broker confirms (`messageId = row.id`); update `published_at = now()`; expose `start()`, `stop()`, `pollOnce()`.
- **Implementation Hints**: Use `MessageBus` port from T4 and `pg.Pool`.
- **Constraints**: Never interpolate unvalidated schema names into SQL.
- **Acceptance Criteria**:
  - [ ] Concurrent relay instances do not publish the same row simultaneously (AC-18)
  - [ ] Crash after publish before update republishes with identical `messageId` (AC-18)
- **Verification Steps**: `pnpm build && pnpm typecheck`

### T8 — DLQ consumer, graceful shutdown & NestJS app wiring (`P2-08`)
- **Goal**: Implement `DlqConsumer`, `HandleDlqUseCase`, `ShutdownCoordinator`, and wire all Processing Service modules in `AppModule` and `main.ts`.
- **Context**: Ensures poison messages terminate as `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) and deploys/scale-in resume cleanly without consuming `x-delivery-limit`.
- **Requirements**: Consume `import.commands.dlq` → atomically mark `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) + insert `import.process.failed` outbox row → ack. On `SIGTERM`/`OnApplicationShutdown`: stop consumers, let active batch finish or roll back, atomically release lease + insert deterministic `resume` command (`resumeMessageId`, `payload.resume = true`) into `ledger.outbox`, ack original message (never `nack`), flush outbox, close connections. Wire `AppModule` (with `HealthModule` DB/RabbitMQ indicators) and `app.enableShutdownHooks()` in `main.ts`.
- **Implementation Hints**: Use `resumeMessageId` from `@bankrec/contracts`; keep background consumers toggleable via `ENABLE_WORKERS` env (default `true`, configurable `false` for pure HTTP tests).
- **Constraints**: Never `nack` on `SIGTERM`.
- **Acceptance Criteria**:
  - [ ] Dead-lettered message marks job `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) + outbox failed event (AC-19)
  - [ ] Graceful shutdown releases lease, writes deterministic `resume` command, acks without `nack`, and is idempotent on repeated shutdown (AC-20)
- **Verification Steps**: `pnpm build && pnpm typecheck && pnpm lint`

### T9 — Internal streamed errors endpoint (`P2-09`)
- **Goal**: Implement `RowErrorsReader`, `InternalTokenGuard`, and `InternalErrorsController` (`GET /internal/jobs/:jobId/errors`).
- **Context**: Allows `import-service` to fetch paged JSON or cursor-streamed NDJSON errors without loading 1M rows in memory.
- **Requirements**: Constant-time `X-Internal-Token` comparison (`SHA-256` + `crypto.timingSafeEqual`) returning `401` `application/problem+json` on missing/invalid token; UUID validation on `jobId` (`400`); keyset JSON pagination on `(sheet_no, row_no)` (`?cursor=&limit=`); `?stream=ndjson` backed by `pg-cursor` with Express backpressure and client-disconnect cleanup.
- **Implementation Hints**: Use `pg-cursor` on a checked-out `PoolClient` released in `finally`; return `ErrorRowDto`-compatible objects.
- **Constraints**: Never buffer all error rows in memory in stream mode; never leak raw token or DB internals in error responses.
- **Acceptance Criteria**:
  - [ ] Missing/wrong `X-Internal-Token` returns `401`; invalid `jobId`/params return `400`; keyset JSON and NDJSON stream return all rows in `(sheet_no, row_no)` order (AC-21)
- **Verification Steps**: `pnpm build && pnpm typecheck`

## Task Readiness Lint Report

- **Total tasks**: 9
- **Blocker-free**: 9/9 (`PASS`)
- **AC Traceability**: 21/21 ACs covered; every task maps to specific ACs; zero circular dependencies; non-overlapping parallel file scopes.
- **Decision**: Ready for Stage 3 (`tp-build`).
