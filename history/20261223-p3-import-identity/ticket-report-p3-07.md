<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Ensure no job remains stuck in `UPLOADING` indefinitely and expire old `Idempotency-Key` values after 24 hours.

**Solution Overview**
Implemented `ImportReaperJob` scheduled under a PostgreSQL session advisory lock (`pg_try_advisory_lock`) that reaps stale `UPLOADING` jobs (`FOR UPDATE SKIP LOCKED` → `FAILED` with `UPLOAD_ABORTED` + deletes partial S3 object) and clears `idempotency_key = NULL` after `IDEMPOTENCY_TTL_MS` (default 24h).

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Background Job | `apps/import-service/src/interface/jobs/reaper.ts` | Interval runner with advisory lock & clean shutdown |
| Postgres / S3 | `apps/import-service/src/infrastructure/postgres/import-job.repository.ts` | `reapStaleUploads` (`SKIP LOCKED`) + `expireIdempotencyKeys` |

**Contracts**
- **API**: No change.
- **Data / DB**: Uses `import.jobs(status, updated_at)` index.
- **Config / Env**: `UPLOAD_TIMEOUT_MS`, `IDEMPOTENCY_TTL_MS`, `REAPER_INTERVAL_MS`.
- **Dependencies**: No change.

**Acceptance Criteria → Implementation**
- **AC-20**: Stale `UPLOADING` jobs past `UPLOAD_TIMEOUT_MS` transition to `FAILED` (`UPLOAD_ABORTED`) and partial S3 object is deleted (`reaper-errors.integration.spec.ts`).
- **AC-21**: `idempotency_key` older than `IDEMPOTENCY_TTL_MS` is nulled so subsequent uploads do not replay stale keys (`reaper-errors.integration.spec.ts`).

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
- [x] AC-20..AC-21 Stale `UPLOADING` reaper with S3 cleanup and 24h idempotency key expiry — `tests/p3-import-identity/reaper-errors.integration.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 27-suite / 75-test regression suite — 0 new failures

### Manual QA
- [ ] Verify `import-service` logs during idle operation → Expected: reaper ticks cleanly without unhandled errors

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-07] Reaper: stale UPLOADING jobs + idempotency key expiry

What I did
• Implemented `ImportReaperJob` scheduled under a PostgreSQL session advisory lock (`pg_try_advisory_lock`) that reaps stale `UPLOADING` jobs (`FOR UPDATE SKIP LOCKED` → `FAILED` with `UPLOAD_ABORTED` + deletes partial S3 object) and clears `idempotency_key = NULL` after `IDEMPOTENCY_TTL_MS` (default 24h).

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: ef786af
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
