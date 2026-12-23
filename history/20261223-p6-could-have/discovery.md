# Discovery: Phase 6 — Could-have (T3)

## Existing Codebase Touchpoints

1. **Terraform Infrastructure (`infra/terraform/`)**:
   - `modules/runtime_docker`: Already supports `run_apps_in_containers`, `registry`, `image_tag`, `bind_ip`, `enable_tls`, `domain`, Caddy reverse proxy (`/oauth/*`, `/.well-known/*`, `/v1/*` → `respond 404` for everything else including `/metrics`), and `app_env_overrides`. Ready to be reused directly by `envs/dev`.
   - `modules/aws_network`: Outputs `vpc_id`, `public_subnet_ids`, `app_subnet_ids`, `data_subnet_ids`, `security_group_ids` (`alb`, `identity`, `import`, `processing`, `db`, `mq`).
   - `modules/aws_data`: Outputs `kms_key_arn`, `db_address`, `db_port`, `mq_broker_id`, `mq_amqp_endpoint`, `mq_secret_arn`, `imports_bucket_name`, `imports_bucket_arn`. Note: `aws_mq_broker.this.instances[0].console_url` provides the HTTPS RabbitMQ Management API endpoint, and `aws_db_instance.this.identifier` / `aws_mq_broker.this.broker_name` provide CloudWatch alarm dimension values! We should export `db_identifier`, `mq_broker_name`, and `mq_console_url` from `aws_data` (and `alb_arn`, `alb_arn_suffix`, `ecs_cluster_name`, `processing_autoscaling_target` attributes from `aws_app`).
   - `modules/aws_app`: Already accepts `var.enable_waf` (false in `envs/staging`, true in `envs/production`) and already has `aws_appautoscaling_target.processing` + CPU target tracking policy (`aws_appautoscaling_policy.processing_cpu`).
   - `modules/aws_stack`: Composes `network`, `data`, `app` (and has no `required_providers` block in `versions.tf` for TFLint compliance).
   - `.github/workflows/ci.yml`: Currently validates `envs/local`, `envs/staging`, `envs/production`, runs `tflint --recursive`, and runs `aquasecurity/trivy-action@v0.36.0` on images and `infra/terraform`.

2. **Common Library & NestJS Services (`libs/common`, `apps/*`)**:
   - `libs/common` uses ESM (`"type": "module"`), NestJS 12, Zod 4, Pino 10, Express. Modules follow `DynamicModule` `forRoot(...)` pattern (`EnvConfigModule`, `LoggingModule`).
   - `HealthController` uses `@Public()` decorator from `libs/common/src/auth/auth.decorators.ts` so `import-service`'s global `APP_GUARD` (`JwtAuthGuard`) allows probes without OAuth JWT.
   - `ProblemDetailsExceptionFilter` is wired as `APP_FILTER` in all 3 apps and converts `UnauthorizedException` cleanly to RFC 9457 `application/problem+json`.
   - `apps/processing-service`: `ProcessImportUseCase` runs the streaming parse → validate → `batchWriter.writeBatch` → complete/fail loop; `HandleDlqUseCase` handles `import.commands.dlq`. Neither imports any NestJS/framework class directly (clean hexagonal boundary).

3. **Documentation (`docs/`, `README.md`)**:
   - Existing diagrams in `docs/diagrams/{component-architecture,import-sequence,env-local,env-dev,env-staging-production}.{md,png}`.
   - `README.md` documents architecture, local run, cURL, idempotency, assumptions, and 1M benchmarks.
