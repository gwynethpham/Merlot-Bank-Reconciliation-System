---
task_id: "z8qgvcru1f"
task_url: "https://app.clickup.com/t/z8qgvcru1f"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "cf1aec8"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Expose a job's row errors over internal HTTP from `processing-service`, supporting keyset JSON pagination and `pg-cursor`-backed NDJSON streaming with flat memory and constant-time token auth.

**Solution Overview**
Implemented `RowErrorsReader` (`pg-cursor` streaming in `(sheet_no ASC, row_no ASC)` order with abort/cleanup + base64url keyset pagination), `InternalTokenGuard` (SHA-256 + `crypto.timingSafeEqual` comparison against `INTERNAL_API_TOKEN` / `INTERNAL_TOKEN` with structured auth-failure warning logs), and `InternalErrorsController` (`GET /internal/jobs/:jobId/errors`). In `?stream=ndjson` mode, the controller pulls the first cursor step before flushing HTTP 200 headers so pre-stream DB failures return `500 application/problem+json`, enforces Express write backpressure (`drain`/`close`), and abruptly destroys the socket on mid-stream errors so proxies never mistake truncation for clean EOF.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Infrastructure | `apps/processing-service/src/infrastructure/postgres/row-errors.reader.ts` | Keyset JSON page query and `pg-cursor` async stream reader |
| Interface | `apps/processing-service/src/interface/http/internal-token.guard.ts` | Constant-time `X-Internal-Token` guard with audit warning |
| Interface | `apps/processing-service/src/interface/http/internal-errors.controller.ts` | `GET /internal/jobs/:jobId/errors` (keyset JSON & NDJSON stream) |
| Dependencies | `apps/processing-service/package.json` | Added `pg-cursor@^2.22.1` and `@types/pg-cursor` |
| Tests | `tests/p2-processing/internal-errors.integration.spec.ts` | Auth (`401`), validation (`400`), ordered keyset JSON, NDJSON stream, pre/mid-stream error tests |

**Contracts**
- **API**: `GET /internal/jobs/:jobId/errors?cursor=<base64url>&limit=<1..1000>` (`200 application/json`: `{ jobId, items, limit, nextCursor }`) and `GET /internal/jobs/:jobId/errors?stream=ndjson` (`200 application/x-ndjson`); requires `X-Internal-Token` (`401` on missing/wrong, `400` on invalid UUID/cursor/limit, RFC 9457 `application/problem+json`)
- **Data / DB**: Reads `ledger.row_errors` via `ledger_svc`
- **UI**: No change
- **Config / Env / Flags**: `INTERNAL_API_TOKEN` (with `INTERNAL_TOKEN` fallback), `PROCESSING_SERVICE_PORT=3003` (internal only)
- **Dependencies**: Added `pg-cursor@^2.22.1`

**Acceptance Criteria → Implementation**
- **AC-1** Missing / wrong `X-Internal-Token` → `401` `application/problem+json` — verified in `internal-errors.integration.spec.ts`.
- **AC-2** Large result streamed with flat memory via `pg-cursor` + backpressure — verified in `row-errors.reader.ts` and `internal-errors.integration.spec.ts`.
- **AC-3** Internal port only — bound to `PROCESSING_SERVICE_PORT=3003`, not exposed publicly.

**Deployment Notes**
- Ensure `INTERNAL_API_TOKEN` is set identically in `processing-service` and `import-service` (`P3-08`).

**Risks, Limitations & Follow-ups**
- Public CSV download proxy with formula-injection guard will consume this endpoint in `P3-08`.

**Out of Scope**
- Public `/v1/imports/:id/errors` CSV proxy (`P3-08`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Local PostgreSQL 18 running and migrated (`make compose-up`).

### Automated (verified on final code)
- [x] Reject missing/wrong `X-Internal-Token` with `401 application/problem+json` and invalid `jobId`/`cursor` with `400` — `internal-errors.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Return all multi-sheet error rows in `(sheet_no, row_no)` order via keyset JSON pagination and `pg-cursor` NDJSON stream — `internal-errors.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Return `500 application/problem+json` on pre-stream DB failure and abruptly terminate response on mid-stream cursor error — `internal-errors.integration.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Manual QA
- [ ] Call `GET http://127.0.0.1:3003/internal/jobs/<jobId>/errors?stream=ndjson` with `-H "X-Internal-Token: <token>"` → Expected: streams NDJSON lines in `(sheet_no, row_no)` order

### Regression Areas
- [ ] Confirm `/health/live` and `/health/ready` remain accessible without `X-Internal-Token`

<!-- section:comment -->
✅ Done: [P2-09] Internal streamed errors endpoint (X-Internal-Token)

What I did
• Built RowErrorsReader backed by pg-cursor (ordered by sheet_no, row_no) for flat-memory NDJSON streaming and keyset JSON pagination.
• Built InternalTokenGuard using SHA-256 + crypto.timingSafeEqual (with structured audit logging on auth failure) and InternalErrorsController on GET /internal/jobs/:jobId/errors.
• Handled pre-stream DB errors as 500 application/problem+json before flushing headers and abruptly destroyed the socket on mid-stream failures to prevent silent truncation.

Verification
• Automated: live PostgreSQL 18 + NestJS HTTP integration tests verify 401/400 RFC 9457 errors, ordered keyset pagination, cursor-backed NDJSON streaming, and pre/mid-stream error handling; full suite (21/21 suites, 52/52 tests) passes.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: cf1aec8
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication.

Notes / follow-ups
• Import Service error report proxy (P3-08) will consume this internal endpoint in Phase 3.

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
