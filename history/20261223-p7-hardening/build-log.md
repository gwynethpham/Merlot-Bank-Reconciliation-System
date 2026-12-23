---
feature: "p7-hardening"
status: "completed"
mode: "planned"
base_commit: "f66bc3a93da4e863bebead810a1e8485eeb60e27"
branch: "feat/p7-hardening"
completed_at: "2026-12-23T09:35:00Z"
---

# Build Execution Log: Phase 7 — Reliability, Security & Release Hardening (Waves 1–3)

## 1. Wave Execution Summary

| Wave | Task | Tickets | ACs Served | Verification | Exit | Log | Status |
| ---- | ---- | ------- | ---------- | ------------ | ---- | --- | ------ |
| 1 | T1: Wave 1 fixes & verification | P7-01, P7-02, P7-03, P7-06, P7-07, P7-08, P7-10, P7-11 | AC-1, AC-2, AC-3, AC-6, AC-7, AC-8, AC-10, AC-11 | `pnpm build && pnpm typecheck && pnpm lint` + Testcontainers | 0 | `logs/stage4-integration.log` | DONE |
| 2 | T2: Shared error-page DTO & attempt fencing | P7-04, P7-16 | AC-4, AC-16 | `pnpm build && pnpm typecheck` + `wave2-hardening.integration.spec.ts` | 0 | `logs/stage4-integration.log` | DONE |
| 2 | T3: Excel 1904 dates & XLSX single-pass metadata | P7-05, P7-18 | AC-5, AC-18 | `xlsx.parser.spec.ts`, `row-validator.spec.ts`, 10-sheet benchmark (500ms→84ms) | 0 | `logs/stage4-unit.log` | DONE |
| 2 | T4: ECS S3 default creds & verified Postgres TLS | P7-09, P7-14 | AC-9, AC-14 | `host-env-and-tls.spec.ts` | 0 | `logs/stage4-unit.log` | DONE |
| 2 | T5: Shared PG quota, token guard, CSV/batch byte caps & durable S3 cleanup | P7-15, P7-17 | AC-15, AC-17 | `wave2-hardening.integration.spec.ts`, `host-env-and-tls.spec.ts`, `csv.parser.spec.ts` | 0 | `logs/stage4-integration.log` | DONE |
| 3 | T6: SeaweedFS pinned/auth, Terraform OIDC/TLS/backends & workflows | P7-12, P7-13, P7-14, P7-19 | AC-12, AC-13, AC-14, AC-19 | `terraform validate` (5/5 roots), Ruby YAML (4/4), `infra-and-security-contracts.spec.ts` | 0 | `logs/stage4-unit.log` | DONE |
| 3 | T7: `exceljs>uuid` override & docs alignment | P7-20 + docs | AC-20 | `pnpm install --frozen-lockfile && pnpm audit --prod` (0 vulns) | 0 | `logs/stage4-audit.log` | DONE |

## 2. Build & Static Check Results

- **Build**: `pnpm build` → exit `0` (`logs/stage4-build.log`)
- **Typecheck**: `pnpm typecheck` → exit `0` (`logs/stage4-typecheck.log`), new errors vs baseline: 0
- **Linter**: `pnpm lint` → exit `0` (`logs/stage4-lint.log`), new errors vs baseline: 0
- **Formatter**: `pnpm format:check` → exit `0` (`logs/stage4-format.log`)
- **Prod Dependency Audit**: `pnpm audit --prod` → exit `0`, `No known vulnerabilities found` (`logs/stage4-audit.log`)

## 3. Scope Check

- Out-of-scope files: none (all 72 modified/added files trace directly to `execution-plan.md` tasks T1–T7 and tests).

## 4. Suppression & Stub Scan

- Diff scan hits: `NONE`
- Untracked scan hits: `NONE`
- Unjustified suppressions: `0`

## 5. Remediation Log (Stage 5 Cycle 1 → Cycle 2)

| Finding | Severity | Fix Summary | Verification Evidence |
| ------- | -------- | ----------- | --------------------- |
| R-1 | HIGH | `upload-import.use-case.ts`: replaced `.catch(() => null)` on `findById` with explicit `try/catch`; when reconciliation DB lookup fails (state unknown), preserve S3 source object and rethrow without deleting. | `wave2-hardening.integration.spec.ts` (Case B: `findById` throws transient DB error → 0 S3 deletes, job stays `QUEUED`) |
| R-2 | HIGH | `wave2-hardening.integration.spec.ts`: replaced stub assertion with real `UploadImportUseCase.execute()` invocations using valid multipart streams where `finalizeUpload` commits `QUEUED` then throws disconnect error (both with normal `findById` and failing `findById`). | `logs/stage4-c2-integration.log` |
| R-3 | HIGH | `token-rate-limiter.ts` + `token.controller.ts`: switched `POST /oauth/token` to dual-key enforcement (`ip:<ip>` + `ip_client:<ip>:<client>`) with O(1) FIFO eviction at `maxKeys = 10_000`. | `host-env-and-tls.spec.ts` (unit dual-key + FIFO cap + live NestJS HTTP `429` + `Retry-After`) |
| R-4 | HIGH | `runtime_docker/main.tf` + `apps/{identity,import,processing}-service/src/main.ts`: wired real TLS server termination across all 6 internal backends (Postgres `-c ssl=on`, RabbitMQ `30-bankrec-tls.conf` `:5671`, SeaweedFS `-s3.cert.file`, NestJS `httpsOptions` via `TLS_CERT_PATH`/`TLS_KEY_PATH`, and Caddy `tls_trusted_ca_certs`). | `logs/stage4-c2-terraform.log` (`5/5` valid), `infra-and-security-contracts.spec.ts` |
| R-5 | HIGH | `aws_app/main.tf`: kept `JWKS_URI` and `PROCESSING_SERVICE_URL` on loopback `http://` for ECS Service Connect Envoy sidecars (transparent mTLS when PCA TLS is enabled), added `precondition` requiring `service_connect_tls_pca_arn` & `service_connect_tls_role_arn` together, and added `ignore_changes = [task_definition]` on ECS services. | `logs/stage4-c2-terraform.log`, `infra-and-security-contracts.spec.ts` |
| R-6 | HIGH | `deploy-aws.yml` + `bootstrap/main.tf`: kept all `terraform apply` steps strictly in `provision-*` (without unpushed `TF_VAR_image_tag`); `deploy-*` performs only ECR push → `aws ecs register-task-definition` → one-shot `aws ecs run-task` migrate → `aws ecs update-service` → `aws ecs wait services-stable`; added scoped `provision_aws_stack` policy to `github_provision` and `ecs:RegisterTaskDefinition`/`ecs:DescribeTaskDefinition` + read-only tfstate access to `github_deploy` (`staging`/`production`). | `logs/stage4-c2-terraform.log`, `logs/stage4-c2-yaml.log`, `infra-and-security-contracts.spec.ts`, `phase6-infra-and-docs.spec.ts` |
| R-7 | HIGH | `xlsx.parser.ts`: updated streaming `<si>` and `<row>` tag scanning to match optional XML namespace prefixes (`<(?:[A-Za-z0-9_-]+:)?si\b`, `<(?:[A-Za-z0-9_-]+:)?row\b`). | `xlsx.parser.spec.ts` (`R-7 & R-8` synthetic `<x:si>` / `<x:row>` ZIP test) |
| R-8 | MEDIUM | `xlsx.parser.ts`: parsed OOXML ISO `t="d"` dates via timezone-independent `parseOoxmlIsoDateWallClock` instead of host-local `new Date(rawValue)`. | `xlsx.parser.spec.ts` (`2026-12-23T10:30:00` → `2026-12-23T10:30:00+07:00`) |
| R-9 | MEDIUM | Added runtime tests: Postgres TLS socket verification for `createImportPgPool` & `runMigrations` (`host-env-and-tls.spec.ts`), HTTP `429` + `Retry-After` on `POST /oauth/token` (`host-env-and-tls.spec.ts`), `GET /v1/imports/:id/errors?format=json` `fileName` + schema validation (`reaper-errors.integration.spec.ts`), and Client B `POST /v1/imports/:id/confirm` (`upload-idempotency.integration.spec.ts`). | `logs/stage4-c2-unit.log`, `logs/stage4-c2-integration.log` |
| R-10 | LOW | Updated `docs/instruction.md` §10.7 PR plan row and added `runtime_docker/main.tf` precondition rejecting incomplete `s3_processing_*` credential pairs. | `infra-and-security-contracts.spec.ts`, `logs/stage4-c2-terraform.log` |
| R-11 | LOW | `import-job.repository.ts`: excluded `UPLOADING` and retryable `FAILED` (`failure_reason IS DISTINCT FROM 'UPLOAD_ABORTED'`) in `claimPendingObjectCleanups`. | `wave2-hardening.integration.spec.ts` |
| R-12 | HIGH | `docker-compose.yml:215-216`: restored `import-service` `S3_ACCESS_KEY`/`S3_SECRET_KEY` to write-capable `${S3_ACCESS_KEY:?...}`/`${S3_SECRET_KEY:?...}` while keeping `processing-service` on read-only `${S3_PROCESSING_*:-...}`. | `infra-and-security-contracts.spec.ts` (`AC-12`, per-service Compose assertions) |
| R-13 | HIGH | `infra/terraform/bootstrap/main.tf:365-415`: removed erroneous `each.value.aws_ecs` ternary from `provision_state_access` so `github_provision` keeps unconditional write/lockfile/KMS encrypt state permissions (keeping read-only state scoping strictly on `deploy_state_access`). | `terraform validate` (`bootstrap`), `infra-and-security-contracts.spec.ts` (`AC-19`) |
| R-14 | HIGH | `.github/workflows/deploy-aws.yml:67,204`: restored required `TF_VAR_image_tag` in `provision-staging` and `provision-production` (safe against premature rollout because `aws_ecs_service` uses `ignore_changes = [task_definition]`). | `Ruby YAML.safe_load_file`, `infra-and-security-contracts.spec.ts` (`AC-19`) |
