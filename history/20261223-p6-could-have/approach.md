# Approach & Risk Map: Phase 6 — Could-have (T3)

## Architectural Decisions

1. **`P6-01` (`envs/dev` + `docs/vps-dev-deployment.md`)**:
   - Reuse `modules/runtime_docker` verbatim with `env_name = "dev"`, `run_apps_in_containers = true`, `bind_ip = "127.0.0.1"`, `enable_tls = true`, `domain = var.domain`, `registry = var.registry`, `image_tag = var.image_tag`.
   - Configure `provider "docker"` over SSH (`ssh://${var.vps_user}@${var.vps_host}:22`) with `ssh_opts = ["-o", "StrictHostKeyChecking=accept-new", "-i", var.ssh_key_path]` and `backend "s3"` with `encrypt = true`, `use_lockfile = true`.
   - Document manual VPS bootstrap, firewall, DNS, Caddy TLS, migration order, and nightly `pg_dump` backup script/cron in `docs/vps-dev-deployment.md`.

2. **`P6-02` (`aws_queue_metrics` + CloudWatch alarms + AWS WAFv2)**:
   - New module `infra/terraform/modules/aws_queue_metrics` with:
     - Pure ESM Node.js 22 Lambda (`lambda/index.mjs`) using built-in `@aws-sdk/client-secrets-manager`, `@aws-sdk/client-cloudwatch`, and `fetch` to query RabbitMQ Management API `/api/queues/%2F/import.commands` and `/api/queues/%2F/import.commands.dlq` and emit `QueueReady` & `DlqReady` under `BankRec/RabbitMQ` (`Environment = var.env_name`). Export pure helper functions (`fetchQueueDepth`, `collectAndPublishQueueMetrics`, `handler`) so Jest unit tests can verify both happy path and error handling cleanly without AWS credentials!
     - Packaged via `data "archive_file" "lambda"` (`hashicorp/archive ~> 2.0`), VPC-attached in `app_subnet_ids`, dedicated Lambda SG with egress 443 to MQ SG (and ingress rule on MQ SG for 443 from Lambda SG) + HTTPS egress to AWS APIs, X-Ray tracing (`Active`), KMS-encrypted CloudWatch Log Group, least-privilege IAM (`secretsmanager:GetSecretValue` on `mq_secret_arn`, `kms:Decrypt` on `kms_key_arn`, `cloudwatch:PutMetricData` constrained by `cloudwatch:namespace = "BankRec/RabbitMQ"`, VPC ENI permissions via `AWSLambdaVPCAccessExecutionRole`).
     - EventBridge Scheduler (`aws_scheduler_schedule`) running `rate(1 minute)` with `aws:SourceAccount` + `aws:SourceArn` trust conditions.
     - Processing worker `QueueReady` autoscaling policy (`aws_appautoscaling_policy.processing_queue_depth` using `customized_metric_specification` on `BankRec/RabbitMQ` `QueueReady`).
     - KMS-encrypted `aws_sns_topic.alerts` + 6 CloudWatch alarms (`DlqReady > 0`, ALB 5xx, ECS running task deficit, RDS CPU > 80%, RDS FreeStorageSpace < 5 GiB, Amazon MQ memory > 80% via metric math `100 * mem_used / mem_limit`).
   - Add conditional AWS WAFv2 Web ACL + ALB association + KMS-encrypted WAF CloudWatch Log Group (`aws-waf-logs-...`) in `modules/aws_app` gated by `count = var.enable_waf ? 1 : 0` (enabled in `production`, disabled in `staging`).
   - Wire `module "queue_metrics"` in `modules/aws_stack` (exporting `sns_alerts_topic_arn`, `queue_metrics_lambda_name`, `waf_web_acl_arn`).

3. **`P6-03` (`infra/terraform/bootstrap` + CD Workflows)**:
   - `infra/terraform/bootstrap`: Local backend (`terraform.tfstate`), KMS CMK with rotation, versioned KMS-encrypted S3 state bucket (`bankrec-tfstate-<account-id>`) with Public Access Block, BucketOwnerEnforced, TLS-only policy, lifecycle rule; GitHub OIDC provider (`https://token.actions.githubusercontent.com`); 4 scoped IAM roles (`plan`, `dev`, `staging`, `production`) with `StringEquals` on `aud` and `StringLike`/`StringEquals` on `sub` constrained to `var.github_repository`.
   - Add `.github/workflows/terraform-plan.yml` (PR plan for changed envs using OIDC, graceful skip when OIDC role var unset), `.github/workflows/deploy-dev.yml` (`main` push → GHCR SHA images → `terraform apply` dev → `docker run --rm` migrate), `.github/workflows/deploy-aws.yml` (`v*` tag → ECR → staging `terraform apply` + ECS `RunTask` migrate → `environment: production` manual gate → production `terraform apply` + ECS `RunTask` migrate).
   - Update `.github/workflows/ci.yml` `terraform` job to validate all 5 roots (`local`, `dev`, `staging`, `production`, `bootstrap`).

4. **`P6-04` (Prometheus Metrics in `libs/common/src/metrics`)**:
   - Add `prom-client` to `libs/common/package.json`.
   - Implement `MetricsService`, `MetricsController`, `MetricsInterceptor`, `MetricsModule` in `libs/common/src/metrics/` with isolated `Registry` per instance, clean shutdown (`onApplicationShutdown`), low-cardinality labels (`service`, `method`, `route`, `status_code`, `file_type`, `status`, `outcome`, `queue`), `@Public()` route with optional `X-Internal-Token` `timingSafeEqual` check (`METRICS_INTERNAL_TOKEN`).
   - Wire `MetricsModule.forRoot(...)` into `identity-service`, `import-service`, and `processing-service`, and record job duration, valid/invalid rows, rows/s, batch duration, and DLQ counts/depth in `ProcessImportUseCase` and `HandleDlqUseCase` via a framework-free `ProcessingMetricsPort` interface.

5. **`P6-05` (`docs/presigned-multipart-upload.md`)**:
   - Complete architecture design note covering threshold triggers, Mermaid sequence diagram, proposed REST API contracts, state machine transitions, checksum & duplicate detection strategies, KMS/CORS/cleanup security controls, and direct-stream vs presigned-multipart trade-off matrix, linked from `README.md`.

## Risk Map

| Risk | Severity | Mitigation |
| ---- | -------- | ---------- |
| Trivy config HIGH/CRITICAL findings on new Terraform resources (Lambda tracing, WAF logging, SNS KMS, IAM wildcards, S3 state bucket) | MEDIUM | Enable KMS encryption on SNS/logs/S3, X-Ray `Active` tracing on Lambda, WAF logging config, scoped IAM policies, and run `trivy config` locally if available + strict manual audit against AVD rules |
| TFLint warnings on `aws_queue_metrics` / `bootstrap` / `envs/dev` (unused vars, provider declarations, deprecated attributes) | MEDIUM | Keep `versions.tf` clean (`aws_stack` has no unused `required_providers`), use `aws ~> 6.0` non-deprecated syntax, run `terraform fmt` & `terraform validate` on all 5 roots |
| `prom-client` default metrics interval timer keeping Jest open | MEDIUM | Use per-instance `Registry`, allow `collectDefaultMetrics: false` in tests, clean up on `onApplicationShutdown`, never touch global `prom-client.register` |
| `prom-client` introducing vulnerable transitive dependencies in Trivy image scan | LOW | `prom-client` has minimal pure-JS deps (`tdigest`, `@types/node`); check `pnpm audit` / dependency tree after install |
| `/metrics` accidentally exposed publicly or failing under `JwtAuthGuard` | MEDIUM | Decorate `MetricsController` with `@Public()`, enforce optional `X-Internal-Token`, verify Caddy & ALB never route `/metrics` |
