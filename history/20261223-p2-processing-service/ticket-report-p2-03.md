---
task_id: "z8qgvcru19"
task_url: "https://app.clickup.com/t/z8qgvcru19"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "bfd94c4"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Stream every worksheet of an `.xlsx` workbook preserving cell types (`text`, `number`, `date`), detect file type strictly by magic bytes, and block legacy `.xls`, binary files, and zip bombs before decompression.

**Solution Overview**
Implemented magic-byte detection (`detectFileTypeFromBuffer`, `peekStreamFileType`), pure-TypeScript ZIP End-of-Central-Directory / Central Directory inspection (including ZIP64) plus O(1)-RAM actual runtime DEFLATE inflation verification (`verifyActualZipInflatedSize`) and compressed temp-spill cap in `file-type.ts`, and `XlsxFileParser` + `ParserRegistry` using `ExcelJS.stream.xlsx.WorkbookReader`. To avoid ExcelJS 4.4.0's upstream bug when worksheets precede `workbook.xml` or when async DB batch writes pause mid-sheet, `XlsxFileParser` streams one worksheet per `WorkbookReader` in canonical metadata-first ZIP order in 64 KiB chunks.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Infrastructure | `apps/processing-service/src/infrastructure/parsers/file-type.ts` | Magic-byte detection, ZIP CD + runtime DEFLATE zip-bomb guard, canonical ZIP streamer |
| Infrastructure | `apps/processing-service/src/infrastructure/parsers/xlsx.parser.ts` | Multi-sheet streaming `XlsxFileParser` with cell-kind preservation and spill cap |
| Infrastructure | `apps/processing-service/src/infrastructure/parsers/parser.registry.ts` | Magic-byte strategy dispatcher between CSV and XLSX parsers |
| Tests | `apps/processing-service/src/infrastructure/parsers/__tests__/xlsx.parser.spec.ts` | Unit tests for multi-sheet parsing, cell types, `.xls`/PDF rejection, CD & spoofed-CD zip bombs |

**Contracts**
- **API**: No change
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: `XLSX_MAX_UNCOMPRESSED_BYTES` (default `524288000`), `XLSX_MAX_ENTRIES` (default `1000`)
- **Dependencies**: Added `exceljs@^4.4.0`

**Acceptance Criteria → Implementation**
- **AC-1** Multi-sheet workbook reads every sheet with correct `sheet_no` and restarted `row_no` — `XlsxFileParser` iterates all sorted worksheet entries and yields `sheetNo = 1..n` and `row.number`.
- **AC-2** Numeric and native Date cells preserve their types — `extractRawCell` tags cells as `'date'`, `'number'`, `'text'`, or `'empty'` for `validateRow`.
- **AC-3** Legacy `.xls` / binary files rejected by magic bytes — `detectFileTypeFromBuffer` rejects OLE2 (`D0 CF 11 E0 A1 B1 1A E1`), PDF, images, and NUL-containing binaries with `UNSUPPORTED_FILE_TYPE`.
- **AC-4** Zip bombs rejected before ExcelJS decompression — enforces both ZIP Central Directory limits and actual O(1)-RAM DEFLATE inflated byte limits (`ZIP_BOMB_DETECTED`), plus compressed spill size cap.

**Deployment Notes**
- Configure `XLSX_MAX_UNCOMPRESSED_BYTES` and `XLSX_MAX_ENTRIES` via environment variables as needed.

**Risks, Limitations & Follow-ups**
- ExcelJS caches shared strings in memory; peak memory will be measured in Phase 4 (`P4-03`).

**Out of Scope**
- Shared-strings benchmark (`P4-03`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p2-processing-service` (`pnpm install && pnpm build`).

### Automated (verified on final code)
- [x] Parse 2-sheet `.xlsx` workbook with restarted `rowNo` and preserved `date`, `number`, and `text` cell kinds — `xlsx.parser.spec.ts` (PASS, `verify-test.log`)
- [x] Reject legacy `.xls` (OLE2) and PDF/binary files regardless of filename extension — `xlsx.parser.spec.ts` (PASS, `verify-test.log`)
- [x] Reject zip bombs via both Central Directory limits, spoofed-CD runtime DEFLATE inflation limits, and compressed spill cap — `xlsx.parser.spec.ts` (PASS, `verify-test.log`)
- [x] Verify `peekStreamFileType` cleans up source stream and listeners when destroyed early — `csv.parser.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Manual QA
- [ ] Upload a real multi-sheet `.xlsx` exported from Excel/LibreOffice with formatted dates and text amounts → Expected: all sheets import with accurate `+07:00` timestamps and VND amounts

### Regression Areas
- [ ] Confirm multi-sheet `.xlsx` imports survive async PostgreSQL batch writes without dropping subsequent sheets

<!-- section:comment -->
✅ Done: [P2-03] XLSX streaming parser (all sheets, magic bytes, zip-bomb guard) + unit tests

What I did
• Built magic-byte file detection rejecting legacy .xls (OLE2) and binary formats regardless of file extension.
• Implemented both ZIP Central Directory inspection (entries + uncompressed bytes, including ZIP64) and O(1)-RAM actual runtime DEFLATE inflated-byte verification plus compressed temp-spill capping so spoofed-CD zip bombs are blocked before ExcelJS runs.
• Built multi-sheet streaming XlsxFileParser using ExcelJS WorkbookReader with canonical metadata-first per-sheet streaming so sheet names, shared strings, date/number cell types, and multi-sheet iteration remain intact under async DB batch writes.

Verification
• Automated: all XLSX parser unit tests and 2-sheet XLSX integration tests pass; typecheck, lint, and full regression suite (21/21 suites, 52/52 tests) pass with 0 new failures.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: bfd94c4
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication.

Notes / follow-ups
• XLSX shared-strings benchmark will be measured in Phase 4 (P4-03).

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
