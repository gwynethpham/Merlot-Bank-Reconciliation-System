# Execution Plan: Phase 5 — Buffer: Tests, CI & Terraform (P5-01..P5-04)

## Traceability Matrix

| Task | Wave | Ticket | File Scope | ACs Served | Verification Command |
| ---- | ---- | ------ | ---------- | ---------- | -------------------- |
| T1 | 1 | P5-01 | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | AC-1, AC-2, AC-3, AC-4, AC-5, AC-6 | `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts --runInBand` |
| T2 | 1 | P5-02 | `.github/workflows/ci.yml`, `.github/dependabot.yml` | AC-7, AC-8 | `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p5-buffer/ci-and-terraform-config.spec.ts` |
| T3 | 2 | P5-03 | `infra/terraform/modules/runtime_docker/**`, `infra/terraform/envs/local/**` | AC-9, AC-10 | `terraform fmt -check -recursive infra/terraform && terraform -chdir=infra/terraform/envs/local init -backend=false && terraform -chdir=infra/terraform/envs/local validate` |
| T4 | 2 | P5-04 | `infra/terraform/modules/aws_{network,data,app,stack}/**`, `infra/terraform/envs/{staging,production}/**` | AC-11, AC-12, AC-13 | `terraform fmt -check -recursive infra/terraform && terraform -chdir=infra/terraform/envs/staging init -backend=false && terraform -chdir=infra/terraform/envs/staging validate && terraform -chdir=infra/terraform/envs/production init -backend=false && terraform -chdir=infra/terraform/envs/production validate` |
| T5 | 3 | P5-02..04 | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | AC-7..AC-13 | `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p5-buffer/ci-and-terraform-config.spec.ts` |

## Task Details

### T1 — Remaining §12 Testcontainers Integration Suite (P5-01)
- **Goal**: Implement live Testcontainers integration tests for all 6 remaining §12 scenarios.
- **Context**: Completes §12 test coverage reusing `tests/p4-verification/testcontainers-env.ts`.
- **Requirements**:
  - AC-1: Publish command whose `ObjectReader` fails transiently for that jobId; verify 3 deliveries → `import.commands.dlq` → `DlqConsumer` marks `ledger.processing_jobs` and `import.jobs` `FAILED` (`DELIVERY_LIMIT_EXCEEDED`).
  - AC-2: Insert stale `UPLOADING` job + S3 partial object; run `ImportReaperJob.runOnce()`; verify `FAILED` (`UPLOAD_ABORTED`) and S3 object deleted.
  - AC-3: Process 6-row CSV with `batchSize = 2`, flip `shouldStop = true` after batch 1; verify Worker 1 ACKs, writes resume command to `ledger.outbox`, 0 DLQ messages, Worker 2 completes all 6 rows with no gap/duplicate.
  - AC-4: Send 2 concurrent `POST /v1/imports` with identical CSV and distinct `Idempotency-Key`s via `Promise.all`; verify 1x `202 QUEUED` and 1x `201 AWAITING_CONFIRMATION`.
  - AC-5: Publish identical `import.process.completed` envelope twice to `bankrec.events`; verify 1 `import.inbox` row and single application.
  - AC-6: Publish lower-`seq` `import.process.progressed` event with fresh `messageId` after job is already `COMPLETED`; verify job stays `COMPLETED` at higher `last_event_seq`.
- **Implementation Hints**: Follow `tests/p4-verification/priority-subset.testcontainers.integration.spec.ts`; wire `DlqConsumer`, `HandleDlqUseCase`, `ImportReaperJob`, `S3ObjectStorageAdapter`, `PostgresImportJobRepository`.
- **Constraints**: Do not weaken production code or change existing P1–P4 tests. Stay within `tests/p5-buffer/`.
- **Acceptance Criteria**:
  - [ ] All 6 scenarios pass against live Testcontainers (Postgres 18, RabbitMQ 4.2, SeaweedFS)
  - [ ] Typecheck and lint pass with zero suppressions
- **Verification Steps**:
  - `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts --runInBand`

### T2 — GitHub Actions PR CI Pipeline & Dependabot (P5-02)
- **Goal**: Add `.github/workflows/ci.yml` and `.github/dependabot.yml` matching §10.7 and §11.
- **Context**: Automated quality, Testcontainers, Docker/Trivy, and Terraform validation on every PR and push.
- **Requirements**:
  - Minimal workflow permissions (`contents: read`), concurrency cancel-in-progress for PRs.
  - Jobs: `quality` (pnpm install, build, lint, typecheck, format:check, unit tests), `integration` (Testcontainers suite on `ubuntu-latest`), `docker` (`docker compose build` with dummy `.env` + Trivy image scans for the 3 app images), `terraform` (`terraform fmt -check -recursive`, `init -backend=false && validate` for `local`/`staging`/`production`, `tflint`, `trivy config`).
  - `.github/dependabot.yml` covering `npm`, `github-actions`, `docker`, `terraform` weekly.
- **Implementation Hints**: Pin GitHub Actions to major versions (`actions/checkout@v4`, `pnpm/action-setup@v4`, `actions/setup-node@v4`, `hashicorp/setup-terraform@v3`, `terraform-linters/setup-tflint@v4`, `aquasecurity/trivy-action@0.30.0`).
- **Constraints**: Do not include `apply` or cloud credentials (T3).
- **Acceptance Criteria**:
  - [ ] Workflow covers every §10.7 T2 check
  - [ ] Dependabot covers npm, github-actions, docker, terraform
- **Verification Steps**:
  - Static YAML validation & assertions in `tests/p5-buffer/ci-and-terraform-config.spec.ts`

### T3 — Terraform `runtime_docker` Module + `envs/local` (P5-03)
- **Goal**: Author `infra/terraform/modules/runtime_docker` and `infra/terraform/envs/local` for Path B local development (§10.3).
- **Context**: Enables `make infra-up && make migrate && pnpm start:dev`.
- **Requirements**:
  - `kreuzwerker/docker ~> 3.0`, `required_version = ">= 1.10"`.
  - Resources: `docker_network`, `postgres:18` (`/var/lib/postgresql`), `rabbitmq:4.2-management` (mounting `docker/rabbitmq/rabbitmq.conf` → `/etc/rabbitmq/conf.d/20-bankrec.conf:ro`), `chrislusf/seaweedfs:latest` (`server -s3 -dir=/data -s3.port=8333`), optional `docker_container.app` (`for_each` when `run_apps_in_containers = true`), optional Caddy (`enable_tls = true`).
  - All backing-service ports bound to `var.bind_ip` (default `127.0.0.1`).
  - `envs/local` uses local backend (`terraform.tfstate`), `terraform.tfvars.example` aligned with `.env.example`.
- **Implementation Hints**: Follow §10.3 snippets and `docker-compose.yml` env/healthcheck parity.
- **Constraints**: Mark all passwords/secrets `sensitive = true`; never commit `terraform.tfvars` or `.tfstate`.
- **Acceptance Criteria**:
  - [ ] `terraform fmt -check -recursive` passes
  - [ ] `terraform -chdir=infra/terraform/envs/local init -backend=false && validate` passes
- **Verification Steps**:
  - `terraform fmt -check -recursive infra/terraform/modules/runtime_docker infra/terraform/envs/local`
  - `terraform -chdir=infra/terraform/envs/local init -backend=false && terraform -chdir=infra/terraform/envs/local validate`

### T4 — Terraform AWS Modules + `envs/staging` & `envs/production` (P5-04)
- **Goal**: Author `aws_network`, `aws_data`, `aws_app`, `aws_stack`, `envs/staging`, and `envs/production` passing `terraform validate` (§10.5–§10.6).
- **Context**: Production-grade AWS IaC blueprint without applying to AWS.
- **Requirements**:
  - `hashicorp/aws ~> 6.0`, `hashicorp/random ~> 3.6`, `required_version = ">= 1.10"`.
  - `aws_network`: VPC, 2–3 AZ public/app/data subnets, NAT (`single` | `per_az`), S3 Gateway VPC endpoint, least-privilege SGs (ALB, import, identity, processing, RDS 5432, MQ 5671).
  - `aws_data`: RDS PG 18 (`storage_encrypted`, `manage_master_user_password`, `publicly_accessible = false`), Amazon MQ RabbitMQ 4.2 (`SINGLE_INSTANCE` | `CLUSTER_MULTI_AZ`, `publicly_accessible = false`), S3 imports bucket (Public Access Block, KMS SSE, optional versioning, 7-day abort multipart + transition/expire lifecycle), Secrets Manager secrets.
  - `aws_app`: ECR repos (immutable, KMS, scan on push), ECS Fargate cluster & services + Service Connect (`import` → `processing:3003`), `processing-service` `stopTimeout = 120`, one-shot migrate task definition, ALB HTTPS/ACM (`idle_timeout = 3600`) + HTTP→HTTPS redirect, least-privilege IAM roles, autoscaling, KMS-encrypted CloudWatch log groups.
  - `aws_stack`: Composes `aws_network`, `aws_data`, `aws_app`.
  - `envs/staging` & `envs/production`: S3 backend (`encrypt = true`, `use_lockfile = true`), exact §10.5 variable table values, `terraform.tfvars.example`.
- **Implementation Hints**: Follow §10.5 HCL examples and Trivy security hygiene (KMS rotation, public access blocks, SG descriptions, no `0.0.0.0/0` to data tier).
- **Constraints**: Never run `terraform apply`; no real AWS account IDs, ARNs, hostnames, or secrets; remove `.terraform/` and `.terraform.lock.hcl` after validation.
- **Acceptance Criteria**:
  - [ ] `terraform validate` exits 0 for both `envs/staging` and `envs/production`
  - [ ] `terraform fmt -check -recursive` exits 0
- **Verification Steps**:
  - `terraform -chdir=infra/terraform/envs/staging init -backend=false && terraform -chdir=infra/terraform/envs/staging validate`
  - `terraform -chdir=infra/terraform/envs/production init -backend=false && terraform -chdir=infra/terraform/envs/production validate`

### T5 — Static CI & Terraform Contract Tests
- **Goal**: Add `tests/p5-buffer/ci-and-terraform-config.spec.ts` verifying AC-7..AC-13 invariants.
- **Context**: Provides deterministic automated verification alongside live `terraform validate`.
- **Requirements**: Parse/validate CI YAML, Dependabot YAML, `runtime_docker` & `envs/local` HCL, and AWS modules & `staging`/`production` HCL invariants.
- **Constraints**: Read-only test suite; zero external dependencies added to `package.json`.
- **Acceptance Criteria**:
  - [ ] All assertions map explicitly to AC-7..AC-13
  - [ ] Runs in `pnpm test:unit`
- **Verification Steps**:
  - `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p5-buffer/ci-and-terraform-config.spec.ts`

## Task Readiness Lint Report
- Total tasks: 5 | Blocker-free: 5 | Warnings: 0
- All 13 ACs (AC-1..AC-13) traced to tasks and verification commands.
- Auto mode gate: **PASS** — proceeding to Stage 3 (Build).
