---
feature: "p1-foundation"
verdict: "APPROVED"
reviewed_commit: "7ef808f406c761c43cae8f5e79eb42184f7e9120"
diff_fingerprint: "d932c4be9d9a907d432bc3beb9de43f6124c8ddd"
review_cycle: 2
reviewer: "subagent"
security_review_ran: true
---

# Review Report: Phase 1 — Foundation (P1-01..P1-05)

## 1. Verdict
- **APPROVED**
- Open findings: CRITICAL: 0 | HIGH: 0 | MEDIUM: 0 | LOW: 1 (`R-11`)
- Fixed in cycle 2: 10 (`R-1`..`R-10`, all verified by code inspection and live test execution)
- Blocking open findings: none

## 2. AC Compliance Table
| AC ID | Implemented At | Matches Spec? | Covering Test | Test Fails If Broken? | Notes |
| ----- | -------------- | ------------- | ------------- | --------------------- | ----- |
| AC-1 | `package.json:11,29-32`, `pnpm-workspace.yaml:1-3`, `apps/*/src/{domain,application,infrastructure,interface}`, `libs/{contracts,common}` | YES | `tests/p1-foundation/scaffold.spec.ts › AC-1: builds all 3 apps and 2 libs with NestJS 12 and hexagonal folders` | YES | `pnpm build` exits `0`; `dist/` outputs verified for all 3 apps and 2 libs; `@nestjs/core` is `^12.7.6`. |
| AC-2 | `package.json:12-16` | YES | `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test` | YES | All passed cleanly in Cycle 2 (`pnpm typecheck` now includes `tsconfig.test.json`; 11/11 Jest suites, 24/24 tests passed). |
| AC-3 | `tsconfig.base.json:8-11`, `{apps,libs}/*/tsconfig.json`, `scripts/tsconfig.json`, `tsconfig.test.json` | YES | `tests/p1-foundation/scaffold.spec.ts › AC-3: enables TypeScript strict mode in tsconfig.base.json and every workspace tsconfig` | YES | All 6 workspace configs resolve `"strict": true` via `tsc --showConfig`. |
| AC-4 | `.gitignore:29-55` | YES | `tests/p1-foundation/scaffold.spec.ts › AC-4: ignores secrets, terraform state, and tfvars while keeping example files tracked` | YES | Verified via live `git check-ignore` calls. |
| AC-5 | `libs/contracts/src/envelope.ts:15-40` | YES | `libs/contracts/src/__tests__/envelope.spec.ts › AC-5` | YES | Validates UUIDs, routing key, `version`, `seq >= 0`, ISO-8601 `occurredAt`. |
| AC-6 | `libs/contracts/src/topology.ts:3-40`, `libs/contracts/src/events/*.ts` | YES | `libs/contracts/src/__tests__/topology-events.spec.ts › AC-6` | YES | All exchanges, quorum queues, DLQ, routing keys, and `DELIVERY_LIMIT = 3` match `docs/instruction.md` §4 verbatim. |
| AC-7 | `libs/contracts/src/ids.ts:7-64` | YES | `libs/contracts/src/__tests__/ids.spec.ts › AC-7` | YES | Deterministic RFC 4122 v5 UUIDs; rejects empty strings, non-positive `attempt`, and negative sheet/row. |
| AC-8 | `libs/contracts/src/dto/{job-status,duplicate-warning,error-row}.dto.ts` | YES | `libs/contracts/src/__tests__/dto.spec.ts › AC-8` | YES | Matches `docs/instruction.md` §3.3 and §7 shapes. |
| AC-9 | `libs/common/src/config/{config.error,parse-config,env-config.module}.ts` | YES | `libs/common/src/__tests__/config.spec.ts › AC-9` | YES | Fails fast with `ConfigValidationError` naming every invalid key and reason. |
| AC-10 | `libs/common/src/logging/{correlation-context,pino-logger,app-logger.service,correlation-id.middleware,logging.module}.ts` | YES | `libs/common/src/__tests__/logging.spec.ts › AC-10` | YES | `AppLoggerService` preserves `Error` metadata (`R-4`), `DEFAULT_REDACT_PATHS` covers secret/header/row fields (`R-7`), and `CorrelationIdMiddleware` bounds/validates incoming headers (`R-8`). |
| AC-11 | `libs/common/src/health/{health.controller,health.service,health.indicators,health.module}.ts` | YES | `libs/common/src/__tests__/health.spec.ts › AC-11` | YES | `/health/live` returns `200`, `/health/ready` returns `200`/`503` with sanitized messages (`R-3`), and RabbitMQ indicator closes late-resolving connections after timeout (`R-6`). |
| AC-12 | `libs/common/src/http/problem.filter.ts:35-154` | YES | `libs/common/src/__tests__/problem-filter.spec.ts › AC-12` | YES | All `4xx` and `5xx` responses (including `5xx` `HttpException` and unknown `Error`) emit RFC 9457 `application/problem+json` without leaking internal messages and log server-side (`R-2`). |
| AC-13 | `apps/*/migrations/001_init_*.sql`, `scripts/migrate.ts:155-276`, `Makefile:21-22` | YES | `tests/p1-foundation/migrations.integration.spec.ts › AC-13` | YES | All §6 schemas, tables, constraints, and all 5 indexes verified against live Postgres 18; `scripts/migrate.ts` loads `.env` via `process.loadEnvFile` without overriding existing env vars (`R-1`, `R-10`). |
| AC-14 | `scripts/migrate.ts:60-153`, `apps/*/migrations/001_init_*.sql` | YES | `tests/p1-foundation/migrations.integration.spec.ts › AC-14` | YES | Verified live against Postgres 18: cross-schema access returns `42501`; duplicate non-null idempotency key and positional key return `23505`; invalid sign/type returns `23514`. |
| AC-15 | `docker-compose.yml:1-80`, `docker/rabbitmq/rabbitmq.conf:1-2`, `docker/migrate/Dockerfile:1-39` | YES | `tests/p1-foundation/compose.integration.spec.ts › AC-15` | YES | Verified live: `postgres:18`, `rabbitmq:4.2-management`, and `seaweedfs` report `healthy`; `migrate` runs as `USER node` (`R-9`) and exited `0`; live `rabbitmqctl eval` confirms `{ok,3600000}` (`R-5`). |
| AC-16 | `docker-compose.yml:10-11,27-29,44-45`, `.env.example:1-46` | YES | `tests/p1-foundation/compose.integration.spec.ts › AC-16` | YES | Verified live: both `docker compose config --format json` and live `docker compose ps` `Publishers` bind exclusively to `127.0.0.1`; AMQP `5672`, RabbitMQ UI `15672`, and SeaweedFS S3 `8333` probes all passed (`R-5`). |

## 3. Findings
| ID | Severity | Confidence | Source | Location | Failure Scenario | Status |
| -- | -------- | ---------- | ------ | -------- | ---------------- | ------ |
| R-1 | HIGH | CONFIRMED | code-review | `scripts/migrate.ts:239-242`, `Makefile:21-22` | `scripts/migrate.ts` previously did not load `.env`, causing host `make migrate` / `pnpm migrate` to exit `1` with `migration_config_invalid`. Now loads `path.join(repoRoot, '.env')` via `process.loadEnvFile(envPath)` (verified non-overriding for existing `process.env`) and covered by clean-env CLI test in `migrations.integration.spec.ts:44-65`. | fixed (verified in cycle 2) |
| R-2 | HIGH | CONFIRMED | security-review | `libs/common/src/http/problem.filter.ts:66-88` | `5xx` `HttpException`s previously leaked internal messages in `detail` and bypassed server-side logging. Now logs `http_server_exception` via `this.logger.error(...)` and returns generic `'An unexpected error occurred'` without `errors`; verified by `problem-filter.spec.ts:118-134`. | fixed (verified in cycle 2) |
| R-3 | HIGH | CONFIRMED | security-review | `libs/common/src/health/health.indicators.ts:9-21,55,89,114`, `libs/common/src/health/health.service.ts:33-35` | `/health/ready` previously returned raw driver `error.message` strings on `503`. Now returns sanitized `'Health check timed out'` / `'Dependency unavailable'` messages; verified by `health.spec.ts:49-108`. | fixed (verified in cycle 2) |
| R-4 | HIGH | CONFIRMED | code-review | `libs/common/src/logging/app-logger.service.ts:19-29,61-64` | `AppLoggerService` previously spread `Error` instances into `{}` and dropped `name`/`message`/`stack`. Now handles `message instanceof Error` explicitly and passes `{ err: message, ... }`; verified by `logging.spec.ts:108-140`. | fixed (verified in cycle 2) |
| R-5 | HIGH | CONFIRMED | code-review | `tests/p1-foundation/compose.integration.spec.ts:69-125` | `AC-15` previously only read `rabbitmq.conf` on disk, and `AC-16` only scanned quoted YAML port strings without probing AMQP `5672` or live container bindings. Now queries live `rabbitmqctl eval`, inspects both `docker compose config --format json` and live `docker compose ps` `Publishers`, and probes AMQP `127.0.0.1:5672`; verified passing live. | fixed (verified in cycle 2) |
| R-6 | MEDIUM | CONFIRMED | code-review | `libs/common/src/health/health.indicators.ts:71-95` | `createRabbitMqHealthIndicator` previously leaked AMQP connections that resolved after `withTimeout` rejected. Now tracks `timedOut`, closes late-resolving connections immediately, and attaches a `.catch()` guard to prevent unhandled rejections. | fixed (verified in cycle 2) |
| R-7 | MEDIUM | CONFIRMED | security-review | `libs/common/src/logging/pino-logger.ts:4-63` | `DEFAULT_REDACT_PATHS` previously missed `password_hash`, `client_secret_hash`, `refresh_token`, `private_key`, `api_key`, `set-cookie`, and capitalized auth/internal headers. Now redacts all of them across root and nested levels; verified by `logging.spec.ts:45-105`. | fixed (verified in cycle 2) |
| R-8 | MEDIUM | CONFIRMED | security-review | `libs/common/src/logging/correlation-id.middleware.ts:7,12-15` | `CorrelationIdMiddleware` previously accepted arbitrary/oversized `X-Correlation-Id` headers verbatim. Now validates against `/^[A-Za-z0-9._-]{1,128}$/` and falls back to `randomUUID()`; verified by `problem-filter.spec.ts:151-161`. | fixed (verified in cycle 2) |
| R-9 | MEDIUM | CONFIRMED | security-review | `docker/migrate/Dockerfile:23-38` | `migrate` container runner stage previously executed as `root`. Now sets `node:node` ownership and `USER node`; verified live via `docker inspect bankrec-local-migrate` (`User: node`, `ExitCode: 0`). | fixed (verified in cycle 2) |
| R-10 | LOW | CONFIRMED | code-review | `package.json:12`, `tests/p1-foundation/migrations.integration.spec.ts:108-116` | `pnpm typecheck` now includes `tsc -p tsconfig.test.json --noEmit`, `AC-13` asserts all 5 §6 indexes, and `pnpm format:check` exits `0` with zero formatting drift. | fixed (verified in cycle 2) |
| R-11 | LOW | CONFIRMED | code-review | `tests/p1-foundation/migrations.integration.spec.ts:64-65` | Running `migrations.integration.spec.ts` against a brand-new PostgreSQL 18 container where the `migrate` compose service has not already run fails lines 64–65 (`expect(cliOutput.appliedCount).toBe(0); expect(cliOutput.skippedCount).toBe(3)`) because the first CLI run legitimately applies all 3 migrations (`appliedCount: 3, skippedCount: 0`), even though `secondRun` on line 67 already verifies idempotency (`applied: []`, `skipped: [3]`). Suggested narrow fix: assert `cliOutput.appliedCount + cliOutput.skippedCount === 3` on the first CLI run and keep the strict `applied: []` / `skipped: [3]` assertions on `secondRun`. | open |

## 4. Suppression Scan Results
Scanned all tracked and untracked files under `apps/`, `libs/`, `scripts/`, `tests/`, `docker/`, `docker-compose.yml`, `Makefile`, `eslint.config.mjs`, `jest.config.ts`, `package.json`, `tsconfig.base.json`, and `tsconfig.test.json` (excluding `history/`, `dist/`, `node_modules/`, `pnpm-lock.yaml`) against:
`(@ts-ignore|@ts-nocheck|@ts-expect-error|eslint-disable|# type: ignore|# noqa|as any\b|: any\b|#\[allow\(|//nolint|TODO|FIXME|XXX|NotImplemented|throw new Error\(.not implemented|\.skip\(|\.only\(|console\.log|debugger|print\()`

Result: **no hits**.

## 5. Open Questions
1. **Project security standards file**: No `<project-root>/docs/SECURITY_STANDARDS.md` exists yet; the security review used the generic baseline `SECURITY_STANDARDS.md`. Consider creating one before Phase 2/3 to formally declare `ISO 27001` and (if applicable) `NĐ 13/2023`.

## 6. Security Review Summary (`tp-security-review` — `code-review` mode, Cycle 2)
- **Verdict**: **APPROVED** (all Cycle 1 security findings `R-2`, `R-3`, `R-7`, `R-8`, `R-9` verified fixed; zero open CRITICAL, HIGH, or MEDIUM security findings).
- **Standards loaded**: Generic fallback `SECURITY_STANDARDS.md` (no project-local `docs/SECURITY_STANDARDS.md`).
- **Scope**: Full Phase 1 diff against `7ef808f406c761c43cae8f5e79eb42184f7e9120` across `apps/`, `libs/`, `scripts/`, `docker/`, `docker-compose.yml`, `.env.example`, `.gitignore`, `.dockerignore`, `Makefile`, `package.json`.
- **CRITICAL Gate (C1–C6)**:
  - **C1 (Unauthenticated endpoints)**: PASS — Only `/health/live` and `/health/ready` exist in Phase 1 (intentionally public probes; now sanitized per `R-3`).
  - **C2 (Injection vectors)**: PASS — `scripts/migrate.ts` validates role names with `PG_IDENTIFIER_REGEX` and builds DDL via PostgreSQL `SELECT format($1, ...)` with `%I`/`%L` bound parameters.
  - **C3 (Sensitive fields in API response)**: PASS — All `@bankrec/contracts` DTOs use explicit Zod whitelists; `ProblemDetailsExceptionFilter` suppresses internal details on all `5xx` (`R-2`); `/health/ready` suppresses driver details (`R-3`).
  - **C4 (Hardcoded secrets)**: PASS — `.env` is gitignored and `.dockerignore`d; `docker-compose.yml` requires env vars via `${VAR:?...}`; `.env.example` contains local-only dev placeholders.
  - **C5 (Tenant isolation)**: PASS — Confirmed single-tenant back-office system (`docs/instruction.md` §2); per-schema DB role isolation (`identity_svc`, `import_svc`, `ledger_svc`) verified live via PostgreSQL `42501` tests.
  - **C6 (Compliance violations)**: PASS — No compliance frameworks declared yet.
- **Compliance Gate**: Based on signals detected (enterprise banking reconciliation system processing VND transaction data in `ap-southeast-1`), consider declaring **ISO 27001** and **NĐ 13/2023** (if transaction `content` may contain Vietnamese customer personal data) in `docs/SECURITY_STANDARDS.md`.
- **Recommended Next Steps (Optional Tooling)**:
  - [ ] **Trivy config & image scan** (`trivy config .` and `trivy image` on `docker/migrate/Dockerfile`) — `docker-compose.yml` and `Dockerfile` are in scope.
  - [ ] **Snyk SCA / `pnpm audit`** — new npm dependencies (`@nestjs/*`, `pg`, `amqplib`, `pino`, `@aws-sdk/client-s3`, `zod`, `uuid`) were added.
  - [ ] **Semgrep / Snyk Code** — static analysis gate in PR CI before Phase 2/3 endpoints land.
