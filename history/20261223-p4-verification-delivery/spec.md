---
feature: "p4-verification-delivery"
status: "approved"
source_type: "clickup"
source_id: "1100320000234980"
source_url: "https://app.clickup.com/1100320000031059/v/l/li/1100320000234980"
base_commit: "568b11d81fe096bedc99563af775ba9d12f061a3"
security_signals: ["public-repo-secret-scan", "demo-script-credentials"]
---

# Specification: Phase 4 — Verification & Delivery (`P4-01`..`P4-06`)

## 1. Goal & Context

Complete all remaining **T1 Must** verification, benchmarking, documentation, diagramming, and delivery checklist items from `docs/instruction.md` (§1, §2, §3, §5, §10, §12, §13) and ClickUp list `1100320000234980` (`P4-01`..`P4-06`):

1. **`P4-01` (`z8qgvcru1u`)**: Self-contained Testcontainers integration suite proving priority invariants 1–5 against ephemeral PostgreSQL 18, RabbitMQ 4.2, and SeaweedFS containers.
2. **`P4-02` (`z8qgvcru21`)**: Executable `scripts/demo.sh` + committed fixture sample CSV demonstrating the complete end-to-end cURL flow against `docker compose up --build -d --wait`.
3. **`P4-03` (`z8qgvcru22`)**: Streaming `scripts/generate-sample.ts` CLI + real 1,000,000-row CSV and 1,000,000-row XLSX benchmarks against the local Docker Compose stack, recording only measured numbers.
4. **`P4-04` (`z8qgvcru23`)**: Comprehensive `README.md` covering architecture principles/patterns, folder structure & libraries, Path A/Path B run steps, full cURL commands, idempotency design ("at-least-once delivery with idempotent processing"), all §2 assumptions & known risks, and measured benchmark results.
5. **`P4-05` (`z8qgvcru25`)**: Mermaid solution diagrams + exported PNGs in `docs/diagrams/` (component architecture, import sequence, local, dev VPS, staging/production AWS including T3 `aws_queue_metrics`, WAF, and alarms).
6. **`P4-06` (`z8qgvcru26`)**: Final secret & hygiene audit across git history and tree, fresh-clone verification, and publishing branches cleanly to GitHub.

## 2. Acceptance Criteria

- **AC-1 (`P4-01` #1)**: Given ephemeral Testcontainers instances (PostgreSQL 18, RabbitMQ 4.2, SeaweedFS) initialized with real SQL migrations, when the same `import.process.requested` command is delivered twice to `ProcessImportUseCase` / `ProcessCommandConsumer`, then valid and invalid rows are written exactly once with no duplicates.
- **AC-2 (`P4-01` #2)**: Given a multi-sheet XLSX file processed in small batches inside Testcontainers, when Worker 1 stops mid-file after committing a checkpoint on Sheet 2 and Worker 2 resumes from `(last_sheet_no, last_row_no)`, then all remaining rows across the sheet boundary complete with 0 gaps and 0 duplicates.
- **AC-3 (`P4-01` #3)**: Given a job leased by Worker 1 whose lease is subsequently taken over by Worker 2 in Testcontainers, when zombie Worker 1 attempts to commit a batch via `BatchWriter`, then the fencing `UPDATE` rejects the batch with `LeaseLostError` before `COPY` writes any rows.
- **AC-4 (`P4-01` #4)**: Given the Identity + Import HTTP pipeline backed by Testcontainers, when `POST /v1/imports` is sent twice with the same `Idempotency-Key` and identical file, then the second request returns `200` with the original `jobId` and header `Idempotent-Replayed: true`.
- **AC-5 (`P4-01` #5)**: Given an already-imported file in Testcontainers, when the same file is uploaded again without reusing the `Idempotency-Key`, then `POST /v1/imports` returns `201` with `status: AWAITING_CONFIRMATION` and `duplicateOf`; calling `POST /v1/imports/{id}/confirm` transitions the job to `QUEUED` and completes a brand-new import.
- **AC-6 (`P4-02`)**: Given a fresh `docker compose up --build -d --wait` stack, when `./scripts/demo.sh` runs (`set -euo pipefail`), then it prints each request/response and exits `0` after exercising: health check → `/oauth/token` → upload with `Idempotency-Key` (`202`) → idempotent replay (`200`, `Idempotent-Replayed: true`) → poll until `COMPLETED_WITH_ERRORS` → paged errors JSON → streamed formula-guarded errors CSV → duplicate upload (`201 AWAITING_CONFIRMATION`) → confirm (`202`) + poll → duplicate upload + cancel (`200 CANCELLED`).
- **AC-7 (`P4-03`)**: Given `scripts/generate-sample.ts --rows <N> --format csv|xlsx --error-rate <p> --out <path>`, when invoked for CSV and XLSX (including 1,000,000 rows), then it streams valid and intentionally invalid rows matching §6.1 without loading all rows into memory and exits `0`.
- **AC-8 (`P4-03`)**: Given the live Docker Compose stack, when the generated 1,000,000-row CSV and 1,000,000-row XLSX files are imported end to end via HTTP, then wall time, job duration, rows/s, peak `processing-service` / `import-service` RSS (`docker stats`), and machine specs are measured and recorded verbatim in `README.md`.
- **AC-9 (`P4-04`)**: Given `README.md`, when inspected against `docs/instruction.md` §2, §5.1 rule 7, §10.3, and §13, then it contains all required sections, full cURL commands (token, upload, upload with `Idempotency-Key`, duplicate warning & confirm, cancel, status, errors JSON, errors CSV, retry), explicit "at-least-once delivery with idempotent processing" wording (never "exactly once"), all §2 assumptions, known risks (XLSX numeric amounts), measured benchmarks, and diagram links.
- **AC-10 (`P4-05`)**: Given `docs/diagrams/`, when checked for deliverables, then it contains valid Mermaid `.md` files AND rendered `.png` files for `component-architecture`, `import-sequence`, `env-local`, `env-dev`, and `env-staging-production` (showing T3 `aws_queue_metrics`, WAF, and CloudWatch alarms).
- **AC-11 (`P4-06`)**: Given the final committed git tree and full git history, when scanned for secrets/credentials/state files/tfvars and tested via fresh clone (`git clone` + `pnpm build` / `docker compose config`), then 0 secrets/forbidden files exist, `feat/p4-verification-delivery` and `develop` are cleanly pushed to `origin`, and the repo is ready to submit.

## 3. Contracts & File Scope

- **API / DB / Messaging**: No breaking changes.
- **New devDependency**: `testcontainers` (root `package.json`, explicitly mandated by `docs/instruction.md` §8 & §12 and `P4-01`).
- **New / Updated Files**:
  - `package.json`, `pnpm-lock.yaml`, `Makefile` (add `test:testcontainers`, `demo`, `generate-sample` scripts)
  - `tests/p4-verification/testcontainers-env.ts`
  - `tests/p4-verification/priority-subset.testcontainers.integration.spec.ts`
  - `scripts/fixtures/demo-transactions.csv`
  - `scripts/demo.sh`
  - `scripts/generate-sample.ts`
  - `scripts/__tests__/generate-sample.spec.ts`
  - `docs/diagrams/{component-architecture,import-sequence,env-local,env-dev,env-staging-production}.{md,png}`
  - `README.md`

## 4. Assumptions

| ID | Assumption | Impact | Decided By |
| -- | ---------- | ------ | ---------- |
| A-1 | Install `testcontainers` (root devDependency) and use `GenericContainer` with already-cached `postgres:18`, `rabbitmq:4.2-management`, and `chrislusf/seaweedfs:latest` images for `P4-01`. | low | auto |
| A-2 | Keep the small committed demo CSV at `scripts/fixtures/demo-transactions.csv` because `.gitignore` explicitly ignores `samples/` and `scripts/samples/` for large 1M-row generated files. | low | auto |
| A-3 | For 1M-row XLSX generation in `generate-sample.ts`, split into 2 sheets of 500,000 rows by default when `rows > 500_000` (proving multi-sheet handling under Excel's 1,048,576 row/sheet limit) and support `--shared-strings` so shared-strings memory trade-offs can be measured accurately. | low | auto |
| A-4 | Export diagram PNGs via `@mermaid-js/mermaid-cli` (`npx -y @mermaid-js/mermaid-cli`) or headless browser rendering so every `.md` diagram in `docs/diagrams/` has a crisp companion `.png`. | low | auto |
| A-5 | For `P4-06`, push `feat/p4-verification-delivery` and fast-forward `develop` (current `origin/HEAD`) + push `main` if absent so the public GitHub repo is immediately runnable on its default branch; sending the invitation reply email remains a manual user step. | low | auto |

## 5. Out of Scope

- T2/T3 Terraform modules (`infra/terraform/`), GitHub Actions CI workflows, Prometheus metrics (deferred to 25–27/12 buffer per `docs/instruction.md` §1 & §13).
- Actually sending external emails on the user's behalf.

## 6. Spec Lint (L1–L10)

- L1–L10: **PASS** (11 testable ACs, 0 high-impact assumptions, clear file scopes, explicit verification matrix).
