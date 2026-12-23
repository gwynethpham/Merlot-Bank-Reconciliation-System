<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Proxy error rows from `processing-service` over internal HTTP as keyset-paged JSON or end-to-end streamed CSV with spreadsheet formula-injection protection.

**Solution Overview**
Implemented `ProcessingClient` (sending `X-Internal-Token`), `NdjsonToCsvReportTransform` (outputting `date,content,amount,type,error_codes,error_message`, prefixing `content` starting with `= + - @` with `'`, preserving raw `amount`), and `GET /v1/imports/:id/errors` (`?format=csv` deferred headers + mid-stream destroy).

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Transform | `apps/import-service/src/application/csv-report.transform.ts` | Streaming NDJSON → RFC 4180 CSV with formula-injection guard |
| Client / HTTP | `apps/import-service/src/{infrastructure/http/processing.client.ts,interface/http/imports.controller.ts}` | Internal HTTP proxy for paged JSON and streamed CSV |

**Contracts**
- **API**: Added `GET /v1/imports/:id/errors` (paged JSON) and `GET /v1/imports/:id/errors?format=csv` (`text/csv`).
- **Data / DB**: No cross-schema DB access; reads exclusively via `processing-service` internal HTTP.
- **Config / Env**: `PROCESSING_SERVICE_URL`, `INTERNAL_API_TOKEN`.
- **Dependencies**: No change.

**Acceptance Criteria → Implementation**
- **AC-22**: `GET /v1/imports/:id/errors` proxies keyset-paged JSON with `X-Internal-Token` and enforces owner isolation (`reaper-errors.integration.spec.ts`).
- **AC-23**: `?format=csv` streams CSV end to end with formula-injection guard on `content` (`= + - @` prefixed with `'`) and preserves raw `amount` sign (`csv-report.transform.spec.ts`, `reaper-errors.integration.spec.ts`).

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
- [x] AC-22..AC-23 Paged JSON proxy, streamed CSV transform, formula-injection guard, and raw amount preservation — `csv-report.transform.spec.ts`, `reaper-errors.integration.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 27-suite / 75-test regression suite — 0 new failures

### Manual QA
- [ ] Download `GET /v1/imports/<id>/errors?format=csv` for a job containing `=SUM(A1:A2)` in content → Expected: CSV contains `'=SUM(A1:A2)` and preserves raw `+`/`-` in `amount`

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-08] Error report proxy: paged JSON + streamed CSV with formula-injection guard

What I did
• Implemented `ProcessingClient` (sending `X-Internal-Token`), `NdjsonToCsvReportTransform` (outputting `date,content,amount,type,error_codes,error_message`, prefixing `content` starting with `= + - @` with `'`, preserving raw `amount`), and `GET /v1/imports/:id/errors` (`?format=csv` deferred headers + mid-stream destroy).

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: ef786af
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
