# Execution Plan: Phase 4 — Verification & Delivery (`P4-01`..`P4-06`)

## Waves & Tasks

| Wave | Task | ClickUp | ACs | File Scope | Verification |
| ---- | ---- | ------- | --- | ---------- | ------------ |
| 1 | T1: Testcontainers Priority Subset 1–5 | `P4-01` (`z8qgvcru1u`) | AC-1..AC-5 | `package.json`, `pnpm-lock.yaml`, `tests/p4-verification/{testcontainers-env.ts,priority-subset.testcontainers.integration.spec.ts}` | `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p4-verification/priority-subset.testcontainers.integration.spec.ts --runInBand` |
| 2 | T2: Demo Script & Fixture | `P4-02` (`z8qgvcru21`) | AC-6 | `scripts/fixtures/demo-transactions.csv`, `scripts/demo.sh`, `Makefile` | Fresh `docker compose up --build -d --wait && ./scripts/demo.sh` |
| 2 | T3: Sample Generator & 1M Benchmark | `P4-03` (`z8qgvcru22`) | AC-7, AC-8 | `scripts/generate-sample.ts`, `scripts/__tests__/generate-sample.spec.ts`, `package.json` | Unit test + live 1M CSV & 1M XLSX benchmark against Docker Compose stack |
| 3 | T4: Mermaid Diagrams + PNG Exports | `P4-05` (`z8qgvcru25`) | AC-10 | `docs/diagrams/{component-architecture,import-sequence,env-local,env-dev,env-staging-production}.{md,png}` | Verify valid Mermaid syntax + non-empty PNG files (`file docs/diagrams/*.png`) |
| 3 | T5: Full README | `P4-04` (`z8qgvcru23`) | AC-9 | `README.md` | Checklist audit against `docs/instruction.md` §2, §5.1 rule 7, §10.3, §13 + real benchmark numbers |
| 4 | T6: Repo Hygiene, Secret Scan & Fresh-Clone Check | `P4-06` (`z8qgvcru26`) | AC-11 | git tree, remote branches | Full history secret scan, `pnpm build/typecheck/lint/test`, fresh clone verification |

## Traceability
All 11 ACs (`AC-1`..`AC-11`) map 1:1 to Tasks `T1`..`T6`. Readiness Lint: **PASS**.
