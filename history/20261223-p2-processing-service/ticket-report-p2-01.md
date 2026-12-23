---
task_id: "z8qgvcru17"
task_url: "https://app.clickup.com/t/z8qgvcru17"
run: "history/20261223-p2-processing-service"
lang: "en"
branch: "feat/p2-processing-service"
commit: "3fa14fe"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Provide a pure, framework-free domain validator in `processing-service` that validates each raw CSV/XLSX row against every rule in `docs/instruction.md` §6.1 and collects all errors in one pass.

**Solution Overview**
Implemented dedicated pure TypeScript parsers for `date`, `amount`, `content`, and `type` plus a top-level `validateRow` orchestrator under `apps/processing-service/src/domain/` with zero NestJS, database, or parser library imports. Dates convert strict `dd/MM/yyyy HH:mm:ss`, XLSX native `Date` cells, and Excel 1900 serial numbers as Vietnam wall-clock time (`+07:00`); amounts support VND `.` thousands grouping, plain digits, integer XLSX numbers, unsigned sign inference from `type`, non-zero check, and PostgreSQL 64-bit `bigint` bounds; content trims, strips one leading `'` before `=+-@`, rejects NUL bytes, and caps length at 2000 characters.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Domain | `apps/processing-service/src/domain/types.ts` | Raw cell/row and validated transaction types |
| Domain | `apps/processing-service/src/domain/date.ts` | Calendar date, `+07:00`, XLSX `Date` & Excel serial parser |
| Domain | `apps/processing-service/src/domain/amount.ts` | VND grouping, plain digits, integer numeric, `bigint` bounds |
| Domain | `apps/processing-service/src/domain/content.ts` | Trim, single leading `'` strip before `=+-@`, NUL & 2000-char checks |
| Domain | `apps/processing-service/src/domain/type.ts` | Case-insensitive `Deposit`/`Withdraw` normalization |
| Domain | `apps/processing-service/src/domain/row-validator.ts` | Full-row validator collecting all error codes in one pass |
| Tests | `apps/processing-service/src/domain/__tests__/row-validator.spec.ts` | Unit tests covering every §6.1 valid/invalid rule |

**Contracts**
- **API**: No change
- **Data / DB**: Emits `INVALID_DATE`, `INVALID_CONTENT`, `INVALID_AMOUNT`, `INVALID_TYPE`, `SIGN_TYPE_MISMATCH`
- **UI**: No change
- **Config / Env / Flags**: No change
- **Dependencies**: No change (pure TypeScript; uses type-only imports from `@bankrec/contracts`)

**Acceptance Criteria → Implementation**
- **AC-1** Every §6.1 rule has passing and failing unit cases — covered across `date.ts`, `amount.ts`, `content.ts`, `type.ts`, and `row-validator.spec.ts`.
- **AC-2** Multi-error rows return all error codes — `validateRow` evaluates every field independently before checking sign-vs-type.
- **AC-3** `+100.000` → `100000n`, `1.250.000` → `1250000n`, `100.000` + `Withdraw` → `-100000n` — verified in `amount.ts` and `row-validator.spec.ts`.
- **AC-4** `31/02/2020` rejected and dates stored with `+07:00` — verified in `date.ts` and `row-validator.spec.ts` (including leap year `29/02/2020`, `29/02/2021`, Excel serial `60` / `59.9999999`).

**Deployment Notes**
- None.

**Risks, Limitations & Follow-ups**
- None; XLSX numeric amounts remain documented as whole-VND-only per `docs/instruction.md` §2.

**Out of Scope**
- CSV and XLSX file streaming (delivered in `P2-02` and `P2-03`).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p2-processing-service` (`pnpm install && pnpm build`).

### Automated (verified on final code)
- [x] Verify VND amounts, unsigned sign inference, integer XLSX numbers, and bigint bounds — `row-validator.spec.ts` (PASS, `verify-test.log`)
- [x] Verify sign vs type mismatch (`+` Withdraw, `-` Deposit) and invalid types — `row-validator.spec.ts` (PASS, `verify-test.log`)
- [x] Verify calendar dates (`31/02/2020` rejected), `+07:00` offset, XLSX native Date & Excel serial — `row-validator.spec.ts` (PASS, `verify-test.log`)
- [x] Verify leading `'` stripping before `=+-@`, NUL/length checks, and multi-error collection — `row-validator.spec.ts` (PASS, `verify-test.log`)
- [x] Run typecheck, lint, format check, and full regression suite (52/52 tests) — `pnpm typecheck && pnpm lint && pnpm test --runInBand` (PASS)

### Edge Cases & Negative Paths
- [ ] Validate a real bank-exported CSV containing UTF-8 Vietnamese accents and formula-like memos → Expected: valid rows accepted and exported cleanly

### Regression Areas
- [ ] Confirm `apps/processing-service/src/domain/` remains free of NestJS or driver imports when adding future rules

<!-- section:comment -->
✅ Done: [P2-01] Domain row validator + unit tests for every §6.1 rule

What I did
• Built pure, framework-free domain parsers for date (+07:00 calendar, XLSX native Date, Excel serial), VND amount (thousands grouping, plain digits, integer numeric, unsigned sign inference, bigint bounds), content (trim, single leading quote stripping before =+-@, NUL and 2000-char checks), and type (Deposit/Withdraw).
• Implemented validateRow to evaluate every field and return all errors per row in one pass.
• Added unit tests covering every passing and failing rule in docs/instruction.md §6.1.

Verification
• Automated: all domain validation cases pass; typecheck, lint, and full regression suite (21/21 suites, 52/52 tests) pass with 0 new failures.
• Review: approved (no critical/high/medium/low open issues).

Delivery
• Branch: feat/p2-processing-service · Commit: 3fa14fe
• PR: branch pushed to origin; PR creation pending GitHub CLI/API authentication (PR body saved in history/20261223-p2-processing-service/pr-body.md).

Notes / follow-ups
• Open Draft PR via GitHub compare link or gh pr create once authenticated.

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
