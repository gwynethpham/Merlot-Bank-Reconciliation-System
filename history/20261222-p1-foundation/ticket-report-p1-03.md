---
task_id: "z8qgvcru14"
task_url: "https://app.clickup.com/t/z8qgvcru14"
run: "history/20261222-p1-foundation"
lang: "en"
branch: "feat/p1-foundation"
commit: "e8088fc"
pr_url: ""
posted_at: ""
comment_id: ""
checklist_id: ""
---

<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Provide shared cross-cutting infrastructure in `@bankrec/common` for all three NestJS services: fail-fast Zod environment validation, structured JSON Pino logging with `correlationId` propagation and secret/row-content redaction, liveness/readiness health endpoints, and global RFC 9457 `application/problem+json` error handling.

**Solution Overview**
Built four modular building blocks in `libs/common/src/` and wired them into `identity-service`, `import-service`, and `processing-service`:
- `EnvConfigModule` / `parseConfig` validates env vars eagerly at module registration and throws `ConfigValidationError` with every failing key.
- `LoggingModule` uses `AsyncLocalStorage` (`runWithCorrelationId`, `getCorrelationId`), validates incoming `X-Correlation-Id` headers against `/^[A-Za-z0-9._-]{1,128}$/`, serializes `Error` instances cleanly via Pino `err`, and redacts secrets, hashes, tokens, headers, and row-content fields (`rawData`, `raw_data`, `content`, `row`, `rows`).
- `HealthModule` exposes `GET /health/live` (always `200`) and `GET /health/ready` (`200` when all indicators pass, sanitized `503` without leaking internal hosts/driver strings when any dependency fails), with pluggable Postgres, RabbitMQ (timeout-safe connection cleanup), and S3 indicator factories.
- `ProblemDetailsExceptionFilter` formats all exceptions as `application/problem+json`, sanitizing and logging all `5xx` errors (`HttpException` and unexpected `Error`) so internal details never leak.

**Scope of Changes**

| Area | File / Module | Change |
| ---- | ------------- | ------ |
| Lib | `libs/common/src/config/*` | `parseConfig`, `ConfigValidationError`, `BaseServiceEnvSchema`, `EnvConfigModule` |
| Lib | `libs/common/src/logging/*` | `correlation-context`, `pino-logger` with redaction, `AppLoggerService`, `CorrelationIdMiddleware`, `LoggingModule` |
| Lib | `libs/common/src/health/*` | `HealthModule`, `HealthController` (`/health/live`, `/health/ready`), `HealthService`, Postgres/RabbitMQ/S3 indicators |
| Lib | `libs/common/src/http/problem.filter.ts` | Global RFC 9457 `application/problem+json` exception filter |
| Apps | `apps/{identity,import,processing}-service/src/{app.module,main}.ts` | Wired `EnvConfigModule`, `LoggingModule`, `HealthModule`, and `ProblemDetailsExceptionFilter` |

**Contracts**
- **API**: `GET /health/live` (`200`), `GET /health/ready` (`200` / `503`), RFC 9457 `application/problem+json` error responses with `X-Correlation-Id`
- **Data / DB**: No change
- **UI**: No change
- **Config / Env / Flags**: `NODE_ENV`, `LOG_LEVEL`, `IDENTITY_SERVICE_PORT`, `IMPORT_SERVICE_PORT`, `PROCESSING_SERVICE_PORT`
- **Dependencies**: `pino@^10.4.0`, `zod@^4.6.7`, `pg@^8.23.1`, `amqplib@^2.4.4`, `@aws-sdk/client-s3@^3.1195.0`

**Acceptance Criteria → Implementation**
- **AC-1** Missing or invalid env vars abort startup with a clear error — `parseConfig` / `EnvConfigModule` throw `ConfigValidationError`.
- **AC-2** Logs emit JSON with `correlationId` and redact row content and secrets — implemented via Pino mixin + `DEFAULT_REDACT_PATHS` + `AppLoggerService`.
- **AC-3** `/health/ready` returns `503` when a dependency is down while `/health/live` stays `200` — implemented in `HealthController` and `HealthService`.
- **AC-4** Errors return RFC 9457 `application/problem+json` — implemented in `ProblemDetailsExceptionFilter`.

**Deployment Notes**
- None.

**Risks, Limitations & Follow-ups**
- Service-specific dependency indicators (Postgres/RabbitMQ/S3) will be passed to `HealthModule.forRoot({ indicators })` when each service connects its adapters in Phases 2–3.

**Out of Scope**
- JWT auth guard (P3-02).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p1-foundation` (commit `e8088fc`).

### Automated (verified on final code)
- [x] Unit test: config schema parses valid env and throws `ConfigValidationError` on missing/invalid env — `libs/common/src/__tests__/config.spec.ts` (PASS)
- [x] Unit test: logger emits JSON with `correlationId`, preserves `Error` serialization, and redacts secrets/hashes/headers/row content — `libs/common/src/__tests__/logging.spec.ts` (PASS)
- [x] Integration test: `/health/live` returns 200 and `/health/ready` returns 200 (healthy) or sanitized 503 (down/timeout) without leaking driver hosts — `libs/common/src/__tests__/health.spec.ts` (PASS)
- [x] Integration test: `ProblemDetailsExceptionFilter` maps 4xx/5xx `HttpException` and unknown `Error` to `application/problem+json` without leaking 5xx details, and sanitizes oversized `X-Correlation-Id` — `libs/common/src/__tests__/problem-filter.spec.ts` (PASS)
- [x] Typecheck · Lint · Regression suite — 0 errors (`logs/verify-typecheck.log`, `logs/verify-lint.log`, `logs/verify-test.log`)

### Manual QA
- [ ] Stop Postgres when services wire DB indicators in Phase 2/3 → Expected: `GET /health/ready` returns HTTP 503 with `{ status: "error", checks: { postgres: { status: "down", message: "Dependency unavailable" } } }`; `GET /health/live` still returns HTTP 200

<!-- section:comment -->
✅ Done: [P1-03] libs/common: zod config, pino logging, health module, problem+json

What I did
• Built `@bankrec/common` with fail-fast Zod env config (`EnvConfigModule`, `parseConfig`), Pino JSON logger (`LoggingModule`, `AppLoggerService`, `AsyncLocalStorage` correlation ID context, bounded `X-Correlation-Id` validation, secret/row-content redaction), `HealthModule` (`/health/live`, `/health/ready` with Postgres/RabbitMQ/S3 indicators and sanitized 503 messages), and global RFC 9457 `ProblemDetailsExceptionFilter`.
• Wired `@bankrec/common` into all three NestJS service skeletons (`identity-service`, `import-service`, `processing-service`).

Verification
• Automated: all P1-03 test suites pass (`config.spec.ts`, `logging.spec.ts`, `health.spec.ts`, `problem-filter.spec.ts`); typecheck, lint, formatting, and full regression suite (11 suites / 24 tests) pass with 0 errors.
• Review: approved (security and code review passed with 0 critical/high issues).

Delivery
• Branch: feat/p1-foundation · Commit: e8088fc (branch head: c3d30ae)
• PR: branch pushed to origin; open PR at https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p1-foundation

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
