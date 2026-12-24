---
task_id: "z8qgvcru1d"
task_url: "https://app.clickup.com/t/z8qgvcru1d"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "dac45fc"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Reliably publish rows from a service's outbox table (`ledger.outbox`, and `import.outbox` in Phase 3) to RabbitMQ safely across multiple concurrent replicas.

**Solution Overview**
Implemented a generic schema-allowlisted (`'ledger' | 'import'`) `OutboxRelay` in `libs/common/src/outbox/outbox-relay.ts` and exported it from `@bankrec/common`. Each poll cycle opens a transaction, locks unpublished rows via `SELECT ... WHERE published_at IS NULL ORDER BY created_at ASC LIMIT $1 FOR UPDATE SKIP LOCKED`, resolves the target RabbitMQ exchange from `routing_key` (`import.process.requested → import.commands`, `import.process.progressed|completed|failed → import.events`), publishes with broker confirms using `messageId = row.id`, marks `published_at = now()`, and commits (always rolling back cleanly on any uncommitted error). Wired to `ledger.outbox` in `apps/processing-service`.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Lib | `libs/common/src/outbox/outbox-relay.ts` | Schema-parameterized `SKIP LOCKED` outbox relay |
| Lib | `libs/common/src/outbox/index.ts`, `libs/common/src/index.ts` | Public exports from `@bankrec/common` |
| App | `apps/processing-service/src/app.module.ts` | Wired `OutboxRelay` for `ledger.outbox` |
| Tests | `tests/p2-processing/messaging-outbox.integration.spec.ts` | Parallel relay `SKIP LOCKED`, crash-before-update republish, and rollback safety tests |

**Contracts**
- **API**: No change
- **Data / DB**: Reads and sets `published_at` on `<schema>.outbox`
- **UI**: No change
- **Config / Env / Flags**: `OUTBOX_POLL_MS` (default `500`), `OUTBOX_BATCH` (default `50`)
- **Dependencies**: No change

**Acceptance Criteria → Implementation**
- **AC-1** Two relay replicas never publish the same row concurrently — verified via parallel `Promise.all([relayA.pollOnce(), relayB.pollOnce()])` over `FOR UPDATE SKIP LOCKED` in `messaging-outbox.integration.spec.ts`.
- **AC-2** Crash after publish before update republishes with the exact same `messageId` — verified by failing `UPDATE ledger.outbox`, confirming rollback leaves `published_at IS NULL`, and observing identical `messageId` on recovery poll.

**Deployment Notes**
- Tune `OUTBOX_POLL_MS` and `OUTBOX_BATCH` per environment as needed.

**Risks, Limitations & Follow-ups**
- `import-service` will wire `OutboxRelay` with `schema: 'import'` in `P3-04`.

**Out of Scope**
- Import Service outbox wiring (`P3-04`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Local PostgreSQL 18 and RabbitMQ 4.2 running (`make compose-up`).

### Automated (verified on final code)
- [x] Run two `OutboxRelay` replicas concurrently and verify each row is published once to its mapped exchange — `messaging-outbox.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Simulate DB failure after publish before `published_at` update and verify rollback + idempotent republish with identical `messageId` — `messaging-outbox.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Edge Cases & Negative Paths
- [ ] Run two `processing-service` replicas against a burst of 100 outbox rows → Expected: every row is published once with zero lock contention errors

### Regression Areas
- [ ] Confirm `OutboxRelay` cleanly rejects any schema outside `'ledger' | 'import'`

<!-- section:comment -->
✅ Done: [P2-07] Outbox relay (shared, SKIP LOCKED, publisher confirms)

What I did
• Built the shared schema-allowlisted (ledger | import) OutboxRelay in libs/common using SELECT ... FOR UPDATE SKIP LOCKED, routing-key to exchange resolution, publisher confirms, and atomic published_at updates with guaranteed rollback on uncommitted errors.
• Wired OutboxRelay to ledger.outbox in processing-service with configurable OUTBOX_POLL_MS and OUTBOX_BATCH.

Verification
• Automated: live PostgreSQL 18 integration tests verify parallel SKIP LOCKED safety, exchange routing, crash-before-update republish with the exact same messageId, and mid-batch rollback safety; full suite (21/21 suites, 52/52 tests) passes.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: dac45fc
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication.

Notes / follow-ups
• Import Service will wire this same OutboxRelay with schema: 'import' in P3-04.

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
