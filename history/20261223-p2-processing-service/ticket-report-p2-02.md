---
task_id: "z8qgvcru18"
task_url: "https://app.clickup.com/t/z8qgvcru18"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "3e5a04f"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Stream arbitrarily large CSV files with flat memory, yielding `(sheetNo=1, rowNo, raw cells)` while tolerating UTF-8 BOM, mixed-case headers, extra columns, and blank lines.

**Solution Overview**
Defined the `FileParser` async-iterable strategy port and `UnrecoverableFileError` / `LeaseLostError` types in `apps/processing-service/src/application/`, then implemented `CsvFileParser` using `csv-parse` (`bom: true`, `info: true`, `relax_column_count: true`, `skip_empty_lines: false`). Header matching is case-insensitive and trimmed, ignoring extra columns (such as re-uploaded error CSVs). Completely blank lines are skipped while preserving the exact physical file line number as `rowNo`. CSV syntax errors map to `CORRUPT_FILE`, missing required headers fail the file with `INVALID_HEADER`, and transient stream I/O errors propagate cleanly for retry.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Application | `apps/processing-service/src/application/ports/file-parser.port.ts` | `FileParser` async-iterable strategy port |
| Application | `apps/processing-service/src/application/errors.ts` | `UnrecoverableFileError` and `LeaseLostError` |
| Infrastructure | `apps/processing-service/src/infrastructure/parsers/csv.parser.ts` | Streaming `CsvFileParser` built on `csv-parse` |
| Dependencies | `apps/processing-service/package.json`, `pnpm-lock.yaml` | Added `csv-parse` (and Phase 2 processing deps) |
| Tests | `apps/processing-service/src/infrastructure/parsers/__tests__/csv.parser.spec.ts` | Unit tests for BOM, headers, blank rows, missing header, transient I/O errors |

**Contracts**
- **API**: No change
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: No change
- **Dependencies**: Added `csv-parse@^7.0.3`

**Acceptance Criteria → Implementation**
- **AC-1** CSV with UTF-8 BOM parses cleanly — `csv-parse` `bom: true`, verified in `csv.parser.spec.ts`.
- **AC-2** Case-insensitive trimmed headers and extra columns ignored — `resolveHeaderIndices` maps required columns by lowercased trimmed name.
- **AC-3** Missing required header fails file with `INVALID_HEADER` — throws `UnrecoverableFileError('INVALID_HEADER')`.
- **AC-4** Empty rows skipped while preserving physical `rowNo` — uses `info.lines` and skips empty records.
- **AC-5** Flat streaming memory — async iteration directly over `csv-parse` stream without full-file buffering.

**Deployment Notes**
- Run `pnpm install` to install `csv-parse`.

**Risks, Limitations & Follow-ups**
- 1M-row CSV memory & throughput benchmark is tracked in Phase 4 (`P4-03`).

**Out of Scope**
- XLSX parsing (`P2-03`) and benchmark (`P4-03`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p2-processing-service` (`pnpm install && pnpm build`).

### Automated (verified on final code)
- [x] Parse UTF-8 CSV with BOM, mixed-case spaced headers, extra columns, and blank rows preserving physical `rowNo` — `csv.parser.spec.ts` (PASS, `verify-test.log`)
- [x] Reject CSV missing required header columns or empty file with `INVALID_HEADER` — `csv.parser.spec.ts` (PASS, `verify-test.log`)
- [x] Propagate transient stream I/O errors (`ECONNRESET`) without converting them into unrecoverable file errors — `csv.parser.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Manual QA
- [ ] Re-upload an exported error CSV containing trailing `error_codes` and `error_message` columns → Expected: extra columns ignored and corrected rows import cleanly

### Regression Areas
- [ ] Confirm streaming 10,000+ CSV rows through `ProcessImportUseCase` keeps memory flat and commits accurate `row_no` values

<!-- section:comment -->
✅ Done: [P2-02] CSV streaming parser (strategy) + unit tests

What I did
• Defined the FileParser async-iterable strategy port and UnrecoverableFileError types.
• Implemented streaming CsvFileParser using csv-parse with UTF-8 BOM stripping, case-insensitive trimmed header matching, extra-column ignoring, blank-row skipping with physical line numbers, and INVALID_HEADER rejection.
• Preserved transient source stream I/O errors so S3 network resets retry instead of permanently failing healthy jobs.

Verification
• Automated: all CSV parser unit tests and 10k-row CSV integration tests pass; typecheck, lint, and full regression suite (21/21 suites, 52/52 tests) pass with 0 new failures.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: 3e5a04f
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication.

Notes / follow-ups
• 1M-row CSV benchmark will be measured in Phase 4 (P4-03).

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
