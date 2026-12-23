# Build Log: Phase 6 — Could-have (T3)

- **Base Commit**: `dc5f3cd2df3691709e75901d8b6968a8c21be2a1`
- **Branch**: `feat/p6-could-have`
- **Date**: 2026-12-23

## Waves Executed

1. **Wave 1 (`P6-01`, `P6-03`, `P6-05`)**:
   - Created `infra/terraform/envs/dev/{main,variables,outputs}.tf`, `terraform.tfvars.example`, and `docs/vps-dev-deployment.md`. Exported `app_containers` & `caddy_container` from `infra/terraform/modules/runtime_docker/outputs.tf` (minor scope extension to match `envs/dev` outputs).
   - Created `infra/terraform/bootstrap/{versions,variables,main,outputs}.tf`, `terraform.tfvars.example`.
   - Created `.github/workflows/{terraform-plan,deploy-dev,deploy-aws}.yml` and updated `.github/workflows/ci.yml` to validate all 5 Terraform roots (`local`, `dev`, `staging`, `production`, `bootstrap`).
   - Created `docs/presigned-multipart-upload.md` and added Section 11 links in `README.md`.
2. **Wave 2 (`P6-02`)**:
   - Created `infra/terraform/modules/aws_queue_metrics/{versions,variables,main,outputs}.tf` and `lambda/index.mjs` (EventBridge Scheduler 1m → VPC Lambda querying RabbitMQ Management API for `import.commands.q` & `import.commands.dlq` → `QueueReady`/`DlqReady` custom CloudWatch metrics, `QueueReady` ECS target-tracking autoscaling, KMS-encrypted SNS topic + 6 CloudWatch alarms).
   - Added conditional AWS WAFv2 Web ACL + ALB association + KMS-encrypted WAF log group to `infra/terraform/modules/aws_app/main.tf` (enabled in `production`, disabled in `staging`), exported alarm/deploy outputs in `aws_data`, `aws_app`, `aws_stack`, and `envs/{staging,production}/outputs.tf`.
   - Verified `terraform fmt -recursive` and `terraform init -backend=false && terraform validate` across all 5 roots (`logs/build-terraform.log`, exit `0`).
3. **Wave 3 (`P6-04`)**:
   - Added `prom-client` (`15.1.3`) to `libs/common/package.json`.
   - Implemented `libs/common/src/metrics/{metrics.types,metrics.service,metrics.controller,metrics.interceptor,metrics.module,index}.ts` and added optional `METRICS_INTERNAL_TOKEN` to `BaseServiceEnvSchema`.
   - Wired `MetricsModule.forRoot(...)` into `apps/{identity,import,processing}-service/src/app.module.ts`.
   - Added framework-free `ProcessingMetricsPort` and instrumented `ProcessImportUseCase` (job duration, valid/invalid row counts, rows/s, batch duration) and `HandleDlqUseCase` (DLQ counter & depth using `QUEUES.IMPORT_COMMANDS_DLQ`).
   - Added Node 22/24 globals block for `**/*.mjs` in `eslint.config.mjs` (justified scope extension so `lambda/index.mjs` passes ESLint cleanly without any suppression comments).
4. **Wave 4 (`T6` Tests)**:
   - Added `libs/common/src/__tests__/metrics.spec.ts`, `apps/processing-service/src/__tests__/process-import-metrics.spec.ts`, `tests/p6-could-have/queue-metrics-lambda.spec.ts`, and `tests/p6-could-have/phase6-infra-and-docs.spec.ts`.

## Build Heal Attempts

1. Fixed `envs/dev/outputs.tf` references to `runtime_docker` outputs (added `app_containers` & `caddy_container` outputs to `runtime_docker`).
2. Fixed `QUEUES.COMMANDS_DLQ` → `QUEUES.IMPORT_COMMANDS_DLQ` in `handle-dlq.use-case.ts` and aligned `aws_queue_metrics` default command queue to `import.commands.q` (matching `libs/contracts/src/topology.ts`).
3. Added `**/*.mjs` Node globals in `eslint.config.mjs` for `lambda/index.mjs`.
4. Switched `MetricsController.getMetrics` to `@Res({ passthrough: true })` and updated histogram default-label order assertion in `process-import-metrics.spec.ts`.

## Suppressions Justification

- Zero TypeScript/ESLint/Jest suppressions (`@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `as any`, `.skip`, `.only`).
- Two documented `trivy:ignore` annotations in `infra/terraform/modules/aws_queue_metrics/main.tf`:
  - `AVD-AWS-0104`: Lambda HTTPS egress restricted strictly to TCP 443 for AWS Secrets Manager & CloudWatch APIs (same pattern as `aws_network`).
  - `AVD-AWS-0057`: `cloudwatch:PutMetricData` does not support resource-level ARNs in AWS IAM and is strictly restricted via `StringEquals` on `cloudwatch:namespace = [var.metric_namespace]`.
