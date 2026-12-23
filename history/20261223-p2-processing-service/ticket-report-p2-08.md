---
task_id: "z8qgvcru1e"
task_url: "https://app.clickup.com/t/z8qgvcru1e"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "44610b2"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Prevent stuck jobs by terminating poison commands that exceed `x-delivery-limit = 3` via DLQ and ensuring graceful `SIGTERM` shutdowns resume mid-file jobs cleanly without consuming delivery retries.

**Solution Overview**
Implemented `HandleDlqUseCase` and `DlqConsumer` consuming `import.commands.dlq` to atomically mark jobs `FAILED` (`DELIVERY_LIMIT_EXCEEDED`, including retry attempts with higher `attempt`) and enqueue `import.process.failed` in `ledger.outbox` before acking. Implemented `ShutdownCoordinator` sharing `SHUTDOWN_FLAG_TOKEN` with `ProcessCommandConsumer` and wired `app.enableShutdownHooks()` in `main.ts`. On `SIGTERM`, consumers cancel new deliveries, active batches finish/roll back, the worker atomically releases its lease and inserts a deterministic `resume` command (`resumeMessageId(jobId, attempt, lastSheetNo, lastRowNo)`, `payload.resume = true`) into `ledger.outbox`, acks the original message (never `nack`s), flushes the outbox, and closes AMQP/PG/S3 connections.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Application | `apps/processing-service/src/application/handle-dlq.use-case.ts` | DLQ `DELIVERY_LIMIT_EXCEEDED` transition + failed outbox event |
| Interface | `apps/processing-service/src/interface/consumers/dlq.consumer.ts` | `import.commands.dlq` consumer with manual ack |
| Interface | `apps/processing-service/src/interface/shutdown.ts` | `ShutdownCoordinator` with shared `ShutdownFlag` |
| App | `apps/processing-service/src/app.module.ts`, `main.ts`, `.env.example` | Full Processing Service DI wiring, readiness health checks, `enableShutdownHooks()` |
| Tests | `tests/p2-processing/dlq-shutdown.integration.spec.ts` | Live RabbitMQ + PG tests for 3-delivery DLQ, retry DLQ, and `SIGTERM` shutdown + resume |

**Contracts**
- **API**: No change
- **Data / DB**: Sets `ledger.processing_jobs.failure_reason = 'DELIVERY_LIMIT_EXCEEDED'` on DLQ; clears `locked_by` / `lease_until` and writes deterministic resume command to `ledger.outbox` on `SIGTERM`
- **UI**: No change
- **Config / Env / Flags**: Added Processing Service tuning defaults to `.env.example` (`BATCH_SIZE`, `PREFETCH`, `LEASE_DURATION_MS`, `OUTBOX_POLL_MS`, `OUTBOX_BATCH`, `XLSX_MAX_UNCOMPRESSED_BYTES`, `XLSX_MAX_ENTRIES`)
- **Dependencies**: No change

**Acceptance Criteria → Implementation**
- **AC-1** Message dead-lettered after 3 deliveries → job `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) + failed event — verified end-to-end against live RabbitMQ 4.2 + PostgreSQL 18 in `dlq-shutdown.integration.spec.ts`.
- **AC-2** `SIGTERM` mid-file → another worker resumes from checkpoint with delivery count unchanged — verified with live `ShutdownCoordinator` + `ProcessCommandConsumer` + `OutboxRelay` over RabbitMQ `import.commands.q`.
- **AC-3** Repeated shutdown at same checkpoint creates no duplicate resume command — enforced by `resumeMessageId` + `ON CONFLICT (id) DO NOTHING`, verified in `dlq-shutdown.integration.spec.ts`.

**Deployment Notes**
- Set ECS Fargate `stopTimeout` to 120s (in Phase 5 Terraform) to give active 10k-row batches time to flush and ack.

**Risks, Limitations & Follow-ups**
- Container-level `docker compose stop processing-service` manual QA will run once app Dockerfiles are added in `P3-09`.

**Out of Scope**
- Application Dockerfiles and compose app services (`P3-09`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Local PostgreSQL 18, RabbitMQ 4.2, and SeaweedFS S3 running (`make compose-up`).

### Automated (verified on final code)
- [x] Dead-letter a command after `x-delivery-limit = 3` and verify `DlqConsumer` marks job `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) + queues failed event (including retry attempts) — `dlq-shutdown.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Trigger `ShutdownCoordinator.shutdown('SIGTERM')` mid-file with live `ProcessCommandConsumer` + `OutboxRelay` and verify lease release, deterministic resume command flush, ack without `nack`, idempotency on repeat, and Worker 2 completion — `dlq-shutdown.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Manual QA
- [ ] Stop `processing-service` (`docker compose stop processing-service`) mid-import once `P3-09` containers are up, then restart → Expected: job completes with exact row count and zero DLQ messages

### Regression Areas
- [ ] Confirm `/health/live` and `/health/ready` report healthy PostgreSQL and RabbitMQ indicators on startup

<!-- section:comment -->
✅ Done: [P2-08] DLQ consumer + graceful shutdown (resume command, no nack)

What I did
• Built HandleDlqUseCase and DlqConsumer on import.commands.dlq to atomically mark poison jobs FAILED (DELIVERY_LIMIT_EXCEEDED) and enqueue import.process.failed (including retry attempts).
• Built ShutdownCoordinator sharing a unified shutdown flag with ProcessCommandConsumer and enabled NestJS shutdown hooks in main.ts so SIGTERM stops new deliveries, finishes/rolls back the active batch, atomically releases the lease + writes a deterministic resume command to ledger.outbox, acks without nack, flushes the outbox, and closes connections.
• Wired all Processing Service providers, readiness health indicators (Postgres + RabbitMQ), and tuning env defaults in app.module.ts and .env.example.

Verification
• Automated: live RabbitMQ 4.2 + PostgreSQL 18 integration tests verify real 3-delivery dead-lettering, retry DLQ handling, and full ShutdownCoordinator + ProcessCommandConsumer + OutboxRelay SIGTERM resume with Worker 2 completion; full suite (21/21 suites, 52/52 tests) passes.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: 44610b2
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication.

Notes / follow-ups
• Container-level stop/restart QA will follow in Phase 3 (P3-09).

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
