<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Provide a reusable NestJS RS256 JWT authentication & scope guard in `@bankrec/common` that populates the authenticated principal (`clientId` → `uploaded_by`).

**Solution Overview**
Implemented `JwtAuthGuard` using `jose` `createRemoteJWKSet` pinned to `RS256` with issuer/audience checks, `@Public()`, `@Scopes(...)`, `@CurrentPrincipal()` decorators, and production guard forbidding `AUTH_DISABLED=true`. Decorated shared health endpoints with `@Public()`.

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Shared Auth | `libs/common/src/auth/` | `JwtAuthGuard`, decorators, principal types |
| Health | `libs/common/src/health/health.controller.ts` | Marked `/health/live` and `/health/ready` `@Public()` |
| Tests | `libs/common/src/__tests__/jwt-auth.guard.spec.ts` | Unit tests for JWKS verification, scopes, `AUTH_DISABLED` |

**Contracts**
- **API**: Exports `JwtAuthGuard`, `Public`, `Scopes`, `CurrentPrincipal` from `@bankrec/common`.
- **Data / DB**: No change.
- **Config / Env**: `JWKS_URI`, `JWT_ISSUER`, `JWT_AUDIENCE`, `AUTH_DISABLED` (rejected when `NODE_ENV=production`).
- **Dependencies**: Added `jose` in `libs/common`.

**Acceptance Criteria → Implementation**
- **AC-4**: Valid RS256 token populates `req.principal.clientId`; missing/invalid/expired token returns `401`; missing required scope returns `403` (`jwt-auth.guard.spec.ts`).
- **AC-5**: `@Public()` bypasses auth; `AUTH_DISABLED=true` is rejected in production (`jwt-auth.guard.spec.ts`).

**Deployment Notes**
Copy `.env.example` to `.env` and run `docker compose up --build -d --wait` (or `pnpm migrate && pnpm seed && pnpm start:dev` locally). In production, set `JWT_PRIVATE_KEY_PEM` and keep `AUTH_DISABLED=false`.

**Risks, Limitations & Follow-ups**
- Per-client upload rate limiting uses an in-memory sliding window per `import-service` replica (sufficient for local/single-node; use shared store in multi-replica prod if strict global caps are needed).
- Ephemeral RSA-2048 keys are generated in dev/test when `JWT_PRIVATE_KEY_PEM` is unset; restart rotates keys in dev unless configured.

**Out of Scope**
Phase 4 Testcontainers verification suite, `scripts/demo.sh`, 1M-row benchmark, README, and Mermaid diagrams (tracked in Phase 4).

<!-- section:testing-checklist -->
## ✅ Testing Checklist

### Setup
- Branch `feat/p3-import-identity` (`c7bbd21`), `.env` copied from `.env.example`, backing services up via `docker compose`.

### Automated (verified on final code)
- [x] AC-4..AC-5 RS256 verification, scope enforcement (`403`), `@Public()` bypass, and production `AUTH_DISABLED` rejection — `libs/common/src/__tests__/jwt-auth.guard.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 27-suite / 75-test regression suite — 0 new failures

### Manual QA
- [ ] Call `GET /v1/imports/<id>` without `Authorization` header → Expected: `401 Unauthorized`
- [ ] Call `POST /v1/imports` with read-only token (`imports:read`) → Expected: `403 Forbidden`

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-02] Auth guard in libs/common (JWKS, scopes, uploaded_by)

What I did
• Implemented `JwtAuthGuard` using `jose` `createRemoteJWKSet` pinned to `RS256` with issuer/audience checks, `@Public()`, `@Scopes(...)`, `@CurrentPrincipal()` decorators, and production guard forbidding `AUTH_DISABLED=true`. Decorated shared health endpoints with `@Public()`.

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: c7bbd21
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
