---
feature: "p2-processing-service"
verdict: "PASS"
executed_at: "2026-12-23T00:47:00+07:00"
tested_commit: "c3d30ae17284a31e909d7268bd1f9b848a881c77"
diff_fingerprint: "9ded0d04ddfd9489d3c258654aa8ac245ae64edf"
heal_attempts_used: 2
new_failures_vs_baseline: 0
---

# Test & Verification Report: Phase 2 — Processing Service (P2-01..P2-09)

## 1. Executive Verdict

- **Overall Status**: `PASS`
- **AC Coverage**: `21/21` Acceptance Criteria verified (+ regression tests for `R-1`..`R-12`)
- **Red Check**: `21` RED→GREEN (all 10 Phase 2 test suites failed at `base_commit` `c3d30ae`, `REDCHECK_EXIT_CODE=1`, `logs/test-redcheck-cycle1.log`), `0` N/A, `0` NOT RUN
- **New Failures vs Baseline**: `0` (pre-existing failures: `0`, unchanged; total 52/52 tests passed across 21/21 suites vs baseline 24/24)
- **Self-Healing Attempts**: `2` (Attempt 1 fixed ExcelJS metadata-first streaming & test setup; Attempt 2 fixed ExcelJS multi-sheet async backpressure by streaming one worksheet per `WorkbookReader`)

## 2. Acceptance Criteria Traceability Matrix

| AC ID | Requirement Summary | Test File | Test Case Name | Red Check (base) | Result (HEAD) | Log |
| ----- | ------------------- | --------- | -------------- | ---------------- | ------------- | --- |
| AC-1 | VND amounts, unsigned sign inference, bigint bounds | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | `AC-1: parses +100.000...` & `AC-1: accepts exact PostgreSQL bigint...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-2 | Sign vs type mismatch & type normalization | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | `AC-2: rejects + with Withdraw...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-3 | Calendar dates, `+07:00`, XLSX Date & Excel serial | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | `AC-3: parses dd/MM/yyyy HH:mm:ss...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-4 | Content rules & multi-error collection | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | `AC-4: strips one leading quote...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-5 | CSV BOM, case-insensitive header, extra cols, blank rows | `apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts` | `AC-5: strips UTF-8 BOM...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-6 | CSV missing header error | `apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts` | `AC-6: throws UnrecoverableFileError(INVALID_HEADER)...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-7 | XLSX multi-sheet parsing & cell types | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | `AC-7: reads every sheet with restarted rowNo...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-8 | Magic-byte rejection of `.xls` / binary | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | `AC-8: rejects legacy .xls OLE2...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-9 | ZIP central directory zip-bomb guard | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | `AC-9: rejects zip bombs...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-10 | Idempotent RabbitMQ topology & quorum/`x-delivery-limit=3` | `tests/p2-processing/messaging-outbox.integration.spec.ts` | `AC-10: declares idempotent RabbitMQ topology twice...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-11 | Publisher confirms, AMQP properties, manual ack | `tests/p2-processing/messaging-outbox.integration.spec.ts` | `AC-11: publishes persistent confirmed messages...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-12 | Atomic fenced `COPY` batch & unique violation rollback | `tests/p2-processing/batch-writer.integration.spec.ts` | `AC-12: commits valid rows, error rows, and (sheet_no, row_no) checkpoint...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-13 | Zombie worker blocked by fencing before `COPY` | `tests/p2-processing/batch-writer.integration.spec.ts` | `AC-13: blocks zombie worker before COPY...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-14 | 10k CSV + 2-sheet XLSX end-to-end & duplicate command | `tests/p2-processing/command-processing.integration.spec.ts` | `AC-14: processes a 10,000-row CSV and a 2-sheet XLSX...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-15 | Mid-file crash & resume across sheet boundary | `tests/p2-processing/command-processing.integration.spec.ts` | `AC-15: resumes mid-file crash across a sheet boundary...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-16 | Progress throttle `<= 1/s` & monotonic `seq` | `apps/processing-service/src/application/__tests__/progress-throttle.spec.ts` | `AC-16: emits at most one progress event per second...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-17 | Unrecoverable file → immediate `FAILED` + ack | `tests/p2-processing/command-processing.integration.spec.ts` | `AC-17: marks corrupt/bad-header/legacy-.xls files FAILED...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-18 | OutboxRelay concurrent `SKIP LOCKED` & crash republish | `tests/p2-processing/messaging-outbox.integration.spec.ts` | `AC-18: concurrent OutboxRelay instances...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-19 | DLQ consumer → `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) | `tests/p2-processing/dlq-shutdown.integration.spec.ts` | `AC-19: dead-letters command after x-delivery-limit=3...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-20 | Graceful shutdown → lease release + deterministic resume, no nack | `tests/p2-processing/dlq-shutdown.integration.spec.ts` | `AC-20: SIGTERM mid-file finishes current batch...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |
| AC-21 | Internal errors API auth, keyset JSON, NDJSON cursor stream | `tests/p2-processing/internal-errors.integration.spec.ts` | `AC-21: rejects missing or invalid X-Internal-Token...` & `AC-21: returns all error rows...` | RED→GREEN | PASS | `logs/test-ac-attempt2.log` |

## 3. Executed Commands & Evidence

| Check Type | Command | Exit Code | Result Summary | Baseline | New vs Baseline | Log |
| ---------- | ------- | --------- | -------------- | -------- | --------------- | --- |
| Build | `pnpm build` | `0` | All 5 packages compiled | 0 errors | 0 | `logs/test-build-cycle1.log` |
| Typecheck | `pnpm typecheck` | `0` | 0 errors (apps, libs, scripts, tests) | 0 errors | 0 | `logs/test-typecheck-cycle1.log` |
| Lint | `pnpm lint` | `0` | 0 errors, 0 warnings | 0 errors | 0 | `logs/test-lint-cycle1.log` |
| Red Check | `jest --runInBand apps/processing-service tests/p2-processing` (worktree @ `c3d30ae`) | `1` | 10/10 suites failed as expected | — | — | `logs/test-redcheck-cycle1.log` |
| AC Tests | `pnpm test --runInBand apps/processing-service tests/p2-processing` | `0` | 10/10 suites, 28/28 tests passed | — | 0 | `logs/test-ac-cycle1.log` |
| Regression | `pnpm test --runInBand` | `0` | 21/21 suites, 52/52 tests passed | 11 suites / 24 tests | 0 | `logs/test-regression-cycle1.log` |

## 4. Changes to Existing Tests

None. All 11 Phase 1 test suites (24 tests) remain untouched and pass.

## 5. Self-Healing Log

| Attempt | Failing Test / Check | Root Cause | Fix Applied | Outcome | Log |
| ------- | -------------------- | ---------- | ----------- | ------- | --- |
| 1 | `xlsx.parser.spec.ts` AC-7, `command-processing` AC-14/15, `row-validator` AC-4, `typecheck` tests | `[A]` ExcelJS 4.4.0 `WorkbookReader` crashed when ZIP entries placed `sheet1.xml` before `workbook.xml`; `[B]` AC-4 test expected `''=SUM` to strip `'` even though second char is `'`; `[B]` root test imported `exceljs` directly | Added canonical metadata-first streaming ZIP reader in `file-type.ts`, moved XLSX test builder to `xlsx.fixture.ts`, fixed AC-4 test case | 47/48 passed | `logs/test-ac-attempt1.log` |
| 2 | `command-processing.integration.spec.ts` AC-15 | `[A]` ExcelJS 4.4.0 `unzipper` dropped Sheet 2 when async Postgres `COPY` paused Sheet 1 mid-iteration | Partitioned worksheet entries and streamed one worksheet per `WorkbookReader` in `xlsx.parser.ts` | 48/48 passed | `logs/test-ac-attempt2.log` |

## 6. Not Run / Residual Risks

- 1M-row CSV/XLSX memory & throughput benchmark is scheduled in Phase 4 (`P4-03`).
- Docker Compose full-app `SIGTERM` test (`docker compose stop processing-service`) is scheduled in Phase 3 (`P3-09`) once app Dockerfiles exist.
