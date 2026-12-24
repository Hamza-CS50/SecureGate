# syntax=docker/dockerfile:1.7

# -----------------------------------------------------------------------------
# Stage 1: Reproducible build environment (pinned Node 22 LTS slim image)
# -----------------------------------------------------------------------------
ARG NODE_IMAGE=node:22.24.0-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV CI=true \
    NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false
WORKDIR /app

# -----------------------------------------------------------------------------
# Stage 2: Install locked dependencies reproducibly
# -----------------------------------------------------------------------------
FROM base AS deps
ENV NODE_ENV=development

# Copy manifests first so Docker layer caching skips reinstall when only src/ changes.
COPY package.json bun.lock* package-lock.json* pnpm-lock.yaml* ./

RUN set -eux; \
    if [ -f package-lock.json ]; then \
      npm ci --ignore-scripts; \
    elif [ -f bun.lock ]; then \
      npm install -g --no-audit --no-fund bun@1.2.15; \
      bun install --frozen-lockfile --ignore-scripts; \
    elif [ -f pnpm-lock.yaml ]; then \
      corepack enable; \
      pnpm install --frozen-lockfile --ignore-scripts; \
    else \
      echo "ERROR: No lockfile found (package-lock.json, bun.lock, or pnpm-lock.yaml). Refusing unpinned install." >&2; \
      exit 1; \
    fi

# -----------------------------------------------------------------------------
# Stage 3: Test, verify edge cases, and build static artifact
# -----------------------------------------------------------------------------
FROM deps AS builder
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY scripts ./scripts
COPY tests ./tests
COPY deploy ./deploy
COPY .env.example ./

RUN npm run lint && npm run test:all && npm run verify:guards && npm run build

# -----------------------------------------------------------------------------
# Stage 4: Hardened minimal non-root production runtime
# -----------------------------------------------------------------------------
FROM nginx:1.28.0-alpine3.21 AS runtime

# Create writable temp paths for non-root execution (read-only rootfs compatible).
RUN set -eux; \
    rm -rf /usr/share/nginx/html/*; \
    mkdir -p /tmp/nginx/client_temp /tmp/nginx/proxy_temp /tmp/nginx/fastcgi_temp \
             /tmp/nginx/uwsgi_temp /tmp/nginx/scgi_temp; \
    chown -R nginx:nginx /tmp/nginx /usr/share/nginx/html; \
    chmod -R 755 /usr/share/nginx/html

COPY --chown=nginx:nginx deploy/nginx.conf /etc/nginx/nginx.conf
COPY --from=builder --chown=nginx:nginx /app/dist /usr/share/nginx/html

USER nginx
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

CMD ["nginx", "-g", "daemon off;"]
