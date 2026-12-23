---
task_id: "z8qgvcru1b"
task_url: "https://app.clickup.com/t/z8qgvcru1b"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "9f70a4f"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Commit valid rows, invalid rows, and the `(last_sheet_no, last_row_no)` checkpoint atomically in batches of 10,000 rows while fencing out zombie workers before any rows are streamed.

**Solution Overview**
Defined `BatchWriterPort` and implemented `PostgresBatchWriter` using `pg` and `pg-copy-streams` on the least-privilege `ledger_svc` pool (`createLedgerPgPool` with optional `POSTGRES_SSL`). Inside a single transaction, `writeBatch` first executes the fencing `UPDATE ledger.processing_jobs` matching `job_id`, `locked_by`, `status = 'PROCESSING'`, and `(last_sheet_no, last_row_no)`; 0 updated rows immediately rolls back and throws `LeaseLostError` before any `COPY` stream opens. Valid rows and error rows are then streamed via `COPY ... FROM STDIN WITH (FORMAT text)` with proper backslash/tab/newline escaping and `\u0000` JSONB sanitization, then committed atomically.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Application | `apps/processing-service/src/application/ports/batch-writer.port.ts` | `BatchWriterPort` and batch DTOs |
| Infrastructure | `apps/processing-service/src/infrastructure/postgres/pg.pool.ts` | `ledger_svc` PostgreSQL pool factory with optional SSL |
| Infrastructure | `apps/processing-service/src/infrastructure/postgres/batch-writer.ts` | Fenced `UPDATE` + `pg-copy-streams` `COPY` transaction |
| Tests | `tests/p2-processing/batch-writer.integration.spec.ts` | Live PostgreSQL 18 tests for atomic commit, rollback, and zombie fencing |

**Contracts**
- **API**: No change
- **Data / DB**: Writes `ledger.transactions`, `ledger.row_errors`, and updates `ledger.processing_jobs` (`last_sheet_no`, `last_row_no`, `valid_rows`, `invalid_rows`, `lease_until`)
- **UI**: No change
- **Config / Env / Flags**: `BATCH_SIZE` (default `10000`), `LEASE_DURATION_MS` (default `120000`), `POSTGRES_SSL` (default `false`)
- **Dependencies**: Added `pg@^8.23.1`, `pg-copy-streams@^7.0.0` (and `@types/*`) to `apps/processing-service`

**Acceptance Criteria → Implementation**
- **AC-1** Batch size 10,000 (configurable) — validated via `BATCH_SIZE` in `ProcessingServiceEnvSchema`.
- **AC-2** Fencing update runs before `COPY`; 0 rows → nothing written — `PostgresBatchWriter.writeBatch` checks `updateResult.rowCount === 0` before calling `copyTransactions` / `copyRowErrors`.
- **AC-3** Checkpoint is the `(sheet_no, row_no)` pair — updated and checked atomically on `ledger.processing_jobs`.
- **AC-4** Unique `(job_id, sheet_no, row_no)` violation rolls the batch back — verified in `batch-writer.integration.spec.ts` leaving zero new rows and unchanged checkpoint.

**Deployment Notes**
- Requires Phase 1 `ledger` schema and `ledger_svc` role (`make migrate`).

**Risks, Limitations & Follow-ups**
- None.

**Out of Scope**
- Consumer orchestration (`P2-06`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Local PostgreSQL 18 running and migrated (`make compose-up`).

### Automated (verified on final code)
- [x] Commit valid rows (including tabs, newlines, backslashes), error rows, and `(sheet_no, row_no)` checkpoint atomically, and roll back entire batch on duplicate key — `batch-writer.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Block zombie worker with `LeaseLostError` before `COPY` writes any rows — `batch-writer.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Edge Cases & Negative Paths
- [ ] Run two concurrent batches for the same job under high contention → Expected: row lock serializes updates and the stale worker receives `LeaseLostError` without partial writes

### Regression Areas
- [ ] Confirm `ledger_svc` role permissions remain strictly scoped to schema `ledger` (`migrations.integration.spec.ts`)

<!-- section:comment -->
✅ Done: [P2-05] Batch writer: fencing update first, COPY, checkpoint pair

What I did
• Built BatchWriterPort and PostgresBatchWriter using pg-copy-streams on the least-privilege ledger_svc pool.
• Implemented fencing-first batch transactions: UPDATE ledger.processing_jobs checks locked_by and (last_sheet_no, last_row_no) before streaming COPY into ledger.transactions and ledger.row_errors; lost lease immediately rolls back and throws LeaseLostError with zero rows written.
• Added PostgreSQL COPY text escaping (backslash, tab, newline, CR) and JSONB NUL-byte sanitization.

Verification
• Automated: live PostgreSQL 18 integration tests verify atomic commit, unique-key batch rollback, and zombie worker fencing; typecheck, lint, and full regression suite (21/21 suites, 52/52 tests) pass.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: 9f70a4f
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication.

Notes / follow-ups
• Wired into ProcessImportUseCase in P2-06 with configurable BATCH_SIZE=10000.

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
