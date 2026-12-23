<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Stream multipart uploads directly to S3/SeaweedFS while computing SHA-256 in constant memory, enforcing magic-byte validation, `MAX_FILE_SIZE`, and per-client rate limiting.

**Solution Overview**
Implemented `upload-stream.ts` using `busboy` + `@aws-sdk/lib-storage` `Upload` with 64-byte magic-byte sniffing prior to S3 start (rejecting legacy `.xls`/PDF/binary with `415`), streaming byte-cap enforcement (`413` + abort/delete), concurrent SHA-256 hashing, S3 mid-stream fail-fast handling, and `PerClientRateLimiter` (`429` + `Retry-After`).

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Upload / S3 | `apps/import-service/src/infrastructure/{upload,s3}/` | Streaming `busboy` → magic-byte sniff → SHA-256 → `@aws-sdk/lib-storage` |
| HTTP | `apps/import-service/src/interface/http/{imports.controller.ts,rate-limiter.ts}` | `POST /v1/imports` + per-client `429` limiter |

**Contracts**
- **API**: `POST /v1/imports` (`multipart/form-data`, field `file`), returns `202`/`201`/`200`/`409`/`413`/`415`/`422`/`429`.
- **Data / DB**: Writes deterministic storage key `imports/{jobId}/source`.
- **Config / Env**: `MAX_FILE_SIZE`, `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`, `S3_*`.
- **Dependencies**: Added `busboy`, `@aws-sdk/lib-storage`.

**Acceptance Criteria → Implementation**
- **AC-6**: Streams CSV/XLSX to S3 at `imports/{jobId}/source` with accurate SHA-256 (`upload-idempotency.integration.spec.ts`).
- **AC-7**: Rejects unsupported binary/OLE2 `.xls` files by magic bytes with `415` before writing to S3 (`upload-idempotency.integration.spec.ts`).
- **AC-8**: Rejects files exceeding `MAX_FILE_SIZE` with `413` and cleans up partial S3 objects (`upload-idempotency.integration.spec.ts`).
- **AC-9**: Enforces per-client `429` with `Retry-After` header (`upload-idempotency.integration.spec.ts`).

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
- [x] AC-6..AC-9 Streaming upload, SHA-256, 415 magic-byte rejection, 413 size limit + cleanup, and 429 rate limit — `tests/p3-import-identity/upload-idempotency.integration.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 27-suite / 75-test regression suite — 0 new failures

### Manual QA
- [ ] Upload a `.pdf` renamed to `.csv` → Expected: `415 Unsupported Media Type` and no S3 object stored

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-03] Streaming upload: busboy -> S3 with SHA-256, MAX_FILE_SIZE, 415

What I did
• Implemented `upload-stream.ts` using `busboy` + `@aws-sdk/lib-storage` `Upload` with 64-byte magic-byte sniffing prior to S3 start (rejecting legacy `.xls`/PDF/binary with `415`), streaming byte-cap enforcement (`413` + abort/delete), concurrent SHA-256 hashing, S3 mid-stream fail-fast handling, and `PerClientRateLimiter` (`429` + `Retry-After`).

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: ef786af
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
