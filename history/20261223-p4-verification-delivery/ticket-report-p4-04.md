<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Provide a complete, reviewer-ready `README.md` covering every item in the assignment delivery checklist (`docs/instruction.md` §13).

**Solution Overview**
Authored `README.md` covering architecture & engineering patterns (hexagonal, outbox/inbox, CAS, lease/fencing, strategy parsers), folder layout & library versions, ordered local run instructions (Path A one-command Docker Compose & Path B host dev), full cURL API reference (all 9 flows with headers/payloads), 7-layer idempotency design ('at-least-once delivery with idempotent processing'), all §2 assumptions & known risks (XLSX numeric amounts & shared-strings memory), measured 1M-row benchmarks, diagram links, and test commands.

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Documentation | `README.md` | Complete 10-section delivery guide with verified cURL reference and measured benchmarks |

**Contracts**
- **API / Data / Config / Dependencies**: No change.

**Acceptance Criteria → Implementation**
- **AC-1**: All sections required by `docs/instruction.md` §13 present and cross-checked against live controllers and DTOs.
- **AC-2**: Explicitly states 'at-least-once delivery with idempotent processing' (0 occurrences of 'exactly once') and includes only measured benchmark numbers.

**Deployment Notes**
Copy `.env.example` to `.env` and run `docker compose up --build -d --wait && ./scripts/demo.sh`.

**Risks, Limitations & Follow-ups**
None.

**Out of Scope**
T2/T3 Terraform infrastructure modules, GitHub Actions CI workflows, and Prometheus metrics (scheduled for the 25–27/12 buffer).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `main` / `develop` / `feat/p4-verification-delivery` (`60ada4f`), Docker running locally.

### Automated (verified on final code)
- [x] Verified all relative links & diagram embeds in `README.md` resolve and 0 occurrences of 'exactly once' (PASS)
- [x] Independent review verified every cURL path, status code, header, and DTO against `TokenController` & `ImportsController` (PASS)

### Manual QA
- [ ] Follow Path A instructions in `README.md` on a fresh clone → Expected: stack starts cleanly and `./scripts/demo.sh` exits `0`

### Regression Areas
- [ ] Full monorepo test suite (`pnpm test --runInBand`) remains green (29/29 suites, 82/82 tests)

<!-- section:comment -->
✅ Done: [P4-04] README: principles, structure, run steps, full cURL, idempotency, assumptions, benchmark

What I did
• Authored `README.md` covering architecture & engineering patterns (hexagonal, outbox/inbox, CAS, lease/fencing, strategy parsers), folder layout & library versions, ordered local run instructions (Path A one-command Docker Compose & Path B host dev), full cURL API reference (all 9 flows with headers/payloads), 7-layer idempotency design ('at-least-once delivery with idempotent processing'), all §2 assumptions & known risks (XLSX numeric amounts & shared-strings memory), measured 1M-row benchmarks, diagram links, and test commands.

Verification
• Automated: build, typecheck, lint, Prettier, Testcontainers priority suite 1–5, live Compose demo.sh, 1M-row CSV & XLSX benchmarks, and full 29-suite / 82-test regression suite pass with 0 new failures
• Review: independent code & security review approved (0 critical/high issues; 4 minor non-blocking notes recorded)

Delivery
• Branches: main, develop, feat/p4-verification-delivery · Commit: 60ada4f
• Repository: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-

Notes / follow-ups
• None.

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
