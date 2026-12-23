## Summary

Delivers **Phase 5 (T2 Buffer — `P5-01`..`P5-04`)** of the Bank Reconciliation System per `docs/instruction.md` (§10, §11, §12, §13):

1. **`P5-01` — Remaining §12 Testcontainers Integration Suite**: Adds live Testcontainers tests (`tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts`) covering all 6 remaining §12 reliability and idempotency scenarios against real PostgreSQL 18, RabbitMQ 4.2, SeaweedFS S3, and NestJS services.
2. **`P5-02` — GitHub Actions PR CI Pipeline & Dependabot**: Adds `.github/workflows/ci.yml` (least-privilege `contents: read`, build/lint/typecheck/format/unit, Testcontainers integration, `docker compose build` + Trivy image scans, Terraform `fmt -check` / `validate` / `tflint` / `trivy config`) and `.github/dependabot.yml` (`npm`, `github-actions`, `docker`, `terraform`).
3. **`P5-03` — Terraform `runtime_docker` Module + `envs/local` (Path B)**: Adds `infra/terraform/modules/runtime_docker` (`kreuzwerker/docker ~> 3.0`) and `infra/terraform/envs/local` matching `docker-compose.yml` image versions, ports (`127.0.0.1`), and `docker/rabbitmq/rabbitmq.conf` mount for `make infra-up && make migrate && pnpm start:dev`.
4. **`P5-04` — Terraform AWS Modules + `envs/staging` & `envs/production` (Validate Only)**: Adds `aws_network`, `aws_data`, `aws_app`, and `aws_stack` (`hashicorp/aws ~> 6.0`, `hashicorp/random ~> 3.6`) plus `staging` and `production` roots using S3 backend `use_lockfile = true` and the exact §10.5 configuration table.

- **ClickUp Phase 5 List**: https://app.clickup.com/1100320000031059/v/l/li/1100320000234984 (`P5-01` `z8qgvcru27`, `P5-02` `z8qgvcru28`, `P5-03` `z8qgvcru29`, `P5-04` `z8qgvcru2a`)

## High-Level Technical Changes

### Integration Tests (`P5-01`)
- `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` (reuses `tests/p4-verification/testcontainers-env.ts`):
  - **DLQ delivery limit**: Transient `ObjectReader` outage triggers `NACK_REQUEUE` until RabbitMQ quorum `x-delivery-limit: 3` dead-letters to `import.commands.dlq`; `DlqConsumer` transitions both `ledger.processing_jobs` and `import.jobs` to `FAILED` (`DELIVERY_LIMIT_EXCEEDED`).
  - **Stale upload reaper**: Backdated `UPLOADING` job + partial SeaweedFS object reaped by `ImportReaperJob.runOnce()` → `FAILED` (`UPLOAD_ABORTED`) + partial S3 object deleted (verified via `HeadObject` 404).
  - **Graceful shutdown without delivery-limit burn**: Worker 1 stops after Batch 1, commits checkpoint `(1, 3)`, releases lease, writes deterministic `resumeMessageId` to `ledger.outbox`, and ACKs without touching DLQ; Worker 2 completes all 6 rows with zero gaps or duplicates.
  - **Concurrent identical upload**: Two simultaneous `POST /v1/imports` with distinct `Idempotency-Key`s serialize via `pg_advisory_xact_lock`, returning one `202 QUEUED` and one `201 AWAITING_CONFIRMATION`.
  - **Outbox double-publish & `seq` guard**: Duplicate `messageId` is deduplicated by `import.inbox` PK; late lower-`seq` progress event with a new `messageId` is recorded in `import.inbox` without overwriting terminal `COMPLETED` state.

### PR CI & Dependency Scanning (`P5-02`)
- `.github/workflows/ci.yml`: 4 parallel jobs (`quality`, `integration-testcontainers`, `docker-and-trivy` with deterministic `COMPOSE_PROJECT_NAME=bankrec`, and `terraform` running `fmt -check`, `init -backend=false && validate`, `tflint`, and `trivy config`).
- `.github/dependabot.yml` & `infra/terraform/.tflint.hcl`.
- `tests/p5-buffer/ci-and-terraform-config.spec.ts`: Static contract tests guarding AC-7..AC-13 invariants.

### Local & AWS Terraform IaC (`P5-03`, `P5-04`)
- `infra/terraform/modules/runtime_docker/` & `infra/terraform/envs/local/`: PostgreSQL 18 (`/var/lib/postgresql`), RabbitMQ 4.2-management (bind-mounting `docker/rabbitmq/rabbitmq.conf`), SeaweedFS S3, optional `for_each` app containers (`docker_image.app` + `docker_container.app`), optional Caddy TLS edge, `bind_ip = "127.0.0.1"`, sensitive credential inputs, `terraform.tfvars.example`.
- `infra/terraform/modules/aws_network/`: Multi-AZ VPC (public/app/data subnets), `single` vs `per_az` NAT Gateways, S3 Gateway VPC endpoint, KMS-encrypted VPC Flow Logs with `aws:SourceAccount`/`aws:SourceArn` trust conditions, and least-privilege Security Groups (RDS 5432 & MQ 5671 private-only; `processing-service` 3003 reachable only from `import-service`).
- `infra/terraform/modules/aws_data/`: Shared KMS CMK (rotation enabled, `kms:EncryptionContext:aws:logs:arn` scoped), RDS PostgreSQL 18 (`storage_encrypted`, `manage_master_user_password`, `publicly_accessible = false`), Amazon MQ RabbitMQ 4.2 (`mq.m7g.*`, `publicly_accessible = false`), S3 imports bucket (Public Access Block, KMS SSE, configurable versioning, 7-day abort-incomplete-multipart & 90-day expiration lifecycle, TLS-only bucket policy), Secrets Manager entries.
- `infra/terraform/modules/aws_app/`: Immutable KMS-encrypted ECR repos with scan-on-push, KMS CloudWatch Log Groups, ECS Fargate services + Service Connect internal namespace, `processing-service` `stopTimeout = 120` s + writable `/tmp` ephemeral mount over `readonlyRootFilesystem = true` (for `XlsxFileParser`), ALB HTTPS/ACM (`idle_timeout = 3600` s) + HTTP→HTTPS 301 redirect, per-service least-privilege IAM execution & task roles (`aws:SourceAccount` trust guard; `s3:ListBucket` + scoped `imports/*` actions), one-shot `migrate` task definition, and processing autoscaling (`ignore_changes = [desired_count]`).
- `infra/terraform/modules/aws_stack/` & `infra/terraform/envs/{staging,production}/`: Validate-only AWS roots matching the §10.5 variable table with S3 `use_lockfile = true` backend and zero committed secrets/state/lockfiles.

## Acceptance Criteria & Verification Evidence

| AC | Summary | Verification | Status |
| -- | ------- | ------------ | ------ |
| AC-1 | Delivery limit exceeded → DLQ → `FAILED` (`DELIVERY_LIMIT_EXCEEDED`) | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | PASS |
| AC-2 | Stale `UPLOADING` job reaped (`UPLOAD_ABORTED`) + S3 object deleted | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | PASS |
| AC-3 | Graceful shutdown commits batch, enqueues resume, acks without DLQ | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | PASS |
| AC-4 | Concurrent upload of same file → `202 QUEUED` + `201 AWAITING_CONFIRMATION` | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | PASS |
| AC-5 | Double-published outbox event deduplicated by `import.inbox` PK | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | PASS |
| AC-6 | Late lower-`seq` event ignored without overwriting terminal state | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | PASS |
| AC-7 | `.github/workflows/ci.yml` valid YAML & all §10.7 PR checks | `tests/p5-buffer/ci-and-terraform-config.spec.ts` + Ruby YAML parse | PASS |
| AC-8 | `.github/dependabot.yml` weekly updates across 4 ecosystems | `tests/p5-buffer/ci-and-terraform-config.spec.ts` + Ruby YAML parse | PASS |
| AC-9, AC-10 | `runtime_docker` + `envs/local` fmt/validate & security guardrails | `terraform fmt -check` + `terraform validate` (`kreuzwerker/docker v3.9.0`) | PASS |
| AC-11, AC-12, AC-13 | AWS modules + `staging`/`production` validate & §10.5 security invariants | `terraform fmt -check` + `terraform validate` (`hashicorp/aws v6.75.0`) | PASS |

### Final Verification Summary
- `pnpm build`, `pnpm typecheck`, `pnpm lint`, `prettier --check` (all Phase 5 files): **PASS** (`0` errors)
- `pnpm test --runInBand`: **31/31 test suites, 93/93 tests PASS** (`0` new failures vs baseline)
- `terraform fmt -check -recursive infra/terraform` & `terraform init -backend=false && terraform validate` (`local`, `staging`, `production`): **PASS**

## Independent Code & Security Review

- **Verdict**: **APPROVED** (Cycle 2 — `0` CRITICAL, `0` HIGH, `0` unjustified suppressions, `0` leaked secrets/state files).
- Cycle 1 identified 4 HIGH issues (`R-1` unused `required_providers` in `aws_stack`, `R-2` missing writable `/tmp` mount for `XlsxFileParser` on Fargate, `R-3` missing `s3:ListBucket` for `HeadBucketCommand`, `R-4` CloudWatch KMS & IAM confused-deputy conditions) plus `R-5`, `R-8`, `R-10`, `R-11` — all fixed and verified in Cycle 2.

### Open Non-Blocking Notes & Residual Risks
- **Pre-deploy AWS S3 credential chain (`R-6`, accepted-risk)**: ECS task definitions use least-privilege IAM Task Roles rather than static S3 keys; before a live AWS ECS deploy (out of scope for validate-only Phase 5), `import-service`/`processing-service` Zod env schemas should make `S3_ACCESS_KEY`/`S3_SECRET_KEY` optional when `S3_ENDPOINT` is unset so the AWS SDK falls back to the ECS task role credential provider.
- **GitHub Actions pinning (`R-7`, MEDIUM)**: Workflow actions are pinned to major/minor tags (`@v4`, `@v3`, `@0.30.0`); pinning to full 40-char commit SHAs is recommended for stricter supply-chain hardening.
- **Local toolchain note**: `tflint` and `trivy` are not installed on the local macOS host and will execute live on GitHub Actions runners once this PR opens.
