<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Enforce HTTP `Idempotency-Key` replay/conflict rules, atomic SHA-256 duplicate-file detection, and transactional command outbox publishing.

**Solution Overview**
Implemented `UploadImportUseCase` and `ImportJobRepository` with `UNIQUE (uploaded_by, idempotency_key)` pre-check (`200` + `Idempotent-Replayed: true`, `409` in-progress, `422` checksum mismatch), `pg_advisory_xact_lock(hashtext(checksum))` duplicate detection (including `FAILED` jobs with committed rows → `201` `AWAITING_CONFIRMATION`), atomic `import.outbox` insert with deterministic `uuidv5` command ID, and `OutboxRelay` publishing to `import.commands`.

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Use Case | `apps/import-service/src/application/upload-import.use-case.ts` | Idempotency pre-check, reserve, stream, finalize |
| Postgres | `apps/import-service/src/infrastructure/postgres/import-job.repository.ts` | Advisory lock duplicate check + atomic `import.outbox` insert |
| Wiring | `apps/import-service/src/app.module.ts` | `OutboxRelay` configured for schema `import` |

**Contracts**
- **API**: Supports optional `Idempotency-Key` header; emits `Idempotent-Replayed: true` on replay.
- **Data / DB**: Uses `import.jobs` and `import.outbox` via `import_svc` role.
- **Config / Env**: `OUTBOX_POLL_MS`, `OUTBOX_BATCH`.
- **Dependencies**: Uses shared `OutboxRelay` and `commandMessageId` from `@bankrec/common` / `@bankrec/contracts`.

**Acceptance Criteria → Implementation**
- **AC-10/AC-11**: Same key + same checksum replays `200` with `Idempotent-Replayed: true`; different checksum returns `422`; in-progress returns `409` (`upload-idempotency.integration.spec.ts`).
- **AC-12**: Duplicate SHA-256 under advisory lock returns `201` `AWAITING_CONFIRMATION` with `duplicateOf` metadata (`upload-idempotency.integration.spec.ts`).
- **AC-13**: Unique upload atomically creates `QUEUED` job + `import.outbox` row published by `OutboxRelay` (`upload-idempotency.integration.spec.ts`).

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
- [x] AC-10..AC-13 Idempotency-Key replay/409/422, advisory-lock duplicate detection, and transactional outbox relay — `tests/p3-import-identity/upload-idempotency.integration.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 27-suite / 75-test regression suite — 0 new failures

### Manual QA
- [ ] Upload the same CSV twice without `Idempotency-Key` → Expected: first `202 QUEUED`, second `201 AWAITING_CONFIRMATION` with `duplicateOf`

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-04] Idempotency-Key + duplicate-file detection + command in outbox

What I did
• Implemented `UploadImportUseCase` and `ImportJobRepository` with `UNIQUE (uploaded_by, idempotency_key)` pre-check (`200` + `Idempotent-Replayed: true`, `409` in-progress, `422` checksum mismatch), `pg_advisory_xact_lock(hashtext(checksum))` duplicate detection (including `FAILED` jobs with committed rows → `201` `AWAITING_CONFIRMATION`), atomic `import.outbox` insert with deterministic `uuidv5` command ID, and `OutboxRelay` publishing to `import.commands`.

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: ef786af
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
