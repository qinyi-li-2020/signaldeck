# syntax=docker/dockerfile:1

FROM node:22-alpine AS frontend-builder

WORKDIR /workspace

RUN corepack enable && corepack prepare pnpm@9.15.4 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY homepage/frontend-react/package.json ./homepage/frontend-react/
COPY coffee-telemetry-platform/frontend-react/package.json ./coffee-telemetry-platform/frontend-react/
COPY market-telemetry-platform/frontend-react/package.json ./market-telemetry-platform/frontend-react/

RUN pnpm install --frozen-lockfile || pnpm install

COPY homepage/frontend-react ./homepage/frontend-react
COPY coffee-telemetry-platform/frontend-react ./coffee-telemetry-platform/frontend-react
COPY market-telemetry-platform/frontend-react ./market-telemetry-platform/frontend-react

RUN pnpm --filter momology-homepage-frontend run build && \
    pnpm --filter coffee-telemetry-frontend run build && \
    pnpm --filter market-telemetry-frontend run build

FROM caddy:2-alpine

COPY --from=frontend-builder /workspace/homepage/frontend-react/dist /srv/www/home
COPY --from=frontend-builder /workspace/coffee-telemetry-platform/frontend-react/dist /srv/www/coffee
COPY --from=frontend-builder /workspace/market-telemetry-platform/frontend-react/dist /srv/www/markets
COPY caddy/Caddyfile /etc/caddy/Caddyfile

EXPOSE 80 443 8081 8082
