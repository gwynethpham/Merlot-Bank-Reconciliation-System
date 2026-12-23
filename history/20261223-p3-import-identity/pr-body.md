## Summary
Implements Phase 3 (`P3-01`..`P3-09`) of the Bank Reconciliation System:
- **Identity Service (`P3-01`)**: `POST /oauth/token` (client credentials via form/JSON/Basic Auth), `GET /.well-known/jwks.json`, RS256 signing, bcryptjs timing-equalized client verification, idempotent startup + CLI demo client seed (`scripts/seed-identity.ts`).
- **Shared Auth Guard (`P3-02`)**: `@bankrec/common` `JwtAuthGuard` (RS256 pinned, JWKS verification, scope checks, `uploaded_by` principal, `AUTH_DISABLED` blocked in production) and `@Public()`/`@Scopes()`/`@CurrentPrincipal()`.
- **Import Service (`P3-03`..`P3-08`)**: Streaming `busboy` → magic-byte sniffer → SHA-256 → S3 upload (`413`/`415`/`429`), `Idempotency-Key` replay/409/422, advisory-lock duplicate detection (`201 AWAITING_CONFIRMATION`), atomic `import.outbox` + `OutboxRelay`, CAS lifecycle transitions (`status`/`confirm`/`cancel`/`retry`), inbox-deduped `seq`-ordered event consumer, advisory-locked reaper (`UPLOAD_ABORTED` + 24h key expiry), and internal-HTTP error report proxy (paged JSON + streamed formula-guarded CSV).
- **Docker & Compose (`P3-09`)**: Non-root multi-stage Dockerfiles (`USER node`) for all 3 services and complete one-command `docker-compose.yml` (`processing-service` internal-only).

## Verification Evidence
- `pnpm build`: PASS (exit 0)
- `pnpm typecheck`: PASS (exit 0)
- `pnpm lint`: PASS (exit 0)
- `pnpm test --runInBand`: PASS — 27/27 suites, 75/75 tests (0 new failures vs baseline 21/52)
- `docker compose build`: PASS (all 3 images)
- Live Docker Compose E2E: PASS (token → upload → `COMPLETED_WITH_ERRORS` → formula-guarded CSV → duplicate `201` → confirm `202`)
- Review Verdict: `APPROVED` (Cycle 2, 0 open CRITICAL/HIGH/MEDIUM/LOW; `R-1`..`R-4` resolved and verified)
