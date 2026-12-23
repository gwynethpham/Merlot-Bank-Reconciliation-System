# Discovery Report: Phase 1 — Foundation (P1-01..P1-05)

## Architecture Snapshot

- Repository state at `base_commit` (`7ef808f406c761c43cae8f5e79eb42184f7e9120`): greenfield repo containing `.gitignore`, `.codegraph/.gitignore`, and `docs/instruction.md`.
- Target architecture (`docs/instruction.md` §3, §8, §9):
  - 3 NestJS 12 apps: `apps/identity-service` (`:3001`), `apps/import-service` (`:3002`), `apps/processing-service` (`:3003` internal).
  - 2 shared packages: `libs/contracts` (`@bankrec/contracts`), `libs/common` (`@bankrec/common`).
  - Backing services: PostgreSQL 18, RabbitMQ 4.2 (`rabbitmq:4.2-management`), SeaweedFS (`chrislusf/seaweedfs` S3 on `8333`).
- Semantic search: none (greenfield repository with no source code yet).

## Existing Patterns

- `.gitignore` already covers Node/pnpm, build outputs, `.env`/`.env.*` (with `!.env.example`), keys, Terraform state/tfvars, benchmark samples, and logs.
- Hexagonal directory structure prescribed per app: `src/domain`, `src/application`, `src/infrastructure`, `src/interface`.

## Technical Constraints

- Host toolchain: Node `v26.13.1`, pnpm `12.23.0`, Docker `29.9.3` (running), Terraform `1.17.2`.
- Docker target runtime: `node:24-alpine` (Node.js 24 LTS per §8).
- Verified latest npm versions and peer constraints:
  - `@nestjs/core`, `@nestjs/common`, `@nestjs/platform-express`, `@nestjs/testing`: `12.7.6` (`"type": "module"`).
  - `zod`: `4.6.7`, `uuid`: `14.0.3` (`"type": "module"`), `pino`: `10.4.0`, `pino-http`: `11.0.0`, `nestjs-pino`: `5.3.2` (supports `@nestjs/core ^12.0.2`).
  - `pg`: `8.23.1`, `amqplib`: `2.4.4`, `@aws-sdk/client-s3`: `3.1195.0`.
  - `typescript`: pinned to `~5.9.3` (required by `typescript-eslint@8.77.0` `<6.1.0` and `ts-jest@29.4.15` `<7`).
  - `jest`: `30.5.2`, `ts-jest`: `29.4.15`, `eslint`: `10.17.0`, `prettier`: `3.10.3`.

## UI Work Detected

- UI patterns identified: none (backend/infrastructure foundation only).
