---
feature: "p6-could-have"
verdict: "APPROVED"
reviewed_commit: "dc5f3cd2df3691709e75901d8b6968a8c21be2a1"
diff_fingerprint: "1897b6d1c2d175c0d0c3063e7aea690ae2e95847"
review_cycle: 2
reviewer: "subagent"
security_review_ran: true
---

# Review Report: Phase 6 — Could-have (T3)

## 1. Verdict

- **Verdict**: `APPROVED`
- **Counts (Open)**: CRITICAL: 0 | HIGH: 0 | MEDIUM: 0 | LOW: 1 (`R-16`)
- **Counts (Resolved in Cycle 2)**: HIGH: 9 (`R-1`..`R-9`) | MEDIUM: 4 (`R-10`..`R-13`) | LOW: 2 (`R-14`, `R-15`)
- **Blocking open findings**: none
- **Independent verification executed (Cycle 2)**:
  - `terraform fmt -check -recursive infra/terraform` → exit `0`
  - `terraform init -backend=false && terraform validate` on `envs/local`, `envs/dev`, `envs/staging`, `envs/production`, `bootstrap` → all 5 exit `0`
  - Ruby `YAML.safe_load_file` on `.github/workflows/{ci,terraform-plan,deploy-dev,deploy-aws}.yml` → all 4 valid YAML
  - `pnpm build && pnpm typecheck && pnpm lint` → exit `0`
  - `pnpm format:check` → exit `0` ("All matched files use Prettier code style!")
  - `pnpm test:unit` → 22/22 suites, 61/61 tests PASS (including all 48 baseline unit tests + 13 Phase 6 unit/contract tests)
  - Note: `tflint`, `trivy`, and `actionlint` binaries are not installed in this environment; TFLint (`recommended` preset), Trivy (`AVD-AWS-*` HIGH/CRITICAL), and workflow expressions were audited manually across all modified and added files.

## 2. AC Compliance Table

| AC ID | Implemented At | Matches Spec? | Covering Test | Test Fails If Broken? | Notes |
| ----- | -------------- | ------------- | ------------- | --------------------- | ----- |
| AC-1 | `infra/terraform/envs/dev/{main,variables,outputs}.tf`, `terraform.tfvars.example` | YES | `tests/p6-could-have/phase6-infra-and-docs.spec.ts › AC-1 & AC-2` + `terraform validate` | YES | Validated via `terraform fmt -check` and `terraform validate` (exit `0`). |
| AC-2 | `docs/vps-dev-deployment.md` | YES | `tests/p6-could-have/phase6-infra-and-docs.spec.ts › AC-1 & AC-2` | YES | §3 now matches `deploy-dev.yml` backing-stores → migrate → rollout order (`R-14` fixed). |
| AC-3 | `infra/terraform/modules/aws_queue_metrics/{versions,variables,main,outputs}.tf`, `lambda/index.mjs`, `aws_stack/main.tf` | YES | `tests/p6-could-have/queue-metrics-lambda.spec.ts › AC-3`, `phase6-infra-and-docs.spec.ts › AC-3, AC-4 & AC-5` + `terraform validate` | YES | X-Ray write policy attached (`R-12` fixed); archive moved to gitignored `build/` (`R-15` fixed). |
| AC-4 | `infra/terraform/modules/aws_queue_metrics/main.tf:258-465`, `infra/terraform/modules/aws_data/main.tf:42-61` | YES | `tests/p6-could-have/phase6-infra-and-docs.spec.ts › AC-3, AC-4 & AC-5` + `terraform validate` | YES | KMS CMK grants `cloudwatch.amazonaws.com` `kms:Decrypt` & `kms:GenerateDataKey*` (`R-4` fixed); `ecs_task_restarts` covers all 3 services via `for_each` (`R-11` fixed). |
| AC-5 | `infra/terraform/modules/aws_app/main.tf:704-851`, `envs/{staging,production}/main.tf` | YES | `tests/p6-could-have/phase6-infra-and-docs.spec.ts › AC-3, AC-4 & AC-5` + `terraform validate` | YES | `SizeRestrictions_BODY` overridden to `count {}` (`R-3` fixed); `aws_cloudwatch_log_resource_policy.waf` added with `depends_on` (`R-5` fixed). |
| AC-6 | `infra/terraform/bootstrap/{versions,variables,main,outputs}.tf`, `terraform.tfvars.example` | YES | `tests/p6-could-have/phase6-infra-and-docs.spec.ts › AC-6` + `terraform validate` | YES | `dev` OIDC `sub` aligned to `environment:dev` (`R-2` fixed); `ecr:GetAuthorizationToken` granted (`R-7` fixed). |
| AC-7 | `.github/workflows/{ci,terraform-plan,deploy-dev,deploy-aws}.yml` | YES | `tests/p6-could-have/phase6-infra-and-docs.spec.ts › AC-7` + Ruby `YAML.safe_load_file` | YES | Fixed `.outputs.image_tag` (`R-1`), `env:`-only interpolation + validation (`R-6`), ECR/cluster pre-migration targets (`R-8`), unified ACM vars (`R-10`), and ordering/ref/injection assertions (`R-9`). See non-blocking `R-16`. |
| AC-8 | `libs/common/src/metrics/{metrics.module,metrics.controller,metrics.interceptor,metrics.service}.ts` | YES | `libs/common/src/__tests__/metrics.spec.ts › AC-8` | YES | `@Public()` bypasses `JwtAuthGuard`; route labels normalized to Express template. |
| AC-9 | `libs/common/src/metrics/metrics.controller.ts:7-35`, `libs/common/src/config/parse-config.ts:7-13` | YES | `libs/common/src/__tests__/metrics.spec.ts › AC-9 & R-13` | YES | SHA-256 + `crypto.timingSafeEqual` returns RFC 9457 `401`; empty/whitespace `METRICS_INTERNAL_TOKEN` coerced to `undefined` (`R-13` fixed). |
| AC-10 | `apps/processing-service/src/application/{process-import,handle-dlq}.use-case.ts`, `application/ports/processing-metrics.port.ts` | YES | `apps/processing-service/src/__tests__/process-import-metrics.spec.ts › AC-10` | YES | Exact metric counts/histograms/gauges verified; hexagonal boundary preserved (`domain/` untouched). |
| AC-11 | `apps/{identity,import,processing}-service/src/app.module.ts`, `runtime_docker/main.tf`, `aws_app/main.tf` | YES | `tests/p6-could-have/phase6-infra-and-docs.spec.ts › AC-11` | YES | All 3 services wire `MetricsModule`; Caddy & ALB return `404` for `/metrics`. |
| AC-12 | `libs/common/src/metrics/metrics.service.ts:35-49,186-188` | YES | `libs/common/src/__tests__/metrics.spec.ts › AC-12` | YES | Isolated `Registry` per instance; `onApplicationShutdown()` clears cleanly. |
| AC-13 | `docs/presigned-multipart-upload.md`, `README.md:396-404` | YES | `tests/p6-could-have/phase6-infra-and-docs.spec.ts › AC-13` | YES | Complete Mermaid diagram, REST contracts, checksum/duplicate strategies, security, trade-offs, and README link. |
| AC-14 | Full repository (`libs/`, `apps/`, `tests/`, `infra/terraform/`) | YES | `pnpm build && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test:unit` | YES | All checks exit `0`; 61/61 unit tests pass with zero regressions vs baseline. |

## 3. Findings

| ID | Severity | Confidence | Source | Location | Failure Scenario | Status |
| -- | -------- | ---------- | ------ | -------- | ---------------- | ------ |
| R-1 | HIGH | CONFIRMED | code-review | `.github/workflows/deploy-dev.yml:100,106` | `IMAGE_TAG` and `TF_VAR_image_tag` omitted `.outputs` on `needs.build-and-push-ghcr`, evaluating to `""` on deploy. **Verified fix**: both lines now use `${{ needs.build-and-push-ghcr.outputs.image_tag }}`, guarded by regression check in `phase6-infra-and-docs.spec.ts:175-179,211`. | fixed (verified in cycle 2) |
| R-2 | HIGH | CONFIRMED | security-review | `infra/terraform/bootstrap/main.tf:9` & `.github/workflows/deploy-dev.yml:71` | `dev` OIDC trust previously pinned `ref:refs/heads/main`, mismatching `environment: dev`. **Verified fix**: `bootstrap/main.tf:9` now sets `sub = "repo:${var.github_repository}:environment:dev"`, matching `deploy-dev.yml:71` and tested in `phase6-infra-and-docs.spec.ts:151,210`. | fixed (verified in cycle 2) |
| R-3 | HIGH | CONFIRMED | security-review | `infra/terraform/modules/aws_app/main.tf:727-734` | `AWSManagedRulesCommonRuleSet` without `SizeRestrictions_BODY` override blocked >8 KB file uploads on `POST /v1/imports`. **Verified fix**: added `rule_action_override { name = "SizeRestrictions_BODY" action_to_use { count {} } }`, validated via `terraform validate` and tested in `phase6-infra-and-docs.spec.ts:122`. | fixed (verified in cycle 2) |
| R-4 | HIGH | CONFIRMED | security-review | `infra/terraform/modules/aws_data/main.tf:42-61` & `infra/terraform/modules/aws_queue_metrics/main.tf:258-261` | KMS CMK key policy omitted `cloudwatch.amazonaws.com`, breaking alarm publishing to KMS-encrypted SNS. **Verified fix**: added `AllowCloudWatchAlarmsPublishToEncryptedSns` statement (`kms:Decrypt`, `kms:GenerateDataKey*` conditioned on `aws:SourceAccount`), validated and tested in `phase6-infra-and-docs.spec.ts:101-102`. | fixed (verified in cycle 2) |
| R-5 | HIGH | CONFIRMED | code-review | `infra/terraform/modules/aws_app/main.tf:808-851` | `aws_wafv2_web_acl_logging_configuration.public` lacked an `aws_cloudwatch_log_resource_policy` for `delivery.logs.amazonaws.com`. **Verified fix**: added scoped `aws_cloudwatch_log_resource_policy.waf` (with `aws:SourceAccount` & `aws:SourceArn` conditions) and `depends_on` on the logging configuration, validated and tested in `phase6-infra-and-docs.spec.ts:125-127`. | fixed (verified in cycle 2) |
| R-6 | HIGH | CONFIRMED | security-review | `.github/workflows/{deploy-dev,deploy-aws,terraform-plan}.yml` | Untrusted GitHub expressions and SSH key secret were previously interpolated directly in `run:` scripts and remote SSH commands. **Verified fix**: all dynamic expressions (`inputs.image_tag`, `github.ref_name`, `github.base_ref`, `secrets.DEV_VPS_SSH_KEY`, `matrix.env`) are passed via step `env:`, `IMAGE_TAG` / `OWNER_LOWER` / `MIGRATE_IMAGE` are regex-validated before use or single-quoted SSH invocation, and `phase6-infra-and-docs.spec.ts:181-185` enforces zero direct `inputs`/`secrets`/`ref` interpolation in `run:` blocks. | fixed (verified in cycle 2) |
| R-7 | HIGH | CONFIRMED | security-review | `infra/terraform/bootstrap/main.tf:331-337` | `aws_env_rollout` omitted `ecr:GetAuthorizationToken`, breaking `amazon-ecr-login@v2` in staging/production deploys. **Verified fix**: added `EcrAuthorizationToken` statement granting `ecr:GetAuthorizationToken` on `resources = ["*"]` with justified `# trivy:ignore:AVD-AWS-0057`, validated and tested in `phase6-infra-and-docs.spec.ts:154`. | fixed (verified in cycle 2) |
| R-8 | HIGH | CONFIRMED | code-review | `.github/workflows/deploy-aws.yml:60-117,141-197` | Fresh staging/production deploys previously pushed to non-existent ECR repos and omitted `aws_ecs_cluster.this` (and migrate IAM/log prerequisites) from the pre-migration targeted apply. **Verified fix**: both `deploy-staging` and `deploy-production` now run targeted apply for `network`, `data`, `aws_ecr_repository.services`, `aws_cloudwatch_log_group.services`, `aws_ecs_cluster.this`, execution/migrate IAM roles & policies, and `aws_ecs_task_definition.migrate` BEFORE ECR push, then run one-shot `aws ecs run-task` migrate, then full `terraform apply` rollout; order verified in `phase6-infra-and-docs.spec.ts:223-254`. | fixed (verified in cycle 2) |
| R-9 | HIGH | CONFIRMED | code-review | `tests/p6-could-have/phase6-infra-and-docs.spec.ts:158-255` | Cycle 1 AC-7 test only ran basic substring checks and missed `R-1`, `R-6`, and `R-8`. **Verified fix**: test now validates top-level workflow structure, `needs.<job>.outputs|result` references (`R-1`), `run:` block injection hygiene (`R-6`), unified ACM vars (`R-10`), and exact backing-store/ECR → migrate → rollout ordering across `deploy-dev.yml` and `deploy-aws.yml` (`R-8`). Residual full-parser gap tracked as non-blocking `R-16`. | fixed (verified in cycle 2) |
| R-10 | MEDIUM | CONFIRMED | code-review | `.github/workflows/terraform-plan.yml:62-66,87` vs `.github/workflows/deploy-aws.yml:63,114,144,195` | ACM certificate variable names previously differed between `terraform-plan.yml` and `deploy-aws.yml`. **Verified fix**: both workflows now consistently read `STAGING_ACM_CERT_ARN` and `PRODUCTION_ACM_CERT_ARN`, verified in `phase6-infra-and-docs.spec.ts:203-205`. | fixed (verified in cycle 2) |
| R-11 | MEDIUM | CONFIRMED | code-review | `infra/terraform/modules/aws_queue_metrics/{main,variables,outputs}.tf`, `aws_stack/main.tf:71` | `ecs_task_restarts` previously monitored only `processing-service`. **Verified fix**: refactored to `ecs_service_names` map (`identity`, `import`, `processing`) with `for_each = var.ecs_service_names`, wired from `module.app.service_names`, validated and tested in `phase6-infra-and-docs.spec.ts:107-108,116`. | fixed (verified in cycle 2) |
| R-12 | MEDIUM | CONFIRMED | code-review | `infra/terraform/modules/aws_queue_metrics/main.tf:89-92` | Active X-Ray tracing on `queue_metrics` Lambda lacked IAM write permissions. **Verified fix**: attached `arn:aws:iam::aws:policy/AWSXRayDaemonWriteAccess` to `aws_iam_role.lambda`, validated and tested in `phase6-infra-and-docs.spec.ts:91`. | fixed (verified in cycle 2) |
| R-13 | MEDIUM | CONFIRMED | code-review | `libs/common/src/config/parse-config.ts:7-13` | `METRICS_INTERNAL_TOKEN: z.string().min(1).optional()` rejected empty string `METRICS_INTERNAL_TOKEN=` at startup. **Verified fix**: replaced with `z.string().optional().transform(...)` trimming empty/whitespace values to `undefined`, verified by regression test `libs/common/src/__tests__/metrics.spec.ts:140-154`. | fixed (verified in cycle 2) |
| R-14 | LOW | CONFIRMED | code-review | `docs/vps-dev-deployment.md:50-56` | §3 previously listed full `terraform apply` before migration. **Verified fix**: aligned §3 to backing stores → one-shot migration (`--env-file /dev/stdin`) → full `terraform apply`, verified in `phase6-infra-and-docs.spec.ts:74-77`. | fixed (verified in cycle 2) |
| R-15 | LOW | CONFIRMED | code-review | `infra/terraform/modules/aws_queue_metrics/main.tf:10` | Lambda archive previously wrote under `${path.root}/.terraform/`. **Verified fix**: moved `output_path` to `${path.module}/build/bankrec-queue-metrics-${var.env_name}.zip` (`build/` is gitignored at `.gitignore:17`). | fixed (verified in cycle 2) |
| R-16 | LOW | CONFIRMED | code-review | `tests/p6-could-have/phase6-infra-and-docs.spec.ts:166-174` | `phase6-infra-and-docs.spec.ts` checks YAML syntax via regexes (no leading tabs + top-level keys) rather than a full YAML parser library (none is installed in `package.json`), so malformed nested YAML indentation in a future workflow edit would not fail the Jest test locally (though GitHub Actions rejects it and all 4 current files were independently verified with `YAML.safe_load_file`). **Fix**: Optionally add a lightweight devDependency like `yaml` (or run `actionlint` in CI) in a future polish pass. | open |

## 4. Suppression Scan Results

- **Diff against `dc5f3cd` (excluding `history/`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`)**:
  - 3 `trivy:ignore` annotations in Terraform, all reviewed and **justified**:
    1. `infra/terraform/bootstrap/main.tf:331` — `# trivy:ignore:AVD-AWS-0057 ecr:GetAuthorizationToken does not support resource-level ARNs in AWS IAM (R-7).` (AWS IAM requires `resources = ["*"]` for `ecr:GetAuthorizationToken`.)
    2. `infra/terraform/modules/aws_queue_metrics/main.tf:43` — `# trivy:ignore:AVD-AWS-0104 Egress restricted strictly to TCP 443 for Secrets Manager and CloudWatch AWS APIs.` (Consistent with `aws_network/main.tf`; private-subnet Lambda requires TCP 443 egress via NAT to reach AWS APIs.)
    3. `infra/terraform/modules/aws_queue_metrics/main.tf:110` — `# trivy:ignore:AVD-AWS-0057 cloudwatch:PutMetricData requires resource "*" and is restricted by cloudwatch:namespace condition.` (AWS IAM does not support resource-level ARNs for `cloudwatch:PutMetricData`; access is scoped via `StringEquals` on `cloudwatch:namespace`.)
  - Zero hits for `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, `as any`, `: any`, `.skip(`, `.only(`, `TODO`, `FIXME`, `console.log`, or `debugger`.

## 5. Security Review Summary (`tp-security-review` — `code-review` mode, Cycle 2)

- **Standards Loaded**: Generic fallback (`tp-security-review/SECURITY_STANDARDS.md`; no project-local `docs/SECURITY_STANDARDS.md` present).
- **CRITICAL Gate (C1–C6)**:
  - **C1 (Unauthenticated endpoints)**: PASS — `GET /metrics` is intentionally `@Public()` for VPC/internal Prometheus scraping, explicitly blocked (`404`) by both ALB listener rules and Caddyfile, and supports optional `METRICS_INTERNAL_TOKEN` verified via SHA-256 + `crypto.timingSafeEqual`.
  - **C2 (Injection vectors)**: PASS — Application and Lambda code use safe encoding (`encodeURIComponent`, no raw SQL); all GitHub Actions dynamic expressions and secrets now pass strictly via `env:` with strict regex validation before shell/SSH use (`R-6` fixed).
  - **C3 (Sensitive fields in API response)**: PASS — Prometheus metrics expose only bounded low-cardinality labels (`service`, `method`, `route`, `status_code`, `file_type`, `status`, `outcome`, `queue`); Express route templates prevent raw IDs/PII in `route`; `x-internal-token` is redacted in Pino logs; Lambda error messages never leak credentials.
  - **C4 (Hardcoded secrets)**: PASS — Zero hardcoded credentials, keys, or tokens; all Terraform secret variables are marked `sensitive = true`.
  - **C5 (Tenant isolation)**: PASS — Single-tenant architecture with per-client `uploaded_by` attribution untouched.
  - **C6 (Compliance violations)**: PASS (no frameworks declared in `docs/SECURITY_STANDARDS.md`).
- **Security Verdict**: **APPROVED** — zero open CRITICAL or HIGH security issues.
- **Advisory Compliance Frameworks**: Based on banking/financial transaction processing in Vietnam (VND amounts, `+07:00` timestamps), consider declaring **ISO 27001** and **NĐ 13/2023** in `docs/SECURITY_STANDARDS.md`.
- **Optional Tooling Recommendations**: Run `tflint --recursive --chdir=infra/terraform`, `trivy config --severity CRITICAL,HIGH infra/terraform` (already wired in `.github/workflows/ci.yml`), and consider adding `actionlint` to CI for static GitHub Actions linting.

## 6. Open Questions

1. **AWS deploy role Terraform provisioning scope (`infra/terraform/bootstrap/main.tf:326-398`)**: The comment on line 327 notes that `aws_env_rollout` scopes ECR/ECS rollout permissions and full Terraform provisioning permissions should be attached via an explicit org permission boundary in target AWS accounts. Confirm that operators will attach the org-bounded provisioning policy before running `deploy-aws.yml` against a real AWS account.
2. **`deploy-dev.yml` GHCR authentication on VPS**: `deploy-dev.yml:155` runs `docker pull ghcr.io/<owner>/migrate:<tag>` on the VPS over SSH. Confirm that GHCR packages remain public (per §13) or that operators run the one-time `docker login ghcr.io` prerequisite documented in `docs/vps-dev-deployment.md:32`.
