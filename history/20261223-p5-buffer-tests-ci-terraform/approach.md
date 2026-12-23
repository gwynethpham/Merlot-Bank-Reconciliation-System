---
status: approved
last_reviewed: 2026-12-23
superseded_by: []
related_code:
  - tests/p4-verification/testcontainers-env.ts
  - docker-compose.yml
  - Makefile
---

# Approach: Phase 5 — Buffer: Tests, CI & Terraform (P5-01..P5-04)

## Gap Analysis

| Component | Have | Need | Gap |
| --------- | ---- | ---- | --- |
| §12 Integration Tests (`P5-01`) | Priority 1–5 in `tests/p4-verification/` | Remaining 6 cases (DLQ, reaper, shutdown, concurrent upload, outbox double-publish, late `seq`) | Add `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` |
| PR CI (`P5-02`) | None | `.github/workflows/ci.yml` + `.github/dependabot.yml` | Create workflow (lint, typecheck, unit, Testcontainers, compose build + Trivy, Terraform fmt/validate/tflint/trivy) & Dependabot |
| Local Terraform Path B (`P5-03`) | `Makefile` targets (`infra-up`/`infra-down`) | `modules/runtime_docker` + `envs/local` | Author `kreuzwerker/docker ~> 3.0` module + `envs/local` + `terraform.tfvars.example` |
| AWS Terraform (`P5-04`) | Architecture spec in `docs/instruction.md` §10.5 | `aws_network`, `aws_data`, `aws_app`, `aws_stack`, `envs/staging`, `envs/production` | Author `hashicorp/aws ~> 6.0` modules + both env roots passing `terraform validate` |

## Recommended Approach

Implement the four tickets cleanly in modular waves:

1. **Wave 1 (`P5-01` + `P5-02`)**:
   - Create `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` reusing `startTestcontainersStack()`. Test each of the 6 scenarios against live PostgreSQL 18, RabbitMQ 4.2 (with `x-delivery-limit: 3`), SeaweedFS S3, and NestJS `identity-service` + `import-service`. For AC-1 (DLQ), run a failing consumer instance against a dedicated job (or inject a failing `ObjectReader` / transient error stub for a specific jobId so normal jobs succeed while the targeted job exhausts `x-delivery-limit = 3` and dead-letters to `import.commands.dlq` where `DlqConsumer` marks it `FAILED`). For AC-2 (reaper), insert a stale `UPLOADING` row (backdated `created_at`) + upload partial S3 object, then invoke `ImportReaperJob.runOnce()`. For AC-3 (graceful shutdown), run Worker 1 with `batchSize = 2` and `shouldStop()` flipping `true` during Batch 1, assert Worker 1 ACKs and writes a resume command to `ledger.outbox` with 0 messages in DLQ, then let Worker 2 finish the remaining rows cleanly. For AC-4 (concurrency), fire two identical `POST /v1/imports` with distinct `Idempotency-Key`s via `Promise.all` and assert `{201, 202}` and `AWAITING_CONFIRMATION` + `QUEUED`. For AC-5 & AC-6, publish duplicate `messageId` and lower-`seq` events onto `bankrec.events` and assert `import.inbox` and `import.jobs` invariants.
   - Create `.github/workflows/ci.yml` and `.github/dependabot.yml`. Use split parallel jobs (`quality`, `integration-testcontainers`, `docker-and-trivy`, `terraform`) so PR feedback is fast and failures isolate clearly.

2. **Wave 2 (`P5-03` + `P5-04`)**:
   - Create `infra/terraform/modules/runtime_docker` (`kreuzwerker/docker ~> 3.0`) with PostgreSQL 18, RabbitMQ 4.2-management (bind-mounting `docker/rabbitmq/rabbitmq.conf`), SeaweedFS, optional app containers (`for_each`), and optional Caddy TLS container. Create `infra/terraform/envs/local` + `terraform.tfvars.example`.
   - Create `infra/terraform/modules/{aws_network,aws_data,aws_app,aws_stack}` (`hashicorp/aws ~> 6.0`, `hashicorp/random ~> 3.6`) following every security and architectural requirement in §10.5–§10.6 (S3 gateway endpoint, private RDS/MQ, KMS encryption, Secrets Manager, Service Connect internal HTTP `import -> processing`, ALB HTTPS + `idle_timeout = 3600`, `stopTimeout = 120`, least-privilege IAM). Create `infra/terraform/envs/staging` and `infra/terraform/envs/production` with S3 backend `use_lockfile = true`.
   - Add `tests/p5-buffer/ci-and-terraform-config.spec.ts` to assert static invariants for AC-7..AC-13.

### Alternative Approaches
1. Putting P5-01 tests inside `tests/p4-verification/` — rejected because keeping phase-scoped `tests/p5-buffer/` keeps P4 and P5 cleanly separated and matches existing `tests/p1..p4` convention.
2. Monolithic single AWS Terraform module — rejected because §10.2 explicitly requires `aws_network`, `aws_data`, `aws_app`, and `aws_stack`.

## Risk Map

| Component | Risk | Reason | Verification |
| --------- | ---- | ------ | ------------ |
| P5-01 DLQ + graceful shutdown timing | MEDIUM | RabbitMQ quorum queue `x-delivery-limit: 3` requeue timing and consumer shutdown races | Run live Testcontainers suite multiple times; deterministic polling with generous timeouts |
| P5-04 AWS Provider v6 syntax | MEDIUM | `hashicorp/aws ~> 6.0` removed deprecated inline S3/RDS arguments and tightened `service_connect_configuration` / `aws_mq_broker` schemas | Run real `terraform init -backend=false && terraform validate` on `staging` and `production` against `hashicorp/aws ~> 6.0` |
| P5-03 `runtime_docker` RabbitMQ mount | LOW | `kreuzwerker/docker` `volumes` block with `host_path` | Run `terraform validate` + test `make infra-up` / `infra-down` or validate schema against `kreuzwerker/docker ~> 3.0` |
| Lockfile OS mismatch | LOW | `.terraform.lock.hcl` generated on macOS ARM64 breaks Linux CI | Clean `.terraform/` and `.terraform.lock.hcl` after validation; never commit single-arch lockfiles |
