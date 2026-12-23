# Execution Plan: Phase 6 — Could-have (T3)

## Wave Overview

| Wave | Tasks | Parallelizable | Ticket(s) |
| ---- | ----- | -------------- | --------- |
| Wave 1 | T1 (`envs/dev` + `docs/vps-dev-deployment.md`), T2 (`bootstrap` + CD workflows + CI update), T3 (`docs/presigned-multipart-upload.md` + `README.md` links) | Yes | `P6-01`, `P6-03`, `P6-05` |
| Wave 2 | T4 (`aws_queue_metrics` module + Lambda + alarms + SNS + WAFv2 in `aws_app` + `aws_stack` wiring) | Sequential after checking `aws_data`/`aws_app` outputs | `P6-02` |
| Wave 3 | T5 (`prom-client` + `libs/common/src/metrics` + wiring in all 3 apps + processing use-case instrumentation) | After `pnpm install` + `pnpm build` | `P6-04` |
| Wave 4 | T6 (Unit & contract test suites covering AC-1..AC-14 + red check + full verification) | After Waves 1–3 | All (`P6-01`..`P6-05`) |

## Task Graph

### T1 — `envs/dev` VPS Terraform Root & Documentation (`P6-01`)
- **ACs served**: `AC-1`, `AC-2`
- **fileScope**:
  - `infra/terraform/envs/dev/main.tf`
  - `infra/terraform/envs/dev/variables.tf`
  - `infra/terraform/envs/dev/outputs.tf`
  - `infra/terraform/envs/dev/terraform.tfvars.example`
  - `docs/vps-dev-deployment.md`
- **Verification**: `terraform fmt -check -recursive infra/terraform && terraform -chdir=infra/terraform/envs/dev init -backend=false && terraform -chdir=infra/terraform/envs/dev validate`

### T2 — Terraform `bootstrap` & GitHub Actions CD Workflows (`P6-03`)
- **ACs served**: `AC-6`, `AC-7`
- **fileScope**:
  - `infra/terraform/bootstrap/versions.tf`
  - `infra/terraform/bootstrap/variables.tf`
  - `infra/terraform/bootstrap/main.tf`
  - `infra/terraform/bootstrap/outputs.tf`
  - `infra/terraform/bootstrap/terraform.tfvars.example`
  - `.github/workflows/terraform-plan.yml`
  - `.github/workflows/deploy-dev.yml`
  - `.github/workflows/deploy-aws.yml`
  - `.github/workflows/ci.yml`
- **Verification**: `terraform -chdir=infra/terraform/bootstrap init -backend=false && terraform -chdir=infra/terraform/bootstrap validate` + YAML parse check

### T3 — Presigned Multipart Upload Design Doc & README Links (`P6-05`)
- **ACs served**: `AC-13`
- **fileScope**:
  - `docs/presigned-multipart-upload.md`
  - `README.md`
- **Verification**: Contract test verifying required sections, Mermaid diagram, API contracts, security controls, trade-off table, and README links

### T4 — `aws_queue_metrics` Lambda, CloudWatch Alarms, SNS, & WAFv2 (`P6-02`)
- **ACs served**: `AC-3`, `AC-4`, `AC-5`
- **fileScope**:
  - `infra/terraform/modules/aws_queue_metrics/versions.tf`
  - `infra/terraform/modules/aws_queue_metrics/variables.tf`
  - `infra/terraform/modules/aws_queue_metrics/main.tf`
  - `infra/terraform/modules/aws_queue_metrics/outputs.tf`
  - `infra/terraform/modules/aws_queue_metrics/lambda/index.mjs`
  - `infra/terraform/modules/aws_data/outputs.tf`
  - `infra/terraform/modules/aws_app/main.tf`
  - `infra/terraform/modules/aws_app/outputs.tf`
  - `infra/terraform/modules/aws_stack/main.tf`
  - `infra/terraform/modules/aws_stack/variables.tf`
  - `infra/terraform/modules/aws_stack/outputs.tf`
  - `infra/terraform/envs/staging/outputs.tf`
  - `infra/terraform/envs/production/outputs.tf`
- **Verification**: `terraform fmt -check -recursive infra/terraform` + `terraform init -backend=false && terraform validate` on `envs/staging` & `envs/production` + Lambda unit tests

### T5 — Prometheus Metrics (`libs/common/src/metrics` + All 3 Services) (`P6-04`)
- **ACs served**: `AC-8`, `AC-9`, `AC-10`, `AC-11`, `AC-12`, `AC-14`
- **fileScope**:
  - `libs/common/package.json`
  - `pnpm-lock.yaml`
  - `libs/common/src/metrics/metrics.types.ts`
  - `libs/common/src/metrics/metrics.service.ts`
  - `libs/common/src/metrics/metrics.controller.ts`
  - `libs/common/src/metrics/metrics.interceptor.ts`
  - `libs/common/src/metrics/metrics.module.ts`
  - `libs/common/src/metrics/index.ts`
  - `libs/common/src/index.ts`
  - `libs/common/src/config/parse-config.ts` (if `METRICS_INTERNAL_TOKEN` added to `BaseServiceEnvSchema`)
  - `apps/identity-service/src/app.module.ts`
  - `apps/import-service/src/app.module.ts`
  - `apps/processing-service/src/app.module.ts`
  - `apps/processing-service/src/application/ports/processing-metrics.port.ts`
  - `apps/processing-service/src/application/process-import.use-case.ts`
  - `apps/processing-service/src/application/handle-dlq.use-case.ts`
- **Verification**: `pnpm build && pnpm typecheck && pnpm lint && pnpm test:unit`

### T6 — Phase 6 Unit & Contract Test Suites (`P6-01`..`P6-05`)
- **ACs served**: `AC-1`..`AC-14`
- **fileScope**:
  - `libs/common/src/__tests__/metrics.spec.ts`
  - `apps/processing-service/src/__tests__/process-import-metrics.spec.ts`
  - `tests/p6-could-have/queue-metrics-lambda.spec.ts`
  - `tests/p6-could-have/phase6-infra-and-docs.spec.ts`
- **Verification**: Red check against `base_commit` + full `pnpm test:unit` + `terraform validate` across all 5 roots

## Traceability & Readiness Lint

- Every AC (`AC-1`..`AC-14`) is mapped to at least one task: **PASS**.
- Every task cites its ACs, explicit `fileScope`, and concrete verification command: **PASS**.
- No circular dependencies between waves: **PASS**.
- No `domain/` framework imports planned (`ProcessingMetricsPort` stays in `application/ports/`): **PASS**.
