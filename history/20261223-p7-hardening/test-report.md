---
feature: "p7-hardening"
verdict: "PASS"
base_commit: "f66bc3a93da4e863bebead810a1e8485eeb60e27"
fingerprint: "8e4ea8e3936a7fa7a414d2b238490cc52abb3bbda5ef0e506d5c54ffa0195069"
completed_at: "2026-12-23T10:08:57Z"
---

# Test Report: Phase 7 — Reliability, Security & Release Hardening (Waves 1–3)

## 1. Execution Summary

| Check | Command | Exit | Result | Baseline Comparison | Log |
| ----- | ------- | ---- | ------ | ------------------- | --- |
| Build | `pnpm build` | 0 | Clean | 0 new errors | `logs/stage4-c2-build.log` |
| Typecheck | `pnpm typecheck` | 0 | 0 errors | 0 new errors | `logs/stage4-c2-typecheck.log` |
| Lint | `pnpm lint` | 0 | 0 errors | 0 new errors | `logs/stage4-c2-lint.log` |
| Format | `pnpm format:check` | 0 | Clean | 0 new errors | `logs/stage4-c2-format.log` |
| Prod Audit | `pnpm audit --prod` | 0 | 0 vulnerabilities | Resolved `GHSA-w5hq-g745-h8pq` | `logs/stage4-c2-audit.log` |
| Unit Suite | `pnpm test:unit --runInBand` | 0 | 25/25 suites, 85/85 passed | +24 new tests vs 61 baseline; 0 regressions | `logs/stage4-c2-unit.log` |
| Integration + Testcontainers | `jest --runInBand --testPathPatterns='\.integration\.spec\.ts$' --testPathIgnorePatterns='compose\.integration\.spec\.ts$'` | 0 | 15/15 suites, 53/53 passed | All P1–P5 + P7 Testcontainers & Wave 2 suites green (incl. `R-1`/`R-2`/`R-9`/`R-11` tests) | `logs/stage4-c2-integration.log` |
| Red Check (`base_commit`) | New P7 unit/contract/CSV/date tests at `f66bc3a` | 1 | 3/3 suites failed (9 failed tests) | Proves `RED→GREEN` | `logs/stage4-redcheck.log` |
| Terraform Validate | `terraform fmt -check` + `terraform validate` across 5 roots | 0 | 5/5 valid (`local`, `dev`, `staging`, `production`, `bootstrap`) | 0 regressions | `logs/stage4-c2-terraform.log` |
| Workflow YAML | `YAML.safe_load_file` across 4 workflows | 0 | 4/4 valid | 0 regressions | `logs/stage4-c2-yaml.log` |

*Note*: `tests/p1-foundation/compose.integration.spec.ts` checks `docker compose ps` in the current directory project name (where Compose containers are running under the main checkout project name `merlot-bank-reconciliation-system` rather than the worktree basename). All backing-store, migration, Testcontainers, and live-stack integration suites (15/15 suites, 53/53 tests) ran and passed.

## 2. Acceptance Criteria Traceability

| AC | Ticket | Red Check | Green Status | Evidence |
| -- | ------ | --------- | ------------ | -------- |
| AC-1 | P7-01 | RED (earlier crash repro) → GREEN | PASS | `tests/p7-hardening/lease-recovery.testcontainers.integration.spec.ts` (`logs/stage4-integration.log`) |
| AC-2 | P7-02 | RED → GREEN | PASS | `process-import-shutdown.spec.ts`, `lease-recovery.testcontainers.integration.spec.ts` |
| AC-3 | P7-03 | RED (`logs/test-red-amqp.log`) → GREEN | PASS | `tests/p7-hardening/amqp-recovery.testcontainers.integration.spec.ts` |
| AC-4 | P7-04 | RED → GREEN | PASS | `tests/p7-hardening/wave2-hardening.integration.spec.ts` |
| AC-5 | P7-05 | RED (`logs/stage4-redcheck.log`) → GREEN | PASS | `row-validator.spec.ts`, `xlsx.parser.spec.ts` |
| AC-6 | P7-06 | RED → GREEN | PASS | `xlsx.parser.spec.ts`, `tests/p2-processing/command-processing.integration.spec.ts` |
| AC-7 | P7-07 | RED (`logs/stage4-redcheck.log`) → GREEN | PASS | `csv-report.transform.spec.ts` |
| AC-8 | P7-08 | RED (`logs/test-red-host.log`) → GREEN | PASS | `tests/p7-hardening/host-env-and-tls.spec.ts` |
| AC-9 | P7-09 | RED → GREEN | PASS | `tests/p7-hardening/host-env-and-tls.spec.ts` |
| AC-10 | P7-10 | RED (`logs/stage4-redcheck.log`) → GREEN | PASS | `csv-report.transform.spec.ts`, `row-validator.spec.ts` |
| AC-11 | P7-11 | N/A (PO keeps existing fields + docs) | PASS | `tests/p3-import-identity/upload-idempotency.integration.spec.ts`, `docs/instruction.md` §7 |
| AC-12 | P7-12 | RED (`logs/stage4-redcheck.log`) → GREEN | PASS | `tests/p7-hardening/infra-and-security-contracts.spec.ts` (incl. fail-closed exec) |
| AC-13 | P7-13 | RED (`logs/stage4-redcheck.log`) → GREEN | PASS | `tests/p7-hardening/infra-and-security-contracts.spec.ts` |
| AC-14 | P7-14 | RED (`logs/stage4-redcheck.log`) → GREEN | PASS | `host-env-and-tls.spec.ts` (live HTTPS CA verify/reject), `infra-and-security-contracts.spec.ts` |
| AC-15 | P7-15 | RED → GREEN | PASS | `wave2-hardening.integration.spec.ts`, `host-env-and-tls.spec.ts`, `csv.parser.spec.ts` |
| AC-16 | P7-16 | RED → GREEN | PASS | `host-env-and-tls.spec.ts`, `wave2-hardening.integration.spec.ts` |
| AC-17 | P7-17 | RED → GREEN | PASS | `tests/p7-hardening/wave2-hardening.integration.spec.ts` |
| AC-18 | P7-18 | RED → GREEN | PASS | `xlsx.parser.spec.ts` (`metadataLoads: 1`, `preflightRowsScanned: 6`), 10-sheet benchmark (500ms→84ms) |
| AC-19 | P7-19 | RED (`logs/stage4-redcheck.log`) → GREEN | PASS | `infra-and-security-contracts.spec.ts`, `phase6-infra-and-docs.spec.ts`, 5/5 `terraform validate` |
| AC-20 | P7-20 | RED (`logs/stage4-redcheck.log`) → GREEN | PASS | `pnpm audit --prod` (`0` vulns, `logs/stage4-audit.log`), `xlsx.parser.spec.ts`, `ids.spec.ts` |
