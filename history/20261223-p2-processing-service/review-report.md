---
feature: "p2-processing-service"
verdict: "APPROVED"
reviewed_commit: "c3d30ae17284a31e909d7268bd1f9b848a881c77"
diff_fingerprint: "9ded0d04ddfd9489d3c258654aa8ac245ae64edf"
review_cycle: 2
reviewer: "subagent"
security_review_ran: true
---

# Review Report: Phase 2 — Processing Service (P2-01..P2-09)

## 1. Verdict

**Verdict: `APPROVED`**

- Open findings — CRITICAL: 0 | HIGH: 0 | MEDIUM: 0 | LOW: 0
- Resolved Cycle 1 findings — HIGH: 6 (`R-1`..`R-6`), MEDIUM: 4 (`R-7`..`R-10`), LOW: 2 (`R-11`..`R-12`) — all 12 verified fixed in Cycle 2.
- Blocking open findings: none
- Independent verification executed in Cycle 2: `pnpm lint` (pass), `pnpm typecheck` (pass), `pnpm test` (21/21 suites, 52/52 tests pass), full working-tree diff review against `c3d30ae17284a31e909d7268bd1f9b848a881c77`, suppression scan (0 hits), domain purity check (pass), schema isolation check (pass), and `tp-security-review` (`code-review` mode, C1–C6 PASS).

## 2. AC Compliance Table

| AC ID | Implemented At | Matches Spec? | Covering Test | Test Fails If Broken? | Notes |
| ----- | -------------- | ------------- | ------------- | --------------------- | ----- |
| AC-1 | `apps/processing-service/src/domain/amount.ts:31-104`, `row-validator.ts:35-62` | YES | `row-validator.spec.ts › AC-1` (2 tests) | YES | Covers grouped VND, plain digits, unsigned sign inference, XLSX whole numbers, bigint bounds, zero/decimal/bad grouping rejection. |
| AC-2 | `apps/processing-service/src/domain/type.ts:19-33`, `row-validator.ts:36-49` | YES | `row-validator.spec.ts › AC-2` | YES | Covers `+`/Withdraw, `-`/Deposit, negative numeric/Deposit, invalid type, trimmed case-insensitive types. |
| AC-3 | `apps/processing-service/src/domain/date.ts:54-169` | YES | `row-validator.spec.ts › AC-3` | YES | Exact `+07:00` conversion for text, native XLSX `Date`, and Excel serial; rejects `31/02/2020`, `29/02/2021`, serial `60`, and `59.9999999` (`R-12` fixed). |
| AC-4 | `apps/processing-service/src/domain/content.ts:23-57`, `row-validator.ts:12-34` | YES | `row-validator.spec.ts › AC-4` | YES | Strips single leading `'` before `=+-@`, preserves `'normal`, rejects NUL bytes and >2000-char content, collects all 4 error codes in one pass. |
| AC-5 | `apps/processing-service/src/infrastructure/parsers/csv.parser.ts:93-176` | YES | `csv.parser.spec.ts › AC-5` | YES | Strips UTF-8 BOM, case-insensitive trimmed headers, ignores extra columns, skips blank rows with physical `rowNo`. |
| AC-6 | `apps/processing-service/src/infrastructure/parsers/csv.parser.ts:118-127,170-175` | YES | `csv.parser.spec.ts › AC-6` | YES | Throws `UnrecoverableFileError('INVALID_HEADER')` for missing required columns or whitespace-only files. |
| AC-7 | `apps/processing-service/src/infrastructure/parsers/xlsx.parser.ts:165-335` | YES | `xlsx.parser.spec.ts › AC-7` | YES | Iterates all sheets (`sheetNo = 1..n`), restarts `rowNo` per sheet, preserves `date`/`number`/`text` cell kinds. |
| AC-8 | `apps/processing-service/src/infrastructure/parsers/file-type.ts:70-111` | YES | `xlsx.parser.spec.ts › AC-8` | YES | Rejects OLE2 `.xls` and PDF/binary files via magic bytes with `UNSUPPORTED_FILE_TYPE`. |
| AC-9 | `apps/processing-service/src/infrastructure/parsers/file-type.ts:262-453,606-707`, `xlsx.parser.ts:193-231` | YES | `xlsx.parser.spec.ts › AC-9` | YES | Checks Central Directory limits, actual runtime inflated bytes via `verifyActualZipInflatedSize` (blocks spoofed CD sizes), and compressed stream spill cap (`R-5` fixed). |
| AC-10 | `libs/common/src/messaging/topology.ts:33-82`, `amqp.adapter.ts:96-113` | YES | `messaging-outbox.integration.spec.ts › AC-10` | YES | Double `assertTopology()` succeeds; RabbitMQ Management API verifies quorum queues, `x-delivery-limit = 3`, and `import.dlx`. |
| AC-11 | `libs/common/src/messaging/amqp.adapter.ts:115-218` | YES | `messaging-outbox.integration.spec.ts › AC-11` | YES | Publishes to `import.commands`/`import.process.requested`, verifies broker confirm and AMQP properties, holds msg1 unacked to prove `prefetch = 1` blocks msg2 until manual `ack()` (`R-8` fixed). |
| AC-12 | `apps/processing-service/src/infrastructure/postgres/batch-writer.ts:118-174` | YES | `batch-writer.integration.spec.ts › AC-12` | YES | Atomic `COPY` + checkpoint update + rollback on duplicate `(job_id, sheet_no, row_no)` verified against PostgreSQL 18; `sanitizeJsonForPg` neutralizes `\u0000` in `raw_data`. |
| AC-13 | `apps/processing-service/src/infrastructure/postgres/batch-writer.ts:123-152` | YES | `batch-writer.integration.spec.ts › AC-13` | YES | Fencing `UPDATE` returns 0 rows, rolls back, throws `LeaseLostError`, inserts 0 rows. |
| AC-14 | `apps/processing-service/src/application/process-import.use-case.ts:67-270` | YES | `command-processing.integration.spec.ts › AC-14` | YES | 10,000-row CSV (9,995 valid + 5 invalid), 2-sheet XLSX, and duplicate command delivery idempotency verified against PostgreSQL + SeaweedFS. |
| AC-15 | `apps/processing-service/src/application/process-import.use-case.ts:129-133`, `progress-throttle.ts:44-54` | YES | `command-processing.integration.spec.ts › AC-15` | YES | Simulated crash after checkpoint crosses into Sheet 2 (`2:2`), followed by clean resume with 0 gaps and 0 duplicates. |
| AC-16 | `apps/processing-service/src/application/progress-throttle.ts:6-39`, `process-import.use-case.ts:171-191,227` | YES | `progress-throttle.spec.ts › AC-16` | YES | Verifies `<= 1/s` per-job throttling and strictly monotonic `seq` across batches, terminal events, and retry attempts. |
| AC-17 | `apps/processing-service/src/application/process-import.use-case.ts:280-330`, `csv.parser.ts:152-165` | YES | `command-processing.integration.spec.ts › AC-17`, `csv.parser.spec.ts › R-1` | YES | Unrecoverable files transition to `FAILED` + ack; transient source stream I/O errors (`ECONNRESET`) propagate for retry instead of failing as `CORRUPT_FILE` (`R-1` fixed). |
| AC-18 | `libs/common/src/outbox/outbox-relay.ts:31-172` | YES | `messaging-outbox.integration.spec.ts › AC-18` | YES | Concurrent `SKIP LOCKED`, crash-before-update republish with identical `messageId`, and mid-batch publish + DB failure clean `ROLLBACK` verified (`R-2` fixed). |
| AC-19 | `apps/processing-service/src/interface/consumers/dlq.consumer.ts:10-88`, `handle-dlq.use-case.ts:14-63`, `processing-job.repository.ts:260-315` | YES | `dlq-shutdown.integration.spec.ts › AC-19` | YES | Real RabbitMQ 3-delivery dead-lettering -> `DlqConsumer` -> `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) + outbox event; also handles dead-lettered retry `attempt > 1` (`R-9` fixed). |
| AC-20 | `apps/processing-service/src/interface/shutdown.ts:29-89`, `app.module.ts:145-148,166-168,319-368`, `process-command.consumer.ts:17-105`, `process-import.use-case.ts:116-124,193-201,405-447` | YES | `dlq-shutdown.integration.spec.ts › AC-20` | YES | Unified `SHUTDOWN_FLAG_TOKEN` shared across `ShutdownCoordinator`, `ProcessCommandConsumer`, and `ProcessingWorkerLifecycle`; AC-20 exercises full RabbitMQ + `ProcessCommandConsumer` + `ShutdownCoordinator` + `OutboxRelay` flow and Worker 2 resume (`R-4`, `R-10` fixed). |
| AC-21 | `apps/processing-service/src/interface/http/internal-token.guard.ts:19-50`, `internal-errors.controller.ts:48-155`, `row-errors.reader.ts:55-134`, `libs/common/src/http/problem.filter.ts:52-54` | YES | `internal-errors.integration.spec.ts › AC-21` (2 tests) & `R-3` | YES | Auth (`401` + audit log), UUID/cursor validation (`400`), ordered keyset JSON, ordered NDJSON cursor stream, pre-header `500 problem+json`, and mid-stream socket destroy verified (`R-3`, `R-11` fixed). |

## 3. Findings

| ID | Severity | Confidence | Source | Location | Failure Scenario | Status |
| -- | -------- | ---------- | ------ | -------- | ---------------- | ------ |
| R-1 | HIGH | CONFIRMED | code-review | `apps/processing-service/src/infrastructure/parsers/csv.parser.ts:71-80,102-107,152-165` | Transient S3/network stream error (`ECONNRESET`/`ETIMEDOUT`) was wrapped into `UnrecoverableFileError('CORRUPT_FILE')`, permanently failing healthy jobs without retry. Fixed by tracking `sourceError` and wrapping only `CsvError`/`CSV_*` syntax errors as `CORRUPT_FILE`; covered by `csv.parser.spec.ts › R-1`. | fixed (verified in cycle 2) |
| R-2 | HIGH | CONFIRMED | code-review | `libs/common/src/outbox/outbox-relay.ts:102,119,157,164-166` | `pollOnce()` skipped `ROLLBACK` when `UPDATE`/`COMMIT` failed after a mid-batch `publish()` error, returning an aborted-transaction `PoolClient` to `pg.Pool`. Fixed by tracking `committed` and rolling back whenever `!committed`; covered by `messaging-outbox.integration.spec.ts › AC-18` (R-2 sub-case). | fixed (verified in cycle 2) |
| R-3 | HIGH | CONFIRMED | code-review | `apps/processing-service/src/interface/http/internal-errors.controller.ts:73-126`, `libs/common/src/http/problem.filter.ts:52-54` | `?stream=ndjson` flushed HTTP 200 before DB connect/first read and called `res.end()` + rethrew into `ProblemDetailsExceptionFilter` (`ERR_HTTP_HEADERS_SENT`). Fixed by awaiting `iterator.next()` before sending headers, logging sanitized error + calling `res.destroy(err)` on mid-stream errors, and guarding `ProblemDetailsExceptionFilter` with `if (response.headersSent) return;`; covered by `internal-errors.integration.spec.ts › R-3`. | fixed (verified in cycle 2) |
| R-4 | HIGH | CONFIRMED | code-review | `apps/processing-service/src/app.module.ts:166-168,319-368`, `apps/processing-service/src/interface/shutdown.ts:6-53`, `tests/p2-processing/dlq-shutdown.integration.spec.ts:167-369` | `ShutdownCoordinator` had a disconnected shutdown flag from `AppModule`'s `SHUTDOWN_FLAG_TOKEN`, and AC-20 did not exercise `ShutdownCoordinator` or `ProcessCommandConsumer`. Fixed by injecting the shared `ShutdownFlag` into both `ShutdownCoordinator` and `ProcessCommandConsumer`, and rewriting AC-20 to run `ShutdownCoordinator` + `ProcessCommandConsumer` + `OutboxRelay` over RabbitMQ with Worker 2 resume. | fixed (verified in cycle 2) |
| R-5 | HIGH | CONFIRMED | security-review | `apps/processing-service/src/infrastructure/parsers/file-type.ts:606-707`, `apps/processing-service/src/infrastructure/parsers/xlsx.parser.ts:193-231` | Zip-bomb guard trusted Central Directory `uncompressedSize` (bypassable with spoofed CD) and temp spill lacked a compressed byte cap. Fixed by adding O(1)-RAM `verifyActualZipInflatedSize()` before ExcelJS runs and enforcing `maxCompressedBytes` on stream spill to `tmpdir`; covered by `xlsx.parser.spec.ts › AC-9`. | fixed (verified in cycle 2) |
| R-6 | HIGH | CONFIRMED | security-review | `apps/processing-service/src/application/process-import.use-case.ts:36-51,319-328`, `libs/common/src/logging/pino-logger.ts:56-60`, `apps/processing-service/src/infrastructure/postgres/batch-writer.ts:55-58`, `apps/processing-service/src/domain/content.ts:48-50` | Logging raw `err` exposed PostgreSQL `DatabaseError.where`/`err.detail` containing raw bank transaction content/PII. Fixed by logging only `sanitizeErrorForLog(err)` (`errorName`/`errorCode`), redacting `err.where`/`err.detail`/`err.internalQuery`/`err.parameters` in Pino, rejecting `\0` in `content.ts`, and sanitizing `\u0000` in `sanitizeJsonForPg()`; covered by `process-import-logging.spec.ts › R-6` and `row-validator.spec.ts › AC-4`. | fixed (verified in cycle 2) |
| R-7 | MEDIUM | CONFIRMED | code-review | `apps/processing-service/src/infrastructure/parsers/file-type.ts:141-200` | Early destruction of `peekStreamFileType()` replay stream leaked a `drain` listener and hung the pump IIFE. Fixed with `waitForDrainOrClose` listening to `drain`/`close`/`error` with cleanup and destroying `source` on replay close; covered by `csv.parser.spec.ts › R-7`. | fixed (verified in cycle 2) |
| R-8 | MEDIUM | CONFIRMED | code-review | `tests/p2-processing/messaging-outbox.integration.spec.ts:75-160` | AC-11 test published to `import.events` and acked immediately without proving `prefetch = 1` / unacked gating. Fixed to publish two commands to `import.commands`/`import.process.requested`, hold msg1 unacked to assert msg2 is withheld under `prefetch = 1`, then ack and assert delivery of msg2. | fixed (verified in cycle 2) |
| R-9 | MEDIUM | CONFIRMED | code-review | `apps/processing-service/src/infrastructure/postgres/processing-job.repository.ts:272-287` | `markFailedFromDlq()` ignored dead-lettered retry attempts (`attempt > 1`) when `status` was still `'FAILED'` from a prior attempt. Fixed `WHERE` predicate to include `OR (status = 'FAILED' AND attempt < $3)` and update `attempt` + `command_message_id`; covered by `dlq-shutdown.integration.spec.ts › AC-19`. | fixed (verified in cycle 2) |
| R-10 | MEDIUM | CONFIRMED | code-review | `apps/processing-service/src/interface/consumers/process-command.consumer.ts:19,48-62`, `apps/processing-service/src/interface/consumers/dlq.consumer.ts:12,41-55` | Single `inFlight: Promise<void> | null` slot could be overwritten when `PREFETCH > 1`. Fixed by tracking all active deliveries in `Set<Promise<void>>` and awaiting `Promise.allSettled([...this.inFlight])`. | fixed (verified in cycle 2) |
| R-11 | LOW | CONFIRMED | security-review | `apps/processing-service/src/interface/http/internal-token.guard.ts:37-45`, `apps/processing-service/src/infrastructure/postgres/pg.pool.ts:11,22`, `apps/processing-service/src/app.module.ts:68-71,186` | Hardening advisories: (1) `InternalTokenGuard` now emits structured `internal_auth_failed` audit warnings (without logging token values); (2) `createLedgerPgPool()` now supports `ssl: { rejectUnauthorized: true }` wired to `POSTGRES_SSL` env var. | fixed (verified in cycle 2) |
| R-12 | LOW | CONFIRMED | code-review | `apps/processing-service/src/domain/date.ts:73-78,86-97` | Minor date boundary bugs for Excel serial `59.9999999` and years `1..99`. Fixed by rounding `totalSeconds` before the `wholeDays === 60` check and using `setUTCFullYear(year, month - 1, day)`; covered by `row-validator.spec.ts › AC-3`. | fixed (verified in cycle 2) |

## 4. Suppression Scan Results

- Tracked diff against `c3d30ae17284a31e909d7268bd1f9b848a881c77` (excluding `history/`, `CLAUDE.md`, `pnpm-lock.yaml`): **no hits**.
- Untracked files under `apps/processing-service/src/`, `libs/common/src/messaging/`, `libs/common/src/outbox/`, `tests/p2-processing/`: **no hits**.
- Domain purity check (`apps/processing-service/src/domain/`): **PASS** (zero framework/driver imports).
- Schema isolation check (`apps/processing-service/src/`): **PASS** (connects via `LEDGER_DB_USER` / `ledger_svc`; zero SQL references to `identity.*` or `import.*`).

## 5. Security Gate (C1–C6) & Open Questions

### Security Review Summary (`tp-security-review`, `code-review` mode — Cycle 2)

- **Standards loaded**: Generic fallback (`tp-security-review/SECURITY_STANDARDS.md`; no project-local `docs/SECURITY_STANDARDS.md` exists).
- **Compliance declared**: none declared. Based on banking transaction data processed in Vietnam (`VND`, `+07:00`), consider declaring **ISO 27001** and **NĐ 13/2023/NĐ-CP** in a project `docs/SECURITY_STANDARDS.md` (and **PCI-DSS** if card numbers can ever appear in transaction `content`).

| Check | Status | Evidence |
| ----- | ------ | -------- |
| C1 — Unauthenticated endpoints | PASS | `InternalErrorsController` enforces class-level `@UseGuards(InternalTokenGuard)` using constant-time `timingSafeEqual(sha256(provided), sha256(expected))`, logs structured `internal_auth_failed` audit warnings, and fails fast at startup unless `INTERNAL_API_TOKEN` or `INTERNAL_TOKEN` is set. `/health/live` and `/health/ready` are explicitly documented public probes (`docs/instruction.md` §3.1). |
| C2 — Injection vectors | PASS | All SQL queries in `processing-job.repository.ts`, `batch-writer.ts`, and `row-errors.reader.ts` are parameterized (`$1..$n`); `OutboxRelay` allowlists `schema` to `Set(['ledger', 'import'])`; `escapePgCopyText()` escapes `\`, `\t`, `\n`, `\r` (`\` first) and `sanitizeJsonForPg()` neutralizes `\u0000` before `COPY`; XLSX temp spill uses `mkdtemp` + constant `'source.xlsx'` with `maxCompressedBytes` cap and `verifyActualZipInflatedSize()` runtime zip-bomb verification; zero shell/exec calls. |
| C3 — Sensitive fields in API response | PASS | `InternalErrorsController` returns only explicitly whitelisted `ErrorRowDto` fields (`sheetNo`, `sheetName`, `rowNo`, `rawData`, `errors`) and pagination metadata; no credentials, tokens, or secrets exposed. |
| C4 — Hardcoded secrets | PASS | No hardcoded production credentials, keys, or tokens in source or config; `.env.example` and test helpers use `local_dev_*` placeholders only. |
| C5 — Tenant isolation | PASS | Confirmed single-tenant internal service (`docs/instruction.md` §2 "No `accountId`") with strict PostgreSQL schema isolation (`ledger_svc` -> `ledger.*` only). |
| C6 — Compliance violations | PASS | No declared project compliance frameworks violated. |

> **Security Review Verdict**: **APPROVED** — C1–C6 CRITICAL Gate passes (0 CRITICAL, 0 HIGH, 0 MEDIUM, 0 LOW open; Cycle 1 security findings `R-5`, `R-6`, and `R-11` verified fixed).
>
> **Recommended Optional Tooling**: Consider running **Snyk SCA** (`snyk test`) for newly added `apps/processing-service` dependencies (`exceljs`, `csv-parse`, `pg`, `pg-copy-streams`, `pg-cursor`, `@aws-sdk/client-s3`) and **Semgrep** / **Snyk Code** in CI.
>
> **Disclaimer**: This is an AI-assisted security review and does not replace automated SAST/SCA, dependency auditing, or penetration testing.

### Open Questions

1. **AMQP consumer recovery after broker disconnect**: `AmqpMessageBusOptions` declares `reconnectDelayMs?: number` (currently unused), and after an AMQP connection drop `publish()` reconnects on demand while active consumers rely on readiness probe failure / orchestrator restart rather than automatic re-subscription. Confirm whether container restart on readiness failure is the intended Phase 2–3 recovery model or if automatic consumer re-subscription should be added later.
