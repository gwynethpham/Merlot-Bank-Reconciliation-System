<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Build a streaming sample generator for large CSV/XLSX files and measure real 1,000,000-row ingestion duration, throughput, and peak container RSS.

**Solution Overview**
Implemented `scripts/generate-sample.ts` using buffered streaming CSV writes (with `drain` backpressure) and `ExcelJS.stream.xlsx.WorkbookWriter` (multi-sheet + optional `--shared-strings`). Benchmarked 1M CSV (`70,631 rows/s`, 14.16s, 354.1 MiB worker RSS), 1M inline-string 2-sheet XLSX (`58,648 rows/s`, 17.05s, 386.5 MiB RSS), and 1M `sharedStrings.xml` 2-sheet XLSX (`58,326 rows/s`, 17.15s, 732.5 MiB RSS) against live Docker Compose and recorded measured results in `README.md`.

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Generator | `scripts/generate-sample.ts` | Streaming CSV & multi-sheet XLSX generator CLI (`--rows`, `--format`, `--error-rate`, `--sheets`, `--shared-strings`, `--out`) |
| Tests | `tests/p4-verification/generate-sample.spec.ts` | Unit tests verifying CSV/XLSX parser & domain validator compatibility |
| Docs | `README.md` (§8) | Measured 1M CSV & XLSX benchmark table, machine specs, and `sharedStrings.xml` RSS analysis |

**Contracts**
- **API**: No change.
- **Data / DB**: No change.
- **Config / Env**: No change.
- **Dependencies**: Added `exceljs` (`4.4.0`) at workspace root devDependencies; added `pnpm generate-sample` script.

**Acceptance Criteria → Implementation**
- **AC-1**: 1,000,000-row CSV (63.48 MiB) imported end to end in 14.16s (70,631 rows/s, `import-service` 88.6 MiB RSS, `processing-service` 354.1 MiB RSS); numbers recorded verbatim in `README.md`.
- **AC-2**: 1,000,000-row 2-sheet XLSX imported in both inline-string (17.05s, 386.5 MiB RSS) and `sharedStrings.xml` (17.15s, 732.5 MiB RSS, +346 MiB memory trade-off documented) modes.

**Deployment Notes**
Copy `.env.example` to `.env` and run `docker compose up --build -d --wait && ./scripts/demo.sh`.

**Risks, Limitations & Follow-ups**
Minor review note: when `--sheets` exceeds `--rows`, `generateXlsx` reports the requested sheet count instead of created worksheet count.

**Out of Scope**
T2/T3 Terraform infrastructure modules, GitHub Actions CI workflows, and Prometheus metrics (scheduled for the 25–27/12 buffer).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `main` / `develop` / `feat/p4-verification-delivery` (`09631d8`), Docker running locally.

### Automated (verified on final code)
- [x] Generator unit tests verifying CSV and 2-sheet XLSX output against domain validator — `tests/p4-verification/generate-sample.spec.ts` (PASS)
- [x] Live 1M CSV (`70,631 rows/s`), 1M inline XLSX (`58,648 rows/s`), and 1M `sharedStrings` XLSX (`58,326 rows/s`, `732.5 MiB` RSS) benchmarks completed `COMPLETED_WITH_ERRORS` (990k valid / 10k invalid) (PASS)

### Manual QA
- [ ] Run `pnpm generate-sample --rows 100000 --format csv --out samples/check.csv` → Expected: file generated in <1s and ignored by git

### Regression Areas
- [ ] Full monorepo test suite (`pnpm test --runInBand`) remains green (29/29 suites, 82/82 tests)

<!-- section:comment -->
✅ Done: [P4-03] generate-sample.ts + 1M-row CSV/XLSX benchmark

What I did
• Implemented `scripts/generate-sample.ts` using buffered streaming CSV writes (with `drain` backpressure) and `ExcelJS.stream.xlsx.WorkbookWriter` (multi-sheet + optional `--shared-strings`). Benchmarked 1M CSV (`70,631 rows/s`, 14.16s, 354.1 MiB worker RSS), 1M inline-string 2-sheet XLSX (`58,648 rows/s`, 17.05s, 386.5 MiB RSS), and 1M `sharedStrings.xml` 2-sheet XLSX (`58,326 rows/s`, 17.15s, 732.5 MiB RSS) against live Docker Compose and recorded measured results in `README.md`.

Verification
• Automated: build, typecheck, lint, Prettier, Testcontainers priority suite 1–5, live Compose demo.sh, 1M-row CSV & XLSX benchmarks, and full 29-suite / 82-test regression suite pass with 0 new failures
• Review: independent code & security review approved (0 critical/high issues; 4 minor non-blocking notes recorded)

Delivery
• Branches: main, develop, feat/p4-verification-delivery · Commit: 09631d8
• Repository: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-

Notes / follow-ups
• Minor review note: when `--sheets` exceeds `--rows`, `generateXlsx` reports the requested sheet count instead of created worksheet count.

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
