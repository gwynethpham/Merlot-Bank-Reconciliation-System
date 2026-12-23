# AGENTS.md

This file gives guidance to any AI coding agent (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot and others) working in this repository.

**This is the single source of agent rules.** `CLAUDE.md` and `GEMINI.md` only import this file with `@AGENTS.md`. Edit the rules here and nowhere else, and keep them tool-neutral. Put a tool-specific note in that tool's entry file, below its import line.

## Source of truth

`docs/instruction.md` is the architecture and delivery spec: decisions, data model, API contract, idempotency rules, test plan and the 23–24/12/2026 delivery plan. Read the relevant section before you implement a feature, and cite sections by number (§5.1, §6.1, and so on), as the code comments already do. Per-feature specs, plans and review reports live in `history/<date>-<feature>/` (for example `history/20261222-p1-foundation/spec.md`).

## Commands

pnpm workspace monorepo. Requires Node >= 24, ESM only (`"type": "module"`).

```bash
pnpm build                 # pnpm -r build (tsc per package; libs emit dist/ that apps import)
pnpm typecheck             # all packages + scripts/ + tsconfig.test.json
pnpm lint                  # eslint . (flat config, eslint.config.mjs)
pnpm format:check          # prettier

pnpm test                  # all Jest tests (unit + integration)
pnpm test:unit             # excludes *.integration.spec.ts
pnpm test:integration      # only *.integration.spec.ts, --runInBand; needs backing services up

# single file / single test (NODE_OPTIONS is required for ESM Jest)
NODE_OPTIONS=--experimental-vm-modules pnpm jest libs/contracts/src/__tests__/ids.spec.ts
NODE_OPTIONS=--experimental-vm-modules pnpm jest -t "test name substring"

make compose-up            # postgres + rabbitmq + seaweedfs (healthy), then the one-shot migrate container
make compose-down          # docker compose down -v (drops volumes)
pnpm migrate               # tsx scripts/migrate.ts against the .env database
pnpm start:dev             # tsx watch on all three apps
```

Copy `.env.example` to `.env` first. `docker-compose.yml`, `scripts/migrate.ts` and the integration tests all read `.env`, and compose refuses to start without the `*_PASSWORD` variables.

## Architecture

There are three NestJS 12 services, and each owns exactly one Postgres schema. **A service never reads or writes another service's schema.** `scripts/migrate.ts` enforces this with one DB role per schema (`identity_svc`, `import_svc`, `ledger_svc`) and cross-revokes between them.

| App                       | Schema     | Role                                                                                                                                                                                                                 |
| ------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/identity-service`   | `identity` | OAuth2 client credentials → RS256 JWT, JWKS                                                                                                                                                                          |
| `apps/import-service`     | `import`   | Public `/v1` API, streaming upload to S3 with SHA-256, job state machine, outbox relay, inbox event consumer, reaper, error-report proxy                                                                             |
| `apps/processing-service` | `ledger`   | Consumes the command, stream-parses CSV/XLSX, validates rows, writes batches of 10k with `COPY` under lease and fencing, keeps the checkpoint, publishes events via its own outbox, serves errors over internal HTTP |

Flow: upload → `import.jobs` and an outbox row in one transaction → relay publishes `import.process.requested` → Processing worker → result events → Import updates the job. Import calls Processing synchronously only through `GET /internal/jobs/{id}/errors`, protected by `X-Internal-Token` and streamed end to end.

Each app uses a hexagonal layout: `src/{domain,application,infrastructure,interface}`. `domain/` must not import any framework. Broker access goes behind a `MessageBus` port, and the CSV/XLSX parsers are strategies.

### Shared libs (imported as `@bankrec/*`)

- **`libs/contracts`**: the single source for the wire format. It holds the Zod message envelope (`envelope.ts`), the RabbitMQ topology constants (`topology.ts`: exchanges, quorum queues, DLQ, routing keys, `DELIVERY_LIMIT = 3`), the event payload schemas, the API DTOs, and the deterministic UUIDv5 id helpers (`ids.ts`). Never hard-code queue names, routing keys or message ids anywhere else.
- **`libs/common`**:
  - `EnvConfigModule.forRoot(schema)`: Zod env validation. Each app extends `BaseServiceEnvSchema`.
  - `LoggingModule`: Pino JSON logs, `correlationId` carried in AsyncLocalStorage, redaction of secrets and row content.
  - `HealthModule`: `/health/live` and `/health/ready`, with pluggable indicators.
  - `ProblemDetailsExceptionFilter`: RFC 9457 `application/problem+json` errors.
  - The auth guard is planned to live here too.

  Every `app.module.ts` wires these the same way.

Module resolution: Jest maps `@bankrec/*` to `libs/*/src` (see `jest.config.ts`), but at runtime and in `tsc` the apps resolve the libs' built `dist/`. After you change a lib, run `pnpm build` before running or typechecking an app. Relative imports use the `.js` extension (NodeNext).

### Migrations

Migrations are plain SQL in `apps/<service>/migrations/NNN_*.sql`. `scripts/migrate.ts` applies them in service order (identity, import, ledger) under an advisory lock. Each file is recorded as `<schema>:<file>` in `public.schema_migrations`, so it runs once. After that the script re-applies the role grants. Add new numbered files and never edit one that has been applied.

### Idempotency invariants (§5, do not weaken)

Delivery is at-least-once with idempotent processing. Never describe it as "exactly once". Each layer has its own key:

- **HTTP:** `UNIQUE (uploaded_by, idempotency_key)`.
- **File:** checksum check under `pg_advisory_xact_lock`, which leads to `AWAITING_CONFIRMATION` for a duplicate.
- **Outbox:** primary key on a deterministic `messageId = uuidv5(jobId:type:attempt)`.
- **Import inbox:** `message_id` primary key, so a redelivered event is skipped.
- **Events:** applied only when `seq > last_event_seq`.
- **Processing command consumer:** `processing_jobs` lease, plus a **fencing update first** in every batch transaction, before `COPY`.
- **Rows:** positional `UNIQUE (job_id, sheet_no, row_no)`. The checkpoint is the pair `(last_sheet_no, last_row_no)`.

Every job-state transition is a compare-and-set `UPDATE ... WHERE status = :expected`. On `SIGTERM`, never `nack`: release the lease and write a deterministic resume command to the outbox, then ack.

### Row validation (§6.1)

- Amounts are VND with `.` as the thousands separator.
- An unsigned amount takes its sign from `type`.
- Dates are `dd/MM/yyyy HH:mm:ss` in Vietnam time (`+07:00`). XLSX native dates count as Vietnam wall-clock time.
- A row collects all of its errors, not just the first.
- A missing header fails the whole file.

## Conventions enforced by lint/TS

- TS is `strict` with `noUncheckedIndexedAccess`.
- ESLint rejects `any`.
- Type-only imports must use `import { type X }` (inline style).
- An unused variable or argument needs a `_` prefix.
- Integration tests are named `*.integration.spec.ts` and run against the live compose stack on `127.0.0.1`. Unit specs sit in `src/**/__tests__/`, and phase-level tests in `tests/<phase>/`.
