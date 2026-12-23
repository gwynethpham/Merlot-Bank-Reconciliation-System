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

FROM node:24-alpine AS prod-deps
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.23.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY libs/contracts/package.json ./libs/contracts/package.json
COPY libs/common/package.json ./libs/common/package.json
COPY apps/identity-service/package.json ./apps/identity-service/package.json
COPY apps/import-service/package.json ./apps/import-service/package.json
COPY apps/processing-service/package.json ./apps/processing-service/package.json

RUN pnpm install --frozen-lockfile --prod --filter .

FROM node:24-alpine AS runner
WORKDIR /app

RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY --chown=node:node package.json ./
COPY --chown=node:node --from=prod-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=builder /app/scripts/dist/ ./scripts/dist/
COPY --chown=node:node apps/identity-service/migrations/ ./apps/identity-service/migrations/
COPY --chown=node:node apps/import-service/migrations/ ./apps/import-service/migrations/
COPY --chown=node:node apps/processing-service/migrations/ ./apps/processing-service/migrations/

USER node

CMD ["node", "scripts/dist/migrate.js"]
