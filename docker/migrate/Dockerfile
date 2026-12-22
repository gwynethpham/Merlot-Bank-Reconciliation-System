FROM node:24-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY libs/contracts/package.json ./libs/contracts/package.json
COPY libs/common/package.json ./libs/common/package.json
COPY apps/identity-service/package.json ./apps/identity-service/package.json
COPY apps/import-service/package.json ./apps/import-service/package.json
COPY apps/processing-service/package.json ./apps/processing-service/package.json

RUN pnpm install --frozen-lockfile --filter .

COPY scripts/ ./scripts/
RUN ./node_modules/.bin/tsc -p scripts/tsconfig.json

FROM node:24-alpine AS runner
WORKDIR /app

RUN corepack enable

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node libs/contracts/package.json ./libs/contracts/package.json
COPY --chown=node:node libs/common/package.json ./libs/common/package.json
COPY --chown=node:node apps/identity-service/package.json ./apps/identity-service/package.json
COPY --chown=node:node apps/import-service/package.json ./apps/import-service/package.json
COPY --chown=node:node apps/processing-service/package.json ./apps/processing-service/package.json

RUN pnpm install --frozen-lockfile --prod --filter . && chown -R node:node /app

COPY --chown=node:node --from=builder /app/scripts/dist/ ./scripts/dist/
COPY --chown=node:node apps/identity-service/migrations/ ./apps/identity-service/migrations/
COPY --chown=node:node apps/import-service/migrations/ ./apps/import-service/migrations/
COPY --chown=node:node apps/processing-service/migrations/ ./apps/processing-service/migrations/

USER node

CMD ["node", "scripts/dist/migrate.js"]
