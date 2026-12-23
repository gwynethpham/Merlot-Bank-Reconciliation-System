---
feature: "p2-processing-service"
status: "completed"
mode: "planned"
base_commit: "c3d30ae17284a31e909d7268bd1f9b848a881c77"
branch: "feat/p2-processing-service"
completed_at: "2026-12-23T00:21:00+07:00"
---

# Build Execution Log: Phase 2 — Processing Service (P2-01..P2-09)

## 1. Wave Execution Summary

| Wave | Task ID | Task Subject | ACs Served | File Scope | Verification Command | Exit | Attempts | Log | Status |
| ---- | ------- | ------------ | ---------- | ---------- | -------------------- | ---- | -------- | --- | ------ |
| 1 | T1 (`P2-01`) | Domain row validator | AC-1..AC-4 | `apps/processing-service/src/domain/**` | `pnpm build && pnpm typecheck` | 0 | 1 | `logs/build-typecheck.log` | DONE |
| 1 | T4 (`P2-04`) | RabbitMQ MessageBus adapter + topology | AC-10, AC-11 | `libs/common/src/messaging/**` | `pnpm build && pnpm typecheck` | 0 | 1 | `logs/build-typecheck.log` | DONE |
| 2 | T2 (`P2-02`) | CSV streaming parser | AC-5, AC-6 | `apps/processing-service/src/application/ports/file-parser.port.ts`, `csv.parser.ts` | `pnpm build && pnpm typecheck` | 0 | 1 | `logs/build-typecheck.log` | DONE |
| 2 | T3 (`P2-03`) | XLSX parser, magic bytes, zip-bomb guard | AC-7..AC-9 | `apps/processing-service/src/infrastructure/parsers/**` | `pnpm build && pnpm typecheck` | 0 | 2 | `logs/build-typecheck.log` | DONE |
| 2 | T5 (`P2-05`) | Fenced PostgreSQL COPY batch writer | AC-12, AC-13 | `apps/processing-service/src/infrastructure/postgres/batch-writer.ts` | `pnpm build && pnpm typecheck` | 0 | 1 | `logs/build-typecheck.log` | DONE |
| 2 | T7 (`P2-07`) | Shared OutboxRelay (`SKIP LOCKED`) | AC-18 | `libs/common/src/outbox/**` | `pnpm build && pnpm typecheck` | 0 | 1 | `logs/build-typecheck.log` | DONE |
| 3 | T6 (`P2-06`) | Command consumer, S3 reader, ProcessImportUseCase | AC-14..AC-17 | `apps/processing-service/src/application/**`, `infrastructure/s3/**`, `interface/consumers/**` | `pnpm build && pnpm typecheck` | 0 | 2 | `logs/build-typecheck.log` | DONE |
| 3 | T9 (`P2-09`) | Internal streamed errors endpoint | AC-21 | `apps/processing-service/src/infrastructure/postgres/row-errors.reader.ts`, `interface/http/**` | `pnpm build && pnpm typecheck` | 0 | 2 | `logs/build-typecheck.log` | DONE |
| 4 | T8 (`P2-08`) | DLQ consumer, graceful shutdown, app wiring | AC-19, AC-20 | `dlq.consumer.ts`, `shutdown.ts`, `app.module.ts`, `main.ts`, `.env.example` | `pnpm build && pnpm typecheck && pnpm lint` | 0 | 2 | `logs/build-lint.log` | DONE |

## 2. Changed Files Inventory

- `libs/common/package.json` — added `@bankrec/contracts` workspace dependency
- `libs/common/src/logging/index.ts` — re-exported `type PinoLogger` from `pino`
- `libs/common/src/messaging/` — `message-bus.port.ts`, `topology.ts`, `amqp.adapter.ts`, `index.ts` (T4)
- `libs/common/src/outbox/` — `outbox-relay.ts`, `index.ts` (T7)
- `libs/common/src/index.ts` — exported messaging & outbox modules (T4, T7)
- `apps/processing-service/package.json`, `pnpm-lock.yaml` — added `csv-parse`, `exceljs`, `pg`, `pg-copy-streams`, `pg-cursor`, `@aws-sdk/client-s3` and dev `@types/*` (T2)
- `apps/processing-service/src/domain/` — `types.ts`, `date.ts`, `amount.ts`, `content.ts`, `type.ts`, `row-validator.ts`, `index.ts` (T1)
- `apps/processing-service/src/application/` — `errors.ts`, `progress-throttle.ts`, `process-import.use-case.ts`, `handle-dlq.use-case.ts`, `ports/*.ts` (T2, T5, T6, T8)
- `apps/processing-service/src/infrastructure/` — `parsers/{file-type,csv.parser,xlsx.parser,parser.registry}.ts`, `postgres/{pg.pool,batch-writer,processing-job.repository,row-errors.reader}.ts`, `s3/object-reader.ts` (T2, T3, T5, T6, T9)
- `apps/processing-service/src/interface/` — `consumers/{process-command,dlq}.consumer.ts`, `http/{internal-token.guard,internal-errors.controller}.ts`, `shutdown.ts` (T6, T8, T9)
- `apps/processing-service/src/app.module.ts`, `apps/processing-service/src/main.ts`, `.env.example` — full service wiring and shutdown hooks (T8)

## 3. Build & Static Check Results

- **Compile**: `pnpm build` → exit `0` (`logs/build-compile.log`), new errors vs baseline: 0
- **Typecheck**: `pnpm typecheck` → exit `0` (`logs/build-typecheck.log`), new errors vs baseline: 0
- **Linter**: `pnpm lint` → exit `0` (`logs/build-lint.log`), new errors vs baseline: 0

## 4. Scope Check

- Out-of-scope files: none (all modified/created files are within `execution-plan.md` scopes plus planned `pnpm-lock.yaml` and `libs/common/src/logging/index.ts` type re-export).

## 5. Suppression & Stub Scan

- Hits: none (`ZERO_HITS_DIFF` and `ZERO_HITS_NEW_FILES`).

## 6. Remediation Log (Cycle 1 — `R-1`..`R-12`)

| Finding | Root Cause | Fix (files) | Regression Test Added | Status |
| ------- | ---------- | ----------- | --------------------- | ------ |
| R-1 | `CsvFileParser` wrapped transient stream I/O errors into `UnrecoverableFileError('CORRUPT_FILE')` | `apps/processing-service/src/infrastructure/parsers/csv.parser.ts` (propagate source errors; wrap only `CsvError` / `CSV_*`) | `csv.parser.spec.ts › R-1` | fixed |
| R-2 | `OutboxRelay.pollOnce()` skipped `ROLLBACK` when `UPDATE`/`COMMIT` failed after a mid-batch `publish()` error | `libs/common/src/outbox/outbox-relay.ts` (`let committed = false`; rollback whenever `!committed`) | `messaging-outbox.integration.spec.ts › AC-18` (R-2 check) | fixed |
| R-3 | `InternalErrorsController` flushed HTTP 200 before cursor read and called clean `res.end()` on error; `ProblemDetailsExceptionFilter` lacked `headersSent` guard | `apps/processing-service/src/interface/http/internal-errors.controller.ts`, `libs/common/src/http/problem.filter.ts` | `internal-errors.integration.spec.ts › R-3` | fixed |
| R-4 | `ShutdownCoordinator` had separate `shuttingDown` field from `AppModule`'s `SHUTDOWN_FLAG_TOKEN`; AC-20 didn't test `ShutdownCoordinator` + `ProcessCommandConsumer` | `apps/processing-service/src/interface/shutdown.ts`, `apps/processing-service/src/app.module.ts` | `dlq-shutdown.integration.spec.ts › AC-20` (rewritten end-to-end) | fixed |
| R-5 | Zip-bomb guard trusted only ZIP Central Directory `uncompressedSize` without runtime inflated byte cap or temp spill compressed cap | `apps/processing-service/src/infrastructure/parsers/file-type.ts` (`verifyActualZipInflatedSize`), `xlsx.parser.ts` (compressed spill `Transform`) | `xlsx.parser.spec.ts › AC-9` (spoofed CD DEFLATE bomb + spill cap) | fixed |
| R-6 | `ProcessImportUseCase` logged raw `err` leaking `pg` `DatabaseError.where`/`detail` row content; `\u0000` NUL bytes could abort `COPY` | `apps/processing-service/src/application/process-import.use-case.ts` (`sanitizeErrorForLog`), `libs/common/src/logging/pino-logger.ts`, `domain/content.ts`, `infrastructure/postgres/batch-writer.ts` | `process-import-logging.spec.ts › R-6`, `row-validator.spec.ts › AC-4` | fixed |
| R-7 | `peekStreamFileType` background pump leaked `'drain'` listener if `replay` was destroyed early | `apps/processing-service/src/infrastructure/parsers/file-type.ts` | `csv.parser.spec.ts › R-7` | fixed |
| R-8 | AC-11 test used `import.events` and acked immediately without proving `prefetch = 1` manual ack gating | `tests/p2-processing/messaging-outbox.integration.spec.ts` | `messaging-outbox.integration.spec.ts › AC-11` | fixed |
| R-9 | `markFailedFromDlq` skipped jobs already `FAILED` at an earlier `attempt` when a retry dead-lettered | `apps/processing-service/src/infrastructure/postgres/processing-job.repository.ts` | `dlq-shutdown.integration.spec.ts › AC-19` (R-9 check) | fixed |
| R-10 | `ProcessCommandConsumer` & `DlqConsumer` stored single `inFlight` promise instead of a `Set` | `apps/processing-service/src/interface/consumers/process-command.consumer.ts`, `dlq.consumer.ts` | Covered by consumer shutdown lifecycle | fixed |
| R-11 | `InternalTokenGuard` didn't log auth failures; `createLedgerPgPool` lacked optional TLS `ssl` config | `apps/processing-service/src/interface/http/internal-token.guard.ts`, `pg.pool.ts`, `app.module.ts` | `internal-errors.integration.spec.ts › AC-21` | fixed |
| R-12 | `date.ts` checked `wholeDays === 60` before rounding `totalSeconds` and used `Date.UTC` for years `< 100` | `apps/processing-service/src/domain/date.ts` | `row-validator.spec.ts › AC-3` (`59.9999999`) | fixed |

## 7. Deviations or Blockers

- None.
