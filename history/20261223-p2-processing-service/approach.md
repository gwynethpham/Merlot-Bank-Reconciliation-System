---
status: approved
last_reviewed: 2026-12-23
superseded_by: []
related_code:
  - libs/common/src/messaging/
  - libs/common/src/outbox/
  - apps/processing-service/src/
---

# Approach: Phase 2 — Processing Service

## Gap Analysis

| Component | Have | Need | Gap |
| --------- | ---- | ---- | --- |
| Domain validation | Empty `domain/` folder | Pure parsers for date, amount, content, type, sign-vs-type, multi-error collector | Build `domain/` module (P2-01) |
| Streaming parsers | Empty `application/`, `infrastructure/` | `FileParser` strategy, CSV stream parser, XLSX multi-sheet stream parser, magic-byte + zip-bomb guard | Build parser port, CSV/XLSX parsers, ZIP CD inspector (P2-02, P2-03) |
| Messaging & Outbox | Contract constants in `libs/contracts`; `amqplib` in `libs/common` | `MessageBus` port, `AmqpMessageBusAdapter` with idempotent topology & confirms, schema-parameterized `SKIP LOCKED` `OutboxRelay` | Build `libs/common/src/messaging` & `libs/common/src/outbox` (P2-04, P2-07) |
| Bulk DB writes | `ledger.*` tables migrated | Fenced `UPDATE` + `pg-copy-streams` `COPY` batch writer | Build `BatchWriter` port + Postgres adapter (P2-05) |
| Command & DLQ orchestration | Skeleton Nest app | S3 streaming reader, `ProcessImportUseCase`, `ProcessCommandConsumer`, `DlqConsumer`, `ShutdownCoordinator` | Build application use cases + AMQP consumers + shutdown hooks (P2-06, P2-08) |
| Internal errors API | `ProblemDetailsExceptionFilter` + `HealthModule` | `X-Internal-Token` guard, keyset JSON + `pg-cursor` NDJSON stream controller | Build `RowErrorsReader` + `InternalErrorsController` (P2-09) |

## Recommended Approach

Use hexagonal architecture inside `apps/processing-service` and shared infrastructure adapters in `libs/common`:
1. **Pure Domain (`src/domain/`)**: Zero external dependencies. Every field parser returns structured success or `RowFieldError`. `validateRow` runs all field parsers and returns either a valid `ValidatedTransaction` (with signed `bigint` amount and UTC `Date` from `+07:00`) or all accumulated `RowFieldError[]`.
2. **Streaming Parsers (`src/infrastructure/parsers/`)**:
   - CSV: peek initial bytes for magic-byte check, stream directly via `csv-parse` (`bom: true`, `relax_column_count: true`) keeping flat memory and exact physical `rowNo`.
   - XLSX: spill S3 stream to a temporary file (flat heap, cleaned up in `finally`), inspect ZIP EOCD/Central Directory in pure TypeScript (checking entry count & total uncompressed size including ZIP64) BEFORE opening `ExcelJS.stream.xlsx.WorkbookReader` with `styles: 'cache'` and `sharedStrings: 'cache'`.
3. **Shared Messaging & Outbox (`libs/common/src/messaging`, `libs/common/src/outbox`)**:
   - `AmqpMessageBusAdapter` declares exchanges/quorum queues idempotently, uses a dedicated confirm channel for publishing, and manual-ack consumer channels (`prefetch = 1` on commands) supporting graceful `cancelConsumer()`.
   - `OutboxRelay` is whitelisted to schema `'ledger' | 'import'`, maps routing keys to exchanges, locks rows with `FOR UPDATE SKIP LOCKED`, awaits confirms, and marks `published_at`.
4. **Fenced `COPY` Batching & Crash-Safe Orchestration**:
   - Every batch executes the fencing `UPDATE` on `ledger.processing_jobs` BEFORE streaming `COPY` into `ledger.transactions` and `ledger.row_errors`.
   - Transient failures release the worker's own lease (best-effort) before `nack(true)` so redelivery can retry immediately up to `x-delivery-limit = 3` and then route to `import.commands.dlq`.
   - Graceful `SIGTERM` cancels consumers, waits for the active batch, atomically releases lease + writes a deterministic `resume` command (`resumeMessageId`) into `ledger.outbox`, and `ack`s without `nack`.
5. **Internal Streamed Errors API**:
   - Constant-time `X-Internal-Token` verification (SHA-256 digest + `timingSafeEqual`).
   - `pg-cursor` streaming with backpressure (`res.write` + `'drain'` + `'close'` cleanup) for `?stream=ndjson` and keyset `(sheet_no, row_no)` pagination for JSON.

### Alternative Approaches
1. *Buffer full XLSX in memory for zip inspection*: Rejected because large XLSX files would spike heap memory and violate streaming design. Spilling to a temp file keeps heap flat and allows O(CD) random-access zip inspection.
2. *Row-by-row `INSERT` instead of `pg-copy-streams`*: Rejected because §3.2 & §8 explicitly mandate 10,000-row batches with PostgreSQL `COPY` for 1M-row throughput.

## Risk Map

| Component | Risk | Reason | Verification |
| --------- | ---- | ------ | ------------ |
| ExcelJS streaming `WorkbookReader` | MEDIUM | Cell type detection (Date vs Number vs RichText) and ESM import behavior in NodeNext/Jest | Unit tests with real generated `.xlsx` buffers (AC-7, AC-8, AC-9) |
| `pg-copy-streams` TEXT escaping | MEDIUM | Backslashes, tabs, newlines, JSON payloads in `COPY FROM STDIN` | Integration tests with tricky characters & unique-key rollback (AC-12, AC-13) |
| RabbitMQ quorum queue DLQ + graceful shutdown | MEDIUM | Timing of `x-delivery-limit=3`, consumer cancel vs ack on same channel | Live RabbitMQ 4.2 + PG 18 integration tests (AC-10, AC-11, AC-19, AC-20) |
| `pg-cursor` NDJSON backpressure & cleanup | LOW | Standard `pg-cursor` pattern, client release on disconnect | Integration tests with multi-sheet rows + auth guard tests (AC-21) |
| Security (X-Internal-Token, zip bomb, SQL, PII logs) | HIGH | Security signals triggered | Dedicated `tp-security-review` pass in Stage 5 |
