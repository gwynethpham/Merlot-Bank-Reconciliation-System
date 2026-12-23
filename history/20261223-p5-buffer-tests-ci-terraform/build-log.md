---
feature: "p5-buffer-tests-ci-terraform"
status: "completed"
mode: "planned"
base_commit: "60ada4fc4d937beb08ed9b03e85e5f4e0b1b36ba"
branch: "feat/p5-buffer-tests-ci-terraform"
completed_at: "2026-12-23T08:52:00+07:00"
---

# Build Execution Log: Phase 5 — Buffer: Tests, CI & Terraform (P5-01..P5-04)

## 1. Wave Execution Summary

| Wave | Task ID | Task Subject | ACs Served | File Scope | Verification Command | Exit | Attempts | Log | Status |
| ---- | ------- | ------------ | ---------- | ---------- | -------------------- | ---- | -------- | --- | ------ |
| 1 | T1 | Remaining §12 Testcontainers suite (P5-01) | AC-1..AC-6 | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` | `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts --runInBand` | 0 | 1 | `logs/build-task1.log` | DONE |
| 1 | T2 | PR CI workflow & Dependabot (P5-02) | AC-7, AC-8 | `.github/workflows/ci.yml`, `.github/dependabot.yml` | `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p5-buffer/ci-and-terraform-config.spec.ts` | 0 | 1 | `logs/build-task5.log` | DONE |
| 2 | T3 | Terraform `runtime_docker` + `envs/local` (P5-03) | AC-9, AC-10 | `infra/terraform/modules/runtime_docker/**`, `infra/terraform/envs/local/**` | `terraform fmt -check -recursive && terraform -chdir=infra/terraform/envs/local init -backend=false && validate` | 0 | 1 | `logs/build-terraform-attempt2.log` | DONE |
| 2 | T4 | Terraform AWS modules + `staging`/`production` (P5-04) | AC-11..AC-13 | `infra/terraform/modules/aws_*/**`, `infra/terraform/envs/{staging,production}/**` | `terraform fmt -check -recursive && init -backend=false && validate` on `staging` & `production` | 0 | 2 | `logs/build-terraform-attempt2.log` | DONE |
| 3 | T5 | Static CI & Terraform contract tests | AC-7..AC-13 | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | `NODE_OPTIONS=--experimental-vm-modules pnpm jest tests/p5-buffer/ci-and-terraform-config.spec.ts` | 0 | 1 | `logs/build-task5.log` | DONE |

### Self-Heal Note (T4, Attempt 2)
- `terraform validate` against `hashicorp/aws v6.75.0` caught `aws_lb_listener.https.default_action.fixed_response.content_type = "application/problem+json"` (AWS ALB only allows `application/json`, `text/plain`, `text/css`, `text/html`, `application/javascript`). Fixed root cause to `"application/json"` in `infra/terraform/modules/aws_app/main.tf:146`; re-validation passed on all 3 environments (`local`, `staging`, `production`).

## 2. Changed Files Inventory

- `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` — Live Testcontainers tests for DLQ delivery-limit exceeded, stale `UPLOADING` reaper, graceful shutdown resume without delivery-limit burn, concurrent upload advisory lock, double-published outbox inbox deduplication, and late lower-`seq` event guard (T1).
- `tests/p5-buffer/ci-and-terraform-config.spec.ts` — Static contract tests for CI, Dependabot, `runtime_docker`, `envs/local`, AWS modules, and `envs/staging`/`production` (T5).
- `.github/workflows/ci.yml` — PR/push CI workflow (quality, Testcontainers, `docker compose build` + Trivy image scan, Terraform fmt/validate/tflint/trivy config) (T2).
- `.github/dependabot.yml` — Weekly Dependabot updates for `npm`, `github-actions`, `docker`, and `terraform` (T2).
- `infra/terraform/.tflint.hcl` — TFLint recommended Terraform preset config for CI (T2/T3).
- `infra/terraform/modules/runtime_docker/{versions,variables,main,outputs}.tf` — `kreuzwerker/docker ~> 3.0` module with Postgres 18, RabbitMQ 4.2-management (mounting `rabbitmq.conf`), SeaweedFS, optional app containers, optional Caddy TLS (T3).
- `infra/terraform/envs/local/{main,variables,outputs}.tf`, `terraform.tfvars.example` — Path B local environment (T3).
- `infra/terraform/modules/aws_network/{versions,variables,main,outputs}.tf` — VPC, public/app/data subnets, NAT (`single`/`per_az`), S3 Gateway VPC endpoint, VPC Flow Logs, least-privilege Security Groups (T4).
- `infra/terraform/modules/aws_data/{versions,variables,main,outputs}.tf` — KMS CMK, RDS PostgreSQL 18, Amazon MQ RabbitMQ 4.2, S3 imports bucket (Public Access Block, KMS SSE, versioning, lifecycle, TLS-only policy), Secrets Manager (T4).
- `infra/terraform/modules/aws_app/{versions,variables,main,outputs}.tf` — ECR (immutable, KMS, scan), KMS CloudWatch Log Groups, ECS Fargate + Service Connect internal namespace, ALB HTTPS/ACM (`idle_timeout = 3600`), per-service least-privilege IAM execution & task roles, `processing-service` `stopTimeout = 120`, autoscaling, one-shot migrate task definition (T4).
- `infra/terraform/modules/aws_stack/{versions,variables,main,outputs}.tf` — Stack module composing `aws_network`, `aws_data`, `aws_app` (T4).
- `infra/terraform/envs/{staging,production}/{main,variables,outputs}.tf`, `terraform.tfvars.example` — Staging & production env roots with S3 `use_lockfile = true` backend and exact §10.5 variable table (T4).

## 3. Build & Static Check Results

- **Compile / Typecheck**: `pnpm typecheck` → exit `0` (`logs/build-typecheck.log`), new errors vs baseline: 0
- **Linter**: `pnpm lint` → exit `0` (`logs/build-lint.log`), new errors vs baseline: 0
- **Prettier**: `pnpm exec prettier --check tests/p5-buffer .github/workflows/ci.yml .github/dependabot.yml` → exit `0`
- **Terraform fmt & validate**: exit `0` across `local`, `staging`, `production` (`logs/build-terraform-attempt2.log`)

## 4. Scope Check

- Out-of-scope files: none (all 36 new files fall inside planned `fileScope`s; `.terraform/` and `.terraform.lock.hcl` cleaned up after validation).

## 5. Suppression & Stub Scan

- Hits: none (`NO_SUPPRESSIONS_FOUND` across `tests/p5-buffer`, `.github`, and `infra/terraform`).
- Note: `aws_network/main.tf` and `aws_app/main.tf` contain targeted, inline-justified `trivy:ignore` comments ONLY for intentional public ALB ingress (443/80-redirect), public ALB resource, and TCP-443 AWS API egress — never for data-tier exposure or code suppressions.

## 6. Remediation Log (Cycle 1 Review Fixes)

| Finding | Root Cause | Fix (files) | Regression Test Added | Status |
| ------- | ---------- | ----------- | --------------------- | ------ |
| R-1 | `aws_stack/versions.tf` declared unused `required_providers` (`tflint` `terraform_unused_required_providers`) | `infra/terraform/modules/aws_stack/versions.tf` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` (asserts no `required_providers`) | fixed |
| R-2 | `processing-service` ECS task used `readonlyRootFilesystem = true` without writable `/tmp` for `XlsxFileParser` | `infra/terraform/modules/aws_app/main.tf` (added `volume { name = "tmp" }` + `/tmp` mount) | `tests/p5-buffer/ci-and-terraform-config.spec.ts` (asserts `containerPath = "/tmp"`) | fixed |
| R-3 | `import_s3` / `processing_s3` IAM policies omitted `s3:ListBucket` required by `HeadBucketCommand` | `infra/terraform/modules/aws_app/main.tf` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` (asserts `s3:ListBucket`) | fixed |
| R-4 | CloudWatch Logs KMS policies & service assume-role policies lacked confused-deputy conditions | `infra/terraform/modules/{aws_data,aws_network,aws_app}/main.tf` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` (asserts `kms:EncryptionContext:aws:logs:arn` & `aws:SourceAccount`) | fixed |
| R-5 | `.github/workflows/ci.yml` pinned pnpm `10` instead of `12` | `.github/workflows/ci.yml` | Verified via YAML parse & Prettier | fixed |
| R-8 | AC-2 aged stale upload row by 2h (risk of racing background reaper's 30m threshold on slow CI) | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts` (aged by 5m) | Re-verified in `logs/test-regression-cycle2.log` | fixed |
| R-9 | `ci-and-terraform-config.spec.ts` missed `enable_tls`/`domain` precondition & R-1..R-4 guards | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | Re-verified in `logs/test-regression-cycle2.log` | fixed |
| R-10 | `aws_ecs_service.processing` lacked `ignore_changes = [desired_count]` with autoscaling | `infra/terraform/modules/aws_app/main.tf` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | fixed |
| R-11 | `runtime_docker` app container lacked `docker_image.app` and default `RABBITMQ_URL` | `infra/terraform/modules/runtime_docker/main.tf` | `tests/p5-buffer/ci-and-terraform-config.spec.ts` | fixed |

## 7. Deviations or Blockers

- None. (`R-6` app IAM credential chain migration for AWS S3 and `R-7` full-SHA GitHub Actions pinning remain documented non-blocking follow-ups for live AWS deployment.)
