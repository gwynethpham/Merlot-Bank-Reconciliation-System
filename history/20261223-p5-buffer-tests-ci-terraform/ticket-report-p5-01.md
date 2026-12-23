---
task_id: "z8qgvcru27"
task_url: "https://app.clickup.com/t/z8qgvcru27"
run: "history/20261223-p5-buffer-tests-ci-terraform"
lang: "en"
branch: "feat/p5-buffer-tests-ci-terraform"
commit: "c20e8d4"
pr_url: "https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/5"
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Complete the remaining six §12 integration test scenarios (DLQ delivery-limit exhaustion, stale upload reaping, graceful shutdown resume without burning the delivery limit, concurrent upload of identical files, double-published outbox event deduplication, and late out-of-order `seq` event rejection) against live containerized backing services.

**Solution Overview**
Added `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` reusing `startTestcontainersStack()` from `tests/p4-verification/testcontainers-env.ts` (live PostgreSQL 18, RabbitMQ 4.2 with quorum queues and `x-delivery-limit: 3`, SeaweedFS S3, and NestJS `identity-service` + `import-service`). Each test exercises the real adapters (`ProcessCommandConsumer`, `DlqConsumer`, `HandleDlqUseCase`, `ImportReaperJob`, `OutboxRelay`, `S3ObjectStorage`, and HTTP `/v1/imports`) end to end.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Integration Tests | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | Added 6 live Testcontainers tests covering DLQ, reaper, graceful shutdown, concurrency, inbox deduplication, and `seq` ordering |

**Contracts**
- **API**: No change
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: No change
- **Dependencies**: No change

**Acceptance Criteria → Implementation**
- **AC-1** All remaining §12 integration cases covered — implemented and verified across 6 live Testcontainers test cases: DLQ `DELIVERY_LIMIT_EXCEEDED`, stale `UPLOADING` reaper `UPLOAD_ABORTED` + S3 delete, graceful shutdown deterministic resume without DLQ, concurrent upload `202 QUEUED` + `201 AWAITING_CONFIRMATION`, outbox double-publish deduplicated by `import.inbox` PK, and lower-`seq` late event ignored.

**Deployment Notes**
- None (test-only change; runs automatically via `pnpm test:testcontainers` and in PR CI).

**Risks, Limitations & Follow-ups**
- None.

**Out of Scope**
- PR CI pipeline (`P5-02`) and Terraform modules (`P5-03`, `P5-04`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p5-buffer-tests-ci-terraform` (Docker daemon running; suite `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` + full regression `pnpm test --runInBand`: 31/31 suites, 93/93 tests PASS).

### Automated (verified on final code)
- [x] Delivery limit exceeded → DLQ → job FAILED
- [x] Stale UPLOADING job reaped
- [x] Graceful shutdown re-enqueues without consuming the delivery limit
- [x] Concurrent upload of the same file → one QUEUED, one AWAITING_CONFIRMATION
- [x] Outbox published twice → applied once
- [x] Late / out-of-order event ignored by seq

<!-- section:comment -->
✅ Done: [P5-01] Remaining integration tests (DLQ, reaper, shutdown, concurrency, outbox, seq)

What I did
• Added a live Testcontainers integration suite (tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts) reusing the PostgreSQL 18, RabbitMQ 4.2, and SeaweedFS fixture from Phase 4.
• Covered all six remaining §12 scenarios end to end: delivery-limit exhaustion to DLQ (FAILED / DELIVERY_LIMIT_EXCEEDED), stale UPLOADING job reaping + S3 cleanup (FAILED / UPLOAD_ABORTED), graceful shutdown resume via outbox without hitting DLQ, concurrent upload serialization (one 202 QUEUED, one 201 AWAITING_CONFIRMATION), double-published outbox event deduplication via import.inbox, and late lower-seq event rejection.

Verification
• Automated: 6/6 P5-01 Testcontainers scenarios pass; full monorepo regression suite passes (31/31 suites, 93/93 tests); build, typecheck, lint, and Prettier checks pass with 0 new failures.
• Review: approved (no critical/high issues).

Delivery
• Branch: feat/p5-buffer-tests-ci-terraform · Commit: c20e8d4 (head 3f1d7c3)
• PR: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/5

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
