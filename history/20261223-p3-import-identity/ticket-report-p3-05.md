<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Expose job status polling and idempotent CAS-guarded confirm, cancel, and retry transitions scoped to the owning uploader.

**Solution Overview**
Implemented `domain/job-state.ts`, `JobLifecycleUseCase`, and `ImportsController` routes (`GET /v1/imports/:id`, `POST /v1/imports/:id/{confirm,cancel,retry}`) with SQL CAS predicates (`WHERE id = $1 AND uploaded_by = $2 AND status = ...`), idempotent repeat handling, and retry `attempt + 1` deterministic outbox commands.

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Domain / App | `apps/import-service/src/{domain/job-state.ts,application/job-lifecycle.use-case.ts}` | Pure CAS rules, DTO mappers, owner-scoped lifecycle use cases |
| Postgres / HTTP | `apps/import-service/src/{infrastructure/postgres/import-job.repository.ts,interface/http/imports.controller.ts}` | CAS SQL transitions + `/v1/imports/:id/{confirm,cancel,retry}` endpoints |

**Contracts**
- **API**: Added `GET /v1/imports/:id`, `POST /v1/imports/:id/confirm`, `POST /v1/imports/:id/cancel`, `POST /v1/imports/:id/retry`.
- **Data / DB**: CAS updates on `import.jobs` + outbox insert on confirm/retry.
- **Config / Env**: No change.
- **Dependencies**: No change.

**Acceptance Criteria → Implementation**
- **AC-14**: `GET /v1/imports/:id` returns status, counters, `duplicateOf`, `failureReason`, enforcing `uploaded_by` ownership (`lifecycle-events.integration.spec.ts`).
- **AC-15**: `POST /confirm` transitions `AWAITING_CONFIRMATION → QUEUED` + outbox command; idempotent on repeat (`lifecycle-events.integration.spec.ts`).
- **AC-16**: `POST /cancel` transitions `AWAITING_CONFIRMATION → CANCELLED`; idempotent on repeat; rejects invalid states (`409`) (`lifecycle-events.integration.spec.ts`).
- **AC-17**: `POST /retry` transitions `FAILED → QUEUED`, increments `attempt`, emits new deterministic command (`lifecycle-events.integration.spec.ts`).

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
- [x] AC-14..AC-17 Status, confirm, cancel, retry CAS transitions, idempotency, and owner isolation — `tests/p3-import-identity/lifecycle-events.integration.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 27-suite / 75-test regression suite — 0 new failures

### Manual QA
- [ ] Call `POST /v1/imports/<id>/confirm` twice on an `AWAITING_CONFIRMATION` job → Expected: both succeed without duplicating outbox commands

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-05] Job lifecycle API: status, confirm, cancel, retry (CAS transitions)

What I did
• Implemented `domain/job-state.ts`, `JobLifecycleUseCase`, and `ImportsController` routes (`GET /v1/imports/:id`, `POST /v1/imports/:id/{confirm,cancel,retry}`) with SQL CAS predicates (`WHERE id = $1 AND uploaded_by = $2 AND status = ...`), idempotent repeat handling, and retry `attempt + 1` deterministic outbox commands.

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: ef786af
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
