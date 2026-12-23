## Summary & Goal

Implements **Phase 2 — Processing Service (`P2-01`..`P2-09`)** of the Bank Reconciliation System per `docs/instruction.md`, delivering end-to-end streaming bank transaction ingestion, domain validation, fenced bulk PostgreSQL `COPY` persistence, RabbitMQ quorum-queue messaging & `SKIP LOCKED` outbox relay, DLQ/graceful `SIGTERM` shutdown, and the internal `X-Internal-Token`-guarded streamed error report API.

- **ClickUp List**: [Phase 2 — Processing Service (23/12 PM · T1)](https://app.clickup.com/1100320000031059/v/l/li/1100320000234977)
- **Tickets**: `P2-01` (`z8qgvcru17`), `P2-02` (`z8qgvcru18`), `P2-03` (`z8qgvcru19`), `P2-04` (`z8qgvcru1a`), `P2-05` (`z8qgvcru1b`), `P2-06` (`z8qgvcru1c`), `P2-07` (`z8qgvcru1d`), `P2-08` (`z8qgvcru1e`), `P2-09` (`z8qgvcru1f`)

## Key Changes

- **P2-01 (`apps/processing-service/src/domain/`)**: Pure, framework-free domain parsers (`date.ts`, `amount.ts`, `content.ts`, `type.ts`, `row-validator.ts`) enforcing every §6.1 rule (VND `.` thousands grouping, unsigned amount sign inference, `bigint` bounds, calendar dates in `+07:00`, XLSX native `Date` & Excel serial wall-clock conversion, single leading `'` stripping before `=+-@`, NUL-byte rejection, multi-error collection).
- **P2-02 (`apps/processing-service/src/infrastructure/parsers/csv.parser.ts`)**: `FileParser` strategy port and streaming `CsvFileParser` (`csv-parse`) with UTF-8 BOM stripping, case-insensitive trimmed headers, extra column ignoring, empty row skipping with physical `row_no`, `INVALID_HEADER` failure, and transient I/O error propagation.
- **P2-03 (`apps/processing-service/src/infrastructure/parsers/xlsx.parser.ts`, `file-type.ts`)**: Magic-byte file detection rejecting `.xls` OLE2 and binary files, pure-TS ZIP Central Directory inspection + O(1)-RAM runtime DEFLATE inflated byte guard + compressed stream spill cap, and multi-sheet streaming `XlsxFileParser` (`exceljs` `WorkbookReader` fed one worksheet at a time in canonical metadata-first ZIP order).
- **P2-04 (`libs/common/src/messaging/`)**: Shared `MessageBus` port, `assertBankRecTopology` (idempotent `import.commands`, `import.events`, `import.dlx`, quorum queues with `x-delivery-limit = 3`), and `AmqpMessageBusAdapter` with publisher confirms, persistent `deliveryMode = 2` + AMQP properties, `prefetch = 1`, and manual ack.
- **P2-05 (`apps/processing-service/src/infrastructure/postgres/batch-writer.ts`)**: Fenced PostgreSQL `BatchWriter` executing fencing `UPDATE ledger.processing_jobs` before `pg-copy-streams` `COPY` into `ledger.transactions` and `ledger.row_errors` in a single atomic transaction (`BATCH_SIZE = 10000`), aborting zombie workers with `LeaseLostError` before streaming any rows.
- **P2-06 (`apps/processing-service/src/application/`, `infrastructure/s3/`, `interface/consumers/process-command.consumer.ts`)**: Streaming `S3ObjectReader`, `PostgresProcessingJobRepository`, `ProgressThrottle` (`<= 1/s` per job with crash/retry-monotonic `seq`), `ProcessImportUseCase` (lease acquisition, terminal re-emit, live-lock drop, resume skipping `<= (last_sheet_no, last_row_no)` across sheet boundaries, immediate `FAILED` + ack for unrecoverable files, PII-safe sanitized error logging), and `ProcessCommandConsumer`.
- **P2-07 (`libs/common/src/outbox/outbox-relay.ts`)**: Schema-allowlisted (`ledger` | `import`) `OutboxRelay` using `SELECT ... FOR UPDATE SKIP LOCKED`, routing-key → exchange mapping, publisher confirms, atomic `published_at` update, and rollback safety.
- **P2-08 (`apps/processing-service/src/interface/consumers/dlq.consumer.ts`, `shutdown.ts`, `app.module.ts`, `main.ts`)**: `DlqConsumer` marking dead-lettered commands `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) + outbox failed event (including retry attempts), and `ShutdownCoordinator` (`app.enableShutdownHooks()`) sharing `SHUTDOWN_FLAG_TOKEN` to stop consumers, finish active batch, atomically release lease + write deterministic `resume` command (`resumeMessageId`) into `ledger.outbox`, ack without `nack`, flush outbox, and close connections.
- **P2-09 (`apps/processing-service/src/interface/http/`, `infrastructure/postgres/row-errors.reader.ts`)**: Internal `GET /internal/jobs/:jobId/errors` guarded by constant-time `X-Internal-Token` (`SHA-256` + `timingSafeEqual` + audit warning on 401), keyset JSON pagination on `(sheet_no, row_no)`, and `pg-cursor`-backed NDJSON stream with backpressure and pre-header/mid-stream error handling.

## Acceptance Criteria & Test Evidence

| AC ID | Scenario | Test Suite | Red Check | Result |
| ----- | -------- | ---------- | --------- | ------ |
| AC-1..AC-4 | Domain row validator (all §6.1 rules + multi-error) | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | RED→GREEN | PASS |
| AC-5, AC-6 | Streaming CSV parser (BOM, headers, extra cols, blank rows, missing header) | `apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts` | RED→GREEN | PASS |
| AC-7..AC-9 | Multi-sheet XLSX parser, magic bytes, CD + runtime zip-bomb guard | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | RED→GREEN | PASS |
| AC-10, AC-11 | Idempotent RabbitMQ quorum topology, publisher confirms, `prefetch=1` manual ack | `tests/p2-processing/messaging-outbox.integration.spec.ts` | RED→GREEN | PASS |
| AC-12, AC-13 | Atomic fenced `COPY` batch writer, unique rollback, zombie fencing | `tests/p2-processing/batch-writer.integration.spec.ts` | RED→GREEN | PASS |
| AC-14, AC-15, AC-17 | 10k CSV & 2-sheet XLSX end-to-end, duplicate command, cross-sheet resume, corrupt files | `tests/p2-processing/command-processing.integration.spec.ts` | RED→GREEN | PASS |
| AC-16 | Progress throttle (`<= 1/s`) & monotonic `seq` + PII-safe error logging | `apps/processing-service/src/application/__tests__/*.spec.ts` | RED→GREEN | PASS |
| AC-18 | Shared `OutboxRelay` concurrent `SKIP LOCKED`, crash republish, rollback safety | `tests/p2-processing/messaging-outbox.integration.spec.ts` | RED→GREEN | PASS |
| AC-19, AC-20 | DLQ `DELIVERY_LIMIT_EXCEEDED` (incl. retry) & `ShutdownCoordinator` `SIGTERM` resume | `tests/p2-processing/dlq-shutdown.integration.spec.ts` | RED→GREEN | PASS |
| AC-21 | Internal errors API `X-Internal-Token` auth, keyset JSON, `pg-cursor` NDJSON stream | `tests/p2-processing/internal-errors.integration.spec.ts` | RED→GREEN | PASS |

- **Verification Summary**: `pnpm build` (exit 0), `pnpm typecheck` (exit 0), `pnpm lint` (exit 0), Prettier check (exit 0), `pnpm test --runInBand` (**21/21 suites, 52/52 tests passed**, 0 regressions vs baseline 24/24), Suppression scan (0 hits).

## Code & Security Review Verdict

- **Verdict**: `APPROVED` (Cycle 2 fresh-context independent subagent; `source-code-review` + `tp-security-review` `code-review` mode).
- **Security Gate (C1–C6)**: All 6 PASS.
- **Open Findings**: 0 CRITICAL, 0 HIGH, 0 MEDIUM, 0 LOW (all 12 Cycle 1 findings `R-1`..`R-12` verified fixed with regression tests).

## Assumptions & Residual Risks

- `INTERNAL_API_TOKEN` (from `.env.example`) is read with fallback to `INTERNAL_TOKEN` (`P2-09`).
- Monotonic `seq = attempt * 1_000_000_000_000 + (validRows + invalidRows)` (+1 for terminal events) preserves strict ordering across crashes, resumes, and retries without DB schema changes.
- 1M-row CSV/XLSX benchmark (`P4-03`) and full Docker Compose app container shutdown tests (`P3-09`) follow in Phases 3 and 4.
