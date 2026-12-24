# Bank Reconciliation System

High-volume bank transaction ingestion platform built for Bank ABC's back office. Supports authenticated streaming ingestion of **1,000,000+ row CSV and multi-sheet Excel (`.xlsx`)** files across three decoupled NestJS microservices with **at-least-once delivery and idempotent processing**.

> Architecture & delivery specification: [`docs/instruction.md`](docs/instruction.md)

![Component Architecture](docs/diagrams/component-architecture.png)

---

## Table of Contents

1. [Architecture & Engineering Principles](#1-architecture--engineering-principles)
2. [Repository Structure & Key Libraries](#2-repository-structure--key-libraries)
3. [Running Locally](#3-running-locally)
4. [Full cURL API Reference](#4-full-curl-api-reference)
5. [Idempotency & Fault-Tolerance Design](#5-idempotency--fault-tolerance-design)
6. [Row Validation Rules](#6-row-validation-rules)
7. [Assumptions & Known Risks](#7-assumptions--known-risks)
8. [1,000,000-Row Benchmark Results](#8-1000000-row-benchmark-results)
9. [Solution Diagrams](#9-solution-diagrams)
10. [Testing](#10-testing)
11. [Operations, Terraform & T3 Architecture Notes](#11-operations-terraform--t3-architecture-notes)

---

## 1. Architecture & Engineering Principles

The system separates responsibilities across three NestJS 12 services communicating via two deliberate inter-service styles: **asynchronous RabbitMQ 4.2 quorum queues** for long-running imports and **synchronous internal HTTP streaming** (`X-Internal-Token` + `pg-cursor`) for downloading error reports that may contain 1M+ rows.

| Service              | Port                  | Owns Schema / DB Role       | Responsibility                                                                                                                                                                                                   |
| -------------------- | --------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity-service`   | `127.0.0.1:3001`      | `identity` / `identity_svc` | OAuth2 `client_credentials` grant, RS256 JWT issuance, JWKS endpoint, demo client seeding                                                                                                                        |
| `import-service`     | `127.0.0.1:3002`      | `import` / `import_svc`     | Public `/v1` API, `busboy` streaming upload to S3 with SHA-256, job state machine, outbox relay, inbox event consumer, reaper, error report proxy                                                                |
| `processing-service` | Internal `:3003` only | `ledger` / `ledger_svc`     | Consumes import commands (`prefetch=1`), stream-parses CSV/XLSX, validates rows, commits 10k-row `COPY` batches under lease & fencing, checkpoints, publishes events via outbox, serves internal streamed errors |

### Principles & Patterns Applied

- **Hexagonal Architecture (Ports & Adapters)**: Each service is structured into `domain/` (pure TypeScript, zero framework imports), `application/` (use cases and ports), `infrastructure/` (PostgreSQL, RabbitMQ, S3, CSV/XLSX parsers), and `interface/` (HTTP controllers, queue consumers, scheduled jobs).
- **Strict Database-per-Service Schema Isolation**: `scripts/migrate.ts` provisions one least-privilege PostgreSQL role per schema (`identity_svc`, `import_svc`, `ledger_svc`) and cross-revokes access between schemas. No service reads or writes another service's tables.
- **Transactional Outbox (`FOR UPDATE SKIP LOCKED`) & Inbox**: Commands (`import.outbox`) and events (`ledger.outbox`) are written in the same database transaction as state updates, then published with RabbitMQ publisher confirms. Event consumers deduplicate via `import.inbox(message_id)` in the same transaction as the state update.
- **Compare-and-Set (CAS) Job State Machine**: Every transition enforces `UPDATE ... SET status = :new WHERE id = :id AND status = :expected`, ensuring idempotent `confirm`, `cancel`, and `retry` operations.
- **Lease & Fencing Token Pattern**: Batch commits execute a fencing `UPDATE` checking `(locked_by, last_sheet_no, last_row_no)` **before** streaming 10,000 rows via `COPY`, preventing zombie workers from writing duplicate or out-of-order data.
- **Strategy Pattern for Streaming Parsers**: `ParserRegistry` dispatches between `CsvFileParser` (`csv-parse`) and `XlsxFileParser` (`exceljs` streaming reader) using magic-byte detection rather than file extensions, with streaming zip-bomb protection.
- **Streaming End-to-End (Zero Full-File Buffering)**: Uploads stream `busboy → SHA-256 → S3`, processing streams `S3 → parser → 10k COPY`, and error CSV exports stream `pg-cursor → Processing NDJSON → Import CSV transform → HTTP response`.
- **RFC 9457 Problem Details & Safe Logging**: All error responses emit `application/problem+json`. Structured Pino JSON logs carry `correlationId` (`jobId`) and redact secrets, tokens, and raw row content.

---

## 2. Repository Structure & Key Libraries

```text
.
├── apps/
│   ├── identity-service/      # OAuth2 client credentials, RS256 JWT, JWKS, migrations, Dockerfile
│   ├── import-service/        # Public /v1 API, streaming upload, outbox/inbox, reaper, error proxy, Dockerfile
│   └── processing-service/    # Worker, CSV/XLSX parsers, domain validator, COPY writer, DLQ, internal HTTP, Dockerfile
├── libs/
│   ├── contracts/             # Zod message envelopes, RabbitMQ topology constants, event/DTO schemas, UUIDv5 helpers
│   └── common/                # EnvConfigModule (Zod), Pino LoggingModule, HealthModule, JwtAuthGuard, AmqpMessageBusAdapter, OutboxRelay
├── docker/
│   ├── migrate/               # One-shot migration container Dockerfile
│   ├── rabbitmq/              # RabbitMQ 4.2 consumer_timeout configuration
│   └── seaweedfs/             # SeaweedFS entrypoint with least-privilege S3 identities
├── docs/
│   ├── instruction.md         # Architecture & delivery specification
│   ├── diagrams/              # Mermaid sources (.md) and exported PNGs (.png)
│   └── *.md                   # Dev VPS deployment guide, presigned multipart upload design
├── infra/
│   ├── terraform/             # bootstrap, envs/{local,dev,staging,production}, reusable AWS/Docker modules
│   └── nginx/                 # Example reverse-proxy config for the dev VPS
├── history/                   # Per-feature specs, plans, build logs and review reports (YYYYMMDD-<phase>/)
├── .github/
│   ├── workflows/             # CI (build, lint, test), Terraform plan, dev VPS and AWS deploy pipelines
│   └── dependabot.yml         # Grouped dependency update policy
├── scripts/
│   ├── migrate.ts             # Advisory-locked SQL migration runner + schema/role isolation grants
│   ├── seed-identity.ts       # Standalone idempotent demo OAuth2 client seeder
│   ├── generate-sample.ts     # Streaming 1M+ row CSV/XLSX sample generator for benchmarks
│   ├── demo.sh                # Full end-to-end cURL demo script
│   └── fixtures/              # demo-transactions.csv for demo.sh, plus five ~1M-row CSV/XLSX benchmark files (clean, mixed errors, multi-sheet)
├── tests/                     # Phase-level tests (p1–p7): integration, Testcontainers and config suites
├── docker-compose.yml         # Full one-command local stack (backing services + migrate + 3 apps)
├── Makefile                   # Developer shortcuts
└── package.json               # pnpm monorepo workspace root
```

### Key Libraries

| Concern                    | Library / Version                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| Runtime & Language         | Node.js `>= 24` LTS (ESM), TypeScript `~5.9.3` (`strict`, `noUncheckedIndexedAccess`)                 |
| Framework                  | NestJS `12.7.6` (`@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`)                        |
| Database                   | PostgreSQL `18`, `pg` `8.23.1`, `pg-copy-streams`, `pg-cursor`                                        |
| Messaging                  | RabbitMQ `4.2-management` (quorum queues), `amqplib` `2.4.4`                                          |
| Object Storage             | SeaweedFS (`chrislusf/seaweedfs`), `@aws-sdk/client-s3` `3.1195.0`, `@aws-sdk/lib-storage` `3.1195.0` |
| Streaming Upload & Parsing | `busboy` `1.6.0`, `csv-parse`, `exceljs` `4.4.0`                                                      |
| Auth & Crypto              | `jose` `6.3.1` (RS256 + JWKS), `bcryptjs` `3.0.3`                                                     |
| Validation & Logging       | `zod` `4.6.7`, `pino`                                                                                 |
| Testing                    | Jest `30.5.2`, `ts-jest`, `supertest`, `testcontainers` `12.2.3`                                      |

---

## 3. Running Locally

### Path A — Reviewer One-Command Run (Only Docker Required)

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```
2. Build and start PostgreSQL 18, RabbitMQ 4.2, SeaweedFS, the one-shot `migrate` job, and all three NestJS services (waits until every `/health/ready` probe is green):
   ```bash
   docker compose up --build -d --wait
   ```
   > `identity-service` listens on `http://127.0.0.1:3001`, `import-service` on `http://127.0.0.1:3002`, and `processing-service` runs internal-only on the Docker network (`:3003`, no host port).
   > In non-production mode, `identity-service` automatically seeds the demo OAuth2 client (`demo-client` / `demo-secret-change-me`).
3. Run the end-to-end cURL demo (requires `curl` and `jq`):
   ```bash
   ./scripts/demo.sh
   ```
4. Tear down containers and volumes when finished:
   ```bash
   docker compose down -v
   ```

### Path B — Developer Host Mode (Hot Reload)

Prerequisites: Node.js `>= 24`, `pnpm`, Docker (for PostgreSQL, RabbitMQ, SeaweedFS).

1. Prepare environment and install workspace dependencies:
   ```bash
   cp .env.example .env
   pnpm install
   pnpm build
   ```
2. Start backing services and run schema migrations + demo client seed:
   ```bash
   docker compose up -d --wait postgres rabbitmq seaweedfs
   pnpm migrate
   pnpm seed
   ```
3. Start all three services on the host with watch reload:

   ```bash
   pnpm start:dev
   ```

   The host watch scripts load the root `.env` before config validation. Exported environment variables take precedence.

   Endpoints match Path A (`identity :3001`, `import :3002`, `processing :3003`, PostgreSQL `127.0.0.1:5432`, RabbitMQ `5672`/`15672`, SeaweedFS S3 `8333`).

---

## 4. Full cURL API Reference

All `/v1/*` endpoints require `Authorization: Bearer <access_token>`. Error responses use RFC 9457 `application/problem+json`.

The commands below form one copy-paste session. Run them in order in the same shell from the repository root; each step stores the ids the next step needs. They need `curl`, `jq` and `uuidgen`. `./scripts/demo.sh` runs steps 4.1–4.8 non-interactively.

### 4.0 Session Setup

```bash
IDENTITY_URL=http://127.0.0.1:3001
IMPORT_URL=http://127.0.0.1:3002

# The checksum duplicate check is global, so give this session its own copy of the
# sample file. Re-running the steps then always starts from a fresh import.
SAMPLE_CSV="$(mktemp -d)/demo-transactions.csv"
sed "2s/Payroll deposit batch A/Payroll deposit batch $(date +%s)/" \
  scripts/fixtures/demo-transactions.csv > "${SAMPLE_CSV}"
```

### 4.1 Issue Access Token (`POST /oauth/token`)

```bash
TOKEN=$(curl -fsS -X POST "${IDENTITY_URL}/oauth/token" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=client_credentials&client_id=demo-client&client_secret=demo-secret-change-me&scope=imports:write%20imports:read" \
  | jq -r '.access_token')
echo "${TOKEN}"
```

Response (`200 OK`): `{ "access_token": "<jwt>", "token_type": "Bearer", "expires_in": 900, "scope": "imports:write imports:read" }`. The token expires after 15 minutes; re-run this step to refresh `TOKEN`.

The same grant also accepts HTTP Basic client authentication:

```bash
curl -fsS -X POST "${IDENTITY_URL}/oauth/token" \
  -u "demo-client:demo-secret-change-me" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=client_credentials&scope=imports:write%20imports:read" | jq .
```

Fetch the public signing keys (JWKS) that the import-service uses to verify tokens:

```bash
curl -fsS "${IDENTITY_URL}/.well-known/jwks.json" | jq .
```

Requests without a valid token are rejected with `401 Unauthorized`:

```bash
curl -i -X POST "${IMPORT_URL}/v1/imports" \
  -F "file=@${SAMPLE_CSV};type=text/csv"
```

### 4.2 Upload a File with `Idempotency-Key` (`POST /v1/imports`)

```bash
IDEM_KEY=$(uuidgen | tr '[:upper:]' '[:lower:]')

curl -sS -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Idempotency-Key: ${IDEM_KEY}" \
  -F "file=@${SAMPLE_CSV};type=text/csv" \
  -D /dev/stderr | tee /tmp/bankrec-upload.json | jq .

JOB_ID=$(jq -r '.jobId' /tmp/bankrec-upload.json)
echo "JOB_ID=${JOB_ID}"
```

Response (`202 Accepted`):

```json
{
  "jobId": "ad81cdfe-7a80-4ada-8f98-ac2ff7a87724",
  "fileName": "demo-transactions.csv",
  "fileSize": 632,
  "checksum": "6ffda98923427948040998ae7521d92aae1f22a70c85e8f3f02c63ce30d234a9",
  "status": "QUEUED",
  "duplicateOf": null,
  "uploadedBy": "demo-client",
  "attempt": 1,
  "validRows": 0,
  "invalidRows": 0,
  "failureReason": null,
  "createdAt": "2026-12-23T00:56:17.755Z",
  "updatedAt": "2026-12-23T00:56:17.797Z",
  "completedAt": null
}
```

`Idempotency-Key` is optional. Without it the request is the same apart from the header.

### 4.3 Safe Retry with the Same `Idempotency-Key` (`POST /v1/imports`)

```bash
curl -i -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Idempotency-Key: ${IDEM_KEY}" \
  -F "file=@${SAMPLE_CSV};type=text/csv"
```

Returns `200 OK` with header `Idempotent-Replayed: true` and the same `jobId` as step 4.2; no new job is created. Reusing the same `Idempotency-Key` with a **different** file returns `422 Unprocessable Entity`; calling while the original upload is still streaming returns `409 Conflict`.

### 4.4 Poll Job Status & Counters (`GET /v1/imports/{id}`)

```bash
curl -sS "${IMPORT_URL}/v1/imports/${JOB_ID}" \
  -H "Authorization: Bearer ${TOKEN}" | jq .
```

Repeat until `status` is `COMPLETED`, `COMPLETED_WITH_ERRORS` or `FAILED`. The sample file finishes within seconds as `COMPLETED_WITH_ERRORS` with `"validRows": 7, "invalidRows": 3`.

### 4.5 Fetch Paged JSON Error Rows (`GET /v1/imports/{id}/errors`)

```bash
curl -sS "${IMPORT_URL}/v1/imports/${JOB_ID}/errors?limit=2" \
  -H "Authorization: Bearer ${TOKEN}" | tee /tmp/bankrec-errors.json | jq .

# Next page, using the nextCursor returned above (null on the last page):
NEXT_CURSOR=$(jq -r '.nextCursor' /tmp/bankrec-errors.json)
curl -sS -G "${IMPORT_URL}/v1/imports/${JOB_ID}/errors" \
  --data-urlencode "limit=2" \
  --data-urlencode "cursor=${NEXT_CURSOR}" \
  -H "Authorization: Bearer ${TOKEN}" | jq .
```

The response is `{ "jobId", "fileName", "items": [...], "limit", "nextCursor" }`.

### 4.6 Download Streamed CSV Error Report (`GET /v1/imports/{id}/errors?format=csv`)

```bash
curl -fsS "${IMPORT_URL}/v1/imports/${JOB_ID}/errors?format=csv" \
  -H "Authorization: Bearer ${TOKEN}" \
  -o "errors-${JOB_ID}.csv"
cat "errors-${JOB_ID}.csv"
```

The CSV columns are `date,content,amount,type,error_codes,error_message`. It guards
spreadsheet-sensitive prefixes in `date`, `content`, `type` and non-literal `amount` text.
A VND amount literal keeps its original sign and grouping.

### 4.7 Duplicate Warning & Confirm (`201` → `POST /v1/imports/{id}/confirm`)

Uploading the same file again without the earlier `Idempotency-Key` returns `201 Created`:

```bash
DUP_JOB_ID=$(curl -sS -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${SAMPLE_CSV};type=text/csv" \
  | tee /dev/stderr | jq -r '.jobId')
echo "DUP_JOB_ID=${DUP_JOB_ID}"
```

```json
{
  "jobId": "9b9695b4-a155-4782-ac43-912144ff1b66",
  "status": "AWAITING_CONFIRMATION",
  "message": "This file has already been imported",
  "duplicateOf": {
    "jobId": "ad81cdfe-7a80-4ada-8f98-ac2ff7a87724",
    "fileName": "demo-transactions.csv",
    "validRows": 7
  }
}
```

Checksum matching is global, so a warning may include the summary of a file uploaded
by another OAuth client. Status and error reports are scoped to each job's uploader.
Use the warning's top-level `jobId` to query or confirm your upload. Looking up an
earlier job uploaded by another client returns `404`.

Confirm to run it as a brand-new import (`202 Accepted`; idempotent if repeated):

```bash
curl -i -X POST "${IMPORT_URL}/v1/imports/${DUP_JOB_ID}/confirm" \
  -H "Authorization: Bearer ${TOKEN}"
```

### 4.8 Cancel an Awaiting Duplicate (`POST /v1/imports/{id}/cancel`)

Upload the same file once more to get a new `AWAITING_CONFIRMATION` job, then cancel it:

```bash
CANCEL_JOB_ID=$(curl -sS -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${SAMPLE_CSV};type=text/csv" | jq -r '.jobId')

curl -i -X POST "${IMPORT_URL}/v1/imports/${CANCEL_JOB_ID}/cancel" \
  -H "Authorization: Bearer ${TOKEN}"
```

Returns `200 OK` with `"status": "CANCELLED"` (idempotent if repeated; returns `409 Conflict` if already queued/processing/terminal).

### 4.9 Retry a Failed Job (`POST /v1/imports/{id}/retry`)

A file without the required header fails as a whole, which gives a `FAILED` job to retry:

```bash
BAD_CSV="$(mktemp -d)/bad-header.csv"
printf 'when,what,how_much,kind\n21/03/2020 10:20:11,Header test %s,+100.000,Deposit\n' "$(date +%s)" > "${BAD_CSV}"

FAILED_JOB_ID=$(curl -sS -X POST "${IMPORT_URL}/v1/imports" \
  -H "Authorization: Bearer ${TOKEN}" \
  -F "file=@${BAD_CSV};type=text/csv" | jq -r '.jobId')
sleep 3
curl -sS "${IMPORT_URL}/v1/imports/${FAILED_JOB_ID}" \
  -H "Authorization: Bearer ${TOKEN}" | jq '{status, failureReason, attempt}'
# -> { "status": "FAILED", "failureReason": "INVALID_HEADER", "attempt": 1 }

curl -i -X POST "${IMPORT_URL}/v1/imports/${FAILED_JOB_ID}/retry" \
  -H "Authorization: Bearer ${TOKEN}"
```

Returns `202 Accepted`. Retry transitions `FAILED → QUEUED`, increments `attempt`, emits a new deterministic `uuidv5` command into `import.outbox`, and resumes processing from the last committed `(last_sheet_no, last_row_no)` checkpoint. This example fails again with `INVALID_HEADER` because the file itself is invalid; retry is meant for transient failures such as `DELIVERY_LIMIT_EXCEEDED`.

---

## 5. Idempotency & Fault-Tolerance Design

RabbitMQ provides **at-least-once delivery**, clients retry network timeouts, and workers can crash mid-file. This system implements **at-least-once delivery with idempotent processing** across seven independent layers:

| Layer                          | Key                          | Enforcement Mechanism                                                                     | On Duplicate / Redelivery                                                                                                 |
| ------------------------------ | ---------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1. HTTP Request                | `Idempotency-Key`            | `UNIQUE (uploaded_by, idempotency_key)` on `import.jobs` (24h TTL via reaper)             | Replays original job (`200`, `Idempotent-Replayed: true`); `422` on checksum mismatch; `409` if still `UPLOADING`         |
| 2. File Checksum               | SHA-256 `checksum`           | Check + update under `pg_advisory_xact_lock(hashtext(checksum))`                          | Job becomes `AWAITING_CONFIRMATION` (`201`) with `duplicateOf`; `FAILED` jobs with committed rows still count as imported |
| 3. Outbox → Broker             | Deterministic `messageId`    | `PRIMARY KEY` on `import.outbox` / `ledger.outbox`; `uuidv5(jobId:type:attempt)`          | Relay may republish after crash; downstream consumers deduplicate safely                                                  |
| 4. Import Event Consumer       | `messageId` + `seq`          | `import.inbox(message_id PK)` in same tx + `WHERE seq > last_event_seq`                   | Duplicate event skipped (`ON CONFLICT DO NOTHING`); stale/reordered event ignored                                         |
| 5. Processing Command Consumer | `job_id` + lease             | `ledger.processing_jobs` PK + 2-minute lease (`locked_by`, `lease_until`)                 | Terminal job re-emits terminal event & acks; live lease holder causes redelivery to ack & drop                            |
| 6. Batch & Row Writes          | `(job_id, sheet_no, row_no)` | Fencing `UPDATE` first in batch tx + positional `UNIQUE` on `transactions` & `row_errors` | Zombie worker fails fencing update before `COPY` runs; identical row contents on different rows remain valid              |
| 7. Object Storage              | `imports/{jobId}/source`     | Deterministic S3 object key                                                               | Retried upload overwrites the same deterministic object                                                                   |

### Graceful Shutdown & Stuck-Job Prevention

- **Graceful `SIGTERM` (No `nack` on deploy/scale-in)**: Workers finish or roll back their current batch, atomically release the lease (`locked_by = NULL, lease_until = NULL`) and write a deterministic resume command (`uuidv5(jobId:resume:attempt:lastSheetNo:lastRowNo)`) to `ledger.outbox`, and only then `ack` the original message—avoiding `x-delivery-limit` exhaustion across deploys.
- **Dead-Letter Queue (`x-delivery-limit = 3`)**: Commands failing 3 times route to `import.commands.dlq`; `DlqConsumer` marks the job `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) and emits `import.process.failed` via `ledger.outbox`.
- **Import Reaper**: Runs periodically under `pg_try_advisory_lock` to fail `UPLOADING` jobs older than `UPLOAD_TIMEOUT_MS` (default 30 min) as `UPLOAD_ABORTED` (deleting partial S3 objects) and to clear `idempotency_key` after 24 hours.

---

## 6. Row Validation Rules

Each row is validated against all rules in `docs/instruction.md` §6.1 and collects **every** error in one pass:

- **`date`**: `dd/MM/yyyy HH:mm:ss` real calendar date in Vietnam time (`+07:00`), stored as `timestamptz`. XLSX native dates and Excel serials are interpreted as Vietnam wall-clock time (never UTC). Invalid dates (e.g. `31/02/2020`) emit `INVALID_DATE`.
- **`content`**: Trimmed, non-empty, max 2,000 chars, NUL-free (`INVALID_CONTENT`). A single leading `'` before `=`, `+`, `-`, or `@` is stripped on import to support clean re-upload of our exported error CSV.
- **`amount`**: VND whole integer (no decimals) fitting PostgreSQL `bigint`, `.` thousands separator (`+100.000`, `1.250.000`) or plain digits. Zero and non-integer XLSX numeric cells emit `INVALID_AMOUNT`.
- **`type`**: Case-insensitive trimmed `Deposit` or `Withdraw` (`INVALID_TYPE`).
- **Sign vs Type**: Explicit `+` requires `Deposit`, explicit `-` requires `Withdraw` (`SIGN_TYPE_MISMATCH`). An unsigned amount takes its sign from `type`.
- **Structure**: Header row (`date,content,amount,type`, case-insensitive, extra columns ignored) is mandatory; missing headers fail the whole file (`INVALID_HEADER`). Fully blank worksheets and rows are skipped. Every non-blank XLSX sheet is checked before ledger writes; legacy `.xls` and binary files are rejected by magic bytes (`415`).

---

## 7. Assumptions & Known Risks

### Assumptions (`docs/instruction.md` §2)

1. `content` maximum length is **2,000 characters**.
2. Only modern `.xlsx` (OOXML) and UTF-8 `.csv` (with optional UTF-8 BOM stripped) are accepted; legacy `.xls` (65,536-row limit) is rejected via magic bytes.
3. Each non-blank worksheet in a multi-sheet `.xlsx` workbook has the required header (`date`, `content`, `amount`, `type`).
4. Unsigned amounts inherit their sign from `type` (`100.000` + `Withdraw` = `-100000`).
5. XLSX numeric cells are accepted only if they are exact whole numbers (non-integer numeric cells fail with `INVALID_AMOUNT`).
6. XLSX native date cells and unstyled Excel numeric date serials honor both the **1900** (Windows/modern Excel, rejecting fictitious serial `60` = 29/02/1900) and **1904** (legacy Mac Excel, serial `0` = 01/01/1904) workbook date systems from `xl/workbook.xml`, interpreted as Vietnam wall-clock time (`+07:00`).
7. A `content` cell starting with `'` followed by `=`, `+`, `-`, `@`, tab, or carriage return has that leading `'` removed on import. The normal trimming rules apply.
8. Identical rows represent distinct bank transactions (no content-based row deduplication).
9. No `accountId` exists on transactions; only `uploaded_by` (JWT `client_id`) is stored for audit and job ownership isolation.
10. `Idempotency-Key` recommends UUIDs and accepts 1–128 printable non-whitespace ASCII characters for backwards compatibility; `POST /v1/imports/{id}/confirm` returns `200` with current state if the job is already `QUEUED`, `PROCESSING`, `COMPLETED`, `COMPLETED_WITH_ERRORS`, or `FAILED`; `GET /v1/imports/{id}/errors?format=json` returns cursor-paginated `{ jobId, fileName, items, limit, nextCursor }` validated by `CursorPagedErrorRowsDtoSchema`.
11. Resource guardrails: per-client upload rate limiting is backed by PostgreSQL (`import.upload_rate_limits`) for multi-replica consistency (`429` + `Retry-After`), `POST /oauth/token` enforces bounded per-caller rate limits and credential length caps (`<= 128` client ID / `<= 256` bytes secret), `CsvFileParser` caps per-record bytes (`CSV_MAX_RECORD_BYTES`, default 1 MiB), and `ProcessImportUseCase` caps buffered batch memory (`BATCH_MAX_BYTES`, default 32 MiB).
12. Source files and error rows are assumed to be retained for **90 days** (open item with product owner).

### Known Risks & Limitations

- **XLSX Numeric Amount Ambiguity**: Excel may silently parse text like `+100.000` into the numeric value `100` (treating `.` as a decimal point), which cannot be distinguished from a literal `100` VND. Upstream exporters should format the `amount` column as text.
- **XLSX Shared Strings Memory**: While CSV processing keeps memory flat regardless of file size, `.xlsx` files authored with a shared-strings table (`xl/sharedStrings.xml`) require indexing the shared-strings lookup table once per workbook in memory. See the measured comparison in [Section 8](#8-1000000-row-benchmark-results).
- **Token Rate Limiter Scope**: `TokenRateLimiter` enforces per-replica sliding windows in `identity-service`; production deployments should combine it with edge WAF IP rate limits (`PerIpRateLimit` in `aws_app`).

---

## 8. 1,000,000-Row Benchmark Results

Measured end-to-end against the full local Docker Compose stack (`docker compose up --build -d --wait`, `BATCH_SIZE=10000`, `PREFETCH=1`, single `processing-service` replica, 1% intentional error rate = 990,000 valid + 10,000 invalid rows per file).

**Test Environment**: Apple M6 (`arm64`), 16 GB host RAM, Docker Engine allocated 12 vCPUs and 7.75 GiB RAM, PostgreSQL 18, RabbitMQ 4.2, SeaweedFS, Node.js 24 Alpine containers.

| Dataset (1,000,000 rows, 1% errors)        | File Size | Upload Time | Job Duration (`createdAt → completedAt`) | Total Wall Time | Throughput (Job / Wall)    | `import-service` Peak RSS | `processing-service` Peak RSS | `postgres` Peak RSS |
| ------------------------------------------ | --------- | ----------- | ---------------------------------------- | --------------- | -------------------------- | ------------------------- | ----------------------------- | ------------------- |
| CSV (`transactions-1000000.csv`)           | 63.48 MiB | 2.07 s      | 14.16 s                                  | 14.59 s         | **70,631** / 68,549 rows/s | 88.6 MiB                  | 354.1 MiB                     | 230.7 MiB           |
| XLSX 2 sheets × 500k (inline strings)      | 26.10 MiB | 0.75 s      | 17.05 s                                  | 17.34 s         | **58,648** / 57,657 rows/s | 84.0 MiB                  | 386.5 MiB                     | 240.6 MiB           |
| XLSX 2 sheets × 500k (`sharedStrings.xml`) | 28.85 MiB | 0.63 s      | 17.15 s                                  | 18.34 s         | **58,326** / 54,529 rows/s | 91.3 MiB                  | **732.5 MiB**                 | 249.2 MiB           |

**Key Observations**:

- **`import-service` memory stays flat (~84–91 MiB)** even on a 63.48 MiB multipart upload because `busboy` pipes directly into `@aws-sdk/lib-storage` while hashing SHA-256 on the fly.
- **CSV & inline-string XLSX sustain ~58k–70k rows/s** with bounded worker RSS (~354–387 MiB) across 100 transactional `COPY` batches of 10,000 rows.
- **XLSX `sharedStrings.xml` trade-off**: Because Excel's `sharedStrings.xml` must be indexed before worksheets reference string indices, a workbook with ~1M unique strings increases `processing-service` peak RSS by **+346 MiB** (to 732.5 MiB) compared to inline-string XLSX. Production ECS task memory for `processing-service` should be sized accordingly (e.g. 2–4 GiB per task when expecting shared-string 1M+ row workbooks).

### Multi-Sheet XLSX Shared-Strings Parser Comparison (P7-18)

Measured locally on the same 10-sheet × 3,000-row (30,000 unique shared strings, 699 KiB archive) XLSX fixture before and after replacing per-sheet ExcelJS metadata reparsing with single-pass workbook metadata (`workbook.xml`, `styles.xml`, `sharedStrings.xml`) and early-exit header preflight:

| Parser Implementation                                    | Metadata Loads | Preflight Rows Scanned | Parse Duration | Throughput         | Process RSS Delta |
| -------------------------------------------------------- | -------------- | ---------------------- | -------------- | ------------------ | ----------------- |
| Baseline (per-sheet ExcelJS preflight + data pass)       | 20 (2×10)      | 30,010 (full drain)    | 500 ms         | 59,985 rows/s      | +104.8 MiB        |
| Revised (single-pass metadata + early-exit header check) | **1**          | **10** (headers only)  | **84 ms**      | **357,967 rows/s** | **+12.3 MiB**     |

### Reproducing the Benchmark

```bash
# Generate 1M-row CSV (0.57s) and 1M-row 2-sheet XLSX (2.61s inline / 3.88s shared strings)
pnpm generate-sample --rows 1000000 --format csv --error-rate 0.01 --out samples/transactions-1000000.csv
pnpm generate-sample --rows 1000000 --format xlsx --error-rate 0.01 --sheets 2 --out samples/transactions-1000000.xlsx
pnpm generate-sample --rows 1000000 --format xlsx --error-rate 0.01 --sheets 2 --shared-strings --out samples/transactions-1000000-shared-strings.xlsx
```

---

## 9. Solution Diagrams

| Diagram                                         | Source (Mermaid)                                                                     | Exported PNG                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Component Architecture & Inter-Service Flow     | [`docs/diagrams/component-architecture.md`](docs/diagrams/component-architecture.md) | [`component-architecture.png`](docs/diagrams/component-architecture.png) |
| End-to-End Import Sequence                      | [`docs/diagrams/import-sequence.md`](docs/diagrams/import-sequence.md)               | [`import-sequence.png`](docs/diagrams/import-sequence.png)               |
| Local Environment (Compose Path A & Dev Path B) | [`docs/diagrams/env-local.md`](docs/diagrams/env-local.md)                           | [`env-local.png`](docs/diagrams/env-local.png)                           |
| Dev Environment (Single VPS + Caddy — T3)       | [`docs/diagrams/env-dev.md`](docs/diagrams/env-dev.md)                               | [`env-dev.png`](docs/diagrams/env-dev.png)                               |
| Staging & Production AWS Architecture (T2/T3)   | [`docs/diagrams/env-staging-production.md`](docs/diagrams/env-staging-production.md) | [`env-staging-production.png`](docs/diagrams/env-staging-production.png) |

---

## 10. Testing

```bash
pnpm build                # Compile shared libs and all 3 services
pnpm typecheck            # Strict TypeScript check across apps, libs, scripts, tests
pnpm lint                 # ESLint (flat config, zero any)
pnpm test:unit            # Fast unit tests (row validation, parsers, CSV transform, JWT guard, IDs, generator)
pnpm test:testcontainers  # Priority integration tests 1-5 on isolated Testcontainers (Postgres 18, RabbitMQ 4.2, SeaweedFS)
pnpm test:integration     # All integration suites (--runInBand)
pnpm test                 # Full test suite
```

---

## 11. Operations, Terraform & T3 Architecture Notes

| Topic                              | Artifact                                                                                                      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dev VPS Deployment (`envs/dev`)    | [`docs/vps-dev-deployment.md`](docs/vps-dev-deployment.md)                                                    | Reuses `runtime_docker` over SSH + Caddy TLS (80/443 only) + nightly `pg_dump` backup cron (§10.4)                                                                                                                                                                                                                                                                                                                                                                         |
| AWS Queue Metrics, Alarms & WAF    | [`infra/terraform/modules/aws_queue_metrics`](infra/terraform/modules/aws_queue_metrics/main.tf)              | 1-minute EventBridge Scheduler → VPC Lambda → `QueueReady`/`DlqReady` custom metrics, `QueueReady` ECS autoscaling, 6 CloudWatch alarms → KMS SNS, and regional AWS WAFv2 on production ALB (§10.5)                                                                                                                                                                                                                                                                        |
| Terraform Bootstrap & CD Pipelines | [`infra/terraform/bootstrap`](infra/terraform/bootstrap/main.tf) & [`.github/workflows/`](.github/workflows/) | Local-state bootstrap (KMS S3 state bucket + GitHub OIDC provider + separate per-env `plan`, `provision`, and `deploy` roles), credentialless PR Terraform validate + trusted `workflow_dispatch` plan (`terraform-plan.yml`), parameterized `-backend-config` init, Dev VPS deploy (`deploy-dev.yml`), and Staging/Production AWS deploy with split provisioning, migration-before-rollout, manual approval gate, and tag-based rollback (`deploy-aws.yml`) (§10.6–§10.7) |
| SeaweedFS Auth & Non-Local TLS     | [`docker/seaweedfs/entrypoint.sh`](docker/seaweedfs/entrypoint.sh), `runtime_docker`, `aws_app`               | Pinned `chrislusf/seaweedfs:4.59` with fail-closed least-privilege identities (`import-service` write/delete, `processing-service` read/list), verified PostgreSQL TLS in services and `scripts/migrate.ts`, VPS `enable_internal_tls`, and optional AWS ECS Service Connect mTLS via ACM Private CA (§11)                                                                                                                                                                 |
| Internal Prometheus Metrics        | [`libs/common/src/metrics`](libs/common/src/metrics/)                                                         | Internal-only `GET /metrics` (`prom-client`) across all 3 services — HTTP counters/latency, job duration, rows/s, batch duration, DLQ metrics (never routed by ALB/Caddy; supports optional `METRICS_INTERNAL_TOKEN`) (§12)                                                                                                                                                                                                                                                |
| Presigned Multipart Upload Design  | [`docs/presigned-multipart-upload.md`](docs/presigned-multipart-upload.md)                                    | Architecture design note, sequence diagram, proposed `/v1/imports/multipart/*` contracts, checksum & duplicate strategies, and trade-offs for multi-GB files (§10.5, §14)                                                                                                                                                                                                                                                                                                  |
