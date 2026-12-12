FROM node:22-bookworm-slim AS dependencies

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
COPY prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-fund --no-audit
RUN npx prisma generate

FROM dependencies AS builder
COPY apps/auto-playlists/tsconfig.json ./apps/auto-playlists/tsconfig.json
COPY apps/auto-playlists/src ./apps/auto-playlists/src

COPY apps/web ./apps/web
RUN npm run build
RUN npm prune --omit=dev --no-fund --no-audit

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV MUSTASH_CONTAINER=true

RUN apt-get update && apt-get install -y --no-install-recommends \
    fontconfig \
    openssl \
    fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/apps/auto-playlists/dist ./dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder /app/node_modules ./node_modules

EXPOSE 3000 3030

CMD ["node", "dist/core/main.js"]
