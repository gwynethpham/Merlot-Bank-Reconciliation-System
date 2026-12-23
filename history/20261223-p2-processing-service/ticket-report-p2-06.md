---
task_id: "z8qgvcru1c"
task_url: "https://app.clickup.com/t/z8qgvcru1c"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "aec116d"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Process one bank transaction file per `import.process.requested` command safely under redelivery, mid-file crashes, sheet boundaries, concurrent workers, and corrupt inputs.

**Solution Overview**
Implemented `S3ObjectReader` (`@aws-sdk/client-s3`), `PostgresProcessingJobRepository`, `ProgressThrottle` (`<= 1/s` per job with crash/retry-monotonic `seq`), `ProcessImportUseCase`, and `ProcessCommandConsumer` (with `runWithCorrelationId(jobId)` and `Set`-tracked in-flight promises). Commands upsert `ledger.processing_jobs`, re-emit terminal events for already-completed jobs, drop live-locked duplicates, acquire leases via the §5.1 rule 4 SQL, stream files from S3/SeaweedFS, skip rows `<= (last_sheet_no, last_row_no)`, write fenced batches, emit throttled progress events, fail unrecoverable files immediately (`FAILED` + ack), release leases on transient errors before `nack(true)`, and write terminal events to `ledger.outbox` in the final transaction before acking. All error logs are sanitized to prevent raw row content/PII leakage.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Application | `apps/processing-service/src/application/process-import.use-case.ts` | End-to-end command orchestration and PII-safe logging |
| Application | `apps/processing-service/src/application/progress-throttle.ts` | `<= 1/s` progress throttle, monotonic `seq`, checkpoint comparison |
| Application | `apps/processing-service/src/application/ports/*.ts` | `ObjectReaderPort`, `ProcessingJobRepositoryPort` |
| Infrastructure | `apps/processing-service/src/infrastructure/s3/object-reader.ts` | Streaming S3/SeaweedFS reader |
| Infrastructure | `apps/processing-service/src/infrastructure/postgres/processing-job.repository.ts` | Job upsert, lease acquire/release, atomic terminal/outbox updates |
| Interface | `apps/processing-service/src/interface/consumers/process-command.consumer.ts` | RabbitMQ `import.commands.q` consumer |
| Tests | `tests/p2-processing/command-processing.integration.spec.ts`, `apps/processing-service/src/application/__tests__/*.spec.ts` | 10k CSV, 2-sheet XLSX, cross-sheet resume, corrupt files, throttle, PII-safe log tests |

**Contracts**
- **API**: No change
- **Data / DB**: Transitions `ledger.processing_jobs` (`QUEUED → PROCESSING → COMPLETED | COMPLETED_WITH_ERRORS | FAILED`) and writes `ledger.outbox`
- **UI**: No change
- **Config / Env / Flags**: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE`, `BATCH_SIZE`, `LEASE_DURATION_MS`, `PREFETCH`
- **Dependencies**: Added `@aws-sdk/client-s3@^3.1195.0` to `apps/processing-service`

**Acceptance Criteria → Implementation**
- **AC-1** Same command delivered twice → rows written once — verified in `command-processing.integration.spec.ts` (9,995 valid + 5 invalid unchanged on duplicate delivery).
- **AC-2** Crash mid-file → resume continues after checkpoint pair across sheet boundaries — verified in `command-processing.integration.spec.ts` (crash at `(2, 2)`, resumed to exact 10/10 rows with 0 gaps/duplicates).
- **AC-3** Progress events `<= 1/s` per job, never per row — verified in `progress-throttle.spec.ts`.
- **AC-4** Corrupt/unrecoverable file → `FAILED` immediately and acked — verified in `command-processing.integration.spec.ts` for `INVALID_HEADER` and legacy `.xls` (`UNSUPPORTED_FILE_TYPE`).

**Deployment Notes**
- Requires SeaweedFS/S3 bucket, RabbitMQ 4.2, and migrated PostgreSQL 18 (`ledger_svc`).

**Risks, Limitations & Follow-ups**
- Full end-to-end HTTP upload → Processing → Import flow completes once Phase 3 (`import-service`) is implemented.

**Out of Scope**
- DLQ consumer and graceful shutdown (`P2-08`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Local Docker stack running (`make compose-up` — PostgreSQL 18, RabbitMQ 4.2, SeaweedFS S3).

### Automated (verified on final code)
- [x] Process 10,000-row CSV and 2-sheet XLSX end-to-end and verify duplicate command writes zero duplicate rows — `command-processing.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Simulate mid-file crash across a sheet boundary and verify resume finishes with zero gaps and zero duplicates — `command-processing.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Verify progress throttle emits at most 1 event/s per job with monotonic `seq` — `progress-throttle.spec.ts` (PASS, `verify-test.log`)
- [x] Verify unrecoverable files (`INVALID_HEADER`, legacy `.xls`) transition immediately to `FAILED` and ack — `command-processing.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Verify transient PostgreSQL errors never leak raw transaction content into application logs — `process-import-logging.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Manual QA
- [ ] Publish an `import.process.requested` command for a 10k-row CSV in SeaweedFS → Expected: 10k rows land in `ledger.transactions` and `import.process.completed` appears in `ledger.outbox`
- [ ] Publish an `import.process.requested` command for a 2-sheet XLSX → Expected: rows from both sheets land in `ledger.transactions` with distinct `sheet_no` values

### Regression Areas
- [ ] Confirm `ProcessImportUseCase` works seamlessly with `ShutdownCoordinator` and `DlqConsumer` (`P2-08`)

<!-- section:comment -->
✅ Done: [P2-06] Command consumer: lease, resume from checkpoint, progress events

What I did
• Built S3ObjectReader, PostgresProcessingJobRepository, ProgressThrottle, ProcessImportUseCase, and ProcessCommandConsumer.
• Implemented processing_jobs upsert, lease acquisition/release, terminal re-emission, live-lock duplicate dropping, cross-sheet checkpoint resume, throttled progress events (<= 1/s per job with monotonic seq), immediate FAILED + ack for unrecoverable files, and atomic terminal outbox commits before ack.
• Hardened error logging to never emit raw row content or PostgreSQL DatabaseError.where/detail payloads.

Verification
• Automated: live SeaweedFS + PostgreSQL 18 integration tests verify 10k-row CSV, 2-sheet XLSX, duplicate command idempotency, mid-file crash resume across a sheet boundary, and corrupt file handling; unit tests verify progress throttling and PII-safe logging; full suite (21/21 suites, 52/52 tests) passes.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: aec116d
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication.

Notes / follow-ups
• Will integrate with Import Service commands/events in Phase 3.

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
