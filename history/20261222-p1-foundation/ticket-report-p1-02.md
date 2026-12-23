---
task_id: "z8qgvcru13"
task_url: "https://app.clickup.com/t/z8qgvcru13"
run: "history/20261222-p1-foundation"
lang: "en"
branch: "feat/p1-foundation"
commit: "34bb98b"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Provide a single shared typed contract package (`@bankrec/contracts`) for RabbitMQ message envelopes, topology names, event payloads, deterministic UUIDv5 message IDs, and API DTOs so `import-service` and `processing-service` cannot drift.

**Solution Overview**
Implemented pure TypeScript + Zod 4 schemas and constants in `libs/contracts/src/` with zero framework or transport dependencies. Deterministic ID helpers use `uuid@14` v5 with a fixed namespace constant (`BANKREC_UUID_NAMESPACE`) and strict input validation (`RangeError` on invalid job IDs, attempts, or negative checkpoint positions).

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Lib | `libs/contracts/src/topology.ts` | Exchanges (`import.commands`, `import.events`, `import.dlx`), quorum queues, DLQ, 4 routing keys, `DELIVERY_LIMIT = 3` |
| Lib | `libs/contracts/src/envelope.ts` | `EnvelopeSchema`, `createEnvelopeSchema`, `MessageEnvelope<T>` |
| Lib | `libs/contracts/src/events/*.ts` | Zod payload & envelope schemas for `requested`, `progressed`, `completed`, `failed`, plus discriminated union |
| Lib | `libs/contracts/src/ids.ts` | `commandMessageId(jobId, type, attempt)` and `resumeMessageId(jobId, attempt, lastSheetNo, lastRowNo)` |
| Lib | `libs/contracts/src/dto/*.ts` | `JobStatusDto`, `DuplicateWarningDto`, `ErrorRowDto`, `PagedErrorRowsDto`, `IMPORT_JOB_STATUSES` |

**Contracts**
- **API**: Shared DTO schemas for job status, duplicate warning (`AWAITING_CONFIRMATION`), and paged error rows
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: No change
- **Dependencies**: `zod@^4.6.7`, `uuid@^14.0.3`

**Acceptance Criteria → Implementation**
- **AC-1** All 4 routing keys and the message envelope are typed and validated by Zod — implemented in `topology.ts`, `envelope.ts`, and `events/*.ts`.
- **AC-2** `commandMessageId` returns a deterministic UUIDv5 for `(jobId, type, attempt)` and changes when `attempt` changes — implemented in `ids.ts`.
- **AC-3** `resumeMessageId` follows `uuidv5(jobId + ":resume:" + attempt + ":" + lastSheetNo + ":" + lastRowNo)` — implemented in `ids.ts`.

**Deployment Notes**
- None (compile-time workspace package).

**Risks, Limitations & Follow-ups**
- None.

**Out of Scope**
- AMQP transport / outbox relay code (P2-04).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p1-foundation` (commit `34bb98b`).

### Automated (verified on final code)
- [x] Unit test: envelope schema parses valid envelopes and rejects missing `messageId` / `correlationId`, negative `seq`, or invalid date/type — `libs/contracts/src/__tests__/envelope.spec.ts` (PASS)
- [x] Unit test: exact RabbitMQ topology constants and all 4 event schemas — `libs/contracts/src/__tests__/topology-events.spec.ts` (PASS)
- [x] Unit test: deterministic UUIDv5 `commandMessageId` and `resumeMessageId` across attempts and checkpoint pairs — `libs/contracts/src/__tests__/ids.spec.ts` (PASS)
- [x] Unit test: API DTO schemas for job status, duplicate warning, and paged error rows — `libs/contracts/src/__tests__/dto.spec.ts` (PASS)
- [x] Typecheck · Lint · Regression suite — 0 errors (`logs/verify-typecheck.log`, `logs/verify-lint.log`, `logs/verify-test.log`)

### Edge Cases & Negative Paths
- [ ] Verify downstream producers/consumers reject unknown routing keys when wired in Phase 2/3 → Expected: Zod validation rejects unknown `type` values

<!-- section:comment -->
✅ Done: [P1-02] libs/contracts: message envelope, routing keys, events, DTOs, uuidv5 ids

What I did
• Implemented `@bankrec/contracts` with Zod-validated message envelopes, all §4 RabbitMQ exchanges/quorum queues/DLQ/routing keys (`DELIVERY_LIMIT = 3`), and payload schemas for `requested`, `progressed`, `completed`, and `failed`.
• Added deterministic RFC 4122 UUIDv5 ID helpers (`commandMessageId`, `resumeMessageId`) matching §5.1 rules 2 and 8 with input range validation.
• Added §3.3 and §7 API response DTO schemas (`JobStatusDto`, `DuplicateWarningDto`, `ErrorRowDto`, `PagedErrorRowsDto`).

Verification
• Automated: all P1-02 unit test suites pass (`envelope.spec.ts`, `topology-events.spec.ts`, `ids.spec.ts`, `dto.spec.ts`); typecheck, lint, formatting, and full regression suite (11 suites / 24 tests) pass with 0 errors.
• Review: approved (no critical/high issues).

Delivery
• Branch: feat/p1-foundation · Commit: 34bb98b (branch head: c3d30ae)
• PR: branch pushed to origin; open PR at https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p1-foundation

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
