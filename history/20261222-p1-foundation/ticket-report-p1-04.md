---
task_id: "z8qgvcru15"
task_url: "https://app.clickup.com/t/z8qgvcru15"
run: "history/20261222-p1-foundation"
lang: "en"
branch: "feat/p1-foundation"
commit: "9e2b7e9"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Create every database schema, table, constraint, and index defined in `docs/instruction.md` §6, with least-privilege per-schema PostgreSQL roles (`identity_svc`, `import_svc`, `ledger_svc`) so no service can access another service's schema.

**Solution Overview**
Authored plain SQL migrations inside each service directory (`apps/identity-service/migrations`, `apps/import-service/migrations`, `apps/processing-service/migrations`) with `ledger.outbox` defined explicitly (no `LIKE import.outbox`). Implemented an idempotent migration runner (`scripts/migrate.ts`) backed by `public.schema_migrations` and a PostgreSQL advisory lock. The runner loads `.env` automatically on host execution without overriding existing environment variables, validates role names, and formats role DDL safely via PostgreSQL `format(%I, %L)` to enforce strict cross-schema privilege revocation and default privileges.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| DB | `apps/identity-service/migrations/001_init_identity.sql` | `identity` schema and `identity.oauth_clients` table |
| DB | `apps/import-service/migrations/001_init_import.sql` | `import` schema, `import.jobs` (`UNIQUE (uploaded_by, idempotency_key)`), `import.outbox` (partial index), `import.inbox` |
| DB | `apps/processing-service/migrations/001_init_ledger.sql` | `ledger` schema, `ledger.processing_jobs`, `ledger.transactions` (`UNIQUE (job_id, sheet_no, row_no)` + amount/type `CHECK`), `ledger.row_errors`, explicit `ledger.outbox` (partial index) |
| Tooling | `scripts/migrate.ts`, `scripts/tsconfig.json` | Ordered, transactional, idempotent migration runner + per-schema role isolation |

**Contracts**
- **API**: No change
- **Data / DB**: Schemas `identity`, `import`, `ledger`; roles `identity_svc`, `import_svc`, `ledger_svc`; tracking table `public.schema_migrations`; all §5/§6 constraints and indexes
- **UI**: No change
- **Config / Env / Flags**: `POSTGRES_*`, `IDENTITY_DB_*`, `IMPORT_DB_*`, `LEDGER_DB_*`
- **Dependencies**: `pg@^8.23.1`, `zod@^4.6.7`

**Acceptance Criteria → Implementation**
- **AC-1** Running migrations twice is a no-op — `scripts/migrate.ts` records applied migrations in `public.schema_migrations` and skips already-applied files on re-run.
- **AC-2** Each service role can read/write only its own schema — `configureSchemaRoleIsolation` revokes `PUBLIC` and cross-schema grants and grants `USAGE`/DML/sequence privileges exclusively per owning schema.
- **AC-3** All §5/§6 unique keys, CHECK constraints, and indexes exist — defined in `001_init_*.sql` and verified against live PostgreSQL 18.

**Deployment Notes**
- Run `make migrate` (host) or the one-shot `migrate` container before starting application services.

**Risks, Limitations & Follow-ups**
- Minor test note: `tests/p1-foundation/migrations.integration.spec.ts` asserts `appliedCount === 0 && skippedCount === 3` on the CLI invocation, assuming the `migrate` compose service already initialized the DB. If run standalone against a brand-new empty DB before compose `migrate`, adjust to check `appliedCount + skippedCount === 3` before the idempotent second run.

**Out of Scope**
- Demo OAuth client seeding (P3-01).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p1-foundation` (commit `9e2b7e9`), PostgreSQL 18 running via `make compose-up` and `.env` copied from `.env.example`.

### Automated (verified on final code)
- [x] Integration test: PostgreSQL 18 migrations create all 8 tables and 5 indexes across `identity`, `import`, `ledger`; `pnpm migrate` CLI loads `.env` and second run applies 0 migrations — `tests/p1-foundation/migrations.integration.spec.ts` (PASS)
- [x] Integration test: per-schema role isolation (`import_svc`, `ledger_svc`, `identity_svc` get PG `42501` cross-schema), `UNIQUE` keys (`23505`, multiple `NULL`s allowed), and `CHECK` constraint (`23514`) — `tests/p1-foundation/migrations.integration.spec.ts` (PASS)
- [x] Typecheck · Lint · Regression suite — 0 errors (`logs/verify-typecheck.log`, `logs/verify-lint.log`, `logs/verify-test.log`)

### Manual QA
- [ ] Run `psql` with `\dt identity.*`, `\dt import.*`, and `\dt ledger.*` → Expected: all 8 tables listed matching `docs/instruction.md` §6

<!-- section:comment -->
✅ Done: [P1-04] SQL migrations: identity, import, ledger schemas + per-schema DB roles

What I did
• Created plain SQL migrations for `identity`, `import`, and `ledger` schemas matching `docs/instruction.md` §6 (with explicit `ledger.outbox`, all unique keys, partial outbox indexes, and the `ledger.transactions` sign/type CHECK constraint).
• Built an idempotent, transactional migration runner (`scripts/migrate.ts`) that tracks applied files in `public.schema_migrations`, loads `.env` automatically on host runs, and configures least-privilege roles (`identity_svc`, `import_svc`, `ledger_svc`) using PostgreSQL `format(%I, %L)`.

Verification
• Automated: verified live against PostgreSQL 18 (`tests/p1-foundation/migrations.integration.spec.ts`): all 8 tables and 5 indexes exist, re-run applies 0 migrations, cross-schema queries return `42501` permission denied, and UNIQUE/CHECK constraints enforce `23505`/`23514`. Full suite (11 suites / 24 tests) passes with 0 errors.
• Review: approved (security and code review passed with 0 critical/high issues; minor note recorded about running the CLI test on an already-migrated compose DB vs empty DB).

Delivery
• Branch: feat/p1-foundation · Commit: 9e2b7e9 (branch head: c3d30ae)
• PR: branch pushed to origin; open PR at https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p1-foundation

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
