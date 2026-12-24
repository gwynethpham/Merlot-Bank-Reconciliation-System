---
status: approved
last_reviewed: 2026-12-23
superseded_by: []
related_code:
  - libs/contracts/src/dto/error-row.dto.ts
  - libs/common/src/messaging/amqp.adapter.ts
  - apps/identity-service/src/application/issue-token.use-case.ts
  - apps/import-service/migrations/002_upload_cleanup_and_rate_limits.sql
  - apps/import-service/src/infrastructure/postgres/import-job.repository.ts
  - apps/processing-service/src/infrastructure/postgres/processing-job.repository.ts
  - apps/processing-service/src/infrastructure/parsers/xlsx.parser.ts
  - scripts/migrate.ts
  - docker-compose.yml
  - infra/terraform/bootstrap/main.tf
  - .github/workflows/terraform-plan.yml
  - .github/workflows/deploy-aws.yml
---

# Approach: Phase 7 — Reliability, Security & Release Hardening (Waves 1–3)

## Gap Analysis

| Wave | Tickets | Have | Need | Gap |
| ---- | ------- | ---- | ---- | --- |
| Wave 1 | P7-01/02, P7-03, P7-06, P7-07, P7-08, P7-10, P7-11 | Implemented in worktree except `Promise.withResolvers` TS error in lease test & host smoke test | Clean typecheck/lint/unit/integration green across all Wave 1 fixes | Fix TS2550 in test, verify all Wave 1 integration specs, add host-env automated test |
| Wave 2 | P7-04 | `acquireLease`, `markFailedFromDlq`, `applyProcessingEvent` lack `attempt` guards | Attempt-aware CAS across Processing & Import | Add `attempt` predicates & integration tests |
| Wave 2 | P7-05 | `date.ts` assumes 1900 epoch only | Read `date1904` from `xl/workbook.xml`; support both 1900 & 1904 epochs | Update `xlsx.parser.ts`, `domain/date.ts`, `README.md` |
| Wave 2 | P7-09 | Static S3 creds required; `migrate.ts` lacks `ssl` | Optional S3 creds (ECS task role default chain); verified Postgres TLS + optional CA in `migrate.ts` & services | Update S3 adapters, env schemas, `pg.pool.ts`, `migrate.ts` |
| Wave 2 | P7-15 | In-memory rate limiter; no token rate/length cap; no CSV record/batch byte caps | Postgres shared upload quota (`import.upload_rate_limits`), token guard, CSV `max_record_size` & `BATCH_MAX_BYTES` | Add `PostgresPerClientRateLimiter`, token guard, CSV/batch byte caps |
| Wave 2 | P7-16 | `isConfirmIdempotent` omits `FAILED`; `PagedErrorRowsDtoSchema` mismatched; JSON errors lack `fileName` | Include `FAILED`, add `CursorPagedErrorRowsDtoSchema` in contracts, include `fileName`, align docs | Update `job-state.ts`, `error-row.dto.ts`, `imports.controller.ts`, `processing.client.ts`, docs |
| Wave 2 | P7-17 | Reaper marks FAILED then best-effort S3 delete; upload finalize catch blindly deletes S3 object | Durable `import.object_cleanups` retry queue + reconciliation check before delete on ambiguous finalization | Add `002_upload_cleanup_and_rate_limits.sql`, update repo, reaper & upload use case |
| Wave 3 | P7-12 | `chrislusf/seaweedfs:latest` unauthenticated | Pinned tag (`4.59`) + fail-closed `s3.json` with least-privilege `import` & `processing` identities in Compose & Terraform | Add SeaweedFS entrypoint/config, update Compose, `runtime_docker`, `.env.example`, docs |
| Wave 3 | P7-13, P7-19 | PR plan assumes `ReadOnlyAccess` AWS role; `envs/{staging,production}` have `<account-id>` backend placeholder; single deploy role | Credentialless PR validation; trusted env-scoped plan roles; partial S3 backend + `-backend-config`; split provision vs rollout roles | Update `bootstrap/main.tf`, `envs/*/main.tf`, `terraform-plan.yml`, `deploy-aws.yml`, docs |
| Wave 3 | P7-14 | Plaintext non-local links undocumented/unconfigured | Internal TLS options in `runtime_docker` & `aws_app` (Service Connect TLS), trust boundary inventory in §11/runbooks, verified HTTPS client tests | Update Terraform, docs, and add TLS verification tests |
| Wave 3 | P7-18 | `xlsx.parser.ts` reparses `sharedStrings.xml` & `styles.xml` twice per sheet | Single-pass workbook metadata loader (`workbook.xml`, `sharedStrings.xml`, `styles.xml`) + lightweight streaming worksheet XML parser | Refactor `xlsx.parser.ts` cleanly, verify all XLSX tests + benchmark |
| Wave 3 | P7-20 | `exceljs>uuid@8.3.2` flagged by `GHSA-w5hq-g745-h8pq` | Scoped `pnpm.overrides` `"exceljs>uuid": "^11.1.1"` verified with frozen lockfile, prod audit, and XLSX/UUID tests | Update `package.json`, `pnpm-lock.yaml`, verify |

## Recommended Approach

1. **Wave 1 Verification First**: Fix the single TS error in `lease-recovery.testcontainers.integration.spec.ts`, verify `pnpm build && pnpm typecheck && pnpm lint && pnpm test:unit`, and run the Wave 1 Testcontainers specs (`lease-recovery`, `amqp-recovery`).
2. **Wave 2 Core Hardening**:
   - Update `libs/contracts` (`CursorPagedErrorRowsDtoSchema`) and rebuild libs.
   - Add migration `apps/import-service/migrations/002_upload_cleanup_and_rate_limits.sql` (strictly in `import` schema).
   - Implement `P7-04` (attempt fencing), `P7-05` (1900/1904 dates), `P7-09` (S3 default chain + verified Postgres TLS), `P7-15` (shared PG rate limiter, token guard, CSV/batch byte bounds), `P7-16` (confirm idempotency + JSON `fileName` + docs), and `P7-17` (durable cleanup queue + finalization reconciliation).
3. **Wave 3 Infra, Performance & Dependency Hardening**:
   - `P7-18`: Optimize `XlsxFileParser` to load `xl/workbook.xml` (sheet names + `date1904`), `xl/sharedStrings.xml`, and `xl/styles.xml` once per workbook, and stream each worksheet entry once for preflight (stopping on first non-empty row!) and once for rows using shared metadata — eliminating 2×N redundant metadata parses while keeping O(1) worksheet streaming and ZIP bomb limits intact! Measure before/after on a 10-sheet shared-string workbook.
   - `P7-12`, `P7-13`, `P7-14`, `P7-19`: Harden SeaweedFS auth & pinned tag, split Terraform plan/provision/rollout OIDC roles, parameterize remote backends, wire non-local TLS config & inventory, validate all 5 Terraform roots + YAML workflows + contract tests.
   - `P7-20`: Apply `"exceljs>uuid": "^11.1.1"` override in root `package.json`, refresh `pnpm-lock.yaml`, verify `pnpm install --frozen-lockfile`, `pnpm audit --prod` (0 advisories), and all XLSX + UUID tests.

## Risk Map

| Component | Risk | Reason | Verification |
| --------- | ---- | ------ | ------------ |
| XLSX single-pass metadata + 1904 dates (`P7-05`, `P7-18`) | MEDIUM | Must preserve exact ExcelJS cell type semantics (dates, richText, formulas, shared strings, inline strings, blank sheets, ZIP bomb checks) | Comprehensive unit + integration tests + real ExcelJS workbook fixtures + before/after benchmark |
| SeaweedFS fail-closed identities (`P7-12`) | MEDIUM | Must work cleanly with AWS SDK v3 SigV4 (`@aws-sdk/client-s3` + `@aws-sdk/lib-storage` multipart upload + delete) in local Docker Compose | Live local Docker Compose startup + upload/read/delete integration check |
| `exceljs>uuid` override (`P7-20`) | MEDIUM | CJS `require('uuid')` inside ExcelJS must remain compatible on Node 24 | `pnpm audit --prod`, `pnpm install --frozen-lockfile`, ExcelJS write+parse unit tests |
| `002_upload_cleanup_and_rate_limits.sql` (`P7-15`, `P7-17`) | LOW | Forward-only additive tables in `import` schema; `scripts/migrate.ts` auto-grants `import_svc` | Live migration + schema isolation + multi-replica integration test |
| Terraform & GitHub workflows (`P7-13`, `P7-14`, `P7-19`) | LOW | Validate-only across 5 roots | `terraform validate` (all 5 roots) + Ruby YAML parse + structural Jest contract suite |
