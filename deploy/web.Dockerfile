FROM node:22-alpine AS builder
WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/public ./public
COPY frontend/src ./src
ENV VITE_API_MODE=server
ENV VITE_SHARE_API=true
RUN npm run build

FROM caddy:2-alpine AS runner
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /app/dist /srv
