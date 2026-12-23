<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Package all three NestJS services as non-root Docker images and wire them into `docker-compose.yml` for a single-command local run.

**Solution Overview**
Added multi-stage `node:24-alpine` non-root (`USER node`) Dockerfiles for `identity-service`, `import-service`, and `processing-service` using `pnpm --prod deploy`, wired all 3 services into `docker-compose.yml` with `/health/ready` healthchecks and `migrate` dependency, kept `processing-service` internal-only (no host port), and updated `.env.example` and `Makefile`.

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Dockerfiles | `apps/{identity,import,processing}-service/Dockerfile` | Multi-stage Node 24 Alpine non-root (`USER node`) builds |
| Compose / Env | `docker-compose.yml`, `.env.example`, `Makefile` | Full 3-app stack with healthchecks and `seed`/`compose-up` targets |

**Contracts**
- **API**: Exposes `identity-service` on `127.0.0.1:3001` and `import-service` on `127.0.0.1:3002`; `processing-service` internal-only (`:3003`).
- **Data / DB**: Automatic `migrate` one-shot container runs before apps start.
- **Config / Env**: Updated `.env.example` with all Phase 3 defaults.
- **Dependencies**: No change.

**Acceptance Criteria → Implementation**
- **AC-24**: `docker compose build identity-service import-service processing-service` succeeds with `USER node` (`logs/verify-docker-build.log`).
- **AC-25**: `docker compose up --build -d --wait` starts all containers healthy and completes full token → upload → `COMPLETED_WITH_ERRORS` → CSV → duplicate → confirm E2E flow (`logs/test-docker-e2e.log`).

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
- Branch `feat/p3-import-identity` (`568b11d`), `.env` copied from `.env.example`, backing services up via `docker compose`.

### Automated (verified on final code)
- [x] AC-24 Multi-stage non-root Docker builds for all 3 apps — `docker compose build` (PASS)
- [x] AC-25 Full Docker Compose stack startup + live E2E HTTP flow — `logs/test-docker-e2e.log` (PASS)

### Manual QA
- [ ] Run `cp .env.example .env && docker compose up --build -d --wait` on a fresh clone → Expected: all services healthy and `processing-service` has no published host port

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-09] Dockerfiles + all 3 apps in docker-compose (one-command run)

What I did
• Added multi-stage `node:24-alpine` non-root (`USER node`) Dockerfiles for `identity-service`, `import-service`, and `processing-service` using `pnpm --prod deploy`, wired all 3 services into `docker-compose.yml` with `/health/ready` healthchecks and `migrate` dependency, kept `processing-service` internal-only (no host port), and updated `.env.example` and `Makefile`.

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: 568b11d
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
