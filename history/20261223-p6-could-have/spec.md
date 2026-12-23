---
feature: p6-could-have
status: approved
source_type: clickup
source_id: "1100320000234985"
source_url: "https://app.clickup.com/1100320000031059/v/l/li/1100320000234985"
security_signals:
  - Auth (internal /metrics token guard option, GitHub OIDC IAM trust conditions)
  - Public API (WAFv2 on production ALB; Caddy TLS edge on VPS dev; /metrics must remain internal-only)
  - Infrastructure & Secrets (Terraform bootstrap S3 state bucket, KMS encryption, Secrets Manager access in Lambda)
---

# Specification: Phase 6 — Could-have (T3)

## 1. Context & Goal

Complete all five T3 ("Could-have") deliverables in ClickUp List `1100320000234985` (`Phase 6 — Could-have`) aligned with `docs/instruction.md` (§10.4, §10.5, §10.6, §10.7, §12, §14), building cleanly on Phase 5 (`feat/p5-buffer-tests-ci-terraform`, base commit `dc5f3cd`):

1. **`P6-01` (`z8qgvcru2c`)**: `infra/terraform/envs/dev` — single-VPS dev environment reusing `modules/runtime_docker` over SSH (`kreuzwerker/docker` `ssh://deploy@vps:22`) with GHCR SHA-tagged images, Caddy TLS on 80/443 only, `bind_ip = "127.0.0.1"`, and documented VPS prerequisites + nightly `pg_dump` backup cron (`docs/vps-dev-deployment.md`).
2. **`P6-02` (`z8qgvcru2e`)**: `infra/terraform/modules/aws_queue_metrics` + CloudWatch alarms + AWS WAFv2 on production ALB — EventBridge Scheduler (1-minute rate) invoking a VPC Lambda querying the Amazon MQ RabbitMQ 4.2 Management API over HTTPS to publish `QueueReady` and `DlqReady` custom metrics (`BankRec/RabbitMQ`), wired to ECS `processing-service` target-tracking autoscaling, KMS-encrypted SNS alert alarms (DLQ > 0, ALB 5xx, ECS task restarts/deficit, RDS CPU & free storage, MQ memory), and regional AWS WAFv2 Web ACL on the public ALB when `enable_waf = true`.
3. **`P6-03` (`z8qgvcru2f`)**: `infra/terraform/bootstrap` + GitHub Actions CD workflows — local-state bootstrap creating the versioned KMS-encrypted S3 Terraform state bucket, GitHub OIDC provider, and per-environment least-privilege deploy/plan IAM roles; plus `.github/workflows/terraform-plan.yml` (PR plan), `.github/workflows/deploy-dev.yml` (merge to `main` → GHCR + VPS dev deploy + migration job), and `.github/workflows/deploy-aws.yml` (tag `v*` → ECR + staging auto-apply + migration ECS task → manual approval GitHub Environment → production apply + migration ECS task).
4. **`P6-04` (`z8qgvcru2j`)**: Prometheus metrics (`libs/common/src/metrics`) using `prom-client` exposed on internal-only `GET /metrics` across `identity-service`, `import-service`, and `processing-service`, recording HTTP latency/counters, job duration, rows processed, rows/s throughput, batch duration, and DLQ counters/depth.
5. **`P6-05` (`z8qgvcru2k`)**: Presigned multipart upload flow design document (`docs/presigned-multipart-upload.md`) with sequence diagram, API contracts, checksum/duplicate detection strategies, security controls, and direct-stream vs presigned-multipart trade-off analysis.

## 2. Scope & Non-Goals

### In Scope

| ID | Ticket | Deliverable |
| -- | ------ | ----------- |
| S1 | `P6-01` | `infra/terraform/envs/dev/{main,variables,outputs}.tf`, `terraform.tfvars.example`, and `docs/vps-dev-deployment.md` (VPS prerequisites, Caddy routing, nightly `pg_dump` backup cron). |
| S2 | `P6-02` | `infra/terraform/modules/aws_queue_metrics/{versions,variables,main,outputs}.tf`, `lambda/index.mjs`, CloudWatch alarms + SNS topic + `QueueReady` autoscaling policy, AWS WAFv2 Web ACL + association in `aws_app` when `enable_waf = true`, wired in `aws_stack`. |
| S3 | `P6-03` | `infra/terraform/bootstrap/{versions,variables,main,outputs}.tf`, `terraform.tfvars.example`, and `.github/workflows/{terraform-plan,deploy-dev,deploy-aws}.yml`; extend `.github/workflows/ci.yml` `terraform` job to validate `envs/dev` and `bootstrap`. |
| S4 | `P6-04` | `prom-client` Prometheus `MetricsModule`, `MetricsService`, `MetricsController` (`GET /metrics`, internal-only with optional `X-Internal-Token` check), `MetricsInterceptor` in `libs/common/src/metrics`, wired into all 3 NestJS apps + `ProcessImportUseCase` and `HandleDlqUseCase` instrumentation. |
| S5 | `P6-05` | `docs/presigned-multipart-upload.md` design document + cross-links in `README.md`. |

### Out of Scope

- Executing `terraform apply` against AWS (`staging`, `production`, `bootstrap`) or a live VPS (`dev`) — all Terraform roots remain validate-only in this repo (zero infrastructure cost).
- Implementing presigned multipart upload HTTP endpoints or DB schema migrations (`P6-05` is explicitly design-only).
- Modifying any existing `/v1/*` or `/oauth/*` public API contract, database schema, or RabbitMQ wire envelope.
- Exposing `/metrics` publicly on Caddy or ALB (must remain internal-only, returning `404` on edge proxies).

## 3. Contracts

### 3.1 Prometheus Metrics Endpoint (`P6-04`)

- **Route**: `GET /metrics` on `identity-service` (`:3001`), `import-service` (`:3002`), and `processing-service` (`:3003`).
- **Response**: `200 OK`, `Content-Type: text/plain; version=0.0.4; charset=utf-8` (or `prom-client`'s `registry.contentType`), body containing Prometheus text exposition metrics.
- **Internal-only access control**:
  - Decorated with `@Public()` so `import-service`'s global `JwtAuthGuard` does not require an end-user OAuth JWT.
  - Neither ALB (`aws_lb_listener_rule`) nor Caddy (`runtime_docker` `Caddyfile`) routes `/metrics` (both respond `404`).
  - Optional defense-in-depth: when `METRICS_INTERNAL_TOKEN` (env var, optional string) is non-empty, `GET /metrics` requires `X-Internal-Token: <token>` (compared with `crypto.timingSafeEqual`) and returns `401 Unauthorized` (RFC 9457 `application/problem+json`) when missing or invalid.
- **Metric names**:
  - `bankrec_http_requests_total` (`Counter`, labels: `service`, `method`, `route`, `status_code`)
  - `bankrec_http_request_duration_seconds` (`Histogram`, labels: `service`, `method`, `route`, `status_code`)
  - `bankrec_import_job_duration_seconds` (`Histogram`, labels: `file_type`, `status`)
  - `bankrec_import_rows_processed_total` (`Counter`, labels: `file_type`, `outcome`)
  - `bankrec_import_rows_per_second` (`Gauge`, labels: `file_type`)
  - `bankrec_import_batch_duration_seconds` (`Histogram`, labels: `file_type`)
  - `bankrec_dlq_messages_total` (`Counter`, labels: `queue`)
  - `bankrec_dlq_depth` (`Gauge`, labels: `queue`)
  - No PII, row content, account numbers, or raw tokens may ever appear in metric labels.

### 3.2 `aws_queue_metrics` Lambda Payload & Custom Metrics (`P6-02`)

- **Schedule**: EventBridge Scheduler `rate(1 minute)` invoking `aws_lambda_function.queue_metrics`.
- **RabbitMQ Management API queries**:
  - `GET https://<mq-mgmt-host>/api/queues/%2F/import.commands.q` → `messages_ready` → CloudWatch metric `QueueReady` (unit `Count`)
  - `GET https://<mq-mgmt-host>/api/queues/%2F/import.commands.dlq` → `messages_ready` → CloudWatch metric `DlqReady` (unit `Count`)
- **CloudWatch Namespace**: `BankRec/RabbitMQ`, Dimension: `Environment = <env_name>`.
- **CloudWatch Alarms → KMS-encrypted SNS topic**:
  - `dlq-depth`: `DlqReady > 0`
  - `alb-5xx`: `HTTPCode_Target_5XX_Count` / `HTTPCode_ELB_5XX_Count` > threshold
  - `ecs-task-restarts`: ECS running task deficit (`desired - running > 0`) for identity/import/processing
  - `rds-cpu`: `CPUUtilization > 80`
  - `rds-free-storage`: `FreeStorageSpace < 5368709120` (5 GiB)
  - `mq-memory`: `RabbitMQMemUsed` vs `RabbitMQMemLimit` (> 80%)

### 3.3 Terraform Roots & CD Pipelines (`P6-01`, `P6-03`)

- All 5 Terraform roots (`envs/local`, `envs/dev`, `envs/staging`, `envs/production`, `bootstrap`) pass `terraform fmt -check -recursive`, `terraform init -backend=false && terraform validate`, `tflint --recursive`, and `trivy config --severity CRITICAL,HIGH`.
- GitHub Actions CD workflows follow least-privilege `permissions` blocks, use OIDC (`id-token: write`) for AWS (zero long-lived AWS keys), enforce migration job execution **before** service rollout, and gate production behind GitHub Environment `production`.

## 4. Acceptance Criteria

### Scope → AC Traceability

| Scope | Acceptance Criteria |
| ----- | ------------------- |
| S1 (`P6-01`) | `AC-1`, `AC-2` |
| S2 (`P6-02`) | `AC-3`, `AC-4`, `AC-5` |
| S3 (`P6-03`) | `AC-6`, `AC-7` |
| S4 (`P6-04`) | `AC-8`, `AC-9`, `AC-10`, `AC-11`, `AC-12` |
| S5 (`P6-05`) | `AC-13` |
| Preservation | `AC-14` |

### Detailed Acceptance Criteria

- **AC-1 (`P6-01` — `envs/dev` Terraform config & validation)**:
  - **Given** `infra/terraform/envs/dev/{main,variables,outputs}.tf` and `terraform.tfvars.example`
  - **When** `terraform fmt -check -recursive infra/terraform` and `terraform -chdir=infra/terraform/envs/dev init -backend=false && terraform -chdir=infra/terraform/envs/dev validate` are executed
  - **Then** both exit `0`, `main.tf` configures `provider "docker"` with `ssh://${var.vps_user}@${var.vps_host}:22`, `backend "s3"` with `encrypt = true` and `use_lockfile = true`, and invokes `module "runtime"` (`../../modules/runtime_docker`) with `run_apps_in_containers = true`, `bind_ip = "127.0.0.1"`, `enable_tls = true`, and `domain = var.domain`.

- **AC-2 (`P6-01` — VPS dev documentation & backup runbook)**:
  - **Given** `docs/vps-dev-deployment.md`
  - **When** inspected for §10.4 operational requirements
  - **Then** it documents manual VPS prerequisites (Ubuntu LTS, Docker Engine, `deploy` user with SSH key-only auth, firewall ports `22`/`80`/`443`, DNS A record), Caddy TLS routing (`/oauth/*`, `/.well-known/*`, `/v1/*`, `/metrics` blocked), one-shot migration execution, and nightly `pg_dump` backup cron to object storage.

- **AC-3 (`P6-02` — `aws_queue_metrics` Lambda, Scheduler, and `QueueReady` autoscaling)**:
  - **Given** `infra/terraform/modules/aws_queue_metrics` wired into `infra/terraform/modules/aws_stack`
  - **When** `terraform init -backend=false && terraform validate` runs on `envs/staging` and `envs/production` and the Lambda handler `lambda/index.mjs` is unit-tested
  - **Then** both Terraform environments validate with exit `0`, the module defines an EventBridge Scheduler (`rate(1 minute)`), a VPC Lambda function with KMS-encrypted logs and scoped IAM permissions, a `QueueReady` target-tracking autoscaling policy for `processing-service`, and the Lambda handler returns and publishes `QueueReady` and `DlqReady` metrics (and rejects non-2xx RabbitMQ Management API responses cleanly without logging secrets).

- **AC-4 (`P6-02` — CloudWatch alarms & KMS-encrypted SNS alerts)**:
  - **Given** `infra/terraform/modules/aws_queue_metrics` (and `aws_stack` wiring)
  - **When** Terraform config is validated and contract-tested
  - **Then** it defines a KMS-encrypted SNS topic (`aws_sns_topic.alerts`) and CloudWatch metric alarms covering all 6 §10.5 signals (`DlqReady > 0`, ALB 5xx, ECS task restarts/deficit, RDS CPU, RDS free storage, and Amazon MQ memory) routed to the SNS topic.

- **AC-5 (`P6-02` — AWS WAFv2 on Production ALB only)**:
  - **Given** `infra/terraform/modules/aws_app` and `envs/{staging,production}`
  - **When** Terraform config is validated and inspected
  - **Then** `aws_wafv2_web_acl` (with `AWSManagedRulesCommonRuleSet`, `AWSManagedRulesKnownBadInputsRuleSet`, rate-based rule, and KMS-encrypted WAF logging) and `aws_wafv2_web_acl_association` are conditionally created via `count = var.enable_waf ? 1 : 0`, enabled (`true`) in `envs/production` and disabled (`false`) in `envs/staging`.

- **AC-6 (`P6-03` — Terraform `bootstrap` root)**:
  - **Given** `infra/terraform/bootstrap/{versions,variables,main,outputs}.tf` and `terraform.tfvars.example`
  - **When** `terraform -chdir=infra/terraform/bootstrap init -backend=false && terraform -chdir=infra/terraform/bootstrap validate` runs
  - **Then** it exits `0`, uses local backend (`terraform.tfstate`), creates a KMS-encrypted versioned S3 state bucket with Public Access Block and TLS-only policy, creates the GitHub OIDC provider (`https://token.actions.githubusercontent.com`), and creates scoped IAM roles (`plan`, `dev`, `staging`, `production`) restricted by `token.actions.githubusercontent.com:sub` and `aud = "sts.amazonaws.com"`.

- **AC-7 (`P6-03` — CD workflows & expanded CI Terraform validation)**:
  - **Given** `.github/workflows/{ci,terraform-plan,deploy-dev,deploy-aws}.yml`
  - **When** parsed as YAML and checked against §10.7 contract rules
  - **Then** all workflow YAML files parse cleanly, `ci.yml` validates all 5 Terraform roots (`local`, `dev`, `staging`, `production`, `bootstrap`), `terraform-plan.yml` runs on PRs for changed `infra/terraform/**`, `deploy-dev.yml` triggers on `main` push (GHCR SHA tag → Terraform apply dev → one-shot `docker run --rm` migrate), and `deploy-aws.yml` triggers on `v*` tag (ECR → staging apply + ECS `RunTask` migrate → `environment: production` manual gate → production apply + ECS `RunTask` migrate).

- **AC-8 (`P6-04` — `MetricsModule` & `GET /metrics` Prometheus exposition)**:
  - **Given** a NestJS app importing `MetricsModule.forRoot({ service: 'test-service', collectDefaultMetrics: false })`
  - **When** `GET /metrics` is requested without an OAuth Bearer token (even when `JwtAuthGuard` is active globally)
  - **Then** HTTP status is `200`, `Content-Type` includes `text/plain`, and the response body contains valid Prometheus text exposition for `bankrec_http_requests_total` and `bankrec_http_request_duration_seconds`.

- **AC-9 (`P6-04` — Invalid/missing internal metrics token rejected when configured)**:
  - **Given** `MetricsModule.forRoot({ service: 'test-service', internalToken: 'secret-scrape-token', collectDefaultMetrics: false })`
  - **When** `GET /metrics` is called with no `X-Internal-Token` header or a wrong token
  - **Then** HTTP status is `401` (`application/problem+json` via `ProblemDetailsExceptionFilter`), and calling with the exact matching `X-Internal-Token` header returns `200`.

- **AC-10 (`P6-04` — Processing operational metrics recorded)**:
  - **Given** `ProcessImportUseCase` and `HandleDlqUseCase` wired with `MetricsService`
  - **When** a job processes valid and invalid rows in batches and a dead-lettered message is handled by `HandleDlqUseCase`
  - **Then** `bankrec_import_job_duration_seconds_count`, `bankrec_import_rows_processed_total{file_type="csv",outcome="valid"}`, `bankrec_import_rows_processed_total{file_type="csv",outcome="invalid"}`, `bankrec_import_rows_per_second`, `bankrec_import_batch_duration_seconds_count`, `bankrec_dlq_messages_total`, and `bankrec_dlq_depth` reflect the exact recorded counts/observations, with zero row content or PII in metric output.

- **AC-11 (`P6-04` — All three NestJS services wire `MetricsModule` and edge proxies keep `/metrics` internal)**:
  - **Given** `apps/{identity,import,processing}-service/src/app.module.ts`, `infra/terraform/modules/runtime_docker/main.tf`, and `infra/terraform/modules/aws_app/main.tf`
  - **When** verified by unit/contract tests
  - **Then** all three services import `MetricsModule.forRoot(...)`, expose `GET /metrics`, and neither Caddy nor the public ALB routes `/metrics` (only `/oauth/*`, `/.well-known/*`, `/v1/*` are forwarded).

- **AC-12 (`P6-04` — Metrics hygiene / clean shutdown)**:
  - **Given** `MetricsService` with `collectDefaultMetrics: true`
  - **When** `onApplicationShutdown()` is called
  - **Then** the isolated `prom-client` registry is cleared without throwing and leaves no leaked timers or global default-registry pollution across concurrent instances.

- **AC-13 (`P6-05` — Presigned multipart upload design document)**:
  - **Given** `docs/presigned-multipart-upload.md` and `README.md`
  - **When** inspected for §10.5 ALB note & §14 requirements
  - **Then** `docs/presigned-multipart-upload.md` contains a Mermaid sequence diagram, proposed REST API contracts (`init`, `complete`, `abort`), state machine transitions, SHA-256 checksum & duplicate-detection design, security/KMS/CORS/cleanup controls, and a trade-off matrix vs direct API streaming, and is linked from `README.md`.

- **AC-14 (Preservation — Existing tests, build, lint, typecheck, and API/Terraform contracts unaffected)**:
  - **Given** the complete repository after Phase 6 changes
  - **When** `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, and `pnpm test:unit` run
  - **Then** all exit `0` with zero new failures compared to baseline (`48/48` baseline unit tests still pass plus all new Phase 6 unit/contract tests).

## 5. Verification Matrix

| AC | Test Layer | Target Test File / Command | Assertion Focus |
| -- | ---------- | -------------------------- | --------------- |
| AC-1 | cli + unit | `terraform -chdir=infra/terraform/envs/dev init -backend=false && validate` + `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | `envs/dev` valid HCL, SSH Docker provider, `run_apps_in_containers = true`, `enable_tls = true`, `bind_ip = "127.0.0.1"`, S3 backend lockfile |
| AC-2 | unit | `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | `docs/vps-dev-deployment.md` documents prerequisites, Caddy TLS routing, migration step, and nightly `pg_dump` backup |
| AC-3 | cli + unit | `terraform validate` (`staging`, `production`) + `tests/p6-could-have/queue-metrics-lambda.spec.ts` + `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | `aws_queue_metrics` Scheduler + Lambda + `QueueReady` autoscaling policy valid; Lambda handler parses RabbitMQ queues, publishes `QueueReady`/`DlqReady`, handles non-2xx errors safely |
| AC-4 | cli + unit | `terraform validate` (`staging`, `production`) + `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | KMS-encrypted SNS topic and all 6 CloudWatch alarms present and bound to SNS |
| AC-5 | cli + unit | `terraform validate` (`staging`, `production`) + `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | `aws_wafv2_web_acl` + association gated by `enable_waf` (true in production, false in staging), managed rule sets + rate limit + logging |
| AC-6 | cli + unit | `terraform -chdir=infra/terraform/bootstrap init -backend=false && validate` + `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | Local state, KMS S3 state bucket, GitHub OIDC provider, scoped per-env IAM roles |
| AC-7 | unit | `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | YAML parse + trigger/OIDC/migration-order/environment-approval assertions for `ci.yml`, `terraform-plan.yml`, `deploy-dev.yml`, `deploy-aws.yml` |
| AC-8 | unit | `libs/common/src/__tests__/metrics.spec.ts` | `GET /metrics` returns `200`, Prometheus text content-type, HTTP counter & duration histogram under active `JwtAuthGuard` |
| AC-9 | unit | `libs/common/src/__tests__/metrics.spec.ts` | `GET /metrics` returns `401` (`application/problem+json`) when `internalToken` set and header missing/wrong; `200` when valid |
| AC-10 | unit | `apps/processing-service/src/__tests__/process-import-metrics.spec.ts` | `ProcessImportUseCase` & `HandleDlqUseCase` record exact job duration, valid/invalid row counters, rows/s gauge, batch duration, DLQ counter/depth without PII |
| AC-11 | unit | `tests/p6-could-have/phase6-infra-and-docs.spec.ts` + `libs/common/src/__tests__/metrics.spec.ts` | All 3 `AppModule`s wire `MetricsModule`; Caddy & ALB do not forward `/metrics` |
| AC-12 | unit | `libs/common/src/__tests__/metrics.spec.ts` | Isolated registries per `MetricsService` instance; `onApplicationShutdown` cleans up cleanly |
| AC-13 | unit | `tests/p6-could-have/phase6-infra-and-docs.spec.ts` | `docs/presigned-multipart-upload.md` covers sequence diagram, API contracts, checksum/duplicate design, security, trade-offs, and is linked in `README.md` |
| AC-14 | cli | `pnpm build && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test:unit` | All checks exit `0`, zero regressions vs baseline |

## 6. Assumptions

| ID | Assumption | Impact | Decided By |
| -- | ---------- | ------ | ---------- |
| A-1 | Phase 6 branches from `feat/p5-buffer-tests-ci-terraform` (`dc5f3cd`) because `P6-01`, `P6-02`, and `P6-03` directly extend Phase 5 Terraform modules and `.github/workflows/ci.yml`. | low | auto |
| A-2 | `prom-client` is added to `libs/common/package.json` as explicitly specified by ClickUp ticket `P6-04` ("prom-client /metrics on each service (internal only)"). | low | user (ticket `P6-04`) |
| A-3 | `METRICS_INTERNAL_TOKEN` is optional (default unset for local/VPC Prometheus scraping; enforced with `timingSafeEqual` when set), while edge proxies (Caddy & ALB) never route `/metrics`. | low | auto |
| A-4 | `aws_queue_metrics` packages `lambda/index.mjs` via `hashicorp/archive` (`data "archive_file"`) using Node.js 22 runtime (`nodejs22.x`) and built-in Lambda AWS SDK v3 clients so `terraform validate` works offline with zero committed `.zip` artifacts. | low | auto |
| A-5 | `infra/terraform/envs/dev`, `staging`, `production`, and `bootstrap` are validate-only (never applied) — zero AWS/VPS cost is incurred. | low | user (`docs/instruction.md` §10.4–§10.6) |
| A-6 | `P6-05` delivers a thorough architecture design note (`docs/presigned-multipart-upload.md`) without adding runtime presigned-upload endpoints or DB migrations. | low | user (ticket `P6-05`) |

## 7. Spec Lint

| # | Check | Status | Notes |
| - | ----- | ------ | ----- |
| L1 | Scope → AC traceability complete | PASS | S1..S5 + Preservation all mapped to AC-1..AC-14 |
| L2 | Concrete, observable Given/When/Then | PASS | Every AC specifies concrete exit codes, HTTP statuses, metric names, HCL resources, or doc sections |
| L3 | Error/edge & auth coverage | PASS | AC-3 (non-2xx RabbitMQ API error), AC-9 (401 invalid/missing internal metrics token), AC-11 (edge proxy blocks `/metrics`), AC-12 (shutdown cleanup) |
| L4 | Bug fix reproduction AC | PASS (N/A) | New feature/T3 delivery, no bug fix |
| L5 | Preservation AC | PASS | AC-14 guards all existing unit tests, build, lint, typecheck, and contracts |
| L6 | Verification Matrix complete | PASS | AC-1..AC-14 all have layer, target file/command, and assertion focus |
| L7 | Concrete contracts | PASS | §3 specifies exact route, content-type, header, metric names/labels, RabbitMQ endpoints, CloudWatch namespace/alarms, and Terraform roots |
| L8 | `security_signals` set | PASS | Frontmatter lists Auth, Public API, Infrastructure & Secrets |
| L9 | No AC conflicts with Out of Scope | PASS | Validate-only Terraform, design-only P6-05, internal-only `/metrics` |
| L10 | Assumptions classified, 0 open high | PASS | A-1..A-6 all low/user-decided; 0 open high-impact assumptions |
