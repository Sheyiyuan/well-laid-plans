FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml ./
COPY web/package.json web/pnpm-lock.yaml ./web/
RUN pnpm install --frozen-lockfile --config.strict-dep-builds=false && \
    pnpm --dir web install --frozen-lockfile --config.strict-dep-builds=false

COPY . .
RUN pnpm build

FROM node:22-alpine AS runner
WORKDIR /app
RUN apk add --no-cache libwebp-tools
ENV NODE_ENV=production
ENV PORT=18609
ENV DATABASE_URL=file:/data/well-laid-plans.db

COPY package.json pnpm-lock.yaml ./
RUN corepack enable && \
    pnpm install --prod --frozen-lockfile --config.strict-dep-builds=false

COPY --from=builder --chown=node:node /app/dist ./dist

RUN mkdir -p /data && chown -R node:node /app /data
VOLUME ["/data"]
EXPOSE 18609

USER node

CMD ["node", "dist/server.mjs"]
