<!-- section:technical-definition -->
## 🔧 Technical Definition

**Problem / Goal**
Implement the OAuth2 client-credentials Identity Service issuing RS256 JWTs, publishing JWKS, and seeding a demo client for local runs.

**Solution Overview**
Implemented `POST /oauth/token` (form-urlencoded, JSON, and Basic Auth with strict malformed-header rejection), `GET /.well-known/jwks.json`, bcryptjs timing-equalized client secret verification, RSA-2048 key manager (PKCS#8 PEM required in production, ephemeral dev fallback), startup idempotent demo seed, and standalone `scripts/seed-identity.ts` (`pnpm seed`).

**Scope of Changes**

| Area | File / Module | Change |
| --- | --- | --- |
| Domain / Use Case | `apps/identity-service/src/{domain,application}/` | OAuthClient model + timing-equalized `IssueTokenUseCase` |
| Crypto / DB | `apps/identity-service/src/infrastructure/{crypto,postgres,seed}/` | `RsaKeyManager`, `OAuthClientRepository`, idempotent demo seeder |
| HTTP | `apps/identity-service/src/interface/http/token.controller.ts` | `POST /oauth/token` + `GET /.well-known/jwks.json` |
| CLI | `scripts/seed-identity.ts` | Standalone `pnpm seed` / `make seed` script |

**Contracts**
- **API**: Added `POST /oauth/token` and `GET /.well-known/jwks.json`.
- **Data / DB**: Reads/writes `identity.oauth_clients` via `identity_svc` role.
- **Config / Env**: `JWT_PRIVATE_KEY_PEM`, `JWT_KEY_ID`, `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_TTL_SECONDS`, `BCRYPT_COST`, `DEMO_CLIENT_*`.
- **Dependencies**: Added `jose`, `bcryptjs`, `pg`.

**Acceptance Criteria → Implementation**
- **AC-1**: `POST /oauth/token` issues RS256 JWT with `sub`, `client_id`, `scope`, `iss`, `aud`, `exp`; rejects invalid/malformed credentials with `401` (`tests/p3-import-identity/identity.integration.spec.ts`).
- **AC-2**: `GET /.well-known/jwks.json` serves matching public RSA JWK verifying signed tokens (`identity.integration.spec.ts`).
- **AC-3**: Demo client seeded idempotently on startup and via `pnpm seed` (`identity.integration.spec.ts`).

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
- Branch `feat/p3-import-identity` (`3861aa1`), `.env` copied from `.env.example`, backing services up via `docker compose`.

### Automated (verified on final code)
- [x] AC-1..AC-3 OAuth token issuance, JWKS verification, malformed Basic auth rejection, and idempotent demo seed — `tests/p3-import-identity/identity.integration.spec.ts` (PASS)
- [x] Build, typecheck, lint, and full 27-suite / 75-test regression suite — 0 new failures

### Manual QA
- [ ] Send `POST /oauth/token` with demo credentials against Docker Compose stack → Expected: `200` with `access_token`, `token_type: Bearer`, `expires_in`
- [ ] Send `POST /oauth/token` with wrong secret or malformed Basic header → Expected: `401` `application/problem+json`

### Regression Areas
- [ ] Phase 1 migrations/schema isolation and Phase 2 processing pipeline tests continue passing (`pnpm test --runInBand`)

<!-- section:comment -->
✅ Done: [P3-01] Identity Service: client credentials, RS256 JWT, JWKS, seeded demo client

What I did
• Implemented `POST /oauth/token` (form-urlencoded, JSON, and Basic Auth with strict malformed-header rejection), `GET /.well-known/jwks.json`, bcryptjs timing-equalized client secret verification, RSA-2048 key manager (PKCS#8 PEM required in production, ephemeral dev fallback), startup idempotent demo seed, and standalone `scripts/seed-identity.ts` (`pnpm seed`).

Verification
• Automated: all Phase 3 acceptance criteria pass; build, typecheck, lint, Docker builds, and full 27-suite / 75-test regression suite pass with 0 new failures
• Review: approved (all code and security review findings resolved; 0 open issues)

Delivery
• Branch: feat/p3-import-identity · Commit: 3861aa1
• PR: branch pushed to origin (https://github.com/gwynethpham/Merlot-Bank-Reconciliation-System-/pull/new/feat/p3-import-identity — local gh CLI not authenticated)

Technical Definition and Testing Checklist are in the task description; the checklist is also attached as "Testing Checklist".
