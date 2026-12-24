## Summary

Implements all five Phase 6 (T3 Could-have) deliverables from ClickUp list `1100320000234985` aligned with `docs/instruction.md` (§10.4–§10.7, §12, §14), stacked cleanly on Phase 5 (`feat/p5-buffer-tests-ci-terraform`):

- **`P6-01` (`envs/dev` VPS + Runbook)**: Added [`infra/terraform/envs/dev`](infra/terraform/envs/dev/main.tf) reusing `modules/runtime_docker` over SSH (`ssh://deploy@vps:22`, `run_apps_in_containers = true`, `bind_ip = "127.0.0.1"`, `enable_tls = true` Caddy on `80`/`443` only, S3 remote state with `use_lockfile = true`) plus [`docs/vps-dev-deployment.md`](docs/vps-dev-deployment.md) covering manual VPS prerequisites, Caddy routing, migration-before-rollout sequence, and nightly `pg_dump` backup cron.
- **`P6-02` (`aws_queue_metrics` Lambda + CloudWatch Alarms + Production WAFv2)**: Added [`infra/terraform/modules/aws_queue_metrics`](infra/terraform/modules/aws_queue_metrics/main.tf) with a 1-minute EventBridge Scheduler, VPC Node.js 22 Lambda (`lambda/index.mjs`) polling Amazon MQ RabbitMQ 4.2 Management API (`import.commands.q` and `import.commands.dlq`) to publish `QueueReady`/`DlqReady` (`BankRec/RabbitMQ`), `QueueReady` target-tracking autoscaling on `processing-service`, KMS-encrypted SNS alerts topic (with `cloudwatch.amazonaws.com` CMK permissions), and CloudWatch alarms covering DLQ depth, ALB 5xx, ECS task deficit across all 3 services, RDS CPU, RDS free storage, and Amazon MQ memory. Added conditional regional AWS WAFv2 (`AWSManagedRulesCommonRuleSet` with `SizeRestrictions_BODY` count override for large CSV/XLSX uploads, `AWSManagedRulesKnownBadInputsRuleSet`, per-IP rate limit, KMS-encrypted CloudWatch logging + resource policy) on the public ALB when `enable_waf = true` (`production` only).
- **`P6-03` (Terraform Bootstrap & CD Pipelines)**: Added [`infra/terraform/bootstrap`](infra/terraform/bootstrap/main.tf) (local state, KMS-encrypted versioned S3 state bucket, GitHub OIDC provider, least-privilege `plan` and per-env `dev`/`staging`/`production` OIDC IAM roles with ECR auth/push & ECS rollout permissions). Added `.github/workflows/terraform-plan.yml` (PR plan), `.github/workflows/deploy-dev.yml` (`main` → GHCR → VPS dev apply + stdin-piped one-shot `migrate` before app rollout), and `.github/workflows/deploy-aws.yml` (`v*` → staging infra/ECR/ECS `RunTask` migrate/rollout → manual `environment: production` gate → production deploy). Extended `.github/workflows/ci.yml` to validate all 5 Terraform roots (`local`, `dev`, `staging`, `production`, `bootstrap`).
- **`P6-04` (Internal Prometheus Metrics)**: Added `prom-client` `MetricsModule` (`libs/common/src/metrics/`) exposing internal-only `GET /metrics` (`@Public()` with optional `METRICS_INTERNAL_TOKEN` timing-safe check; never routed by Caddy or ALB) wired into `identity-service`, `import-service`, and `processing-service`, plus `ProcessImportUseCase` & `HandleDlqUseCase` operational metrics (job duration, valid/invalid row counts, rows/s, batch duration, DLQ counters/depth) with zero PII/row content in labels.
- **`P6-05` (Presigned Multipart Upload Design)**: Added [`docs/presigned-multipart-upload.md`](docs/presigned-multipart-upload.md) detailing triggers, Mermaid sequence diagram, proposed `/v1/imports/multipart/*` API contracts, checksum/duplicate detection strategies, KMS/CORS/reaper security controls, and direct-stream vs presigned-multipart trade-offs, cross-linked in `README.md`.

## Acceptance Criteria & Verification Evidence

| AC | Scope | Status | Evidence |
| -- | ----- | ------ | -------- |
| AC-1 | `P6-01` `envs/dev` Terraform config & validation | PASS (RED→GREEN) | `terraform validate` (`envs/dev`) + `tests/p6-could-have/phase6-infra-and-docs.spec.ts` |
| AC-2 | `P6-01` VPS prerequisites, Caddy, migration & `pg_dump` runbook | PASS (RED→GREEN) | `docs/vps-dev-deployment.md` + `phase6-infra-and-docs.spec.ts` |
| AC-3 | `P6-02` `aws_queue_metrics` Lambda, Scheduler & `QueueReady` autoscaling | PASS (RED→GREEN) | `terraform validate` (`staging`, `production`) + `tests/p6-could-have/queue-metrics-lambda.spec.ts` |
| AC-4 | `P6-02` KMS-encrypted SNS + 6 CloudWatch alarms (3-service ECS deficit) | PASS (RED→GREEN) | `terraform validate` (`staging`, `production`) + `phase6-infra-and-docs.spec.ts` |
| AC-5 | `P6-02` Conditional AWS WAFv2 (`production` on, `staging` off) | PASS (RED→GREEN) | `terraform validate` (`staging`, `production`) + `phase6-infra-and-docs.spec.ts` |
| AC-6 | `P6-03` `infra/terraform/bootstrap` (state bucket + GitHub OIDC roles) | PASS (RED→GREEN) | `terraform validate` (`bootstrap`) + `phase6-infra-and-docs.spec.ts` |
| AC-7 | `P6-03` CD workflows (`terraform-plan`, `deploy-dev`, `deploy-aws`) + 5-root CI | PASS (RED→GREEN) | Ruby `YAML.safe_load_file` (4/4 valid) + `phase6-infra-and-docs.spec.ts` |
| AC-8 | `P6-04` `GET /metrics` Prometheus exposition under active `JwtAuthGuard` | PASS (RED→GREEN) | `libs/common/src/__tests__/metrics.spec.ts` |
| AC-9 | `P6-04` `METRICS_INTERNAL_TOKEN` 401 `problem+json` rejection / 200 accept | PASS (RED→GREEN) | `libs/common/src/__tests__/metrics.spec.ts` |
| AC-10 | `P6-04` Job duration, rows processed, rows/s, batch duration, DLQ metrics | PASS (RED→GREEN) | `apps/processing-service/src/__tests__/process-import-metrics.spec.ts` |
| AC-11 | `P6-04` All 3 services wire `MetricsModule`; Caddy & ALB block `/metrics` | PASS (RED→GREEN) | `phase6-infra-and-docs.spec.ts` |
| AC-12 | `P6-04` Isolated per-service registries & clean `onApplicationShutdown` | PASS (RED→GREEN) | `libs/common/src/__tests__/metrics.spec.ts` |
| AC-13 | `P6-05` Presigned multipart upload design note linked in `README.md` | PASS (RED→GREEN) | `docs/presigned-multipart-upload.md` + `phase6-infra-and-docs.spec.ts` |
| AC-14 | Preservation — build, typecheck, lint, format, unit suite | PASS | `pnpm build`, `typecheck`, `lint`, `prettier`, `pnpm test:unit` (`22/22` suites, `61/61` tests, `0` regressions) |

## Review Verdict & Open Non-Blocking Notes

- **Independent Code & Security Review**: `APPROVED` (Cycle 2 — all 15 Cycle 1 findings `R-1`..`R-15` fixed and verified; 0 CRITICAL, 0 HIGH, 0 MEDIUM open).
- **Open LOW finding**:
  - `R-16` (LOW): `tests/p6-could-have/phase6-infra-and-docs.spec.ts` validates workflow YAML syntax structurally via regex rather than a JS YAML parser dependency (none installed in `package.json`); all 4 workflows were independently verified via Ruby `YAML.safe_load_file`.

## Assumptions & Residual Risks

- All Terraform roots (`local`, `dev`, `staging`, `production`, `bootstrap`) are validate-only in this repository (never applied; zero AWS/VPS cost incurred).
- `P6-05` is design-only per ticket scope; no runtime multipart endpoints or DB schema migrations were added.
- Live GitHub Actions CI (`tflint --recursive`, `trivy config`, `docker compose build` + Trivy image scans with `prom-client`, and Testcontainers) will run automatically on this PR.
