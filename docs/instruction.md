# Bank Reconciliation System — Architecture & Delivery Instructions

> Single source of truth for implementers (human or AI agent). When code and this
> document disagree, fix one of them in the same pull request.

## 1. Goal and scope

Bank ABC's back office imports bank transactions into the **Bank Reconciliation
System** through an HTTP(S) API. Files are **Excel (.xlsx) or CSV** and may contain
**more than 1 million rows**. Each row becomes one database record.

In scope: authenticated import API, large-file ingestion, validation, error
reporting, duplicate protection, infrastructure as code for three environments.

Out of scope: reconciliation/matching logic, frontend, multi-currency.

The assignment requires that the system **runs locally**; it does not expect a deployment.
Every work item is therefore tagged with a delivery tier:

| Tier | Meaning | Examples |
|---|---|---|
| **T1 Must** | Implemented, tested, runs with one command | 3 services, RabbitMQ flow, idempotency layers, validation, error report, unit + integration tests, docker-compose, README, diagrams, cURL/demo script, benchmark |
| **T2 Should** | Implemented and passes `terraform validate` / CI, not applied | `runtime_docker` + `envs/local`, AWS modules + `envs/staging` / `envs/production`, PR CI pipeline |
| **T3 Could** | Designed and documented only; implement if time is left | `envs/dev` (VPS + Caddy), `aws_queue_metrics` Lambda, bootstrap OIDC roles, deploy pipelines, WAF, Prometheus metrics, presigned multipart upload |

Never start a T2 item while a T1 item is unfinished. All T1 items are due by the end of
24/12/2026 (plan in section 13); T2 and T3 use the 25–27/12 buffer only.

Sample input (header row required):

```
date                 content         amount    type
21/03/2020 10:20:11  Any text there  +100.000  Deposit
20/03/2020 20:20:11  Any text there  -50.000   Withdraw
```

## 2. Decisions (agreed with the product owner)

| Topic | Decision |
|---|---|
| Invalid rows | **Import the valid rows**, record every invalid row (sheet, row number, file name, raw data, reasons). Provide the error report as downloadable CSV. |
| Identical rows | Every row is a distinct transaction. There is no row-level de-duplication by content. |
| Re-importing a file | Detect by SHA-256 checksum, warn (`AWAITING_CONFIRMATION`), allow the client to **confirm** and run it as a brand-new import. |
| Size / concurrency | No business limit. A configurable `MAX_FILE_SIZE` guardrail exists. Several files run concurrently. |
| Currency | VND, no decimals. `.` is the thousands separator (`+100.000` = 100000). |
| Date | `dd/MM/yyyy HH:mm:ss`, Vietnam time (`+07:00`), stored as `timestamptz`. |
| Sign vs type | `+` must be `Deposit`, `-` must be `Withdraw`. Any mismatch (or zero) is an error row. An **unsigned** amount takes its sign from `type` (`100.000` + `Withdraw` = -100000). |
| XLSX numeric amounts | Excel may store `+100.000` as the number `100` (dot read as decimal separator), which cannot be told apart from a real 100. Text cells are parsed with the VND rules; numeric cells are accepted only if they are whole numbers, and a non-integer numeric cell is `INVALID_AMOUNT`. Documented as a known risk; recommend text-formatted amount columns. |
| XLSX dates | Native date cells carry no timezone. Their wall-clock value is read as Vietnam time (`+07:00`), never as UTC. |
| Account | **No `accountId`.** The uploader (bank staff or developer) is not the owner of the transactions. Only `uploaded_by` is stored, for audit. |
| Auth | OAuth2 client credentials, JWT. Enabled by default. |
| Broker | **RabbitMQ 4.x**, quorum queues. |

Assumptions that are not confirmed must be listed in the README under *Assumptions*:
`content` max length 2000 chars; only `.xlsx` (not legacy `.xls`); every non-blank sheet in a
workbook has the required header; CSV is UTF-8 (a UTF-8 BOM is accepted and stripped); unsigned
amounts take the sign of `type`; XLSX numeric amounts are whole VND (see above); XLSX native
dates are Vietnam wall-clock time; a content cell starting with `'` followed by `=`, `+`, `-`
or `@`, tab, or carriage return has that one `'` removed on import (it was added by our own error report, section 7);
source files and error rows are retained 90 days (open item, section 14).

## 3. Architecture

```
                      ┌───────────────────┐
   API client ───────►│ Identity Service  │  OAuth2 client credentials -> JWT (RS256, JWKS)
        │             └───────────────────┘
        │ HTTPS + Bearer JWT
        ▼
┌──────────────────┐   (1) stream upload    ┌──────────────────┐
│  Import Service  │───────────────────────►│  S3 / SeaweedFS  │
│  schema: import  │                        └────────┬─────────┘
└───┬──────────▲───┘                                 │ (4) stream read
    │ (2) cmd  │ (6) events                          ▼
    ▼          │                           ┌──────────────────────┐
┌──────────────┴─┐ ───── (3) command ───► │  Processing Service  │
│    RabbitMQ    │ ◄──── (5) events ───── │  schema: ledger      │
└────────────────┘                        └──────────────────────┘

Import Service ── HTTP (internal) GET /internal/jobs/{jobId}/errors ──► Processing Service
```

Two inter-service styles are demonstrated on purpose: **asynchronous** messaging for the
long-running import (commands and events), and **synchronous** internal HTTP for the error report
query. The internal HTTP API is reachable only on the private network and also requires an
`X-Internal-Token` shared secret (from config, never committed). Error reports are **streamed**
end to end (Postgres cursor -> Processing -> Import -> client), because one file can produce
a million error rows.

### 3.1 Services

| Service | Responsibility | Owns |
|---|---|---|
| `identity-service` | Issues JWTs (client credentials), publishes JWKS | schema `identity` |
| `import-service` | Public API, streaming upload to object storage, job lifecycle, duplicate check, outbox relay, proxies error reports | schema `import` |
| `processing-service` | Consumes commands, parses CSV/XLSX as a stream, validates, bulk-writes in batches, checkpoints, publishes events, serves errors over internal HTTP | schema `ledger` |

Rules: one database server may host all three schemas, but **a service never reads or
writes another service's schema**. All three expose `/health/live` and `/health/ready`.

### 3.2 Flow

1. `POST /v1/imports` with JWT. Import Service streams the file to object storage while
   computing SHA-256 (no full file in memory) and inserts the job.
2. Same checksum already imported -> job becomes `AWAITING_CONFIRMATION`, response
   describes the earlier import. Otherwise the job becomes `QUEUED` and a command is
   written to the **outbox in the same DB transaction**.
3. The outbox relay publishes the command to RabbitMQ (publisher confirms).
4. A Processing worker reads the file as a stream, validates each row, and commits in
   **batches of 10,000 rows**: valid rows + error rows + checkpoint in one DB transaction.
5. When finished, Processing writes a result event to its own outbox; the relay publishes it.
6. Import Service consumes events and updates the job (`COMPLETED`,
   `COMPLETED_WITH_ERRORS`, `FAILED`). The client polls `GET /v1/imports/{id}`.

### 3.3 Job states

`UPLOADING -> [AWAITING_CONFIRMATION] -> QUEUED -> PROCESSING -> COMPLETED | COMPLETED_WITH_ERRORS | FAILED`,
plus `CANCELLED`. Every transition is a compare-and-set update
(`UPDATE ... SET status = :new WHERE id = :id AND status = :expected`).
`FAILED` jobs may be resumed with `POST /v1/imports/{id}/retry` (continues from the
checkpoint). A `FAILED` job that already wrote rows still counts as "imported" for
duplicate detection. Every `FAILED` job stores a `failure_reason`.

No job may stay in a non-terminal state forever:

| Stuck case | Detected by | Result |
|---|---|---|
| Client disconnects during upload | Import **reaper** (every minute): `UPLOADING` older than `UPLOAD_TIMEOUT` (default 30 min) | `FAILED` (`UPLOAD_ABORTED`), partial object deleted |
| Command exceeds `x-delivery-limit` | Processing **DLQ consumer** on `import.commands.dlq` | processing job `FAILED` (`DELIVERY_LIMIT_EXCEEDED`), `import.process.failed` event through the outbox |
| Unrecoverable file (corrupt zip, bad header, zip bomb) | Processing worker | `FAILED` immediately, message acked (no redelivery) |
| Worker crashes or a resume delivery is lost | Processing lease recovery sweep: `PROCESSING` with an expired or released lease | Resume from the committed checkpoint through the ledger outbox |
| Idempotency keys older than 24 h | Import reaper | `idempotency_key` set to `NULL` |

### 3.4 Scaling

- One file = one message. Never one message per row.
- N Processing replicas with `prefetch = 1` process N files in parallel; extra files wait in the queue.
- Memory must stay flat regardless of row count for CSV. XLSX readers keep shared strings
  in memory: benchmark it and document the result.

## 4. Messaging (RabbitMQ)

| Item | Value |
|---|---|
| Exchanges | `import.commands` (direct), `import.events` (topic), `import.dlx` (dead letter) |
| Queues | `import.commands.q`, `import.events.import-service.q` (all **quorum**), `import.commands.dlq` |
| Routing keys | `import.process.requested`, `import.process.progressed`, `import.process.completed`, `import.process.failed` |
| Delivery | persistent messages, publisher confirms, manual ack **after** the job is committed |
| Retry | `x-delivery-limit = 3` set explicitly (RabbitMQ 4.2 default is 20), then dead-letter to `import.commands.dlq` |
| Topology | declared idempotently by the applications at startup, identical in every environment |
| Client | `amqplib >= 0.10.7` (required by Amazon MQ for RabbitMQ 4.2) |
| Long jobs | raise `consumer_timeout` above the longest expected job (default ~30 min) |
| Outbox relay | polls `SELECT ... WHERE published_at IS NULL ORDER BY created_at LIMIT n FOR UPDATE SKIP LOCKED`, so several replicas can run safely |
| Progress events | one per committed batch, throttled to at most one per second per job; never one per row |
| Shutdown | never `nack` on `SIGTERM`: a requeue counts towards `x-delivery-limit`, so repeated deploys could dead-letter a healthy job. See section 5.1 rule 8 |

Message envelope (JSON body) and AMQP properties:

```json
{
  "messageId": "7f0c...-uuid",
  "type": "import.process.requested",
  "version": 1,
  "correlationId": "<jobId>",
  "causationId": "<messageId that caused this one>",
  "seq": 3,
  "occurredAt": "2026-12-22T03:10:00Z",
  "payload": { }
}
```

`message_id`, `correlation_id`, `type` and `delivery_mode = 2` are also set as AMQP properties.

## 5. Idempotency and unique keys

RabbitMQ gives **at-least-once** delivery, clients retry, and workers crash. So
duplicates *will* happen. The target is *effectively once*: duplicates are delivered
but have no additional effect. Every layer has its own key and its own enforcement:

| Layer | Key | Enforced by | On duplicate |
|---|---|---|---|
| HTTP request | `Idempotency-Key` header | `UNIQUE (uploaded_by, idempotency_key)` on `import.jobs` | Return the original job, header `Idempotent-Replayed: true` |
| File | SHA-256 `checksum` | check + insert under `pg_advisory_xact_lock(hashtext(checksum))` | `AWAITING_CONFIRMATION`; the client decides |
| Outbox -> broker | `messageId` | `PRIMARY KEY` on outbox, deterministic id for commands | Relay may publish twice; consumers drop it |
| Event consumer (Import) | `messageId` | `import.inbox(message_id PRIMARY KEY)` in the same transaction as the update | `INSERT ... ON CONFLICT DO NOTHING`, 0 rows -> ack and skip |
| Command consumer (Processing) | `job_id` | `ledger.processing_jobs` primary key + lease | Terminal -> ack and re-emit result; locked by a live worker -> ack the duplicate; a recovery sweep durably resumes an abandoned lease |
| Row | `(job_id, sheet_no, row_no)` | `UNIQUE` on `ledger.transactions` and `ledger.row_errors` | Write fails -> batch rolls back -> worker stops (last line of defence; fencing in rule 4 normally prevents it) |
| Object storage | `imports/{jobId}/source` | deterministic key | Retried upload overwrites the same object |

### 5.1 Rules

1. **Idempotency-Key** is a client-generated UUID, optional but recommended. Same key and
   same file checksum -> replay the stored response. Same key and different checksum ->
   `422`. Same key still `UPLOADING` -> `409` (request in progress). Keys are kept 24 h
   (cleanup job); the file-level check still applies afterwards.
2. **Deterministic command id**: `messageId = uuidv5(jobId + ":" + type + ":" + attempt)`.
   The outbox relay can crash after publishing and publish again with the same id.
   `retry` increments `attempt`, producing a new, intentional command.
3. **Events carry `seq`** (batch counter). Import Service applies an event only if
   `seq > import.jobs.last_event_seq`, so late or reordered events cannot move a job backwards.
4. **Processing lease and fencing.**
   - Acquire: `UPDATE ledger.processing_jobs SET locked_by = :w, lease_until = now() + interval '2 minutes'
     WHERE job_id = :id AND status IN ('QUEUED','PROCESSING') AND (lease_until IS NULL OR lease_until < now()) RETURNING *`.
   - Every batch transaction runs the **fencing update first**, then `COPY`:
     ```sql
     BEGIN;
     UPDATE ledger.processing_jobs
        SET last_sheet_no = :newSheet, last_row_no = :newRow,
            valid_rows = valid_rows + :v, invalid_rows = invalid_rows + :i,
            lease_until = now() + interval '2 minutes'
      WHERE job_id = :id AND locked_by = :w
        AND (last_sheet_no, last_row_no) = (:expectedSheet, :expectedRow);
     -- 0 rows -> ROLLBACK and abort: the lease was lost (zombie worker)
     COPY ledger.transactions ...;   -- valid rows of the batch
     COPY ledger.row_errors ...;     -- invalid rows of the batch
     COMMIT;
     ```
     The update takes a row lock, so a zombie is rejected *before* it streams 10,000 rows, and a
     concurrent worker waits on the lock instead of racing. The checkpoint is the **pair**
     `(last_sheet_no, last_row_no)` because `row_no` restarts in every sheet.
   - Resume after crash: re-read the file and skip every row whose `(sheet_no, row_no)` is
     less than or equal to the checkpoint pair.
5. **Natural key does not exist** (identical rows are valid). Row identity is therefore
   *positional*: `(job_id, sheet_no, row_no)`. This prevents duplicates caused by
   redelivery without forbidding identical content on different rows.
6. **Confirm / cancel / retry are idempotent**: repeating them returns the current state (`confirm` on `QUEUED`, `PROCESSING`, `COMPLETED`, `COMPLETED_WITH_ERRORS`, or `FAILED` returns `200` with current job status; `cancel` on `CANCELLED` returns `200`; `retry` on `QUEUED`/`PROCESSING` with `attempt > 1` returns `200`). Invalid transitions return `409 application/problem+json`.
7. Never claim "exactly once". State "at-least-once delivery with idempotent processing" in the README.
8. **Graceful shutdown.** On `SIGTERM` a worker finishes (or rolls back) its current batch, then in
   one transaction releases the lease (`locked_by = NULL, lease_until = NULL`) and writes a
   *resume* command (`import.process.requested`, payload `{ "resume": true }`) to `ledger.outbox`
   with `messageId = uuidv5(jobId + ":resume:" + attempt + ":" + lastSheetNo + ":" + lastRowNo)`.
   Only after that commit does it **ack** the original message. The deterministic id makes a
   repeated shutdown at the same checkpoint harmless, and the delivery count is not consumed.

## 6. Data model

Only the constraints that matter for correctness are shown. Migrations live in each service.

```sql
-- schema: import (Import Service)
CREATE TABLE import.jobs (
  id              uuid PRIMARY KEY,
  file_name       text   NOT NULL,
  file_size       bigint NOT NULL,
  checksum        char(64) NOT NULL,              -- SHA-256
  storage_key     text   NOT NULL,                -- imports/{id}/source
  status          text   NOT NULL,
  duplicate_of    uuid REFERENCES import.jobs(id),
  uploaded_by     text   NOT NULL,                -- client_id from the JWT
  idempotency_key text,                           -- set to NULL by the reaper after 24 h
  attempt         int    NOT NULL DEFAULT 1,      -- incremented by retry; part of the command id
  valid_rows      bigint NOT NULL DEFAULT 0,
  invalid_rows    bigint NOT NULL DEFAULT 0,
  last_event_seq  bigint NOT NULL DEFAULT 0,
  failure_reason  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  completed_at    timestamptz,
  UNIQUE (uploaded_by, idempotency_key)           -- NULLs are allowed and never collide
);
CREATE INDEX ON import.jobs (checksum);
CREATE INDEX ON import.jobs (status, updated_at);  -- reaper

CREATE TABLE import.outbox (
  id           uuid PRIMARY KEY,                  -- = messageId
  routing_key  text  NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX ON import.outbox (created_at) WHERE published_at IS NULL;

CREATE TABLE import.inbox (
  message_id   uuid PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);

-- schema: ledger (Processing Service)
CREATE TABLE ledger.processing_jobs (
  job_id             uuid PRIMARY KEY,
  file_name          text NOT NULL,
  status             text NOT NULL,
  attempt            int  NOT NULL DEFAULT 1,
  command_message_id uuid NOT NULL,
  locked_by          text,
  lease_until        timestamptz,
  last_sheet_no      int    NOT NULL DEFAULT 0,
  last_row_no        bigint NOT NULL DEFAULT 0,
  valid_rows         bigint NOT NULL DEFAULT 0,
  invalid_rows       bigint NOT NULL DEFAULT 0,
  failure_reason     text
);

CREATE TABLE ledger.transactions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id      uuid   NOT NULL REFERENCES ledger.processing_jobs(job_id),
  sheet_no    int    NOT NULL,
  row_no      bigint NOT NULL,
  occurred_at timestamptz NOT NULL,
  content     text   NOT NULL,
  amount      bigint NOT NULL,                    -- VND, signed
  type        text   NOT NULL,                    -- DEPOSIT | WITHDRAW
  UNIQUE (job_id, sheet_no, row_no),
  CHECK ((type = 'DEPOSIT' AND amount > 0) OR (type = 'WITHDRAW' AND amount < 0))
);
CREATE INDEX ON ledger.transactions (occurred_at);

CREATE TABLE ledger.row_errors (
  job_id     uuid   NOT NULL REFERENCES ledger.processing_jobs(job_id),
  sheet_no   int    NOT NULL,
  sheet_name text,
  row_no     bigint NOT NULL,
  raw_data   jsonb  NOT NULL,
  errors     jsonb  NOT NULL,                     -- [{field, code, message}]
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, sheet_no, row_no)
);

-- Defined explicitly: a service never references another service's schema,
-- not even in DDL (`LIKE import.outbox` would couple the two migration sets).
CREATE TABLE ledger.outbox (
  id           uuid PRIMARY KEY,                  -- = messageId
  routing_key  text  NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX ON ledger.outbox (created_at) WHERE published_at IS NULL;
```

Raw row data lives only in `row_errors.raw_data`. Application logs contain `jobId`,
position and error code, **never** row content.

### 6.1 Row validation rules

| Field | Rule | Error code |
|---|---|---|
| `date` | `dd/MM/yyyy HH:mm:ss`, must be a real calendar date; for XLSX also accept a native date cell or Excel serial number, read as Vietnam wall-clock time (`+07:00`) | `INVALID_DATE` |
| `content` | trimmed, non-empty, max 2000 chars; one leading `'` before `=`, `+`, `-`, `@`, tab, or carriage return is removed (re-upload of our error report) | `INVALID_CONTENT` |
| `amount` | text: optional sign, then digits grouped by `.` in threes (`100.000`, `1.250.000`) or plain digits; XLSX numeric cell: accepted only if it is a whole number. Zero is invalid. Must fit in `bigint` | `INVALID_AMOUNT` |
| `type` | `Deposit` or `Withdraw`, case-insensitive, trimmed | `INVALID_TYPE` |
| sign vs type | explicit `+` requires Deposit, explicit `-` requires Withdraw; an unsigned amount takes the sign of `type` | `SIGN_TYPE_MISMATCH` |
| structure | header present (case-insensitive, trimmed), 4 columns, extra columns ignored (so the error CSV can be re-uploaded). A non-blank sheet without a required header fails the **whole file** before ledger writes (job `FAILED`, reason `INVALID_HEADER`). Fully empty sheets and rows are skipped | `INVALID_HEADER` |

A row collects **all** its errors (not only the first) so the report is useful in one pass.

XLSX facts: one sheet holds at most 1,048,576 rows including the header, so read **all
sheets**. Legacy `.xls` (65,536 rows) is not supported. Reject by magic bytes, not by
extension, and guard against zip bombs (limit uncompressed size and entry count).

## 7. API contract

Base path `/v1`. All endpoints except `/oauth/token` require `Authorization: Bearer <jwt>`.

| Method and path | Purpose |
|---|---|
| `POST /oauth/token` | Client credentials grant (Identity Service) |
| `POST /v1/imports` | Multipart upload, field `file`. Headers: `Idempotency-Key` (optional) |
| `POST /v1/imports/{id}/confirm` | Run a duplicate file as a new import |
| `POST /v1/imports/{id}/cancel` | Cancel while `AWAITING_CONFIRMATION` |
| `POST /v1/imports/{id}/retry` | Resume a `FAILED` job from its checkpoint |
| `GET /v1/imports/{id}` | Status and counters |
| `GET /v1/imports/{id}/errors` | Paged error rows; `?format=csv` downloads the report |

Responses: `202` queued; `201` with `AWAITING_CONFIRMATION`; `200` replayed or status;
`409` request in progress or invalid lifecycle transition; `413` file too large; `415` unsupported file; `422` key
reused with a different file; `429` rate limit exceeded (with `Retry-After`); `401/403` auth. Errors use RFC 9457 `application/problem+json`.

`Idempotency-Key` recommends UUIDs; for backwards compatibility, any 1–128 printable non-whitespace ASCII token is accepted. Replays include `Idempotent-Replayed: true`.

JSON error pages (`GET /v1/imports/{id}/errors?format=json&cursor=...&limit=100`) return cursor-paginated `{ jobId, fileName, items, limit, nextCursor }` matching `CursorPagedErrorRowsDtoSchema` in `@bankrec/contracts`.

Duplicate warning example:

```json
{
  "jobId": "b2e1...",
  "status": "AWAITING_CONFIRMATION",
  "message": "This file has already been imported",
  "duplicateOf": { "jobId": "a1c9...", "fileName": "dec.csv", "validRows": 999998 }
}
```

Checksum matching is global. The warning includes `duplicateOf.jobId`, `fileName` and
`validRows` even if a different OAuth client uploaded the earlier file. Status and error
report access is scoped to the uploader of each job, so the other client receives `404`
when querying that earlier job. Use the top-level `jobId` to confirm, cancel or query the
current upload.

The error CSV keeps the 4 original columns first, then `error_codes` and `error_message`.
In `date`, `content` and `type`, cells starting with `=`, `+`, `-`, `@`, tab or carriage
return are prefixed with `'` for spreadsheet safety. The importer removes this prefix from
`content` on re-upload and applies the usual trimming (section 6.1).
An `amount` that matches the VND literal grammar in section 6.1 is exported verbatim,
including its original sign and grouping. Other amount text receives the same prefix guard.
The report is streamed end to end.

## 8. Technology stack

| Concern | Choice |
|---|---|
| Runtime, language | Node.js 24 LTS, TypeScript (strict) |
| Framework | NestJS, latest stable major (check with `npm view @nestjs/core version` before scaffolding), monorepo (`apps/*`, `libs/*`), pnpm workspaces |
| Architecture style | Hexagonal (ports and adapters), outbox, idempotent consumer, strategy for CSV/XLSX parsers |
| Broker | RabbitMQ 4.2 (quorum queues) via `amqplib` behind a `MessageBus` port |
| Database | PostgreSQL 18, `pg`, `pg-copy-streams` for bulk writes, SQL migrations |
| Object storage | S3 API: SeaweedFS (local and dev), Amazon S3 (staging, production). MinIO community edition is archived, do not use it |
| Parsing | `csv-parse` (stream), `exceljs` streaming reader |
| Upload | `busboy` streaming, `@aws-sdk/lib-storage` |
| Auth | `jose` (RS256, JWKS) |
| Validation, config | `zod` |
| Logging | `pino` JSON logs with `correlationId` |
| Tests | Jest, Testcontainers (PostgreSQL, RabbitMQ, SeaweedFS) |
| IaC | Terraform >= 1.10 (S3 native state locking), providers `kreuzwerker/docker ~> 3.0`, `hashicorp/aws ~> 6.0` |
| CI/CD | GitHub Actions, OIDC to AWS (no static keys) |

## 9. Repository layout

```
.
├── apps/
│   ├── identity-service/
│   ├── import-service/
│   └── processing-service/
│       └── src/
│           ├── domain/           # row validation, no framework imports
│           ├── application/      # use cases, ports
│           ├── infrastructure/   # postgres, rabbitmq, s3, csv/xlsx parsers
│           └── interface/        # consumers, controllers
├── libs/
│   ├── contracts/                # message envelope, event and DTO types
│   └── common/                   # auth guard, logging, config, idempotency helpers
├── infra/
│   └── terraform/                # see section 10
├── scripts/
│   ├── generate-sample.ts        # creates CSV/XLSX with N rows for benchmarks
│   └── demo.sh                   # runs the full cURL flow end to end
├── docs/
│   ├── instruction.md            # this document
│   └── diagrams/                 # Mermaid (+ exported PNG)
├── docker-compose.yml            # primary way to run: backing services + migrate + 3 apps
├── Makefile
└── README.md
```

## 10. Environments and Terraform

### 10.1 Overview

| | Local | Dev | Staging | Production |
|---|---|---|---|---|
| Delivery tier (section 1) | **T1** (compose) / T2 (Terraform) | T3 | T2 (`validate` only) | T2 (`validate` only) |
| Host | Developer machine (Linux, macOS, Windows with WSL2) | One VPS | AWS | AWS |
| Terraform provider | `docker` (local socket) | `docker` over SSH | `aws` | `aws` |
| State | local file | S3 `dev/` | S3 `staging/` | S3 `production/` |
| Application | containers via `docker compose` (default) or **natively on the host OS** (`pnpm start:dev`) | containers from GHCR, tag = git SHA | ECS Fargate, images in ECR | same as staging |
| PostgreSQL 18 | container | container + volume + nightly `pg_dump` | RDS | RDS Multi-AZ |
| RabbitMQ 4.2 | container | container | Amazon MQ, single instance | Amazon MQ, cluster Multi-AZ |
| Object storage | SeaweedFS container | SeaweedFS container | S3 | S3, versioned |
| TLS / edge | none (localhost) | Caddy + Let's Encrypt | CloudFront (default `*.cloudfront.net` cert) → VPC origin → internal ALB | same + CloudFront WAF (optional custom domain via us-east-1 ACM) |
| Secrets | git-ignored `.tfvars` / `.env` | `TF_VAR_*` from CI secrets | Secrets Manager | Secrets Manager |

Local and Dev share **one module** (`runtime_docker`); only the Docker host differs
(local socket vs `ssh://deploy@vps`). Staging and production share **one module stack**
(`aws_stack`) and differ only in variables, so staging proves what production runs.

### 10.2 Layout

```
infra/terraform/
├── bootstrap/            # one-time, local state: S3 state bucket, GitHub OIDC provider + deploy roles
├── modules/
│   ├── runtime_docker/   # postgres, rabbitmq, seaweedfs, optional app containers, optional Caddy
│   ├── aws_network/      # VPC, subnets, NAT, S3 gateway endpoint, security groups
│   ├── aws_data/         # RDS PostgreSQL, Amazon MQ, S3 bucket, Secrets Manager
│   ├── aws_app/          # ECR, ECS cluster and services, ALB, IAM, autoscaling, log groups
│   ├── aws_queue_metrics/# EventBridge Scheduler + Lambda publishing queue depth metrics
│   └── aws_stack/        # composes the aws_* modules
└── envs/
    ├── local/            # main.tf, variables.tf, terraform.tfvars.example
    ├── dev/
    ├── staging/
    └── production/
```

`.gitignore` must contain `.terraform/`, `*.tfstate*`, `*.tfvars` and `*.auto.tfvars`
(keep `*.tfvars.example`). The repository is public: **no secret, state file or real
hostname is ever committed**.

### 10.3 Local (machine OS)

Reviewers must be able to run the system with **only Docker installed**. Two paths exist and
both are documented in the README:

**Path A: reviewer, one command (T1, primary).** `docker-compose.yml` starts PostgreSQL,
RabbitMQ, SeaweedFS, a one-shot `migrate` container, then the three apps (`depends_on` with
`condition: service_healthy` / `service_completed_successfully`). A seed step creates a demo
OAuth client whose credentials come from `.env.example`.

```bash
cp .env.example .env
docker compose up --build -d    # everything, ready when /health/ready is green
./scripts/demo.sh               # token -> upload -> duplicate -> confirm -> status -> errors CSV
docker compose down -v
```

**Path B: developer (T2).** Terraform provisions only the backing services as containers on
the developer's Docker daemon; the three NestJS apps run directly on the host OS with hot reload.

```hcl
# envs/local/main.tf
terraform {
  required_version = ">= 1.10"
  required_providers {
    docker = { source = "kreuzwerker/docker", version = "~> 3.0" }
  }
  backend "local" { path = "terraform.tfstate" }
}

provider "docker" {}   # local Docker daemon

module "runtime" {
  source                 = "../../modules/runtime_docker"
  env_name               = "local"
  run_apps_in_containers = false
  bind_ip                = "127.0.0.1"
  postgres_password      = var.postgres_password
  rabbitmq_password      = var.rabbitmq_password
  s3_access_key          = var.s3_access_key
  s3_secret_key          = var.s3_secret_key
}
```

```hcl
# modules/runtime_docker/main.tf (excerpt)
resource "docker_network" "this" { name = "bankrec-${var.env_name}" }

resource "docker_image"  "postgres" { name = "postgres:18" }
resource "docker_volume" "pg"       { name = "bankrec-${var.env_name}-pg" }

resource "docker_container" "postgres" {
  name    = "bankrec-${var.env_name}-postgres"
  image   = docker_image.postgres.image_id
  restart = "unless-stopped"
  env     = ["POSTGRES_PASSWORD=${var.postgres_password}", "POSTGRES_DB=bankrec"]

  networks_advanced { name = docker_network.this.name }

  volumes {
    volume_name    = docker_volume.pg.name
    container_path = "/var/lib/postgresql"   # PostgreSQL 18 images keep PGDATA under this path
  }
  ports {
    internal = 5432
    external = var.postgres_port
    ip       = var.bind_ip                   # never 0.0.0.0 on a VPS
  }
  healthcheck {
    test     = ["CMD-SHELL", "pg_isready -U postgres"]
    interval = "10s"
    timeout  = "5s"
    retries  = 5
  }
}

# rabbitmq:4.2-management (5672 AMQP, 15672 UI) and chrislusf/seaweedfs
# (command: "server -s3 -dir=/data", S3 on 8333) follow the same pattern.
# Pin RabbitMQ to the same major.minor as Amazon MQ (4.2).

resource "docker_container" "app" {
  for_each = var.run_apps_in_containers ? local.apps : {}   # false locally, true on the VPS
  name     = "bankrec-${var.env_name}-${each.key}"
  image    = "${var.registry}/${each.value.image}:${var.image_tag}"
  restart  = "unless-stopped"
  env      = each.value.env
  networks_advanced { name = docker_network.this.name }
}
```

Run:

```bash
make infra-up        # terraform -chdir=infra/terraform/envs/local init && apply -auto-approve
pnpm install
make migrate         # creates schemas, roles, tables
pnpm start:dev       # identity :3001, import :3002, processing :3003 (internal)
make infra-down      # terraform destroy
```

Local endpoints: PostgreSQL `127.0.0.1:5432`, RabbitMQ `5672` and UI `15672`, S3 `8333`,
identity `3001`, import `3002`; processing `3003` is internal only. Both paths use the same
image versions and the same ports, so switching between them needs no config change.

### 10.4 Dev (VPS) — T3

Document this environment and draw its diagram; implement `envs/dev` only if time is left.
It reuses `runtime_docker`, so little extra code is needed once local works.

Terraform does not create the VPS (provider-agnostic). **Prerequisites**, done once by hand:
Ubuntu LTS, Docker Engine, a `deploy` user in the `docker` group with SSH key
authentication only, firewall allowing 22, 80 and 443, a DNS A record for the dev domain.

```hcl
# envs/dev/main.tf
terraform {
  required_version = ">= 1.10"
  required_providers {
    docker = { source = "kreuzwerker/docker", version = "~> 3.0" }
  }
  backend "s3" {
    bucket       = "bankrec-tfstate-<account-id>"
    key          = "dev/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "docker" {
  host     = "ssh://${var.vps_user}@${var.vps_host}:22"
  ssh_opts = ["-o", "StrictHostKeyChecking=accept-new", "-i", var.ssh_key_path]
}

module "runtime" {
  source                 = "../../modules/runtime_docker"
  env_name               = "dev"
  run_apps_in_containers = true
  registry               = "ghcr.io/<owner>"
  image_tag              = var.image_tag        # git SHA from CI
  bind_ip                = "127.0.0.1"          # only Caddy is public
  enable_tls             = true
  domain                 = var.domain
  # secrets come from TF_VAR_* set as CI secrets
}
```

Caddy is the only container publishing ports 80/443; it proxies `/oauth/*` to
identity-service and `/v1/*` to import-service. Processing-service is reachable only on
the Docker network. Nightly `pg_dump` (cron on the VPS) is uploaded to a backup bucket.

### 10.5 Staging and production (AWS) — T2

Write the modules and both env roots so that `terraform init -backend=false && terraform validate`
passes in CI. Do **not** apply them; `plan` needs AWS credentials and is optional. The
`aws_queue_metrics` module, WAF and alarms are T3: describe them here and in the diagram.

Region default `ap-southeast-1` (confirm data-residency requirements for banking data).

```hcl
# envs/production/main.tf
terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
  backend "s3" {
    bucket       = "bankrec-tfstate-<account-id>"
    key          = "production/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = { project = "bankrec", env = "production", managed_by = "terraform" }
  }
}

module "stack" {
  source              = "../../modules/aws_stack"
  env_name            = "production"
  image_tag           = var.image_tag
  nat_gateway_mode    = "per_az"
  db_instance_class   = "db.m7g.large"
  db_multi_az         = true
  db_backup_days      = 35
  deletion_protection = true
  mq_deployment_mode  = "CLUSTER_MULTI_AZ"
  mq_instance_type    = "mq.m7g.large"
  processing_min      = 2
  processing_max      = 10
  enable_waf          = true
  s3_versioning       = true
}
```

Differences (example values, tune after the benchmark):

| Variable | Staging | Production |
|---|---|---|
| `nat_gateway_mode` | `single` | `per_az` |
| `db_instance_class` / `db_multi_az` | `db.t4g.medium` / `false` | `db.m7g.large` / `true` |
| `db_backup_days` / `deletion_protection` | 7 / `false` | 35 / `true` |
| `mq_deployment_mode` / `mq_instance_type` | `SINGLE_INSTANCE` / `mq.m7g.medium` | `CLUSTER_MULTI_AZ` / `mq.m7g.large` |
| processing min / max tasks | 1 / 3 | 2 / 10 |
| `s3_versioning`, `enable_waf` | off | on |

Key resources:

```hcl
resource "aws_db_instance" "this" {
  identifier                  = "${var.env_name}-bankrec-pg"
  engine                      = "postgres"
  engine_version              = var.pg_version          # "18"; check the RDS supported list
  instance_class              = var.db_instance_class
  allocated_storage           = var.db_storage_gb
  max_allocated_storage       = var.db_max_storage_gb
  storage_encrypted           = true
  multi_az                    = var.db_multi_az
  manage_master_user_password = true                    # secret lives in Secrets Manager
  backup_retention_period     = var.db_backup_days
  deletion_protection         = var.deletion_protection
  skip_final_snapshot         = !var.deletion_protection
  db_subnet_group_name        = aws_db_subnet_group.this.name
  vpc_security_group_ids      = [aws_security_group.db.id]
}

resource "aws_mq_broker" "this" {
  broker_name                = "${var.env_name}-bankrec-mq"
  engine_type                = "RabbitMQ"
  engine_version             = var.rabbitmq_version     # "4.2" (mq.m7g instance types only)
  host_instance_type         = var.mq_instance_type
  deployment_mode            = var.mq_deployment_mode
  publicly_accessible        = false
  auto_minor_version_upgrade = true
  security_groups            = [aws_security_group.mq.id]
  subnet_ids                 = var.mq_deployment_mode == "SINGLE_INSTANCE" ? [var.data_subnet_ids[0]] : var.data_subnet_ids
  user {
    username = "app"
    password = random_password.mq.result
  }
}

resource "aws_s3_bucket" "imports" { bucket = "${var.env_name}-bankrec-imports-${var.account_id}" }
# plus: public access block, SSE, optional versioning, lifecycle rule that aborts
# incomplete multipart uploads after 7 days and expires/transitions old imports.
```

Design notes for the AWS stack:

- **Network**: public subnets (ALB, NAT), private app subnets (ECS), private data subnets
  (RDS, Amazon MQ). Add an **S3 gateway VPC endpoint** so large file traffic does not pay NAT charges.
- **Security groups**: ALB -> import/identity; import -> processing (internal HTTP via
  ECS Service Connect or Cloud Map); services -> RDS 5432; services -> MQ 5671 (AMQPS).
  RDS and MQ are never public.
- **IAM**: import task role `s3:PutObject`/`GetObject` on `imports/*`; processing task role
  `s3:GetObject`. Execution role pulls from ECR and reads only its own secrets.
- **Secrets**: RDS master secret is managed by RDS. MQ password via `random_password`
  stored in Secrets Manager; JWT signing key stored there too (state is encrypted and
  access-restricted because generated values pass through it).
- **Database roles and schemas** are created by the migration job, not by Terraform,
  to avoid needing network access to the database from the Terraform runner.
- **RabbitMQ topology** is declared by the applications (section 4), not by Terraform.
- **Edge**: CloudFront terminates public TLS with its AWS-generated `dxxxx.cloudfront.net` domain and certificate
  (no Route 53, ACM, or external DNS required) and forwards to an **internal** ALB in the private app subnets
  through a CloudFront **VPC origin** (ALB security group admits only the CloudFront origin-facing prefix list).
  Caching is disabled and all viewer headers/cookies/query strings are forwarded (`Managed-AllViewer`).
  A custom hostname is optional: request a us-east-1 ACM certificate, add its validation CNAME and a CNAME to the
  CloudFront domain at any DNS provider, then set `custom_domain` + `custom_domain_certificate_arn`.
- **Upload timeouts**: CloudFront waits at most `cloudfront_origin_read_timeout` (default 60 s, up to 180 s with a
  quota increase) for an origin response, so the ALB `idle_timeout` (up to 4000 s) no longer bounds long requests.
  For very large files in production, use the presigned multipart upload flow.
- **Amazon MQ for RabbitMQ 4 does not publish per-queue CloudWatch metrics.** The
  `aws_queue_metrics` module runs a Lambda every minute (EventBridge Scheduler) that queries the RabbitMQ
  management API and publishes `QueueReady` and `DlqReady` custom metrics. Use them for
  the processing autoscaling policy and for the "DLQ > 0" alarm. Also note Amazon MQ
  4.2 sets default limits on connections, channels and message size; size workers accordingly.
- **Graceful shutdown**: on `SIGTERM` (scale-in, deploy) a worker finishes its current
  batch, releases the lease, writes a resume command to its outbox and acks the message
  (section 5.1 rule 8), so another worker resumes from the checkpoint without consuming the
  delivery limit. Set the ECS `stopTimeout` to 120 s (Fargate maximum).
- **Alarms** (CloudWatch -> SNS): DLQ depth, ALB 5xx, task restarts, RDS CPU and free storage, MQ memory alarm.

### 10.6 State, secrets and bootstrap

1. `infra/terraform/bootstrap` (local state, applied once by an admin) creates the
   versioned, encrypted S3 bucket for state, the GitHub OIDC identity provider and
   per-environment deploy roles.
2. One state key per environment, one bucket. State locking uses `use_lockfile = true`
   (Terraform >= 1.10). Never use Terraform workspaces to separate environments.
3. State contains secrets: restrict bucket access, enable versioning, never commit state.

### 10.7 Delivery pipeline

| Trigger | Actions | Tier |
|---|---|---|
| Pull request / push | lint, typecheck, unit tests, integration tests (Testcontainers), `docker compose build`, `terraform fmt -check`, `validate` for every env, `tflint`, `trivy config` | T2 |
| Pull request | credentialless `fmt`/`validate` (trusted manual dispatch runs credentialed `plan` under `<env>-plan` OIDC role) | T3 |
| Merge to `main` | build and push images to GHCR (tag = git SHA), `apply` **dev** | T3 |
| Tag `v*` | push images to ECR, `apply` **staging** automatically, **production** after manual approval (GitHub Environment) | T3 |

Deploy order in every environment: `terraform apply` (infrastructure) -> run the
**migration job** (one-shot: `docker run --rm` on the VPS, ECS `RunTask` on AWS) ->
roll out services. Migrations must be backward compatible (expand, then contract).
Rollback: re-apply with the previous `image_tag`.

## 11. Security

- All endpoints behind JWT (RS256), short-lived tokens, scopes such as `imports:write`, `imports:read`.
  `uploaded_by` is the `client_id`; give each person or system its own client if individual audit is needed.
- TLS everywhere outside localhost (ALB/ACM, Caddy), AMQPS to the broker, verified PostgreSQL TLS (`POSTGRES_SSL=true`, optional `POSTGRES_SSL_CA_PATH`, `rejectUnauthorized: true`) for services and `scripts/migrate.ts`, and encrypted S3.
  - **Non-local transport inventory**:
    - Public edge → CloudFront HTTPS (AWS-managed `*.cloudfront.net` certificate, or TLSv1.2_2021 with a custom-domain ACM certificate) → VPC origin → internal ALB over HTTP on the private AWS network (documented exception: the ALB has no public endpoint and accepts only CloudFront origin-facing traffic), or Caddy (VPS Let's Encrypt HTTPS).
    - Services/Migrate → RDS PostgreSQL (`POSTGRES_SSL=true` verified TLS) and Amazon MQ (`amqps://:5671`).
    - Services → Amazon S3 (HTTPS over S3 Gateway VPC endpoint) or VPS SeaweedFS (pinned `chrislusf/seaweedfs:4.59` with fail-closed identities and optional `enable_internal_tls = true` HTTPS/AMQPS/Postgres TLS via `/etc/bankrec/tls`).
    - AWS Service Connect (`import-service` → `identity-service` JWKS & `processing-service` internal errors): supports native ECS Service Connect mTLS when both `service_connect_tls_pca_arn` and `service_connect_tls_role_arn` are supplied (application containers always call local Envoy over loopback `http://`, and Envoy upgrades proxy-to-proxy network traffic to mTLS); when ACM Private CA is omitted in staging/cost-constrained accounts, private-subnet VPC traffic is restricted by per-service security groups plus `X-Internal-Token` (documented exception).
- Streaming upload with `MAX_FILE_SIZE` guardrail, magic-byte check, zip-bomb limits, per-client rate limiting.
- Least-privilege IAM and database roles (one role per schema).
- No secrets in the repository or in logs; no row content in logs; CSV formula-injection guard on exported error reports.
- Dependency scanning (Dependabot) and `trivy` on images and Terraform.

## 12. Observability and testing

- `pino` JSON logs with `correlationId = jobId`; `/health/live`, `/health/ready`;
  optional Prometheus metrics (job duration, rows/s, batch time, DLQ depth).
- **Unit tests**: row validation (every rule in 6.1), CSV and XLSX parsers (including
  numeric and date cells, multiple sheets), amount and date parsing, idempotency helpers.
  Explicit cases: unsigned amount + type, non-integer numeric XLSX amount, XLSX native date
  read as `+07:00`, `31/02/2020` rejected, leading `'` stripped from content, CSV with BOM,
  error-CSV formula-injection escaping, `uuidv5` command ids are deterministic.
- **Integration tests** (Testcontainers): the same command delivered twice, outbox
  published twice, worker killed mid-file then resumed, **resume across a sheet boundary**
  (checkpoint pair), zombie worker blocked by fencing, graceful shutdown re-enqueues without
  consuming the delivery limit, delivery limit exceeded -> DLQ -> job `FAILED`, stale
  `UPLOADING` job reaped, same `Idempotency-Key` replayed, concurrent upload of the same
  file, duplicate file confirm flow, late/out-of-order event ignored by `seq`.
- **Benchmark**: `scripts/generate-sample.ts` creates 1M-row CSV and XLSX files. Record
  duration, rows/s and peak memory in the README. Do not state numbers that were not measured.
- **Infrastructure**: `terraform validate` must pass for every environment; `plan` where
  credentials are available.

## 13. Delivery checklist (from the assignment)

- [ ] At least two services with inter-service communication (Import <-> Processing: RabbitMQ commands/events and internal HTTP).
- [ ] Solution diagrams: component diagram (section 3) and one infrastructure diagram per environment, in `docs/`.
- [ ] Runs locally with only Docker installed: `docker compose up --build` + `scripts/demo.sh`.
- [ ] README: principles and patterns applied; folder structure and key libraries; ordered steps to run locally; **full cURL commands** (token, upload, upload with `Idempotency-Key`, duplicate warning and confirm, status, errors, CSV error report, retry) with endpoint, headers and payload; idempotency design; assumptions; benchmark results.
- [ ] Unit tests (and integration tests where time allows).
- [ ] Public GitHub repository with source, docs and `infra/`; no secrets, state or `*.tfvars`.
- [ ] Reply to the invitation email with the repository link **before 28/12/2026** (internal target: end of 24/12/2026).

### Plan (23/12 – 24/12/2026: all T1 work done and submitted by the end of 24/12)

Two days, four half-day blocks. Each block ends with a working, committed state, so a slip
never leaves the repository broken. 25/12 – 27/12 is buffer and T2/T3 time only; the
assignment deadline (28/12) is not the target.

| Block | Deliverable (T1 unless noted) | Done when |
|---|---|---|
| **23/12 morning** | Monorepo scaffold (pnpm workspaces, strict TS, lint), `libs/contracts` (envelope, events, DTOs), `libs/common` (zod config, pino logging, health module), SQL migrations for `identity`, `import`, `ledger`, `docker-compose.yml` with PostgreSQL, RabbitMQ, SeaweedFS + `migrate` | `docker compose up` brings up healthy infra with migrated schemas |
| **23/12 afternoon** | Processing: CSV + XLSX streaming parsers (strategy), domain validator + **unit tests for every 6.1 rule**, batch writer (fencing update first, `COPY`, checkpoint pair), command consumer with lease, outbox relay, DLQ consumer, graceful shutdown, internal streamed errors endpoint | a 10k-row CSV and a 2-sheet XLSX land in `ledger` through a published command; unit tests green |
| **24/12 morning** | Import: busboy -> S3 with SHA-256, jobs + CAS transitions, Idempotency-Key, duplicate / confirm / cancel / retry, outbox, inbox + event consumer with `seq`, reaper, error report proxy (JSON + CSV). Identity: client credentials, RS256, JWKS, scopes, seeded demo client; auth guard in `libs/common`. All three apps added to compose | `docker compose up --build` + manual cURL: token -> upload -> `COMPLETED_WITH_ERRORS` -> error CSV |
| **24/12 afternoon** | Integration tests (priority subset below), `scripts/demo.sh`, `generate-sample.ts` + 1M-row CSV and XLSX benchmark (measured numbers only), README (principles, structure, libraries, run steps, full cURL, idempotency, assumptions, benchmark), Mermaid component + environment diagrams; push the public repo and **send the repository link** | delivery checklist above ticked |

Integration tests that must be done on 24/12 (the rest of section 12 moves to the buffer):
1. the same command delivered twice -> rows written once;
2. worker killed mid-file, resumed **across a sheet boundary** -> no gap, no duplicate;
3. zombie worker blocked by fencing;
4. same `Idempotency-Key` replayed -> original job, `Idempotent-Replayed: true`;
5. duplicate file -> `AWAITING_CONFIRMATION` -> confirm -> new import.

Out-of-order events (`seq`) and uuidv5 determinism are covered by **unit** tests on 23/12.

Buffer 25/12 – 27/12 (optional, in this order): remaining integration tests (DLQ -> `FAILED`,
reaper, graceful shutdown, concurrent upload of the same file) -> PR CI (T2) -> Terraform
`runtime_docker` + `envs/local` (T2) -> AWS modules + `validate` (T2) -> T3 items. Each item
is a separate commit; the submitted link stays valid because `main` is always runnable.

Cut order if a block overruns on 23–24/12: Prometheus metrics -> XLSX benchmark (keep CSV)
-> environment diagrams for dev/staging/production (keep component + local) -> integration
tests 4–5 (keep 1–3). Never cut: row validation unit tests, idempotency layers, the README,
the cURL flow or the one-command local run.

## 14. Open items

- Region and data-residency requirement for AWS.
- Expected maximum file size, to decide if a presigned multipart upload is needed.
- Whether individual bank employees need their own API clients (audit granularity).
- Retention period for source files and error rows (assumed 90 days).
- How Excel files are produced upstream: if amount columns are text-formatted, the numeric
  amount ambiguity in section 2 disappears.
- Whether an unsigned amount should be accepted (assumed yes, sign from `type`) or rejected.
