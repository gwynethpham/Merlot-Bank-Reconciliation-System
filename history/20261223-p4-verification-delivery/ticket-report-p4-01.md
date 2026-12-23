<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Prove the five priority idempotency and crash-recovery guarantees against isolated real PostgreSQL 18, RabbitMQ 4.2, and SeaweedFS containers.

**Solution Overview**
Added `testcontainers` devDependency and built a self-contained Testcontainers fixture (`tests/p4-verification/testcontainers-env.ts`) that starts ephemeral `postgres:18`, `rabbitmq:4.2-management`, and `chrislusf/seaweedfs:latest` containers, runs real SQL migrations (`scripts/migrate.ts`), boots Identity & Import NestJS apps + Processing workers, and verifies priority scenarios 1–5.

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Test Harness | `tests/p4-verification/testcontainers-env.ts` | Ephemeral Postgres/RabbitMQ/SeaweedFS containers + real migrations + NestJS app boot |
| Integration Suite | `tests/p4-verification/priority-subset.testcontainers.integration.spec.ts` | Priority tests 1–5 (duplicate command, crash resume across sheet boundary, zombie fencing, Idempotency-Key replay, duplicate confirm) |
| Scripts | `package.json`, `Makefile` | Added `pnpm test:testcontainers` / `make test-testcontainers` |

**Contracts**
- **API**: No change.
- **Data / DB**: Runs existing `identity`, `import`, and `ledger` migrations unmodified.
- **Config / Env**: Ephemeral random per-run container credentials.
- **Dependencies**: Added `testcontainers` (`12.2.3`) as devDependency.

**Acceptance Criteria → Implementation**
- **AC-1 (#1)**: Duplicate `import.process.requested` delivered twice over Testcontainers RabbitMQ writes rows once (`priority-subset.testcontainers.integration.spec.ts`).
- **AC-2 (#2)**: Mid-file crash after checkpoint `(2, 2)` on a 2-sheet XLSX resumes cleanly with 10/10 exact positional rows (`1:2..1:6`, `2:2..2:6`).
- **AC-3 (#3)**: Zombie worker batch is rejected with `LeaseLostError` before `COPY` writes any rows (`0` written).
- **AC-4 (#4)**: Same `Idempotency-Key` + identical CSV replays `200` with `Idempotent-Replayed: true` and original `jobId`.
- **AC-5 (#5)**: Duplicate CSV returns `201 AWAITING_CONFIRMATION` with `duplicateOf`; `POST /confirm` completes a brand-new import.

**Deployment Notes**
Copy `.env.example` to `.env` and run `docker compose up --build -d --wait && ./scripts/demo.sh`.

**Risks, Limitations & Follow-ups**
None (requires local Docker daemon).

**Out of Scope**
T2/T3 Terraform infrastructure modules, GitHub Actions CI workflows, and Prometheus metrics (scheduled for the 25–27/12 buffer).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `main` / `develop` / `feat/p4-verification-delivery` (`c1eb702`), Docker running locally.

### Automated (verified on final code)
- [x] AC-1..AC-5 Priority Testcontainers suite (4/4 tests covering scenarios 1–5) — `tests/p4-verification/priority-subset.testcontainers.integration.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 29-suite / 82-test regression suite — 0 new failures

### Manual QA
- [ ] Run `pnpm test:testcontainers` on a clean workstation with Docker running → Expected: containers spin up, all tests pass, and containers clean up cleanly

### Regression Areas
- [ ] Full monorepo test suite (`pnpm test --runInBand`) remains green (29/29 suites, 82/82 tests)

<!-- section:comment -->
✅ Done: [P4-01] Integration tests (Testcontainers): priority subset 1–5

What I did
• Added `testcontainers` devDependency and built a self-contained Testcontainers fixture (`tests/p4-verification/testcontainers-env.ts`) that starts ephemeral `postgres:18`, `rabbitmq:4.2-management`, and `chrislusf/seaweedfs:latest` containers, runs real SQL migrations (`scripts/migrate.ts`), boots Identity & Import NestJS apps + Processing workers, and verifies priority scenarios 1–5.

Verification
• Automated: build, typecheck, lint, Prettier, Testcontainers priority suite 1–5, live Compose demo.sh, 1M-row CSV & XLSX benchmarks, and full 29-suite / 82-test regression suite pass with 0 new failures
• Review: independent code & security review approved (0 critical/high issues; 4 minor non-blocking notes recorded)

Delivery
• Branches: main, develop, feat/p4-verification-delivery · Commit: c1eb702
• Repository: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-

Notes / follow-ups
• None (requires local Docker daemon).

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
