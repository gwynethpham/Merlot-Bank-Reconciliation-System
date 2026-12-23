FROM node:24-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.23.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY libs/contracts/package.json ./libs/contracts/package.json
COPY libs/common/package.json ./libs/common/package.json
COPY apps/identity-service/package.json ./apps/identity-service/package.json
COPY apps/import-service/package.json ./apps/import-service/package.json
COPY apps/processing-service/package.json ./apps/processing-service/package.json

RUN pnpm install --frozen-lockfile

COPY libs/ ./libs/
COPY apps/processing-service/ ./apps/processing-service/

RUN pnpm --filter @bankrec/contracts build \
 && pnpm --filter @bankrec/common build \
 && pnpm --filter @bankrec/processing-service build \
 && pnpm --filter @bankrec/processing-service --prod deploy --legacy /prod

FROM node:24-alpine AS runner
WORKDIR /app

RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

ENV NODE_ENV=production

COPY --chown=node:node --from=builder /prod /app

USER node
EXPOSE 3003

CMD ["node", "dist/main.js"]
