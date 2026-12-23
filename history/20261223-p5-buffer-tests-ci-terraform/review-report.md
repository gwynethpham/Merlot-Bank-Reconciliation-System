---
feature: "p5-buffer-tests-ci-terraform"
verdict: "APPROVED"
fingerprint: "6532c812ab55ff260d5c61b8ac47d8b0bfa9e084"
diff_fingerprint: "6532c812ab55ff260d5c61b8ac47d8b0bfa9e084"
cycle: 2
review_cycle: 2
reviewed_commit: "60ada4fc4d937beb08ed9b03e85e5f4e0b1b36ba"
reviewer: "subagent"
security_review_ran: true
security_review_mode: "code-review"
---

# Review Report: Phase 5 — Buffer: Remaining Integration Tests, PR CI & Terraform (P5-01..P5-04)

## 1. Verdict

- **Pipeline Verdict**: **`APPROVED`**
- **Open Severity Counts**: CRITICAL: 0 | HIGH: 0 | MEDIUM: 2 open (+ 1 accepted-risk) | LOW: 0
- **Blocking Open Findings**: none
- **Security Review Verdict (`code-review` mode)**: **`APPROVED`** — CRITICAL Gate (C1–C6) **PASS**; 0 CRITICAL, 0 HIGH, 1 MEDIUM open (`R-7`), 0 LOW

### Cycle 2 Summary

Full fresh re-review against `base_commit` (`60ada4fc4d937beb08ed9b03e85e5f4e0b1b36ba`) confirmed that all four Cycle 1 blocking **HIGH** findings (`R-1`, `R-2`, `R-3`, `R-4`), two **MEDIUM** findings (`R-5`, `R-8`), and both **LOW** findings (`R-10`, `R-11`) have been cleanly fixed with regression assertions added to `tests/p5-buffer/ci-and-terraform-config.spec.ts` and zero regressions introduced:

- `R-1` fixed: `infra/terraform/modules/aws_stack/versions.tf` now contains only `required_version = ">= 1.10"` (no unused `required_providers` block).
- `R-2` fixed: `aws_ecs_task_definition.processing` declares ephemeral `volume { name = "tmp" }` and mounts `/tmp` (`readOnly = false`) for `XlsxFileParser` streaming temp files.
- `R-3` fixed: `import_s3` (and `processing_s3`) IAM policies grant `s3:ListBucket` on `var.imports_bucket_arn` for `HeadBucketCommand`, while keeping object permissions least-privilege on `${var.imports_bucket_arn}/imports/*`.
- `R-4` fixed: KMS key policies in `aws_network` and `aws_data` scope `logs.${var.region}.amazonaws.com` via `kms:EncryptionContext:aws:logs:arn`, and `flow_logs_assume` / `ecs_task_assume` enforce `aws:SourceAccount` (plus `aws:SourceArn` on VPC Flow Logs).
- `R-5`, `R-8`, `R-10`, `R-11` fixed: CI pins pnpm `version: 12`, AC-2 ages the stale row to `5 minutes` (avoiding races with `importApp`'s 30-minute background reaper), `aws_ecs_service.processing` sets `lifecycle { ignore_changes = [desired_count] }`, and `runtime_docker` adds `docker_image.app` and default `RABBITMQ_URL`.
- Independent verification passed: `terraform fmt -check -recursive infra/terraform`, `terraform init -backend=false && terraform validate` across `envs/local`, `envs/staging`, and `envs/production`, YAML syntax validation on `.github/workflows/ci.yml` and `.github/dependabot.yml`, `pnpm lint`, `pnpm typecheck`, Prettier check on all Phase 5 files, and `tests/p5-buffer/ci-and-terraform-config.spec.ts` (5/5 tests passed).

Non-blocking residual **MEDIUM** items to list in the PR body: `R-6` (`accepted-risk`, pre-deploy prerequisite out of scope for Phase 5 validate-only Terraform), `R-7` (`open`, pin GitHub Actions to commit SHAs), and `R-9` (`open`, AC-10 precondition assertion fixed; Jest tests still use substring assertions rather than a JS YAML parser, while YAML validity is confirmed via CLI).

---

## 2. AC Compliance Table

| AC ID | Implemented At | Matches Spec? | Covering Test | Test Fails If Broken? | Notes |
| ----- | -------------- | ------------- | ------------- | --------------------- | ----- |
| AC-1 | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts:145-225` | YES | `remaining-scenarios.testcontainers.integration.spec.ts › AC-1` | YES | Exercises real RabbitMQ quorum queue `x-delivery-limit`, `DlqConsumer`, `HandleDlqUseCase`, `ledger.outbox`, and `import` event consumer end-to-end. |
| AC-2 | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts:227-276` | YES | `remaining-scenarios.testcontainers.integration.spec.ts › AC-2` | YES | Verifies reaper counts, DB `FAILED`/`UPLOAD_ABORTED`, and SeaweedFS S3 object deletion. Stale row now aged `5 minutes` (`R-8` fixed), eliminating background reaper race. |
| AC-3 | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts:278-425` | YES | `remaining-scenarios.testcontainers.integration.spec.ts › AC-3` | YES | Verifies batch-1 commit, lease release, deterministic `resumeMessageId` in `ledger.outbox`, Worker 2 completion with rows `1:2..1:7` once, and zero DLQ failure. |
| AC-4 | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts:427-481` | YES | `remaining-scenarios.testcontainers.integration.spec.ts › AC-4` | YES | Fires concurrent `POST /v1/imports` via `Promise.all`; asserts `[201, 202]`, `AWAITING_CONFIRMATION` + `QUEUED`, and `duplicateOf.jobId`. |
| AC-5 | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts:483-556` | YES | `remaining-scenarios.testcontainers.integration.spec.ts › AC-5` | YES | Publishes identical `messageId` twice to `bankrec.events`; asserts single `import.inbox` row and single `COMPLETED` application. |
| AC-6 | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts:558-656` | YES | `remaining-scenarios.testcontainers.integration.spec.ts › AC-6` | YES | Deterministically waits for stale `messageId` in `import.inbox`, then asserts higher `seq` `COMPLETED` state is untouched. |
| AC-7 | `.github/workflows/ci.yml:1-179`, `infra/terraform/.tflint.hcl:1-4` | YES | `ci-and-terraform-config.spec.ts › AC-7` + CLI YAML parse | YES | Valid YAML (`ruby -ryaml`), least-privilege `contents: read`, pnpm 12 (`R-5` fixed), all §10.7 gates present, and `tflint` blocker (`R-1`) resolved. Residual non-blocking YAML-parse test gap tracked in `R-9`. |
| AC-8 | `.github/dependabot.yml:1-32` | YES | `ci-and-terraform-config.spec.ts › AC-8` + CLI YAML parse | YES | Valid YAML (`ruby -ryaml`), `version: 2` with weekly schedules for `npm`, `github-actions`, `docker`, and `terraform`. Residual non-blocking YAML-parse test gap tracked in `R-9`. |
| AC-9 | `infra/terraform/modules/runtime_docker/*`, `infra/terraform/envs/local/*` | YES | `terraform fmt -check` + `terraform validate` (exit 0) + `ci-and-terraform-config.spec.ts › AC-9 & AC-10` | YES | Matches compose images/ports, `bind_ip = "127.0.0.1"`, `/var/lib/postgresql`, `rabbitmq.conf` RO mount, `docker_image.app` + `for_each` apps (`R-11` fixed), and Caddy TLS option. Aligns with `Makefile` `infra-up`/`infra-down`. |
| AC-10 | `infra/terraform/modules/runtime_docker/variables.tf`, `main.tf:334-339`, `envs/local/*` | YES | `ci-and-terraform-config.spec.ts › AC-9 & AC-10` | YES | All credential variables are `sensitive = true`, `domain` precondition exists for `enable_tls = true` and is now asserted in unit test (`line 66`), and zero `.tfstate`/`.tfvars` files exist. |
| AC-11 | `infra/terraform/modules/aws_{network,data,app,stack}/*`, `envs/staging/*` | YES | `terraform fmt -check` + `terraform validate` (exit 0) + `ci-and-terraform-config.spec.ts › AC-11 & AC-12` | YES | Staging variables match §10.5 table, `terraform validate` exits 0, `aws_stack/versions.tf` TFLint blocker resolved (`R-1`), and ECS/IAM defects fixed (`R-2`, `R-3`). |
| AC-12 | `infra/terraform/envs/production/*` | YES | `terraform validate` (exit 0) + `ci-and-terraform-config.spec.ts › AC-11 & AC-12` | YES | Production variables match §10.5 table and S3 backend uses `encrypt = true` + `use_lockfile = true`. |
| AC-13 | `infra/terraform/modules/aws_{network,data,app}/*` | YES | `ci-and-terraform-config.spec.ts › AC-13` | YES | Private RDS/MQ, S3 Gateway endpoint, Public Access Block, 7-day multipart abort, ALB HTTPS + `idle_timeout = 3600`, `stopTimeout = 120`, `/tmp` mount (`R-2`), `s3:ListBucket` + least-privilege object IAM (`R-3`), confused-deputy KMS/trust guards (`R-4`), Service Connect, and variable validations all verified. |

---

## 3. Findings

| ID | Severity | Confidence | Source | Location | Description & Failure Scenario | Remediation | Status |
| -- | -------- | ---------- | ------ | -------- | ------------------------------ | ----------- | ------ |
| R-1 | HIGH | CONFIRMED | code-review | `infra/terraform/modules/aws_stack/versions.tf:1-3`, `.github/workflows/ci.yml:170-171` | Previously declared unused `aws` and `random` entries in `required_providers` of `aws_stack`, which would fail `tflint --recursive` (`terraform_unused_required_providers`). | Removed `required_providers` from `aws_stack/versions.tf`; verified `terraform validate` exits 0 across all envs and added regression test at `ci-and-terraform-config.spec.ts:130`. | fixed (verified in cycle 2) |
| R-2 | HIGH | CONFIRMED | code-review | `infra/terraform/modules/aws_app/main.tf:474-491` | Previously set `readonlyRootFilesystem = true` on `aws_ecs_task_definition.processing` without a writable `/tmp` mount, breaking `XlsxFileParser`'s `mkdtemp(join(tmpdir(), ...))` spill. | Added ephemeral `volume { name = "tmp" }` and `mountPoints` (`containerPath = "/tmp"`, `readOnly = false`) to `processing`; added regression test at `ci-and-terraform-config.spec.ts:160`. | fixed (verified in cycle 2) |
| R-3 | HIGH | CONFIRMED | code-review | `infra/terraform/modules/aws_app/main.tf:280-286,323-329` | Previously omitted `s3:ListBucket` on `var.imports_bucket_arn`, causing `HeadBucketCommand` in startup (`ensureBucket`) and `/health/ready` to fail with 403 on ECS. | Added `ImportsBucketHead` (`s3:ListBucket` on `var.imports_bucket_arn`) to `import_s3` and `processing_s3` while keeping object permissions scoped to `imports/*`; added regression test at `ci-and-terraform-config.spec.ts:161`. | fixed (verified in cycle 2) |
| R-4 | HIGH | CONFIRMED | security-review | `infra/terraform/modules/aws_data/main.tf:35-39`, `infra/terraform/modules/aws_network/main.tf:190-194,221-231`, `infra/terraform/modules/aws_app/main.tf:199-203` | Previously omitted `kms:EncryptionContext:aws:logs:arn` on CloudWatch Logs KMS key policies and `aws:SourceAccount` on service assume-role trust policies (cross-account confused deputy risk). | Scoped both KMS key policies to account/region log-group ARNs via `kms:EncryptionContext:aws:logs:arn`, added `aws:SourceAccount` (+ `aws:SourceArn` on VPC Flow Logs) to `flow_logs_assume` and `ecs_task_assume`; added regression tests at `ci-and-terraform-config.spec.ts:138-139,147,162`. | fixed (verified in cycle 2) |
| R-5 | MEDIUM | PLAUSIBLE | code-review | `.github/workflows/ci.yml:30-32,67-69` | Previously pinned `pnpm` `version: 10` in CI while Dockerfiles and lockfile use pnpm 12 (`12.23.0`). | Updated both `pnpm/action-setup@v4` steps in `.github/workflows/ci.yml` to `version: 12`. | fixed (verified in cycle 2) |
| R-6 | MEDIUM | CONFIRMED | code-review | `infra/terraform/modules/aws_app/main.tf:432-452,500-518` | ECS task definitions properly omit static `S3_ACCESS_KEY`/`S3_SECRET_KEY` (relying on IAM Task Roles), while `ImportServiceEnvSchema` (`apps/import-service/src/app.module.ts:81-82`) and `ProcessingServiceEnvSchema` (`apps/processing-service/src/app.module.ts:78-79`) currently require both env vars as non-empty strings. **Failure scenario**: Containers fail Zod env validation at startup on AWS ECS if deployed before updating app env schemas. | Keep static AWS keys out of Terraform; update app S3 adapters/env schemas prior to live AWS ECS deployment (Phase 6 / T3) so `S3_ACCESS_KEY`/`S3_SECRET_KEY` are optional when `S3_ENDPOINT` is unset. | accepted-risk (MEDIUM, out of scope for Phase 5 validate-only AWS Terraform per `spec.md` §2; tracked as pre-deploy prerequisite before live AWS deployment) |
| R-7 | MEDIUM | CONFIRMED | security-review | `.github/workflows/ci.yml:27,30,35,64,67,72,94,103,112,121,130,144,147,164,174` | GitHub Actions are referenced by mutable tags (`@v4`, `@v3`, `@0.30.0`), including third-party actions (`aquasecurity/trivy-action`, `pnpm/action-setup`, `terraform-linters/setup-tflint`). **Failure scenario**: Upstream tag hijack on a public repository executes untrusted code in CI. | Pin third-party actions to full 40-character commit SHAs with version comments (automatically kept fresh by the configured `github-actions` Dependabot rule). | open |
| R-8 | MEDIUM | PLAUSIBLE | code-review | `tests/p5-buffer/remaining-scenarios.testcontainers.integration.spec.ts:240-257` | Previously inserted AC-2's `UPLOADING` row aged `2 hours`, creating a CI timing race with `importApp`'s background reaper (`UPLOAD_TIMEOUT_MS = 1800000` = 30m). | Changed AC-2 fixture timestamp to `now() - interval '5 minutes'` (line 244), older than test reaper's 60s timeout and younger than `importApp`'s 30m timeout. | fixed (verified in cycle 2) |
| R-9 | MEDIUM | CONFIRMED | code-review | `tests/p5-buffer/ci-and-terraform-config.spec.ts:12-44` | AC-10 `domain` precondition assertion was added in Cycle 2 (`line 66`), but `AC-7` and `AC-8` tests still use substring `.toContain()` assertions rather than parsing YAML structurally (no JS YAML parser package is installed in `package.json`; CLI YAML parsing confirmed valid). **Failure scenario**: Malformed YAML indentation preserving required substrings would not fail the Jest unit test (caught by GitHub Actions/YAML parser instead). | Add a lightweight YAML parser devDependency (or invoke a structural YAML check) in `ci-and-terraform-config.spec.ts` to assert parsed keys for `ci.yml` and `dependabot.yml`. | open |
| R-10 | LOW | CONFIRMED | code-review | `infra/terraform/modules/aws_app/main.tf:669-671` | Previously omitted `lifecycle { ignore_changes = [desired_count] }` on autoscaled `aws_ecs_service.processing`. | Added `lifecycle { ignore_changes = [desired_count] }` to `aws_ecs_service.processing` and asserted it in `ci-and-terraform-config.spec.ts:163`. | fixed (verified in cycle 2) |
| R-11 | LOW | CONFIRMED | code-review | `infra/terraform/modules/runtime_docker/main.tf:29,51,231-248` | Previously omitted `docker_image.app` and default `RABBITMQ_URL` when `run_apps_in_containers = true`. | Added `docker_image.app` (`for_each = var.run_apps_in_containers ? local.apps : {}`, wired into `docker_container.app.image`) and default `RABBITMQ_URL` for `import-service` and `processing-service`; verified Terraform `for_each` handles nested sensitive values cleanly and added regression test at `ci-and-terraform-config.spec.ts:64`. | fixed (verified in cycle 2) |

---

## 4. Suppression & Secret Scan Summary

### Suppression Scan (Pass D)
Scanned `.github/`, `infra/`, and `tests/p5-buffer/`:
- **Code/test suppressions** (`@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, `as any`, `: any`, `.skip(`, `.only(`, `TODO`, `FIXME`, `console.log`, `debugger`): **0 hits**.
- **IaC Trivy ignores**: **6 hits**, all justified with explicit rationale:
  - `infra/terraform/modules/aws_app/main.tf:75` (`AVD-AWS-0053`): Public edge ALB intentionally fronts `/oauth/*` and `/v1/*` APIs.
  - `infra/terraform/modules/aws_network/main.tf:318,328` (`AVD-AWS-0107`): Public ALB HTTPS (443) and HTTP→HTTPS 301 redirect (80).
  - `infra/terraform/modules/aws_network/main.tf:461,471,481` (`AVD-AWS-0104`): ECS task egress restricted strictly to TCP 443 for AWS service APIs.

### Secret, State & Hostname Hygiene Scan
- **Tracked/untracked `.tfstate*`, `.tfvars` (non-example), `.terraform/`, `.terraform.lock.hcl`**: **0 files found**.
- **Hardcoded secrets, AWS access keys, PEM private keys, tokens, real account IDs/hostnames**: **0 hits**.
- All credential inputs in `runtime_docker/variables.tf` and `envs/local/variables.tf` are marked `sensitive = true`; `*.tfvars.example` files use only local dev placeholders matching `.env.example` or zeroed dummy ARNs (`000000000000`).

---

## 5. Security Review Summary (`tp-security-review` — `code-review` Mode)

- **Standards Loaded**: Generic fallback (`tp-security-review/SECURITY_STANDARDS.md`; no project-local `docs/SECURITY_STANDARDS.md` present).
- **Diff Scope**: `.github/workflows/ci.yml`, `.github/dependabot.yml`, `infra/terraform/**`, `tests/p5-buffer/**`.

### CRITICAL Gate (C1–C6)
| # | Check | Status | Evidence |
| - | ----- | ------ | -------- |
| C1 | Unauthenticated endpoints | PASS | No new public endpoints; ALB exposes only `/oauth/*`, `/.well-known/*`, and JWT-protected `/v1/*` with static 404 default action; `processing-service` has no ALB target group and is reachable only from `import-service` SG on TCP 3003. |
| C2 | Injection vectors | PASS | No SQL/NoSQL/command/workflow-expression injection. CI `run:` steps interpolate only static loop values (`env_dir`), never `${{ github.event.* }}`. |
| C3 | Sensitive fields in API response | PASS | No API response code modified. |
| C4 | Hardcoded secrets | PASS | Zero hardcoded credentials/keys; Secrets Manager + RDS-managed master secret + out-of-band JWT key; `sensitive = true` on all Docker secret inputs. |
| C5 | Tenant isolation | PASS | Per-schema DB role isolation (`identity_svc`, `import_svc`, `ledger_svc`) preserved in ECS task definitions and Secrets Manager secret scoping (`execution_secret_arns`); KMS key policies and assume-role trust policies now enforce account/resource confused-deputy conditions (`R-4` fixed). |
| C6 | Compliance violations | PASS | No compliance framework declared in project `SECURITY_STANDARDS.md`. |

### Security Verdict
- **CRITICAL**: 0 | **HIGH**: 0 | **MEDIUM**: 1 (`R-7`) | **LOW**: 0
- **Verdict**: **`APPROVED`**

### Compliance Signals & Advisory
Based on signals detected (Vietnamese banking transaction reconciliation, VND amounts, `+07:00` timestamps, enterprise B2B AWS infrastructure in `ap-southeast-1`), consider declaring **ISO 27001** and **NĐ 13/2023** in `docs/SECURITY_STANDARDS.md` and confirming data-residency requirements before deploying to AWS (§10.5, §14).

### Recommended Next Steps (Optional Tooling)
- [ ] **Trivy** (`trivy config infra/terraform` & `trivy image`) — already wired in `.github/workflows/ci.yml`; verify clean pass on the first PR run.
- [ ] **TFLint** (`tflint --recursive --chdir=infra/terraform`) — wired in CI; confirm clean exit `0` now that `R-1` is fixed.

> **Disclaimer**: This is an AI-assisted security review. It does not certify the absence of all vulnerabilities and does not replace automated SAST/SCA, Trivy/TFLint execution, or penetration testing.

---

## 6. Open Questions

1. **Migration script TLS on RDS (`scripts/migrate.ts`)**: `infra/terraform/modules/aws_app/main.tf:551` sets `POSTGRES_SSL = "true"` on the one-shot `migrate` ECS task, which aligns with RDS PostgreSQL 18 (`rds.force_ssl = 1`), while `scripts/migrate.ts` currently ignores `POSTGRES_SSL`. Track adding `POSTGRES_SSL` support to `scripts/migrate.ts` alongside optional `S3_ACCESS_KEY`/`S3_SECRET_KEY` for IAM Task Roles (`R-6`) in Phase 6 (T3) prior to any live AWS deployment.
2. **Prettier on untracked local docs**: `AGENTS.md` and `CLAUDE.md` are untracked local files outside the Phase 5 diff; all Phase 5 files pass `prettier --check`, `eslint`, and `typecheck`.
