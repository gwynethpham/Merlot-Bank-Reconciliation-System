---
feature: "p5-buffer-tests-ci-terraform"
title: "Phase 5 — Buffer: Remaining Integration Tests, PR CI & Terraform (P5-01..P5-04)"
status: "approved"
created_at: "2026-12-23"
source_type: "clickup"
source_id: "1100320000234984"
source_url: "https://app.clickup.com/1100320000031059/v/l/li/1100320000234984"
security_signals: ["auth", "public_api"]
change_type: "feature"
---

# Specification: Phase 5 — Buffer: Remaining Integration Tests, PR CI & Terraform (P5-01..P5-04)

## 1. Problem & Goal

- **Problem**: All T1 deliverables (Phases 1–4) are implemented and verified, but T2 buffer items from `docs/instruction.md` (§10, §11, §12, §13) remain unbuilt:
  1. Six §12 integration scenarios (DLQ delivery-limit exceeded, stale `UPLOADING` reaper, graceful shutdown without consuming delivery limit, concurrent upload of identical files, outbox published twice, late/out-of-order `seq` event ignored) do not yet have live Testcontainers coverage (`P5-01`).
  2. There is no GitHub Actions PR CI workflow or Dependabot configuration enforcing lint, typecheck, unit/Testcontainers integration tests, `docker compose build`, Trivy scans, and Terraform validation (`P5-02`).
  3. Path B developer IaC (`infra/terraform/modules/runtime_docker` + `infra/terraform/envs/local`) referenced in `Makefile` and §10.3 does not exist yet (`P5-03`).
  4. AWS IaC modules (`aws_network`, `aws_data`, `aws_app`, `aws_stack`) and `envs/staging` + `envs/production` roots (§10.5–§10.6) do not exist yet (`P5-04`).
- **Goal**: Deliver all four T2 Phase 5 ClickUp tickets (`P5-01`..`P5-04`) cleanly without weakening any Phase 1–4 idempotency or security invariant, verified by live Testcontainers tests, local `terraform fmt -check` + `terraform init -backend=false && terraform validate` across all environments, and live `docker compose build`.
- **Target Users / Callers**: Developers running Path B local infra (`make infra-up`), CI runners validating PRs/pushes, and platform engineers reviewing AWS Terraform modules.

## 2. Scope & Non-Goals

### In Scope
- **P5-01 (`z8qgvcru27`)**: Testcontainers integration test suite (`tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts`, reusing `tests/p4-verification/testcontainers-env.ts`) covering all 6 remaining §12 scenarios:
  1. Delivery limit exceeded (`x-delivery-limit = 3`) → dead-lettered to `import.commands.dlq` → `DlqConsumer` marks job `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) and updates `import.jobs` to `FAILED`.
  2. Stale `UPLOADING` job reaped by `ImportReaperJob` → job marked `FAILED` (`UPLOAD_ABORTED`) and partial S3 object deleted.
  3. Graceful shutdown (`SIGTERM` / `shouldStop() => true`) mid-file → worker commits current batch, releases lease, enqueues deterministic resume command to `ledger.outbox`, and **acks** the original command (does not consume `x-delivery-limit`), allowing a second worker to resume from checkpoint and finish `COMPLETED` with zero duplicates or gaps.
  4. Concurrent upload of the same file (two simultaneous `POST /v1/imports` with distinct `Idempotency-Key`s) → serialized by `pg_advisory_xact_lock`, yielding one `202 QUEUED` and one `201 AWAITING_CONFIRMATION`.
  5. Outbox published twice (identical `messageId` delivered twice to `import.events.q`) → `import.inbox` PK deduplicates second delivery; state applied once.
  6. Late / out-of-order event ignored by `seq` guard (`seq <= last_event_seq`) → lower-seq progress event with a new `messageId` is recorded in inbox but does not overwrite higher-seq terminal/progress state on `import.jobs`.
- **P5-02 (`z8qgvcru28`)**:
  - `.github/workflows/ci.yml`: Runs on `pull_request` and `push` (`main`, `develop`) with least-privilege `permissions: contents: read`; jobs covering `pnpm install` (frozen lockfile + store cache), `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm test:unit`, Testcontainers integration tests (`pnpm test:testcontainers`), `docker compose build` + Trivy image scan (§11), and Terraform checks (`terraform fmt -check -recursive`, `terraform init -backend=false && terraform validate` for `local`/`staging`/`production`, `tflint`, and `trivy config`).
  - `.github/dependabot.yml`: Weekly automated updates for `npm` (pnpm), `github-actions`, `docker`, and `terraform`.
- **P5-03 (`z8qgvcru29`)**:
  - `infra/terraform/modules/runtime_docker/`: `kreuzwerker/docker ~> 3.0` module creating isolated Docker network, PostgreSQL 18 (`/var/lib/postgresql`), RabbitMQ 4.2-management (mounting `docker/rabbitmq/rabbitmq.conf` to `/etc/rabbitmq/conf.d/20-bankrec.conf:ro` for `consumer_timeout` parity with `docker-compose.yml`), SeaweedFS (`server -s3 -dir=/data -s3.port=8333`), optional app containers (`for_each` when `run_apps_in_containers = true`), and optional Caddy reverse proxy (`enable_tls = true`). Ports bound to `var.bind_ip` (default `127.0.0.1`).
  - `infra/terraform/envs/local/`: Local backend (`terraform.tfstate`, git-ignored), `main.tf`, `variables.tf`, `outputs.tf`, `terraform.tfvars.example` (matching `.env.example` ports & local passwords, zero real secrets).
  - Verify `Makefile` `infra-up`, `infra-down`, `migrate` targets align with `infra/terraform/envs/local`.
- **P5-04 (`z8qgvcru2a`)**:
  - `infra/terraform/modules/aws_network/`: VPC, public/app/data subnets across AZs, NAT Gateway (`single` | `per_az`), S3 Gateway VPC Endpoint, least-privilege Security Groups (ALB → import/identity, import → processing internal HTTP, services → RDS 5432 & MQ 5671; RDS/MQ never public).
  - `infra/terraform/modules/aws_data/`: RDS PostgreSQL 18 (`storage_encrypted = true`, `manage_master_user_password = true`, `publicly_accessible = false`, configurable `multi_az`, `backup_retention_period`, `deletion_protection`), Amazon MQ RabbitMQ 4.2 (`SINGLE_INSTANCE` | `CLUSTER_MULTI_AZ`, `mq.m7g.*`, `publicly_accessible = false`, random password in Secrets Manager), S3 imports bucket (public access block, KMS SSE, configurable versioning, lifecycle rule aborting incomplete multipart uploads after 7 days & expiring/transitioning old imports), Secrets Manager entries for MQ password, JWT signing key, and internal API token.
  - `infra/terraform/modules/aws_app/`: ECR repos (immutable tags, KMS, scan on push, lifecycle), ECS Fargate cluster & 3 services (`identity-service`, `import-service`, `processing-service` with `stopTimeout = 120` s and Service Connect / Cloud Map internal namespace for `import → processing` HTTP), one-shot migration task definition, ALB + HTTPS listener (ACM) + HTTP→HTTPS redirect with raised `idle_timeout` (`3600` s), least-privilege IAM execution & per-service task roles (`import`: `s3:PutObject`/`GetObject`/`DeleteObject` on `imports/*`; `processing`: `s3:GetObject` on `imports/*`), autoscaling (`processing_min`..`processing_max`), KMS-encrypted CloudWatch log groups with retention.
  - `infra/terraform/modules/aws_stack/`: Composes `aws_network`, `aws_data`, `aws_app` exposing the exact §10.5 interface.
  - `infra/terraform/envs/staging/` and `infra/terraform/envs/production/`: `hashicorp/aws ~> 6.0`, S3 backend with `encrypt = true` and `use_lockfile = true`, `default_tags`, exact §10.5 variable table differences, `terraform.tfvars.example` (placeholder values only; no real hostnames, account IDs, or secrets).

### Out of Scope (Non-Goals)
- Applying AWS Terraform (`terraform apply` on staging/production) — explicitly validate-only (§10.5).
- `infra/terraform/envs/dev` (VPS), `infra/terraform/bootstrap`, `infra/terraform/modules/aws_queue_metrics`, WAF, CloudWatch alarms, and CD deploy pipelines (`plan`/`apply` workflows) — all T3 (Phase 6).
- Modifying application runtime business logic or database migrations (unless a genuine bug is surfaced by P5-01 tests).

### Scope → AC Traceability
| In Scope Item | Covered by ACs |
| ------------- | -------------- |
| P5-01: DLQ delivery limit exceeded → job FAILED | AC-1 |
| P5-01: Stale UPLOADING job reaped + S3 object deleted | AC-2 |
| P5-01: Graceful shutdown re-enqueues without consuming delivery limit | AC-3 |
| P5-01: Concurrent upload of same file → 1 QUEUED + 1 AWAITING_CONFIRMATION | AC-4 |
| P5-01: Outbox published twice → applied once via inbox PK | AC-5 |
| P5-01: Late / out-of-order event ignored by `seq` guard | AC-6 |
| P5-02: GitHub Actions PR CI workflow & Dependabot config | AC-7, AC-8 |
| P5-03: `runtime_docker` module & `envs/local` (Path B) | AC-9, AC-10 |
| P5-04: AWS Terraform modules & `envs/staging` + `envs/production` (validate only) | AC-11, AC-12, AC-13 |

## 3. Codebase Anchor & Contracts

### Affected Modules / Files
- `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` — new Testcontainers integration suite reusing `tests/p4-verification/testcontainers-env.ts`
- `.github/workflows/ci.yml` — PR / push CI workflow (§10.7)
- `.github/dependabot.yml` — automated dependency update config (§11)
- `infra/terraform/modules/runtime_docker/{versions,variables,main,outputs}.tf` — Docker runtime module (§10.3)
- `infra/terraform/envs/local/{main,variables,outputs}.tf` + `terraform.tfvars.example` — Path B local environment (§10.3)
- `infra/terraform/modules/aws_network/{versions,variables,main,outputs}.tf` — AWS VPC, subnets, NAT, S3 endpoint, SGs (§10.5)
- `infra/terraform/modules/aws_data/{versions,variables,main,outputs}.tf` — RDS PG 18, Amazon MQ RabbitMQ 4.2, S3 bucket, Secrets Manager (§10.5)
- `infra/terraform/modules/aws_app/{versions,variables,main,outputs}.tf` — ECR, ECS Fargate, Service Connect, ALB, IAM, autoscaling, logs (§10.5)
- `infra/terraform/modules/aws_stack/{versions,variables,main,outputs}.tf` — Stack composition matching §10.5 root call
- `infra/terraform/envs/staging/{main,variables,outputs}.tf` + `terraform.tfvars.example` — Staging root (§10.5)
- `infra/terraform/envs/production/{main,variables,outputs}.tf` + `terraform.tfvars.example` — Production root (§10.5)

### Contracts
- **P5-01 Tests**: Reuse `startTestcontainersStack()` from `tests/p4-verification/testcontainers-env.ts`. Zero changes to existing production HTTP/AMQP/SQL contracts.
- **P5-02 CI**: Standard GitHub Actions YAML; `permissions: { contents: read }`; Node 24 + pnpm 10/12 (matching `engines.node >= 24`); Terraform `>= 1.10`.
- **P5-03 Terraform (`runtime_docker` + `envs/local`)**:
  - `required_version = ">= 1.10"`, `kreuzwerker/docker ~> 3.0`.
  - Ports default to `5432`, `5672`, `15672`, `8333` bound to `127.0.0.1` (`var.bind_ip`).
  - Images: `postgres:18`, `rabbitmq:4.2-management`, `chrislusf/seaweedfs:latest` (parity with `docker-compose.yml`).
  - Sensitive inputs (`postgres_password`, `rabbitmq_password`, `s3_access_key`, `s3_secret_key`) marked `sensitive = true` with no hardcoded secret defaults in module variables.
- **P5-04 Terraform (`aws_*` + `staging`/`production`)**:
  - `required_version = ">= 1.10"`, `hashicorp/aws ~> 6.0`, `hashicorp/random ~> 3.6`.
  - Backend: `s3` with `encrypt = true`, `use_lockfile = true`, placeholder bucket `bankrec-tfstate-<account-id>` and distinct state keys (`staging/terraform.tfstate`, `production/terraform.tfstate`).
  - Exact §10.5 staging vs production settings (`nat_gateway_mode`, `db_instance_class`, `db_multi_az`, `db_backup_days`, `deletion_protection`, `mq_deployment_mode`, `mq_instance_type`, `processing_min`, `processing_max`, `s3_versioning`, `enable_waf`).
  - `aws_network` validates `nat_gateway_mode` ∈ `["single", "per_az"]`; `aws_data` validates `mq_deployment_mode` ∈ `["SINGLE_INSTANCE", "CLUSTER_MULTI_AZ"]`.

## 4. Acceptance Criteria

### AC-1: Delivery Limit Exceeded → DLQ → Job FAILED (P5-01)
- **Given**: A live Testcontainers stack with `import.jobs` containing a `QUEUED` job, a `ProcessCommandConsumer` whose processing throws a transient error (triggering `nack(requeue=true)`), and `DlqConsumer` + `OutboxRelay` + `ImportEventsConsumer` running.
- **When**: A `import.process.requested` command is published to `import.commands.q` (quorum queue with `x-delivery-limit: 3`).
- **Then**: After 3 failed deliveries, RabbitMQ dead-letters the command to `import.commands.dlq`; `DlqConsumer` marks `ledger.processing_jobs.status = 'FAILED'` with `failure_reason = 'DELIVERY_LIMIT_EXCEEDED'`, emits `import.process.failed`, and `import.jobs.status` transitions to `'FAILED'` with `failure_reason = 'DELIVERY_LIMIT_EXCEEDED'`.

### AC-2: Stale UPLOADING Job Reaped + Partial S3 Object Deleted (P5-01)
- **Given**: A job in `import.jobs` stuck in `status = 'UPLOADING'` with `created_at` older than `uploadTimeoutMs` and a corresponding partial object uploaded to SeaweedFS S3 at `storage_key`.
- **When**: `ImportReaperJob.runOnce()` executes.
- **Then**: `reapedUploadingCount === 1`, `deletedObjectsCount === 1`, `import.jobs.status === 'FAILED'` with `failure_reason === 'UPLOAD_ABORTED'`, and `HeadObject` on `storage_key` returns not-found (object deleted).

### AC-3: Graceful Shutdown Re-Enqueues Without Consuming Delivery Limit (P5-01)
- **Given**: A 6-row CSV uploaded to S3 and Worker 1 running `ProcessCommandConsumer` with `batchSize = 2` and `shouldStop()` returning `true` immediately after Batch 1 commits.
- **When**: The command is delivered to Worker 1, Worker 1 stops, `ledger.outbox` relays the resume command, and Worker 2 consumes from `import.commands.q`.
- **Then**: Worker 1 commits rows `1:2..1:3`, sets `locked_by = NULL`, writes a deterministic resume command (`attempt = 1`) into `ledger.outbox`, and ACKs the original message (DLQ stays empty: 0 messages); Worker 2 resumes from `(1, 3)` and finishes `COMPLETED` with all 6 rows written exactly once (no gaps, no duplicates).

### AC-4: Concurrent Upload of Identical File Serialized by Advisory Lock (P5-01)
- **Given**: A valid JWT with `imports:write imports:read` and an identical CSV payload never uploaded before.
- **When**: Two `POST /v1/imports` requests with distinct `Idempotency-Key` headers are fired simultaneously via `Promise.all`.
- **Then**: Exactly one response returns HTTP `202` (`status: "QUEUED"`) and the other returns HTTP `201` (`status: "AWAITING_CONFIRMATION"`, with `duplicateOf.jobId` pointing to the `QUEUED` job).

### AC-5: Outbox Published Twice → Applied Once via Import Inbox (P5-01)
- **Given**: A `QUEUED` job in `import.jobs` and a `import.process.completed` event envelope with a specific `messageId`.
- **When**: The exact same event envelope is published twice to `bankrec.events` (simulating outbox relay crash after publish before marking `published_at`).
- **Then**: `import.inbox` contains exactly 1 row for `messageId`, `import.jobs` transitions once to `COMPLETED` with the expected counts, and the second delivery is deduplicated without error or double-application.

### AC-6: Late / Out-of-Order Event Ignored by `seq` Guard (P5-01)
- **Given**: An `import.jobs` record already updated to `COMPLETED` at `last_event_seq = 1000010` (`valid_rows = 5, invalid_rows = 0`).
- **When**: A late `import.process.progressed` event with a **new** `messageId` and lower `seq = 1000002` (`validRows = 2, invalidRows = 0`) is published to `bankrec.events` and consumed by `ImportEventsConsumer`.
- **Then**: The new `messageId` is recorded in `import.inbox`, but `import.jobs` retains `status = 'COMPLETED'`, `last_event_seq = 1000010`, and `valid_rows = 5` (stale event ignored).

### AC-7: GitHub Actions PR CI Workflow Valid & Complete (P5-02)
- **Given**: `.github/workflows/ci.yml` in the repository.
- **When**: Inspected and parsed as YAML.
- **Then**: It triggers on `pull_request` and `push` (`main`, `develop`), declares minimal `permissions: { contents: read }`, and defines jobs for Node quality (`pnpm lint`, `pnpm typecheck`, `pnpm format:check`, `pnpm test:unit`), Testcontainers integration (`pnpm test:testcontainers`), Docker build + Trivy image scan, and Terraform (`terraform fmt -check -recursive`, `init -backend=false && validate` for `local`/`staging`/`production`, `tflint`, `trivy config`).

### AC-8: Dependabot Configuration Valid (P5-02)
- **Given**: `.github/dependabot.yml` in the repository.
- **When**: Inspected and parsed as YAML.
- **Then**: It uses `version: 2` and configures weekly update schedules for `npm`, `github-actions`, `docker`, and `terraform` ecosystems.

### AC-9: Terraform `runtime_docker` + `envs/local` Formatting & Validation (P5-03)
- **Given**: `infra/terraform/modules/runtime_docker` and `infra/terraform/envs/local` (including `terraform.tfvars.example`).
- **When**: Running `terraform fmt -check -recursive infra/terraform/modules/runtime_docker infra/terraform/envs/local` and `terraform -chdir=infra/terraform/envs/local init -backend=false && terraform -chdir=infra/terraform/envs/local validate`.
- **Then**: Both exit with code `0`; `runtime_docker` binds ports to `var.bind_ip` (default `127.0.0.1`), mounts `docker/rabbitmq/rabbitmq.conf` for `consumer_timeout` parity, uses `postgres:18`, `rabbitmq:4.2-management`, `chrislusf/seaweedfs:latest`, and supports `run_apps_in_containers` (`for_each`) and `enable_tls` (Caddy).

### AC-10: Invalid Input Guard on `runtime_docker` & Security Hygiene (P5-03)
- **Given**: `infra/terraform/modules/runtime_docker/variables.tf` and `infra/terraform/envs/local/`.
- **When**: Inspecting variable definitions and repository state.
- **Then**: All credential variables are `sensitive = true` with no hardcoded production secrets; `enable_tls = true` validates `domain` is non-empty (or precondition); no `.tfstate` or `.tfvars` (except `*.tfvars.example`) is tracked in git.

### AC-11: Terraform AWS Modules & `envs/staging` Validation (P5-04)
- **Given**: `infra/terraform/modules/{aws_network,aws_data,aws_app,aws_stack}` and `infra/terraform/envs/staging`.
- **When**: Running `terraform fmt -check -recursive infra/terraform` and `terraform -chdir=infra/terraform/envs/staging init -backend=false && terraform -chdir=infra/terraform/envs/staging validate`.
- **Then**: Both exit with code `0`; staging uses `nat_gateway_mode = "single"`, `db_instance_class = "db.t4g.medium"`, `db_multi_az = false`, `db_backup_days = 7`, `deletion_protection = false`, `mq_deployment_mode = "SINGLE_INSTANCE"`, `mq_instance_type = "mq.m7g.medium"`, `processing_min = 1`, `processing_max = 3`, `s3_versioning = false`, `enable_waf = false`.

### AC-12: Terraform `envs/production` Validation & Variable Table Parity (P5-04)
- **Given**: `infra/terraform/envs/production`.
- **When**: Running `terraform -chdir=infra/terraform/envs/production init -backend=false && terraform -chdir=infra/terraform/envs/production validate`.
- **Then**: Exit code `0`; production uses `nat_gateway_mode = "per_az"`, `db_instance_class = "db.m7g.large"`, `db_multi_az = true`, `db_backup_days = 35`, `deletion_protection = true`, `mq_deployment_mode = "CLUSTER_MULTI_AZ"`, `mq_instance_type = "mq.m7g.large"`, `processing_min = 2`, `processing_max = 10`, `s3_versioning = true`, `enable_waf = true`, and S3 backend with `encrypt = true` and `use_lockfile = true`.

### AC-13: AWS Security & Architecture Invariants (P5-04)
- **Given**: The `aws_network`, `aws_data`, and `aws_app` Terraform modules.
- **When**: Audited for security controls and variable validation rules.
- **Then**:
  - RDS and Amazon MQ have `publicly_accessible = false` and reside exclusively in private data subnets with SG ingress restricted to app SGs (ports 5432 and 5671).
  - S3 Gateway VPC endpoint is attached to private route tables; imports bucket has all 4 Public Access Block settings `true`, KMS encryption, and 7-day abort-incomplete-multipart lifecycle rule.
  - ALB exposes HTTPS (443, ACM) with HTTP (80) → HTTPS redirect and `idle_timeout = 3600` (configurable up to 4000).
  - `processing-service` has `stopTimeout = 120` s, has no public ALB target group, and is reachable from `import-service` only over internal Service Connect / Cloud Map on port 3003.
  - IAM task roles enforce least privilege (`import`: S3 Put/Get/Delete on `imports/*`; `processing`: S3 Get on `imports/*`).
  - Input validation blocks reject invalid `nat_gateway_mode`, `mq_deployment_mode`, and out-of-range `alb_idle_timeout`.

## 5. Verification Matrix

| AC ID | Scenario Summary | Test Layer | Target Test File / Command | Expected Assertion |
| ----- | ---------------- | ---------- | -------------------------- | ------------------ |
| AC-1  | Delivery limit exceeded → DLQ → FAILED | `integration` | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | `import.jobs.status === 'FAILED'` & `failure_reason === 'DELIVERY_LIMIT_EXCEEDED'` |
| AC-2  | Stale UPLOADING reaped & S3 deleted | `integration` | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | `reapedUploadingCount === 1`, `status === 'FAILED'`, S3 object 404 |
| AC-3  | Graceful shutdown without DLQ / delivery limit burn | `integration` | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | Resume command in outbox, 0 DLQ msgs, 6/6 rows written once |
| AC-4  | Concurrent upload of identical file | `integration` | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | 1x `202 QUEUED`, 1x `201 AWAITING_CONFIRMATION` |
| AC-5  | Outbox double-publish deduplicated by inbox | `integration` | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | 1 row in `import.inbox`, job `COMPLETED` once |
| AC-6  | Late lower-seq event ignored | `integration` | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | Job remains `COMPLETED` at higher `last_event_seq` |
| AC-7  | CI YAML valid & all §10.7 checks present | `cli` / `unit` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | YAML parses; required jobs/steps/permissions asserted |
| AC-8  | Dependabot YAML valid | `unit` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | `version: 2`, 4 ecosystems (`npm`, `github-actions`, `docker`, `terraform`) |
| AC-9  | `runtime_docker` + `envs/local` fmt & validate | `cli` | `terraform fmt -check -recursive` + `terraform -chdir=infra/terraform/envs/local init -backend=false && validate` | Exit code 0; parity assertions in `ci-and-terraform-config.spec.ts` |
| AC-10 | `runtime_docker` sensitive vars & validation | `unit` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | `sensitive = true`, `bind_ip` default `127.0.0.1`, no secrets committed |
| AC-11 | AWS modules + `envs/staging` validate | `cli` | `terraform -chdir=infra/terraform/envs/staging init -backend=false && validate` | Exit code 0; staging variable values match §10.5 |
| AC-12 | `envs/production` validate & §10.5 parity | `cli` | `terraform -chdir=infra/terraform/envs/production init -backend=false && validate` | Exit code 0; production variable values + `use_lockfile = true` |
| AC-13 | AWS security & isolation invariants | `unit` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | RDS/MQ private, S3 endpoint, Public Access Block, stopTimeout 120, least-privilege IAM |

## 6. Assumptions & Constraints

### Assumptions
| ID | Assumption | Impact (`high`/`low`) | Basis (codebase evidence or user decision) | Decided By (`auto`/`user`) |
| -- | ---------- | --------------------- | ------------------------------------------ | -------------------------- |
| A-1 | Place P5-01 integration tests in `tests/p5-buffer/` reusing `tests/p4-verification/testcontainers-env.ts` | low | Matches existing `tests/p1-foundation`..`tests/p4-verification` layout in `jest.config.ts` | auto |
| A-2 | Add `tests/p5-buffer/ci-and-terraform-config.spec.ts` as a fast unit/static test guarding CI YAML, Dependabot, and Terraform invariants so `pnpm test:unit` also verifies AC-7..AC-13 | low | Jest already runs `tests/**/*.spec.ts`; gives deterministic red→green verification | auto |
| A-3 | Local host has `terraform` v1.17.2 installed, while `tflint` and `trivy` are not installed locally; CI installs and runs both `tflint` and `trivy`, while locally we run `terraform fmt -check`, `terraform validate`, `docker compose build`, and static security checks | low | Verified toolchain via `command -v`; CI will execute `tflint` and `trivy` on GitHub runners | auto |
| A-4 | In `aws_app`, `import-service` task role includes `s3:DeleteObject` in addition to `s3:PutObject`/`s3:GetObject` on `imports/*` because `ImportReaperJob` deletes abandoned partial uploads (`apps/import-service/src/interface/jobs/reaper.ts:101`) | low | Codebase evidence (`reaper.ts`) | auto |
| A-5 | `terraform init -backend=false` in `envs/local`, `envs/staging`, `envs/production` requires downloading provider schemas from Terraform Registry (network available on host and CI) | low | Verified `terraform` v1.17.2 available | auto |

### Constraints
- Do NOT run `terraform apply` on AWS (`staging` or `production`).
- Do NOT commit `.terraform/`, `.terraform.lock.hcl`? Wait — check `.gitignore`: `.terraform/` is ignored; `.terraform.lock.hcl` is fine or can be excluded if only running `init -backend=false` — let's keep `.terraform.lock.hcl` untracked or remove after validation unless needed (actually `.terraform.lock.hcl` from `init -backend=false` on macOS only locks `darwin_arm64` hashes, which would BREAK `linux_amd64` CI runners! Therefore we MUST NOT commit macOS-only `.terraform.lock.hcl` files, and we will clean up `.terraform/` and `.terraform.lock.hcl` after validation).
- Never commit secrets, `*.tfstate*`, `*.tfvars` (only `*.tfvars.example`), or real hostnames.
- Keep `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test:unit`, and `pnpm test:integration` green with zero suppressions.

## 7. Spec Lint

| # | Check | Result | Note |
| - | ----- | ------ | ---- |
| L1 | Scope → AC traceability complete | PASS | All 4 tickets (P5-01..P5-04) mapped to AC-1..AC-13 |
| L2 | Every Then is concrete & observable | PASS | Exact HTTP codes, DB statuses, row counts, CLI exit codes, HCL/YAML properties |
| L3 | Error/unauthorized ACs per entry point | PASS | AC-1 (failure/DLQ), AC-2 (stale upload failure), AC-6 (stale event rejection), AC-10 & AC-13 (Terraform variable validation & security boundaries) |
| L4 | Reproduction AC (bugfix) | N/A | Change type is `feature` |
| L5 | Preservation ACs (behavior change) | N/A | Additive tests, CI, and IaC; existing suites serve as regression baseline |
| L6 | Every AC in Verification Matrix | PASS | AC-1..AC-13 all mapped with test layer, file/command, and assertion |
| L7 | Contracts testable without guessing | PASS | Exact schemas, ports, variable names, and §10.5 values specified |
| L8 | `security_signals` checked | PASS | Set to `["auth", "public_api"]` (triggers `tp-security-review` in Stage 5) |
| L9 | No AC conflicts with scope/other ACs | PASS | T3 items (`envs/dev`, `bootstrap`, `aws_queue_metrics`, WAF rules) explicitly excluded |
| L10 | No undecided high-impact assumption | PASS | 5 low-impact assumptions only; 0 high-impact |
