---
task_id: "z8qgvcru2j"
task_url: "https://app.clickup.com/t/z8qgvcru2j"
run: "history/20261223-p6-could-have"
lang: "en"
branch: "feat/p6-could-have"
commit: "23d6422"
pr_url: "https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6"
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Expose internal-only Prometheus operational metrics (`GET /metrics`) across all three services (`identity-service`, `import-service`, `processing-service`) covering HTTP latency/counts, job duration, rows processed, rows/s throughput, batch write duration, and DLQ depth (`docs/instruction.md` §12).

**Solution Overview**
Implemented `MetricsModule` (`libs/common/src/metrics/`) powered by `prom-client` with an isolated per-service `Registry` (preventing global registry leaks across tests and clearing cleanly on `onApplicationShutdown`), a global `MetricsInterceptor` recording normalized Express route templates (never raw job IDs), and `MetricsController` (`GET /metrics`, `@Public()` so `import-service`'s global `JwtAuthGuard` allows internal scrapers, plus optional timing-safe `X-Internal-Token` enforcement when `METRICS_INTERNAL_TOKEN` is set). Edge proxies (ALB and Caddy) only route `/oauth/*`, `/.well-known/*`, and `/v1/*` and return `404` for `/metrics`. Wired `MetricsModule` into all 3 services and instrumented `ProcessImportUseCase` and `HandleDlqUseCase` via a framework-free `ProcessingMetricsPort` interface with bounded low-cardinality labels (`file_type`, `status`, `outcome`, `queue`) and zero PII/row content.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Lib | `libs/common/src/metrics/*`, `libs/common/src/index.ts`, `libs/common/src/config/parse-config.ts`, `libs/common/package.json` | Added `prom-client`, `MetricsModule`, `MetricsService`, `MetricsController`, `MetricsInterceptor`, and optional `METRICS_INTERNAL_TOKEN` env var |
| Services | `apps/{identity,import,processing}-service/src/app.module.ts` | Wired `MetricsModule.forRoot(...)` in all 3 NestJS services |
| Processing | `apps/processing-service/src/application/{ports/processing-metrics.port,process-import.use-case,handle-dlq.use-case}.ts` | Recorded job duration, valid/invalid row counts, rows/s gauge, batch duration, and DLQ counters/depth |
| Tests | `libs/common/src/__tests__/metrics.spec.ts`, `apps/processing-service/src/__tests__/process-import-metrics.spec.ts` | Unit tests covering `/metrics` exposition, 401 token check, registry isolation, empty token handling, and worker metric accuracy without PII |

**Contracts**
- **API**: Internal-only `GET /metrics` returning `200 OK` (`text/plain; version=0.0.4; charset=utf-8`), or `401 Unauthorized` (`application/problem+json`) when `METRICS_INTERNAL_TOKEN` is set and `X-Internal-Token` is missing/invalid. No public `/v1/*` or `/oauth/*` API change.
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: Optional `METRICS_INTERNAL_TOKEN` in `BaseServiceEnvSchema` (empty/whitespace treated as unset)
- **Dependencies**: Added `prom-client@^15.1.3` to `libs/common` (verified clean with 0 HIGH/CRITICAL CVEs in Trivy Docker image scans)

**Acceptance Criteria → Implementation**
- **AC-1** Implemented across `libs/common/src/metrics` and all 3 services with unit and contract tests proving Prometheus exposition, internal token enforcement, worker metric accuracy, zero PII leakage, and edge-proxy isolation.

**Deployment Notes**
- Configure internal Prometheus scrape targets against service ports (`:3001`, `:3002`, `:3003`) inside the private Docker/VPC network; optionally set `METRICS_INTERNAL_TOKEN` to require `X-Internal-Token` on scrapes.

**Risks, Limitations & Follow-ups**
- `prom-client` `15.1.3` emits an npm deprecation notice on install; monitor for a maintained successor or OpenTelemetry metrics exporter if migrating later.

**Out of Scope**
- Deploying a Prometheus server or Grafana dashboards in Compose/Terraform.

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p6-could-have` (PR #6), Node.js >= 24, pnpm 12.

### Automated (verified on final code)
- [x] Verify `GET /metrics` returns `200 text/plain` with HTTP counters/histograms under active `JwtAuthGuard` and normalized route labels — `libs/common/src/__tests__/metrics.spec.ts` (PASS)
- [x] Verify `GET /metrics` returns `401 application/problem+json` on missing/wrong `X-Internal-Token` and `200` on exact token, plus empty `METRICS_INTERNAL_TOKEN` handling — `libs/common/src/__tests__/metrics.spec.ts` (PASS)
- [x] Verify `ProcessImportUseCase` & `HandleDlqUseCase` record exact job duration, valid/invalid rows, rows/s, batch duration, and DLQ counters/depth without row content PII — `apps/processing-service/src/__tests__/process-import-metrics.spec.ts` (PASS)
- [x] Verify all 3 services wire `MetricsModule`, Caddy/ALB do not route `/metrics`, and Docker images pass Trivy scan with 0 HIGH/CRITICAL CVEs — `pnpm test:unit` (61/61) + GitHub Actions CI (PASS)

### Manual QA
- [ ] Review the design note with the team
- [ ] Run `docker compose up --build`, execute `./scripts/demo.sh`, and curl `http://127.0.0.1:3002/metrics` and `http://127.0.0.1:3001/metrics` → Expected: Prometheus metrics render with incremented HTTP and processing series

<!-- section:comment -->
✅ Done: [P6-04] Prometheus metrics

What I did
• Added prom-client and created libs/common/src/metrics (MetricsModule, MetricsService, MetricsController, MetricsInterceptor) with isolated per-service registries, normalized route labels, and optional timing-safe X-Internal-Token protection via METRICS_INTERNAL_TOKEN
• Wired MetricsModule into identity-service, import-service, and processing-service while keeping /metrics internal-only (not routed by ALB or Caddy)
• Instrumented ProcessImportUseCase and HandleDlqUseCase via a framework-free ProcessingMetricsPort to record bankrec_import_job_duration_seconds, bankrec_import_rows_processed_total, bankrec_import_rows_per_second, bankrec_import_batch_duration_seconds, bankrec_dlq_messages_total, and bankrec_dlq_depth with zero row content or PII in labels

Verification
• Automated: libs/common/src/__tests__/metrics.spec.ts and apps/processing-service/src/__tests__/process-import-metrics.spec.ts pass; pnpm build, typecheck, lint, format, and 61/61 unit/contract tests pass; live GitHub Actions Docker Compose + Trivy image scans pass with 0 HIGH/CRITICAL CVEs
• Review: independent code and security review approved (no critical/high issues)

Delivery
• Branch: feat/p6-could-have · Commit: 23d6422 (HEAD f66bc3a)
• PR: https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/6

Notes / follow-ups
• Optional METRICS_INTERNAL_TOKEN can be set in production if internal VPC scrapers should present X-Internal-Token

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
