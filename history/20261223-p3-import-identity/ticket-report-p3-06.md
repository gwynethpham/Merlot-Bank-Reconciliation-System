<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Consume processing events from RabbitMQ idempotently using `import.inbox` and enforce monotonic `seq` ordering so late or duplicate events cannot regress job state.

**Solution Overview**
Implemented `EventsConsumer` on `QUEUES.IMPORT_EVENTS_IMPORT_SERVICE` with graceful in-flight draining and `ApplyProcessingEventUseCase` / repository transaction that inserts into `import.inbox(message_id)` (`ON CONFLICT DO NOTHING`) and applies state/counter updates only when `seq > last_event_seq`.

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Consumer | `apps/import-service/src/interface/consumers/events.consumer.ts` | RabbitMQ event consumer with graceful drain |
| App / DB | `apps/import-service/src/{application/apply-processing-event.use-case.ts,infrastructure/postgres/import-job.repository.ts}` | Single-tx `import.inbox` dedupe + `seq > last_event_seq` guard |

**Contracts**
- **API**: No change.
- **Data / DB**: Writes `import.inbox` and updates `import.jobs` atomically.
- **Config / Env**: Uses `RABBITMQ_URL`.
- **Dependencies**: Uses `@bankrec/contracts` event schemas and topology.

**Acceptance Criteria → Implementation**
- **AC-18**: Redelivered event with same `messageId` is skipped via `import.inbox` primary key and acked cleanly (`lifecycle-events.integration.spec.ts`).
- **AC-19**: Out-of-order event with `seq <= last_event_seq` does not overwrite counters or regress terminal state (`lifecycle-events.integration.spec.ts`).

**Deployment Notes**
Copy `.env.example` to `.env` and run `docker compose up --build -d --wait` (or `pnpm migrate && pnpm seed && pnpm start:dev` locally). In production, set `JWT_PRIVATE_KEY_PEM` and keep `AUTH_DISABLED=false`.

**Risks, Limitations & Follow-ups**
- Per-client upload rate limiting uses an in-memory sliding window per `import-service` replica (sufficient for local/single-node; use shared store in multi-replica prod if strict global caps are needed).
- Ephemeral RSA-2048 keys are generated in dev/test when `JWT_PRIVATE_KEY_PEM` is unset; restart rotates keys in dev unless configured.

**Out of Scope**
Phase 4 Testcontainers verification suite, `scripts/demo.sh`, 1M-row benchmark, README, and Mermaid diagrams (tracked in Phase 4).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p3-import-identity` (`ef786af`), `.env` copied from `.env.example`, backing services up via `docker compose`.

### Automated (verified on final code)
- [x] AC-18..AC-19 Inbox deduplication and monotonic `seq` ordering — `tests/p3-import-identity/lifecycle-events.integration.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 27-suite / 75-test regression suite — 0 new failures

### Manual QA
- [ ] Inspect `import.jobs` after a file finishes processing → Expected: `status` reaches `COMPLETED` or `COMPLETED_WITH_ERRORS` with matching `valid_rows`/`invalid_rows`

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-06] Event consumer: inbox dedupe + seq ordering

What I did
• Implemented `EventsConsumer` on `QUEUES.IMPORT_EVENTS_IMPORT_SERVICE` with graceful in-flight draining and `ApplyProcessingEventUseCase` / repository transaction that inserts into `import.inbox(message_id)` (`ON CONFLICT DO NOTHING`) and applies state/counter updates only when `seq > last_event_seq`.

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: ef786af
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
